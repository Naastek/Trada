# Trada UI 统一化策略（历史记录）

> 归属：UI 治理 / Phase 5
> 最后更新：2026-07-29
> 依据：[UI_AUDIT_REPORT.md](UI_AUDIT_REPORT.md)、[STOKA_HEADER_DESCRIPTION_RCA.md](STOKA_HEADER_DESCRIPTION_RCA.md)
>
> **状态：Historical / Superseded。** 本文记录 2026-06 至 2026-07 的统一化路径和当时决策，不再定义当前 UI 规则、例外或 checklist。当前唯一规范见 [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)，文档分层见 [README.md](README.md)。下文中的“现状”“新增”“待迁移”“交 Codex”和应用数量均只代表当时执行上下文。

## 1. 核心原则

1. **同类 UI 优先走共享 `@trada/ui` / Layout / Config**，禁止各应用重复造同名组件或同名 CSS。
2. **每一类壳层 chrome（AppShell、页头、侧栏、移动菜单、Modal、状态、权限表达）必须有唯一 source of truth。**
3. **业务例外必须显式声明**（用组件 prop + 文档登记），不能用各写 JSX 的方式制造隐性分叉。
4. **改统一 UI 必须检查全部 6 个应用**（PassAuth、FormDesk、Stoka、Seal、Expenses、Richer），并由护栏测试防止再分叉。

## 2. 各维度 Source of Truth 定义

