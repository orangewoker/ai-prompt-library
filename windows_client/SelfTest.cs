using System.Net;
using System.Text.Json;
namespace PromptLibrary;
static class SelfTest
{
    public static void Run()
    {
        var lines = new List<string>();
        try
        {
            ClipboardImageTests.Run(Check);
            Check(Api.Normalize("https://example.test/api/v1/") == "https://example.test", "服务地址规范化");
            var settings = new Settings(); settings.SetKey("test-only-key");
            Check(settings.GetKey() == "test-only-key" && !settings.EncryptedKey.Contains("test-only-key"), "Windows DPAPI 密钥加密往返");
            settings.Pending.Add(new Pending("https://example.test", 7, DateTime.UtcNow));
            Check(JsonSerializer.Deserialize<Settings>(JsonSerializer.Serialize(settings))!.Pending[0].Id == 7, "未完成任务持久化格式");
            using (var body = Api.UploadBody([1, 2, 3], "analyze", 1, 2, "vision", 3, ""))
            {
                var text = body.ReadAsStringAsync().GetAwaiter().GetResult();
                Check(text.Contains("analyze") && text.Contains("vision") && text.Contains("files"), "图片自动反推 multipart 字段");
            }
            using (var body = Api.UploadBody(null, "manual", 1, 0, "", 0, "测试提示词"))
                Check(body.ReadAsStringAsync().GetAwaiter().GetResult().Contains("测试提示词"), "纯提示词保存");
            try { Api.UploadBody([1], "analyze", 1, 0, "", 0, ""); throw new Exception("配置未校验"); } catch (Exception ex) when (ex.Message.Contains("自动反推需要")) { lines.Add("PASS 缺失模型配置拒绝上传"); }
            using var api = new Api("https://example.test", "test-only-key", new FakeHandler());
            Check(api.Send("assets/7").GetAwaiter().GetResult()["prompt_text"]!.ToString() == "prompt", "API 密钥请求与结果解析");
            try { api.GetImage("https://other.test/image.jpg", default).GetAwaiter().GetResult(); throw new Exception("跨站密钥未拦截"); } catch (Exception ex) when (ex.Message.Contains("其他站点")) { lines.Add("PASS 阻止跨站图片泄漏密钥"); }
            try { api.Send("denied").GetAwaiter().GetResult(); throw new Exception("未处理401"); } catch (Exception ex) when (ex.Message.Contains("访问密钥无效")) { lines.Add("PASS 401 错误诊断"); }
            using var sample = new SkiaSharp.SKBitmap(24, 16);
            sample.Erase(SkiaSharp.SKColors.CornflowerBlue);
            using var sampleImage = SkiaSharp.SKImage.FromBitmap(sample);
            foreach (var format in new[] { SkiaSharp.SKEncodedImageFormat.Webp, SkiaSharp.SKEncodedImageFormat.Png, SkiaSharp.SKEncodedImageFormat.Jpeg })
            {
                using var data = sampleImage.Encode(format, 90);
                using var decoded = ImagePreview.Decode(data.ToArray());
                Check(decoded.Width == 24 && decoded.Height == 16, format + " 真实编码解码");
                _ = decoded.GetPixel(0, 0);
            }
            using var png = sampleImage.Encode(SkiaSharp.SKEncodedImageFormat.Png, 100);
            var paths = new List<string>();
            using var fallback = ImagePreview.Load("bad.webp", "original.png", path => {
                paths.Add(path); return Task.FromResult(path == "bad.webp" ? System.Text.Encoding.UTF8.GetBytes("<html>error</html>") : png.ToArray());
            }, default).GetAwaiter().GetResult();
            Check(fallback?.Width == 24 && paths.SequenceEqual(new[] { "bad.webp", "original.png" }), "缩略图损坏时回退原图");
            Check(ImagePreview.Load(null, "", _ => throw new Exception("不应请求"), default).GetAwaiter().GetResult() == null, "纯文本素材无图片时正常返回");
            Check(!Api.AssetQuery(1, 0, "").Contains("category_id"), "全部分类不传分类限制");
            Check(Api.AssetQuery(2, 7, "人像 & 风格") == "assets?page=2&page_size=30&search=" + Uri.EscapeDataString("人像 & 风格") + "&category_id=7", "分类筛选与搜索分页组合");
            lines.Add("ALL TESTS PASSED");
        }
        catch (Exception ex) { lines.Add("FAIL " + ex); Environment.ExitCode = 1; }
        File.WriteAllLines(Path.Combine(AppContext.BaseDirectory, "self-test.txt"), lines);
        void Check(bool ok, string name) { if (!ok) throw new Exception(name); lines.Add("PASS " + name); }
    }
    sealed class FakeHandler : HttpMessageHandler
    {
        protected override Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken ct)
        {
            if (!request.Headers.TryGetValues("X-API-Key", out var keys) || keys.Single() != "test-only-key") throw new Exception("认证头错误");
            return Task.FromResult(request.RequestUri!.AbsolutePath.EndsWith("denied")
                ? new HttpResponseMessage(HttpStatusCode.Unauthorized) { Content = new StringContent("{}") }
                : new HttpResponseMessage(HttpStatusCode.OK) { Content = new StringContent("{\"id\":7,\"status\":\"completed\",\"prompt_text\":\"prompt\"}") });
        }
    }
}
