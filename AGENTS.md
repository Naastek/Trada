# Agent 工作指南

本文件是 Trada 的 agent 约定唯一真实来源。它只保留必须常驻上下文的硬约束和入口；发布、UI、业务细节通过链接维护，不在这里复制。

> **交付卡（提交/发布必看）**：改完先跑 `npm run verify:affected -- --dry-run`；提交时影响 App 的改动补 `Release-Note-Zh:`；发布前依次跑 `npm run deploy:status` 和 `npm run deploy:plan`，按 plan 输出的命令执行。操作细节见 [发布 Quickstart](docs/ops/release-quickstart.md)。

## 项目概览

Trada 是 10 个运行 App 的统一工作区：PassAuth、FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck（为了黄油！）、Label。每个 App 有独立前端、后端、数据库、权限和备份，共用 PassAuth 登录壳层。Fapiao 已退役，只保留 404 门禁、审计和负向回归。

技术栈：Node >= 22.16.0、TypeScript ~5.9、React 19 + Vite 8、Express 5、Drizzle ORM、Vitest 4、lucide-react。Stoka / Richer 用 Postgres；其余业务 App 用 SQLite；Buttercheck 的任务材料仅保存在会话内存，功能权限覆盖与审计使用独立 SQLite。

App 身份、源码根、端口、路径和生命周期以 `trada/foundation/shared/src/app-manifest.json` 为机器可读单一来源。

## 边界分级

**必须做：**

- 改动前读 [README](README.md)、[开发规范](trada/docs/development.md) 和目标任务相关文档；改完按「完成前检查」验证。
- 有可运行入口的改动必须实际启动受影响服务、准备安全可重复的本地数据并完成关键流程验收；验收后默认清理本次临时服务。
- 涉及迁移、seed、备份、财务/月结写入、敏感字段、令牌、生产配置时，逐条遵守「工程与数据安全硬约束」。
- 统一 UI（页头/AppShell/侧栏/Modal/状态/通知/权限/上传）改动必须检查 manifest 中全部 `runtimeEnabled` App；页头只走共享 `Page`。
- Critical / High / Medium 修复必须补可重复的回归测试。

**先问再做：**

- 提交、push 和生产部署是三个独立动作；只完成已明确授权的阶段。生产发布必须使用确认完整 HEAD 的正式入口。
- 修改共享/可复用组件本体前，确认是否连组件一起改，避免只改调用处。
- 删除列/表、`delete`、`truncate`、重写历史数据的迁移，以及修改 Nginx/部署脚本/共享服务器资源，先说明影响并取得确认。

**绝不要做：**

- 提交密码、token、密钥、生产 `.env`、证书、数据库或备份文件。
- 把 FormDesk / Stoka / Seal / Richer / Expenses / Folio / Label 的业务数据或业务权限混进 platform/auth、`trada/foundation/shared/`、`trada/foundation/contracts/`、`trada/foundation/backend-kit/` 或 `trada/design-system/`。
- 手改 `dist/`、`dist-server/` 或已应用的 `backend/apps/stoka/drizzle/*.sql` 迁移。
- 在 seed 中覆盖用户维护的值；运行期裸复制 SQLite 主文件当备份。
- 把会话令牌写入 `localStorage` / `sessionStorage`；前端吞掉 API 错误展示假成功。
- 把根 `/api/*` 退役路由当作新接口入口。

## 先读上下文

| 任务 | 先读 |
|---|---|
| 日常开发、验证范围、完成标准 | [trada/docs/development.md](trada/docs/development.md) |
| 当前目录/运行时/共享包地图 | [current-repo-map.md](trada/docs/architecture/current-repo-map.md) |
| 认证、账号中心、跨 App 身份 | [auth-boundaries.md](trada/docs/architecture/auth-boundaries.md) |
| UI、壳层、权限展示、新 App 接入 | [trada-ui-design-system.md](trada/docs/ui/trada-ui-design-system.md) |
| Stoka 业务规则 | [docs/domain/stoka-rules.md](docs/domain/stoka-rules.md) |
| Richer 财务/利润/合同规则 | [docs/domain/richer-rules.md](docs/domain/richer-rules.md) |
| 生产发布/回滚 | [release-quickstart.md](docs/ops/release-quickstart.md)、[scoped-release.md](trada/docs/ops/scoped-release.md) |

