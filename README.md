# Trada

Trada 是统一平台，包含 FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、为了黄油！（Buttercheck）、Label 和 PassAuth；这些平台内应用共用 platform/auth host，分别维护业务边界。Richer（管理会计）是独立的管理会计前后端应用；Calculator 是按用户隔离保存的盈利测算工具。仓库是 npm workspaces monorepo，要求 Node.js `>=22.16.0`。Fapiao 已退役，其源码、授权、路由和部署单元已从当前系统移除。

## 应用组成

- `frontend/apps/formdesk/`、`backend/apps/formdesk/`：FormDesk 制单台。负责新单录入、资料维护、双 A4 预览、提货单/送货单 PDF 导出，以及当前账号的 FormDesk 签名维护。
- `frontend/apps/stoka/`、`backend/apps/stoka/`：Stoka 供应链需求与库存匹配应用。工作台默认进入全盘透视主驾驶舱，内部二级视角包含总览、矩阵和供需明细表；总览同时展开本周、下周、本月和下月，只展开缺口与待确认项，已满足项汇总显示；缺口明细保留原补货队列的处置能力与独立权限；SKU 时间线保留库存走势图表能力，作为各视角的下钻入口；独立计划分析按原始 100% 计划进行客户、SKU、仓库和月份的多维对比，区分达成率与已结束月份准确率；数据录入覆盖库存与在途、计划与订单；配置系统包含客户管理（含同系列备选产品链）、产品与仓库、系统设置（原参数页已并入）和操作日志；另有角色权限、备份和恢复。
- `frontend/apps/seal/`、`backend/apps/seal/`：Seal 用印归档系统。负责 OA 审批截图留档、PDF/Word/PNG/JPEG 合同上传、PDF 预览内盖章/签名/日期/骑缝章编辑、正式归档、搜索和 PDF 导出。图片合同会先规范化为单页 PDF。
- `frontend/apps/expenses/`、`backend/apps/expenses/`：独立的 Expenses 报销工具，拥有自己的规则、工作台、SQLite、上传目录、路由和 App grant；后续发票与报销业务只在这里演进。
- `frontend/apps/richer/`、`backend/apps/richer/`：Richer 管理会计 App。独立拥有业务中心、采购与销售条款、执行、运费、结算、利润投影、PostgreSQL、文件、权限、审计和备份，并通过统一软件切换器进入。
- `frontend/apps/calculator/`、`backend/apps/calculator/`：Calculator 盈利测算 App。按明确计价单位计算采购、销售、采购预付款资金成本、销售回款资金成本、运费、仓储费和其他成本，并用独立 SQLite 按 PassAuth 用户保存命名记录。
- `frontend/apps/folio/`、`backend/apps/folio/`：Folio 资料中心。独立保存客户集团、主体、关系、产品、规格与地点，通过稳定来源身份向业务应用投影共同字段，当前兼容模式与飞书多维表格双向同步，普通资料编辑不需要审批；单向读模型候选及切换边界见下文。
- `frontend/apps/label/`、`backend/apps/label/`：Label 样品标签工具。模板按 PassAuth 用户隔离保存，主体和联系人仅从 Folio 读取，支持 A4 标签编辑与打印。
- `frontend/apps/platform/`、`backend/apps/platform/`：PassAuth 共享登录、会话加载、模块切换和账号中心壳层。
- `trada/foundation/shared/`：App manifest、模块授权模型、运行时端口拓扑、浏览器导航与传输等跨应用安全共享代码。
- `trada/foundation/contracts/`：跨包稳定的纯 TypeScript 请求/响应 DTO 与 schema。
- `trada/foundation/backend-kit/`：经共享准入验证的后端传输不变量，例如 PassAuth 校验请求和内部 token 校验；不承载 App 业务。
- `packages/document-text/`：Expenses 与 Buttercheck 使用的服务器端中文 OCR 和通用 PDF/图片文字提取实现；不包含发票分类或任何 App 业务规则。Richer 合同识别不使用该 OCR 包。
- `packages/formdesk-domain/`：FormDesk 前后端共同使用的纯原文解析领域逻辑，不是跨 App 共享包。
- `trada/design-system/`：跨应用共享的 AppShell、布局、表单、表格、状态、弹窗、会话保护、主题和设计 token。

