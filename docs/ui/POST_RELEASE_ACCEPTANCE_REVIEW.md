# Post-release Acceptance Review — UI Unification Round

> 归属：UI 治理 / Post-release 稳定性验收
> 日期：2026-07-01
> 角色：Claude Code = Orchestrator（统筹 / 分派 / 检查 / 汇总）；Review/验证/分析 = 独立 Codex Review Agents（R1–R5，只读）
> 配套：[FINAL_UI_UNIFICATION_COMPLETION_REPORT.md](FINAL_UI_UNIFICATION_COMPLETION_REPORT.md)、[FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md)

本文档记录 UI Unification Round 上线后的一轮**只读验收**。本轮不做新功能、不做新重构、不进入 backend P2/nit。目标是独立复核发布事实、生产健康、UI 回归、架构治理、安全非回归，并给出是否进入稳定观察期的建议。

---

## 0. TL;DR

- **总判定：NO BLOCKER。** 5 个独立 Codex Review Agent 中 R1/R2/R3/R5 判 PASS；R4 自标 BLOCKER，经 Orchestrator 对照本轮既定 blocker 定义复核后**改判为「真实 doc-drift + 治理 backlog」**，其条目均未命中 15 条 blocker 之任一（详见 §4、§8）。
- **生产运行时 = `d8a567be` 的功能代码**（`d8a567be` 为 docs-only stamp，功能代码状态等同上一次真实部署 `304077d6`；分支 HEAD == 生产运行时代码，无 runtime drift）。
- **生产 smoke：8/8 `/trada/` 路由 200；stoka health `{"ok":true}`；不存在路由 404（非 5xx）。**
- 建议：**进入 24–48 小时稳定观察期**；本轮不继续开发/重构。

---

## 1. 发布坐标（Orchestrator 独立确认）

| 项 | 值 |
|---|---|
| Branch | `codex/trada-deep-optimization-deploy` |
| Branch HEAD（验收开始时） | `d8a567be` |
| Working tree | clean（`git status --porcelain` 为空） |
| main…HEAD | 0 behind / 365 ahead（分支领先 main，符合预期；无 git remote） |
| Final report | 存在，非空（13277 bytes） |
| Execution ledger | 存在，非空（29425 bytes，本轮修正 E 阶段状态字样） |
| 生产运行时代码 | == `d8a567be` 功能代码（docs delta 对 runtime 无影响；上一次真实功能部署 `304077d6`） |

**`d8a567be` docs-only 说明（R1 确认）**：`git show --stat d8a567be` = 2 文件 +14/−10，纯文档 stamp。生产功能运行时代码不因该 docs commit 改变，故「branch HEAD == production HEAD」在 runtime 语义上成立；即便该 commit 走 `TRADA_SKIP_DEPLOY=1`，也是本轮 blocker 定义中**明确解释的 docs-only skip-deploy 良性例外**，非 blocker。

---

## 2. Codex Review Agent 配置（实际 vs 请求 — 按要求记录）

| 参数 | 请求 | 实际 | 说明 |
|---|---|---|---|
| model | gpt-5.5 | **gpt-5.5** ✓ | `~/.codex/config.toml` `model = "gpt-5.5"` 默认，且各 agent 显式 `--model gpt-5.5` |
| reasoning | xhigh+ | **xhigh** | `model_reasoning_effort = "xhigh"`；`xhigh` 是 Codex CLI 最高 effort 档，已显式 `--effort xhigh`，`+` 无更高档可选 |
| speed | 1.5x | **app-server 默认** | ⚠️ 「speed」是 Codex.app 的 UI-only 设置，**未暴露给 CLI/companion（headless）路径**，无对应 flag，故无法在本路径强制。已如实记录。 |

- 派发机制：5 个 read-only agent 经 `codex:codex-rescue` subagent，各转发一次 `task` 到 companion（`cwd = 仓库根`，非 OB1 wrapper 目录）。
- 沙箱能力：Codex 沙箱本轮**有外网**（R2 独立 curl 生产成功）；仍不承担 Vite/Vitest（Keychain/Vite segfault）与 commit（`.git` lock）——这些由 Orchestrator 机械执行。

