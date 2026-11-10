using System.Net;
using System.Net.Http.Headers;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace PromptLibrary;

public sealed record Choice(int Id, string Name, JsonObject Data)
{
    public override string ToString() => Name;
}
public sealed class Settings
{
    public string Server { get; set; } = "http://127.0.0.1:8765";
    public string EncryptedKey { get; set; } = "";
    public int Category { get; set; }
    public int Provider { get; set; }
    public string Model { get; set; } = "";
    public int Profile { get; set; }
    public List<Pending> Pending { get; set; } = [];
    public string GetKey() => EncryptedKey.Length == 0 ? "" : Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(EncryptedKey), null, DataProtectionScope.CurrentUser));
    public void SetKey(string key) => EncryptedKey = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(key), null, DataProtectionScope.CurrentUser));
}
public sealed record Pending(string Server, int Id, DateTime Added);
public static class Store
{
    public static readonly string DirectoryPath = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "AI-Lib");
    public static string FilePath => Path.Combine(DirectoryPath, "settings.json");
    public static Settings Load() => File.Exists(FilePath) ? JsonSerializer.Deserialize<Settings>(File.ReadAllText(FilePath)) ?? new() : new();
    public static void Save(Settings settings)
    {
        Directory.CreateDirectory(DirectoryPath);
        File.WriteAllText(FilePath + ".tmp", JsonSerializer.Serialize(settings, new JsonSerializerOptions { WriteIndented = true }));
        File.Move(FilePath + ".tmp", FilePath, true);
    }
}
public sealed class Api : IDisposable
{
    readonly HttpClient client;
    readonly string key;
    public string Server { get; }
    public Api(string server, string key, HttpMessageHandler? handler = null)
    {
        Server = Normalize(server); this.key = key;
        client = new HttpClient(handler ?? new HttpClientHandler { AllowAutoRedirect = false }) { Timeout = TimeSpan.FromSeconds(50) };
    }
    public static string Normalize(string input)
    {
        var value = input.Trim().TrimEnd('/');
        if (value.EndsWith("/api/v1", StringComparison.OrdinalIgnoreCase)) value = value[..^7];
        if (!Uri.TryCreate(value, UriKind.Absolute, out var uri) || (uri.Scheme != "https" && uri.Scheme != "http") || uri.UserInfo != "" || uri.Query != "" || uri.Fragment != "")
            throw new Exception("服务地址必须是完整的 http:// 或 https:// 根地址。");
        return value;
    }
    static async Task Validate(HttpResponseMessage response, CancellationToken ct)
    {
        if (response.IsSuccessStatusCode) return;
        var text = await response.Content.ReadAsStringAsync(ct);
        try { text = JsonNode.Parse(text)?["detail"]?.ToString() ?? text; } catch { }
        if (response.StatusCode == HttpStatusCode.Unauthorized) text = "访问密钥无效，请在连接设置中检查；不需要账号密码。";
        if ((int)response.StatusCode is >= 300 and < 400) text = "服务器返回重定向，请填写最终的服务地址。";
        throw new Exception($"HTTP {(int)response.StatusCode}：{text[..Math.Min(text.Length, 500)]}");
    }
    public async Task<JsonNode> Send(string path, HttpContent? body = null, CancellationToken ct = default)
    {
        using var request = new HttpRequestMessage(body == null ? HttpMethod.Get : HttpMethod.Post, Server + "/api/v1/" + path);
        request.Headers.Add("X-API-Key", key);
        request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
        request.Content = body;
        using var response = await client.SendAsync(request, ct);
        await Validate(response, ct);
        return JsonNode.Parse(await response.Content.ReadAsStringAsync(ct)) ?? throw new Exception("服务返回了空响应。");
    }
    public async Task<byte[]> GetImage(string path, CancellationToken ct)
    {
        var uri = new Uri(new Uri(Server + "/"), path);
        if (uri.GetLeftPart(UriPartial.Authority) != new Uri(Server).GetLeftPart(UriPartial.Authority)) throw new Exception("拒绝向其他站点发送素材库密钥。");
        using var request = new HttpRequestMessage(HttpMethod.Get, uri);
        request.Headers.Add("X-API-Key", key);
        using var response = await client.SendAsync(request, ct);
        await Validate(response, ct);
        return await response.Content.ReadAsByteArrayAsync(ct);
    }
    public static MultipartFormDataContent UploadBody(byte[]? png, string mode, int category, int provider, string model, int profile, string prompt)
    {
        if (category <= 0) throw new Exception("请先选择分类。");
        if (mode == "analyze" && (png == null || provider <= 0 || string.IsNullOrWhiteSpace(model) || profile <= 0)) throw new Exception("自动反推需要图片、AI 服务、模型和模板，请先选好。");
        if (mode == "manual" && string.IsNullOrWhiteSpace(prompt)) throw new Exception("请输入要保存的提示词。");
        var body = new MultipartFormDataContent();
        body.Add(new StringContent(category.ToString()), "category_id");
        body.Add(new StringContent(mode), "mode");
        if (mode == "analyze")
        {
            body.Add(new StringContent(provider.ToString()), "provider_id");
            body.Add(new StringContent(model), "model_name");
            body.Add(new StringContent(profile.ToString()), "prompt_profile_id");
        }
        if (mode == "manual") body.Add(new StringContent(prompt), "prompt_text");
        if (png != null)
        {
            var file = new ByteArrayContent(png); file.Headers.ContentType = new MediaTypeHeaderValue("image/png");
            body.Add(file, "files", "clipboard-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + ".png");
        }
        return body;
    }
    public static string AssetQuery(int page, int category, string search) =>
        $"assets?page={Math.Max(1, page)}&page_size=30&search={Uri.EscapeDataString(search.Trim())}" +
        (category > 0 ? $"&category_id={category}" : "");
    public void Dispose() => client.Dispose();
}
