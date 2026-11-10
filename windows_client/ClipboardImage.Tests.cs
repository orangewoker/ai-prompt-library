using System.Buffers.Binary;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace PromptLibrary;

internal static class ClipboardImageTests
{
    public static void Run(Action<bool, string> check)
    {
        var legacy = ClipboardImage.FromDib(Dib());
        check(legacy.RepairedAlpha && Color(legacy.Preview, 0, 0) == (255, 0, 0, 255)
            && Color(legacy.Preview, 0, 1) == (0, 0, 255, 255), "传统32位DIB零Alpha截图恢复颜色、上下方向正确");
        var topDown = ClipboardImage.FromDib(Dib(topDown: true));
        check(topDown.Png.SequenceEqual(legacy.Png), "DIB自上而下和自下而上像素一致");
        var bgr24 = ClipboardImage.FromDib(Dib(bits: 24));
        check(bgr24.Png.SequenceEqual(legacy.Png), "24位DIB行填充和非透明截图颜色正确");
        var masked = ClipboardImage.FromDib(Dib(v5: true));
        check(!masked.RepairedAlpha && Color(masked.Preview, 0, 0) == (255, 0, 0, 255), "DIBV5有效Alpha掩码正常读取");
        var zeroV5 = Dib(v5: true);
        for (int i = 127; i < zeroV5.Length; i += 4) zeroV5[i] = 0;
        var repairedV5 = ClipboardImage.FromDib(zeroV5);
        check(repairedV5.RepairedAlpha && repairedV5.Png.SequenceEqual(legacy.Png), "DIBV5声明Alpha但全零时恢复仍存在的截图RGB");

        foreach (var format in new[] { PixelFormats.Bgra32, PixelFormats.Pbgra32 })
        {
            var raw = BitmapSource.Create(2, 1, 96, 96, format, null, new byte[] { 0, 0, 255, 0, 0, 255, 0, 0 }, 8);
            var fixedImage = ClipboardImage.FromBitmap(raw, legacyAlpha: true);
            check(fixedImage.RepairedAlpha && Color(fixedImage.Preview, 0, 0) == (255, 0, 0, 255), format + "回退在预乘转换前恢复隐藏RGB");
        }
        foreach (byte color in new byte[] { 0, 255 })
        {
            var dib = Dib(); Array.Fill(dib, color, 40, dib.Length - 40);
            var solid = ClipboardImage.FromDib(dib);
            check(Color(solid.Preview, 0, 0) == (color, color, color, 255), "合法纯" + (color == 0 ? "黑" : "白") + "截图不误拦截");
        }
        byte[] transparentPng = Png(PixelFormats.Bgra32, [0, 0, 255, 0, 0, 255, 0, 128]);
        var transparent = ClipboardImage.FromPng(transparentPng);
        check(!transparent.RepairedAlpha && Color(transparent.Preview, 0, 0) == (255, 255, 255, 255)
            && Color(transparent.Preview, 1, 0) == (127, 255, 127, 255), "真实PNG透明与半透明区域按NAS白底合成，不恢复隐藏RGB");
        var premultiplied = ClipboardImage.FromBitmap(BitmapSource.Create(1, 1, 96, 96, PixelFormats.Pbgra32, null, new byte[] { 0, 128, 0, 128 }, 4), false);
        check(Color(premultiplied.Preview, 0, 0) == (127, 255, 127, 255), "正常预乘Alpha不重复相乘变暗");

        var requested = new List<string>();
        var preferred = ClipboardImage.FromFormats(name => { requested.Add(name); return name == "PNG" ? transparentPng : Dib(); });
        check(requested.SequenceEqual(new[] { "PNG" }) && preferred!.Png.SequenceEqual(transparent.Png), "优先原生PNG而不是可能丢失透明度的DIB");
        var mime = ClipboardImage.FromFormats(name => name == "image/png" ? transparentPng : null);
        check(mime!.Png.SequenceEqual(transparent.Png), "支持image/png剪贴板格式");
        var fallback = ClipboardImage.FromFormats(name => name == "PNG" ? new byte[] { 1, 2, 3 } : name == "DIB" ? Dib() : null);
        check(fallback!.Png.SequenceEqual(legacy.Png), "损坏PNG格式回退到有效DIB");
        check(ClipboardImage.FromFormats(_ => null) == null, "无原生图片可继续CF_BITMAP回退");

        bool emptyRejected = false;
        try { ClipboardImage.FromFormats(name => name == "PNG" ? Png(PixelFormats.Bgra32, [0, 0, 255, 0, 0, 0, 0, 0]) : Dib()); }
        catch (ClipboardImage.EmptyImageException) { emptyRejected = true; }
        check(emptyRejected, "真正全透明PNG明确报错且不回退成不透明图片");
        bool truncatedRejected = false;
        try { ClipboardImage.FromDib(Dib()[..44]); } catch (InvalidDataException) { truncatedRejected = true; }
        check(truncatedRejected, "截断DIB不能变成空白待上传图片");
        var large = Dib(); BinaryPrimitives.WriteInt32LittleEndian(large.AsSpan(4, 4), int.MaxValue);
        bool sizeRejected = false;
        try { ClipboardImage.FromDib(large); } catch (InvalidOperationException) { sizeRejected = true; }
        check(sizeRejected, "异常DIB尺寸在像素分配前拦截");
        var decoded = new PngBitmapDecoder(new MemoryStream(legacy.Png), BitmapCreateOptions.PreservePixelFormat, BitmapCacheOption.OnLoad).Frames[0];
        check(Color(decoded, 0, 0) == Color(legacy.Preview, 0, 0) && decoded.Format == PixelFormats.Bgr24, "预览来自真实上传PNG且不含错误Alpha");
        using var body = Api.UploadBody(legacy.Png, "analyze", 1, 1, "vision", 1, "");
        var file = body.Single(p => p.Headers.ContentDisposition?.Name?.Trim('"') == "files");
        check(file.ReadAsByteArrayAsync().GetAwaiter().GetResult().SequenceEqual(legacy.Png), "multipart图片字节与已修复预览完全一致");
    }

