$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
if (-not (Test-Path -LiteralPath (Join-Path $root '.env'))) {
    & (Join-Path $PSScriptRoot 'initialize.ps1') -Directory $root
}
Push-Location $root
try {
    docker compose up -d --build
    if ($LASTEXITCODE -ne 0) { throw '服务端启动失败，请查看上方 Docker 日志。' }
    Write-Host '服务地址：http://127.0.0.1:8765；账号密码见 .env。'
} finally { Pop-Location }
