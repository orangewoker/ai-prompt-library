using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace PromptLibrary;

internal sealed record PreparedClipboardImage(byte[] Png, BitmapSource Preview, bool RepairedAlpha);

/// <summary>Read native PNG/DIB before WPF can discard RGB behind an invalid zero alpha channel.</summary>
internal static class ClipboardImage
{
    const int MaxBytes = 30 * 1024 * 1024;
    const long MaxPixels = 40_000_000;
    static readonly string[] Formats = ["PNG", "image/png", "DIBV5", "DIB"];

    public static PreparedClipboardImage Read()
    {
        bool opened = false;
        for (int attempt = 0; attempt < 5 && !opened; attempt++)
        {
            opened = OpenClipboard(IntPtr.Zero);
            if (!opened) Thread.Sleep(25);
        }
        if (!opened) throw new InvalidOperationException("剪贴板正被其他程序占用，请稍后重新粘贴。");
        PreparedClipboardImage? result;
        try
        {
            result = FromFormats(format => ReadGlobal(format switch {
                "DIBV5" => 17u, "DIB" => 8u, _ => RegisterClipboardFormat(format)
            }));
        }
        finally { CloseClipboard(); }
        if (result != null) return result;
        // CF_BITMAP-only producers still need the WPF fallback. Do not call OLE while the clipboard is open.
        var bitmap = System.Windows.Clipboard.GetImage();
        return bitmap == null
            ? throw new InvalidOperationException("剪贴板中没有可读取的图片。请截图或使用「复制图片」，不是复制图片地址。")
            : FromBitmap(bitmap, legacyAlpha: true);
    }

    // Injectable format reader lets tests exercise clipboard routing without changing the user's clipboard.
    internal static PreparedClipboardImage? FromFormats(Func<string, byte[]?> read)
    {
        foreach (var format in Formats)
        {
            try
            {
                var bytes = read(format);
                if (bytes == null || bytes.Length == 0) continue;
                return format is "PNG" or "image/png" ? FromPng(bytes) : FromDib(bytes);
            }
            catch (Exception ex) when (ex is InvalidDataException or NotSupportedException or ArgumentException or System.IO.FileFormatException)
            {
                // Some apps advertise an unavailable/malformed format. Try the next native representation.
                // EmptyImageException and size-limit errors deliberately do not fall back to an opaque DIB.
            }
        }
        return null;
    }

