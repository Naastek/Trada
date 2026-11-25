# Trada 全站散落重复实现与统一收口全景排查报告

- **排查日期**：2026-11-25
- **源码基线**：`main` `f6fd70ce`（已包含 `#204` 进程直启与产物自动回收、`#206` 侧栏 `SidebarFolioGroup` 圆角框与 10 应用 `ContentRefreshTransition` / `@view-transition` 切换动效；并行进行中的 `#207` 正处理语义化版本号规则）
- **排查范围**：全仓 10 个子应用前后端（`platform/passauth`、`folio`、`formdesk`、`richer`、`stoka`、`seal`、`expenses`、`label`、`buttercheck`、`calculator`）、共享与领域包（`trada/design-system`、`trada/foundation/{shared,contracts,backend-kit}`、`packages/{trada-core-db,document-text,feishu-identity,formdesk-domain}`）、前后端集成层（`frontend/integrations/*`、`backend/integrations/feishu-ingress`）、工程与运维脚本（`trada/tooling/*`、`docs/ops/*`）及架构文档。
- **分析原则**：以源码与测试实证为准，兼顾「消除重复维护/隐性缺陷」与「业务隔离/从简不过度工程」，按 **强烈建议统一**、**按需逐步统一**、**建议保持独立** 三级给出结论与分阶段落地路线。

---

## 一、核心结论与分级总览

经过全仓横向穿透核查，Trada 在**顶层导航壳层（`AppShell`）、基础表单原语（禁用原生 `<select>/<input type="file|checkbox">`、零 `window.confirm`）、页面切换透明度过渡（`ContentRefreshTransition` 10/10 全覆盖）以及 SQLite 原生驱动（100% `node:sqlite`，零 `better-sqlite3`）**上已经完成了良好的收口。

当前真正造成**线上功能缺陷、构建/发布断链或高频多处改代码**的散落点，主要集中在 **「Core PG 与 `folioCatalog` 演进后的半程遗留」** 以及 **「共享基础设施已存在但仅 3~4 个应用接入、其余 6~7 个应用手写拷贝」** 两类问题上：

### 1.1 三类结论全景汇总表

| 分级结论 | 维度 | 排查发现项 | 涉及范围 | 紧迫度 | 核心收益 / 保持独立理由 |
|---|---|---|---|---|---|
| **强烈建议统一** | 工程与发布守卫 | **路径归属映射 6+2 处各自硬编码**（导致 `verify` 改 `folioCatalog` 跑 0 条命令静默绿灯、`docs/ops/*` 9 个破损测试漏检、`deploy:plan` 误升级全量发布、`trada-core-db` 迁移漏人工确认门禁） | `trada/tooling/*`、根 `package.json`、`releaseVersionPolicy.json` | **P0** | 堵住 CI/本地验证静默漏检与容器/发布脚本真实断链 |
| **强烈建议统一** | 前端集成与容器构建 | **`frontend/integrations/*` 裸目录幽灵依赖 + `richer/Dockerfile` 漏 `COPY folioCatalog` 破损** | `frontend/integrations/*`、`richer/stoka/label`、`richer/Dockerfile` | **P0** | 修复已破损的 Richer 镜像构建，消除隔离安装缺包风险 |
| **强烈建议统一** | 运维发布与备份脚本 | **Core PG 合库后发布/备份/删号脚本断链与双倍导出**（`deploy-*.sh` 与 `delete-auth-user` 仍连已移除的 Stoka `postgres` 服务及 `folio.sqlite`；仓库 `host-maintenance/*.py` 停留在 `v4`；每日备份对 `richer-postgres-1` 重复两次 `pg_dump`） | `trada/tooling/scripts/ops/*`、`trada/tooling/host-maintenance/*`、`docs/ops/*` | **P0** | 恢复 Stoka/Folio 后端发布与删号能力，每日备份减半 PG I/O |
| **强烈建议统一** | 跨模块主档口径 | **Folio 主档读取口径散落引发的真实数据不一致 + 死代码清理**（FormDesk/Stoka 内部 `/customers` 仍读旧影子表致 PassAuth 授权面板看不到新/改名客户；Richer 残留已 404 的 `/internal/consumers` 调用；Folio 残留 240KB 旧 SQLite 服务端代码） | `@trada/core-db`、`folio`、`formdesk`、`stoka`、`richer` | **P0** | 修复 PassAuth 客户权限列表滞后 Bug，根除双轨死代码 |
| **强烈建议统一** | 数据库基础设施 | **SQLite 连接 PRAGMA 散落与并发/外键隐患**（5 库未开 `WAL`、7 库未设 `busy_timeout`；Seal/Expenses 单进程双连接易锁库；Expenses 未开 `foreign_keys` 致 `ON DELETE CASCADE` 静默失效） | 8 个 SQLite 模块 → 收口至统一 `openTradaSqlite` helper | **P1** | 消除并发 `SQLITE_BUSY` 与级联删除失效风险 |
| **强烈建议统一** | 后端服务壳层 | **10 个后端健康检查三态分裂（200/404/401）+ Stoka 缺 `SIGTERM` 优雅停机 + 5 份逐字复制的 `capabilityPermissions.ts` + `account-capability-erasure` 漏适配 Folio PG** | `backend/apps/*`、`@trada/backend-kit`、`@trada/contracts` | **P1** | 统一运维探针与错误结构，删减 ~500 行逐字重复权限代码 |
| **强烈建议统一** | 前端传输与会话 | **API 客户端（仅 3/10 用 `createBrowserTransport`）、6 份复制的异常脱敏正则、9 份复制的保活/登出、`mobileRefresh` 草稿保护断链（仅 1/7 监听）** | `frontend/apps/*`、`@trada/shared`、`frontend/integrations/*` | **P1** | 10 应用统一 401 门禁、异常脱敏、文件下载与下拉刷新保护 |
| **强烈建议统一** | UI 组件与动效细节 | **共享 `StatusBadge` 缺失（各应用手写 180+ 状态类）、6 套重复旋转 `@keyframes`、`toast.css` 亮色硬编码、顶部 Toast 进场方向反置且缺退场动画** | `trada/design-system`、各前端应用 | **P1** | 补齐高频基础组件缺口，统一全站微交互与暗色主题表现 |
| **强烈建议统一** | 架构与环境文档 | **`AGENTS.md`、`current-repo-map.md`、`runtime-boundaries.md`、`.env.example` 滞后于 Core PG 与 `folioCatalog` 现状** | `AGENTS.md`、`docs/*`、各 `.env.example` | **P1** | 防止后续开发者与 Agent 依据过期拓扑误判边界 |
| **按需逐步统一** | 构建与工程配置 | **`createTradaApiProxy` 收纳 `/trada/folio/api`、统一 Vite 开发端口声明、收敛第三方依赖小版本差异、清理根包 `exceljs`、补共享包 ESLint** | `trada/tooling/config-presets`、各 `package.json` / `vite.config.ts` | **P2** | 降低新工作区接入与依赖升级摩擦 |
| **按需逐步统一** | 前端存量样式与控件 | **Stoka 9,540 行双层历史 CSS（含 100% 死覆盖的 `statusTokens.css`）、3 套 `@trada/ui` CSS 引入方式、PassAuth 19 处原生 `<input>`、`/trada/` 静态切换页双份维护与字体覆盖、日期/金额格式化工具** | `stoka`、`platform`、`formdesk`、`seal`、`expenses` | **P2** | 随页面改动渐进瘦身，避免无业务收益的大规模样式重写 |
| **按需逐步统一** | 后端文档与存储工具 | **5 处手写 Poppler `pdftoppm`/`pdftocairo` 临时目录管理、PDF 文本提取三套方案、Nginx 38 次重复安全头与 Systemd 前缀差异** | `seal`/`expenses`/`buttercheck`/`richer`、`docs/ops/` | **P2** | 抽离窄边界工具函数与配置片段；运维命名稳态优先不强改 |
| **建议保持独立** | 数据库物理拓扑 | **Core PG（Folio/Richer/Stoka + FormDesk 只读）之外的其余 6 个独立 `node:sqlite` + `feishu-identity.sqlite` + Buttercheck 内存态** | `passauth`、`seal`、`expenses`、`calculator`、`label`、`buttercheck` | **保持** | 认证故障隔离、隐私零落盘承诺、轻量个人工具零耦合，强行合库徒增单点故障与迁移风险 |
| **建议保持独立** | 领域权限与审计模型 | **重业务模块本地 RBAC/数据范围（Stoka 7 角色、Richer 交易归属人隔离、Seal 印章资产级授权、FormDesk 客户范围）与差异化审计日志** | `stoka`、`richer`、`seal`、`formdesk`、`expenses` | **保持** | 遵循业务语义与财务脱敏硬约束（如 Richer 审计禁存价格利润明文、Seal 独立用印合规留痕） |
| **建议保持独立** | 专业工作区 UI 与 PDF 渲染 | **Seal PDF 盖章画布、FormDesk A4 票面预览 + Chrome PDF 渲染、Stoka 供需矩阵、Label A4 打印排版、Richer 千问合同视觉识别 vs 本地发票 OCR** | 各对应子应用内部 | **保持** | 均属单一应用独占的核心领域模型，不符合“双适配器稳定不变量”共享准入条件 |