| 维度 | Source of Truth | 必须统一 | 允许业务例外 |
|---|---|---|---|
| 页头（标题/描述/eyebrow/action） | `@trada/ui/surfaces` `Page`（+ 显示规则 prop） | 是 | 只有侧栏未命名的下钻/详情页可用 `showTitle`，且需登记 |
| 内容 spacing（页面 padding / panel gap / panel padding） | foundation token + 共享 `.workspace` / `.panel` / `.stack` | 是 | 仅允许应用 `:root` 覆盖 token 值 |
| 分组标题（卡片外 heading） | `@trada/ui/surfaces` `Section` | 是 | 只用于 >=2 个相关 `Panel` 的组 |
| AppShell（侧栏+移动菜单+布局栅格） | `@trada/ui/shell` `AppShell` | 是 | 导航项/分组结构按应用（仍走同一壳层组件）；Platform/PassAuth 见 §8 例外 |
| 侧栏/导航/布局 CSS（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace`/`.panel`/`.stack`/`.main-content`） | `@trada/ui/styles/*.css` | 是 | 不允许应用重写共享布局选择器；密度差异走 token |
| Modal/Drawer | `@trada/ui/surfaces` `Modal` | 是 | 业务专用抽屉（如 Seal PDF 工作区）保留 |
| 状态（Empty/Loading/Error/Success/无权限） | 新增共享状态组件（`@trada/ui` 状态族） | 是 | 业务专用空态文案按页面 |
| 瞬时通知（info/loading/success/error） | `@trada/ui/toast` `ToastProvider` + App adapter | 是 | 事件名、业务文案和显式 tone 由应用决定；不得自建队列/视口 |
| 权限表达（显隐/禁用/说明） | 新增共享 `PermissionGate` + 统一「无权限说明」 | 是 | 具体角色判断逻辑按应用 |
| 表单基元 | `@trada/ui/form` + `@trada/ui/choiceSelect` + `@trada/ui/controls` | 是 | 业务字段组件（ArrivalDateField 等）按应用，但单选选项必须落到共享自定义选择控件，禁止原生 `<select>` |
| 按钮/IconButton | `@trada/ui/controls` | 是（已达成） | — |
| 表格 | `@trada/ui` `.table-viewport` + 各应用业务表格实现 | 双向溢出与窄屏几何统一 | Stoka `TableSystem`/覆盖率组件保留；文档预览表格除外 |

## 3. 页头、spacing 与分组显示规则（直接回应 Goal B）

- 默认：内部运营工具紧凑优先，页面没有可见 H1；页头标题渲染为 `sr-only`（保留可访问性），不展示装饰性描述。左侧侧栏已经标识当前页面，可见页头标题会重复。该决策对所有应用一致生效。
- 业务例外：只有侧栏未命名的下钻页/详情页，才允许用 `showTitle` 展示可见标题，并在本文件「例外登记」登记。
- `description` 只能跟随 `showTitle` 使用；不允许传入无可见标题的描述。
- 落地：以 `@trada/ui/surfaces` `Page` 为唯一实现；**删除 Stoka 本地 `Page` 覆盖**（`components/Primitives.ts`），把显示规则上移到共享组件；FormDesk/Seal/Platform 的内联 `workspace-header`/`<h1>` 迁移到共享 `Page`。
- 内容 spacing：AppShell 主内容区只滚动、不加 padding；`.workspace` / `.panel` / `.stack` 从 `--page-padding-*`、`--panel-gap`、`--panel-padding`、`--radius` 取值。应用不得重写 `.workspace`、`.workspace-header`、`.panel`、`.panel-heading`、`.stack`、`.main-content`、`.main-area`，密度差异只能改应用 `:root` token。
- 卡片标题：单个面板标题必须在卡片内部，通过共享 `Panel` 的 `title` 渲染到 `.panel-heading`。
- 分组标题：`Section` 是唯一允许的卡片外 heading，用于给 >=2 个相关 `Panel` 的组命名。侧栏标识页面，`Section` 标识页面内部子分组。

### 当时的例外登记（已迁移到当前主规范）
> 当时要求新增可见页头标题/描述的页面在此登记。当前例外只在 [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md) 登记。

| 页面 | 当前显式声明 | 理由 |
|---|---|---|
| PassAuth / forced-password 全屏状态页 | `showTitle` + `eyebrow` | 用户必须先修改临时密码，页面脱离 PassAuth 侧栏，无侧栏标签可标识当前状态。 |
| PassAuth / unavailable 全屏状态页 | `showTitle` | PassAuth 加载失败状态脱离 PassAuth 侧栏，无侧栏标签可标识当前状态。 |

## 4. 表格统一的取舍

- 现状：Stoka 有成熟的 `TableSystem`/`DataTable`（业务专用，富筛选/排序/状态色）；Platform 用裸 `<table>`；FormDesk 手写 `data-table`。
- 策略：**不强行把 Stoka `TableSystem` 上移**（业务耦合高，风险大）。改为：
  - 所有交互数据表格统一消费共享 `.table-viewport`：页面缩窄或可用高度下降时，先保持列宽与行结构，再让内容进入横向/纵向滚动；不允许优先挤压列宽或在窄屏改造成卡片。
  - 简单只读表（Platform 账号表、FormDesk 资料表）统一一套共享 `.data-table` 基础样式（上移到 `@trada/ui/styles`），消除各自重复 CSS。
  - 复杂业务表保留各应用实现，但禁止页面层手写筛选浮层/批量条（沿用设计系统 doc:187-191 已有约定）。
  - FormDesk 纸张/PDF 预览表格是固定文档版式，不消费 `.table-viewport`；滚动与缩放由文档预览画布负责。
  - 是否上移 `TableSystem` 列为后续评估项，不在本轮强制。

## 5. 必须统一 / 允许业务例外（清单）

**必须统一（交 Codex）**：六个应用统一消费页头 SoT；AppShell + 壳层 CSS 上移；Modal 统一；共享状态组件 + 补齐 empty/error；瞬时通知统一走共享 Toast Provider；PermissionGate + 无权限说明；表单基元统一（移除 FormDesk 重复包装、Platform/Seal 裸控件）。

**允许业务例外（保留）**：各应用导航项与分组、业务字段/业务表单逻辑、Stoka `TableSystem`/覆盖率组件、Seal PDF 工作区与盖章交互、各应用品牌名与短动作副标题（经统一组件接收 props）。

## 6. 新应用如何继承

当时方案要求新应用默认从 `@trada/ui` 取用 AppShell / Page / Modal / 状态 / 权限 / 表单 / 控件，不复制壳层 JSX 或同名 CSS。当前接入与例外规则以 [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md) 为准。

## 7. 当时的 Review / Regression Checklist（已由当前 checklist 取代）

**PR Review Checklist（UI）**：
- [ ] 涉及页头/标题/描述/AppShell/侧栏/移动菜单/Modal/状态/权限 的改动，是否检查了全部 6 个应用并保持一致？
- [ ] 是否新增了页面层手写的 `workspace-header`/`.sidebar`/`.nav-item`/`primary-button`/`form-grid` 等壳层或控件 class？（应改用共享组件）
- [ ] 是否在应用 CSS 重写了 `.workspace`/`.workspace-header`/`.panel`/`.panel-heading`/`.stack`/`.main-content`/`.main-area`？（禁止；密度差异走 token）
- [ ] 卡片标题是否在共享 `Panel` 内部？卡片外分组标题是否走共享 `Section`？
- [ ] 是否存在未配 `showTitle` 的 `description`？（禁止）
- [ ] 业务例外是否用显式 prop 声明并在策略文档登记？
- [ ] 是否新增了与 `@trada/ui` 重名的本地组件或 CSS？
- [ ] 是否新增原生 `<select>`、native select 兼容组件或导入别名绕过？（禁止；字段场景用 `SelectField`，紧凑场景用 `ChoiceSelectControl`）
- [ ] 瞬时通知是否走唯一共享 `ToastProvider` / App adapter，显式选择 tone；持续状态是否仍留在 states/表单内？
- [ ] loading Toast 是否用同一 id 更新为 success/error 或 dismiss；是否误用 `alert()` / 系统 `Notification` / 本地通知视口？

**Regression Checklist（UI）**：
- [ ] 跨应用页头一致性测试通过（默认紧凑，标题 `sr-only`）。
- [ ] 护栏测试：`frontend/apps/*/src` 内不新增手写壳层/页头 class（boundary/lint 或快照断言）。
- [ ] 内容 padding/rhythm 只来自 token + 共享组件；应用未 shadow 共享布局选择器。
- [ ] 卡片标题、分组标题和 `Page description` 规则符合 §3。
- [ ] 原生选择控件护栏通过：六个应用不渲染 `<select>`，共享表单不导出 native select 兼容组件。
- [ ] 六应用入口都挂载共享 `ToastProvider`；无本地 toast CSS/队列、浏览器 alert 或系统 Notification；loading 生命周期有终态测试。
- [ ] 六应用 build + 各自 `test:run` 通过。

## 8. 实施顺序（先低风险高价值，逐步深入）

1. ✅ **页头 SoT 统一 + 4 应用迁移**（CX2 `5190c17a`）。
2. ✅ 壳层 CSS 上移（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header` → 共享 `shell.css`，CX3 `efd46d92`）。
3. ✅ Modal 统一（FormDesk/Seal/Platform 迁移到共享 `Modal`，CX4 `c65e6efa`）。
4. ✅ 共享状态组件 + 补齐 empty/error（CX7a `4f1ca249`）。
5. ✅ PermissionGate + 无权限说明统一（CX7a `4f1ca249`）。
6. ✅ 表单基元统一完成：六个应用的单选业务选项已迁到 `SelectField` / `ChoiceSelectControl`，原生 `<select>` 与 native select 兼容组件由全库护栏禁止。
7. ✅ AppShell 组件抽取完成：FormDesk、Stoka、Seal、Expenses、Richer 已迁移；Platform/PassAuth 是下方登记的 review-approved exception，**不迁移**。
8. ✅ 瞬时通知统一：六应用入口挂载共享 `ToastProvider`，FormDesk 本地 Toast 与 Seal/Expenses 分散反馈迁移；共享接口支持 loading 原位更新到 success/error。

