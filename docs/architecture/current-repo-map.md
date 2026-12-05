# Current Repo Map（唯一架构地图）

Trada 是 npm workspaces monorepo，包含 10 个运行中前后端应用对（PassAuth 宿主 + 9 个可授权业务 App）。应用身份、生命周期、源码根、默认端口与公开路径以 `trada/foundation/shared/src/app-manifest.json` 为唯一机器来源（改动后运行 `npm run generate:app-manifest` 并通过 `npm run check:architecture` 校验）。

## 1. 应用与存储归属

| App | 前端 | 后端 | 持久化与核心边界 |
| --- | --- | --- | --- |
| **PassAuth** | `frontend/apps/platform` | `backend/apps/platform` | 独立 SQLite；共享账号、会话、两档系统身份、9 个业务 App grant、岗位模板与汇报树；可选托管 `packages/feishu-identity` 与 `backend/integrations/feishu-ingress`；**禁止持久化任何业务数据或细分业务权限副本** |
| **FormDesk** | `frontend/apps/formdesk` | `backend/apps/formdesk` | 独立 SQLite + App 文件 + **只读 Core PG**（`folio.*` 主档与签章）；与 Pacta 同源复用 `@trada/formdesk-domain` 与 `@trada/logistics-pdf-renderer` |
| **Stoka** | `frontend/apps/stoka` | `backend/apps/stoka` | Core PG（`stoka.*` + 只读 `folio.*` + 只读 `pacta.dispatch_batches` 订单投影）；网页自适应矩阵维护库存/在途/计划，独立操作日志与应用内 JSON 备份 |
| **Pacta** | `frontend/apps/pacta` | `backend/apps/pacta` | Core PG（`pacta.*` + `folio.*` 合同/主档协同）+ App 导出 PDF；业务员 100% 履约主工作台、统一业务费用（`BC-xxxxxx`）与零金额交票协同；**严禁读取 Richer 财务敏感表（`public.*`）** |
| **Richer** | `frontend/apps/richer` | `backend/apps/richer` | Core PG（`public.*` + 同库 `folio.*` 合同同步 + 只读 `pacta.*` 履约与交票）+ App 文件；管理看板只读看数 + 授权 AR/AP 核销、收付款提醒与月度利润核实；**禁触 `stoka.*`** |
| **Seal** | `frontend/apps/seal` | `backend/apps/seal` | 独立 SQLite + App 文件 + **只读 Core PG**（`folio.signing_assets` 企业印章与个人签名）；广荟食品飞书审批接收、精确 A4 用印工作区与归档搜索 |
| **Expenses** | `frontend/apps/expenses` | `backend/apps/expenses` | 独立 SQLite + App 文件；发票识别与复核、广荟食品飞书报销审批、个人 6 笔历史归档与一键合并打印 |
| **Calculator** | `frontend/apps/calculator` | `backend/apps/calculator` | 独立 SQLite；按 `authUserId` 严格隔离的盈利测算记录（无本地 profile） |
| **Folio** | `frontend/apps/folio` | `backend/apps/folio` | Core PG（`folio.*`）+ `FOLIO_STORAGE_DIR` 附件存储；全站共同主档（集团/主体/产品/规格/库存仓与客户地点/联系人/印章与签名/合同主档）与审计历史 |
| **Label** | `frontend/apps/label` | `backend/apps/label` | 独立 SQLite；按 `authUserId` 隔离的样品标签模板，经服务端专用 `FOLIO_LABEL_TOKEN` 只读调用 Folio `/internal/label/catalog` |

## 2. 跨应用集成、领域包与共享层

### 前端跨应用产品集成（`frontend/integrations/`）
跨 App 复用但包含产品语义的前端模块，不下沉到 `@trada/ui`：
- `contractEntry/`：Pacta 与 Richer（及 Folio）共用的合同录入与编辑模块（含 AI 识别回填与草稿）。
- `folioCatalog/`：Folio、FormDesk、Richer、Stoka、Pacta、Label 复用的主档目录展示与原位编辑。
- `logisticsDocumentPreview/` & `logisticsDraftWorkbench/`：FormDesk 与 Pacta 同源《提货委托书》/《送货单》1080px 横版 A4 纸张预览与制单工作台。
- `feishuIdentity/`、`themePreference/`、`tableViewPreference/`、`passAuthSession.ts`：个人「我的飞书账号」、四品牌主题偏好、表格列偏好与 PassAuth 会话核验适配器。

