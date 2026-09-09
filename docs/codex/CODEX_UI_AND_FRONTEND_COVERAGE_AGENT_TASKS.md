# Codex 任务包：UI 统一化与前端入口覆盖

> 归属：Phase 6 / 总控分发
> 最后更新：2026-06-30
> 依据：[UI_AUDIT_REPORT.md](../ui/UI_AUDIT_REPORT.md)、[STOKA_HEADER_DESCRIPTION_RCA.md](../ui/STOKA_HEADER_DESCRIPTION_RCA.md)、[UI_UNIFICATION_STRATEGY.md](../ui/UI_UNIFICATION_STRATEGY.md)、[BACKEND_FRONTEND_COVERAGE_AUDIT.md](../product/BACKEND_FRONTEND_COVERAGE_AUDIT.md)

## 交付状态（CX2–CX10 已上线，2026-06-30 更新）

下表任务已完成并提交到生产分支 `codex/trada-deep-optimization-deploy`（commit==自动部署）：

| 任务 | 内容 | Commit | 状态 |
|---|---|---|---|
| CX2 | 页头单一来源 + 四应用迁移 | `5190c17a` | ✅ |
| CX3 | 壳层 CSS 上移 `@trada/ui/styles/shell.css` | `efd46d92` | ✅ |
| CX4 | 简单 Modal 统一（FormDesk/Seal/Platform） | `c65e6efa` | ✅ |
| CX7a | 共享状态组件 + PermissionGate | `4f1ca249` | ✅ |
| CX7b | Stoka 补货队列 owner/status 处置入口 | `0f974a75` | ✅ |
| CX8 | 回归护栏 | `0f8ae98a` | ✅ |
| CX9 | 工程验证（基线 lint/test/build 全绿） | — | ✅ |
| CX10 | Modal z-index 阶梯修复 | `ccca6192` | ✅ |

**Phase 6 收尾状态（更新于 2026-07-01）**：表单基元统一第一阶段已完成（FormDesk 本地包装已迁移；Platform/Seal 与业务专用表单面按 deferred list 后续处理）。**共享 AppShell 容器抽取已完成**：Seal/FormDesk/Stoka 已迁移到 `@trada/ui/shell` `AppShell`；Platform/PassAuth 是 review-approved exception，明确不迁移。核验见 [POST_CX_UI_VISUAL_VERIFICATION.md](../ui/POST_CX_UI_VISUAL_VERIFICATION.md)，执行记录见 [FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](../ui/FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md) 与 [UI_UNIFICATION_STRATEGY.md](../ui/UI_UNIFICATION_STRATEGY.md) §8「AppShell 采用与例外登记」。

## 总览与校准

总控已完成只读审计 + 复核（等价于原计划 Agent 1/5/6 的产出，并纠正了 FormDesk/Seal/Platform 覆盖类假阳性）。因此本任务包**重心是 UI 统一化**（高价值、真问题），覆盖类实现已大幅收敛为少量 P2/P3。

通用约束（所有 Codex Agent）：
- 业务数据隔离边界不得破坏（FormDesk/Stoka/Seal 业务数据不进 platform/auth 或 `trada/foundation/shared`、`trada/design-system`）。
- 改可复用/共享组件时，必须同步检查并迁移所有调用方，保证四应用展示/交互/权限一致。
- Critical/High/Medium 修复必须带可重复回归测试。
- 完成后按范围跑验证：单应用在应用目录 `npm run test:run`/`lint`/`build`；跨应用/共享包在根目录 `npm run test`/`lint`/`build`。
- 不擅自改产品规则或约束文档；约束文档由总控维护。
- **不得提交**；改动留工作区交总控验收（提交/部署由总控统一决定）。

每个 Agent 输出固定包含：Summary / Files Inspected / Findings / Modified Files / Affected Apps / Backend Capabilities Checked / Frontend Entries Checked / Tests / Commands Run / Evidence / Risks / Assumptions / Follow-up Needed。

---

## Codex Agent 2 — Shared Page Header Source of Truth（最高优先，先做）

- **Task ID**: CX2-header-sot
- **Role**: 共享页头单一来源实现者
- **Business Goal**: 让四个应用的页头（标题/描述）走唯一共享组件，使「Stoka 移除页头标题/描述」这类决策能一致生效；直接修复用户原始问题。
- **Scope**: `trada/design-system/src/surfaces.tsx`、`frontend/apps/{stoka,formdesk,seal,platform}/src` 页头相关、相关 CSS。
- **Must Inspect**: `trada/design-system/src/surfaces.tsx`（`Page`）、`frontend/apps/stoka/src/components/Primitives.ts`（本地 `Page` 覆盖）、FormDesk `App.tsx:2179` 等内联页头、Seal `App.tsx:1330`、Platform `App.tsx`/`routes/*` 内联 `<h1>`、各应用 `App.css`/`styles.css` 的 `.workspace-header`。
- **Allowed to Modify**: 上述前端 + 共享 `surfaces.tsx` + 相关测试。
- **Forbidden to Modify**: 业务逻辑、权限校验、后端、约束文档。
- **Required Work**:
  1. 在共享 `Page` 上实现统一显示规则：默认紧凑（标题渲染为 `sr-only`，不展示装饰描述），支持显式 `showTitle`/`description`/`eyebrow`/`action` 例外。
  2. 删除 Stoka 本地 `Page` 覆盖（`Primitives.ts`），改为透传共享 `Page`（保留 Stoka 现有视觉，含 `stoka-page` 容器/actionbar 行为）。
  3. FormDesk/Seal/Platform 内联 `workspace-header`/`<h1>` 迁移到共享 `Page`；可见标题需求用 `showTitle` 显式声明。
  4. 重复 `.workspace-header` CSS 收敛到共享样式（见 CX3，可协作）。