    internal static (int R, int G, int B, int A) Color(BitmapSource bitmap, int x, int y)
    {
        var converted = new FormatConvertedBitmap(bitmap, PixelFormats.Bgra32, null, 0);
        var pixels = new byte[bitmap.PixelWidth * bitmap.PixelHeight * 4];
        converted.CopyPixels(pixels, bitmap.PixelWidth * 4, 0);
        int p = (y * bitmap.PixelWidth + x) * 4;
        return (pixels[p + 2], pixels[p + 1], pixels[p], pixels[p + 3]);
    }
    static byte[] Png(PixelFormat format, byte[] pixels)
    {
        var bitmap = BitmapSource.Create(2, 1, 96, 96, format, null, pixels, 8);
        var encoder = new PngBitmapEncoder(); encoder.Frames.Add(BitmapFrame.Create(bitmap));
        using var stream = new MemoryStream(); encoder.Save(stream); return stream.ToArray();
    }
    internal static byte[] Dib(int bits = 32, bool topDown = false, bool v5 = false)
    {
        const int width = 3, height = 2;
        int header = v5 ? 124 : 40, stride = (width * bits + 31) / 32 * 4;
        var bytes = new byte[header + stride * height];
        void U32(int offset, uint value) => BinaryPrimitives.WriteUInt32LittleEndian(bytes.AsSpan(offset, 4), value);
        U32(0, (uint)header); U32(4, width); U32(8, unchecked((uint)(topDown ? -height : height)));
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(12, 2), 1);
        BinaryPrimitives.WriteUInt16LittleEndian(bytes.AsSpan(14, 2), (ushort)bits);
        U32(16, v5 ? 3u : 0u); U32(20, (uint)(stride * height));
        if (v5) { U32(40, 0xff0000); U32(44, 0xff00); U32(48, 0xff); U32(52, 0xff000000); }
        for (int y = 0; y < height; y++)
            for (int x = 0; x < width; x++)
            {
                int p = header + (topDown ? y : height - 1 - y) * stride + x * bits / 8;
                bytes[p + (y == 0 ? 2 : 0)] = 255;
                if (bits == 32 && v5) bytes[p + 3] = 255;
            }
        return bytes;
    }
}