---

## 二、维度一：工程治理、路径映射、依赖与构建配置排查

这是本次排查发现**隐蔽性最高、已直接引发真实漏检与构建破损**的维度。

### 2.1 「文件路径 → 受影响子应用」在 6+2 处各自硬编码维护（P0）

仓库虽以 `trada/foundation/shared/src/app-manifest.json` 作为 10 个子应用的机器来源，但 `app-manifest.json` 未描述 `packages/*`、`frontend/integrations/*` 与 `backend/integrations/*` 的消费关系，导致以下 **6 处核心脚本 + 2 处发布构建脚本各自维护了一套硬编码映射表**，且在近期新增 `packages/trada-core-db` 与 `frontend/integrations/folioCatalog` 后发生严重漂移：

| 脚本 / 配置 | 维护方式 | 已核实的真实漏检 / 误判问题 |
|---|---|---|
| 1. 根 `package.json` (`L28-48`) | 手写串联 10 个 App 与各共享包命令 | `packages/trada-core-db` 已加入 `build:packages` (`L38`)，但**漏写进 `lint:packages` (`L42`) 和 `test:packages` (`L46`)**，导致 `npm run lint` 与 `npm run verify -- --full` 完全漏跑 `@trada/core-db` 的类型检查与单测。 |
| 2. `trada/tooling/scripts/check-boundaries.mjs` (`L6-21`, `L666-692`) | 顶部定义 `appOwnedPackages`，底部 `classifyPackageManifest()` 手写 `if` 分支 | `L11` 已登记 `@trada/core-db`，但 **`L666-692` `classifyPackageManifest()` 漏写 `packages/trada-core-db/package.json`**（返回 `'unknown'`），针对 `backend-shared` 的 `package.json` 依赖守卫对其失效；且 `frontend/integrations/passAuthSession.ts` 单文件未纳入任何扫描根。 |
| 3. `trada/tooling/scripts/verify.mjs` (`L23-29`, `L55`, `L71-108`) | 扫描 `workspaces` + 特判 `frontend/integrations` 目录 | **两处 P0 静默漏检**：<br>① `L23-29` 将 `frontend/integrations/{feishuIdentity,folioCatalog,themePreference}` 推入 `workspaces`，但三者均无 `package.json`。修改 `folioCatalog/*` 或 `feishuIdentity/*` 时，既无法推导下游消费应用，又不进入 `unmapped`，**最终执行 0 条命令直接绿灯通过**（`passAuthSession.ts` 亦无对应检查；`config-presets/*.ts` 与 `host-maintenance/*.py` 改动同样跑 0 条命令）。<br>② `L55` `documentationOnly` 将所有 `docs/` 路径视为纯文档，导致修改部署契约后 **`docs/ops/*.test.mjs` 从不在增量验证中执行**（实测当前 HEAD 上 `docs/ops/{stoka-compose-topology,postgres-logging,richer-compose-topology}.test.mjs` 已有 **9 个用例失败**却未被门禁拦截）。 |
| 4. `trada/tooling/scripts/ops/app-release-plan.mjs` (`L108-121`, `L238-296`) | 手写 `frontend/integrations` 前缀与 `localPackage` 二维数组 | ① `L238` 只识别 `themePreference/` 与 `feishuIdentity/`，**修改 `folioCatalog/` 或 `passAuthSession.ts` 会落入 `L308` `unknown-path-changed`**，将纯前端发布误判升级为全站 `full` 发布。<br>② `isMigrationOrSeedPath()` (`L108-121`) 只检查 `backend/apps/*`，**修改 `packages/trada-core-db/src/{schema,migration}.ts` 不会触发 `migration-review-required` 人工确认门禁**。 |
| 5. `trada/tooling/scripts/ops/release-dependency-context.mjs` (`L28-30`) | `workspacePaths()` 手写数组 | 只硬编码了 `formdesk-domain`、`document-text`、`design-system`，**漏掉 `trada-core-db`、`feishu-identity`、`feishu-ingress` 及 `trada/foundation/*`**。 |
| 6. `trada/foundation/shared/releaseVersionPolicy.json` (`L2-36`) | 手写 `allAppsPaths`、`ignoredPaths`、`appPaths` | 漏配 `packages/trada-core-db/`、`frontend/integrations/folioCatalog/`、`frontend/integrations/passAuthSession.ts`，且 `packages/document-text/` 仅映射给 `expenses` 漏了 `buttercheck`；`ignoredPaths` 仍残留旧路径 `scripts/release/`、`tooling/config-presets/`。（注：并行单 `#207` 正重构版本策略，落地时应一并对齐上述全量路径。） |

