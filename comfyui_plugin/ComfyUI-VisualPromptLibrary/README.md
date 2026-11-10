# ComfyUI Visual Prompt Library

这是 AI Prompt Library 的 ComfyUI 中文插件。它不在本地保存素材，每次执行节点都会从服务器动态读取启用分类和提示词。

## 节点

节点菜单：`Visual Prompt Library/提示词库`

- **视觉提示词库 · 随机抽取**：先填写“服务器地址”和 API Key，再点击节点中的“刷新分类”按钮。插件会读取服务器返回的启用分类并弹出复选框，勾选后点击“应用选择”即可激活多个分类，不需要手动输入分类名称或 ID。选择“全部分类”表示全部启用分类；多个分类只组成候选池，返回完整素材提示词，不会跨图片拼接。修改地址或密钥后再次点击“刷新分类”即可读取新服务器的分类。
- 节点参数会同步保存到工作流节点属性中，切换 ComfyUI 页面或重新载入工作流后会自动恢复服务器地址、密钥、分类、数量、随机种子和超时设置。
- **视觉提示词库 · 指定素材**：按素材 ID 获取单条完整提示词。

两个节点均输出：`提示词 STRING`、`素材ID INT`、`分类 STRING`。随机抽取数量大于 1 时，提示词按换行分隔。

## 安装

### 手动安装

将 `ComfyUI-VisualPromptLibrary` 整个目录复制到：

```text
ComfyUI/custom_nodes/ComfyUI-VisualPromptLibrary/
```

然后在 ComfyUI 使用的 Python 环境中安装依赖：

```bash
python -m pip install -r ComfyUI/custom_nodes/ComfyUI-VisualPromptLibrary/requirements.txt
```

Windows 便携版通常使用：

```powershell
python_embeded\python.exe -m pip install -r ComfyUI\custom_nodes\ComfyUI-VisualPromptLibrary\requirements.txt
```

重启 ComfyUI，在节点搜索框输入“视觉提示词库”即可找到节点。

### ComfyUI Manager

本仓库是多端合集，节点不在仓库根目录，不能直接把整个仓库作为自定义节点安装。请从 GitHub Releases 下载独立的 ComfyUI 插件 ZIP，或从源码中复制本插件目录，按上述方式安装。

工作流会保存节点中的访问密钥；分享工作流或截图前，请清空 API Key，并在需要时撤销旧密钥。

## 连接配置

服务器地址填写 AI Prompt Library 地址，不要带 `/api/v1`：

| ComfyUI 与素材库的位置 | 服务器地址 |
| --- | --- |
| 同一台 Windows 主机直接运行 | `http://127.0.0.1:8765` |
| ComfyUI 在 Docker，素材库在同一台主机 | `http://host.docker.internal:8765` |
| ComfyUI 与素材库都是飞牛 Docker 容器 | `http://飞牛IP:8765`，或同一 Compose 网络中的服务名 |
| ComfyUI 在其他电脑 | `http://素材库所在电脑IP:8765` |

API Key 在网页“系统设置 → ComfyUI 访问密钥”中设置，填入节点的 `API Key`。它对应请求头 `X-API-Key`，不要填写 LM Studio 的 API Key。

## 排查

- 连接失败：先在运行 ComfyUI 的机器上访问 `http://服务器地址/api/v1/health`。
- 401：检查节点 API Key 是否与网页系统设置中的 ComfyUI 密钥一致。
- 没有可用提示词：所选分类必须存在已完成分析且“当前提示词”不为空的素材。
- 修改地址、密钥或网络后重新执行节点即可重新连接；请求超时可将“超时秒数”调大。

所有网络异常都会转换为中文节点错误，不会使 ComfyUI 服务进程崩溃。