`trada/foundation/shared/src/app-manifest.json` 是当前 App 技术键、生命周期、工作区、端口、公开路径和 grantability 的机器可读单一来源。新增、退役或调整 App 时必须同步生成产物并通过架构验证。

为了黄油！（Buttercheck）位于 `frontend/apps/buttercheck/` 和 `backend/apps/buttercheck/`，负责临时送货资料核对；原件与结果仅保存在已认证会话内存中，退出或过期清除，不留档。普通账号需单独开通模块授权。

## 规范与文档入口

共同资料正分阶段收敛到飞书原生录入、Folio 校验后的统一读模型及各 App 消费。当前服务仍保留旧双向同步，新增只读采集基础不代表已切换生产；联系人不随此次准备自动退役；Expenses 报销审批与相关业务附件按已确认的业务例外继续写入飞书，不扩大为共同基础资料回写。实现范围和切换门槛见 [单向主档契约](docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)。


公共层统一入口为 [trada/README.md](trada/README.md)，当前公共规范索引为 [trada/docs/README.md](trada/docs/README.md)。`trada/` 集中 foundation、design-system、tooling 和 docs；应用源码与 App 专属支持包仍由各自目录拥有。旧 `scripts/` 仅保留 CLI/模块转发，已迁移规范的旧地址仅保留永久链接入口。

- `trada/docs/development.md`：日常开发流程、规范层级、验证矩阵和完成标准。
- `AGENTS.md`：coding agent 的仓库硬约束、数据安全、授权与交付规则。
- `trada/docs/architecture/auth-boundaries.md`：统一认证、账号中心、账号迁移和跨模块身份边界。
- `trada/docs/architecture/current-repo-map.md`：当前工作区、运行时和共享包职责地图。
- `trada/docs/architecture/app-manifest-governance.md`：App manifest、生命周期和新 App 接入治理。
- `docs/domain/stoka-rules.md`：Stoka 业务、计算、权限、备份和 UI 规则。
- `docs/domain/richer-rules.md`：Richer 管理会计的经营毛利、最大现金占用、合同/对账、特殊单和试点规则。
- `docs/user/stoka-user-guide.md`：Stoka 面向使用者的操作说明书。
- `trada/docs/ui/trada-ui-design-system.md`：运行中应用及未来新软件的 UI 唯一规范与例外登记。
- `docs/ui/README.md`：UI 当前规范、checklist 与历史证据的分层索引。
- `docs/product/BACKEND_FRONTEND_COVERAGE_AUDIT.md`、`docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md`：后端能力→前端入口覆盖审计与治理策略。
- `trada/docs/checklists/`：PR Review、Regression、API→UI Coverage 检查清单。
- `docs/codex/CODEX_UI_AND_FRONTEND_COVERAGE_AGENT_TASKS.md`：UI 统一化与覆盖类工程任务的 Codex 分发任务包。
- `trada/docs/ops/online-dual-app-runbook.md`：线上 Trada 应用验证方式和共享服务器信息目录入口；具体服务器资料不保存在仓库中。
- [备份维护与保留](trada/docs/ops/backup-maintenance.md)：每日覆盖、清单配对、保留判定和仓库外运维记录。
- [2026-09-29 冗余清理与性能记录](docs/development/2026-09-29-stoka-cleanup-performance.md)：本地 Stoka 修复、测量边界和已安装维护工具的独立状态。
- `trada/tooling/scripts/ops/`：生产部署脚本、PassAuth required 模式切换工具和兼容退役门禁检查。
- `.codex-local/`：本地 Codex 备份和会话记录，不进入版本控制。
- `.private/`：本地临时私有目录，不进入版本控制；服务器访问、SSH、生产 env 和共享服务器资源清单统一放在仓库外的共享服务器信息目录。
审计报告、实施计划、执行台账和 release handoff 记录各自时点的历史证据，不定义当前开发规则。发生冲突时按 `trada/docs/development.md` 的规范层级处理。

