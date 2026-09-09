# Design Readiness Final Report

Status: READY_FOR_CLAUDE_DESIGN

Date: 2026-06-19

## Summary

The physically separated Trada frontends are ready for Claude Design to run directly without backend services in development-only Design Mode. Design Mode is gated by `import.meta.env.DEV && import.meta.env.VITE_DESIGN_MODE === 'true'` and remains disabled in production builds.

The implementation keeps mock API fixtures inside each frontend app. No fixture code was added to backend packages, shared contracts or shared business/auth packages.

## Validation Results

| Check | Result |
| --- | --- |
| Stoka logout focused loop: `src/App.test.tsx -t "logs out of PassAuth when leaving Stoka"` | PASS, 5/5 runs |
| Stoka Design Mode focused loop: `src/designMode.test.tsx` | PASS, 5/5 runs |
| `npm install --package-lock-only --ignore-scripts` | PASS |
| `npm --workspace ./trada/design-system run lint` | PASS |
| `npm --workspace ./trada/design-system run test` | PASS, 7 tests |
| `npm --workspace ./trada/design-system run build` | PASS |
| `node frontend/apps/platform/static/index.test.mjs` | PASS, 8 tests |
| `npm run check:boundaries` | PASS |
| `npm run lint:web` | PASS |
| `npm run test:web` | PASS, first consecutive run |
| `npm run test:web` | PASS, second consecutive run |
| `npm run build:web` | PASS |
| `VITE_DESIGN_MODE=false npm run build:web` | PASS |
| Backend/package fixture scan: `rg -n "designMode\|Design Mode\|VITE_DESIGN_MODE\|DESIGN-" backend packages --glob '!**/dist/**'` | PASS, no matches |
| `git diff --check` | PASS |

Notes:

- The Seal build still emits the existing PDF worker chunk-size warning. It does not fail the build.
- jsdom still logs existing `Not implemented: navigation to another Document` messages in frontend tests. Assertions pass.
- `npm install --package-lock-only --ignore-scripts` reports existing npm audit findings; dependency audit remediation is outside DR5.

## Design Mode Launch Commands

Run one app at a time:

```bash
npm run dev:design:platform
npm run dev:design:formdesk
npm run dev:design:stoka
npm run dev:design:seal
```

Design Mode URLs:

| App | URL |
| --- | --- |
| Platform | `http://127.0.0.1:5173/account-center` |
| FormDesk | `http://127.0.0.1:5174/formdesk/` |
| Stoka | `http://127.0.0.1:5175/stoka/` |
| Seal | `http://127.0.0.1:5177/seal/` |

## Golden Pages

| Priority | Page | URL / navigation |
| --- | --- | --- |
| 1 | Stoka CoverageBoard | `http://127.0.0.1:5175/stoka/` |
| 2 | Stoka FullMatrix | `http://127.0.0.1:5175/stoka/`, open `全盘透视` |
| 3 | FormDesk draft workbench | `http://127.0.0.1:5174/formdesk/` |
| 4 | Seal document workspace | `http://127.0.0.1:5177/seal/` |
| 5 | Platform account management | `http://127.0.0.1:5173/account-center`, open `管理所有账号` |

## Known Blockers

- Stoka backend full-suite hang remains a separate release blocker. It was not fixed in this task by scope.
- No Design Mode frontend blocker remains for Claude Design frontend review.

## Claude Editable Paths

Claude Design may edit these paths for frontend visual hierarchy, density, layout, state presentation and shared business-neutral primitives:

- `frontend/apps/platform/src/`
- `frontend/apps/formdesk/src/`
- `frontend/apps/stoka/src/`
- `frontend/apps/seal/src/`
- `trada/design-system/src/`
- `trada/design-system/test/`
- `docs/ui/`

App-specific business components must stay inside their app. Shared primitives must stay business-neutral in `trada/design-system`.

## Claude Forbidden Paths

Claude Design must not edit these paths for visual work:

- `backend/`
- `trada/foundation/shared/`
- `trada/foundation/contracts/`
- `trada/tooling/scripts/ops/`
- database migrations, schemas, seeds and production data files
- `.private/`
- `.codex-local/`
- production `.env` files, credentials, certificates, logs, uploads and backups

Claude Design must not change permissions, API contracts, backend behavior, persisted schemas, business calculations, directory structure, deployment topology or production secrets for visual reasons.
