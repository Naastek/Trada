# Stoka 左上角标题/描述未同步 RCA

> 归属：UI 治理 / Goal B
> 状态：根因已锁定（代码证据充分），修复方案待 Codex 实施
> 最后更新：2026-06-29

本报告回答一个具体问题：

> Stoka 左上角的标题和描述去掉后，为什么 FormDesk、Seal、PassAuth（platform）没有同步去掉？

结论先行：**Trada 没有「页面头部（标题 + 描述）」的单一真实来源。四个应用各自实现了自己的页头。Stoka 的「去标题/去描述」改动只发生在 Stoka 私有的 `Page` 包装器里，其它三个应用根本不经过这条代码路径，所以不可能被同步。** 设计系统文档声称 `@trada/ui/surfaces` 的 `Page` 是 workspace 头部来源，但这条约定只有 Stoka 部分遵守，且 Stoka 还用本地组件把它覆盖（shadow）掉了。

---

## Symptom（现象）

- Stoka 的工作台/各页面左上角不再显示大标题（`<h1>`）和描述段落。
- FormDesk、Seal、PassAuth 仍然显示各自的左上角标题（例如 FormDesk「制单台」、Seal「工作台/草稿箱/…」、PassAuth「我的账号/权限管理」）。
- 视觉上四个应用的页头不一致，给人「只改了 Stoka，没改其它应用」的印象。

## Expected Behavior（期望行为）

- 「是否展示页头标题/描述」应该由一个统一的来源决定（共享组件 + 显式规则）。
- 当产品决定「业务工作台默认不展示装饰性大标题/描述」时，这条规则应当对所有同类内部运营应用一致生效，除非某个应用显式声明业务例外。

## Actual Behavior（实际行为）

- 只有 Stoka 的页头被改。其它三个应用的页头是各自独立硬编码的 JSX + 各自的 CSS，与 Stoka 的改动没有任何共享代码路径。

## Affected Apps（受影响应用）

| App | 页头实现方式 | 是否受 Stoka 改动影响 |
|---|---|---|
| Stoka | 本地 `Page` 包装器（`components/Primitives.ts`），覆盖共享 `@trada/ui/surfaces` 的 `Page` | 是（改动就在这里） |
| FormDesk | `App.tsx` 内联 `<div className="workspace-header"><h1>制单台</h1></div>`（4 处）+ 本地 `App.css` 的 `.workspace-header` | 否 |
| Seal | `App.tsx` 内联 `<header className="workspace-header"><h1>…` + 本地 `App.css` | 否 |
| PassAuth (platform) | 各路由内联 `<h1>`（`App.tsx`、`routes/IdManager.tsx`、`routes/PermissionDebug.tsx`、`routes/Login.tsx`），多数连 `workspace-header` 容器都没有 | 否 |

## Affected Components（涉及组件）

- 共享：`trada/design-system/src/surfaces.tsx` 的 `Page`（声称是 workspace 头部来源，渲染 `<h1>{title}</h1>` + 可选 description）。
- Stoka：`frontend/apps/stoka/src/components/Primitives.ts` 的本地 `Page`（覆盖共享 `Page`）。
- FormDesk：`frontend/apps/formdesk/src/App.tsx` 内联页头 + `frontend/apps/formdesk/src/App.css`。
- Seal：`frontend/apps/seal/src/App.tsx` 内联页头 + `frontend/apps/seal/src/App.css`。
- Platform：`frontend/apps/platform/src/App.tsx`、`routes/*.tsx` 内联 `<h1>`。

## Source of Truth（真实来源现状）

文档与代码不一致：

- 设计系统文档 `trada/docs/ui/trada-ui-design-system.md:204` 写：「`@trada/ui/surfaces`：`Page`（workspace 头部）」——把共享 `Page` 声明为 workspace 头部来源。
- 实际只有 Stoka 走 `@trada/ui/surfaces`（再 import 计数验证：只有 Stoka 引用 surfaces 的 `Page`，且引用的是 Stoka 本地覆盖版）。
- FormDesk / Seal / Platform 完全不 import `@trada/ui/surfaces`，自己硬编码页头。

即：**声明的 source of truth（共享 `Page`）只有 1/4 应用采用，且采用者还本地覆盖了它。真正的 source of truth 是「4 份各自为政的实现」。**

## Root Cause（根因）

1. **没有跨应用统一的页头组件契约。** 共享 `@trada/ui/surfaces` 的 `Page` 存在，但没有被强制为所有应用唯一入口；FormDesk/Seal/Platform 走的是内联 JSX + 各自 CSS 的历史实现，从未迁移到共享组件。
2. **Stoka 用「本地覆盖」而非「改共享组件」来实现去 chrome。** `frontend/apps/stoka/src/components/Primitives.ts` 第 8 行 `export * from '@trada/ui/surfaces'` 重新导出了共享 `Page`，但第 10 行又定义了一个本地 `Page`（本地声明优先于 `export *`），把共享版覆盖掉。Stoka 各页面 `import { Page } from '../../components/Primitives'`，拿到的是本地覆盖版。
   - 本地 `Page` 默认 `showTitle = false`：标题渲染成 `<h1 className="sr-only">`（视觉隐藏，仅供读屏），description 在 `showTitle=false` 时直接丢弃。这就是「标题和描述被去掉」的真正落点。
