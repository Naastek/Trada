# Trada UI 审计报告（B 端产品视角）

> 归属：UI 治理 / Goal A
> 状态：审计完成，统一化动作交付 Codex 实施
> 最后更新：2026-06-30
> 配套：[STOKA_HEADER_DESCRIPTION_RCA.md](STOKA_HEADER_DESCRIPTION_RCA.md)（页头 RCA）、[UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md)（统一化策略）

> 历史审计说明：本文矩阵与 F1–F7 保留 2026-06-30 的起点证据，其中 `ThemeChoiceGroup` 和多主题逻辑已退役；当前所有应用只使用共享松石绿 token，现行规范以 `trada-ui-design-system.md` 为准。

审计对象：`frontend/apps/{platform,formdesk,stoka,seal}`，共享层 `frontend/packages/ui`（`@trada/ui`）。标准：内部 B 端运营工具——紧凑、表格优先、状态完整、权限清晰、可一致扩展到新应用。

> **收敛状态（2026-06-30 更新）**：本报告记录的是统一化前的分叉现状。下列「必须统一」项已落地并上线（分支 `codex/trada-deep-optimization-deploy`）：页头单一来源（CX2）、壳层 CSS 上移（CX3）、简单 Modal 统一（CX4）、共享状态组件 + PermissionGate（CX7a）、Stoka 补货队列处置入口（CX7b）、回归护栏（CX8）、Modal z-index 阶梯（CX10）。**仍待办**：表单基元统一（formdesk/platform/seal 裸控件，部分完成）与共享 AppShell 容器抽取（F1，最高风险，逐应用推进）。详见 [UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md) §8 与 [FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md)。因此下文矩阵/发现（F1–F7、十维度矩阵）描述的是**起点**，Modal/状态/权限/页头/壳层 CSS 维度现已收敛。

## 0. 核心结论（一句话）

**`@trada/ui` 提供了一整套共享基元，但只有 Stoka 真正全面采用；FormDesk / Seal / PassAuth(platform) 大量手写壳层、页头、弹窗、表格、状态和权限 UI。** 唯一全应用一致的维度是按钮（`@trada/ui/controls`）。页头不同步（Goal B）只是这个系统性「采用率不均」问题的一个切面。

## 1. B 端产品判断（Reasonable / Unreasonable / Unify / Business-Specific）

### Reasonable UI（合理，保留）
- 按钮/图标按钮统一走 `@trada/ui/controls`（4 应用一致）。
- Stoka 工作台首屏直接进入业务驾驶舱、表格优先、下钻抽屉、覆盖率状态色板——符合 B 端密度与「可执行结论优先」。
- Stoka 导航 config + 角色过滤（`navGroups` + `canAccessNavItem`），是四个应用里唯一权限感知的导航，应作为范式。
- 各应用导航项、业务表单字段、Stoka `TableSystem`/覆盖率组件、Seal PDF 工作区——业务差异合理，保留。