### 2.2 `frontend/integrations/*` 非 Workspace 裸目录、幽灵依赖与 `richer/Dockerfile` 构建破损（P0）

1. **跨目录相对导入与幽灵依赖**：
   - `frontend/integrations/{feishuIdentity,folioCatalog,themePreference,passAuthSession.ts}` 不是独立 npm workspace（无 `package.json`、无 `tsconfig.json`、无 ESLint），全仓通过 **61 条 `../../../integrations/...` 相对路径**跨出子应用源码根直接引用并随各应用重复编译。
   - `frontend/integrations/folioCatalog` 直接 `import` 了 `@tanstack/react-table` 与 `react-aria-components`。但在消费它的 5 个前端应用中：仅 `folio` 与 `formdesk` 完整声明了这两个依赖；**`stoka` 漏声明 `react-aria-components`**；**`richer` 与 `label` 同时漏声明 `@tanstack/react-table` 与 `react-aria-components`**（当前仅靠根 `node_modules` hoisting 侥幸编译，一旦执行单工作区隔离 `npm ci --include-workspace-root=false --workspace ...` 即会报错）。
2. **`backend/apps/richer/Dockerfile` 已破损**：
   - `backend/apps/richer/Dockerfile:28-38` 在镜像 `build` 阶段执行 `npm --workspace ./frontend/apps/richer run build`，但只 `COPY` 了 `feishuIdentity`、`themePreference`、`passAuthSession.ts`，**漏掉了 `COPY frontend/integrations/folioCatalog`**（Richer 已在 `af657303` 引入 `folioCatalog`），且 `runtime` 阶段（`L41-62`）根本不使用镜像内编译的前端静态产物（前端由宿主机 Nginx `/var/www/richer` 托管，对比 `backend/apps/stoka/Dockerfile` 已去掉前端构建）。

### 2.3 第三方依赖版本漂移与配置预设覆盖缺口（P2）

- **第三方依赖版本不一致（全仓 30 个 `package.json` 扫描）**：
  - `backend/apps/stoka/package.json` 的 `@types/supertest` 为 `^6.0.3`（其余 10 处为 `^7.2.0`，**产生全仓唯一的子包嵌套 `node_modules`**）、`supertest` 为 `^7.1.4`（其余为 `^7.2.2`）、`pg-mem` 为 `^3.0.5`（其余 3 个 PG 包为 `^3.0.14`）。
  - 10 个 `frontend/apps/*` 的 `react`/`react-dom`（`^19.2.4`）与 `lucide-react`（`^1.8.0`）低于 `trada/design-system/package.json` 声明的 `peerDependencies`（`^19.2.5` 与 `^1.14.0`）。
  - `backend/apps/seal/package.json` 的 `sharp` 为 `^0.35.5`（其余 4 个后端/包均精确锁定 `0.35.5`）；`tsx` 在 10 个后端为 `^4.21.0`、根包为 `^4.23.0`。
  - **根 `package.json` 误装与漏装**：根 `dependencies` (`L8-10`) 误装业务库 `"exceljs": "4.4.0"`（根目录无业务运行时，仅需保留 `overrides.exceljs`）；`packages/feishu-identity`、`packages/formdesk-domain`、`trada/foundation/shared` 调用了 `tsc`/`vitest` 却未在自身 `devDependencies` 声明；Node 版本基线在根 `engines` 与 CI 为 `22.16.0`，而 Stoka/Richer `Dockerfile` 为 `node:24`、`@types/node` 为 `^24.12.0`。
- **Vite / TSConfig / ESLint / Vitest 预设漂移**：
  - `formdesk`、`richer`、`stoka`、`label` 4 个 `vite.config.ts` 各自复制了 `'/trada/folio/api'` 代理重写，未收敛进 `trada/tooling/config-presets/vite.ts` 的 `createTradaApiProxy()`。
  - 前端开发端口声明分裂：5 个应用（`platform` 5173、`formdesk` 5174、`stoka` 5175、`seal` 5177、`expenses` 5179）写在 `package.json` `dev --port` 参数中（直接运行 `vite` 时回退 5173 互相冲突），另 5 个（`richer` 5180、`calculator` 5181、`folio` 5182、`buttercheck` 5183、`label` 5184）写在 `vite.config.ts` `server.port`。
  - `stoka` 前后端是唯一未接入 `tradaReactEslintConfig` / `tradaNodeEslintConfig` 的应用，且 `frontend/apps/stoka/vite.config.ts:18-19` 仍残留历史缓存绕过后缀 `assets/[name]-[hash]-date-picker.js`。
  - 8 个内部共享工作区包均无 `eslint.config.*`，其中 6 个手写独立 `tsconfig.json`（`feishu-ingress` 唯一用 `NodeNext`，`shared`/`backend-kit` 混入 `"DOM"` lib）；`backend/apps/folio/package.json` 与 `richer/package.json` 的 `build` 脚本手工串联 `--prefix` 前置构建时漏了 `contracts`/`backend-kit`；7 个前端子应用的 `src/test/setup.ts` 均为完全相同的单行 `import '@testing-library/jest-dom/vitest'`；`config-presets/config-loading.test.ts` 仍停留在前 7 个应用，漏测 `folio`/`buttercheck`/`label`。

---

## 三、维度二：数据库基座、共同资料（Folio）口径与双轨残留排查

### 3.1 全站数据库真实版图与「保持独立 vs 统一」边界判定

| 存储梯队 | 涵盖模块 | 当前真实引擎与 Schema | 架构结论与理由 |
|---|---|---|---|
| **Core PostgreSQL 统一核心库**<br>（容器 `richer-postgres-1`，库 `richer`） | **Folio**（读写 `folio.*` 13 张表）<br>**Richer**（读写 `public.*` 45 张表 + 同库直写 `folio.*`）<br>**Stoka**（读写 `stoka.*` 42 张表 + 同库读 `folio.records`）<br>**FormDesk**（只读 `folio.*` 主档） | `pg ^8.16.3` + `drizzle-orm ^0.45.2` + `@trada/core-db`（原生 `FG/FE/FP/FL/FC` 序列） | **核心主档与采销/供应链/制单已合理汇聚**。但需修复 Stoka `connect-pg-simple` 未传 `schemaName` 误在 `public.session` 建表（`backend/apps/stoka/server/createApp.ts:241`），并补齐主档读取共享层。 |
| **FormDesk 本地业务 SQLite** | **FormDesk**（账号权限、个人偏好、签章预设、单据导出留痕 `document_export_evidence`） | `node:sqlite` (`formdesk.sqlite`) | **建议保持独立（仅清理废弃影子表依赖）**：签章预设与导出 PDF 留痕属制单台私有，与财务/供应链无事务耦合。 |
| **认证与飞书身份 SQLite** | **PassAuth**（`passauth.sqlite` + `.admin-operation-lock.sqlite`）<br>**Feishu Identity**（`feishu-identity.sqlite`） | `node:sqlite` | **强烈建议保持独立**：`AGENTS.md` 硬约束；共享认证与 Core PG 物理隔离可确保业务库维护/迁移/故障时全站登录与会话核验不受牵连。 |
| **独立审批与归档工作流 SQLite** | **Seal**（`seal.sqlite`，含 `seal_cases_fts` FTS5 全文检索 + ~841MB 归档文件）<br>**Expenses**（`expenses.sqlite`） | `node:sqlite` | **建议保持独立**：Seal 拥有独立的用印审批、公章/签名资产版本及 FTS5 全文索引；Expenses 为个人报销与发票 OCR 规则库，两者均无与 Core PG 跨表 JOIN 的需求。 |
| **轻量个人/会话工具库** | **Calculator**（3 张表）、**Label**（3 张表）、**Buttercheck**（内存业务态 + 2 张权限覆盖表） | `node:sqlite` + 进程内存 | **强烈建议保持独立**：遵循从简原则与 Buttercheck 原件不落盘隐私承诺，单文件微库备份仅数 KB，强迁 PG 纯属过度工程。 |