`verify:affected` 已按 manifest、包消费者与具名 HTTP 边界执行正式局部验证：普通 App UI 只验本 App 前端，业务后端保留双端，实际协议生产者追加消费者。基础共享、PassAuth 后端、选择器自身和未知输入仍 full；静态边界、manifest/发布覆盖与文案门禁保留。显式 `verify:app` 是开发检查点，不替代本轮完整变更范围。详见[范围验证](trada/docs/development/verification-scope.md)。

显式影子观察器继续保留：`npm run verify:shadow -- --base <基线> --json` 可查看风险与候选计划；执行模式仍运行原有全量门禁，尚未接入 CI，也未减少发布检查。第二小阶段新增 `verify:shadow:compare` 只读归档比较；现有归档缺同 SHA 的完整逐测试制品，仍不接入 gate。最终本地采集可用 `verify:collect -- --out <新目录>` 查看计划，获测试窗口后再加 `--run`；dirty 内容按哈希绑定而非冒称 HEAD。计时口径与证据缺口见 [影子验证](trada/docs/development/verification-shadow.md)。 完整发布回归与脚手架现共用最多两个 Node 文件进程，Stoka 内存数据库测试最多两个隔离 worker；完整清单及专用 PostgreSQL 串行边界见 [开发规范](trada/docs/development.md)，这不启用影子选择或减少门禁。

## 快速开始