### 后端与领域包（`packages/` & `backend/integrations/`）
- `packages/trada-core-db`：Core PG 共享 Drizzle schema（`folio.*`、`pacta.*`、`stoka.*` 边界契约）、单调序列、合同/订单回收站与双向财务互斥锁；消费方为 `folio`、`pacta`、`richer`、`stoka`、`formdesk`（只读）、`seal`（仅 `signing_assets` 只读）。
- `packages/formdesk-domain` & `packages/logistics-pdf-renderer`：FormDesk 与 Pacta 同源物流单据纯领域解析与 PDF 渲染包。
- `packages/document-text`：受限文档字节、MIME 与坐标 OCR 提取（仅 `expenses` 消费，若移除消费者则一并删除）。
- `packages/feishu-identity`：独立 SQLite 飞书个人组织身份库（`tenant_key + user_id`），由 PassAuth 托管 HTTP API，Seal / Expenses 消费。
- `backend/integrations/feishu-ingress`：飞书回调准入与验签分流，由 PassAuth 托管，不含业务库或身份库。

### 平台共享层（`trada/`）
- `trada/design-system`（`@trada/ui`）：无业务语义的共享组件、令牌、自托管字体（`/trada/fonts/`）、动效与守卫测试。
- `trada/foundation/shared`：纯 TS manifest 产物、运行时拓扑、浏览器请求基础与导航状态工具（不含 React/Express/DB）。
- `trada/foundation/contracts`：稳定跨边界纯 DTO 与 manifest 派生模块键。
- `trada/foundation/backend-kit`：经至少两消费者验证的后端传输不变量（PassAuth 校验、内部令牌、SQLite/HTTP 错误与能力权限辅助）。
- `trada/tooling/{config-presets,scripts,host-maintenance,account-erasure,test-fixtures}`：共享 TS/ESLint/Vite 预设、边界与架构验证、增量测试、发布与宿主机运维工具。

## 3. 依赖方向、新应用准入与运行时边界

- **依赖禁区（由 `npm run check:boundaries` 强制）**：禁止 `frontend/apps/*` 或 `backend/apps/*` 之间跨 App 直接导入源码；`trada/foundation/*`、`trada/design-system`、`packages/*` 不得导入任何 App 或持有业务权限/凭据/生产配置。具体白名单以 `trada/tooling/scripts/path-ownership.mjs` 与 `check-boundaries.mjs` 为唯一来源。
- **共享包准入原则**：新共享模块须至少有 2 个长期存在的真实 adapter、删除任一 adapter 不改变不变量、明确 App 保留职责并补独立回归；仅因代码相似或共用同一外部供应商不构成共享理由。
- **新应用创建与激活分离**：新建 App 必须先在 `app-manifest.json` 注册前后端工作区并保持 `runtimeEnabled=false`、`grantable=false`，运行 `npm run generate:app-manifest` 与 `npm run check:architecture`；上线激活（App 切换器、Nginx、systemd、每日备份与 `release-coverage.json` 覆盖）作为独立经审变更。退役应用不再重新加入 manifest。
- **前端/后端环境与路由边界**：
  - 前端 `.env.example` **只允许公开 `VITE_*` 变量**（如 `VITE_API_BASE_PATH`），严禁出现数据库 URL、会话密钥、内部令牌、密码或私密路径；本地 Vite 代理变量（`<APP>_DEV_SERVER_URL`）属构建工具环境变量，不写入前端 `.env.example`。
  - 公开生产入口统一位于 `/trada/`（API 前缀 `/trada/<app>/api`），历史根 `/api/*` 与站点根路径已退役，未注册工作区统一返回 `404`。
  - `.env.production`、数据库、备份、上传与密钥绝不进入 Git；服务器地址与生产配置仅存仓库外 `/Users/junyu/DevProjects/SC Server Info/`。