新增用户可见文案前，先读 UI 规范的「文案准入与交付门槛」和「信息分层与按需说明」。

## 目录边界

- `frontend/apps/<app>/`、`backend/apps/<app>/`：各 App 自有前端、后端、数据库、上传、日志、备份和业务权限。
- `trada/foundation/shared/`：App manifest、模块授权模型、端口拓扑、导航/传输等安全共享代码。
- `trada/foundation/contracts/`：稳定的跨包 DTO/schema；不放运行时、路由、数据库或 UI。
- `trada/foundation/backend-kit/`：共享后端传输不变量；不放 actor、业务权限、工作流或数据库。
- `packages/document-text/`：通用 OCR/PDF/图片文字提取；发票和合同业务规则留在各自 App。
- `packages/formdesk-domain/`：FormDesk 专属纯领域逻辑，不是跨 App 共享层。
- `trada/design-system/`：共享 UI、AppShell、表单、表格、状态、Modal、主题和 token；不放业务数据或权限。
- `trada/tooling/scripts/ops/`：发布、备份、回滚和兼容门禁工具。
- `.codex-local/`、`.private/`：本地私有目录，不进入版本控制。

共同资料以 Folio 为正式来源：在 Folio 新增/编辑 → 各 App 选用，飞书只接收单向备份。primary 提供受持久许可约束的正式切换入口；生产切换必须使用 primary 专用审查记录及正式发布计划，不得直接切换开关、删除历史台账或恢复旧 writer。边界见 [正式资料与单向备份契约](docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)。

## 命令入口

```bash
npm run dev:<app>                 # formdesk / stoka / seal / expenses / platform / richer / calculator / folio / buttercheck / label
npm run verify:affected           # 按实际改动验证
npm run test / npm run lint / npm run build
npm run check:boundaries
npm run verify:architecture
npm run setup:hooks               # 每个 clone 一次，安装 commit-msg 钩子
npm run deploy:status             # 只读：生产版本 / read-model / 维护门 / 锁
npm run deploy:plan               # 只读：范围 + 缺失项 + 建议命令
npm run deploy:production -- --confirm-production-head <full-HEAD-sha> [mode]
```
验证矩阵、按 App 构建和数据库命令见 [开发规范](trada/docs/development.md) 与各 App README。

## Git / 提交约定