### 3.2 SQLite 连接初始化 PRAGMA 散落与真实隐患（强烈建议统一，P1）

虽然全仓 8 个 SQLite 库已 100% 统一使用内置 `node:sqlite`（`DatabaseSync`），但各自独立手写初始化逻辑，导致关键 PRAGMA 严重缺失：

| 数据库文件 | 打开连接数 | `journal_mode = WAL` | `busy_timeout` | `foreign_keys = ON` | 现存隐患 |
|---|---:|---|---|---|---|
| `passauth.sqlite` | 1 | **未开启** | `5000ms` | 已开启 | 默认 rollback journal 读写并发度低于 WAL |
| `feishu-identity.sqlite` | 1 | **未开启** | **未设置 (0ms)** | 已开启 | 并发绑定/核验易立即抛 `SQLITE_BUSY` |
| `formdesk.sqlite` | 1 | **未开启** | **未设置 (0ms)** | 已开启 | 并发写偏好/导出留痕无锁等待缓冲 |
| `seal.sqlite` | **同进程 2 个** (`repository` + `feishuStore`) | **均未开启** | **均未设置 (0ms)** | `repository` 开启；**`feishuStore` 未开启** | **高风险**：飞书回调后台定时任务与人工归档写同一库文件但分属两连接，无 WAL 且 0ms 超时极易锁冲突 |
| `expenses.sqlite` | **同进程 2 个** (`repository` + `feishuIntegration`) | 均已开启 WAL | **均未设置 (0ms)** | **两个连接均未开启！** | **高风险**：`repositorySchema.ts` 定义了多处 `ON DELETE CASCADE`，因未开 `foreign_keys = ON` 在 SQLite 中**静默失效**，可能残留孤儿明细行；双连接亦缺 `busy_timeout` |
| `calculator.sqlite` | 1 | 已开启 WAL | **未设置 (0ms)** | 已开启 | 缺 `busy_timeout` |
| `label.sqlite` | 1 | 已开启 WAL | **未设置 (0ms)** | 未开启（无外键） | 缺 `busy_timeout` |
| `buttercheck-permissions.sqlite` | 1 | **未开启** | **未设置 (0ms)** | 未开启（无外键） | 缺 WAL 与 `busy_timeout` |

> **收口方案**：在 `@trada/backend-kit` 提供轻量 `openTradaSqlite(path, { wal: true, busyTimeoutMs: 5000, foreignKeys: true })`（锁库显式传 `busyTimeoutMs: 0`），并将 `Seal`、`Expenses` 同进程双连接收敛为共享同一 `DatabaseSync` 实例（开启 `foreign_keys = ON` 前先做一次只读 `PRAGMA foreign_key_check` 核验存量无孤儿行）。

### 3.3 Core PG 共同资料（Folio）读取散落引发的真实 Bug 与双轨死代码（强烈建议统一，P0）

1. **PassAuth 客户范围授权面板读取旧影子表导致新客户/改名客户不可见（实锤线上缺陷）**：
   - **FormDesk**：业务主接口已通过 `backend/apps/formdesk/server/coreFolioReader.ts` 从 Core PG `folio.records` 覆盖读取客户；但 `backend/apps/formdesk/server/createApp.ts:81` 挂载 `createModuleAdminRoutes(repository, internalPlatformToken)` 时**未传入 `corePool`**，导致 `moduleAdminRoutes.ts:135,182,288`（`/internal/platform/customers` 与 `/business-permissions`）仍在查询本地已停写的 SQLite `customers` 旧表。Folio 新增或改名的客户在 PassAuth 授权面板中完全不显示或显示旧名。
   - **Stoka**：业务接口读取客户均调用 `enrichCustomersWithCoreFolio` 叠加 `folio.records` 最新名称；但 `backend/apps/stoka/server/modules/platformAdminRoutes.ts:427-439` 的 `listCustomers()` 直接裸查 `select id, customer_name from customers`，未做 Folio 名称富化，PassAuth 中看到的仍是首次接入时的旧名称。
2. **`folio.records.fields` 中文 JSONB 字段解析在 4 个后端重复手写**：
   - `资料状态`（正常/停用/归档）判活、`主体用途` 过滤、`每包装净含量`/`计量单位`/`包装单位`/`每包装净重` 规格推导逻辑，同时散落在 `folio/server/catalog.ts` & `domain/skuPackaging.ts`、`formdesk/server/coreFolioReader.ts:69-90`、`stoka/server/modules/masterData/coreFolioCatalog.ts` & `folioProduct.ts`、`richer/server/createApp.ts` 中（此前 `#195` 即因 FormDesk 本地判活口径不一致导致我方抬头不可见）。应将纯类型化读取函数下沉至 `@trada/core-db`。
3. **Richer 残留已 404 的旧内部接口调用与未收口前端旧组件**：
   - 后端：`backend/apps/richer/server/folioReferenceResolver.ts:96` 在配置了 `FOLIO_API_BASE_URL` 时仍请求 `POST /internal/consumers/richer/source-snapshots`，而切到 Core PG 后的 `folio/server/createCoreApp.ts` 已删除全部 `/internal/consumers/*` 路由（Nginx `docs/ops/nginx-trada-dual-app.conf:18,255` 亦残留该死路由代理）；此外 Richer `postgresMasterData.ts` 查 `public.customer_groups / own_entities / parties / products` 时不会实时 overlay `folio.records` 的改名。
   - 前端：`frontend/apps/richer/src/{FolioNumber.tsx,FolioSourceLink.tsx,useFolioSource.ts}` 与 `formdesk/src/components/FolioMark.tsx` 共 4 个孤儿死文件（0 引用，且内部仍硬编码不存在的 `/trada/folio/api/source` 与开发端口 `5182`）；仍在使用的 `richer/src/FolioBindingDialog.tsx`（428 行）和 `folioNavigation.ts` 仍本地重复判断 Folio 中文字段并硬编码 `http://127.0.0.1:5182`。
