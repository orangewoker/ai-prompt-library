# 安装与部署

## 1. 先选安装包

所有客户端都依赖一个运行中的服务端；Windows EXE 和浏览器扩展**不会自动启动服务端**。

从 [GitHub Releases](https://github.com/orangewoker/ai-prompt-library/releases) 下载：

| 附件 | 用途 |
| --- | --- |
| AI-Prompt-Library-Server-*.zip | 服务端源码、Web 前端、Docker 配置与部署脚本 |
| AI-Lib-Windows-x64-*.zip | Windows 10/11 x64 便携客户端，解压运行，无需 .NET 运行库 |
| AI-Prompt-Library-Chrome-*.zip | Chrome / Edge 扩展，解压后加载 |
| ComfyUI-VisualPromptLibrary-*.zip | ComfyUI 独立节点包 |
| SHA256SUMS.txt | 附件 SHA256 校验值 |

完整源码也可下载 Release 的 Source code，或 `git clone https://github.com/orangewoker/ai-prompt-library.git`。

## 2. 服务端：Windows / Linux / NAS Docker

需要 Docker Engine 与 Compose v2（Windows 可使用 Docker Desktop 的 Linux 容器）。解压服务端 ZIP 或克隆源码，进入包含 `docker-compose.yml` 的目录。

### Windows PowerShell 7

```powershell
# 自动生成三个独立的随机凭据，仅在首次部署执行
pwsh -File ./scripts/initialize.ps1
# 查看 .env 中的管理员名和密码（不要分享文件）
notepad .env
docker compose up -d --build
docker compose ps
Invoke-RestMethod http://127.0.0.1:8765/api/v1/health
```

也可运行 `scripts/start-server.ps1`，它会在缺少 `.env` 时初始化，再执行 Compose 构建启动。

### Linux / NAS 终端

```bash
cp .env.example .env
# 使用编辑器修改 ADMIN_PASSWORD、API_KEY、COMFYUI_API_KEY 为各自独立的随机值
docker compose up -d --build
docker compose ps
curl http://127.0.0.1:8765/api/v1/health
```

浏览器打开 `http://服务器IP:8765`，使用 `.env` 中的管理员账号密码登录。只有服务器本机才能用 `127.0.0.1`。首次登录后建立分类，配置 AI 服务、模型和提示词模板；也可以不配模型，先保存图片或已有提示词。

默认数据目录为当前项目的 `data/`，容器内 `/app/data`。端口映射默认 `8765:8765`。如冲突，只改映射左侧，例如 `18765:8765`，客户端也用 18765。

### 飞牛 OS / NAS

优先使用 `docker-compose.fnos-build.yml` 从源码构建：把源码和 `.env` 放到同一目录，先把 Compose 中宿主机数据路径改为自己 NAS 的实际目录，再执行：

```bash
docker compose -f docker-compose.fnos-build.yml up -d --build
```

`docker-compose.fnos.yml` 是已有 Docker Hub 镜像部署方案，镜像更新可能晚于源码发布；需要本次发布的全部功能时用源码构建。GHCR 镜像由仓库工作流构建，镜像可用性及包可见性与源码仓库可见性分别管理。

### AI 模型配置

- 视觉反推：使用支持图片输入的 OpenAI 兼容 `chat/completions` 服务，模型 ID 必须与服务提供的精确 ID 一致。
- 生图：使用支持 `/images/generations` 的 OpenAI 兼容服务；仅支持聊天或视觉的模型不能用于生图。
- Base URL 填服务的 API 基地址（通常含 `/v1`），不是本项目的地址。模型服务商 Key 只填在服务端 AI 服务管理。
- LM Studio 等本地服务需要开启局域网监听。Docker 中的 `localhost` 是容器自己，Windows Docker 可尝试 `http://host.docker.internal:1234/v1`；Linux 使用能被容器访问的宿主机地址。
- 本项目不含模型权重，也不要求每个客户端安装模型。推理由服务端调用配置好的模型接口完成。

## 3. Windows 客户端

解压 Windows ZIP 到固定文件夹，运行 `AI-Lib.exe`。在「连接设置」把默认本机地址改为自己的服务地址，填**图库访问密钥**，连接并保存。其他设备填写服务器局域网 IP，不填 `/api/v1`。

推荐在 Web「系统设置」创建限制分类的 ComfyUI 访问密钥；也支持部署 `.env` 的 `API_KEY`。不要填模型服务商的 Key。

在剪贴板采集页选择分类、服务、模型、模板，再手动粘贴并上传。可只保存图片或保存已有提示词；在线图库支持分类、搜索、预览和复制。`Ctrl+Alt+V` 唤出窗口，关闭窗口只是隐藏到托盘，退出用托盘右键菜单。

升级时先从托盘退出旧版，再解压新版运行。用户设置在 `%LOCALAPPDATA%\AI-Lib`，访问密钥使用当前 Windows 用户的 DPAPI 加密。卸载时退出并删除程序目录；删除上述配置目录会一并清除客户端设置，不删除服务端图库。

更多：[Windows README](../windows_client/README.md)。当前发布为便携 ZIP，不提供 MSI 安装向导。

## 4. Chrome / Edge 扩展

解压扩展 ZIP 到固定文件夹。打开 `chrome://extensions` 或 `edge://extensions` → 开发者模式 → 加载已解压的扩展程序 → 选择**包含 manifest.json 的目录**。

进入扩展「选项」，填写服务根地址，选择账号登录、从已登录 Web 导入会话或使用 ComfyUI 访问密钥。设置默认分类、服务、模型、模板。可在网页图片上点击「采集」、Shift 点击临时选择，或从弹窗导入剪贴板图片。未指定模型时只入库，不分析。

升级时替换目录内容并在扩展管理页点「重新加载」，再刷新目标网页。卸载在扩展管理页移除。扩展需读取网页图片、剪贴板及发起跨域请求，权限与本地凭据说明见 [扩展 README](../browser_extension/README.md)。未上架商店，不提供 CRX 商店签名安装包。

## 5. ComfyUI

解压节点 ZIP，将整个 `ComfyUI-VisualPromptLibrary` 文件夹放入 `ComfyUI/custom_nodes/`。在 **ComfyUI 使用的 Python 环境**安装：

```powershell
# Windows 便携版，在 ComfyUI_windows_portable 根目录执行
.\python_embeded\python.exe -m pip install -r .\ComfyUI\custom_nodes\ComfyUI-VisualPromptLibrary\requirements.txt
```

普通 Python 环境：

```bash
python -m pip install -r ComfyUI/custom_nodes/ComfyUI-VisualPromptLibrary/requirements.txt
```

重启 ComfyUI，在节点搜索输入「视觉提示词库」。填服务根地址与 Web 系统设置创建的 ComfyUI 密钥，随机节点点击「刷新分类」并勾选分类，将「提示词 STRING」连接文本编码节点。指定素材节点按 ID 读取提示词。不需要额外模型权重。

更新时关闭 ComfyUI，替换插件文件夹并重启。分享工作流前清空节点中的密钥。完整说明见 [节点 README](../comfyui_plugin/ComfyUI-VisualPromptLibrary/README.md)。

## 6. iOS

本次不更新或发布 iOS。历史版本提供 Flutter iOS 源码与未签名 IPA，不提供 Android APK。IPA 需要兼容的侧载工具和你自己的签名身份重新签名安装；签名有效期、设备与系统要求由使用的签名方式决定。

打开应用填写服务根地址，使用服务端账号密码登录。iPhone 不能用电脑的 `127.0.0.1`，请用局域网 IP 或有效 HTTPS 域名。允许相册权限后可以上传图片、查看与管理素材、长按保存图片。管理员可管理 Provider、模板、分类、用户、备份与密钥。

macOS 源码编译与 Windows 上的 Flutter 检查见 [ios 分支 README](https://github.com/orangewoker/ai-prompt-library/tree/ios/mobile/ai_lib_ios)。历史 IPA 有独立的 `ios-v*` Release，不属于本次发布附件。

## 7. 升级、备份与常见问题

升级前从 Web 管理界面下载备份，并在停止容器后备份整个 `data/` 和 `.env`。保存旧版源码以便回滚；数据库升级后不要直接用旧版覆盖运行，回滚应恢复配套的数据备份。

```powershell
# 拉取最新源码（有本地改动时先自行保存），重新构建
git pull --ff-only
docker compose up -d --build
docker compose logs --tail 100
```

仅重启：`docker compose restart`；停止：`docker compose down`。不要删除 `data/`，也不要把真实数据放到公开 Git 仓库。

| 问题 | 检查 |
| --- | --- |
| 手机/其他电脑连不上 | 服务端是否运行；地址不要用 localhost；检查防火墙入站端口与同网段访问 |
| 401 | 账号重新登录；密钥是否正确、已撤销；不是模型服务商 Key |
| 分类/素材为空 | 分类启用状态、用户/密钥分类权限、提示词是否为空 |
| 模型分析失败 | 服务端任务错误、模型是否支持视觉、Base URL、余额/限流、容器能否访问模型服务 |
| 生图失败 | 模型接口是否支持 images/generations，不只是聊天兼容 |
| 扩展按钮不出现 | 刷新网页、站点权限、图片最小尺寸、iframe 限制 |
| Docker 构建失败 | Docker 是否为 Linux 容器、依赖源网络是否可用，查看构建日志 |

API：[素材写入](asset-write-api.md) · [分类 ZIP](category-zip.md)。