---

## 3. 各 Review Agent 判定与证据

### R1 — Release Evidence · **PASS**
- branch / HEAD / `git status --porcelain`（clean）/ `main..HEAD`=365 / 无 remote，均确认。
- final commit = `d8a567be`；report + ledger 存在非空。
- 关键 commit（`ef42babc` `7913d916` `70439883` `ac7de9b7` `c6484ad7` `503640dd` `d4b1c97b` `304077d6` `d8a567be` 等）均解析为真实、描述一致的 commit。
- 无游离 tracked debug/generated 文件；`.gitignore` 的 build 产物（node_modules/dist/.DS_Store/top-level `apps/`）为预期。`frontend/apps/platform/src/routes/PermissionDebug.tsx`（已接线的 admin 权限调试功能，非遗留）、`trada/foundation/shared/dist/`（导出指向 dist，有意 track）——非 blocker。
- 证据边界：未 SSH 生产；「生产运行时 == d8a567be」由 git + 部署 hook/脚本 + 权威文档三方对账，未在服务器上独立观测（由 §5 Orchestrator live smoke 补足运行时侧证据）。

### R2 — Production Health / Smoke · **PASS**
- 独立 curl 生产（Codex 沙箱有网）：`/trada/` `/trada/login` `/trada/passauth/` `/trada/formdesk/` `/trada/stoka/` `/trada/seal/` `/trada/stoka/api/health` `/trada/passauth/api/auth/me` 全 200，与文档记录一致。
- 部署脚本（`trada/tooling/scripts/ops/deploy-production.sh`）：`set -euo pipefail`、env 必填校验、PassAuth 生产 preflight、`systemctl restart`（passauth/formdesk/seal）、`docker compose up -d --build`（stoka）、`nginx -t` 通过后才 `reload`，失败回滚旧站点配置并中止。
- **非 blocking 观察 → backlog**：部署脚本在服务重启 / `docker compose up -d` 之后**无显式应用级健康门**；Stoka 容器 CMD 为 `db:migrate && db:seed && start`（detached），迁移/seed/启动失败可能在 `up -d` 返回成功之后才暴露，脚本本身不会捕获。本轮 smoke 未见此类失败。
- 可见性 gap：无 live 进程/日志视图（未跑 `journalctl`/`docker logs`/`docker ps`/`nginx -T`）——仅能确认当前端点健康，无法确认历史部署输出。

### R3 — UI Regression / Visual Acceptance · **PASS**
- AppShell（`trada/design-system/src/shell.tsx:106`）被 Seal（`App.tsx:1230`）、FormDesk（`:3961`）、Stoka（`:516`）采用；Platform 明确**未**迁移（保留 `passauth-layout`，`App.tsx:369`）。
- Seal PDF workspace（`App.tsx:1375`）、FormDesk DocumentPreview（`:2376`/`:3410`）业务组件保留未误迁移。
- FormDesk 高亮到货日 `aria-invalid`（`App.tsx:1045` + 共享 `form.tsx:82,133`）存在；PDF 导出流（`App.tsx:1864` `downloadDocumentPdf`）与制单核心行项表单保留。
- Stoka `collapsedModifier="app-shell--collapsed"`（`App.tsx:521` + `styles/shell.css:5`）；shortage-worklist 编辑列仅 admin/planner 追加并包 `PermissionGate`（`ResultPage.tsx:238,492,498`）。
- Platform login/forced-password/unavailable/admin 各壳层分支（`App.tsx:544/548/532/368`）保留。
- z-index 阶梯：mobile-header `120` < modal `1000` < popover `2147483000`（`foundation.css:65`），`.modal-backdrop`/`.choice-select-popover` 用对应 token；护栏 `ui-unification-guards.test.mjs:291` 校验 modal 高于 header 低于 popover。
- 共享 `Page`（`surfaces.tsx:10`）单一来源、共享 `Modal`（`surfaces.tsx:118`）；四应用 import 共享 `Page`。护栏全部**强化非削弱**（AppShell 采用、无本地 Page、共享壳选择器归属、迁移弹窗类、page-header compact + 禁 hardcoded workspace-header、form aria-invalid、ResultPage planner/只读、static AppShell 采用）。

