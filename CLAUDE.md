# CLAUDE.md

本文件是 Claude Code 的入口。Trada 的 agent 工作约定统一维护在 `AGENTS.md`，请先完整阅读：

- `AGENTS.md`：项目定位、目录边界、数据和权限规则、常用命令、验证要求和敏感信息处理规则。

不要在本文件中复制 `AGENTS.md` 的内容，避免两份规则漂移。以下仅列最容易踩的硬边界：

- FormDesk（`apps/formdesk/`）和 Stoka（`apps/stoka/`）的业务数据必须隔离，不能混进 platform/auth 或 `packages/shared/`、`packages/ui/`。
- 账号创建、密码、账号状态统一在 PassAuth（`apps/platform/`）完成；模块业务权限由各应用自己存储、校验和审计。
- 不要提交真实密码、token、密钥、生产 `.env`、数据库文件或备份；服务器访问细节只放在本地 `.private/`。
- 认证/边界任务先读 `docs/architecture/auth-boundaries.md`；Stoka 业务规则先读 `docs/domain/stoka-rules.md`；UI 任务先读 `docs/ui/trada-ui-design-system.md`。

完成改动后按 `AGENTS.md` 的「完成前检查」运行对应验证（单应用：应用目录 `npm run test:run` / `lint` / `build`；跨应用：根目录 `npm run test` / `lint` / `build`）。