> 每一步都是独立任务，逐步验证后合并；**不一次性把高风险大重构盲推到生产**。AppShell（§8.7）已按「设计共享 API → 只读 review → 逐应用迁移 + 逐应用 commit/deploy/smoke」完成 Seal/FormDesk/Stoka 迁移；Platform/PassAuth 例外见下方登记。

### AppShell 采用与例外登记

共享 `AppShell`（`@trada/ui/shell`）抽取完成。**FormDesk、Stoka、Seal、Expenses、Richer 已迁移**：各自渲染 `<AppShell>`，导航/页脚/移动菜单/内容作 slot 透传，历史差异经 props 保留（`collapsedModifier`/`mainClassName`/`brandRowClassName`/`brandHiddenWhenCollapsed`/`collapseLabel`/`expandLabel`/`mobile.light`/`sidebarLabel`）。

**例外（review-approved defer）**：
- **Platform / PassAuth**：保留自有 `passauth-layout`/`passauth-sidebar`/`passauth-main` 壳层，暂不迁移 `AppShell`。理由：auth 关键面，壳层 CSS 全 `passauth-*`、无 `.app-shell` 栅格、含多套整页状态；行为等价迁移需替换类钩子（视觉回归风险）或加宽 single-consumer override（膨胀且共享零 CSS）。经独立 read-only review 批准。翻转条件：Platform 壳层 CSS 对齐共享 token/类、或出现多消费者 `classNames` API + 视觉回归覆盖、或产品接受 Platform chrome 视觉变化。（记录日期 2026-06-30；详见 [FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md) E.3c。）

### z-index 阶梯（不可破坏，CX10 锁定）

唯一阶梯定义在 `@trada/ui/styles/foundation.css`：`--trada-z-modal: 1000`、`--trada-z-popover: 2147483000`、`--trada-z-session-gate: 2147483600`；mobile header 为 `120`（`shell.css`）。**`mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)`**——modal 必须盖住移动页头，modal 内 dropdown/popover 必须盖住 modal，不可关闭的会话失效门禁必须盖住全部普通浮层。`.modal-backdrop` 必须用 `var(--trada-z-modal)`，`.session-expired-backdrop` 必须用 `var(--trada-z-session-gate)`，禁止硬编码。护栏：`ui-unification-guards.test.mjs`。
