using System.Collections.ObjectModel;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Input;
using System.Windows.Interop;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Windows.Threading;
using WpfApplication = System.Windows.Application;
using WpfClipboard = System.Windows.Clipboard;
using WinForms = System.Windows.Forms;
using WpfButton = System.Windows.Controls.Button;
using WpfCombo = System.Windows.Controls.ComboBox;
using WpfKeyEventArgs = System.Windows.Input.KeyEventArgs;
using WpfBrushes = System.Windows.Media.Brushes;
using IO = System.IO;

namespace PromptLibrary;

internal static class DesktopEntry
{
    internal static readonly int ShowMessage = RegisterWindowMessage("AI-Lib.ShowWindow.v1");
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [STAThread]
    public static void Main(string[] args)
    {
        if (args.Contains("--self-test")) { SelfTest.Run(); return; }
        bool smoke = args.Contains("--smoke-ui") || args.Contains("--ui-test");
        using var mutex = new Mutex(true, smoke ? "Local\\AI-Lib.UI-test" : "Local\\AI-Lib.Desktop", out bool first);
        if (!first) { PostMessage(new IntPtr(0xffff), ShowMessage, IntPtr.Zero, IntPtr.Zero); return; }
        WinForms.Application.EnableVisualStyles();
        var app = new WpfApplication { ShutdownMode = ShutdownMode.OnMainWindowClose };
        app.DispatcherUnhandledException += (_, e) => {
            IO.Directory.CreateDirectory(Store.DirectoryPath);
            IO.File.AppendAllText(IO.Path.Combine(Store.DirectoryPath, "desktop-error.log"), DateTime.Now + " " + e.Exception + Environment.NewLine);
            System.Windows.MessageBox.Show(e.Exception.Message, "AI-Lib"); e.Handled = true;
        };
        app.Run(new DesktopWindow(smoke || args.Contains("--ui-test"), args.Contains("--smoke-capture"), args.Contains("--smoke-settings"), args.Contains("--ui-test")));
    }
}

public sealed record AssetRow(int Id, string Title, string Category, string State, JsonNode Data);
public sealed record DesktopTask(int Id, string State, string Text)
{
    public override string ToString() => $"#{Id} · {State}";
}

