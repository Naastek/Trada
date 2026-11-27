# Trada

Trada 是 npm workspaces monorepo，包含 PassAuth（账号）和 10 个业务 App（共 11 个运行中应用），共用登录与应用切换，各自维护业务数据、权限和运行时。技术栈为 TypeScript、React、Vite、Express 和 Drizzle，要求 Node.js `>=22.16.0`。

应用身份、生命周期、源码根、后端端口和公开路径以 [App manifest](trada/foundation/shared/src/app-manifest.json) 为准；全站唯一业务定名与禁用旧词见 [CONTEXT.md](CONTEXT.md)。未知工作区路径统一返回 404。历史变更通过 Git 记录追溯，线上版本以实际发布状态为准。

## 应用组成

| App | 中文名 | 职责 | 持久化 | 源码 |
| --- | --- | --- | --- | --- |
| PassAuth | 账号 | 统一登录、会话、两档系统身份、App 开通、跨软件岗位模板、组织汇报树与飞书两层入口 | 独立 SQLite；细分业务权限留在各 App | [前端](frontend/apps/platform/) / [后端](backend/apps/platform/) |
| FormDesk | 制单 | 制单、双 A4 预览、提货单与送货单 PDF、个人签名 | 独立 SQLite 与 App 文件（主档只读接 Core PG） | [前端](frontend/apps/formdesk/) / [后端](backend/apps/formdesk/) |
| Stoka | 计划 | 全盘透视、供需匹配、全网页自适应矩阵（库存/在途/计划/订单）、共享计划放大与备份 | Core PostgreSQL（独立 schema） | [前端](frontend/apps/stoka/) / [后端](backend/apps/stoka/) |
| Pacta | 合同履约 | 业务员 100% 履约主工作台：合同录入与维护、订单与发运调度、同源制单台、运费与异常记录 | Core PostgreSQL（`pacta.*`，只读 `folio.*`，不碰 Richer 财务表） | [前端](frontend/apps/pacta/) / [后端](backend/apps/pacta/) |
| Richer | 管理会计 | 管理层与财务只读看数、经营毛利与最大现金占用分析、收付款提醒与结算核销 | Core PostgreSQL（`public.*`）与 App 文件 | [前端](frontend/apps/richer/) / [后端](backend/apps/richer/) |
| Seal | 用印 | 广荟食品飞书审批接收、合同预览、印章与签名、用印归档和搜索 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/seal/) / [后端](backend/apps/seal/) |
| Expenses | 报销 | 发票识别与复核、报销批次、规则、广荟食品飞书审批、导出与审计 | 独立 SQLite 与 App 文件 | [前端](frontend/apps/expenses/) / [后端](backend/apps/expenses/) |
| Calculator | 盈利测算 | 盈利测算与按账号保存的命名记录 | 独立 SQLite | [前端](frontend/apps/calculator/) / [后端](backend/apps/calculator/) |
| Folio | 资料 | 往来集团、主体、产品、规格、库存仓/客户地点、印章与签名等全站共同资料 | Core PostgreSQL（`folio.*`）与附件存储 | [前端](frontend/apps/folio/) / [后端](backend/apps/folio/) |
| Buttercheck | 为了黄油！ | 临时送货资料识别、证据查看与核对 | 任务材料仅在已认证会话内存；权限覆盖与审计独立 SQLite | [前端](frontend/apps/buttercheck/) / [后端](backend/apps/buttercheck/) |
| Label | 标签 | 样品标签模板、Folio 主体与联系人只读目录、A4 编辑与打印 | 独立 SQLite，模板按账号隔离 | [前端](frontend/apps/label/) / [后端](backend/apps/label/) |

普通用户通过 PassAuth `module_grants` 显式开通业务 App，新账号默认不开通；系统管理员可访问全部 App 并按各应用管理员生效（账号停用、会话失效和强制改密门禁仍然适用）。各应用的细分功能权限与数据范围由各应用自有表持久化并在服务端强制校验，PassAuth 通过岗位模板与内部管理接口统一编排，已取消子软件内固定角色单选。

## 文档导航

| 要做的事 | 入口 |
| --- | --- |
| 业务词典、应用定名与禁用旧词 | [CONTEXT.md](CONTEXT.md) |
| 开发、验证、完成交付 | [开发规范](docs/development.md)、[Agent 硬约束](AGENTS.md) |
| 查找全部当前规范 | [文档索引](docs/README.md) |
| 理解目录、依赖和运行边界 | [仓库地图](docs/architecture/current-repo-map.md)、[公共层](trada/README.md) |
| 认证、账号、跨 App 身份 | [认证边界](docs/architecture/auth-boundaries.md) |
| UI、表单、表格、状态与新 App 接入 | [UI 硬约束速查](DESIGN.md)、[UI 唯一规范](docs/ui/trada-ui-design-system.md)、[UI 包契约](trada/design-system/README.md) |
| Stoka / Pacta / Richer 业务与操作 | [Stoka 领域规则](docs/domain/stoka-rules.md)、[Pacta 后端说明](backend/apps/pacta/README.md)、[Richer 领域规则](docs/domain/richer-rules.md) |
| 飞书身份、事件与组织应用统一 | [身份包](packages/feishu-identity/README.md)、[事件入口](backend/integrations/feishu-ingress/README.md) |
| 提交、推送与生产发布 | [发布 Quickstart](docs/runbooks/release-quickstart.md)、[范围发布与恢复](docs/runbooks/scoped-release.md)、[备份维护](docs/runbooks/backup-maintenance.md) |
| UI 文档 | [UI 文档索引](docs/ui/README.md) |

