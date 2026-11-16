# 技术栈与开发验证

## 技术栈

- 服务端：Python 3.12、FastAPI、SQLAlchemy、Pydantic、Uvicorn。
- Web：Node.js 22、Vue 3、TypeScript、Vite、Element Plus、Axios。
- Windows 客户端：.NET 8。
- 部署：Docker 与 Compose；具体配置参见根目录 Compose 文件。
- iOS 历史客户端使用 Flutter，源码与构建流程保留在 `ios` 分支。

依赖的精确版本以 requirements、package.json 和锁文件为准。

## Shell 约定

- Windows 文件、进程、路径和本地服务操作使用 PowerShell 7。
- Linux 工具链及 Linux 部署脚本使用 WSL2 Ubuntu。
- 不在 PowerShell 中使用 Bash heredoc 或 `export`。
- Windows 与 WSL 分别安装依赖，不共用 node_modules 或虚拟环境。

## 验证命令

在仓库根目录使用 PowerShell，按改动范围选择检查：

```powershell
$env:PYTHONPATH = "$PWD/backend"
python -m pytest backend/tests -q
Push-Location frontend
npm ci
npm run build
Pop-Location
node browser_extension/tools/selfcheck.mjs
node browser_extension/tools/regression.mjs
node browser_extension/tools/connection-regression.mjs
```

Windows、ComfyUI 等组件还应遵循各自 README。不要将未运行的检查描述为通过。

## 安全与提交

- 不提交 `.env`、真实凭据、数据库、私人图库、签名证书或安装包。
- 不将 Provider Key 暴露在客户端展示、日志或文档中。
- 不覆盖与当前任务无关的未提交修改。
- 安装包通过 GitHub Releases 分发，不放入源码目录。
