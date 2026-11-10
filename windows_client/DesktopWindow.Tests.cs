using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls.Primitives;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;

namespace PromptLibrary;

public partial class DesktopWindow
{
    async Task RunUiTests()
    {
        var report = new List<string>();
        string? storedBefore = File.Exists(Store.FilePath) ? File.ReadAllText(Store.FilePath) : null;
        try
        {
            var backend = new UiBackend();
            ApiFactory = (url, key) => new Api(url, key, backend);
            ServerBox.Text = "https://test.invalid"; KeyBox.Password = "test-only-key";
            await Connect();
            Check(api != null && ConnectionText.Text == "图库已连接", "密钥连接并绑定分类、模型、模板");
            Check(Selected(SaveCategory) == 0 && ModelBox.SelectedItem?.ToString() == "vision", "多个分类不擅自选择，单一模型自动选中");
            SaveCategory.SelectedItem = SaveCategory.Items.Cast<Choice>().Single(c => c.Id == 7);
            SetPage(1); await Browse();
            await WaitFor(() => AssetPreview.Source != null);
            Check(assets.Count == 2 && AssetPrompt.Text == "prompt-1", "图库自动选中素材并显示完整提示词");
            Check(AssetPreview.Source is BitmapImage bitmap && bitmap.PixelWidth == 24, "真实 WebP 解码显示到 WPF");
            binding = true;
            FilterCategory.SelectedItem = FilterCategory.Items.Cast<Choice>().Single(c => c.Id == 7);
            binding = false; var slower = Browse();
            binding = true; FilterCategory.SelectedItem = FilterCategory.Items.Cast<Choice>().Single(c => c.Id == 9); binding = false;
            await Browse(); await slower;
            Check(assets[0].Id == 900 && Selected(SaveCategory) == 7, "快速切换分类忽略过期响应且不改变保存分类");
            SearchBox.Text = "人像 & 色彩"; await Browse();
            Check(backend.LastQuery.Contains("category_id=9") && backend.LastQuery.Contains(Uri.EscapeDataString("人像 & 色彩")), "分类和中文搜索参数保留");
            var clipboard = ClipboardImage.FromDib(ClipboardImageTests.Dib());
            ClipboardReader = () => clipboard;
            ReadClipboard();
            Check(png != null && ClipboardPreview.Source == clipboard.Preview && StatusText.Text.Contains("已修复截图透明通道"), "粘贴修复零Alpha截图并显示实际待上传预览");
            ClipboardReader = () => throw new ClipboardImage.EmptyImageException();
            ReadClipboard();
            Check(png == null && ClipboardPreview.Source == null && StatusText.Text.Contains("完全透明"), "粘贴失败清除旧图片并明确报错，避免上传旧图或空白图");
            ClipboardReader = () => clipboard; ReadClipboard();
            CaptureMode.SelectedIndex = 0; await Upload();
            Check(backend.LastUploadedImage!.SequenceEqual(clipboard.Png), "真实粘贴入口到模拟HTTP上传与预览使用同一PNG字节");
            Check(settings.Pending.Count == 1 && taskRows[0].State == "反推中", "上传图片创建待查询任务");
            await PollTasks();
            Check(settings.Pending.Count == 0 && ResultText.Text == "完整反推提示词" && taskRows[0].State == "已完成", "异步反推完成后写入结果并清理待查询任务");
            CaptureMode.SelectedIndex = 1; await Upload();
            Check(taskRows[0].State == "已保存" && settings.Pending.Count == 0, "仅保存图片不创建反推任务");
            CaptureMode.SelectedIndex = 2; png = null; ManualPrompt.Text = "手动提示词"; await Upload();
            Check(taskRows[0].Text == "手动提示词", "纯提示词保存无需图片");
            var original = api; KeyBox.Password = "invalid"; await Connect();
            Check(ReferenceEquals(api, original) && StatusText.Text.Contains("原连接和凭据仍保留"), "错误密钥不覆盖原连接");
            SetPage(1); FilterCategory.IsDropDownOpen = true; UpdateLayout();
            var popup = FilterCategory.Template.FindName("PART_Popup", FilterCategory) as Popup;
            Check(popup?.IsOpen == true && popup.Child is FrameworkElement popupChild && popupChild.ActualWidth > 100, "圆角分类下拉菜单实际展开且有正常宽度");
            FilterCategory.IsDropDownOpen = false;
            Width = 720; Height = 690; await Dispatcher.InvokeAsync(UpdateLayout, DispatcherPriority.Render);
            Check(AssetPreview.ActualWidth > 120 && AssetPrompt.ActualWidth > 180 && AssetPrompt.ActualHeight > 80, $"最小窗口保持左右图片与提示词布局 ({AssetPreview.ActualWidth} / {AssetPrompt.ActualWidth} / {AssetPrompt.ActualHeight})");
            Check(tray.ContextMenuStrip?.Items.Count == 7, "托盘快捷菜单保留全部入口");
            Check(storedBefore == (File.Exists(Store.FilePath) ? File.ReadAllText(Store.FilePath) : null), "测试未修改真实配置和密钥文件");
            report.Add("ALL UI TESTS PASSED");
        }
        catch (Exception ex) { report.Add("FAIL " + ex); Environment.ExitCode = 1; }
        File.WriteAllLines(Path.Combine(AppContext.BaseDirectory, "ui-test.txt"), report);
        exiting = true; Close();
        void Check(bool value, string message) { if (!value) throw new Exception(message); report.Add("PASS " + message); }
    }
    static async Task WaitFor(Func<bool> ready)
    {
        var timeout = DateTime.UtcNow.AddSeconds(5);
        while (!ready()) { if (DateTime.UtcNow > timeout) throw new Exception("UI 等待超时"); await Task.Delay(20); }
    }
    sealed class UiBackend : HttpMessageHandler
    {
        public string LastQuery = "";
        public byte[]? LastUploadedImage;
        int nextId = 500;
        protected override async Task<HttpResponseMessage> SendAsync(HttpRequestMessage request, CancellationToken token)
        {
            if (request.Headers.GetValues("X-API-Key").Single() != "test-only-key") return Json("{}", HttpStatusCode.Unauthorized);
            var path = request.RequestUri!.AbsolutePath;
            if (path.EndsWith("categories")) return Json("[{\"id\":7,\"name\":\"人物\",\"enabled\":true},{\"id\":9,\"name\":\"空间\",\"enabled\":true}]");
            if (path.EndsWith("providers")) return Json("[{\"id\":1,\"name\":\"测试视觉服务\",\"models\":[\"vision\"],\"enabled\":true}]");
            if (path.EndsWith("prompt-profiles")) return Json("[{\"id\":1,\"name\":\"默认模板\",\"enabled\":true}]");
            if (path.StartsWith("/media/"))
            {
                using var bitmap = new SkiaSharp.SKBitmap(24, 16); bitmap.Erase(SkiaSharp.SKColors.Coral);
                using var image = SkiaSharp.SKImage.FromBitmap(bitmap); using var bytes = image.Encode(SkiaSharp.SKEncodedImageFormat.Webp, 90);
                return new HttpResponseMessage(HttpStatusCode.OK) { Content = new ByteArrayContent(bytes.ToArray()) };
            }
            if (path.EndsWith("assets/upload"))
            {
                var file = ((MultipartFormDataContent)request.Content!).SingleOrDefault(p => p.Headers.ContentDisposition?.Name?.Trim('"') == "files");
                LastUploadedImage = file == null ? null : await file.ReadAsByteArrayAsync(token);
                var body = await request.Content!.ReadAsStringAsync(token); int id = ++nextId;
                bool manual = body.Contains("manual"), imageOnly = body.Contains("image_only");
                return Json(new JsonObject { ["items"] = new JsonArray(new JsonObject { ["id"] = id, ["status"] = manual ? "saved" : imageOnly ? "unprocessed" : "pending", ["prompt_text"] = manual ? "手动提示词" : "" }) }.ToJsonString());
            }
            if (path.EndsWith("assets"))
            {
                var query = request.RequestUri.Query; LastQuery = query;
                int id = query.Contains("category_id=9") ? 900 : query.Contains("category_id=7") ? 700 : 1;
                await Task.Delay(id == 700 ? 150 : 20, token);
                var items = new JsonArray(); foreach (int assetId in new[] { id, id + 1 }) items.Add(new JsonObject { ["id"] = assetId, ["prompt_text"] = "prompt-" + assetId, ["original_filename"] = "test.webp", ["thumbnail_url"] = "/media/test.webp", ["image_url"] = "/media/test.jpg", ["status"] = "completed", ["category_name"] = "人物" });
                return Json(new JsonObject { ["total"] = 2, ["items"] = items }.ToJsonString());
            }
            if (path.Contains("assets/")) return Json("{\"status\":\"completed\",\"prompt_text\":\"完整反推提示词\"}");
            throw new Exception("未预期测试请求 " + request.RequestUri);
        }
        static HttpResponseMessage Json(string json, HttpStatusCode code = HttpStatusCode.OK) => new(code) { Content = new StringContent(json, Encoding.UTF8, "application/json") };
        protected override void Dispose(bool disposing) { /* Shared fake backend has no resources. */ }
    }
}