### R4 — Architecture / Governance · 自标 **BLOCKER** → Orchestrator 改判 **无 blocker（doc-drift + backlog）**
- R4 发现**真实 doc-drift**（见 §4 复核），但对照本轮既定 blocker 定义，其条目均落在「coverage 第二轮 / guard·visual 自动化 / state·form 第二批 / 治理」这些**用户已预分类的 backlog** 类别，或属**文档 hygiene**，不命中任一 blocker 条件（详细逐条映射见 §8）。
- R1/R3/R5 交叉证据支持改判：R3 证明 AppShell 抽取**已完成**（三应用均渲染 AppShell），故 ledger 的 `🔵 进行中` 字样仅为**过期中间态**（其结论 L137「AppShell 抽取完成」与 completion report 均正确），本轮已做一处 surgical 状态字样校正（§7）。

### R5 — Security / Permission / Data Non-regression · **PASS**
- 本轮唯一数据提交语义变更 `0f974a75`（shortage-worklist owner/status 入口）为**纯前端**；其余 UI/AppShell/form/Modal commit 均 frontend/docs/test only。`git log main..HEAD -- backend/ trada/foundation/shared/` 对本轮 `(ui)` scope + 相关 hash **无命中**。
- Stoka shortage-worklist 为**纵深防御**：前端 `PermissionGate` 仅隐藏入口（`states.tsx:83` 纯渲染 helper），后端 `coverage/coverageRoutes.ts:95` 独立强制 auth + `requireRole('admin','planner')`、customer scope（`:106`）、owner/status 校验、事务写入（`coverageService.ts:950`）、操作日志（`:988`）；集成测试 `tests/integration/userPreferences.test.ts:206` 断言越权 PATCH → **403**。
- 澄清假阳性：`git diff main...HEAD --stat -- backend/`（247 文件）之大仅因分支整体领先 main，**非本轮 UI commit 所作**。PassAuth 边界完好（accounts/sessions/module-grants/audit）。

---

## 4. R4 doc-drift 复核（Orchestrator 独立核对源代码）

| R4 条目 | 源代码核对 | 结论 |
|---|---|---|
| `BACKEND_FRONTEND_COVERAGE_AUDIT.md:23/42` 称 Stoka `PATCH /shortage-worklist/:id` 为「真缺口/前端只读」 | 本轮 `0f974a75` 已补齐：入口在 `frontend/apps/stoka/src/pages/analytics/ResultPage.tsx:385`（admin/planner，含编辑弹窗 677–717）；审计仅指向 `CoverageBoardPage.tsx` 未更新 | **真实 drift（本轮已闭合该缺口，审计快照未同步）→ backlog：coverage 第二轮** |
| `BACKEND_FRONTEND_COVERAGE_AUDIT.md:44` 称 shipment 库存提醒「未发现 UI/Missing」 | `frontend/apps/stoka/src/pages/entry/ShipmentPage.tsx:484` `confirmInventoryReminder` → `POST /api/shipments/:id/inventory-reminder/notify`，含 banner/CTA | **真实 drift（审计声明为假）→ backlog：coverage 第二轮** |
| ledger `L120/135` `🔵 进行中`/`提议 defer` 状态字样 | completion report（L9/68–71）正确；ledger 自身结论 L136–137 正确；仅状态字样为过期中间态（**欠报**，非「planned 写成 done」） | **文档 hygiene → 本轮已校正（§7）** |
| top-level `apps/` 有 tracked 历史文档（`apps/formdesk/docs/...unified-auth-plan.md`）描述 apps/ 为源 | 历史 plan 文档，非活跃源码；`.gitignore` 仅忽略 `apps/*/{coverage,data}` 等子路径 | **治理 backlog（决策 apps/ 策略 + 加 guard）** |
| state 统一化被 overclaim（Stoka 仍有本地 `EmptyState`/`ErrorState`） | `frontend/apps/stoka/src/components/states/*` 仍被 `ResultPage.tsx:6` 等 import | **backlog：state/form 第二批（迁移或登记例外 + guard）+ 软化文档措辞** |
| 「no app overrides」对 CSS 不成立（app-local `.workspace-header` CSS 残留） | 组件层有 guard 禁止 hardcode `workspace-header`（`page-header-consistency.test.mjs:57`）；CSS 规则疑为 dead/override | **治理 backlog（清理 dead CSS 或加 CSS guard）；R3 未判定为可见回归** |