3. **设计系统文档没有规定「标题/描述显示规则」这条产品决策的归属和默认值**，也没有强制所有应用消费同一个组件，导致每个应用都能各自决定页头长什么样。

一句话：**改动落在 Stoka 私有的覆盖组件里，而页头本身是 4 份分叉实现，结构上不存在能让改动同步出去的共享路径。**

## Why Previous Change Missed It（为什么上一次改动漏掉了其它应用）

- 提交 `e83f9ba5 fix(stoka): remove redundant page chrome, one-row workbench tabs, reorder 仓库产品池` 的 scope 显式限定为 stoka（commit message 与改动文件全部在 `frontend/apps/stoka/`）。
- 该提交的 diff 显示：本地 `Page` 包装器是这次新增的（`+` 行），采用「在 Stoka 内部 shadow 共享组件」这条阻力最小的路径，而不是改共享 `Page` 或建立跨应用规则。
- 没有跨应用页头抽象、没有「改统一 UI 必须检查所有 apps」的 review checklist、没有跨应用页头一致性测试，因此漏掉 FormDesk/Seal/Platform 不会被任何门禁拦下。

## Evidence（证据）

- `trada/design-system/src/surfaces.tsx:10-36` —— 共享 `Page` 渲染 `<h1>{title}</h1>` + `{description ? <p className="workspace-header__description">…}`。
- `frontend/apps/stoka/src/components/Primitives.ts:8` `export * from '@trada/ui/surfaces'`，`:10-55` 本地 `Page`（`showTitle=false` 时 `<h1 className="sr-only">`，丢弃 description），覆盖共享版。
- `frontend/apps/stoka/src/pages/**/*.tsx` —— 一律 `import { …, Page, … } from '../../components/Primitives'`（拿到本地覆盖版）。
- `git show e83f9ba5 -- frontend/apps/stoka/src/components/Primitives.ts` —— 本地 `Page` 为该提交新增。
- `frontend/apps/formdesk/src/App.tsx:2179` `<div className="workspace-header"><div><h1>制单台</h1>` —— FormDesk 内联硬编码页头；`App.css:174/796` 自带 `.workspace-header` 样式。
- `frontend/apps/seal/src/App.tsx:1330` `<header className="workspace-header"><h1>…` —— Seal 内联硬编码页头；`App.css:197` 自带样式。
- `frontend/apps/platform/src/App.tsx:229/287/538`、`routes/IdManager.tsx:689`、`routes/PermissionDebug.tsx:229` —— Platform 各路由内联 `<h1>`，多数无 `workspace-header` 容器。
- `trada/docs/ui/trada-ui-design-system.md:204` —— 文档声明 `Page` 为 workspace 头部来源（与实际 1/4 采用率不符）。
- import 计数：`grep -rln "from '@trada/ui/surfaces'"` 仅命中 Stoka；FormDesk/Seal/Platform 为 0。

## Required Fix（必要修复，交付 Codex 实施）

1. **确立唯一页头来源**：以 `@trada/ui/surfaces` 的 `Page`（或一个明确命名的 `PageHeader`/`WorkspaceHeader`）为所有应用唯一页头组件，定义一组清晰 props：`title`、`description?`、`eyebrow?`、`action?`、`showTitle?`（或反向 `hideTitle?`），并在共享组件层实现「标题/描述显示规则」的默认值。
2. **把显示规则上移到共享层**：当前 Stoka 把「默认隐藏标题/描述」做在本地覆盖里。应改为：共享组件提供统一默认（产品决策），Stoka 不再 shadow 共享 `Page`（删除 `Primitives.ts` 里的本地 `Page`，改为透传 props）。
3. **迁移其它三个应用**：FormDesk、Seal、Platform 的内联 `workspace-header` / `<h1>` 改为消费共享页头组件，删除各自 `App.css` 中重复的 `.workspace-header` 规则（迁移到共享样式）。
4. **业务例外显式化**：若某应用确需展示标题/描述（如 PassAuth 账号中心可能需要可见标题），用显式 prop（`showTitle`）声明，而不是各写各的 JSX。

## Required Tests（必要测试）

- 跨应用页头一致性测试：断言四个应用的页头都来自共享组件，默认显示规则一致。
- Stoka 回归测试：页头标题为 `sr-only`（保留可访问性）、无可见 `<h1>`/描述（除非显式 `showTitle`）。
- FormDesk/Seal/Platform 迁移后回归：页头由共享组件渲染，原有 action/导出按钮等行为不变。
- 防止再分叉的护栏测试/lint：禁止在 `apps/*/src` 内联新增 `className="workspace-header"` 的硬编码页头（boundary/lint 规则或快照断言）。

## Regression Prevention（防回归）

- **设计系统文档新增硬规则**：页头标题/描述只有一个 source of truth（共享 `Page`/`PageHeader`），禁止应用内联实现；业务例外必须用显式 prop 声明并在文档登记。
- **PR Review Checklist 新增**：凡涉及页头/标题/描述/AppShell/PageHeader 的改动，必须检查全部 4 个应用是否一致，并说明是否需要同步。
- **Regression Checklist 新增**：「统一 UI 组件」改动必须跑跨应用一致性测试。
- 文档需修正 `trada/docs/ui/trada-ui-design-system.md:204` 的描述，使「声明的 source of truth」与「实际强制的 source of truth」一致。
