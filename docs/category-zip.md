# 分类 ZIP 导入导出（Web 1.1.0）

素材库工具栏及“导入导出”页面均提供 **导入 ZIP / 导出分类 ZIP**。普通账号只能操作自己有权访问的分类，原有 JSON 导出和完整备份不变。

## 文件格式

```text
我的素材.zip
├── 0001.webp
├── 0001.txt
├── 0002.jpg
├── 0002.txt
└── 纯提示词.txt
```

- 同一目录内，扩展名前同名的图片和 TXT 配为一条素材；名称匹配不区分大小写，支持中文和子目录。
- 图片支持 JPG、JPEG、PNG、WEBP；TXT 使用 UTF-8（也兼容 UTF-8 BOM），完整保留空格与换行。
- 只有非空 TXT：保存为纯提示词；只有图片或 TXT 为空：仅保存图片，状态为“待分析”。都不会创建 AI 分析任务。
- 一个名称对应多张图片、损坏图片、无图的空 TXT、非 UTF-8 文本会显示原因并计入失败清单，不影响其他条目。
- ZIP 最大 512 MB、最多 20000 个文件、总展开大小不超过 2 GB；单张图片最大 32 MB / 4000 万像素，单个 TXT 最大 1 MB。
- 不接受绝对路径、目录穿越、符号链接、加密 ZIP 和重复文件路径。不会将 ZIP 内路径直接解压到磁盘。

## 导出

选择一个分类，导出该分类全部素材（不受当前搜索、分页影响）。默认导出缩略图，也可选择已存原图。已存原图是服务器按现有规则压缩保存的图片，不是上传前的未压缩原始文件。

导出文件名带序号及素材 ID，避免原文件名重名导致覆盖；图片与 TXT 保持同名。纯提示词仅有 TXT；图片素材即便提示词为空也附带空 TXT，便于再次导入。导出不包含账号、密钥或数据库。完整灾备仍应使用原有“完整数据备份”。

## 导入

1. 选择目标分类及 ZIP，点击“上传并预览”。预览展示完整/缺失配对、重复项与校验错误，不写入素材。
2. 默认跳过**目标分类中相同图片与相同提示词**的条目；同图不同提示词保留为独立素材。也可选择“仍然新增”，不会覆盖旧素材。
3. 点击“确认导入”。前端每批处理 20 条，显示总进度与成功/跳过/失败数；网络中断后，在当前页面点击“继续导入”，同一会话已完成批次不会再次写入。
4. 下载 JSON 结果清单查看每条状态、素材 ID 和失败原因。导入完成后分类列表自动刷新。

导入暂存文件放在服务器系统临时目录（不在公开媒体目录），会话绑定当前账号和目标分类，有效期 24 小时；过期暂存数据在后续预览请求中清理。服务/容器重建后若暂存数据丢失，重新上传 ZIP 即可，默认去重会跳过已导入素材。

## API

- `GET /api/v1/archives/export?category_id=8&image_mode=thumbnail`：下载图片 + TXT ZIP；`image_mode` 可为 `thumbnail`、`original`。
- `POST /api/v1/archives/preview`：multipart 字段 `category_id`、`file`，返回 `token`、条目预览和统计。
- `POST /api/v1/archives/import/{token}`：JSON `{"start":0,"limit":20,"duplicate_mode":"skip"}`；每批上限 50，`duplicate_mode` 为 `skip` 或 `new`。返回累计统计与本批条目结果。重复提交同批请求返回已记录结果。首次开始后不能切换去重方式。

均使用现有 Bearer Token 或受分类限制的 API Key 认证，不需要新增密钥。

## 飞牛 OS 更新

保持现有宿主机目录挂载到 `/app/data`，不要删除已有数据目录或卷。先下载完整备份，在原 Compose 项目目录运行：

```bash
docker compose -f docker-compose.fnos.yml pull
docker compose -f docker-compose.fnos.yml up -d
docker compose -f docker-compose.fnos.yml ps
```

Compose 中使用 `allenpie/visual-prompt-library:latest`，也可以固定本次发布的日期标签 `allenpie/visual-prompt-library:20261110-zip`（AMD64 / ARM64 双架构）。更新后浏览器刷新，素材库会出现“导入 ZIP / 导出 ZIP”，健康检查 `/api/v1/health` 会返回 `version: 1.1.0`。无需手动迁移数据库。
