# SnapBuild 仓库协作与版本发布规范

## Git 远端与版本分支约定

- **远端仓库**：`origin` 固定指向 `https://github.com/yasuosa/SnapBuild.git`
- **分支策略**：
  1. `main` 为稳定主干分支，只接收已完成构建与端到端验证的版本。
  2. **每次迭代新版本前**，必须先从最新 `main` 拉取独立版本分支再开发（如 `feat/m3.1-community` 或 `release/v0.4.0`），避免未验收改动直接落到 `main`。
  3. **每次版本验收通过后**，必须完成以下发布闭环：
     - 核查 `git status` 与改动清单，确认 `data/`、`.env*`（`.env.example` 除外）、本地数据库、用户上传附件、密钥与 `.snapbuild-dev-memory.md` 均未被暂存或写入源码。
     - 确保全仓 `npm run typecheck` 与 `npm run build` 通过且核心主链路已实测。
     - 将当前版本分支推送到 `origin`，按需合并至 `main` 并打版本标签（如 `v0.4.0`），同时保留对应的版本分支（如 `release/v0.4.0`）推送到远端。

## 本地隐私与敏感信息底线

- 真实 API Key、SMTP 密码、OAuth Secret、管理员密码哈希、SQLite 数据文件及本地附件只保留在 `data/` 或 `.env.local`，严禁入库或推送到远端。
- 示例代码、模板配置与文档统一使用占位符。