- 交付链：整合已完成改动 → 自动测试 → 必要验收 → 提交 → 部署同一提交 → 线上验证 → push。只纳入归属明确且获授权的改动。
- 提交信息用英文祈使句；影响 App 版本的提交在正文写 `Release-Note-Zh: 中文更新说明`。格式和示例见 [版本追溯](trada/docs/development.md#版本追溯) 与 [发布 Quickstart](docs/ops/release-quickstart.md)。
- 发布前必须跑 `npm run deploy:status` 和 `npm run deploy:plan`。plan 报 `blocked` 时先处理原因，不要用 `--full` 或 `--folio-read-model` 绕过判断。
- 生产存在 Folio 持久 journal（通常为 `active`）时，完整发布按计划使用 `--folio-read-model` 或 `--folio-primary`；失败态用 `--recover-failed-commit <sha>`。不要删除 journal、维护门、部署锁或 pending 标记。
- 不自行 pull、创建 PR、强推或删除分支；远端操作只在授权范围内执行。
- 发布失败保留维护、备份、候选和证据，不把部分完成说成成功。

## 数据和权限规则

- Platform/auth 只保存共享账号、密码哈希、状态、平台管理员标记、模块 grant、会话状态和本人受控主题偏好；不保存业务权限、业务 profile 或业务数据。
- `authUserId` 是跨 App 稳定身份桥；业务权限、profile、操作日志归属由各 App 自己维护。
- PassAuth 可通过各 App 内部管理 API 初始化/查询 profile、转发业务权限；最终校验、存储和审计仍在各 App。
- 各 App 数据库、上传、备份、日志和业务权限严格隔离；跨 App 只通过明确 HTTP 契约。
- 共享包和 platform 不得包含业务数据、凭据、备份逻辑或生产配置。

详细规则见 [auth-boundaries.md](trada/docs/architecture/auth-boundaries.md)。

## 认证和账号中心

- 共享路由统一在 `/trada/` 下；每个 App 的 `publicBasePath` / `apiBasePath` 以 manifest 为准。Fapiao 旧路由必须 404。
- 账号创建、显示名、账号类型、状态、密码修改/重置、模块 grant 统一在 PassAuth 账号中心；Expenses/Calculator/Folio/Buttercheck/Label 不建本地 profile。
- FormDesk/Stoka/Seal/Richer 保留本地业务权限和 profile；平台管理员在各 App 内按管理员生效，但不绕过账号/会话/改密门禁。
- 会话只保存最小认证信息；所有运行 App 必须接入共享 `sessionGuard` / `SessionExpiredDialog`，401、空闲和跨标签页撤销都必须进入硬门禁。
- 服务器信息只放在仓库外共享目录；Nginx/部署/新模块改动前先读该目录。

## 变更原则

- 改动小而聚焦，不顺手重构无关代码；不覆盖用户或其他任务的未提交改动。
- 修 bug 先用失败用例或明确复现锁定问题；新增行为补测试。
- 前端保持紧凑、表格优先、8px 圆角、lucide-react 图标，不做营销页。
- 后端明确输入校验、错误返回、会话权限、事务和持久化边界。
- 文档写当前真实状态；规划内容标明未来目标。
- 新建/提升共享 module 前确认至少两个长期 adapter、同一 invariant、明确排除职责和 deletion test；生命周期 `retiring`/`retired` 的 App 不塑造新共享接口。新建 App 先 dry-run scaffold，保持 `runtimeEnabled=false`、`grantable=false`。

## UI 一致性与前端入口覆盖（硬约束）

同类 UI 必须走共享 `@trada/ui` / Layout / Config，禁止各 App 重造同名组件或 CSS。完整规则与例外登记见 [UI 规范](trada/docs/ui/trada-ui-design-system.md)。

- 页头只走共享 `Page`，默认紧凑；不手写 `workspace-header` 或本地覆盖。
- 通用确认/编辑弹窗走共享 `Modal`；加载/空/错误/成功/无权限走 `@trada/ui/states`。
- 瞬时通知走 `@trada/ui/toast`，每个运行 App 挂载一个 `ToastProvider`；不用浏览器 `alert` 或系统 `Notification`。
- z-index 阶梯不可破坏：`mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)`。
- 所有运行 App 必须接入 `sessionGuard` + 不可关闭的 `SessionExpiredDialog`；退出必须先真实调用 PassAuth logout，失败保留重试，成功后再通知并跳转。
- 滚动条只走共享 `--trada-scrollbar-*` token；业务 CSS 不得声明 `scrollbar-width`、`scrollbar-color` 或 `::-webkit-scrollbar`。
- 文件/图片/附件上传一律 `@trada/ui/form` `FileInput`；单选一律 `SelectField` 或 `ChoiceSelectControl`，禁止原生 `<select>` / `<input type=file>`。
- 顶层页面、业务 Tab、侧栏记录和改变工作区语义的下钻必须使用可校验 URL 状态；刷新、reload、权限 bootstrap 后保持位置，无权限时回退默认。

新增后端能力要判断是否需要前端入口；不需要时标注 internal / system job / admin only / service-to-service / deprecated / future / flag / permission gated。判定前端缺失前必须 grep 到实际实现。

## 工程与数据安全硬约束

**迁移与 seed**

- 迁移默认只加列、加表、加索引、加约束。删除/重写历史数据必须限定在可重算派生数据或已确认退役字段，幂等、可重复执行，并在 PR 说明影响。
- seed 只补齐缺失基础数据；已有数据必须 `on conflict do nothing` 或显式跳过。Stoka 容器每次启动都会重跑 migrate + seed，seed 必须幂等且不覆盖用户值；`parameters` 只刷新元数据，不回写 `value_json`。
- 新增 seed/迁移补回归测试，验证重跑不覆盖用户改动、缺失数据会补齐。

**备份与恢复**

- Stoka Postgres 逻辑备份在单个 `repeatable read` 快照事务内读取；恢复先建 pre-restore 备份，再覆盖并要求确认文本。
- FormDesk / Seal / PassAuth / Expenses / Calculator / Folio / Label / Buttercheck 权限库的 SQLite 在线备份必须用 `.backup` / `db.backup()`，不得裸复制主文件。备份要校验、可恢复。

**后端校验、权限与事务**

- 财务、成本、报价、利润、提成、业绩、库存、计划、月结/锁账写入必须在后端校验金额/数量/日期/枚举/ID/非空/非负/上限，并在多表/多步时使用事务。
- 锁账期间历史写入必须由后端拒绝；RBAC 必须在服务端强制，读写分离；前端隐藏按钮不等于鉴权，API 要独立鉴权和 IDOR 校验。

**敏感字段与审计**

- 成本、价格、利润、提成、密码、token、密钥不得出现在普通响应、写入响应、导出或审计明文。审计记录谁、何时、做了什么、对象 ID，不记录敏感值。
- 失败登录可审计、可限流；错误信息不暴露账号是否存在。

**前端与令牌**

- 会话令牌只走 httpOnly cookie；前端缓存不得写入令牌或越权数据，并按用户隔离。
- 前端不得假成功；API 错误必须如实反馈。
- 动态公式/表达式不得用 `eval` / `new Function`；HTML 注入点严格转义或规避。

**生产配置与部署**

- 生产/预发拒绝默认、占位、弱密钥（session secret、internal token、bridge secret、初始管理员密码等）；新增密钥补同等守卫。
- 生产 cookie 必须 `Secure`（TLS + `trust proxy`）；安全响应头在 Nginx 边缘统一下发，自带 `add_header` 的 location 要重复安全头。
- 升级 Docker/Node/依赖后同步验证 build + test + 容器启动。

**验证与回归**

- 验证范围依据实际变更和依赖关系确定；共享包、认证、根依赖、架构、部署或未知范围自动扩大验证。
- 先用 `verify:affected --dry-run` 确认范围；已通过检查记录命令、版本/工作区状态和环境，输入变化或失败时重跑。
- `verify:app` 只是聚焦诊断，不授予发布覆盖证明；不得把保守回退算成提速。
- Richer 列表优化必须保留历史条款、成本顺序、冻结资料和服务端可见范围；异步刷新覆盖旧成功/旧失败、卸载、401 和重试，取消读取不能取消业务写入。

## 安全和私密信息

禁止提交：密码/token/密钥/证书/生产连接串、真实 `.env`、服务器登录信息、SSH 密钥、SQLite/Postgres 数据或备份、`.private/`、`.codex-local/`、`.playwright-cli/`、`tmp/`、`output/`、`outputs/`、日志和上传文件。`.env.example` 可提交；`.env.production` 必须逐项确认只有占位符。

服务器访问细节只放在仓库外共享目录：`/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`。

## 本地可验收交付

- 优先复用已有本地服务；新建服务记录 PID、端口、工作目录、停止方式，验收后清理。
- 按影响范围启动前端/后端；共享 UI 或认证改动分批覆盖受影响 App。
- 示例数据只写本地 development/test 环境，幂等、可清理，不覆盖用户数据，不连接生产/预发。
- 只改发布/验证/回滚工具时，用真实 CLI 计划、隔离 fixture、故障退出和 proof 验收；未改业务不强制启动全部 App。
- 若依赖、凭据、端口或数据库导致无法验收，报告具体阻塞、已完成的自动化验证和未覆盖风险，不宣称完整完成。

## 完成前检查

- 文档改动：检查链接、命令和路径真实存在。
- 单 App：`npm run verify:app -- <app-key>` 或聚焦测试 + lint/build。
- 跨 App/共享/认证/架构：`npm run check:boundaries`、`npm run verify:architecture`，以及相关 test/lint/build。
- 重要前端流程：浏览器或 Playwright 验证登录、切换模块、普通用户权限和退出。
- 所有可运行改动：按「本地可验收交付」实际走通关键流程，并核对临时服务已清理或说明保留理由。
- 发布前：`npm run deploy:status` + `npm run deploy:plan`；按 plan 执行，不绕过 blocked 原因。

## 发布与运维入口

- [发布 Quickstart](docs/ops/release-quickstart.md)：状态、计划、模式决策树、常见错误。
- [按范围发布与中断恢复](trada/docs/ops/scoped-release.md)：范围规则、维护门、备份、回滚。
- [Folio 正式资料切换](docs/ops/folio-primary-cutover.md)。
- [Folio read-model 切换](docs/ops/folio-read-model-cutover.md) 与 [启动屏障](docs/ops/folio-read-model-guard.md)。
- [备份维护与保留](trada/docs/ops/backup-maintenance.md)。