4. **Folio 后端残留超 240KB 已废弃的 SQLite 版服务端代码 + `folio.audit_logs` 漏写**：
   - `backend/apps/folio/server/index.ts` 已 100% 切换至 `createCoreApp.ts` + `postgresRepository.ts`，但同目录仍留存整套旧 SQLite 实现 `createApp.ts`（38.9KB）、`repository.ts`（132.3KB）、`capabilityPermissions.ts`（8.4KB）及对应旧测试（74KB），以及旧迁移脚本 `scripts/migrate{CatalogV2,SkuPackaging,UnifiedProducts}.ts`。
   - 新 `postgresRepository.ts` 虽由 `@trada/core-db` 创建了 `folio.audit_logs` 表，但全文件 0 处写入（`setCapabilityState` 修改用户能力权限时也未记录审计日志）。

---

## 四、维度三：UI 组件、样式体系、侧栏导航与动效排查

### 4.1 已确认统一的基线（无需重复治理）
- **壳层与侧栏**：10/10 应用均已接入 `@trada/ui/shell` 的 `AppShell`、`AppSwitchMenu`、`SidebarUserMenu`、`SidebarReleaseVersion`，引入 Folio 的 `FormDesk`/`Richer`/`Stoka` 均已统一使用 `<SidebarFolioGroup label="Folio">` 断线圆角框且折叠态隐藏分组文字（`#206`）。
- **页面与跨应用切换过渡**：10/10 应用均已在 `App.tsx` 接入 `ContentRefreshTransition`（`260ms` 纯透明度脉冲切换，不创建 `fixed` 包含块），并启用跨文档 `@view-transition { navigation: auto; }`。
- **高危原生控件清零**：业务代码中原生 `<select>`、`<input type="checkbox|radio|file|date|month">`、`<textarea>` 及 `window.confirm/alert/prompt` 均为 **0**；`installMobileRefresh()` 10/10 全覆盖；滚动条样式 100% 收口至 `@trada/ui`。

### 4.2 动效（Motion）剩余散落与不一致项

1. **6 套重复的 360° 旋转 Loading `@keyframes`（强烈建议统一，P1）**：
   - 仅 `@trada/ui` 内部就定义了 3 套：`styles/base.css:155` `trada-refresh-spin`（`700ms`）、`toast.css:60` `trada-toast-loading-spin`（`760ms`）、`styles/inputs.css:723` `trada-button-spin`（`900ms`）；
   - 业务应用又自建 3 套：`richer/src/inputDraft.css:16` `richer-draft-spin`（`900ms`）、`stoka/src/styles/shell.css:185` `stoka-spin`（`1s`）、`stoka/src/styles/trada-redesign-details.css:692` `stoka-read-spin`（`1s`）。应合并为单一 `@keyframes trada-spin`。
2. **浮层与面板进出场动效不对称（强烈建议统一，P1）**：
   - **Toast 方向反置且无退场动画**：`toast.css:6-10` 固定在视口**顶部中央**，但 `motion.css:336-345` 的 `trada-motion-toast-enter` 却使用底部弹出的 `translateY(8px)` 向上位移，且 `removeToast` 直接移除节点无退场淡出。
   - **弹窗/抽屉退场缺失**：共享 `Modal` 有 `useFloatingPresence`（`120ms` 退场），但 `formdesk` 的 `DocumentPreviewDialog.tsx` 与 `stoka` 的 `DrillDrawer.tsx`（`@trada/ui` 缺共享 `Drawer` 组件）均写 `if (!open) return null`，关闭瞬间硬切消失；`dialogs.css:86` 与 `motion.css:104` 还重复声明了两次弹窗进场动画。
   - **`FolioGroupComboBox.tsx:63`** 直接渲染 `react-aria-components` `<Popover>`，未走共享 `FloatingPopover` 动效。
3. **动效 Token 归属与本地 `transition` 硬编码（按需逐步统一，P2）**：
   - `--trada-motion-duration-*` 与 `--trada-motion-ease-*` 定义在 `motion.css` 而非 `styles/tokens.css`；`expenses`、`platform`、`seal`、`formdesk`、`richer`、`stoka`、`buttercheck` 本地 CSS 中有 **40+ 处**硬编码 `.15s`、`120ms ease`、`140ms ease`、`180ms ease`（连 `@trada/ui` 的 `inputs.css` 与 `base.css` 内部也有 4 处未消费自身 motion token）。

### 4.3 UI 组件与 CSS 样式散落项

1. **缺少共享语义状态徽章 `StatusBadge`（强烈建议统一，P1）**：
   - `@trada/ui` 仅有中性无状态的 `Chip`，导致各应用各自造轮子：`stoka`（`Badge.tsx` / `CoverageBadge.tsx` + 118 个 CSS 类）、`expenses`（25 个类）、`platform`（21 个类）、`seal`（12 个类，其中 `.feishu-draft-status--saved/restored/error` 与 `expenses` 同名复制）、`richer`（`WorkspacePrimitives.tsx` `<Status tone="...">` + 9 个类）、`folio`、`formdesk`、`buttercheck` 各自手写。在 `@trada/ui` 提供统一 `<StatusBadge tone="neutral | info | ok | warning | danger">` 即可终结增量重复。
2. **`toast.css` 亮色硬编码与 `@trada/ui` 样式引入三套模式分化（强烈建议统一，P1）**：
   - `trada/design-system/src/toast.css:27-58` 硬编码了 `#ffffff`、`#d7dfd8`、`#23302a`、`#1c4a3f`、`#1f5b3d`、`#8a2c22`，未绑定 `--color-surface` / `--color-ok` / `--color-danger` 语义 token，暗色模式下表现割裂。
   - 5 个应用在 `main.tsx` 引 `@trada/ui/styles.css`；2 个在本地 CSS `@import '@trada/ui/styles.css'`（且 `toast.css` 顺序颠倒）；3 个（`formdesk`、`seal`、`expenses`）手动挑选子 CSS 导入导致分别漏引 `pendingCount.css`、`workspaceTabs.css`、`deletionNotices.css`。`expenses`、`richer`、`seal` 还残留已无引用的 `.file-input-button` 死样式。
3. **存量业务 CSS 体量悬殊与原生 `<input>` / 表格工具栏散落（按需逐步统一，P2）**：
   - 4 个新/重构应用（`calculator` 22 行、`folio` 33 行、`buttercheck` 51 行、`label` 77 行）极度精简；而 **`stoka` 单应用拥有 33 个 CSS 文件 / 9,540 行（占全站业务 CSS 的 47.8%）**，其中 `styles/statusTokens.css` 定义的 15 个 `--coverage-*` 变量被后加载的 `trada-redesign-foundation.css` 100% 同名覆盖成死代码。
   - 52 处直接渲染原生 `<input>`（以 `PassAuth` 19 处 `.passauth-text-input` 绕过 `Field` 最集中；`FormDesk` 17 处多为紧凑制单网格合理例外）；4 处用普通 `<Field>` 充当搜索框未用 `SearchField`（`FolioHistoryPage`、`MasterDataPreferenceControls`、`PersonalPreferences`、`SupplyDemandTablePage`）；全仓 37 张 `<table>` 中仅 3 个文件使用共享 `TableToolbar`、4 个文件使用 `DataTableColumnGroup`。
