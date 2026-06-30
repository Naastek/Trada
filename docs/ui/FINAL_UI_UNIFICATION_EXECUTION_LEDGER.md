# Final UI Unification — Execution Ledger

> 归属：UI 治理 / Phase 6（CX3–CX10 收尾 + 表单基元 + AppShell 抽取）
> 角色：Claude Code = Orchestrator；代码改动由 Codex Agent 执行，编排者负责验证 / commit / deploy。
> 关联：[UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md)、[UI_AUDIT_REPORT.md](UI_AUDIT_REPORT.md)、[trada-ui-design-system.md](trada-ui-design-system.md)

本 ledger 逐项记录：任务 / 负责 Agent / 改动文件 / 测试 / commit / deploy / smoke / 风险 / rollback。
**部署硬事实：本仓库 `.git/hooks/post-commit` 在每次 commit 后自动执行 `scripts/ops/deploy-production.sh`，即 commit == 立即部署到腾讯云生产。** 部署会 rsync 源码到远端、远端构建、rsync `dist/` 到 web root，并 **`systemctl restart passauth/formdesk/seal` + `nginx -s reload`**（即每次提交都会重启三个生产后端服务）。用 `TRADA_SKIP_DEPLOY=1` 可 commit 而不部署。

### 部署节奏策略（用户 2026-06-30 决定）
- **按检查点批量部署**：文档/测试-only 的 wave 用 `TRADA_SKIP_DEPLOY=1` 提交（不重启生产）；只在通过全部 gate 的**代码 wave** 后触发真实部署 + smoke。下一次真实部署会发布 branch HEAD（含此前 skip 的文档），无 drift 问题。
- **AppShell 先 pilot 一个应用**：设计共享 AppShell API → 只读 review → 先迁风险最低的一个应用，部署+验证通过后再逐个推其余应用；任一 app 出问题立即停。

---

## A. Preflight（只读 grounding）— ✅ 完成

时间：2026-06-30。所有结论以仓库事实为准。

### A.1 Git / 分支
- 分支：`codex/trada-deep-optimization-deploy`
- HEAD：`ccca6192`（`fix(ui): raise shared modal above mobile header, below popover layer`）
- 工作区：clean（无未跟踪 / 未提交改动）

### A.2 历史 commit 校验（全部存在）
| 阶段 | 内容 | Commit | 状态 |
|---|---|---|---|
| P1 | audit remediation | `88c8286c` | ✅ 存在 |
| P1 | deploy preflight fix | `eb8b1ecb` | ✅ 存在 |
| CX2 | Page header single source of truth | `5190c17a` | ✅ 存在 |
| CX3 | Shell CSS consolidation | `efd46d92` | ✅ 存在 |
| CX4 | Simple Modal unification | `c65e6efa` | ✅ 存在 |
| CX7a | Shared states + PermissionGate | `4f1ca249` | ✅ 存在 |
| CX7b | Stoka shortage-worklist owner/status | `0f974a75` | ✅ 存在 |
| CX8 | Regression guards | `0f8ae98a` | ✅ 存在 |
| CX10 | Modal z-index fix | `ccca6192` | ✅ 存在 |

### A.3 共享 `@trada/ui` 资产（exports 校验）
`frontend/packages/ui/package.json` exports 含：`surfaces`（Page/Modal）、`form`、`states`、`shell`、`controls`、`choiceSelect`、`layout`、`theme`、`authScreens`、`sessionGuard`、`motion`，以及 CSS：`styles/foundation.css`、`styles/components.css`、`styles/shell.css`、`styles.css`、`motion.css`。
- `@trada/ui/form` 导出：`DateInput`、`Field`、`SelectField`、`FormGrid`、`FilterGrid`、`FormActions`、`FormSummary`。
- `@trada/ui/shell` 导出：`SidebarCollapseButton`、`AppSwitchMenu`、`ThemeChoiceGroup`、`PermissionDebugFloatingNotice`（壳层基元，尚无统一 `<AppShell>` 容器）。
- `@trada/ui/states`：`states.test.mjs` 守护（LoadingState/EmptyState/ErrorState/SuccessState/PermissionGate）。

