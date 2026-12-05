# Trada 文档索引

全站唯一业务定名见 [CONTEXT.md](../CONTEXT.md)，硬约束见 [AGENTS.md](../AGENTS.md)，UI 判断核见 [DESIGN.md](../DESIGN.md)。历史方案、单次排查与评审报告不入库，留存工单或 Multica Docs。

## 核心规范

| 主题 | 文档 |
|---|---|
| 业务词典与三层边界 | [CONTEXT.md](../CONTEXT.md) |
| 统一认证与权限边界 | [docs/architecture/auth-boundaries.md](architecture/auth-boundaries.md) |
| UI 判断核、例外登记与组件速查 | [DESIGN.md](../DESIGN.md)、[trada-ui-design-system.md](ui/trada-ui-design-system.md)、[llms.txt](../trada/design-system/llms.txt) |
| 业务规则（按需读取） | [Richer](domain/richer-rules.md)、[Pacta](domain/pacta-rules.md)、[Stoka](domain/stoka-rules.md)、[Folio](domain/folio-rules.md)、[PassAuth](domain/passauth-rules.md)、[Expenses](domain/expenses-rules.md)、[Seal](domain/seal-rules.md)、[FormDesk](domain/formdesk-rules.md)、[Label](domain/label-rules.md)、[Calculator](domain/calculator-rules.md)（历史 [ADR-0001](adr/0001-richer-fixed-business-portfolio-layer.md)） |

## 运维与人类手册

| 主题 | 文档 |
|---|---|
| 发布、回滚与运维 | [发布快速入门](runbooks/release-quickstart.md)、[部署约束](runbooks/platform-auth-deployment.md)、[备份维护](runbooks/backup-maintenance.md)、[PostgreSQL 日志](runbooks/postgres-logging.md)、[依赖安全](runbooks/dependency-security.md)、[主机维护工具](../trada/tooling/host-maintenance/README.md) |
| 飞书集成与用户手册 | [飞书共享身份启用](runbooks/feishu-identity-enablement.md)、[广荟飞书报销配置](integrations/expenses-feishu-setup.md)、[Stoka 使用说明](user/stoka-user-guide.md)、[服务器资料模板](runbooks/server-access-template.md) |