---

## 5. 生产 smoke / health（Orchestrator 机械执行，权威 live 证据）

`https://111.231.23.215`（自签证书 `-k`），2026-07-01：

| Route | Status |
|---|---|
| `/trada/` | 200 |
| `/trada/login` | 200 |
| `/trada/passauth/` | 200 |
| `/trada/formdesk/` | 200 |
| `/trada/stoka/` | 200 |
| `/trada/seal/` | 200 |
| `/trada/stoka/api/health` | 200 · body `{"ok":true}` |
| `/trada/passauth/api/auth/me`（未登录） | 200 · body `{"account":null}`（guest，既有行为，非回归） |
| `/trada/__nope__/xyz`（负例） | **404**（非 5xx，nginx 路由正常） |

- Server：`nginx/1.24.0 (Ubuntu)`，HTTP/1.1 200。无 5xx。
- 与 R2 Codex 沙箱独立 smoke 一致（双源交叉确认）。
- **SMOKE_OK / HEALTH_OK。**

---

## 6. 人工视觉验收清单（源自 R3；建议部署侧人工过一遍）

- **Seal 桌面**：workbench 折叠/展开 sidebar，app switcher 在 footer 之上，logout 可用（`App.tsx:1230–1314`）。
- **Seal 移动**（<1023px）：打开菜单，nav / app switcher / logout 排布与关闭正常（`App.tsx:1259`）。
- **Seal PDF 工作区**：上传 PDF/Word，放章/签名/日期/骑缝章，拖拽/缩放/旋转/删除，离开弹窗（`App.tsx:1375`、离开 modal `:1956`）。
- **FormDesk 桌面/移动**：建草稿 → 原文识别 → 编辑必填 → **高亮到货日 invalid 样式** → 预览编辑/展开 → 双面 PDF 导出（`App.tsx:1013/2024/2376`）。
- **Stoka 桌面/移动**：折叠 sidebar、移动菜单、切应用、active nav 样式、无布局跳动（`App.tsx:516`、`styles/shell.css:5`、共享 `shell.css:478`）。
- **Stoka shortage-worklist 权限**：admin/planner 登录可开编辑弹窗并保存；非 admin/planner（如 `upstream_singapore`）登录**看不到编辑按钮**（`ResultPage.tsx:238`、测试 `ResultPage.test.tsx:261`）。
- **Platform**：login / 强制改密 / 不可用态 / 账户面板 / admin 账户管理 / logout 与既有 auth-critical 壳一致（`App.tsx:369`）。
- **z-index**：移动端 sticky header 上开 modal，modal 应盖住 header；modal 内开 choice/dropdown/popover，应盖住 modal 面板（`foundation.css:65`）。
- **需人工确认的静态盲区（R3 suspected risks）**：Seal 手写 asset/stamp 弹窗（`App.tsx:1859/1895`）与 FormDesk DocumentPreview 展开弹窗（`DocumentPreview.tsx:1448`）非共享 Modal，需人工比对 backdrop/header/z-index/缩放；Platform 手写 `.mobile-header`（`App.tsx:370`）需与共享壳应用视觉平价对比。

---

## 7. 本轮已做的改动（仅文档，零 runtime 风险）

1. **ledger E 阶段状态字样校正**：`FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md` L120 `🔵 进行中` → `✅ 完成`；E.3c L135 `🔵 提议 defer，正交由…评估` → `✅ 经独立 review 批准 defer（APPROVE_DEFERRAL）`。使状态字样与本节结论 L136–137 及 completion report 一致，消除唯一可能被读作「ledger 与代码事实冲突」的项。
2. 新增本文档 `POST_RELEASE_ACCEPTANCE_REVIEW.md`。

