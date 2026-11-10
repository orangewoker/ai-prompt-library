param([string]$Directory = (Split-Path $PSScriptRoot -Parent))
$ErrorActionPreference = 'Stop'
$target = Join-Path $Directory '.env'
if (Test-Path -LiteralPath $target) { throw '.env 已存在，不覆盖现有配置。' }
function New-Secret { [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(24)).ToLowerInvariant() }
$content = @(
    'ADMIN_USERNAME=admin'
    "ADMIN_PASSWORD=$(New-Secret)"
    "API_KEY=$(New-Secret)"
    "COMFYUI_API_KEY=$(New-Secret)"
    'DATA_DIR=/app/data'
    'CORS_ORIGINS=*'
)
[IO.File]::WriteAllLines($target, $content)
Write-Host "已创建 $target。请在本机打开查看登录信息，不要公开或提交此文件。"