### A.4 z-index ladder（核心不可破坏规则）— ✅ 正确
`frontend/packages/ui/src/styles/foundation.css`：
- `--trada-z-modal: 1000`
- `--trada-z-popover: 2147483000`
- 注释明确：「Modal sits above the mobile header (z-index 120)」
`shell.css` 移动页头 `z-index: 120`；`components.css` modal 用 `var(--trada-z-modal)`。
→ 阶梯 **mobile-header (120) < modal (1000) < popover (2147483000)** 成立。

### A.5 回归护栏（存在且通过）
`frontend/packages/ui/test/`：`ui-unification-guards.test.mjs`（今日更新）、`page-header-consistency.test.mjs`、`states.test.mjs`、`design-tokens.test.mjs`、`package-metadata.test.mjs`。

### A.6 基线验证 — ✅ 全绿
- `npm run lint:web`：通过（ui + 4 应用 ESLint/tsc 无错）。
- `npm run test:web`：通过（formdesk 119 / stoka 264 / seal 46 / platform static 8 + ui & platform vitest）。
- `npm run build:web`：通过（ui + platform + formdesk + stoka + seal 全部构建成功；仅 seal PDF chunk size 信息提示，非错误）。

### A.7 进程 / 部署事实
- 无独立 Codex inline 编辑进程在改仓库（仅桌面 Codex.app / codex app-server 在跑，git tree clean）。
- 部署 = `.git/hooks/post-commit` → `scripts/ops/deploy-production.sh`（SSH/rsync 到腾讯云，配置取自仓库外 `SC Server Info/tencent cloud 1/trada/trada-deploy.env`，已确认可读）。
- Rollback 路径：nginx 配置有 `.bak`；回滚代码 = 检出上一个 good commit 后重新部署，或 `TRADA_SKIP_DEPLOY` 控制。

### A.8 与本轮 prompt 的事实差异（以仓库为准）
1. **checklist 文件名**：prompt 写 `docs/checklists/PR_REVIEW.md` / `REGRESSION.md` / `API_TO_UI_COVERAGE.md`；实际为 `PR_REVIEW_CHECKLIST.md` / `REGRESSION_CHECKLIST.md` / `API_TO_UI_COVERAGE_CHECKLIST.md`。
2. **commit 即部署**：prompt 设想「commit 后观察是否自动 deploy」；实际是 post-commit hook 同步部署，无 staging gate——这影响部署节奏决策。
3. 顶层 `apps/` 为构建产物，非源码（已确认，源码在 `frontend/apps/*`）。

### A.9 高风险阶段规模摸底
- **D 表单基元**：raw `<input/select/textarea>` 计数 — platform 10 / formdesk 16 / seal 4 / stoka 11。共享 `@trada/ui/form` 现仅 stoka 3 文件使用，platform/formdesk/seal 为 0。迁移面有界，多数可机械迁移（保留业务字段语义）。
- **E AppShell**：4 应用均已用 shell 基元，但各自 `App.tsx` 仍手写完整壳层布局；无统一 `<AppShell>` 容器。抽取需改各应用顶层 `App.tsx`（路由 + 权限 + 布局组合），为全程最高风险，须按应用单独迁移 + 单独验证 + 单独部署。`UI_UNIFICATION_STRATEGY.md:78` 明确：不一次性把高风险大重构盲推到生产。

---

