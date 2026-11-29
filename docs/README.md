# Trada 文档索引

按要做的事查找现行规范与运维说明。全站唯一业务定名与禁用旧词见 [CONTEXT.md](../CONTEXT.md)；保护数据和生产的硬约束见 [AGENTS.md](../AGENTS.md)；UI 硬约束速查见 [DESIGN.md](../DESIGN.md)。历史方案、单次排查与旧交付报告不入库，按需通过 Git 历史追溯。

## 开发与架构

| 要做的事 | 入口 |
|---|---|
| 查全站业务词典与 11 款应用定名 | [CONTEXT.md](../CONTEXT.md) |
| 开发、验证与交付 | [开发规范](development.md)、[运行时契约](development/runtime-contracts.md)、[文件与导入契约](development/file-document-contracts.md) |
| 查找源码、应用边界与共享能力 | [仓库地图](architecture/current-repo-map.md)、[依赖边界](architecture/dependency-boundaries.md)、[运行时边界](architecture/runtime-boundaries.md)、[App manifest 治理](architecture/app-manifest-governance.md)、[公共能力](architecture/public-capabilities.md) |
| 处理登录、账号和细分权限 | [认证边界](architecture/auth-boundaries.md)、[用户功能权限运维](runbooks/capability-permissions.md) |
| 设计和验收界面 | [UI 硬约束速查](../DESIGN.md)、[UI 文档索引](ui/README.md) |
| 查找应用、集成与共享包各自的说明 | [应用源码入口](../README.md#应用组成)、[前端工作区](../frontend/README.md)、[后端工作区](../backend/README.md)、[共享层](../trada/README.md) |

## 产品与业务

| 要做的事 | 入口 |
|---|---|
| 使用 Stoka（计划） | [业务规则](domain/stoka-rules.md)、[领域词典](../backend/apps/stoka/CONTEXT.md)、[使用说明](user/stoka-user-guide.md)、[共享计划放大](user/stoka-plan-scenario.md) |
| 理解 Pacta（合同履约） | [业务规则](domain/pacta-rules.md)、[后端说明](../backend/apps/pacta/README.md)、[领域词典](../backend/apps/pacta/CONTEXT.md) |
| 理解 Richer（管理会计） | [业务规则](domain/richer-rules.md)、[领域词典](../backend/apps/richer/CONTEXT.md)、[只读分析与核销视图](product/RICHER_ROLE_WORKSPACES.md)、[固定业务组合层决策](adr/0001-richer-fixed-business-portfolio-layer.md) |
| 管理和选用 Folio（资料） | [业务规则](domain/folio-rules.md)、[资料说明索引](product/master-data-center/README.md) |
| 配置 Expenses（报销）广荟食品飞书审批 | [业务规则](domain/expenses-rules.md)、[飞书配置](integrations/expenses-feishu-setup.md) |
| 查阅其他应用业务规则与 UI 适配 | [PassAuth（账号）](domain/passauth-rules.md)、[FormDesk（制单）](domain/formdesk-rules.md)（[领域词典](../backend/apps/formdesk/CONTEXT.md)）、[Seal（用印）](domain/seal-rules.md)（[印章尺寸](product/SEAL_STAMP_RESIZING.md)）、[Calculator（盈利测算）](domain/calculator-rules.md)、[Buttercheck（为了黄油！）](domain/buttercheck-rules.md)（[产品需求](product/BUTTERCHECK_PRD.md)）、[Label（标签）](domain/label-rules.md) |

## 发布与运维

| 要做的事 | 入口 |
|---|---|
| 判断发布范围与恢复路径 | [发布快速入门](runbooks/release-quickstart.md)、[范围发布与中断恢复](runbooks/scoped-release.md)、[前后端分离部署](runbooks/frontend-backend-split-deploy.md)、[预构建镜像](runbooks/prebuilt-container-release.md) |
| 查服务器资料模板 | [服务器资料模板](runbooks/server-access-template.md)（真实服务器资料位于仓库外 `/Users/junyu/DevProjects/SC Server Info/`） |
| 运维单个应用 | [PassAuth](runbooks/platform-auth-deployment.md)、[Stoka](runbooks/stoka-deployment.md)、[Richer](runbooks/richer-production-runbook.md) |
| 配置飞书共享身份与事件 | [共享身份启用](runbooks/feishu-identity-enablement.md)、[事件入口](../backend/integrations/feishu-ingress/README.md) |
| 备份、恢复与日志保留 | [备份维护](runbooks/backup-maintenance.md)、[备份内容共享归档](runbooks/backup-content-store.md)、[主机维护工具](../trada/tooling/host-maintenance/README.md)、[PostgreSQL 日志](runbooks/postgres-logging.md) |
| 检查生产依赖 | [依赖安全](runbooks/dependency-security.md) |

运行脚本使用的运维配置与夹具仍位于 `docs/ops/`。文档编写与交付遵循[开发规范](development.md)。
