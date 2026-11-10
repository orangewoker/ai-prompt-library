$ErrorActionPreference = 'Stop'
$root = Split-Path $PSScriptRoot -Parent
$out = Join-Path $root 'release/AI-Lib-Windows-x64-v1.1.2'
dotnet publish (Join-Path $PSScriptRoot 'PromptLibrary.csproj') -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -o $out --nologo
if ($LASTEXITCODE -ne 0) { throw '客户端构建失败' }
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'README.md') -Destination (Join-Path $out 'README.md')
Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'THIRD-PARTY-NOTICES.txt') -Destination (Join-Path $out 'THIRD-PARTY-NOTICES.txt')
Copy-Item -LiteralPath (Join-Path $root 'LICENSE') -Destination (Join-Path $out 'LICENSE')
Compress-Archive -LiteralPath (Join-Path $out 'AI-Lib.exe'),(Join-Path $out 'README.md'),(Join-Path $out 'THIRD-PARTY-NOTICES.txt'),(Join-Path $out 'LICENSE') -DestinationPath (Join-Path $root 'release/AI-Lib-Windows-x64-v1.1.2.zip') -Force