先按 [AGENTS](AGENTS.md#环境与任务隔离) 固定任务环境并检查已有服务；本地配置使用各后端 `.env.example`，数据源须确认是任务专用开发库。Stoka/Richer 需要本地 PostgreSQL，受认证保护的应用还需要 PassAuth。以下命令不初始化生产配置或授权。

在根目录安装依赖：

```bash
npm install
```

运行 FormDesk：

```bash
npm run dev:formdesk
```

- 前端：http://127.0.0.1:5174
- 后端：http://127.0.0.1:8791

运行 Stoka：

```bash
npm run dev:stoka
```

- 前端：http://127.0.0.1:5175
- 后端默认端口来自 `backend/apps/stoka/server/env.ts`，未配置时为 `3000`

运行 PassAuth：

```bash
npm run dev:platform
```

- 前端：http://127.0.0.1:5173
- 后端：http://127.0.0.1:5176

运行 Seal：

```bash
npm run dev:seal
```

- 前端：http://127.0.0.1:5177
- 后端：http://127.0.0.1:8792

运行 Expenses：

```bash
npm run dev:expenses
```

- 前端：http://127.0.0.1:5179
- 后端：http://127.0.0.1:8794

运行 Richer：

```bash
npm run dev:richer
```

- 前端：http://127.0.0.1:5180
- 后端：http://127.0.0.1:8795

运行 Calculator：

```bash
npm run dev:calculator
```

- 前端：http://127.0.0.1:5181
- 后端：http://127.0.0.1:8796

运行 Folio：

```bash
npm run dev:folio
```

- 前端：http://127.0.0.1:5182/trada/folio/
- 后端：http://127.0.0.1:8797

运行为了黄油！（Buttercheck）：

```bash
npm run dev:buttercheck
```

- 前端：http://127.0.0.1:5183/trada/buttercheck/
- 后端：http://127.0.0.1:8798

运行 Label：

```bash
npm run dev:label
```

- 前端：http://127.0.0.1:5184/trada/label/
- 后端：http://127.0.0.1:8799/api/health

`frontend/apps/platform/static/` 保留 `/trada/` 应用切换器；它会检查 PassAuth 会话，已登录时展示 FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck、Label 和 PassAuth 入口，未登录时进入统一登录页。普通账号的所有 App 都通过 PassAuth `module_grants` 显式开通；新普通账号和新接入 App 默认不开通，由平台管理员逐账号勾选。平台管理员始终可访问全部 App，并在每个 App 内按管理员生效，不受单个 App grant、模块本地普通角色或权限覆盖影响。Expenses、Calculator、Buttercheck 和 Label 不创建模块本地 profile，角色直接由 PassAuth 派生；Richer 的业务角色和启停状态由 Richer 本地 profile 管理。普通用户实际进入时仍需持有有效会话和对应 App grant；使用一次性重置密码登录时，PassAuth 必须先显示强制修改密码页面，并在修改完成、重新登录前阻止访问全部现有和未来 Trada 软件。PassAuth 登录、账号中心和模块授权管理分别位于 `frontend/apps/platform/src/` 与 `backend/apps/platform/server/`。

## 常用命令

根目录命令：

```bash
npm run setup:hooks              # 每个 clone 一次：安装 commit-msg 钩子
npm run deploy:status            # 只读：生产版本 / read-model / 维护门 / 锁
npm run deploy:plan              # 只读：范围 + blocked 原因 + 建议命令
npm run verify:affected -- --dry-run
npm run verify:affected
npm run verify:architecture
npm run check:boundaries
npm run build
npm run lint
npm run test
```

`npm run build` 和 `npm run test` 都会执行架构门禁；架构敏感改动仍应先单独运行 `npm run verify:architecture`，以便更快定位 manifest、生成产物或依赖边界问题。

环境、授权和交付终点以 [AGENTS](AGENTS.md#git--提交约定) 为准。发布前先跑 `npm run deploy:status` 和 `npm run deploy:plan`；操作卡、范围判定、维护窗口和回滚见 [发布 Quickstart](docs/ops/release-quickstart.md) 与 [按范围发布](trada/docs/ops/scoped-release.md)。本页列出的启动/验证命令不会自动提交或发布。

源码存在、测试通过、生产上线是不同状态。运行应用清单只说明当前候选接入范围；Seal 多电子章、Expenses 重提和 Folio 单向读模型等整合改动的证据与未验项见 [2026-10-09 文档核对](docs/development/2026-10-09-documentation-alignment.md)。生产版本须按发布规程独立核对，不从本地 README 推断。

Folio 只读切换、公开静态资源权限与恢复边界见 [发布门禁](trada/docs/ops/scoped-release.md#folio-只读切换的发布门禁)。部署工具修改通过测试和 GitHub 推送后仍不代表已安装到生产；工程收尾不得为纯工具固化重新开启维护。 交付收据分别列出 GitHub main、已安装发布工具和各应用实际运行 SHA，以及其间的工具/构建/测试/文档差异；允许已验证的工程固化先于下一次业务发布集成，不能据此宣称线上与 main 完全一致。

仓库包含 `.github/workflows/verify.yml`：PR 中以最小权限按精确 PR base 执行 `verify:affected`，从不部署生产。该工作流只有推送到 GitHub 后才会运行；还需在 GitHub 配置分支保护，才会成为强制合并门禁。

GitHub Actions 对普通修改执行同一份正式范围计划；手动运行、每日北京时间 02:30、核心选择策略变化及无法确认的基线执行完整矩阵。完整矩阵保留业务与运维覆盖，并把脚手架恢复边界分到两个独立 runner。尚未引入 Turbo；信任模型、能力边界和重新评估条件见 [`trada/docs/development.md`](trada/docs/development.md#为什么先引入-github-actions)。本轮实现、测量和未验证边界见 [局部交付实施记录](docs/ops/fast-iteration-delivery-2026-10-26.md)。

应用目录命令：

```bash
npm run dev
npm run build
npm run lint
npm run test:run
```

Stoka 数据库命令：

```bash
npm run db:generate
npm run db:migrate
npm run db:seed
```

## 边界规则

FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio、Buttercheck 和 Label 的业务数据必须隔离。客户、产品、仓库、单据、库存、发运、操作日志、签章、用印记录、合同文件、印章库、签名库、归档 PDF、发票、采销业务、执行、结算、利润、保存的测算、Folio 资料、Label 模板、审计记录、备份和应用内权限都属于各自应用，不能混进共享 platform 或 `trada/foundation/shared/`。

共享 platform/auth 只能持久化账号用户名、显示名、密码哈希、账号状态、平台管理员标记、模块访问授权和登录会话状态。账号创建、显示名、账号类型、账号状态、密码修改或重置统一在 PassAuth 完成。PassAuth 可以作为管理员统一入口调用 FormDesk/Stoka/Seal 的内部管理 API 来查询和初始化模块 profile；FormDesk/Stoka 的业务权限转发仍由各自应用存储、校验和审计，Seal 的用印权限、资产、归档和搜索也只属于 Seal。

FormDesk 不提供本地账号创建、密码修改或客户权限管理页面，只保留当前账号的签名维护、角色和客户权限查看。Stoka 不提供本地账号管理页面；Stoka 角色、状态和权限修改通过 PassAuth 转发到 Stoka 内部管理 API。

`trada/foundation/shared/`、`trada/foundation/contracts/`、`trada/foundation/backend-kit/`、`packages/document-text/` 和 `trada/design-system/` 只放各自边界允许的共享不变量，不能放应用专属业务资料、业务权限、数据库凭据或生产配置。`packages/document-text/` 只接受字节、MIME 和页数限制并返回文字与提取证据；Expenses 的发票完整性/铁路票据规则和 Richer 的合同字段/权限规则必须留在各自 adapter。FormDesk 专属的纯领域解析只放在 `packages/formdesk-domain/`，不能因此被误认为跨 App 共享规则。

更完整的认证和账号迁移规则见 `trada/docs/architecture/auth-boundaries.md`。

Stoka 的 SKU 独立计算、产品客户绑定、港口大仓直拆、历史模板保留、操作日志和备份恢复规则见 `docs/domain/stoka-rules.md`。

Richer 的经营毛利、最大现金占用、合同/对账和特殊单规则见 `docs/domain/richer-rules.md`。

## 验证

文档改动至少检查路径和链接是否真实存在。

单应用代码改动优先在应用目录运行：

```bash
npm run test:run
npm run lint
npm run build
```

跨应用、共享包或 platform/auth 改动优先在根目录运行：

```bash
npm run verify:architecture
npm run check:boundaries
npm run test
npm run lint
npm run build
```

认证、账号中心或模块切换改动还需要验证登录、切换 FormDesk/Stoka/Seal/Expenses、普通用户权限、账号禁用和退出流程。

## 配置和安全

可以提交 `.env.example` 作为模板。不要提交真实密码、token、private key、证书、生产数据库连接串、生产 `.env`、SQLite/Postgres 数据文件、备份文件或原始 Codex 会话日志。

如果仓库中出现 `.env.production`，提交前必须确认它只包含占位符或非敏感模板值。

服务器访问上下文只保存在仓库外的共享服务器信息目录：

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md
```

不要把 SSH 密码、私钥、服务器地址细节、其他项目占用资源或生产凭据复制到 README、应用目录或提交记录里。需要部署、排查线上问题、调整 Nginx 或规划新模块前，先读取共享服务器信息目录。

线上 Trada 公开入口统一位于 `/trada/` 下，例如 `/trada/login`、`/trada/formdesk/`、`/trada/stoka/`、`/trada/seal/`、`/trada/expenses/` 和对应 `/trada/*/api/*`，避免和同服务器其它项目冲突。已退役的 `/trada/fapiao/*` 与 `/trada/fapiaorule/*` 均返回 404，不重定向到 Expenses。

同一台服务器上的非 Trada 项目、保留公网前缀、本机端口、部署目录和证书路径以共享服务器信息目录为准。Trada 部署脚本和 Nginx 改动不得在未核对该目录的情况下复用或改写这些资源。

## Agent 说明

使用 coding agent 修改本仓库前，请先阅读 `AGENTS.md`。该文件记录了项目边界、常用命令、验证要求和敏感信息处理规则。`CLAUDE.md` 是 Claude Code 的入口文件，内容指向 `AGENTS.md`。
