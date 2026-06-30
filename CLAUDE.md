# CLAUDE.md

本文件是 Claude Code 的入口。Trada 的 agent 工作约定统一维护在 `AGENTS.md`，请先完整阅读：

- `AGENTS.md`：项目定位、目录边界、数据和权限规则、常用命令、验证要求和敏感信息处理规则。

不要在本文件中复制 `AGENTS.md` 的内容，避免两份规则漂移。以下仅列最容易踩的硬边界：

- FormDesk（`frontend/apps/formdesk/`、`backend/apps/formdesk/`）和 Stoka（`frontend/apps/stoka/`、`backend/apps/stoka/`）的业务数据必须隔离，不能混进 platform/auth 或 `packages/shared/`、`frontend/packages/ui/`。
- 账号创建、密码、账号状态统一在 PassAuth（`frontend/apps/platform/`、`backend/apps/platform/`）完成；模块业务权限由各应用自己存储、校验和审计。
- 不要提交真实密码、token、密钥、生产 `.env`、数据库文件或备份；服务器访问细节只放在本地 `.private/`。
- 认证/边界任务先读 `docs/architecture/auth-boundaries.md`；Stoka 业务规则先读 `docs/domain/stoka-rules.md`；UI 任务先读 `docs/ui/trada-ui-design-system.md`。
- UI 一致性/页头/共享组件/前端入口覆盖任务，先读 `AGENTS.md` 的「UI 一致性与前端入口覆盖」与 `docs/ui/UI_UNIFICATION_STRATEGY.md`、`docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md`，PR 与回归勾选 `docs/checklists/`。页头只走共享 `@trada/ui/surfaces` `Page`，禁止手写页头或本地覆盖共享 `Page`；统一 UI 改动必须检查全部 4 个应用。
- 涉及数据库迁移、seed、备份恢复、财务/月结写入、敏感字段、令牌存储、生产密钥或部署的改动，先读 `AGENTS.md` 的「工程与数据安全硬约束」：迁移默认非破坏、seed 幂等且不回写用户值、备份要一致、写入要后端校验和事务、Critical/High/Medium 修复要补回归测试。

完成改动后按 `AGENTS.md` 的「完成前检查」运行对应验证（单应用：应用目录 `npm run test:run` / `lint` / `build`；跨应用：根目录 `npm run test` / `lint` / `build`）。