public partial class DesktopWindow : Window
{
    readonly bool smoke, smokeCapture, smokeSettings, uiTest;
    internal Func<string, string, Api> ApiFactory = (server, key) => new Api(server, key);
    Settings settings = new();
    Api? api;
    readonly CancellationTokenSource lifetime = new();
    readonly WinForms.NotifyIcon tray = new();
    readonly DispatcherTimer poll = new() { Interval = TimeSpan.FromSeconds(4) };
    readonly ObservableCollection<AssetRow> assets = [];
    readonly ObservableCollection<DesktopTask> taskRows = [];
    HwndSource? source;
    bool exiting, connecting, uploading, polling, binding;
    int page = 1, total, browseVersion, selectionVersion, currentPage;
    byte[]? png;
    internal Func<PreparedClipboardImage> ClipboardReader = ClipboardImage.Read;
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    public DesktopWindow(bool smoke = false, bool smokeCapture = false, bool smokeSettings = false, bool uiTest = false)
    {
        this.smoke = smoke; this.smokeCapture = smokeCapture; this.smokeSettings = smokeSettings; this.uiTest = uiTest;
        InitializeComponent();
        AssetList.ItemsSource = assets; TaskBox.ItemsSource = taskRows;
        CaptureMode.SelectedIndex = 0;
        Bind(FilterCategory, [], 0, true); Bind(SaveCategory, [], 0);
        Bind(ProviderBox, [], 0); Bind(ProfileBox, [], 0);
        SetupTray(); SetPage(0);
        Loaded += OnLoaded;
        Closing += OnClosing;
        Closed += OnClosed;
        poll.Tick += async (_, _) => await PollTasks();
        StateChanged += (_, _) => { if (WindowState == WindowState.Minimized && !smoke) Hide(); };
    }
    async void OnLoaded(object sender, RoutedEventArgs e)
    {
        source = HwndSource.FromHwnd(new WindowInteropHelper(this).Handle); source?.AddHook(MessageHook);
        if (uiTest) { await RunUiTests(); return; }
        if (smoke) { await SmokeUi(); return; }
        try
        {
            settings = Store.Load(); ServerBox.Text = settings.Server; KeyBox.Password = settings.GetKey();
            if (KeyBox.Password.Length > 0) await Connect();
            else { SetPage(2); Say("首次使用：填写图库访问密钥，点击连接并保存。"); }
        }
        catch (Exception ex) { SetPage(2); Say("读取本机配置失败：" + ex.Message); }
        if (!RegisterHotKey(new WindowInteropHelper(this).Handle, 1, 0x4003, 0x56)) Say("Ctrl+Alt+V 已被占用，仍可通过托盘打开窗口。");
        poll.Start();
    }
    IntPtr MessageHook(IntPtr hwnd, int msg, IntPtr wp, IntPtr lp, ref bool handled)
    {
        if (msg == DesktopEntry.ShowMessage || (msg == 0x312 && wp.ToInt32() == 1)) { Reveal(); handled = true; }
        return IntPtr.Zero;
    }
    void SetupTray()
    {
        using var icon = System.Drawing.Icon.ExtractAssociatedIcon(Environment.ProcessPath ?? "");
        tray.Icon = icon != null ? (System.Drawing.Icon)icon.Clone() : System.Drawing.SystemIcons.Application;
        tray.Text = "AI-Lib · 左键打开 / 右键菜单";
        var menu = new WinForms.ContextMenuStrip();
        menu.Items.Add("打开小窗口    Ctrl+Alt+V", null, (_, _) => Dispatcher.Invoke(Reveal));
        menu.Items.Add("读取剪贴板图片", null, (_, _) => Dispatcher.Invoke(() => { Reveal(); SetPage(0); ReadClipboard(); }));
        menu.Items.Add("浏览在线图库", null, (_, _) => Dispatcher.Invoke(async () => { Reveal(); SetPage(1); await Browse(); }));
        menu.Items.Add("打开网页版图库", null, (_, _) => Dispatcher.Invoke(OpenWeb));
        menu.Items.Add("连接设置", null, (_, _) => Dispatcher.Invoke(() => { Reveal(); SetPage(2); }));
        menu.Items.Add(new WinForms.ToolStripSeparator());
        menu.Items.Add("退出 AI-Lib", null, (_, _) => Dispatcher.Invoke(() => { exiting = true; Close(); }));
        tray.ContextMenuStrip = menu; tray.Visible = !smoke;
        tray.MouseClick += (_, e) => { if (e.Button == WinForms.MouseButtons.Left) Dispatcher.Invoke(Reveal); };
        tray.BalloonTipClicked += (_, _) => Dispatcher.Invoke(() => { Reveal(); SetPage(0); });
    }
    void Reveal() { Show(); if (WindowState == WindowState.Minimized) WindowState = WindowState.Normal; Activate(); }
    void OnClosing(object? sender, CancelEventArgs e) { if (!exiting && !smoke) { e.Cancel = true; Hide(); } }
    void OnClosed(object? sender, EventArgs e)
    {
        exiting = true; lifetime.Cancel(); poll.Stop();
        if (source != null) { UnregisterHotKey(source.Handle, 1); source.RemoveHook(MessageHook); }
        tray.Visible = false; tray.Icon?.Dispose(); tray.ContextMenuStrip?.Dispose(); tray.Dispose(); api?.Dispose(); lifetime.Dispose();
    }
    void PersistSettings() { if (!smoke) Store.Save(settings); }
    void Say(string text) { if (!exiting) StatusText.Text = text; }
    void Busy(bool value) { BusyBar.Visibility = value ? Visibility.Visible : Visibility.Collapsed; }
    void SetPage(int index)
    {
        currentPage = index;
        CapturePage.Visibility = index == 0 ? Visibility.Visible : Visibility.Collapsed;
        LibraryPage.Visibility = index == 1 ? Visibility.Visible : Visibility.Collapsed;
        SettingsPage.Visibility = index == 2 ? Visibility.Visible : Visibility.Collapsed;
        var buttons = new[] { CaptureNav, LibraryNav, SettingsNav };
        for (int i = 0; i < buttons.Length; i++)
        {
            buttons[i].Background = i == index ? WpfBrushes.White : WpfBrushes.Transparent;
            buttons[i].BorderBrush = i == index ? Brush("#DFE2E8") : WpfBrushes.Transparent;
            buttons[i].Foreground = Brush(i == index ? "#30343D" : "#858A95");
        }
    }
    static SolidColorBrush Brush(string color) => new((System.Windows.Media.Color)System.Windows.Media.ColorConverter.ConvertFromString(color));
    void DragHeader(object sender, MouseButtonEventArgs e) { if (e.ClickCount == 2) ToggleMaximize(); else if (e.LeftButton == MouseButtonState.Pressed) DragMove(); }
    void ToggleMaximize() => WindowState = WindowState == WindowState.Maximized ? WindowState.Normal : WindowState.Maximized;
    void MinimizeClick(object s, RoutedEventArgs e) => WindowState = WindowState.Minimized;
    void MaximizeClick(object s, RoutedEventArgs e) => ToggleMaximize();
    void CloseClick(object s, RoutedEventArgs e) => Close();
    void CaptureNavClick(object s, RoutedEventArgs e) => SetPage(0);
    async void LibraryNavClick(object s, RoutedEventArgs e) { SetPage(1); if (!smoke) await Browse(); }
    void SettingsNavClick(object s, RoutedEventArgs e) => SetPage(2);
    void OpenWebClick(object s, RoutedEventArgs e) => OpenWeb();
    void OpenWeb()
    {
        try { Process.Start(new ProcessStartInfo(Api.Normalize(settings.Server)) { UseShellExecute = true }); }
        catch (Exception ex) { Say(ex.Message); }
    }
    static int Selected(WpfCombo box) => (box.SelectedItem as Choice)?.Id ?? 0;
    void Bind(WpfCombo box, JsonArray rows, int wanted, bool all = false)
    {
        box.Items.Clear();
        box.Items.Add(new Choice(0, all ? "全部分类" : box == SaveCategory ? "选择保存分类" : box == ProviderBox ? "选择 AI 服务" : "选择反推模板", new JsonObject()));
        foreach (var node in rows) if (node is JsonObject obj && (all || obj["enabled"]?.GetValue<bool>() != false))
            box.Items.Add(new Choice(obj["id"]!.GetValue<int>(), obj["name"]?.ToString() ?? "未命名", obj));
        box.SelectedItem = (wanted > 0 ? box.Items.Cast<Choice>().FirstOrDefault(item => item.Id == wanted) : null) ?? box.Items[all || box.Items.Count != 2 ? 0 : 1];
    }
    void ProviderChanged(object s, SelectionChangedEventArgs e)
    {
        if (ModelBox == null) return;
        ModelBox.Items.Clear();
        if (ProviderBox.SelectedItem is Choice choice && choice.Id != 0)
        {
            if (choice.Data["models"] is JsonArray rows) foreach (var row in rows) if (row != null) ModelBox.Items.Add(row.ToString());
            if (ModelBox.Items.Count == 0 && choice.Data["model"] is JsonNode fallback) ModelBox.Items.Add(fallback.ToString());
        }
        if (ModelBox.Items.Contains(settings.Model)) ModelBox.SelectedItem = settings.Model;
        else if (ModelBox.Items.Count == 1) ModelBox.SelectedIndex = 0;
    }
    void ModeChanged(object s, SelectionChangedEventArgs e)
    {
        if (UploadButton != null) UploadButton.Content = CaptureMode.SelectedIndex == 0 ? "上传并反推  ↗" : "保存到图库  ↗";
    }
    async void ConnectClick(object s, RoutedEventArgs e) => await Connect();
    async Task Connect()
    {
        if (connecting || uploading || polling) { Say("当前请求尚未完成，请稍后连接。"); return; }
        connecting = true; ConnectButton.IsEnabled = false; Busy(true); Api? candidate = null;
        try
        {
            if (string.IsNullOrWhiteSpace(KeyBox.Password)) throw new Exception("请输入图库访问密钥。");
            Say("正在验证密钥、同步分类与模型配置…");
            candidate = ApiFactory(ServerBox.Text, KeyBox.Password.Trim());
            var categories = await candidate.Send("categories", ct: lifetime.Token);
            var providers = await candidate.Send("providers", ct: lifetime.Token);
            var profiles = await candidate.Send("prompt-profiles", ct: lifetime.Token);
            string previousServer = settings.Server;
            settings.Server = candidate.Server; settings.SetKey(KeyBox.Password.Trim());
            if (previousServer != settings.Server) { settings.Category = settings.Provider = settings.Profile = 0; settings.Model = ""; }
            PersistSettings();
            api?.Dispose(); api = candidate; candidate = null;
            binding = true;
            Bind(FilterCategory, categories.AsArray(), 0, true);
            Bind(SaveCategory, categories.AsArray(), settings.Category);
            Bind(ProviderBox, providers.AsArray(), settings.Provider);
            Bind(ProfileBox, profiles.AsArray(), settings.Profile);
            binding = false; page = 1; browseVersion++; selectionVersion++;
            assets.Clear(); AssetPreview.Source = null; AssetPrompt.Clear(); ImageHint.Visibility = Visibility.Visible;
            taskRows.Clear();
            foreach (var pending in settings.Pending.Where(p => p.Server == settings.Server)) UpdateTask(pending.Id, "等待恢复", "正在恢复上次的反推任务…", false);
            ServerBox.Text = settings.Server; ConnectionText.Text = "图库已连接"; ConnectionDot.Fill = Brush("#8A9B7D");
            Say("连接成功 · 密钥已在本机加密保存。");
            if (currentPage == 2) SetPage(0);
        }
        catch (Exception ex) { Say("连接失败，原连接和凭据仍保留：" + ex.Message); }
        finally { binding = false; candidate?.Dispose(); connecting = false; ConnectButton.IsEnabled = true; Busy(false); }
    }
    void PasteClick(object s, RoutedEventArgs e) => ReadClipboard();
    void ClearClick(object s, RoutedEventArgs e)
    {
        if (uploading) return;
        png = null; ClipboardPreview.Source = null; PasteHint.Visibility = Visibility.Visible;
        ClipboardInfo.Text = "不会自动读取或上传剪贴板";
    }
    void ReadClipboard()
    {
        if (uploading) { Say("正在上传，请等待本次提交完成。"); return; }
        // A failed paste must not silently leave the previous image queued for upload.
        ClearClick(this, new RoutedEventArgs());
        try
        {
            var image = ClipboardReader();
            png = image.Png; ClipboardPreview.Source = image.Preview; PasteHint.Visibility = Visibility.Collapsed;
            ClipboardInfo.Text = $"{image.Preview.PixelWidth} × {image.Preview.PixelHeight}  ·  {png.Length / 1024:N0} KB";
            Say(image.RepairedAlpha ? "已修复截图透明通道。请确认左侧预览后再上传。" : "图片已就绪。确认左侧预览、分类和模型后，点击上传。");
        }
        catch (Exception ex) { Say(ex.Message); }
    }
    async void UploadClick(object s, RoutedEventArgs e) => await Upload();
    async Task Upload()
    {
        if (uploading || connecting) return;
        uploading = true; UploadButton.IsEnabled = false; Busy(true);
        try
        {
            var current = api ?? throw new Exception("请先在连接设置中连接图库。");
            string mode = CaptureMode.SelectedIndex switch { 1 => "image_only", 2 => "manual", _ => "analyze" };
            if (png == null && mode != "manual") throw new Exception("请先粘贴图片。");
            using var body = Api.UploadBody(png, mode, Selected(SaveCategory), Selected(ProviderBox), ModelBox.SelectedItem?.ToString() ?? "", Selected(ProfileBox), ManualPrompt.Text);
            settings.Category = Selected(SaveCategory); settings.Provider = Selected(ProviderBox); settings.Profile = Selected(ProfileBox); settings.Model = ModelBox.SelectedItem?.ToString() ?? ""; PersistSettings();
            UploadButton.Content = "正在上传…"; Say("正在上传图片，请勿重复提交…");
            var response = await current.Send("assets/upload", body, lifetime.Token);
            if (response["items"] is JsonArray items && items.Count > 0)
            {
                var item = items[0]!; int id = item["id"]!.GetValue<int>();
                if (mode == "analyze")
                {
                    if (!settings.Pending.Any(p => p.Server == current.Server && p.Id == id)) settings.Pending.Add(new Pending(current.Server, id, DateTime.UtcNow));
                    PersistSettings(); UpdateTask(id, "反推中", "图片已上传，正在等待 NAS 返回完整提示词…", true);
                    Say($"素材 #{id} 已上传，后台反推中。可以关闭窗口，任务仍会继续。");
                }
                else { UpdateTask(id, "已保存", item["prompt_text"]?.ToString() ?? "图片已保存，本次未进行反推。", true); Say($"素材 #{id} 已保存。"); }
            }
            else if (response["duplicates"] is JsonArray duplicates && duplicates.Count > 0) Say("图片已存在，未重复上传。素材编号：" + (duplicates[0]?["asset_id"]?.ToString() ?? "无访问权限"));
            else throw new Exception(response["errors"]?.ToJsonString() ?? "没有返回素材。");
        }
        catch (TaskCanceledException) { Say("上传超时或已取消，请先检查图库是否已保存，避免重复上传。"); }
        catch (Exception ex) { Say("保存失败：" + ex.Message); }
        finally { uploading = false; if (!exiting) { UploadButton.IsEnabled = true; ModeChanged(this, null!); Busy(false); } }
    }
    void UpdateTask(int id, string state, string text, bool select)
    {
        var task = new DesktopTask(id, state, text);
        int index = taskRows.ToList().FindIndex(row => row.Id == id);
        bool selected = TaskBox.SelectedItem is DesktopTask previous && previous.Id == id;
        if (index >= 0) taskRows[index] = task; else taskRows.Insert(0, task);
        if (select || selected || TaskBox.SelectedIndex < 0) TaskBox.SelectedItem = task;
    }
    void TaskSelected(object s, SelectionChangedEventArgs e) { if (TaskBox.SelectedItem is DesktopTask task) ResultText.Text = task.Text; }
    async Task PollTasks()
    {
        if (polling || connecting || api == null || exiting) return;
        polling = true; var current = api;
        try
        {
            foreach (var pending in settings.Pending.Where(p => p.Server == current.Server).ToArray())
            {
                try
                {
                    var item = await current.Send("assets/" + pending.Id, ct: lifetime.Token);
                    var state = item["status"]?.ToString();
                    if (state is "completed" or "failed" or "saved" or "unprocessed")
                    {
                        bool success = state is "completed" or "saved";
                        string text = success ? item["prompt_text"]?.ToString() ?? "" : item["error_message"]?.ToString() ?? "未完成，请到网页查看任务。";
                        UpdateTask(pending.Id, success ? "已完成" : "未完成", text, false);
                        settings.Pending.Remove(pending); PersistSettings();
                        if (!smoke) tray.ShowBalloonTip(6000, success ? "反推完成" : "反推失败", $"素材 #{pending.Id} · 点击托盘查看结果", success ? WinForms.ToolTipIcon.Info : WinForms.ToolTipIcon.Warning);
                        Say($"素材 #{pending.Id} {(success ? "已完成，选择任务即可复制提示词。" : "反推失败，详情见最近任务。")}");
                    }
                }
                catch (Exception ex) { if (!exiting) Say("结果查询暂不可用，将自动重试：" + ex.Message); break; }
            }
        }
        finally { polling = false; }
    }
    async void FilterChanged(object s, SelectionChangedEventArgs e) { if (binding || !IsLoaded || smoke) return; page = 1; await Browse(); }
    async void SearchClick(object s, RoutedEventArgs e) { page = 1; await Browse(); }
    async void SearchKeyDown(object s, WpfKeyEventArgs e) { if (e.Key == Key.Enter) { e.Handled = true; page = 1; await Browse(); } }
    async void PreviousClick(object s, RoutedEventArgs e) { if (page > 1) { page--; await Browse(); } }
    async void NextClick(object s, RoutedEventArgs e) { if (page * 30 < total) { page++; await Browse(); } }
    static string StateLabel(string? value) => value switch { "completed" => "已完成", "saved" => "已保存", "pending" => "排队中", "processing" => "反推中", "failed" => "失败", "unprocessed" => "未反推", _ => value ?? "" };
    async Task Browse()
    {
        if (connecting || (smoke && !uiTest)) return;
        int version = ++browseVersion, requestedPage = page;
        int requestedCategory = Selected(FilterCategory); string query = SearchBox.Text.Trim();
        selectionVersion++; assets.Clear(); AssetPrompt.Clear(); AssetPreview.Source = null; ImageHint.Visibility = Visibility.Visible;
        Busy(true);
        try
        {
            var current = api ?? throw new Exception("请先连接图库。"); Say("正在读取在线图库…");
            var response = await current.Send(Api.AssetQuery(requestedPage, requestedCategory, query), ct: lifetime.Token);
            if (current != api || version != browseVersion || exiting) return;
            total = response["total"]?.GetValue<int>() ?? 0;
            foreach (var item in response["items"]!.AsArray())
            {
                if (item == null) continue;
                assets.Add(new AssetRow(item["id"]!.GetValue<int>(), item["original_filename"]?.ToString() is { Length: > 0 } name ? name : item["prompt_text"]?.ToString() ?? "纯提示词", item["category_name"]?.ToString() ?? "", StateLabel(item["status"]?.ToString()), item));
            }
            PageText.Text = $"{requestedPage} / {Math.Max(1, (int)Math.Ceiling(total / 30.0))}";
            LibraryCount.Text = $"共 {total:N0} 份灵感";
            Say(total == 0 ? "没有匹配的素材，试试其他分类或关键词。" : $"已同步 {total} 条素材，选择一项查看完整提示词。");
            if (assets.Count > 0) AssetList.SelectedIndex = 0;
        }
        catch (Exception ex) { if (version == browseVersion && !exiting) Say("读取图库失败：" + ex.Message); }
        finally { if (version == browseVersion && !exiting) Busy(false); }
    }
    async void AssetSelected(object s, SelectionChangedEventArgs e) => await LoadSelectedAsset();
    async Task LoadSelectedAsset()
    {
        int version = ++selectionVersion;
        if (AssetList.SelectedItem is not AssetRow row) return;
        AssetPrompt.Text = row.Data["prompt_text"]?.ToString() ?? "";
        AssetPreview.Source = null; ImageHint.Text = "正在读取图片…"; ImageHint.Visibility = Visibility.Visible;
        if (smoke && !uiTest) return;
        var current = api; if (current == null) return;
        try
        {
            var decoded = await ImagePreview.Load(row.Data["thumbnail_url"]?.ToString(), row.Data["image_url"]?.ToString(), path => current.GetImage(path, lifetime.Token), lifetime.Token);
            using (decoded)
            {
                if (version != selectionVersion || current != api || exiting) return;
                if (decoded == null) { ImageHint.Text = "纯提示词素材，暂无图片"; return; }
                using var stream = new IO.MemoryStream(); decoded.Save(stream, System.Drawing.Imaging.ImageFormat.Png); stream.Position = 0;
                var bitmap = new BitmapImage(); bitmap.BeginInit(); bitmap.CacheOption = BitmapCacheOption.OnLoad; bitmap.StreamSource = stream; bitmap.EndInit(); bitmap.Freeze();
                AssetPreview.Source = bitmap; ImageHint.Visibility = Visibility.Collapsed;
                Say($"素材 #{row.Id} · 图片已加载，可复制完整提示词。");
            }
        }
        catch (Exception ex) { if (version == selectionVersion && !exiting) { ImageHint.Text = "图片暂不可用"; Say("图片加载失败，提示词仍可复制：" + ex.Message); } }
    }
    void CopyAssetClick(object s, RoutedEventArgs e) => Copy(AssetPrompt.Text);
    void CopyResultClick(object s, RoutedEventArgs e) => Copy(ResultText.Text);
    void Copy(string text)
    {
        try { if (string.IsNullOrWhiteSpace(text)) throw new Exception("暂无可复制的提示词。"); WpfClipboard.SetText(text); Say("完整提示词已复制到剪贴板。"); }
        catch (Exception ex) { Say(ex.Message); }
    }
    async Task SmokeUi()
    {
        binding = true;
        var categories = JsonNode.Parse("[{\"id\":7,\"name\":\"网页 · People\",\"enabled\":true},{\"id\":9,\"name\":\"建筑与空间\",\"enabled\":true}]")!.AsArray();
        Bind(FilterCategory, categories, 7, true); Bind(SaveCategory, categories, 7);
        Bind(ProviderBox, JsonNode.Parse("[{\"id\":1,\"name\":\"视觉分析服务\",\"models\":[\"vision-model\"],\"enabled\":true}]")!.AsArray(), 1);
        Bind(ProfileBox, JsonNode.Parse("[{\"id\":1,\"name\":\"完整画面反推\",\"enabled\":true}]")!.AsArray(), 1);
        binding = false;
        string prompt = "自然光人像，街边水果摊，柔和的胶片色调。\n\n画面以低饱和的蓝灰色与暖黄色为主。主体清晰，背景自然虚化，细腻的光线勾勒出人物轮廓。\n\n采用平视构图，中景，浅景深。保留真实的皮肤纹理与自然的生活气息。\n\n关键词：自然光 · 胶片质感 · 街头摄影";
        var data = new JsonObject { ["prompt_text"] = prompt };
        assets.Add(new AssetRow(407, "街边水果摊 · 自然光与胶片色彩", "网页 · People", "已完成", data));
        assets.Add(new AssetRow(406, "午后街角 · 一次城市漫步", "网页 · People", "已完成", data));
        assets.Add(new AssetRow(405, "温柔的光线，日常的片刻", "网页 · People", "已保存", data));
        AssetList.SelectedIndex = 0;
        var drawing = new DrawingVisual();
        using (var dc = drawing.RenderOpen())
        {
            dc.DrawRectangle(Brush("#E3E8E6"), null, new Rect(0, 0, 360, 420));
            dc.DrawRoundedRectangle(Brush("#CBD5CF"), null, new Rect(25, 35, 310, 345), 16, 16);
            dc.DrawEllipse(Brush("#A7B8AB"), null, new System.Windows.Point(320, 70), 130, 130);
            dc.DrawRoundedRectangle(Brush("#91A59A"), null, new Rect(35, 270, 290, 130), 30, 30);
            dc.DrawEllipse(Brush("#DEC9B6"), null, new System.Windows.Point(173, 155), 44, 52);
            dc.DrawRoundedRectangle(Brush("#414F4D"), null, new Rect(113, 205, 126, 180), 46, 46);
        }
        var image = new RenderTargetBitmap(360, 420, 96, 96, PixelFormats.Pbgra32); image.Render(drawing); image.Freeze();
        AssetPreview.Source = image; ImageHint.Visibility = Visibility.Collapsed;
        ClipboardPreview.Source = image; PasteHint.Visibility = Visibility.Collapsed; ClipboardInfo.Text = "360 × 420  ·  图片预览";
        UpdateTask(407, "已完成", prompt, true);
        LibraryCount.Text = "共 28 份灵感"; PageText.Text = "1 / 1";
        ConnectionText.Text = "图库已连接"; ConnectionDot.Fill = Brush("#8A9B7D");
        Say("界面预览 · 模拟数据，不连接真实服务或读取密钥。");
        SetPage(smokeSettings ? 2 : smokeCapture ? 0 : 1);
        await Task.Delay(600); UpdateLayout();
        var capture = new RenderTargetBitmap((int)ActualWidth, (int)ActualHeight, 96, 96, PixelFormats.Pbgra32); capture.Render(this);
        var encoder = new PngBitmapEncoder(); encoder.Frames.Add(BitmapFrame.Create(capture));
        using (var file = IO.File.Create(IO.Path.Combine(AppContext.BaseDirectory, smokeSettings ? "ui-settings.png" : smokeCapture ? "ui-capture.png" : "ui-preview.png"))) encoder.Save(file);
        exiting = true; Close();
    }
}