## B. Visual verification — ✅ 完成（代码级 + 护栏；运行时视觉项见人工清单）
- 负责：Orchestrator（直接核验，理由见下「Codex 执行模型说明」）。
- 产出：[POST_CX_UI_VISUAL_VERIFICATION.md](POST_CX_UI_VISUAL_VERIFICATION.md)。
- 结论：CX2–CX10 核心不变量在代码级 + 自动护栏层面全部成立，无 blocker。纯运行时像素级验收（移动端 modal 覆盖页头、modal 内 popover 叠放、四应用壳层一致）列入人工验收清单（z-index 已由 token + 护栏锁定，风险低）。
- 关键核验：迁移弹窗只挂共享 Modal；Seal PDF 工作区 / FormDesk 文档预览自研保留未误迁移；Stoka 补货队列 owner/status 入口受 `PermissionGate` 限 admin/planner，`ResultPage.test.tsx:200` 锁定。

## C. Docs sync（CX3–CX10）— ✅ 完成（改动留工作区，随本 wave commit）
- 负责：Orchestrator。
- 改动文件：`docs/codex/CODEX_UI_AND_FRONTEND_COVERAGE_AGENT_TASKS.md`（交付状态表 + AppShell 待办）、`docs/ui/UI_UNIFICATION_STRATEGY.md`（§8 标记完成 + z-index 阶梯）、`docs/ui/UI_AUDIT_REPORT.md`（收敛状态）、`docs/ui/trada-ui-design-system.md`（`@trada/ui/states` 边界 + z-index 阶梯硬规则）、`docs/checklists/REGRESSION_CHECKLIST.md`（z-index/states/Modal 迁移护栏行）、`AGENTS.md`（Modal/states/z-index 硬约束）、`README.md`（新文档索引）、本 ledger。
- 未写不存在路径；顶层 `apps/` 未当源码；checklist 用真实文件名（`*_CHECKLIST.md`）。

## D. Form primitives unification — ✅ 完成工程闭环（D1 升级 + D2 迁移 + D3 deferred + D4 gate）

### D1 — Shared primitive capability upgrade（`frontend/packages/ui/src/form.tsx`）
新增/增强（最小必要，非表单框架；向后兼容 Stoka 现有用法，DOM 在不传新 prop 时 byte-identical）：
- `FieldHighlight` 类型 + `fieldStateClassName` + **`FieldFrame`**（`.field` 包裹 + `field--missing`/`field--optional` 状态类 + 可选 label/hint/error/description，单一来源）。
- `DateInput` 增 `readOnly`。
- `Field` 增 `highlight`/`readOnly`/`name`/`id`/`autoComplete`/`maxLength`/`inputMode` + `aria-invalid`（仅 highlight 时），复用 FieldFrame。
- **`NativeSelectField`**：原生 `<select>`（保留 native 提交/键盘/option 语义，**不**换成 ChoiceSelect popover），支持 children/options/highlight/disabled/required/name/id。
- **`TextAreaField`**：原生 `<textarea>`，支持 highlight/readOnly/disabled/maxLength/rows + blur-commit。
- 测试：`frontend/packages/ui/test/form-primitives.test.mjs`（23 ui 测试全绿，含 5 项新基元守护）。

### D2 — Safe migration（行为等价，已上线验证）
- **FormDesk** 删除本地重复 `TextField`/`SelectField` 包装，`import { Field as TextField, NativeSelectField as SelectField } from '@trada/ui/form'`。~58 处调用零改动；DOM 对 text/select byte-identical；date 经 DateInput 但 native date input 只产出 ISO，`normalizeDateInputValue` 对 ISO 为恒等 → value 流等价，且补了 `readOnly`。保留 `ArrivalDateField`（复合业务控件）与 `FieldHighlight` 本地类型（与共享结构同构）。
- 验证：formdesk lint 干净 + **119 测试全绿**（DraftWorkbench/line-item/识别高亮渲染通过）→ 行为等价。

