# Post-CX UI Verification（CX2–CX10 上线后核验）

> 归属：UI 治理 / Phase 6 - B
> 最后更新：2026-06-30
> 方法：代码级核验（source + 通过的回归护栏）为主，辅以构建产物核验。**纯像素级运行时验收（真实登录态下的 4 应用渲染/交互）需人工，见 §4 人工验收清单。**
> 关联：[FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md)、[UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md)

## 0. 结论

CX2–CX10 的核心不变量在代码级与自动护栏层面**全部成立**，基线 `lint:web`/`test:web`/`build:web` 全绿。未发现 blocker。少量纯运行时视觉/交互项（移动端 modal 覆盖、modal 内 popover 叠放）已被 z-index 护栏与 token 锁定，但仍建议人工在真机/浏览器抽验一次（§4）。

## 1. 自动护栏已锁定的项（`frontend/packages/ui/test/ui-unification-guards.test.mjs` 通过）

| 不变量 | 护栏断言 | 状态 |
|---|---|---|
| 应用层不得 shadow 共享 `Page` | 扫描 `frontend/apps/*/src` 禁止本地 `Page` 定义 | ✅ 通过 |
| 壳层选择器归共享 `shell.css` | `.brand-block`/`.mobile-header`/`.sidebar-footer`/`.app-shell--sidebar-collapsed` 仅共享定义（白名单少量旧定义） | ✅ 通过 |
| 迁移弹窗类只挂共享 `Modal` | `unrecognized-info-dialog`/`draft-leave-dialog`/`role-label-dialog`/`create-account-dialog` 只允许出现在 `<Modal>` | ✅ 通过 |
| z-index 阶梯 | `--trada-z-modal(1000)` > mobile-header(120) 且 < `--trada-z-popover(2147483000)`；`.modal-backdrop` 用 token 而非硬编码 | ✅ 通过 |
| 页头一致性 | `page-header-consistency.test.mjs` | ✅ 通过 |
| 共享状态组件 | `states.test.mjs`（Loading/Empty/Error/Success/PermissionGate） | ✅ 通过 |

## 2. 各 CX 项代码级核验

- **CX2 页头单一来源**：四应用页头走 `@trada/ui/surfaces` `Page`；护栏禁止本地 `Page` 覆盖与内联 `workspace-header`，通过。
- **CX3 壳层 CSS 上移**：`@trada/ui/styles/shell.css` 拥有壳层选择器；应用 CSS 仅保留白名单内旧定义（seal `App.css` 的 `.brand-block`/`.sidebar-footer`、stoka `trada-redesign.css` 的 `.mobile-header`/`.sidebar-footer`），护栏通过。
- **CX4 Modal 统一**：
  - Platform：`create-account-dialog`、`role-label-dialog` 走共享 `Modal`（`App.tsx`）。
  - FormDesk：`unrecognized-info-dialog` 走共享 `Modal`；`components/DocumentPreview.tsx` **保持自研**（未误迁移）。
  - Seal：`draft-leave-dialog` 走共享 `Modal`；`components/PdfWorkspace.tsx` **保持自研**（高风险 PDF 工作区未迁移，仅复用共享 `EmptyState`）。
- **CX7a 共享状态 + PermissionGate**：`@trada/ui/states` 导出 5 组件；FormDesk/Seal `App.tsx` 采用 `EmptyState`/`LoadingState`，Stoka 采用 `ErrorState` + `PermissionGate`（`SystemSettingsPage`、`ResultPage`）。
- **CX7b Stoka 补货队列 owner/status**：`shortageWorklist.ts` 定义状态枚举 `in_progress`/`waiting`/`resolved`/`dismissed`（+ `open`）；`pages/analytics/ResultPage.tsx` 提供 owner/status 行内编辑入口，外层 `PermissionGate` 控制 admin/planner 可见；`ResultPage.test.tsx:200` 锁定「admin 与 planner 可编辑、提交 `{owner,status}`」，后端仍兜底鉴权。
- **CX8 回归护栏**：见 §1，全部通过。
- **CX10 modal z-index**：见 §1 z-index 阶梯，`foundation.css` token + `components.css` `.modal-backdrop` 用 `var(--trada-z-modal)`，护栏通过。

## 3. 高风险面保留核验（未被误统一）

- Seal PDF 工作区 `PdfWorkspace.tsx` 自研保留，`App.tsx` 正常引用。✅
- FormDesk `DocumentPreview.tsx` 自研保留。✅
- Stoka `TableSystem`/覆盖率组件业务专用保留（设计系统约定）。✅

## 4. 人工视觉验收清单（运行时，需人工在真实登录态抽验一次）

> 以下为代码级无法 100% 替代的纯运行时项；z-index 已由 token + 护栏锁定，风险低，建议上线后抽验。

- [ ] 移动端（窄屏）打开 Modal：modal 完整盖住 mobile header（120 < 1000）。
- [ ] Modal 内部打开 ChoiceSelect / 表格筛选 popover：popover 浮在 modal 之上（1000 < 2147483000），不被裁切。
- [ ] 四应用 desktop sidebar / 折叠态 / active nav state / app switcher / 退出登录 一致。
- [ ] Platform：create-account 与 role-label 弹窗、强制改密页、不可用页渲染正常。
- [ ] Seal：留存草稿离开弹窗；PDF 工作区盖章/拖拽未受影响。
- [ ] FormDesk：未识别信息弹窗；文档预览未受影响。
- [ ] Stoka：补货队列 owner/status 编辑入口对 admin/planner 可见、对其它角色不可见；提交后有成功/错误反馈。
- [ ] 四应用页面顶部 spacing 一致（紧凑页头，标题 `sr-only`）。
