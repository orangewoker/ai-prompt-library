using System.Diagnostics;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text.Json.Nodes;

namespace PromptLibrary;

internal static class Program
{
    internal static readonly int ShowMessage = RegisterWindowMessage("AI-Lib.ShowWindow.v1");
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int RegisterWindowMessage(string name);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [STAThread]
    static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        if (args.Contains("--self-test")) { SelfTest.Run(); return; }
        using var mutex = new Mutex(true, "Local\\AI-Lib.Desktop", out bool first);
        if (!first) { PostMessage(new IntPtr(0xffff), ShowMessage, IntPtr.Zero, IntPtr.Zero); return; }
        Application.ThreadException += (_, e) => MessageBox.Show(e.Exception.Message, "AI-Lib");
        using var form = new MainForm(args.Contains("--smoke-ui"));
        Application.Run(form);
    }
}

public sealed class MainForm : Form
{
    readonly bool smoke;
    Settings settings = new();
    Api? api;
    readonly CancellationTokenSource lifetime = new();
    readonly NotifyIcon tray = new();
    readonly System.Windows.Forms.Timer poll = new() { Interval = 4000 };
    bool exiting, polling, connecting, uploading, resourcesDisposed;
    readonly TabControl tabs = new() { Dock = DockStyle.Fill, Padding = new Point(20, 10) };
    readonly Label status = new() { Dock = DockStyle.Bottom, Height = 48, Padding = new Padding(16, 10, 16, 4), ForeColor = Color.FromArgb(80, 85, 95), Text = "正在初始化…" };
    readonly TextBox server = new() { Text = "http://127.0.0.1:8765" };
    readonly TextBox key = new() { UseSystemPasswordChar = true };
    readonly ComboBox category = Combo(), provider = Combo(), model = Combo(), profile = Combo();
    readonly ComboBox mode = Combo();
    readonly PictureBox preview = new() { Dock = DockStyle.Fill, SizeMode = PictureBoxSizeMode.Zoom, BackColor = Color.FromArgb(242, 242, 247) };
    readonly TextBox manual = new() { Multiline = true, ScrollBars = ScrollBars.Vertical, PlaceholderText = "已有提示词可直接保存，也可与剪贴板图片一起保存", Dock = DockStyle.Fill };
    readonly TextBox result = new() { Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, Dock = DockStyle.Fill, BackColor = Color.White };
    readonly Label taskLabel = new() { Text = "反推结果会显示在这里", AutoSize = true };
    readonly Button upload = Button("上传并反推");
    readonly TextBox search = new() { Width = 260, PlaceholderText = "搜索文件名或提示词" };
    readonly ListView library = new() { Dock = DockStyle.Fill, View = View.Details, FullRowSelect = true, HideSelection = false, MultiSelect = false };
    readonly PictureBox assetImage = new() { Dock = DockStyle.Fill, SizeMode = PictureBoxSizeMode.Zoom, BackColor = Color.FromArgb(242, 242, 247) };
    readonly TextBox assetPrompt = new() { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, ScrollBars = ScrollBars.Vertical, BackColor = Color.White };
    readonly Label pages = new() { AutoSize = true, Padding = new Padding(6, 8, 6, 0) };
    byte[]? png;
    int page = 1, total, selectionVersion;
    int browseVersion;
    bool bindingLibrary;
    readonly ComboBox libraryCategory = Combo();
    readonly ListBox tasks = new() { Dock = DockStyle.Fill, DisplayMember = "Title" };
    readonly Dictionary<int, TaskRow> taskRows = [];
    [DllImport("user32.dll")] static extern bool RegisterHotKey(IntPtr hWnd, int id, uint modifiers, uint vk);
    [DllImport("user32.dll")] static extern bool UnregisterHotKey(IntPtr hWnd, int id);
    static ComboBox Combo() => new() { DropDownStyle = ComboBoxStyle.DropDownList, Dock = DockStyle.Fill };
    static Button Button(string title) => new() { Text = title, AutoSize = true, Height = 34, FlatStyle = FlatStyle.Flat, BackColor = Color.White, ForeColor = Color.FromArgb(0, 100, 220), Padding = new Padding(8, 3, 8, 3), Margin = new Padding(0, 3, 8, 3) };
    static FlowLayoutPanel Row(params Control[] controls)
    {
        var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = true, Margin = new Padding(0) };
        panel.Controls.AddRange(controls); return panel;
    }
    static TableLayoutPanel Grid(int rows)
    {
        var grid = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = rows, Padding = new Padding(14), BackColor = Color.White };
        grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100)); return grid;
    }
    static Control Field(string title, Control control)
    {
        var row = new TableLayoutPanel { Dock = DockStyle.Top, Height = 42, ColumnCount = 2 };
        row.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 82)); row.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        row.Controls.Add(new Label { Text = title, Dock = DockStyle.Fill, AutoEllipsis = true, Padding = new Padding(0, 6, 0, 0) }, 0, 0);
        control.Dock = DockStyle.Fill; row.Controls.Add(control, 1, 0); return row;
    }
    public MainForm(bool smoke)
    {
        this.smoke = smoke;
        Text = "AI-Lib · 在线提示词库"; Font = new Font("Microsoft YaHei UI", 9F);
        Size = new Size(780, 860); MinimumSize = new Size(640, 720); StartPosition = FormStartPosition.CenterScreen;
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath) ?? SystemIcons.Application; BackColor = Color.White;
        Controls.Add(tabs); Controls.Add(status);
        BuildCapture(); BuildLibrary(); BuildSettings();
        ApplyTheme(this);
        StyleTabs();
        var menu = new ContextMenuStrip();
        menu.Items.Add("打开小窗口    Ctrl+Alt+V", null, (_, _) => Reveal());
        menu.Items.Add("读取剪贴板图片", null, (_, _) => { Reveal(); tabs.SelectedIndex = 0; ReadClipboard(); });
        menu.Items.Add("浏览在线图库", null, async (_, _) => { Reveal(); tabs.SelectedIndex = 1; await Browse(); });
        menu.Items.Add("打开网页版图库", null, (_, _) => OpenWeb());
        menu.Items.Add("连接设置", null, (_, _) => { Reveal(); tabs.SelectedIndex = 2; });
        menu.Items.Add(new ToolStripSeparator());
        menu.Items.Add("退出 AI-Lib", null, (_, _) => ExitApp());
        tray.Icon = Icon; tray.Text = "AI-Lib · 点击打开 / 右键菜单"; tray.ContextMenuStrip = menu; tray.Visible = !smoke;
        tray.MouseClick += (_, e) => { if (e.Button == MouseButtons.Left) Reveal(); };
        tray.BalloonTipClicked += (_, _) => { Reveal(); tabs.SelectedIndex = 0; };
        poll.Tick += async (_, _) => await PollTasks();
        FormClosing += (_, e) => { if (!exiting && e.CloseReason == CloseReason.UserClosing) { e.Cancel = true; Hide(); } };
        Shown += async (_, _) =>
        {
            if (smoke) { await SmokeUi(); return; }
            try
            {
                settings = Store.Load(); server.Text = settings.Server; key.Text = settings.GetKey();
                if (key.Text.Length != 0) await Connect();
                else { tabs.SelectedIndex = 2; Say("首次使用：填写图库访问密钥，点击连接并保存。"); }
            }
            catch (Exception ex) { tabs.SelectedIndex = 2; Say("读取本机设置失败：" + ex.Message); }
            if (!RegisterHotKey(Handle, 1, 0x4003, 0x56)) Say("Ctrl+Alt+V 已被占用；仍可点击系统托盘打开窗口。");
            poll.Start();
        };
    }
    protected override void WndProc(ref Message m)
    {
        if (m.Msg == Program.ShowMessage || (m.Msg == 0x312 && m.WParam.ToInt32() == 1)) Reveal();
        base.WndProc(ref m);
    }
    void Reveal() { Show(); WindowState = FormWindowState.Normal; Activate(); BringToFront(); }
    void Say(string message) { if (!IsDisposed) status.Text = message; }
    void ExitApp() { exiting = true; Close(); }
    protected override void Dispose(bool disposing)
    {
        if (disposing && !resourcesDisposed) { resourcesDisposed = true; lifetime.Cancel(); poll.Stop(); poll.Dispose(); UnregisterHotKey(Handle, 1); tray.Visible = false; tray.Dispose(); api?.Dispose(); lifetime.Dispose(); preview.Image?.Dispose(); assetImage.Image?.Dispose(); }
        base.Dispose(disposing);
    }
    void BuildCapture()
    {
        var tab = new TabPage("剪贴板采集") { BackColor = Color.White }; tabs.TabPages.Add(tab);
        var grid = Grid(8); tab.Controls.Add(grid);
        foreach (var height in new[] { 48F, 110F, 156F, 54F, 48F, 28F, 64F }) grid.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
        grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        var paste = Button("粘贴图片"); paste.Click += (_, _) => ReadClipboard();
        var clear = Button("清除图片"); clear.Click += (_, _) => { png = null; var old = preview.Image; preview.Image = null; old?.Dispose(); Say("已清除本次图片。"); };
        grid.Controls.Add(Row(paste, clear, new Label { Text = "截图或复制图片后点击粘贴", AutoSize = true, Padding = new Padding(0, 10, 0, 0) }), 0, 0);
        grid.Controls.Add(preview, 0, 1);
        var choices = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 3 };
        choices.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50)); choices.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 50));
        choices.Controls.Add(Field("分类", category), 0, 0); choices.Controls.Add(Field("模式", mode), 1, 0);
        choices.Controls.Add(Field("服务", provider), 0, 1); choices.Controls.Add(Field("模型", model), 1, 1);
        choices.Controls.Add(Field("模板", profile), 0, 2); choices.SetColumnSpan(choices.GetControlFromPosition(0, 2)!, 2);
        mode.Items.AddRange(["上传并自动反推", "仅保存图片", "保存已有提示词"]); mode.SelectedIndex = 0;
        mode.SelectedIndexChanged += (_, _) => { upload.Text = mode.SelectedIndex == 0 ? "上传并反推" : "保存到图库"; };
        provider.SelectedIndexChanged += (_, _) => RenderModels();
        grid.Controls.Add(choices, 0, 2); grid.Controls.Add(manual, 0, 3);
        upload.Click += async (_, _) => await Upload();
        var copy = Button("复制反推结果"); copy.Click += (_, _) => CopyText(result.Text);
        grid.Controls.Add(Row(upload, copy), 0, 4); grid.Controls.Add(taskLabel, 0, 5);
        tasks.SelectedIndexChanged += (_, _) => { if (tasks.SelectedItem is TaskRow item) { taskLabel.Text = item.Title; result.Text = item.Text; } };
        grid.Controls.Add(tasks, 0, 6); grid.Controls.Add(result, 0, 7);
    }
    void BuildLibrary()
    {
        var tab = new TabPage("在线图库") { BackColor = Color.White }; tabs.TabPages.Add(tab);
        var grid = Grid(5); tab.Controls.Add(grid);
        grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 44));
        grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 48)); grid.RowStyles.Add(new RowStyle(SizeType.Percent, 42));
        grid.RowStyles.Add(new RowStyle(SizeType.Absolute, 48)); grid.RowStyles.Add(new RowStyle(SizeType.Percent, 58));
        var find = Button("搜索 / 刷新"); find.Click += async (_, _) => { page = 1; await Browse(); };
        search.KeyDown += async (_, e) => { if (e.KeyCode == Keys.Enter) { e.SuppressKeyPress = true; page = 1; await Browse(); } };
        libraryCategory.Items.Add(new Choice(0, "全部分类", new JsonObject())); libraryCategory.SelectedIndex = 0;
        libraryCategory.SelectedIndexChanged += async (_, _) => {
            if (bindingLibrary) return;
            page = 1;
            await Browse();
        };
        grid.Controls.Add(Field("分类", libraryCategory), 0, 0);
        grid.Controls.Add(Row(search, find), 0, 1);
        library.Columns.Add("编号", 56); library.Columns.Add("素材 / 提示词", 270); library.Columns.Add("分类", 92); library.Columns.Add("状态", 86);
        library.SelectedIndexChanged += async (_, _) => await ShowAsset(); grid.Controls.Add(library, 0, 2);
        var prev = Button("上一页"); prev.Click += async (_, _) => { if (page > 1) { page--; await Browse(); } };
        var next = Button("下一页"); next.Click += async (_, _) => { if (page * 30 < total) { page++; await Browse(); } };
        var copy = Button("复制提示词"); copy.Click += (_, _) => CopyText(assetPrompt.Text);
        grid.Controls.Add(Row(prev, next, pages, copy), 0, 3);
        var detail = new SplitContainer { Dock = DockStyle.Fill, Orientation = Orientation.Vertical,
            Size = new Size(650, 300), SplitterWidth = 10, SplitterDistance = 260, BackColor = Color.FromArgb(242, 244, 248) };
        detail.Panel1MinSize = 130; detail.Panel2MinSize = 180;
        detail.Panel1.Controls.Add(DetailCard("图片预览", assetImage));
        detail.Panel2.Controls.Add(DetailCard("完整提示词", assetPrompt));
        grid.Controls.Add(detail, 0, 4);
        library.BorderStyle = BorderStyle.None;
        library.Resize += (_, _) => {
            if (library.Columns.Count == 4) { library.Columns[0].Width = 52; library.Columns[2].Width = 100; library.Columns[3].Width = 76;
                library.Columns[1].Width = Math.Max(100, library.ClientSize.Width - 248); }
        };
        tabs.SelectedIndexChanged += async (_, _) => { if (tabs.SelectedIndex == 1 && api != null) await Browse(); };
    }
    static string StatusText(string? value) => value switch {
        "completed" => "已完成", "saved" => "已保存", "pending" => "排队中",
        "processing" => "反推中", "unprocessed" => "未反推", "failed" => "失败", _ => value ?? "" };
    static Control DetailCard(string title, Control content)
    {
        var card = new Panel { Dock = DockStyle.Fill, Padding = new Padding(12), BackColor = Color.White };
        var heading = new Label { Text = title, Dock = DockStyle.Top, Height = 32,
            Font = new Font("Microsoft YaHei UI", 9F, FontStyle.Bold), ForeColor = Color.FromArgb(95, 106, 124) };
        content.Dock = DockStyle.Fill;
        card.Controls.Add(content); card.Controls.Add(heading);
        return card;
    }
    static void ApplyTheme(Control root)
    {
        foreach (Control control in root.Controls)
        {
            if (control is Button button)
            {
                button.FlatStyle = FlatStyle.Flat; button.FlatAppearance.BorderSize = 0;
                button.BackColor = Color.FromArgb(232, 239, 251); button.ForeColor = Color.FromArgb(34, 99, 202);
                button.FlatAppearance.MouseOverBackColor = Color.FromArgb(216, 230, 251);
                button.FlatAppearance.MouseDownBackColor = Color.FromArgb(201, 220, 247);
                button.Cursor = Cursors.Hand;
            }
            if (control is TextBox text)
            {
                text.BorderStyle = BorderStyle.FixedSingle;
                text.BackColor = text.ReadOnly ? Color.FromArgb(248, 249, 252) : Color.White;
                text.ForeColor = Color.FromArgb(38, 48, 64);
            }
            if (control is ComboBox combo) { combo.FlatStyle = FlatStyle.Flat; combo.BackColor = Color.FromArgb(242, 245, 250); }
            if (control is ListView list) { list.BackColor = Color.White; list.ForeColor = Color.FromArgb(42, 52, 68); }
            if (control is ListBox box) { box.BorderStyle = BorderStyle.None; box.BackColor = Color.FromArgb(242, 245, 250); }
            ApplyTheme(control);
        }
    }
    void StyleTabs()
    {
        tabs.DrawMode = TabDrawMode.OwnerDrawFixed;
        tabs.ItemSize = new Size(132, 42); tabs.SizeMode = TabSizeMode.Fixed;
        tabs.DrawItem += (_, e) => {
            bool selected = e.Index == tabs.SelectedIndex;
            var rect = tabs.GetTabRect(e.Index);
            using var background = new SolidBrush(selected ? Color.White : Color.FromArgb(243, 245, 249));
            e.Graphics.FillRectangle(background, rect);
            TextRenderer.DrawText(e.Graphics, tabs.TabPages[e.Index].Text, Font, rect,
                selected ? Color.FromArgb(0, 100, 220) : Color.FromArgb(100, 110, 125), TextFormatFlags.HorizontalCenter | TextFormatFlags.VerticalCenter);
            if (selected) { using var pen = new Pen(Color.FromArgb(0, 112, 240), 3); e.Graphics.DrawLine(pen, rect.Left + 22, rect.Bottom - 3, rect.Right - 22, rect.Bottom - 3); }
        };
        status.BackColor = Color.FromArgb(243, 245, 249);
        assetPrompt.BorderStyle = BorderStyle.None;
        assetPrompt.Font = new Font("Microsoft YaHei UI", 10F);
        assetImage.BackColor = Color.FromArgb(246, 247, 250);
    }
    void BuildSettings()
    {
        var tab = new TabPage("连接设置") { BackColor = Color.White }; tabs.TabPages.Add(tab);
        var grid = Grid(7); tab.Controls.Add(grid);
        foreach (var height in new[] { 48F, 48F, 48F, 72F, 48F, 90F }) grid.RowStyles.Add(new RowStyle(SizeType.Absolute, height));
        grid.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        grid.Controls.Add(new Label { Text = "连接你的在线图库", Font = new Font(Font.FontFamily, 16, FontStyle.Bold), AutoSize = true }, 0, 0);
        grid.Controls.Add(Field("服务地址", server), 0, 1); grid.Controls.Add(Field("访问密钥", key), 0, 2);
        grid.Controls.Add(new Label { Text = "支持安装时的 API_KEY 或网页创建的 ComfyUI 访问密钥。\n密钥使用 Windows 当前用户加密保存，不保存账号密码。", Dock = DockStyle.Fill }, 0, 3);
        var connect = Button("连接并保存"); connect.Click += async (_, _) => await Connect();
        var web = Button("打开网页版"); web.Click += (_, _) => OpenWeb();
        grid.Controls.Add(Row(connect, web), 0, 4);
        grid.Controls.Add(new Label { Text = "左键托盘：打开窗口　｜　右键托盘：快捷菜单\nCtrl+Alt+V：随时唤出　｜　关闭窗口：隐藏到托盘\n自动反推在 NAS 上执行；关闭窗口不会中断。退出程序后，下次启动继续查结果。\n不会自动读取剪贴板，也不会自动设置开机启动。", Dock = DockStyle.Fill }, 0, 5);
    }
    static int Selected(ComboBox box) => (box.SelectedItem as Choice)?.Id ?? 0;
    void Bind(ComboBox box, JsonNode rows, int wanted)
    {
        box.Items.Clear();
        foreach (var node in rows.AsArray()) if (node is JsonObject obj && obj["enabled"]?.GetValue<bool>() != false)
            box.Items.Add(new Choice(obj["id"]!.GetValue<int>(), obj["name"]?.ToString() ?? "未命名", obj));
        var chosen = box.Items.Cast<Choice>().FirstOrDefault(c => c.Id == wanted);
        if (chosen != null) box.SelectedItem = chosen; else if (box.Items.Count == 1) box.SelectedIndex = 0;
    }
    void RenderModels()
    {
        model.Items.Clear();
        if (provider.SelectedItem is not Choice choice) return;
        if (choice.Data["models"] is JsonArray models) foreach (var item in models) if (item != null) model.Items.Add(item.ToString());
        if (model.Items.Count == 0 && choice.Data["model"] is JsonNode fallback) model.Items.Add(fallback.ToString());
        if (model.Items.Contains(settings.Model)) model.SelectedItem = settings.Model; else if (model.Items.Count == 1) model.SelectedIndex = 0;
    }
    async Task Connect()
    {
        if (connecting || uploading || polling) { Say("正在处理请求，请稍后连接。"); return; }
        connecting = true;
        Api? candidate = null;
        try
        {
            if (string.IsNullOrWhiteSpace(key.Text)) throw new Exception("请输入访问密钥。");
            Say("正在验证密钥和读取配置…"); candidate = new Api(server.Text, key.Text.Trim());
            var cats = await candidate.Send("categories?enabled_only=true", ct: lifetime.Token);
            var libraryCats = await candidate.Send("categories", ct: lifetime.Token);
            var providers = await candidate.Send("providers", ct: lifetime.Token);
            var profiles = await candidate.Send("prompt-profiles", ct: lifetime.Token);
            var oldServer = settings.Server;
            settings.Server = candidate.Server; settings.SetKey(key.Text.Trim());
            if (oldServer != settings.Server) { settings.Category = settings.Provider = settings.Profile = 0; settings.Model = ""; }
            Store.Save(settings); api?.Dispose(); api = candidate; candidate = null; selectionVersion++;
            Bind(category, cats, settings.Category); Bind(provider, providers, settings.Provider); Bind(profile, profiles, settings.Profile);
            bindingLibrary = true;
            libraryCategory.Items.Clear();
            libraryCategory.Items.Add(new Choice(0, "全部分类", new JsonObject()));
            foreach (var node in libraryCats.AsArray()) if (node is JsonObject obj)
                libraryCategory.Items.Add(new Choice(obj["id"]!.GetValue<int>(), obj["name"]?.ToString() ?? "未命名", obj));
            libraryCategory.SelectedIndex = 0; page = 1; browseVersion++;
            bindingLibrary = false;
            server.Text = settings.Server;
            Say("已连接 · 请选择默认分类与模型，即可采集。关闭窗口后仍驻留系统托盘。");
            foreach (var pending in settings.Pending.Where(p => p.Server == settings.Server)) UpdateTask(pending.Id, "等待恢复", "正在恢复上次的反推任务…", false);
            if (tabs.SelectedIndex == 2) tabs.SelectedIndex = 0;
        }
        catch (Exception ex) { Say("连接失败（原连接和凭据未主动清除）：" + ex.Message); }
        finally { candidate?.Dispose(); connecting = false; }
    }
    void ReadClipboard()
    {
        try
        {
            if (uploading) throw new Exception("正在上传，请等待本次提交完成。");
            if (!Clipboard.ContainsImage()) throw new Exception("剪贴板中没有图片。请截图或使用「复制图片」，不是复制图片地址。");
            using var image = Clipboard.GetImage() ?? throw new Exception("无法读取剪贴板图片。");
            using var stream = new MemoryStream(); image.Save(stream, ImageFormat.Png);
            if (stream.Length > 30 * 1024 * 1024) throw new Exception("图片超过 30 MB，请先缩小后重试。");
            png = stream.ToArray(); var old = preview.Image; preview.Image = new Bitmap(image); old?.Dispose();
            Say($"已读取 {image.Width} × {image.Height} 图片 · {png.Length / 1024:N0} KB。点击上传才会发送。");
        }
        catch (Exception ex) { Say(ex.Message); }
    }
    async Task Upload()
    {
        if (uploading || connecting) return;
        uploading = true; upload.Enabled = false;
        try
        {
            var current = api ?? throw new Exception("请先在连接设置中连接图库。");
            string uploadMode = mode.SelectedIndex switch { 1 => "image_only", 2 => "manual", _ => "analyze" };
            if (png == null && uploadMode != "manual") throw new Exception("请先粘贴图片。");
            using var body = Api.UploadBody(png, uploadMode, Selected(category), Selected(provider), model.Text, Selected(profile), manual.Text);
            settings.Category = Selected(category); settings.Provider = Selected(provider); settings.Model = model.Text; settings.Profile = Selected(profile); Store.Save(settings);
            Say("正在上传…请勿重复提交。");
            var response = await current.Send("assets/upload", body, lifetime.Token);
            if (response["items"] is JsonArray items && items.Count > 0)
            {
                var item = items[0]!; int id = item["id"]!.GetValue<int>();
                if (uploadMode == "analyze")
                {
                    if (!settings.Pending.Any(p => p.Server == current.Server && p.Id == id)) settings.Pending.Add(new Pending(current.Server, id, DateTime.UtcNow));
                    Store.Save(settings); UpdateTask(id, "反推中", "图片已上传，正在等待 NAS 返回完整提示词…", true);
                    Say($"素材 #{id} 已上传，后台反推中；可以关闭窗口。");
                }
                else { UpdateTask(id, "已保存", item["prompt_text"]?.ToString() ?? "图片已保存，未进行反推。", true); Say($"素材 #{id} 已保存。"); }
            }
            else if (response["duplicates"] is JsonArray duplicates && duplicates.Count > 0) Say("图片已存在，未重复上传。素材编号：" + (duplicates[0]?["asset_id"]?.ToString() ?? "无访问权限"));
            else throw new Exception(response["errors"]?.ToJsonString() ?? "没有返回素材。");
        }
        catch (TaskCanceledException) { Say("上传超时或已取消。请先在图库中检查是否已保存，避免重复上传。"); }
        catch (Exception ex) { Say("保存失败：" + ex.Message); }
        finally { uploading = false; if (!IsDisposed) upload.Enabled = true; }
    }
    void UpdateTask(int id, string state, string text, bool select)
    {
        if (!taskRows.TryGetValue(id, out var row)) { row = new TaskRow(id, state, text); taskRows[id] = row; tasks.Items.Insert(0, row); }
        else { int index = tasks.Items.IndexOf(row); row.State = state; row.Text = text; tasks.Items[index] = row; }
        if (select) tasks.SelectedItem = row;
        if (tasks.SelectedItem == row) { taskLabel.Text = row.Title; result.Text = row.Text; }
    }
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
                        string text = success ? item["prompt_text"]?.ToString() ?? "" : item["error_message"]?.ToString() ?? "分析未完成，请到网页查看。";
                        UpdateTask(pending.Id, success ? "已完成" : "未完成", text, false);
                        settings.Pending.Remove(pending); Store.Save(settings);
                        tray.ShowBalloonTip(6000, success ? "反推完成" : "反推失败", $"素材 #{pending.Id} · 点击托盘查看结果", success ? ToolTipIcon.Info : ToolTipIcon.Warning);
                        Say($"素材 #{pending.Id} {(success ? "已完成，选择任务即可复制提示词。" : "反推失败，请查看任务详情。")}");
                    }
                }
                catch (Exception ex) { Say("结果查询暂不可用，将自动重试：" + ex.Message); break; }
            }
        }
        finally { polling = false; }
    }
    async Task Browse()
    {
        if (connecting) return;
        int version = ++browseVersion;
        int requestedPage = page;
        int requestedCategory = Selected(libraryCategory);
        string requestedSearch = search.Text.Trim();
        selectionVersion++; library.Items.Clear(); assetPrompt.Clear();
        var priorImage = assetImage.Image; assetImage.Image = null; priorImage?.Dispose();
        try
        {
            var current = api ?? throw new Exception("请先连接图库。"); Say("正在读取在线图库…");
            var response = await current.Send(Api.AssetQuery(requestedPage, requestedCategory, requestedSearch), ct: lifetime.Token);
            if (current != api || version != browseVersion || IsDisposed) return;
            selectionVersion++; library.Items.Clear(); assetPrompt.Clear(); var old = assetImage.Image; assetImage.Image = null; old?.Dispose();
            total = response["total"]?.GetValue<int>() ?? 0;
            foreach (var item in response["items"]!.AsArray())
            {
                var row = new ListViewItem(item!["id"]!.ToString()) { Tag = item };
                row.SubItems.Add(item["original_filename"]?.ToString() is { Length: > 0 } name ? name : item["prompt_text"]?.ToString() ?? "纯提示词");
                row.SubItems.Add(item["category_name"]?.ToString()); row.SubItems.Add(StatusText(item["status"]?.ToString())); library.Items.Add(row);
            }
            pages.Text = $"{page} / {Math.Max(1, (int)Math.Ceiling(total / 30.0))}";
            Say($"共 {total} 条素材 · 选择一项查看图片和完整提示词。");
        }
        catch (Exception ex) { if (version == browseVersion && !IsDisposed) Say("读取图库失败：" + ex.Message); }
    }
    async Task ShowAsset()
    {
        int version = ++selectionVersion;
        if (library.SelectedItems.Count == 0 || api == null) return;
        var item = (JsonNode)library.SelectedItems[0].Tag!; var current = api;
        assetPrompt.Text = item["prompt_text"]?.ToString() ?? "";
        var previous = assetImage.Image; assetImage.Image = null; previous?.Dispose();
        try
        {
            var bitmap = await ImagePreview.Load(item["thumbnail_url"]?.ToString(), item["image_url"]?.ToString(),
                path => current.GetImage(path, lifetime.Token), lifetime.Token);
            if (version != selectionVersion || current != api || IsDisposed) { bitmap?.Dispose(); return; }
            assetImage.Image = bitmap;
            Say(bitmap == null ? "该素材只有提示词，暂无图片。" : "图片已加载，可复制完整提示词。");
        }
        catch (Exception ex) { if (version == selectionVersion) Say("缩略图加载失败，提示词仍可复制：" + ex.Message); }
    }
    void CopyText(string text)
    {
        try { if (string.IsNullOrWhiteSpace(text)) throw new Exception("暂无可复制的提示词。"); Clipboard.SetText(text); Say("已复制到剪贴板。"); }
        catch (Exception ex) { Say(ex.Message); }
    }
    void OpenWeb()
    {
        try { Process.Start(new ProcessStartInfo(Api.Normalize(settings.Server)) { UseShellExecute = true }); }
        catch (Exception ex) { Say(ex.Message); }
    }
    async Task SmokeUi()
    {
        category.Items.Add(new Choice(1, "网页采集", new JsonObject())); category.SelectedIndex = 0;
        UpdateTask(406, "已完成", "自然光人像，街边水果摊，浅景深，胶片色调。这里显示服务返回的完整反推提示词，支持一键复制。", true);
        using var bitmap = new Bitmap(600, 300); using (var g = Graphics.FromImage(bitmap)) { g.Clear(Color.FromArgb(226, 234, 245)); g.DrawString("剪贴板图片预览", new Font(Font.FontFamily, 20), Brushes.SlateGray, 170, 120); }
        preview.Image = new Bitmap(bitmap); Say("界面测试 · 不连接服务器，不读取真实剪贴板或密钥。");
        bindingLibrary = true;
        libraryCategory.Items.Add(new Choice(7, "网页 · People", new JsonObject())); libraryCategory.SelectedIndex = 1;
        bindingLibrary = false;
        tabs.SelectedIndex = 1;
        library.Items.Add(new ListViewItem(new[] { "407", "自然光人像 · 街边水果摊", "网页 · People", "已完成" }));
        library.Items.Add(new ListViewItem(new[] { "406", "胶片质感 · 城市漫步", "网页 · People", "已完成" }));
        pages.Text = "1 / 1";
        assetImage.Image = new Bitmap(bitmap);
        assetPrompt.Text = "自然光人像，街边水果摊，浅景深，柔和的胶片色调。\r\n\r\n背景以低饱和的蓝灰色和暖黄色为主，人物主体清晰，远景自然虚化。\r\n\r\n这里展示完整提示词，支持滚动查看与一键复制。左右分隔条可拖动调整宽度。";
        await Task.Delay(700);
        using var capture = new Bitmap(Width, Height); DrawToBitmap(capture, new Rectangle(Point.Empty, Size));
        capture.Save(Path.Combine(AppContext.BaseDirectory, "ui-preview.png"));
        ExitApp();
    }
    sealed class TaskRow(int id, string state, string text)
    {
        public int Id = id; public string State = state; public string Text = text;
        public string Title => $"#{Id} · {State}";
    }
}

