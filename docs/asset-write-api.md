# 素材写入与分析 API

所有接口以服务地址的 `/api/v1` 为前缀。使用登录后的 `Authorization: Bearer <token>` 或 `X-API-Key: <key>` 认证。受分类限制的密钥只能读取、写入其允许的分类；要做视觉分析，服务端还需要配置可用的 AI 服务、模型和视觉分析模板。

可先通过 `GET /categories`、`GET /providers`、`GET /prompt-profiles` 获取分类、服务、模型和模板。下面示例使用 PowerShell 7；请替换服务地址、密钥及 ID。

```powershell
$base = 'http://localhost:8765/api/v1'
$headers = @{ 'X-API-Key' = '<API_KEY>' }
```

## 创建素材

`POST /assets/upload` 使用 `multipart/form-data`。文本字段 `category_id` 必填；图片字段名为 `files`，可重复。`mode` 可选，缺省为 `analyze`，兼容原来的上传调用。

| mode | 图片 | prompt_text | 行为 |
| --- | --- | --- | --- |
| `manual` | 零张或一张 | 必填 | 直接保存，不调用模型、不创建分析任务 |
| `image_only` | 一张或多张 | 不填写 | 仅保存图片，状态为 `unprocessed` |
| `analyze` | 一张或多张 | 不填写 | 保存图片并加入后台分析队列 |

`manual` 不允许多张图片；需要给不同图片填写提示词时，应逐张提交。图片至少支持 `.jpg`、`.jpeg`、`.png`、`.webp`。`analyze` 模式同时提交 `provider_id`、`model_name`、`prompt_profile_id`。当这些配置不完整时，旧版兼容请求仍可能入队，但无法正常分析。

只保存提示词：

```powershell
Invoke-RestMethod -Method Post -Uri "$base/assets/upload" -Headers $headers -Form @{
  mode = 'manual'; category_id = '1'; prompt_text = '一段已有的完整提示词'
}
```

保存一张图片及已有提示词：

```powershell
Invoke-RestMethod -Method Post -Uri "$base/assets/upload" -Headers $headers -Form @{
  mode = 'manual'; category_id = '1'; prompt_text = '一段已有的完整提示词';
  files = Get-Item -LiteralPath 'C:\example\image.png'
}
```

仅保存图片，后续再分析：

```powershell
Invoke-RestMethod -Method Post -Uri "$base/assets/upload" -Headers $headers -Form @{
  mode = 'image_only'; category_id = '1'; files = Get-Item -LiteralPath 'C:\example\image.png'
}
```

上传后立即分析：

```powershell
Invoke-RestMethod -Method Post -Uri "$base/assets/upload" -Headers $headers -Form @{
  mode = 'analyze'; category_id = '1'; provider_id = '2'; model_name = 'vision-model';
  prompt_profile_id = '1'; files = Get-Item -LiteralPath 'C:\example\image.png'
}
```

响应包含 `items`、`duplicates`、`errors`。`items` 里的每条记录包含素材 `id`、分类、提示词、图片 URL 和状态，插件应保存 `id` 以便后续操作。无图片时 `image_url` 和 `thumbnail_url` 是空字符串；无 AI 原始分析时 `ai_original_text` 为空。重复图片默认不会再次保存，`duplicates` 返回其文件名、原素材 ID 和本次文件索引；当原素材不在密钥可访问的分类中时，原素材 ID 为 `null`。如确需重复保存，可再次提交对应文件并设置 `force=true`。无法读取或不支持的批量图片会列在 `errors` 中，不影响已成功保存的条目。

## 给已有纯提示词补充图片

`POST /assets/{asset_id}/image` 使用 `multipart/form-data`，文件字段为 `file`；目标素材不能已有图片。成功后保留原来的素材 ID 和提示词，不自动反推。可选字段 `expected_prompt_text` 用于检查素材提示词未被其他客户端修改，不一致时返回 HTTP 409。遇到重复图片返回 HTTP 409；确认后可传 `force=true` 重试。

```powershell
Invoke-RestMethod -Method Post -Uri "$base/assets/123/image" -Headers $headers -Form @{
  file = Get-Item -LiteralPath 'C:\example\later.png'
}
```

## 指定模型重新分析

`POST /assets/{asset_id}/reanalyze` 接收 JSON；素材必须已有图片。可对以前分析过的素材或仅保存的图片使用。没有请求体时，兼容旧客户端并使用上次任务的配置；传入配置可选择本次服务、模型和模板。

```powershell
$body = @{ provider_id = 2; model_name = 'vision-model'; prompt_profile_id = 1 } | ConvertTo-Json
Invoke-RestMethod -Method Post -Uri "$base/assets/123/reanalyze" -Headers $headers -ContentType 'application/json' -Body $body
```

响应返回 `job_id`；分析异步执行。调用 `GET /assets/{asset_id}` 可查询状态与结果：`pending`、`processing`、`completed`、`failed` 分别表示排队中、分析中、成功、失败。手动保存为 `saved`，仅保存图片为 `unprocessed`。分析期间及失败后，原 `prompt_text` 和 `ai_original_text` 保持不变；成功后两者更新为新结果。分析任务已在执行时，再次提交新配置会返回 HTTP 409。

## 使用素材提示词生成图片

`POST /assets/{asset_id}/generate-image` 接收 JSON，使用素材当前已保存的提示词调用所选服务的 OpenAI 兼容 `/images/generations` 接口。`provider_id` 和 `model_name` 必填，模型须在该服务的模型列表中；`prompt_text` 可选，用于校验素材提示词未被其他客户端修改，若不一致返回 HTTP 409。

```powershell
$body = @{ provider_id = 2; model_name = 'gpt-image-2.5'; prompt_text = '素材中已保存的完整提示词' } | ConvertTo-Json
Invoke-WebRequest -Method Post -Uri "$base/assets/123/generate-image" -Headers $headers -ContentType 'application/json' -Body $body -OutFile 'C:\example\generated-image'
```

成功响应是图片二进制，`Content-Type` 为 `image/png`、`image/jpeg` 或 `image/webp`。上游返回的 `b64_json` 或图片 URL 均受支持，服务端不会将服务密钥发送给图片 URL。此接口只生成并返回图片，不修改素材、不自动保存；调用者可根据响应类型设置文件扩展名，再使用补图接口或 `mode=manual` 上传为新素材。生图耗时可能较长，客户端应设置足够的超时时间。
