namespace PromptLibrary;

internal static class ImagePreview
{
    internal static Bitmap Decode(byte[] bytes)
    {
        using var data = SkiaSharp.SKData.CreateCopy(bytes);
        using var codec = SkiaSharp.SKCodec.Create(data) ?? throw new Exception("返回内容不是支持的图片，可能是图片损坏或代理错误页。");
        if ((long)codec.Info.Width * codec.Info.Height > 40_000_000) throw new Exception("图片尺寸超过预览限制。");
        using var bitmap = SkiaSharp.SKBitmap.Decode(codec) ?? throw new Exception("图片解码失败。");
        using var image = SkiaSharp.SKImage.FromBitmap(bitmap);
        using var encoded = image.Encode(SkiaSharp.SKEncodedImageFormat.Png, 100);
        using var stream = new MemoryStream(encoded.ToArray());
        using var native = System.Drawing.Image.FromStream(stream);
        return new Bitmap(native);
    }

    internal static async Task<Bitmap?> Load(string? thumbnail, string? original, Func<string, Task<byte[]>> fetch, CancellationToken token)
    {
        Exception? last = null;
        foreach (string path in new[] { thumbnail, original }.Where(p => !string.IsNullOrWhiteSpace(p)).Cast<string>().Distinct())
        {
            token.ThrowIfCancellationRequested();
            try { return Decode(await fetch(path)); }
            catch (OperationCanceledException) { throw; }
            catch (Exception ex) { last = ex; }
        }
        if (last != null) throw new Exception("缩略图和原图均无法预览：" + last.Message, last);
        return null;
    }
}