    internal static PreparedClipboardImage FromPng(byte[] bytes)
    {
        if (bytes.Length > MaxBytes) throw new InvalidOperationException("剪贴板 PNG 超过 30 MB，请先缩小后重试。");
        ReadOnlySpan<byte> signature = [137, 80, 78, 71, 13, 10, 26, 10];
        if (bytes.Length < 24 || !bytes.AsSpan(0, 8).SequenceEqual(signature) || !bytes.AsSpan(12, 4).SequenceEqual("IHDR"u8))
            throw new InvalidDataException("无效的剪贴板 PNG。");
        CheckSize(BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(16, 4)), BinaryPrimitives.ReadUInt32BigEndian(bytes.AsSpan(20, 4)));
        using var stream = new MemoryStream(bytes, writable: false);
        var decoder = new PngBitmapDecoder(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad);
        // Encoded PNG has trustworthy alpha: never restore its intentionally transparent hidden RGB.
        return FromBitmap(decoder.Frames[0], legacyAlpha: false);
    }

    internal static PreparedClipboardImage FromDib(byte[] bytes)
    {
        if (bytes.Length < 40) throw new InvalidDataException("DIB 头不完整。");
        uint header = U32(bytes, 0);
        if (header is not (40 or 52 or 56 or 108 or 124) || header > bytes.Length) throw new InvalidDataException("不支持的 DIB 头。");
        int width = I32(bytes, 4), signedHeight = I32(bytes, 8);
        long height64 = Math.Abs((long)signedHeight);
        CheckSize(width, height64);
        int height = (int)height64;
        int bits = BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(14, 2));
        if (BinaryPrimitives.ReadUInt16LittleEndian(bytes.AsSpan(12, 2)) != 1 || bits is not (24 or 32))
            throw new NotSupportedException("DIB 使用其他像素格式。");
        uint compression = U32(bytes, 16);
        if (compression is not (0 or 3 or 6) || (compression != 0 && bits != 32)) throw new NotSupportedException("DIB 使用其他压缩方式。");
        int offset = (int)header;
        bool alpha = false;
        if (compression != 0)
        {
            int masks = compression == 6 ? 4 : 3;
            if (header == 40) offset += masks * 4;
            if (bytes.Length < offset || bytes.Length < 52) throw new InvalidDataException("DIB 掩码不完整。");
            if (U32(bytes, 40) != 0xff0000 || U32(bytes, 44) != 0xff00 || U32(bytes, 48) != 0xff)
                throw new NotSupportedException("DIB 使用其他颜色掩码。");
            if (header >= 56 || compression == 6)
            {
                if (bytes.Length < 56) throw new InvalidDataException("DIB Alpha 掩码不完整。");
                uint mask = U32(bytes, 52);
                if (mask != 0 && mask != 0xff000000) throw new NotSupportedException("DIB 使用其他 Alpha 掩码。");
                alpha = mask != 0;
            }
        }
        long offset64 = offset + (long)U32(bytes, 32) * 4;
        int stride = checked(((width * bits + 31) / 32) * 4);
        if (offset64 + (long)stride * height > bytes.Length) throw new InvalidDataException("DIB 像素数据不完整。");
        offset = (int)offset64;
        var bgra = new byte[checked(width * height * 4)];
        bool reservedAlphaZero = bits == 32 && !alpha;
        bool visibleAlpha = false, hiddenRgb = false;
        for (int y = 0; y < height; y++)
        {
            int source = offset + (signedHeight < 0 ? y : height - 1 - y) * stride;
            for (int x = 0; x < width; x++)
            {
                int s = source + x * (bits / 8), d = (y * width + x) * 4;
                bgra[d] = bytes[s]; bgra[d + 1] = bytes[s + 1]; bgra[d + 2] = bytes[s + 2];
                // BI_RGB's fourth byte is reserved, not a trustworthy alpha channel (including all-black screenshots).
                bgra[d + 3] = alpha ? bytes[s + 3] : (byte)255;
                visibleAlpha |= bgra[d + 3] != 0;
                hiddenRgb |= bgra[d] != 0 || bgra[d + 1] != 0 || bgra[d + 2] != 0;
                if (reservedAlphaZero && bytes[s + 3] != 0) reservedAlphaZero = false;
            }
        }
        // Some screenshot producers also publish DIBV5 with a mask but uninitialized alpha.
        // Only recover this all-zero native-bitmap case; a real encoded PNG never enters this heuristic.
        bool repaired = bits == 32 && !alpha && reservedAlphaZero;
        if (alpha && !visibleAlpha && hiddenRgb)
        {
            for (int i = 3; i < bgra.Length; i += 4) bgra[i] = 255;
            repaired = true;
        }
        return Finish(bgra, width, height, premultiplied: false, repaired);
    }

    internal static PreparedClipboardImage FromBitmap(BitmapSource image, bool legacyAlpha)
    {
        CheckSize(image.PixelWidth, image.PixelHeight);
        bool rawAlpha = image.Format == PixelFormats.Bgra32 || image.Format == PixelFormats.Pbgra32;
        bool premultiplied = image.Format == PixelFormats.Pbgra32;
        BitmapSource source = rawAlpha ? image : new FormatConvertedBitmap(image, PixelFormats.Bgra32, null, 0);
        var pixels = new byte[checked(image.PixelWidth * image.PixelHeight * 4)];
        source.CopyPixels(pixels, image.PixelWidth * 4, 0);
        bool visible = false, hiddenRgb = false;
        for (int i = 0; i < pixels.Length; i += 4)
        {
            visible |= pixels[i + 3] != 0;
            hiddenRgb |= pixels[i] != 0 || pixels[i + 1] != 0 || pixels[i + 2] != 0;
        }
        bool repaired = legacyAlpha && rawAlpha && !visible && hiddenRgb;
        if (repaired)
        {
            // Repair BEFORE conversion/unpremultiplication, otherwise WPF may already have erased the RGB.
            for (int i = 3; i < pixels.Length; i += 4) pixels[i] = 255;
            premultiplied = false;
        }
        return Finish(pixels, image.PixelWidth, image.PixelHeight, premultiplied, repaired);
    }

    static PreparedClipboardImage Finish(byte[] bgra, int width, int height, bool premultiplied, bool repaired)
    {
        bool visible = false;
        var rgb = new byte[checked(width * height * 3)];
        for (int i = 0, d = 0; i < bgra.Length; i += 4, d += 3)
        {
            int a = bgra[i + 3]; visible |= a != 0;
            for (int c = 0; c < 3; c++)
                rgb[d + c] = (byte)(premultiplied ? Math.Min(255, bgra[i + c] + 255 - a) : (bgra[i + c] * a + 255 * (255 - a) + 127) / 255);
        }
        if (!visible) throw new EmptyImageException();
        // Flatten onto the same white background as the NAS, then preview the exact encoded upload bytes.
        var bitmap = BitmapSource.Create(width, height, 96, 96, PixelFormats.Bgr24, null, rgb, width * 3);
        var encoder = new PngBitmapEncoder(); encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream = new MemoryStream(); encoder.Save(stream);
        if (stream.Length > MaxBytes) throw new InvalidOperationException("图片超过 30 MB，请先缩小后重试。");
        byte[] png = stream.ToArray(); stream.Position = 0;
        var preview = new PngBitmapDecoder(stream, BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
        preview.Freeze();
        return new(png, preview, repaired);
    }

    static void CheckSize(long width, long height)
    {
        if (width <= 0 || height <= 0 || width > MaxPixels || height > MaxPixels || width * height > MaxPixels)
            throw new InvalidOperationException("图片尺寸无效或超过 4000 万像素，请先缩小后重试。");
    }
    static uint U32(byte[] b, int o) => BinaryPrimitives.ReadUInt32LittleEndian(b.AsSpan(o, 4));
    static int I32(byte[] b, int o) => BinaryPrimitives.ReadInt32LittleEndian(b.AsSpan(o, 4));
    static byte[]? ReadGlobal(uint format)
    {
        if (format == 0 || !IsClipboardFormatAvailable(format)) return null;
        IntPtr handle = GetClipboardData(format);
        if (handle == IntPtr.Zero) return null;
        ulong size = GlobalSize(handle).ToUInt64();
        if (size == 0) return null;
        if (size > MaxPixels * 4 + 1024 * 1024) throw new InvalidOperationException("剪贴板图片数据过大，请先缩小后重试。");
        IntPtr address = GlobalLock(handle);
        if (address == IntPtr.Zero) return null;
        try { var bytes = new byte[(int)size]; Marshal.Copy(address, bytes, 0, bytes.Length); return bytes; }
        finally { GlobalUnlock(handle); }
    }
    internal sealed class EmptyImageException : InvalidOperationException
    {
        public EmptyImageException() : base("剪贴板图片完全透明，没有可上传的可见内容。请重新截图或复制原图后再粘贴。") { }
    }
    [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
    [DllImport("user32.dll")] static extern bool CloseClipboard();
    [DllImport("user32.dll")] static extern bool IsClipboardFormatAvailable(uint format);
    [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint format);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern uint RegisterClipboardFormat(string format);
    [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr handle);
    [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr handle);
}