4. **`/trada/` 静态切换页（`frontend/apps/platform/static/`）的四重孤岛问题（按需逐步统一，P2）**：
   - `static/index.html` 手写全部 10 个软件分类与名称，未在构建期从 `app-manifest.json` + `@trada/ui/appSwitch` 渲染生成；
   - `static/install.js` 用 175 行原生 JS 重写了一遍会话核验、信任设备续期、1 小时空闲超时与跨标签登出监听，且**对未开通应用直接隐藏卡片**（与 `Login.tsx` 软件选择页“卡片置灰并标注 `· 未开通`”交互不一致）；
   - `static/styles.css:38` 写死 `font-family: var(--font-system)`，导致 `release.ts` 专门打包进 `dist-selector/fonts/` 的 6 套品牌可变字体在切换页根本未生效，同时残留 `trada-launcher-exit/enter` 重复关键帧与 `.logout-button` 死样式。

---

## 五、维度四：前端请求客户端、会话协同、URL 导航与公共格式化排查

| 子项 | 当前散落现状 | 分级建议与收口方向 |
|---|---|---|
| **HTTP 请求客户端与异常脱敏** | `@trada/shared/browserTransport`（`createBrowserTransport`）**仅 `formdesk`、`seal`、`expenses` 3 个应用使用**；其余 **7 个应用 + `folioCatalog/api.ts` + `feishuIdentity`** 各自手写 `fetch`、`ApiError` 与 401 事件派发。同时 `platform`、`formdesk`、`stoka`、`seal`、`expenses`、`richer` **6 处逐字复制**了同一套 SQL/Node/路径敏感词过滤正则 `requestErrorMessage`。 | **强烈建议统一（P1）**：将 `requestErrorMessage` 异常脱敏与可选自定义请求头钩子纳入 `createBrowserTransport`，逐步替换其余 7 个手写客户端。 |
| **会话保活、登出与下拉刷新草稿保护** | ① 9 个非平台应用各自手写重复的 `refreshPassAuthSession()` 与 `logout()`（未放入 `frontend/integrations/passAuthSession.ts`）；<br>② `mobileRefresh.ts:48` 在移动端下拉刷新前派发可取消的 `trada:before-page-refresh`，但 **7 个有未保存草稿的应用中仅 `folio` 监听了该事件**，其余 6 个（`platform`、`formdesk`、`richer`、`seal`、`expenses`、`label`）下拉刷新会直接丢弃未保存内容。 | **强烈建议统一（P1）**：保活/登出收口至 `passAuthSession.ts`；抽离统一 `useUnsavedChangesGuard(dirty)` Hook 同时接管 `beforeunload` 与 `trada:before-page-refresh`。 |
| **文件下载与 `Content-Disposition` 解析** | 全仓 20+ 处业务组件手写 `URL.createObjectURL(blob)` + 临时 `<a download>` + `revokeObjectURL`，且**仅 `formdesk` 解析了服务端 `Content-Disposition` 文件名**。 | **强烈建议统一（P1）**：在 `@trada/shared` 提供 `downloadResponseBlob(response, fallbackName)` 统一解析 UTF-8 `filename*` 并触发安全下载。 |
| **URL 导航状态同步** | `@trada/shared/navigationState` **仅 4/10 应用使用**；且 `richer`、`seal`、`expenses`、`buttercheck`、`calculator` **5 个应用只写 `replaceState` 未监听 `popstate`**（浏览器后退/前进不更新视图）。 | **按需逐步统一（P2）**：补齐小巧的共享 `useUrlSearchState` Hook 统一参数校验、`replaceState` 与 `popstate` 监听。 |
| **跨前后端管理契约 DTO** | `FormDeskRole`、`StokaRole`、`RicherRole`、`CapabilityState` 等权限管理 DTO 在 `frontend/apps/platform/src/api.ts`、`backend/apps/platform/server/{moduleAdminTypes,capabilityAdminClient}.ts` 及各业务后端中重复定义 3 遍。 | **强烈建议统一（P1）**：下沉至 `@trada/contracts`。 |
| **日期、金额与千分位格式化** | 全仓 60+ 处散落 `Intl.DateTimeFormat` / `Intl.NumberFormat`（`expenses` 内部重复定义 3 次 `formatAmount`，`richer` 内部重复定义 2 次 `formatEditedAt`）。 | **按需逐步统一（P2）**：在 `@trada/shared` 提供无业务副作用的纯格式化函数（`formatIsoDate`、`formatDateTime`、`formatCurrencyAmount`），新改代码优先复用。 |

---

## 六、维度五：后端服务框架、文档处理、Nginx/Systemd 与备份运维排查

### 6.1 后端服务壳层、健康检查与权限模块（强烈建议统一，P1）

1. **健康检查接口三态分裂（200 / 404 / 401）**：
   - **PassAuth (`:5176`)**：无任何健康检查路由，访问 `/api/health` 与 `/internal/platform/health` 均返 **404**；
   - **FormDesk (`:8791`)、Seal (`:8792`)、Expenses (`:8794`)**：未在 `/api` 鉴权中间件前注册公开探针，访问 `/api/health` 被拦截返 **401**（仅实现了需内部令牌的 `/internal/platform/health`）；
   - **Folio、Calculator、Buttercheck、Label**：仅实现了免鉴权 `/api/health` -> `{ status: 'ok', app, runtimeEnabled }`，未实现 `/internal/platform/health`（PassAuth 的 `createModuleConnectionDiagnostics` 也只检查前 4 个重模块，未覆盖 5 个能力权限模块）；
   - **Stoka**：`/api/health` 返回 `{ ok: true }`，与其余 5 个应用的 `{ status: 'ok', app, runtimeEnabled }` 字段不一致。
   - **建议**：10 个后端统一提供免鉴权、不泄露敏感信息的 `GET /api/health` -> `{ status: 'ok', app: '<key>', runtimeEnabled: true }`，供运维脚本、容器探针与发布校验统一消费。
2. **5 份逐字拷贝的 `capabilityPermissions.ts` 与删号工具漏口**：
   - `buttercheck`、`label`、`expenses`、`calculator`（及 Folio 旧 SQLite 文件）的 `server/capabilityPermissions.ts`（约 120 行：建表、版本乐观锁、审计写入、`/internal/platform/users/:authUserId/capabilities` 路由）**逐字复制了 5 遍**，完全可抽入 `@trada/backend-kit`。
   - **删号与能力擦除滞后**：`trada/tooling/scripts/ops/account-capability-erasure.mjs:9` 仍将 `folio` 当作 SQLite 库查找 `folio_capability_overrides`（未适配 Core PG 的 `folio.capability_overrides`，且 `folio.capability_overrides` 表结构为 `allow/deny` 无 `version` 列，与其余 4 应用 `denied_keys_json + version` 不一致）；同时 `delete-auth-user` 未覆盖 `Richer`，且 `delete-auth-user.stoka-runtime.mjs:64` 仍对 Stoka compose 执行已不存在的 `exec -T postgres psql`！