### Unreasonable UI（不合理，需改）
- 同一种壳层（侧栏 + 移动顶栏 + 布局栅格）被四个应用各写一遍 React + CSS（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header` 在 4 个文件各有一份）。
- 页头标题/描述四份分叉实现（详见 RCA）。
- 共享 `Modal` 只有 Stoka 用（15 处），FormDesk/Seal/Platform 完全不引用、各自手写 dialog div。
- 状态表达不完整：只有 Platform 有 empty+loading+error 全套；FormDesk/Seal 缺独立 empty/部分状态组件，且无共享状态组件。
- 权限 UI 各写各的（`isPlatformAdmin` / `isGuestUser` / 角色比较散落），无共享权限门组件或统一「无权限说明」表达。
- 表单基元采用不均：Stoka 一致用 `@trada/ui/form`；FormDesk 重复造 `TextField/SelectField` 包装；Platform/Seal 直接裸 `<input>/<select>/<textarea>`。

### Should Be Unified（必须统一，交 Codex）
1. AppShell（侧栏 + 移动菜单 + 布局栅格）→ 共享组件。
2. 页头（标题/描述/eyebrow/action + 显示规则）→ 单一共享组件（见 RCA）。
3. 壳层 CSS（`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header`）→ 上移共享样式。
4. Modal/Drawer → 强制用 `@trada/ui/surfaces` Modal。
5. 状态组件（Empty/Loading/Error/Success/无权限）→ 共享 `@trada/ui` 状态组件。
6. 权限 UI → 共享 `PermissionGate` / 统一「无权限说明」表达。
7. 表单基元 → 全应用统一用 `@trada/ui/form`，移除各应用重复包装。

### Should Remain Business-Specific（保留业务差异）
- 各应用导航项与分组、业务字段与业务表单逻辑、Stoka `TableSystem`/覆盖率组件、Seal PDF 工作区与盖章交互、各应用 eyebrow/品牌副标题（语义不同，可保留但应通过统一组件接收 props，而非各写 JSX）。

## 2. 十维度一致性矩阵

> 证据为审计 agent + 总控 Claude 复核（标注 ✔已复核）。`@trada/ui/surfaces` 经核：Stoka 通过 `components/Primitives.ts` re-export 后大量使用 Page/Modal。

| # | 维度 | platform | formdesk | stoka | seal | 结论 |
|---|---|---|---|---|---|---|
| 1 | AppShell/侧栏 | 手写 `passauth-sidebar`（App.tsx:100） | 手写 `sidebar`（App.tsx:952） | 手写 `sidebar`（App.tsx:575） | 手写 `sidebar`（App.tsx:1298） | Divergent，应统一 |
| 2 | 导航/Tabs | 内联条件 JSX | config 但无角色过滤 | **config + 角色过滤**（navigation.ts） | 静态数组 `SEAL_NAV_ITEMS` | Divergent，Stoka 为范式 |
| 3 | 表格 | 裸 `<table>`（AccountTable.tsx:84） | 手写 `data-table` | **`TableSystem`**（业务专用） | 无表格 | Divergent，需定标准 |
| 4 | 表单/输入 | 裸 `<input>/<select>` | 重复造 Field 包装 | **`@trada/ui/form` 一致** | 裸 `<textarea>` | Divergent，Stoka 为范式 |
| 5 | Modal/Drawer | 手写 dialog | 手写 dialog（不引用 Modal）✔已复核 | **共享 `Modal` ×15**✔已复核 | 手写 side panel | Divergent，应统一 |
| 6 | Empty/Loading/Error/Success | empty+loading+error 较全 | 缺独立 empty | 仅 loading 较全 | loading + pdf-empty | Divergent，无共享组件 |
| 7 | 权限 UI | `isPlatformAdmin` 条件 + 概览网格 | `isGuestUser`/`isReadOnly` | 角色 helper + prop | `isPlatformAdmin` | Divergent，应抽象 |
| 8 | 按钮/IconButton | `@trada/ui/controls` | `@trada/ui/controls` | `@trada/ui/controls` | `@trada/ui/controls` | **Consistent（唯一）** |
| 9 | 硬编码文案/装饰副标题 | eyebrow+header-copy 较多 | `Document Desk` 营销味 | `供应链调度` | `用印归档` | 业务可保留，但应经统一组件 |
| 10 | 主题/Token/CSS | 本地 `.sidebar` 等（styles.css）✔ | 本地（App.css）✔ | 本地（trada-redesign.css）✔ | 本地（App.css）✔ | Divergent，壳层 CSS 4 份重复 |

## 3. 关键发现（按优先级）

- **F1（高）AppShell 无共享组件**：4 份侧栏/移动菜单 React + CSS 重复；折叠/AppSwitch/主题逻辑虽各自调用了共享子组件（`AppSwitchMenu`/`SidebarCollapseButton`/`ThemeChoiceGroup`），但外层壳层布局未统一。改一处壳层需改四处。
- **F2（高）页头无单一来源**：见 RCA。四份实现，Stoka 改动无法同步。
- **F3（高）壳层 CSS 重复**：`.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header` 在 platform/styles.css、formdesk/App.css、stoka/trada-redesign.css、seal/App.css 各一份，主题 token 也有应用级散落。
- **F4（中）共享 Modal 采用率 1/4**：Stoka 用 15 处；FormDesk/Seal/Platform 不引用、手写 dialog（✔已复核，纠正 agent「FormDesk 引用未用」的口径——实为完全不引用）。
- **F5（中）状态组件缺失且不一致**：无共享 Empty/Loading/Error/Success；FormDesk/Seal 缺独立空状态。违反设计系统「加载/空/错误/危险确认必须有明确状态组件」（doc:268/305）。
- **F6（中）权限 UI 未抽象**：四套各自的角色判断与「无权限说明」表达，易漂移、难审计。
- **F7（中）表单基元采用不均**：Stoka 一致；FormDesk 重复造包装；Platform/Seal 裸控件，绕过 `@trada/ui/form`（违反 doc:211「页面层不手写控件 class」）。

## 4. 与设计系统文档的偏差（doc drift）

- `docs/ui/trada-ui-design-system.md:196` 仅写「FormDesk 和 Stoka 共用同一份实现」——未把 Seal/Platform 纳入共享组件强制范围，事实上它们正是最大的手写来源。
- doc:204 把 `Page` 声明为 workspace 头部来源，但未规定「全应用必须消费 + 标题/描述显示规则」（Goal B 根因）。
- doc:268/305 要求完整状态组件，但无共享实现，落地靠各应用自觉（F5）。
- doc:211 要求不手写控件 class，Platform/Seal 实际违反（F7）。
- doc:297 仍写 `apps/<app-name>/`（旧路径），应为 `frontend/apps/` + `backend/apps/`。

→ 这些偏差将在 [UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md) 和设计系统文档更新中补成可执行硬规则与护栏测试。

## 5. 交付 Codex 的统一化任务（摘要，详见 CODEX 任务包）

| 任务 | 范围 | 优先级 |
|---|---|---|
| 共享 AppShell + 壳层 CSS 上移 | 4 应用 | 高 |
| 页头单一来源 + 迁移 4 应用 | 4 应用 | 高 |
| Modal 统一（FormDesk/Seal/Platform 迁移到共享 Modal） | 3 应用 | 中 |
| 共享状态组件 + 补齐 empty/error | 4 应用 | 中 |
| 权限 UI 抽象（PermissionGate / 无权限说明） | 4 应用 | 中 |
| 表单基元统一（移除重复包装/裸控件） | formdesk/platform/seal | 中 |
| 护栏测试：禁止新增手写壳层/页头 class | 根目录 boundary/lint | 中 |
