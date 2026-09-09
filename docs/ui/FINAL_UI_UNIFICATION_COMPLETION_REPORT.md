# Final UI Unification — Completion Report

> 归属：UI 治理 / Phase 6（CX3-CX10 收尾 + 表单基元 + AppShell 抽取）  
> 最后更新：2026-07-01  
> 配套：[FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md](FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md)、[POST_CX_UI_VISUAL_VERIFICATION.md](POST_CX_UI_VISUAL_VERIFICATION.md)、[APPSHELL_EXTRACTION_REPORT.md](APPSHELL_EXTRACTION_REPORT.md)、[UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md)
>
> 历史状态说明：本文主体记录 2026-07-01 的交付快照。2026-07-29 起，`NativeSelectField` 已从共享 API 删除，五个应用的业务选择统一使用 `SelectField` / `ChoiceSelectControl`；当前约束以 [trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md) 与 [UI_UNIFICATION_STRATEGY.md](UI_UNIFICATION_STRATEGY.md) 为准。

## Executive Summary

Final UI unification reached completion for the intended runtime scope: shared form primitives were strengthened, the shared `AppShell` was extracted, and Seal/FormDesk/Stoka migrated to it. Platform/PassAuth is **not migrated** and is a review-approved auth-critical exception.

- Branch verified: `codex/trada-deep-optimization-deploy`.
- Branch HEAD verified before Phase H docs commit/deploy: `d4b1c97b`.
- Production deployed HEAD recorded for the current runtime release: `c6484ad7`.
- Recommended next step: enter a stability-observation period after the orchestrator performs the final release deploy and stamps the release fields below.

UNVERIFIED-BY-REPO-BEFORE-H provenance note: no standalone Phase G final-review artifact existed in `docs/` before this Phase H edit. The Phase G verdict below is recorded from the Phase H task directive and now mirrored in the execution ledger.

## Phase-by-Phase Status

| Phase | Done | Owner / attribution | Commit(s) | Deploy result | Smoke / health notes |
|---|---|---|---|---|---|
| A Preflight | Git, branch, baseline, shared UI assets, z-index ladder, deploy facts grounded in repo. | Claude-Code-directly | Ledger only | N/A | Baseline gate recorded in ledger. |
| B Visual verification | Code-level and guard-level CX2-CX10 verification. | Claude-Code-directly | `3e9dd73b` docs wave includes post-release verification doc | Skip-deploy docs wave | Runtime visual checks deferred to human checklist. |
| C Docs sync | CX3-CX10 governance docs synced. | Claude-Code-directly | `3e9dd73b`, `94cd8dba` | Skip-deploy docs wave | No smoke for docs-only commits. |
| D Form primitives | `@trada/ui/form` upgraded; FormDesk local wrappers migrated; deferred list recorded. | Claude-Code-directly; mechanical-by-orchestrator for gate/deploy | `ef42babc`; `0c936084` docs record | `ef42babc` DEPLOYED | Ledger records 6 routes 200 + Stoka health 200. |
| E Seal AppShell | Shared `AppShell` extracted and Seal pilot migrated. | Claude-Code-directly; mechanical-by-orchestrator for gate/deploy | `7913d916` | DEPLOYED | Ledger records 6 routes 200 + health 200 + Seal HTML. |
| E FormDesk AppShell | FormDesk migrated to shared `AppShell` with compatibility props. | Claude-Code-directly; mechanical-by-orchestrator for gate/deploy | `70439883` | DEPLOYED | Ledger records 5 routes 200 + health 200. |
| E blocker fixes | Date `aria-invalid` restored; mobile-header z-index ladder fixed and guarded. | Codex-Agent implementation; mechanical-by-orchestrator for gate/deploy | `ac7de9b7` | DEPLOYED | Ledger records 6 routes 200 + health 200. |
| F Stoka AppShell | Stoka migrated to shared `AppShell`, retaining `app-shell--collapsed` via `collapsedModifier`. | Codex-Agent implementation; mechanical-by-orchestrator for gate/deploy | `c6484ad7` | DEPLOYED, current production HEAD | Ledger records 5 routes 200 + health 200 + Stoka HTML. |
| F regression guards | AppShell adoption guard and form-wrapper guard strengthened. | Codex-Agent implementation; mechanical-by-orchestrator for gate | `d4b1c97b` | Test-only skip-deploy | No production deploy; covered by future final release deploy. |
| G independent review | Independent Codex review: `NO_BLOCKERS`; Platform deferral assessment: `APPROVE_DEFERRAL`; final verification: `NO_BLOCKERS` + 4 non-blocking docs-drift findings. | Codex-Agent read-only reviews | No code commit | N/A | Mechanical gate by orchestrator due Codex sandbox Vite/Vitest limitation. |
| H final docs | Four docs-drift findings fixed; this completion report finalized. | Codex-Agent docs-only run | This working-tree docs update | Not committed/deployed by this run | Final deploy fields intentionally left for orchestrator stamp. |