未改任何代码/测试/guard；未削弱任何 guard；未触碰 backend/API/auth。

---

## 8. R4「BLOCKER」逐条对照本轮 blocker 定义（改判依据）

本轮 15 条 blocker 覆盖：生产 HEAD≠branch HEAD（非解释 docs-only skip）/ 关键 route 5xx / stoka health 失败 / nginx·service·container 不健康 / AppShell 破坏关键入口 / Platform 被写成 migrated / Platform auth 壳破坏 / 制单核心表单变化 / date·aria-invalid 回归 / Modal·mobile-header·popover z-index 回归 / shortage-worklist 权限显示或提交风险 / backend·API·security·customer-scope 误改 / final report·ledger 与代码事实明显冲突 / 未解释 untracked·generated·debug / 为过 guard 而削弱 guard。

- R4 全部 6 条：coverage-audit stale（→ coverage 第二轮 backlog）、ledger 状态字样（→ 文档 hygiene，已校正）、apps/ 历史文档（→ 治理 backlog）、state overclaim（→ state/form 第二批 backlog）、`.workspace-header` CSS（→ 治理 backlog，R3 未判可见回归）、guard 广度（→ visual/guard 自动化 backlog）。
- **无一命中上述任一 blocker 条件**；R1/R2/R3/R5 亦无 blocker。**故本轮 NO BLOCKER。**

---

## 9. Backlog（非 blocker；下一轮处理）

1. **部署健康门**：`deploy-production.sh` 在 `systemctl restart` / `docker compose up -d` 后增加应用级 health gate（尤其 Stoka `db:migrate && db:seed && start`），失败即报警/回滚（R2）。
2. **coverage 第二轮**：更新 `BACKEND_FRONTEND_COVERAGE_AUDIT.md`/`STRATEGY.md`，将 shortage-worklist（本轮 `0f974a75`）与 shipment 库存提醒标为 covered 并附源/测试证据；考虑加自动 guard 把路由 claim 绑定到当前前端 grep 证据（R4）。
3. **state 第二批**：迁移 Stoka 本地 `EmptyState`/`ErrorState` 到 `@trada/ui/states` 或登记显式例外 + guard；软化文档「已统一」措辞（R4）。
4. **Page CSS 治理**：清理/形式化 app-local `.workspace-header` CSS 覆盖，必要时加 CSS-层 guard（R4）。
5. **Modal 治理**：Seal 资产/图章弹窗、FormDesk DocumentPreview 展开弹窗等——迁移到共享 `Modal` 或维护带理由的显式 allowlist + 测试（R3/R4）。
6. **top-level `apps/` 策略**：明确「历史/本地-only」定位并加 guard 阻止新源码落入 `apps/*`，或移除历史 tracked 内容（R4）。
7. **视觉回归自动化**：Playwright / screenshot smoke 方案；non-secret 生产 login smoke fixture（覆盖 §6 静态盲区）。
8. **Platform AppShell 未来迁移条件**（翻转条件已登记于 `UI_UNIFICATION_STRATEGY.md` §8 例外）；form primitives 第二批 & high-risk form deferred 项；backend P2/nit 下一轮计划。

---

## 10. 结论与建议

- **Blockers fixed 本轮**：无（无 blocker）。已做的仅为 1 处文档状态字样校正 + 本报告（docs-only）。
- **建议：进入 24–48 小时稳定观察期。** 观察期内不做新功能/新重构/backend P2；如出现关键 route 5xx、stoka health 失败或服务不健康，按 ledger rollback（`git revert` 对应 commit + 重新部署）。
- **是否继续下一轮**：本轮不继续；backlog（§9）待用户决定优先级后另起一轮。
- **生产运行时**：== `d8a567be` 功能代码；本报告若以 `TRADA_SKIP_DEPLOY=1` docs-only 提交，不触发生产重启，生产运行时不变。
