param([string]$Version = '1.2.0')
$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root "release/v$Version"
New-Item -ItemType Directory -Force -Path $out | Out-Null
Push-Location $root
try {
    if (git status --porcelain --untracked-files=normal -- . ':!mobile') { throw '请先提交本次发布源码，避免安装包与发布提交不一致。' }
    & (Join-Path $root 'windows_client/publish.ps1')
    [xml]$project = Get-Content windows_client/PromptLibrary.csproj
    $winVersion = $project.Project.PropertyGroup.Version
    $extensionVersion = (Get-Content browser_extension/manifest.json -Raw | ConvertFrom-Json).version
    Copy-Item -LiteralPath "release/AI-Lib-Windows-x64-v$winVersion.zip" -Destination $out
    # git archive 仅使用已提交源码，不会误打包本地 .env、data 或缓存。
    git archive --format=zip --prefix=AI-Prompt-Library/ "--output=$out/AI-Prompt-Library-Server-v$Version.zip" HEAD
    if ($LASTEXITCODE -ne 0) { throw '服务端源码打包失败' }
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    function New-ComponentZip($Path, $Prefix, $Name) {
        $archivePath = Join-Path $out $Name
        # Create 模式有意拒绝覆盖，避免保留已有 ZIP 中的旧文件。
        $zip = [IO.Compression.ZipFile]::Open($archivePath, [IO.Compression.ZipArchiveMode]::Create)
        try {
            $files = git ls-files -- $Path
            foreach ($file in $files) {
                $relative = $file.Substring($Path.Length).TrimStart('/')
                [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root $file), "$Prefix/$relative") | Out-Null
            }
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, (Join-Path $root 'LICENSE'), "$Prefix/LICENSE") | Out-Null
        } finally { $zip.Dispose() }
    }
    New-ComponentZip 'browser_extension' 'browser_extension' "AI-Prompt-Library-Chrome-v$extensionVersion.zip"
    New-ComponentZip 'comfyui_plugin/ComfyUI-VisualPromptLibrary' 'ComfyUI-VisualPromptLibrary' "ComfyUI-VisualPromptLibrary-v$Version.zip"
    Write-Host "已打包到 $out。iOS IPA 由 macOS 工作流生成，验证后另行放入此目录。"
} finally { Pop-Location }