3. **Express 壳层与环境细节散落**：
   - **Stoka 缺失优雅停机**：`backend/apps/stoka/server/index.ts`（仅 19 行）是全站唯一**完全未监听 `SIGTERM`/`SIGINT`** 的后端，停止容器时既不排空连接也不关闭 `pg.Pool` 与定时任务；`PassAuth` `server/index.ts:67-77` 的 `shutdown()` 也漏调了 `repository.close()` 与 `feishuIdentity?.close()`。
   - **异常类与响应信封**：9 个后端各自维护 4 行 `httpError.ts`；`Buttercheck` 返回 `{ error: { code, message } }`，与其余 9 个后端的顶层 `{ message }` 结构异构。
   - **端口硬编码与 `.env.example` 陷阱**：`folio/server/index.ts:16,27`、`formdesk/server/runtimeConfig.ts:38`、`stoka/server/env.ts:75` 仍硬编码默认端口而非读取 `TRADA_LOCAL_PORTS`；`backend/apps/platform/.env.example:11-13` 的 `*_INTERNAL_BASE_URL` 漏写了 `/internal/platform` 后缀。
   - **手写内部 Token 比对**：`PassAuth`/`FormDesk`/`Stoka`/`Seal`/`Expenses`/`Richer`/`Folio`/`Label`/`Calculator`/`Buttercheck` 的平台管理通道已 100% 复用 `@trada/backend-kit/internalToken`；但 `Seal` 与 `Expenses` 的 `x-feishu-ingress-token` 校验、`Folio` 的 `x-folio-service-token` 校验以及 `FormDesk`/`Stoka` 两份完全相同的非生产 `authBridge.ts` 仍在各自手写 `timingSafeEqual`。

### 6.2 文件存储与 PDF / Excel / OCR 文档处理库（按需逐步统一，P2）

- **附件传输与文件头魔数校验不一**：`Expenses` 与 `Richer` 做了严格的 `%PDF-` / PNG / JPEG 魔数签名校验，而 `Folio` 仅信请求头 `Content-Type`；且 `Richer` 是唯一将最大 10MB 合同原件编码为 JSON Base64（撑大 `express.json({ limit: '14mb' })`）传输的应用，其余应用均使用二进制流或 `multer`。抽离共享魔数校验与安全路径辅助函数收益明确，但各应用存储目录继续保持物理隔离。
- **PDF 转图片与文本提取多套实现并存**：
  - **Poppler 栅格化手写 5 处**：`Seal`（`pdftocairo -png`）、`Expenses`（`pdfTextExtractor.ts` 与 `pdfPreviewRenderer.ts` 两处 `pdftoppm -png`）、`Buttercheck`（`pdftoppm -png`）、`Richer`（`pdftoppm -png`）各自手写临时目录、超时控制与清理逻辑。
  - **PDF 文本提取 3 套方案**：`@trada/document-text`（`pdf-parse`）、`Expenses` 额外直引 `pdfjs-dist` 提取版式坐标（导致单次识别解析两遍 PDF）、`Buttercheck` 直接调 CLI `pdftotext -bbox-layout`；此外 `Richer` 的 `package.json` 声明了 `pdf-lib` 与 `pdf-parse` 依赖，可核查清理未用包，并将通用 Poppler 页面栅格化收敛至 `@trada/document-text`。
  - **合理保持独立的文档栈**：`FormDesk` 用 Headless Chrome 渲染复杂 HTML 单据打印 PDF、`Seal`/`Expenses` 用 `pdf-lib` 叠加印章与拼版、`Richer` 用千问视觉大模型识别非标合同条款——三者场景截然不同，**不应强行合并**。

### 6.3 发布脚本、主机维护备份、Nginx 与运行拓扑（含 P0 断链）

1. **发布脚本与备份工具链的 Core PG（Policy v5）未闭环断链（P0）**：
   - `deploy-production-remote.sh`（`L426, 800, 1633, 2055`）与 `deploy-app-remote.sh`（`L239`）仍对 `backend/apps/stoka/docker-compose.yml` 执行 `exec -T postgres` 并强行合并 `docs/ops/postgres-logging.override.yml`（因 Stoka 已移除自有 `postgres` 容器改连 `richer_default`，合并后 `docker compose config` 直接报 `service "postgres" has neither an image nor a build context specified`）；
   - `deploy-production-remote.sh`（`L1318-1325, 1585-1598`）、`deploy-app-remote.sh:247` 与 `create-deploy-backups.mjs:41` 仍按旧架构要求 Folio 配置飞书同步路径并备份已退役的 `folio.sqlite`；
   - 仓库内 `trada/tooling/host-maintenance/{project-backup-dedup.py,project-backup-lifecycle.py,backup-health.py}` 及 `shared-backup-retention` 非去重分支仍锁死在 `policy_version=4` 与 `stoka-postgres-1`（与已升级 `v5` 的 `shared-project-backup-producer` / `verify-backup-manifest.mjs` 脱节，因 `release-coverage.json` 未对这 3 个 `.py` 文件做哈希绑定）；
   - **每日备份双倍导出同一 PG 实例**：`shared-project-backup-producer` 在 `L393` 对 `richer-postgres-1` 导出全库 `core.dump` 后，又在 `L415` 调用 `richer/scripts/backup-production.sh` 对同一个 `richer-postgres-1` 的同一个 `richer` 库再次执行全量 `pg_dump` 产出 `database.dump`（仅需保留一次一致性 `core.dump` + Richer 附件归档清单即可）。
2. **Nginx 与 Systemd / Docker 混合拓扑（P2 / 稳态优先）**：
   - `docs/ops/nginx-trada-dual-app.conf`：6 行安全头（含 CSP 哈希）逐字重复粘贴 **38 次**；`Stoka` 是唯一通过容器 `:3000` 反代前端静态资源且无独立 `release-metadata.json` location 的应用（其余 9 个均由 Nginx 直接读 `/var/www/<app>`）；7 个应用复制了 `.mjs` MIME 正则块而 `passauth`/`formdesk` 缺失；`L510` 兜底 `location /trada/` 夹在文件中间。可通过 Nginx `include` 片段与统一静态托管逐步清理。
   - **运行形态建议**：当前「Stoka + Richer 容器 + Core PG 容器 + 其余 8 个宿主机 Systemd 服务（5 个无 `trada-` 前缀、3 个带 `trada-` 前缀）」虽有历史年代感，但在 `#204` 完成 `node` 直启后内存占用已很精简。**不建议为了表面整齐去批量重命名线上 Systemd 服务或把 8 个轻量 Node 服务全部容器化**（会波及全套回滚门禁、锁与监控，风险远大于收益）；仅需在新脚本中用统一映射表屏蔽前缀差异，并为缺省的 4 个老 unit 补齐 `UMask=0077`。