Docs commits verified with `git show --stat`:

| Commit | Verified touched files |
|---|---|
| `3e9dd73b` | Governance docs, AGENTS/README/checklist, visual verification doc, ledger. |
| `94cd8dba` | `APPSHELL_EXTRACTION_REPORT.md` + ledger. |
| `0c936084` | Ledger Phase D gate/deploy record. |
| `f2b2b21d` | Ledger execution-mode correction and review records. |
| `503640dd` | Ledger + `UI_UNIFICATION_STRATEGY.md` Platform deferral record. |

## Execution Attribution

- Claude Code (orchestrator): commit/push gating, production deploy gating, mechanical `lint:web` / `test:web` / `build:web`, smoke/health checks, and final release deploy ownership. Mechanical gate ran under Claude Code because local Codex sandbox cannot reliably run Vite/Vitest in this environment due macOS Keychain / Vite segfault behavior.
- Codex Agents: blocker fixes, Stoka AppShell migration, Phase F guard implementation, docs work, independent read-only reviews, and Platform deferral assessment.
- Reviewer config note: local Codex ran as **GPT-5 Codex / high reasoning**. The sandbox did not expose gpt-5.5 / xhigh / 1.5x model-effort-speed flags.

## Test Results

Recorded mechanical gate:

- `npm run lint:web` ✓
- `npm run test:web` ✓: `@trada/ui` 25, platform 56, formdesk 119, stoka 264, seal 46, static `index.test.mjs` 8.
- `npm run build:web` ✓

Codex-side Node/static checks recorded and file-count verified:

- `trada/design-system/test/ui-unification-guards.test.mjs`: 6 tests.
- `trada/design-system/test/form-primitives.test.mjs`: 5 tests.
- `frontend/apps/platform/static/index.test.mjs`: 8 tests.

Phase H did not rerun build/test by instruction scope; this run only read files/git facts and edited Markdown.

## AppShell Migration Scope

- Seal: migrated ✓ (`frontend/apps/seal/src/App.tsx` renders `<AppShell>`).
- FormDesk: migrated ✓ (`frontend/apps/formdesk/src/App.tsx` renders `<AppShell>`).
- Stoka: migrated ✓ with intentional divergence: `frontend/apps/stoka/src/App.tsx` passes `collapsedModifier="app-shell--collapsed"`, retaining Stoka's existing collapsed CSS hook rather than renaming to `app-shell--sidebar-collapsed`.
- Platform: review-approved exception, **not migrated**. `frontend/apps/platform/src/App.tsx` keeps `passauth-layout` / `passauth-sidebar` / `passauth-main` while still reusing some shared shell subcomponents.

## Form Primitives Migration

- Current shared primitive surface in `trada/design-system/src/form.tsx`: `FieldFrame`, `DateInput`, `Field`, `SelectField`, `TextAreaField`, `FormGrid`, `FilterGrid`, `FormActions`, `FormSummary`; native select compatibility has been retired.
- FormDesk now imports `Field as TextField` and the custom `SelectField` directly from `@trada/ui/form`.
- Stoka already re-exports `@trada/ui/form` through `frontend/apps/stoka/src/components/Primitives.ts`; `ImportFlow` imports shared form layout primitives directly.
- Deferred: Platform auth/admin controls, Seal PDF/workbench/search/asset controls, FormDesk compact line-item grid and `DocumentPreview`, Stoka table-inline/import/checkbox/business-specific controls.

## Unified Components

Verified under `trada/design-system/src/`:

- `controls`: `Button`, `IconButton`, text/link actions.
- `form`: shared form primitives listed above.
- `surfaces`: `Page`, `Panel`, `CollapsiblePanel`, `Modal`, `ModalActions`.
- `shell`: `AppShell`, `SidebarCollapseButton`, `AppSwitchMenu`, `PermissionDebugFloatingNotice`.
- `states`: loading/empty/error/success/permission gate states.
- `layout`, `choiceSelect`, `appSwitch`, `authScreens`, `sessionGuard`, `motion`, and shared fixed turquoise-green CSS entrypoints.

## Retained Business-Specifics

- Platform/PassAuth shell remains app-specific because it is auth-critical, has independent `passauth-*` layout classes, and contains multiple whole-page auth/account states.
- Stoka keeps `app-shell--collapsed` through `collapsedModifier` to preserve existing CSS and avoid a visual regression from a class rename.
- Stoka keeps `TableSystem`, `DataTable`, matrix/coverage views, `ImportFlow`, and business table inline controls.
- Seal keeps PDF workspace, stamp/signature/date/seam-stamp tooling, asset selection, upload, and search controls app-specific.
- FormDesk keeps `DraftWorkbench`, line-item compact grid, `ArrivalDateField`, `DocumentPreview`, signatures, and document business CSS app-specific.
- Each app keeps its own navigation model, role filtering, footer/session copy, and mobile-menu slot content.