- **Acceptance Criteria**: 四应用页头均由共享 `Page` 渲染；默认标题 `sr-only`、无装饰描述；Stoka 不再 shadow 共享 `Page`；可访问性保留；无视觉回归（除有意的页头紧凑化）。
- **Required Evidence**: 迁移前后 file:line；`grep` 证明四应用不再内联 `workspace-header`/`<h1>` 页头（除共享组件内部）。
- **Required Tests**: 跨应用页头一致性测试；Stoka 页头 `sr-only` 回归；FormDesk/Seal/Platform 迁移回归；护栏：禁止新增内联页头 class。
- **Verification Commands**: 根目录 `npm run test:web`、`npm run lint:web`、`npm run build:web`。

---

## Codex Agent 3 — Shell CSS / Tokens Normalizer

- **Task ID**: CX3-shell-css
- **Role**: 壳层样式上移者
- **Business Goal**: 消除 `.sidebar`/`.nav-item`/`.mobile-header`/`.workspace-header` 在四应用各一份的重复。
- **Scope**: `trada/design-system/src/styles/shell.css` + 四应用 `App.css`/`styles.css`/`styles/*`。
- **Required Work**: 把四应用重复的壳层 CSS 收敛到 `@trada/ui/styles/shell.css`；各应用仅保留布局位置微调；主题 token 散落项收敛到共享 token。
- **Acceptance Criteria**: 四应用壳层视觉不回归；重复 CSS 显著减少；active/导航/软件切换/移动菜单视觉由共享样式统一控制（符合 design-system doc:116-120）。
- **Verification Commands**: `npm run lint:web`、`npm run build:web`，并人工/截图核对四应用壳层。

---

## Codex Agent 4 — Modal Unification

- **Task ID**: CX4-modal
- **Role**: 弹窗统一者
- **Business Goal**: FormDesk/Seal/Platform 手写 dialog 迁移到共享 `@trada/ui/surfaces` `Modal`（Stoka 已用 15 处）。
- **Required Work**: 识别三应用手写 dialog（非业务专用抽屉），替换为共享 `Modal`/`ModalActions`；保留 Seal PDF 工作区等业务专用抽屉。
- **Acceptance Criteria**: 三应用通用确认/编辑弹窗走共享 `Modal`；焦点/遮罩/动效一致；无交互回归。
- **Verification Commands**: 各应用 `npm run test:run`、`lint`、`build`。

---

## Codex Agent 7 — Shared States + Permission Gate + Form Primitives + Coverage Gaps

> 合并原 Agent 7（缺失入口实现）+ 状态/权限/表单统一，因覆盖类真缺口已收敛。

- **Task ID**: CX7-states-perms-forms
- **Role**: 状态/权限/表单统一 + 少量覆盖缺口实现者
- **Required Work**:
  1. 新增共享状态组件（Empty/Loading/Error/Success/无权限），补齐 FormDesk/Seal 缺失的 empty/error 态。
  2. 新增共享 `PermissionGate` + 统一「无权限说明」，四应用迁移散落的角色判断显隐。
  3. 表单基元统一：移除 FormDesk 重复 `TextField/SelectField` 包装、Platform/Seal 裸 `<input>/<select>/<textarea>`，改用 `@trada/ui/form`。
  4. **覆盖缺口（已复核，仅此项需实现）**：Stoka 补货队列行内处置动作 + 成功/错误反馈，接 `PATCH /shortage-worklist/:id`；**实现前需总控/产品确认 `updateShortageWorklistItem` 可编辑字段语义**。
- **Acceptance Criteria**: 状态/权限/表单走共享实现；补货队列可在 UI 内处置并有反馈；不破坏 RBAC（前端显隐不替代后端校验）。
- **Verification Commands**: 根目录 `npm run test`、`lint`、`build`。

---

## Codex Agent 8 — Tests & Regression Protection

- **Task ID**: CX8-tests
- **Role**: 测试与防回归
- **Required Work**: 跨应用页头一致性测试；壳层/Modal/状态/权限统一的护栏测试（禁止新增手写壳层/页头/控件 class）；补货队列处置关键路径测试；覆盖类 required field/permission/error/workflow action 测试（按已覆盖事实锁定）。
- **Acceptance Criteria**: 护栏测试能拦住「只改一个应用、未同步其它应用」的回归；根目录 `npm run test` 通过。

---

## Codex Agent 9 — Final Engineering Verifier

- **Task ID**: CX9-verify
- **Role**: 最终工程验证
- **Required Work**: 汇总 CX2–CX8 改动，查冲突；跑根目录 `npm run lint`、`npm run test`、`npm run build`（必要时 `check:boundaries`）；确认 Stoka 页头问题已统一到共享来源并覆盖四应用；确认无 P0/P1 覆盖缺口遗留；输出最终工程验证报告（含命令输出证据）。
- **Acceptance Criteria**: 全绿或如实列出未过项与原因；不得粉饰。

---

## 已由总控完成（原 Agent 1/5/6 等价产出）

- 后端路由清单（四应用）、前端入口对照、Stoka header 来源、跨应用 UI 一致性、覆盖假阳性纠偏——见三份审计文档。残留只读工作仅为 formdesk/seal/platform 的 Unknown 项**定点复核**（如确需，附 file:line 再决定补建，禁止默认补建）。

## 实施顺序

CX2 → CX3 → CX4 → CX7 → CX8 → CX9（逐步验证后由总控合并；高风险 AppShell 抽取作为后续独立增量，不在本包强推）。