### D3 — Deferred list（高风险，不本轮迁移）
| 项 | 文件/页面 | 为何不能本轮迁移 | 需要的 shared primitive 能力 | 后续如何迁移 | 需要测试 |
|---|---|---|---|---|---|
| 登录表单 | `platform/src/routes/Login.tsx` | 非受控 native form submit（`name`/`autoComplete`，无受控 value），auth 禁区 | uncontrolled/defaultValue 模式 + native form 提交保真 | 引入 uncontrolled Field 变体后迁移 | 登录提交 e2e/单测 |
| 账号/角色/状态选择 | `platform/src/routes/IdManager.tsx`（accountType/stokaRole/stokaStatus） | 权限相邻（禁区）；现为 `<label>文本<select>` 无 `.field`，迁移会改视觉 | NativeSelectField 已具备；需评估 `.field` 视觉收敛 | 视觉对齐后用 NativeSelectField 迁移 | IdManager 角色/状态回归 |
| 状态/模块筛选 | `platform/src/routes/IdManager.tsx`（statusFilter/moduleFilter） | 低价值；`.field` 包裹会改 PassAuth 视觉 | 同上 | 视觉评估后迁移 | 筛选行为单测 |
| 制单 line-item 表单 | `formdesk/src/App.tsx`（车号/司机/吨数等，`onBlur` 提交语义、fieldset 紧凑栅格、placeholder-only 无 label） | 核心制单业务 + 紧凑栅格布局，`Field`(label 版) 会破坏布局 | label-less 紧凑 Field 变体（fieldset 内联） | 设计紧凑变体后迁移 | formdesk 制单提交/onBlur 回归 |
| 盖章素材选择 | `seal/src/App.tsx`（assetKind/selectedAssetId） | PDF 盖章工具区（禁区），cast `SealAssetVersion['kind']` 枚举 | 无（属禁区，原则上不迁） | 不计划迁移（业务专用工具） | — |
| 搜索框 | `seal/src/App.tsx`（`label.search-box`+图标 `<input>`） | 复合搜索框组件形状，非标准 Field | 共享 SearchBox 基元（含图标 slot） | 设计 SearchBox 后迁移 | — |
| 文档预览 / 复杂上传 / Excel 导入 / 计划计算 | formdesk DocumentPreview、seal PdfWorkspace、stoka ImportFlow/计划计算 | 业务专用、禁区，明确不抽象 | — | 不计划迁移 | 既有业务测试 |

### D4 — Gate / commit / deploy ✅
- Gate：quiescence（无 codex inline editor）✓；diff scope = `form.tsx` + formdesk `App.tsx` + `form-primitives.test.mjs` + ledger ✓；targeted（ui 23、formdesk 119）✓；`lint:web` ✓ / `test:web` ✓ / `build:web` ✓。
- Commit：`ef42babc`（先 `TRADA_SKIP_DEPLOY=1` 提交，再显式 `scripts/ops/deploy-production.sh` 真实部署 HEAD）。
- Deploy：✅ 成功（远端 `npm ci` + 四应用构建；stoka docker 镜像重建 + 容器 recreate/started；passauth/formdesk/seal 服务重启；`nginx -t` 通过）。**首个真实部署，同时发布了之前 skip 的文档 commit `3e9dd73b`/`94cd8dba`。** 生产 HEAD → `ef42babc`。
- Smoke（`https://111.231.23.215`，自签证书 `-k`/Node fetch）：`/trada/` `/trada/login` `/trada/passauth/` `/trada/formdesk/` `/trada/stoka/` `/trada/seal/` 全 200；`/trada/stoka/api/health` 200。无 5xx / 启动错误。
  - 备注：`/trada/passauth/api/auth/me` 未登录返回 200（guest payload），与本次改动无关（未碰 auth/backend），非回归。
- Rollback：`git revert ef42babc` + 重新部署 → 恢复旧 `form.tsx` + FormDesk 本地包装。
## E. Deep AppShell extraction — 🔵 进行中（pilot 完成并上线，逐应用推进）

