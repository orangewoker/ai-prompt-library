# AI Prompt Library · AI-Lib

自托管的图片与提示词素材库。图片、AI 反推原文、可编辑提示词长期绑定，支持在 Web、Windows、iPhone、浏览器采集器和 ComfyUI 工作流之间复用。

[安装部署说明](docs/installation.md) · [下载安装包](https://github.com/orangewoker/ai-prompt-library/releases) · [素材写入 API](docs/asset-write-api.md) · [分类 ZIP](docs/category-zip.md)

## 各端组成

| 组件 | 功能 | 源码与说明 |
| --- | --- | --- |
| 服务端 + Web | 图库、上传、视觉反推、生图、分类/权限、模型/模板、任务和备份 | `backend/`、`frontend/`；[部署说明](docs/installation.md#2-服务端windows--linux--nas-docker) |
| Windows 10/11 x64 | 托盘、手动剪贴板采集、在线图库、复制提示词 | [windows_client](windows_client/README.md) |
| Chrome / Edge 扩展 | 网页悬浮采集、批量采集、剪贴板导入、异步结果 | [browser_extension](browser_extension/README.md) |
| ComfyUI 节点 | 多分类随机抽取完整提示词、按素材 ID 读取 | [ComfyUI-VisualPromptLibrary](comfyui_plugin/ComfyUI-VisualPromptLibrary/README.md) |
| iOS（历史版本，本次不发布） | 上传分析、素材管理、随机抽取、管理员功能、相册保存 | [ios 分支](https://github.com/orangewoker/ai-prompt-library/tree/ios/mobile/ai_lib_ios) |

本次发布的服务端、Windows、浏览器扩展和 ComfyUI 源码统一位于 `main` 分支。iOS 源码与历史构建流程保留在 `ios` 分支，本次不修改或构建 iOS。当前没有 Android 客户端安装包。

## 功能

- 单张、多图、文件夹和粘贴上传，压缩、缩略图、SHA256 去重。
- 调用 OpenAI 兼容视觉模型异步反推；原文与人工修改分开保存，可恢复原文、重新分析。
- 图片可以不反推先入库；支持图文一起保存、仅图片、仅提示词及后续补图。
- 从素材提示词调用兼容的生图接口，预览、下载、补图或另存新素材，不覆盖已有图片。
- 分类、搜索、编辑、权限管理，多个 ComfyUI 密钥可各自限制分类。
- 分类导出图片 + UTF-8 TXT ZIP，配对导入、重复项预览、分批进度，不触发 AI 反推。
- 多分类随机抽取完整素材提示词，支持 Seed，不跨图拼接。
- 支持 LM Studio 等兼容服务，客户端共用服务端，不需要各自安装模型。

## 快速启动服务端

先安装 Docker（Linux 容器）与 Compose v2，下载服务端安装包或克隆仓库。

```powershell
git clone https://github.com/orangewoker/ai-prompt-library.git
cd ai-prompt-library
# PowerShell 7：生成随机管理员密码和访问密钥，不覆盖已有 .env
pwsh -File ./scripts/initialize.ps1
docker compose up -d --build
```

Linux/NAS：复制 `.env.example` 为 `.env`，修改三个密码/密钥后执行 `docker compose up -d --build`。浏览器访问 `http://服务器IP:8765`，账号和密码见 `.env`。客户端服务地址只填根地址，不附加 `/api/v1`。

Windows、扩展、ComfyUI 与 iOS 的安装、连接、升级、卸载、模型配置和常见问题见 **[完整安装说明](docs/installation.md)**。发行附件位于 **Releases**，不把 EXE、私人图库或数据库提交进源码。

## 预览

### iOS 仪表盘与素材库

![AI-Lib iOS 仪表盘](docs/previews/ios-dashboard.png)
![AI-Lib iOS 素材库](docs/previews/ios-library.png)

其他端展示图与模型兼容性资料需求见 [截图清单](docs/screenshots.md)。不需要提供模型权重；未实测的模型不作为兼容性承诺。

## 本地开发

Python 3.12、Node.js 22；Windows 客户端需要 .NET 8 SDK，iOS 需要 Flutter，iOS 二进制编译需要 macOS/Xcode。

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r backend/requirements.txt
$env:DATA_DIR = "$PWD/data"
# 先配置 .env 中的密码与密钥
uvicorn backend.app.main:app --reload --port 8765
```

另开终端：

```powershell
cd frontend
npm ci
npm run dev
```

Vite 将 `/api` 和 `/media` 转发到后端。测试命令及贡献流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 数据与权限

- 服务端数据在 `data/`，部署配置在 `.env`；升级前备份二者，不上传 GitHub。
- Provider Key 由服务端保存，客户端显示掩码。数据库备份包含敏感配置，请妥善保管。
- 客户端优先使用按分类限制的访问密钥；模型 Provider Key 不可代替图库访问密钥。
- ComfyUI 工作流会保存节点凭据，分享工作流和截图前清空密钥。
- 扩展凭据存于浏览器本地，Windows 密钥以当前用户 DPAPI 加密。详见各端 README 与 [SECURITY.md](SECURITY.md)。

## 开源许可

[MIT License](LICENSE)，允许使用、修改和分发。本许可证适用于本项目原创代码；第三方库和用户导入的图片、提示词、模型各自保留其原始许可，不随仓库许可证变更。
