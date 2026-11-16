# 仓库结构与修改范围

| 路径 | 职责 |
| --- | --- |
| `backend/app/` | 服务端应用与 API |
| `backend/tests/` | 后端测试 |
| `frontend/src/` | Web 界面 |
| `windows_client/` | Windows 客户端 |
| `browser_extension/` | Chrome / Edge 采集扩展 |
| `comfyui_plugin/` | ComfyUI 集成 |
| `docs/` | 安装、接口与功能说明 |
| `scripts/` | 初始化与维护脚本 |
| `.github/` | GitHub 工作流及仓库配置 |
| `.kiro/steering/` | 面向 Kiro 的项目上下文与开发约定 |

## 范围约定

- `main` 分支维护服务端、Web、Windows、浏览器扩展与 ComfyUI。
- iOS 历史源码保留在 `ios` 分支；没有明确需求时不跨分支同步或发布。
- `data/` 为本地运行数据，不提交私人素材和数据库。
- `release/`、构建输出及依赖目录不作为业务源码修改。
- 优先沿用已有模块和代码风格，避免与任务无关的大规模重构。
- 修改 API 时检查相关客户端兼容性，并更新对应文档与测试。

这组文件提供项目开发上下文，不作为历史开发工具或开发过程的证明。