- E.1 ✅ 审计 4 应用壳层 + 设计 slot-based 共享 `AppShell` API + 选定 pilot=Seal + 只读 API 自审 → [APPSHELL_EXTRACTION_REPORT.md](APPSHELL_EXTRACTION_REPORT.md)。
- E.2 ✅ **实现共享 `AppShell`（`@trada/ui/shell`）+ Seal pilot 迁移上线**。
  - `AppShell` 渲染不变 chrome（app-shell 包裹 + collapsed 修饰、mobile-header + 菜单 slot、aside：brand-block + `SidebarCollapseButton` + nav slot + `AppSwitchMenu` + sidebar-footer slot、main-content、可选 overlay slot）；不下沉业务/路由/权限/API（全在 caller slots）。
  - Seal：删手写 app-shell/MobileHeader/aside，改 `<AppShell>` + slots（nav=flat、footer=用户+登出、mobile.menu=导航+切换+登出、overlay=SessionExpiredDialog）；移除冗余本地 `MobileHeader` 与 `Menu/X/AppSwitchMenu/SidebarCollapseButton` 导入；行为 identity。
  - 护栏（`platform/static/index.test.mjs`）AppShell-aware 升级：结构断言移到共享组件（对 `uiShell` 验证一次）+ 校验 Seal 正确采用（**强化非削弱**，无覆盖删除）。
  - Gate：lint:web ✓ / test:web ✓（ui 23 / platform 56 / formdesk 119 / stoka 264 / seal 46 / static 8）/ build:web ✓。Commit `7913d916` → 真实部署 ✓ → smoke：6 路由全 200、stoka health 200、seal HTML 正常。生产 HEAD → `7913d916`。
- E.3a ✅ **FormDesk 迁移上线**：`AppShell` 扩参（`mainClassName`/`brandHiddenWhenCollapsed`/`collapseLabel`/`expandLabel` 容纳 FormDesk 历史差异：`main-area` 类、brand collapsed `aria-hidden`、`折叠菜单`/`展开菜单` 标签）；FormDesk 把 `Sidebar`/`MobileHeader` 拆成纯 slot helper（`FormDeskSidebarNav` 双 nav + nav-separator、`FormDeskMobileMenu`），footer/overlay(toast+SessionExpiredDialog) 作 slot，children=permissionDebug+ContentRefreshTransition。移除冗余 `AppSwitchMenu`/`SidebarCollapseButton`/`Menu`/`X` 导入。static guard + formdesk `App.test.tsx`（折叠按钮运行时断言仍通过）AppShell-aware 升级。119 测试全绿。
- E.3b ⏳ Stoka（nav-group + 统一 `--collapsed`→`--sidebar-collapsed`，先确认 stoka CSS）→ E.3c ⏳ Platform（passauth-* 类逃生舱，最后）。每应用单独 gate/commit/deploy/smoke + 同步升级 static guard。
- 风险/rollback：每应用独立 commit==部署；smoke 异常 `git revert` 该 commit + 重新部署即回滚。
## F. Regression / smoke strengthening — ⏳ 待执行
## G. Final read-only review — ⏳ 待执行
## H. Final completion report — ⏳ 待执行

---

## Codex 执行模型说明（记录原因，符合 prompt「sandbox 无法时编排者代做并记录」）

本环境下不派发后台 Codex inline-editor 改仓库，改由 Orchestrator（Claude Code）直接执行编辑，原因：
1. Codex sandbox 已知无法本地跑 vite/vitest（Keychain segfault），无法自验证；
2. Codex sandbox 无法写 `.git/index.lock`，无法 commit；
3. 重启的 Codex 会话存在 orphan inline-editor 持续改树的风险，且无可靠的 mid-run 纠正通道。
所有验证 / commit / deploy / smoke 由 Orchestrator 执行。保留在真正可并行且安全时派发 Codex 的选项。

> 每个 wave 完成后按固定 Gate 记录：git status → quiescence → diff scope → targeted tests → lint:web → test:web → build:web → high-risk review → commit → deploy → smoke → ledger。