## 本地开发

先按 [AGENTS.md](AGENTS.md) 和当前任务约定核对现有改动与服务，复用没有冲突的主工作区。本地配置参考各后端 `.env.example`，数据源须明确为安全的 development/test 环境。Folio、Stoka、Pacta、Richer 共用 Core PostgreSQL（按 schema 隔离）；受保护 App 需要 PassAuth。账号初始化和 App grant 按 [PassAuth 后端说明](backend/apps/platform/README.md) 准备。

在根目录安装锁定依赖，再按需启动：

```bash
npm ci
npm run dev:platform
# 另一个终端启动所需业务 App，例如：
npm run dev:expenses
```

| App | 根目录启动命令 | 前端默认地址 | 后端默认端口 |
| --- | --- | --- | --- |
| PassAuth | `npm run dev:platform` | http://127.0.0.1:5173 | `5176` |
| FormDesk | `npm run dev:formdesk` | http://127.0.0.1:5174 | `8791` |
| Stoka | `npm run dev:stoka` | http://127.0.0.1:5175 | `3000` |
| Seal | `npm run dev:seal` | http://127.0.0.1:5177 | `8792` |
| Expenses | `npm run dev:expenses` | http://127.0.0.1:5179 | `8794` |
| Richer | `npm run dev:richer` | http://127.0.0.1:5180 | `8795` |
| Calculator | `npm run dev:calculator` | http://127.0.0.1:5181 | `8796` |
| Folio | `npm run dev:folio` | http://127.0.0.1:5182 | `8797` |
| Buttercheck | `npm run dev:buttercheck` | http://127.0.0.1:5183 | `8798` |
| Label | `npm run dev:label` | http://127.0.0.1:5184 | `8799` |
| Pacta | `npm run dev:pacta` | http://127.0.0.1:5185 | `8800` |

前端默认端口来自各 App 的 `package.json` 或 Vite 配置；最终地址以启动输出为准。后端默认端口由 manifest 与各 App 运行配置约定，可被开发环境覆盖。生产公开入口统一在 `/trada/` 下，API 前缀以 manifest 为准；本地 Vite 负责相应代理。

验收后按 [本地可验收交付](AGENTS.md#本地可验收交付) 停止本任务启动的服务，保留需要复用的数据与备份。不要停止其他任务的服务或清理归属不明的资源。

## 验证与交付

```bash
npm run verify
npm run verify:affected -- --base HEAD~1
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json
npm run check:boundaries
```

增量验证是本地便利工具，不保证覆盖所有跨 App 契约；完整检查及风险说明见 [开发规范](docs/development.md)。CI 对每次改动执行同一受影响检查。

提交、推送和部署按用户授权分别执行。仅文档或工程固化可以完成检查后提交并推送；涉及生产时，先读取仓库外服务器资料，再依次运行 `npm run deploy:status` 和 `npm run deploy:plan`，按计划执行，不绕过 `blocked`。版本身份由构建生成，见 [版本追溯](docs/development.md#版本追溯)。

[GitHub Verify](.github/workflows/verify.yml) 响应 PR、`main` push 和手动运行，复用受影响检查入口，不定时重复完整检查。工作流不部署生产；配置 required check 后才构成合并门禁。CI 能否实际执行须读取对应提交的运行结果，不能根据工作流文件推断。

## 架构与安全边界

`frontend/apps/<app>/` 与 `backend/apps/<app>/` 拥有各自业务、数据、文件、权限、审计和备份。跨 App 交互除 Core PG 经由 `@trada/core-db` 的显式只读/同库事务契约外，均走明确 HTTP 契约，禁止直接导入其他 App 的内部实现。

[公共层](trada/README.md) 集中 `trada/foundation/`、`trada/design-system/`、`trada/tooling/` 和当前规范。FormDesk 专属解析留在 `packages/formdesk-domain/`；通用文字提取留在 `packages/document-text/`，由 Expenses 与 Buttercheck 消费；飞书个人身份留在独立的 `packages/feishu-identity/` SQLite，由 PassAuth 托管接口。身份共享不改变 App grant、业务权限、审批和收款配置的归属。

真实密码、token、密钥、证书、生产连接串、真实 `.env`、数据库、备份、上传、日志、`.private/` 与 `.codex-local/` 不进入 Git。`.env.example` 可作为占位模板；`.env.production` 必须逐项确认没有敏感值。服务器资料只保存在 [AGENTS 指定的仓库外目录](AGENTS.md#硬约束违反会损坏数据或生产)，不要复制到项目文档或提交中。

使用 coding agent 前阅读 [AGENTS.md](AGENTS.md)、[CONTEXT.md](CONTEXT.md) 与 [DESIGN.md](DESIGN.md)。
