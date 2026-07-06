# Trada UI 统一化策略

> 归属：UI 治理 / Phase 5
> 最后更新：2026-06-30
> 依据：[UI_AUDIT_REPORT.md](UI_AUDIT_REPORT.md)、[STOKA_HEADER_DESCRIPTION_RCA.md](STOKA_HEADER_DESCRIPTION_RCA.md)

## 1. 核心原则

1. **同类 UI 优先走共享 `@trada/ui` / Layout / Config**，禁止各应用重复造同名组件或同名 CSS。
2. **每一类壳层 chrome（AppShell、页头、侧栏、移动菜单、Modal、状态、权限表达）必须有唯一 source of truth。**
3. **业务例外必须显式声明**（用组件 prop + 文档登记），不能用各写 JSX 的方式制造隐性分叉。
4. **改统一 UI 必须检查全部 4 个应用**，并由护栏测试防止再分叉。

## 2. 各维度 Source of Truth 定义

| 维度 | Source of Truth | 必须统一 | 允许业务例外 |
|---|---|---|---|
| 页头（标题/描述/eyebrow/action） | `@trada/ui/surfaces` `Page`（+ 显示规则 prop） | 是 | 用 `showTitle`/`description` 显式声明 |
| AppShell（侧栏+移动菜单+布局栅格） | 新增 `@trada/ui/appShell`（或等价共享壳层） | 是 | 导航项/分组结构按应用（仍走同一壳层组件） |
| 侧栏/导航 CSS（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header`） | `@trada/ui/styles/shell.css` | 是 | 仅布局位置微调（如 `margin-top:auto`） |
| Modal/Drawer | `@trada/ui/surfaces` `Modal` | 是 | 业务专用抽屉（如 Seal PDF 工作区）保留 |
| 状态（Empty/Loading/Error/Success/无权限） | 新增共享状态组件（`@trada/ui` 状态族） | 是 | 业务专用空态文案按页面 |
| 权限表达（显隐/禁用/说明） | 新增共享 `PermissionGate` + 统一「无权限说明」 | 是 | 具体角色判断逻辑按应用 |
| 表单基元 | `@trada/ui/form` + `@trada/ui/controls` | 是 | 业务字段组件（ArrivalDateField 等）按应用，但底层用共享基元 |
| 按钮/IconButton | `@trada/ui/controls` | 是（已达成） | — |
| 表格 | 见 §4（待定标准） | 部分 | Stoka `TableSystem`/覆盖率组件保留 |

## 3. 页头显示规则（直接回应 Goal B）

- 默认：内部运营工具紧凑优先，页头标题渲染为 `sr-only`（保留可访问性），不展示装饰性描述。这与用户对 Stoka「移除冗余 page chrome」的产品意图一致，**并对所有应用一致生效**。
- 业务例外：确需可见标题/描述的页面用显式 prop（`showTitle` / 传入 `description`）声明，并在本文件「例外登记」登记。
- 落地：以 `@trada/ui/surfaces` `Page` 为唯一实现；**删除 Stoka 本地 `Page` 覆盖**（`components/Primitives.ts`），把显示规则上移到共享组件；FormDesk/Seal/Platform 的内联 `workspace-header`/`<h1>` 迁移到共享 `Page`。

### 例外登记（exceptions）
> 新增可见页头标题/描述的页面在此登记（含理由）。

| 页面 | 显式声明 | 理由 |
|---|---|---|
| PassAuth / 我的账号 | `showTitle` + `description` | 三页是 PassAuth 工作区首屏和管理员工具入口；需要在同一壳层中清楚区分账号概览、管理和调试上下文，同时保持紧凑页头。 |
| PassAuth / 权限管理 | `showTitle` + `description` | 三页是 PassAuth 工作区首屏和管理员工具入口；权限管理承载账号表格、模块访问和业务权限转发，首行需要明确当前上下文和主要操作。 |
| PassAuth / 权限调试 | `showTitle` + `description` | 三页是 PassAuth 工作区首屏和管理员工具入口；调试视角具有临时模拟语义，需要显式标题和简短边界说明避免误用。 |

## 4. 表格统一的取舍

- 现状：Stoka 有成熟的 `TableSystem`/`DataTable`（业务专用，富筛选/排序/状态色）；Platform 用裸 `<table>`；FormDesk 手写 `data-table`。
- 策略：**不强行把 Stoka `TableSystem` 上移**（业务耦合高，风险大）。改为：
  - 简单只读表（Platform 账号表、FormDesk 资料表）统一一套共享 `.data-table` 基础样式（上移到 `@trada/ui/styles`），消除各自重复 CSS。
  - 复杂业务表保留各应用实现，但禁止页面层手写筛选浮层/批量条（沿用设计系统 doc:187-191 已有约定）。
  - 是否上移 `TableSystem` 列为后续评估项，不在本轮强制。

## 5. 必须统一 / 允许业务例外（清单）

**必须统一（交 Codex）**：页头 SoT + 4 应用迁移；AppShell + 壳层 CSS 上移；Modal 统一；共享状态组件 + 补齐 empty/error；PermissionGate + 无权限说明；表单基元统一（移除 FormDesk 重复包装、Platform/Seal 裸控件）。

**允许业务例外（保留）**：各应用导航项与分组、业务字段/业务表单逻辑、Stoka `TableSystem`/覆盖率组件、Seal PDF 工作区与盖章交互、各应用品牌名与短动作副标题（经统一组件接收 props）。

## 6. 新应用如何继承

新应用按 [trada-ui-design-system.md](trada-ui-design-system.md) 的「新软件接入规则」落地，且**默认从 `@trada/ui` 取用 AppShell / Page / Modal / 状态 / 权限 / 表单 / 控件**，不得复制壳层 JSX 或同名 CSS。业务例外用显式 prop + 本文件登记。

## 7. Review / Regression Checklist（防回归）

**PR Review Checklist（UI）**：
- [ ] 涉及页头/标题/描述/AppShell/侧栏/移动菜单/Modal/状态/权限 的改动，是否检查了全部 4 个应用并保持一致？
- [ ] 是否新增了页面层手写的 `workspace-header`/`.sidebar`/`.nav-item`/`primary-button`/`form-grid` 等壳层或控件 class？（应改用共享组件）
- [ ] 业务例外是否用显式 prop 声明并在策略文档登记？
- [ ] 是否新增了与 `@trada/ui` 重名的本地组件或 CSS？

**Regression Checklist（UI）**：
- [ ] 跨应用页头一致性测试通过（默认紧凑，标题 `sr-only`）。
- [ ] 护栏测试：`frontend/apps/*/src` 内不新增手写壳层/页头 class（boundary/lint 或快照断言）。
- [ ] 四应用 build + 各自 `test:run` 通过。

## 8. 实施顺序（先低风险高价值，逐步深入）

1. ✅ **页头 SoT 统一 + 4 应用迁移**（CX2 `5190c17a`）。
2. ✅ 壳层 CSS 上移（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header` → 共享 `shell.css`，CX3 `efd46d92`）。
3. ✅ Modal 统一（FormDesk/Seal/Platform 迁移到共享 `Modal`，CX4 `c65e6efa`）。
4. ✅ 共享状态组件 + 补齐 empty/error（CX7a `4f1ca249`）。
5. ✅ PermissionGate + 无权限说明统一（CX7a `4f1ca249`）。
6. ✅ 表单基元统一第一阶段完成（Stoka 已用 `@trada/ui/form`；FormDesk 本地 `TextField`/`SelectField` 包装已迁到共享基元；Platform/Seal 与业务专用表单面按 D3 deferred list 后续处理）。
7. ✅ AppShell 组件抽取完成（Phase 6/E：Seal、FormDesk、Stoka 已迁移；Platform/PassAuth 是下方登记的 review-approved exception，**不迁移**）。

> 每一步都是独立任务，逐步验证后合并；**不一次性把高风险大重构盲推到生产**。AppShell（§8.7）已按「设计共享 API → 只读 review → 逐应用迁移 + 逐应用 commit/deploy/smoke」完成 Seal/FormDesk/Stoka 迁移；Platform/PassAuth 例外见下方登记。

### AppShell 采用与例外登记

共享 `AppShell`（`@trada/ui/shell`）抽取完成（Phase 6/E）。**Seal、FormDesk、Stoka 已迁移**：各自渲染 `<AppShell>`，导航/页脚/移动菜单/内容作 slot 透传，历史差异经 props 保留（`collapsedModifier`/`mainClassName`/`brandRowClassName`/`brandHiddenWhenCollapsed`/`collapseLabel`/`expandLabel`/`mobile.light`/`sidebarLabel`）。

**例外（review-approved defer）**：
- **Platform / PassAuth**：保留自有 `passauth-layout`/`passauth-sidebar`/`passauth-main` 壳层，暂不迁移 `AppShell`。理由：auth 关键面，壳层 CSS 全 `passauth-*`、无 `.app-shell` 栅格、含多套整页状态；行为等价迁移需替换类钩子（视觉回归风险）或加宽 single-consumer override（膨胀且共享零 CSS）。经独立 read-only review 批准。翻转条件：Platform 壳层 CSS 对齐共享 token/类、或出现多消费者 `classNames` API + 视觉回归覆盖、或产品接受 Platform chrome 视觉变化。（记录日期 2026-06-30；详见 [FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md) E.3c。）

### z-index 阶梯（不可破坏，CX10 锁定）

唯一阶梯定义在 `@trada/ui/styles/foundation.css`：`--trada-z-modal: 1000`、`--trada-z-popover: 2147483000`；mobile header 为 `120`（`shell.css`）。**`mobile-header(120) < modal(1000) < popover(2147483000)`**——modal 必须盖住移动页头，modal 内 dropdown/popover 必须盖住 modal。`.modal-backdrop` 必须用 `var(--trada-z-modal)`，禁止硬编码。护栏：`ui-unification-guards.test.mjs`。