## New Regression Tests

- Added in `ef42babc`: `trada/design-system/test/form-primitives.test.mjs`.
- Strengthened through `ac7de9b7` and `d4b1c97b`: `trada/design-system/test/ui-unification-guards.test.mjs`, including z-index ladder, AppShell adoption, and local form-wrapper guards.
- Strengthened across AppShell waves: `frontend/apps/platform/static/index.test.mjs`.
- App-specific AppShell assertions updated in `frontend/apps/formdesk/src/App.test.tsx` and `frontend/apps/stoka/src/App.test.tsx`.

`git show --name-status d4b1c97b` verified that Phase F itself changed the ledger and `ui-unification-guards.test.mjs`; it did not add a new test file.

## Remaining Risks

- No human visual verification was performed in Phase H; verification is automated/static plus existing orchestrator smoke records.
- Platform AppShell remains deferred by explicit exception.
- Production advanced to branch HEAD via the final release deploy (functional release `304077d6`); branch HEAD == production HEAD. Runtime unchanged from the `c6484ad7` code state (subsequent commits are docs/test-only).
- Stoka's retained collapsed-class divergence is intentional but should be visually checked in desktop collapsed mode.
- Codex sandbox did not run Vite/Vitest; full lint/test/build remained mechanical-by-orchestrator.
- Phase G verdict provenance before this edit was not present as a standalone repo artifact; it is recorded here and in the ledger from the Phase H task directive.

## Human Visual Verification Checklist

- [ ] Seal/FormDesk/Stoka desktop: sidebar expanded/collapsed, active nav, app switcher, footer/user actions, and content scroll behave normally.
- [ ] Seal/FormDesk/Stoka mobile: sticky mobile header, menu open/close, app switcher, navigation, and logout remain usable.
- [ ] Stoka desktop collapsed mode preserves the previous visual behavior with `app-shell--collapsed`.
- [ ] Mobile modal appears above mobile header; ChoiceSelect/table-filter popovers appear above modal.
- [ ] FormDesk required/missing highlights, including date fields, expose the intended visual state.
- [ ] Seal PDF workspace upload, stamp/signature/date placement, save, archive, and search flows remain intact.
- [ ] Platform login, forced password change, unavailable/access-denied states, account center, and permission admin remain unaffected.

## Rollback Plan

- Revert a specific wave and redeploy: `git revert <commit>` followed by the normal production deploy.
- Candidate wave commits: form primitives `ef42babc`, Seal AppShell `7913d916`, FormDesk AppShell `70439883`, blocker fix `ac7de9b7`, Stoka AppShell `c6484ad7`, guard-only `d4b1c97b`.
- If the final Phase H docs release causes only documentation issues, revert the docs commit only; runtime remains governed by the last deployed code wave.
- Emergency full rollback target for this UI-unification round: redeploy the last known pre-round baseline recorded in the ledger (`ccca6192`).

## Final Release Fields (stamped by orchestrator)

- Functional release commit: **`304077d6`** — deployed via `trada/tooling/scripts/ops/deploy-production.sh` (remote build + stoka container recreate/started + passauth/formdesk/seal restart + `nginx -t` OK). Runtime is identical to `c6484ad7` (no code changed after the Stoka wave; `503640dd`/`d4b1c97b`/this report are docs/test-only), so the final deploy re-publishes identical bundles and advances the deployed commit to branch HEAD.
- Final branch HEAD == production deployed HEAD: this post-release stamp commit (a docs-only stamp re-deployed on top of the `304077d6` functional release, so `git rev-parse HEAD` == production). Verified `branch HEAD == production` after the stamp deploy.
- Final smoke/health (`https://111.231.23.215`, self-signed cert): `/trada/` `/trada/login` `/trada/passauth/` `/trada/formdesk/` `/trada/stoka/` `/trada/seal/` all **200**; `/trada/stoka/api/health` **200**; `/trada/passauth/api/auth/me` (unauthenticated) **200** (guest payload — pre-existing behavior, not a regression). **SMOKE_OK**. No 5xx, no startup/migration errors observed in deploy output.
- git status at release: clean working tree.

## Stability Observation Recommendation

After the orchestrator's final release deploy, enter a stability-observation period before starting additional UI consolidation. Watch Stoka collapsed desktop layout, mobile modal/popover layering, FormDesk date-field highlighting, Seal PDF workspace behavior, Platform auth/account-center screens, and production logs for frontend 404/asset errors or backend restart issues.
