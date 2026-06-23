# Design Readiness Baseline

Generated during DR0 on 2026-06-18.

## Current Apps

| App | Frontend workspace | Backend workspace | Design-readiness role |
|---|---|---|---|
| Platform / PassAuth | `frontend/apps/platform` | `backend/apps/platform` | Shared login, module switching, account center and module access states. |
| FormDesk | `frontend/apps/formdesk` | `backend/apps/formdesk` | Draft workbench, document preview, master data panels and account/profile display. |
| Stoka | `frontend/apps/stoka` | `backend/apps/stoka` | Supply overview, full matrix, shipment planning, inventory and configuration screens. |
| Seal | `frontend/apps/seal` | `backend/apps/seal` | Seal document workspace, PDF preview, drafts, archive and stamp/signature assets. |

## Modified Files At Baseline

`git status --short` showed one user-provided untracked planning file before DR0 edits:

```text
?? docs/codex/design-readiness-dr0-dr4.md
```

The plan file is treated as task context and is not modified by DR0.

## Current UI Architecture

- Frontend and backend packages are physically separated under `frontend/apps/*` and `backend/apps/*`.
- `frontend/packages/ui` owns only business-neutral primitives, shell helpers, design tokens, themes and shared auth screens.
- App-specific business pages and fixtures remain inside each app.
- Root workspace globs are `frontend/apps/*`, `frontend/packages/*`, `backend/apps/*` and `packages/*`.
- Frontend API clients use Trada-prefixed module API bases: `/Trada/passauth/api`, `/Trada/formdesk/api`, `/Trada/stoka/api` and `/Trada/seal/api`.
- Allowed UI themes remain `sage`, `blue` and `mono`; shared sidebar widths remain `184px` and `72px`.

## Baseline Checks

| Command | Result | Notes |
|---|---|---|
| `git diff --check` | pass | No whitespace errors at DR0 start. |
| `npm --workspace ./frontend/apps/stoka run test:run -- --reporter=verbose` | pass | 37 files / 231 tests passed. The requested logout heading failure for `供货总览` did not reproduce in this run. Existing React act warnings were observed around `PlanOrderComparisonPanel` and one inventory upload test. |

## Known Test Failures And Warnings

- Stoka frontend: the currently reported logout test failure could not be reproduced at DR0 baseline; keep investigating in DR1 without removing production lazy loading.
- Stoka frontend: React act warnings are present in tests that render `PlanOrderComparisonPanel` and in the inventory upload dialog test. DR1 should clean these where practical in touched test areas.

## Known Backend Test-Suite Blocker

The Stoka backend full-suite instability remains a separate release blocker and is out of scope for this task. Historical split validation recorded repeated full-suite failures with varying symptoms, including route mismatch failures, an expected `201` receiving `400`, and `socket hang up` in Stoka API tests. This DR0-DR4 task must not attempt to fix that backend full-suite blocker.

## Checkpoint Commit Command

Do not commit automatically. If DR0 needs to be checkpointed by a maintainer, use:

```bash
git add docs/ui/design-readiness-baseline.md docs/architecture/frontend-backend-split/00-current-state.md docs/architecture/frontend-backend-split/final-report.md docs/architecture/frontend-backend-split/runtime-boundaries.md && git commit -m "DR0 design readiness baseline"
```
