# Shared AppShell Extraction — Design, Audit & Pilot Plan

> 归属：UI 治理 / Phase 6 - E（最高风险）
> 最后更新：2026-06-30
> 关联：[UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md) §8.7、[UI_AUDIT_REPORT.md](UI_AUDIT_REPORT.md) F1、[FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md)
> 策略：pilot-first（用户 2026-06-30 决定）。设计 → 只读 review → 先迁风险最低应用 → 部署+验证 → 逐个推其余。

## 1. 四应用壳层审计（证据）

| 应用 | App.tsx 行数 | app-shell 包裹类 | 侧栏类 | 桌面导航结构 | 移动菜单 | 与共享壳层对齐度 |
|---|---|---|---|---|---|---|
| platform | 566 | （无 app-shell div，aside 为 `passauth-sidebar`） | `passauth-sidebar` / `passauth-*` | 内联条件 nav-item | `passauth-mobile-header` | **最低**（自有 passauth-* 类） |
| formdesk | 4157 | `app-shell [--sidebar-collapsed]` | `.sidebar` | **双 nav**（主导航 + 账号导航） | `.mobile-header` | 高 |
| seal | 2010 | `app-shell [--sidebar-collapsed]` | `.sidebar` | 单 flat nav（`SEAL_NAV_ITEMS`） | `.mobile-header` | 高，结构最简单 |
| stoka | 716 | `app-shell [--collapsed]`（**类名分叉**） | `.sidebar` | **nav-group + 角色过滤**（范式） | `.mobile-header` | 高，但 nav 最复杂、collapsed 类分叉 |

共同骨架（formdesk/seal/stoka 已用 CX3 共享类）：
```
<div class="app-shell [--sidebar-collapsed]">
  <header class="mobile-header"> brand + 菜单切换 + (mobile-menu: nav items + AppSwitch + logout) </header>
  <aside class="sidebar">
    <div class="sidebar-top"><div class="brand-block">{brand}</div><SidebarCollapseButton/></div>
    <nav .../> ...               // ← 各应用差异：flat / groups / 主+账号
    <AppSwitchMenu/>
    <div class="sidebar-footer"> 用户信息 + logout </div>
  </aside>
  <main class="main-content">{Page + content}</main>
</div>
```

## 2. 设计：slot-based 共享 `AppShell`

差异集中在 **nav 结构、移动菜单内容、footer 用户信息显示**——这些是业务/导航模型差异，**不应**塞进共享组件。因此共享 `AppShell` 只统一**不变的 chrome 骨架**，把可变部分作为 slot 透传。这样每个应用迁移近似 identity，保留各自 nav/footer/mobile-menu 原样，风险最低。

提议导出（加到 `frontend/packages/ui/src/shell.tsx`，经 `@trada/ui/shell`）：

```tsx
export function AppShell({
  collapsed,
  onToggleCollapsed,
  brand,              // { title: ReactNode; subtitle?: ReactNode }  → brand-block
  nav,                // ReactNode：应用渲染自己的桌面 nav（flat/groups/主+账号），原样保留
  appSwitchOptions,   // AppSwitchMenu 的 options
  footer,             // ReactNode：应用自己的用户信息 + logout（session 显示各异）
  mobile,             // { brandSubtitle: ReactNode; menuOpen: boolean; onToggleMenu: () => void; menu: ReactNode }
  collapsedModifier = 'app-shell--sidebar-collapsed', // Stoka 可传 'app-shell--collapsed' 保留历史 CSS 钩子
  children,           // <main> 内容（Page + 业务）
}: AppShellProps)
```

渲染骨架 = §1 的共同结构；内部复用已共享的 `SidebarCollapseButton` + `AppSwitchMenu`。**不接收**：业务逻辑、路由逻辑、权限判断、API 调用——全部留在应用层（nav/footer/children slot 内）。

### 约束（硬）
- AppShell 只接收：brand / app title、nav slot、active route（由 nav slot 自持）、user/session info（footer slot）、role/customer context（footer/nav slot 内）、app switcher config、children、可选 actions（经 Page）、mobile menu config、logout/session actions（slot 内回调）。
- 禁止：把业务逻辑塞进 AppShell、改路由、改权限判断、改 API、删业务入口、一次性迁 4 应用、改 backend。

## 3. Pilot 选择：**Seal**

理由：单 flat nav（API 的 nav slot 最简单用例）；已用共享壳层类（视觉 diff 最小）；壳层区块（`App.tsx` 334–382 MobileHeader + 1296–1339 app-shell/aside）边界清晰，**与高风险 PdfWorkspace 完全解耦**（迁移不碰 `PdfWorkspace.tsx`、不碰盖章/上传/PDF 预览）。

不选：stoka（范式 + nav-group + `--collapsed` 类分叉，留最后或作模板）；formdesk（4157 行、双 nav，最复杂）；platform（passauth-* 类分叉，需 className 逃生舱，留最后）。

## 4. 逐应用迁移计划（每个 = 独立 wave：gate → commit → deploy → smoke）

1. **Seal（pilot）**：抽取 `AppShell` 到 `@trada/ui/shell`；seal `App.tsx` 用 `<AppShell>` 包裹，nav/footer/mobile-menu 作 slot 透传；保持视觉/行为 identity。验证后部署 + smoke。
2. **FormDesk**：双 nav 放进 nav slot（`<nav main/><nav account/>`）。
3. **Stoka**：nav-group + 角色过滤放进 nav slot；实施时**有意保留**历史 `app-shell--collapsed` 修饰类，经 `collapsedModifier="app-shell--collapsed"` 传给共享 `AppShell`，不把 Stoka CSS 迁到 `app-shell--sidebar-collapsed`。理由：Stoka 折叠态 CSS 已围绕该类名建立，保留可避免一次性 CSS 重写和视觉回归。
4. **Platform**：最后；passauth-* 类需 className 逃生舱或并入共享 `.sidebar`（视觉风险评估后再定）。

每应用迁移后必检：desktop sidebar / mobile header+menu / active nav state / app switcher / logout+session actions / permission+customer display / content scroll area / responsive / tests+build+smoke。

## 5. 只读 API Review（自审，迁移前 gate）

- ✅ slot-based，不下沉业务/路由/权限/API；可删除点为零。
- ✅ 复用已验证的 `SidebarCollapseButton`/`AppSwitchMenu`，不新造重复逻辑。
- ✅ 保留各应用 nav/footer/mobile-menu 原样 → 行为 identity，blast radius 最小。
- ✅ stoka `--collapsed` 类分叉：最终实现确认保留，而非统一改名。`frontend/apps/stoka/src/App.tsx` 通过 `collapsedModifier="app-shell--collapsed"` 使用共享 `AppShell`，同时保留 Stoka 既有 CSS 钩子，降低视觉回归风险。
- ⚠️ platform passauth-* 类：需逃生舱，单独评估视觉回归，放最后。
- ⚠️ 新增护栏：迁移后应加「应用层不再手写 `app-shell`+`aside.sidebar` 骨架，改用共享 `AppShell`」的 usage guard（Phase F）。

## 6. Rollback
每应用迁移是独立 commit==部署；如 smoke 异常，revert 该 commit 重新部署即回滚到上一应用壳层实现。AppShell 组件改动与应用迁移可分 commit，降低 blast radius。
