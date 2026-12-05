# Trada

Trada 是 npm workspaces monorepo，包含 PassAuth（账号）和 9 个业务 App（共 10 个运行中应用），共用登录与应用切换，各自维护业务数据、权限和运行时。技术栈为 TypeScript、React 19、Vite、Express 5 和 Drizzle，要求 Node.js `>=22.16.0`。

应用身份、生命周期、源码根、默认端口和公开路径以 [App manifest](trada/foundation/shared/src/app-manifest.json) 为唯一机器来源；全站唯一业务定名与禁用旧词见 [CONTEXT.md](CONTEXT.md)。未知工作区路径统一返回 404。历史变更通过 Git 历史追溯，线上版本以实际发布状态为准。

## 应用组成

| App | 中文名 | 职责 | 持久化 | 源码 |
| --- | --- | --- | --- | --- |
| PassAuth | 账号 | 统一登录、会话、两档系统身份、App 开通、跨软件岗位模板、组织汇报树与飞书两层入口 | 独立 SQLite；细分业务权限留在各 App | [前端](frontend/apps/platform/) / [后端](backend/apps/platform/) |
| FormDesk | 制单 | 制单过渡工具、双 A4 预览、提货单与送货单 PDF（与 Pacta 同源） | 独立 SQLite 与 App 文件（主档与签章只读 Core PG） | [前端](frontend/apps/formdesk/) / [后端](backend/apps/formdesk/) |
| Stoka | 计划 | 全盘透视、供需匹配、全网页自适应矩阵（库存/在途/客户计划）、Pacta 订单只读投影与共享计划放大 | Core PostgreSQL（`stoka.*`） | [前端](frontend/apps/stoka/) / [后端](backend/apps/stoka/) |
| Pacta | 合同履约 | 业务员 100% 履约闭环：合同录入与维护、订单与发运调度、同源制单台、统一业务费用（`BC-xxxxxx`）与零金额发票协同 | Core PostgreSQL（`pacta.*` + `folio.*`，禁读 Richer 财务敏感表） | [前端](frontend/apps/pacta/) / [后端](backend/apps/pacta/) |
| Richer | 管理会计 | 管理层与财务看板只读看数、经营毛利与最大现金占用分析、收付款提醒与授权 AR/AP 对账核销 | Core PostgreSQL（`public.*` + `folio.*`）与 App 文件 | [前端](frontend/apps/richer/) / [后端](backend/apps/richer/) |
| Seal | 用印 | 广荟食品飞书审批接收、PDF 预览内用印编辑、用印归档与全文搜索 | 独立 SQLite 与 App 文件（签章只读 Core PG） | [前端](frontend/apps/seal/) / [后端](backend/apps/seal/) |
| Expenses | 报销 | 发票识别与复核、报销批次、广荟食品飞书审批、个人 6 笔历史归档与全附件合并打印 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/expenses/) / [后端](backend/apps/expenses/) |
| Calculator | 盈利测算 | 盈利测算与按账号保存的命名记录 | 独立 SQLite | [前端](frontend/apps/calculator/) / [后端](backend/apps/calculator/) |
| Folio | 资料 | 往来集团、主体、产品、规格、库存仓/客户地点、印章与签名及合同主档 | Core PostgreSQL（`folio.*`）与附件存储 | [前端](frontend/apps/folio/) / [后端](backend/apps/folio/) |
| Label | 标签 | 样品标签模板、Folio 主体与联系人只读目录、A4 编辑与打印 | 独立 SQLite，模板按账号隔离 | [前端](frontend/apps/label/) / [后端](backend/apps/label/) |

普通用户通过 PassAuth `module_grants` 显式开通业务 App，新账号默认不开通；系统管理员可访问全部 App 并按各应用最高权限生效。各应用细分功能权限与数据范围由各应用自有表持久化并在服务端强制校验，PassAuth 通过岗位模板与内部管理接口编排，已取消子软件内固定角色单选。

## 文档导航

| 要做的事 | 入口 |
| --- | --- |
| 业务词典、应用定名与禁用旧词 | [CONTEXT.md](CONTEXT.md) |
| Agent 硬约束与常用验证命令 | [AGENTS.md](AGENTS.md) |
| 查找全部当前规范 | [文档索引](docs/README.md) |
| 认证、账号、跨 App 身份 | [认证边界](docs/architecture/auth-boundaries.md) |
| UI 判断核、例外登记与组件速查 | [UI 硬约束速查](DESIGN.md)、[UI 契约与例外](docs/ui/trada-ui-design-system.md)、[llms.txt](trada/design-system/llms.txt) |
| 核心业务规则 | [Stoka](docs/domain/stoka-rules.md)、[Pacta](docs/domain/pacta-rules.md)、[Richer](docs/domain/richer-rules.md)（其余见 [文档索引](docs/README.md)） |
| 飞书共享身份与报销配置 | [共享身份启用](docs/runbooks/feishu-identity-enablement.md)、[广荟飞书报销配置](docs/integrations/expenses-feishu-setup.md) |
| 提交、推送与生产发布 | [发布 Quickstart](docs/runbooks/release-quickstart.md)、[备份维护](docs/runbooks/backup-maintenance.md) |

## 本地开发

在根目录安装锁定依赖，参考各后端 `.env.example` 配置安全的本地 development/test 数据源（Folio / Stoka / Pacta / Richer 共用 Core PostgreSQL；受保护 App 依赖 PassAuth），然后按需启动：

```bash
npm ci
npm run dev:platform
# 另开终端启动目标业务 App（platform / formdesk / stoka / seal / expenses / richer / calculator / folio / label / pacta）：
npm run dev:pacta
```

默认端口与公开路径见 `trada/foundation/shared/src/app-manifest.json` 及各 App Vite 配置，最终地址以启动输出为准。验收后按 [AGENTS.md](AGENTS.md#本地可验收交付) 停止本任务启动的服务。

## 验证与交付

```bash
npm run check:boundaries
npm run check:architecture
npm run verify:affected -- --base HEAD~1
npm run verify
```

本地提交、合入、远端推送和生产发布分别按本单授权执行；涉及生产时先读仓库外服务器资料，再运行 `npm run deploy:status` 和 `npm run deploy:plan`，按计划执行且不绕过 `blocked`。

## 架构与安全边界

- `frontend/apps/<app>/` 与 `backend/apps/<app>/` 拥有各自业务、数据、文件、权限、审计和备份；跨 App 交互除 Core PG 经由 `@trada/core-db` 的显式只读/同库事务契约外，均走明确 HTTP 契约。
- 共享层集中于 `trada/foundation/`、`trada/design-system/`、`trada/tooling/`；`packages/trada-core-db` 承接 Core PG 受控子路径跨应用契约，`packages/formdesk-domain` 与 `packages/logistics-pdf-renderer` 为 FormDesk 与 Pacta 同源物流单据共享包，`packages/document-text` 由 Expenses 消费，`packages/feishu-identity` 由 PassAuth 托管。
- 真实密码、token、密钥、证书、生产连接串、真实 `.env`、数据库、备份、上传与日志不进入 Git；服务器敏感资料仅存仓库外目录，见 [AGENTS.md](AGENTS.md#硬约束违反会损坏数据或生产)。

使用 coding agent 前请阅读 [AGENTS.md](AGENTS.md)、[CONTEXT.md](CONTEXT.md) 与 [DESIGN.md](DESIGN.md)。
