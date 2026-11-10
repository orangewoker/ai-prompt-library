# 参与贡献

欢迎通过 Issue 报告问题，或提交 Pull Request。请说明服务端版本、客户端版本、部署方式、复现步骤与脱敏日志。

## 本地验证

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

Windows 客户端需要 Windows 与 .NET 8 SDK；iOS 检查需要 Flutter，编译 iOS 需要 macOS/Xcode，详见各端 README。

不要提交 `.env`、数据库、私人图库、真实访问密钥、签名证书或安装包。安装包作为 Release 附件发布。第三方依赖保留其原始许可证；本项目原创代码使用 MIT。