---

## 七、维度六：核心文档与环境模板同源性漂移清单（P1）

| 文件路径 | 当前过期描述 | 应修正的目标事实 |
|---|---|---|
| `AGENTS.md` (`L15, L32`) | 写“Stoka / Richer 用 Postgres，其余用 SQLite”、“各 App 数据库严格隔离，跨 App 只走 HTTP” | 明确 Core PG（承载 Folio、Richer、Stoka 及 FormDesk 主档只读）与其余独立 SQLite 的双层隔离边界 |
| `docs/architecture/current-repo-map.md` | 写 Folio 为独立 SQLite、Richer 为独立 PG；缺 `@trada/core-db` 与 `frontend/integrations/folioCatalog`；CI 写有每日 02:30 定时任务 | 补齐 `@trada/core-db`、`folioCatalog`、Core PG Schema 归属及现行单一 `verify` 工作流事实 |
| `docs/architecture/dependency-boundaries.md` | 漏列 `formdesk-domain`、`feishu-identity`、`feishu-ingress` 及 `frontend/integrations/*` | 与 `check-boundaries.mjs` 扫描清单对齐 |
| `docs/architecture/runtime-boundaries.md` & `.env.example` | 写 Folio 用 `SQLITE_PATH`、Buttercheck 无数据库、Label 未上线；`folio/.env.example` 缺必填 `DATABASE_URL`；`stoka/.env.example` 留废弃 `FOLIO_*`；`platform/.env.example` 内部 URL 漏 `/internal/platform`；`frontend/apps/label/.env.example` 混入非 `VITE_` 变量 | 同步更新文档与各应用 `.env.example` |
| `docs/runbooks/backup-maintenance.md` | 全文仍描述 `policy_version=4`（`folio.sqlite` + `stoka.dump`） | 更新为 `policy_version=5`（`core.dump` + `folio-attachments` + 独立 SQLite） |

---

## 八、推荐推进优先级与分阶段落地步骤

为保证每次变更小步安全、可独立验证回滚，建议交由实施端按以下 **4 个清晰批次** 推进：

### 第一批（P0 — 止血与闭环：修断链、补守卫、消线上不一致）
1. **修复容器与发布/备份/删号链路对 Core PG 及 `folioCatalog` 的断链**：
   - 修复 `backend/apps/richer/Dockerfile`（移除冗余前端构建或补齐 `COPY frontend/integrations/folioCatalog`），并补齐 `richer`/`stoka`/`label` `package.json` 漏声明的 `react-aria-components` / `@tanstack/react-table`；
   - 更新 `deploy-production-remote.sh`、`deploy-app-remote.sh`、`create-deploy-backups.mjs`、`delete-auth-user.stoka-*`、`account-capability-erasure.mjs` 及 `docs/ops/{postgres-logging,stoka-compose-topology,richer-compose-topology}.test.mjs`，彻底对齐 Stoka/Folio Core PG 架构；
   - 同步仓库内 `trada/tooling/host-maintenance/*.py` 与 `shared-backup-retention` 至 `policy_version=5`，消除每日备份对 `richer-postgres-1` 的重复二次 `pg_dump`。
2. **打通单一路径归属来源，消除 `verify` 与 `deploy:plan` 盲区**：
   - 将共享包与 `frontend/integrations/*` 的消费者归属集中声明（或将 `frontend/integrations/*` 转为带 `package.json` 的内部 workspace 包），让根 `package.json`、`check-boundaries.mjs`、`verify.mjs`（含 `docs/ops/*.test.mjs`）、`app-release-plan.mjs`（含 `trada-core-db` 迁移门禁）、`release-dependency-context.mjs` 与 `releaseVersionPolicy.json`（协同 `#207`）同源读取。
3. **修复 PassAuth 客户范围旧数据 Bug 并清理 Folio 双轨死代码**：
   - 在 `@trada/core-db` 抽出统一的 `folio.records` 字段解析器；为 FormDesk `moduleAdminRoutes` 注入 `corePool`，为 Stoka `platformAdminRoutes.listCustomers` 接入 `enrichCustomersWithCoreFolio`；
   - 清理 Richer `FolioReferenceResolver` 失效的 `/internal/consumers` 调用及前端孤儿文件，移除 `backend/apps/folio/server/` 下未引用的旧 SQLite `createApp.ts` / `repository.ts`，补齐 `folio.audit_logs` 写入。

### 第二批（P1 — 高收益底座收口：数据库 PRAGMA、后端壳层、前端传输与核心小组件）
1. **后端基础设施收口**：
   - 在 `@trada/backend-kit` 提供 `openTradaSqlite`（统一 `WAL` + `busy_timeout = 5000` + `foreign_keys = ON`，合并 Seal/Expenses 同进程双连接）与共享 `capabilityPermissions` 引擎（替代 5 份拷贝）及 `HttpError`；
   - 补齐 10 个后端统一的免鉴权 `GET /api/health`，统一 `Buttercheck` 错误响应结构，补齐 `Stoka` 与 `PassAuth` 优雅停机连接关闭。
2. **前端传输与会话/草稿保护收口**：
   - 升级 `@trada/shared/browserTransport`（内置异常脱敏 `requestErrorMessage` 与 `downloadResponseBlob`）推广至其余 7 个应用；将 `refreshPassAuthSession` / `logout` 收归 `passAuthSession.ts`；提供 `useUnsavedChangesGuard` 打通 `trada:before-page-refresh`；将权限管理共享 DTO 移入 `@trada/contracts`。
3. **设计系统高频缺口与文档同步**：
   - 在 `@trada/ui` 新增语义 `<StatusBadge>`、合并 6 套旋转动画为 `trada-spin`、修复 `toast.css` 硬编码色值与顶部进退场动画、为自定义弹窗/抽屉补齐 `useFloatingPresence`；
   - 同步更新第七节列出的 `AGENTS.md`、架构文档、`backup-maintenance.md` 与 `.env.example`。

### 第三批（P2 — 渐进式瘦身：随业务迭代按需顺手推进，不做专门大重构）
- `createTradaApiProxy` 收纳 `/trada/folio/api`、统一 Vite 开发端口声明、清理根包 `exceljs` 与 Stoka 旧依赖版本差异、移除 Stoka `-date-picker.js` 构建后缀；
- `/trada/` 静态切换页修复 `var(--font-body)` 字体覆盖、对齐未开通软件置灰展示并改由构建期模板生成应用卡片；
- 在触及 `Stoka`、`PassAuth`、`FormDesk` 具体页面时，顺手删除 `statusTokens.css` / `.file-input-button` 等死样式，将散落原生 `<input>` 与搜索框替换为共享 `Field` / `SearchField`，将常用日期/金额格式化迁入 `@trada/shared`；
- 将 Poppler PDF 转 PNG 临时文件辅助函数收敛至 `@trada/document-text`，Nginx 模板抽离安全头 snippet。
