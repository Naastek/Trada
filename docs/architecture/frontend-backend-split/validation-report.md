# Validation Report

## Environment

- Node: `v25.2.1`
- npm: `11.6.2`
- OS: `Darwin 25.5.0 arm64`
- Clean install performed: no
- Lockfile validation performed: yes, `npm install --package-lock-only --ignore-scripts`

## Commands

| Command | Result | Notes |
|---|---|---|
| `npm install --package-lock-only --ignore-scripts` | pass | Lockfile remained up to date. npm reported existing 9 audit findings. |
| `git ls-files "apps/*/src/**" "apps/*/server/**" "apps/*/vite.config.*" "apps/*/package.json"` | pass | No tracked old source/runtime package files remain under `apps/*`. |
| `git ls-files \| grep "\.env.production" \|\| true` | pass | No `.env.production` files are tracked in the current index. |
| `npm run check:boundaries` | pass | Strict guard scanned split source roots and package manifests. |
| `node --test trada/tooling/scripts/check-boundaries.test.mjs` | pass | Negative boundary fixtures passed. |
| `npm run lint` | pass | `lint:packages`, `lint:web`, and `lint:api` all passed. |
| `npm run build` | pass | Root `build:web` and `build:api` passed. |
| `npm --workspace ./trada/design-system run build` | pass | UI package build passed. |
| `npm --workspace ./frontend/apps/platform run build` | pass | Platform web build passed. |
| `npm --workspace ./frontend/apps/formdesk run build` | pass | FormDesk web build passed. |
| `npm --workspace ./frontend/apps/stoka run build` | pass | Stoka web build passed. |
| `npm --workspace ./backend/apps/platform run build` | pass | Platform API build passed. |
| `npm --workspace ./backend/apps/formdesk run build` | pass | FormDesk API build passed. |
| `npm --workspace ./backend/apps/stoka run build` | pass | Stoka API build passed. |
| `npm --workspace ./backend/apps/platform run test:run -- tests/integration/packageMetadata.test.ts` | pass | Focused stale root-script metadata test passed. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/parameters.test.ts tests/integration/users.test.ts --testTimeout=10000 --hookTimeout=10000` | pass | Focused rerun for the first FB12 final-gate Stoka failure passed. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/env.test.ts tests/integration/users.test.ts tests/integration/parameters.test.ts --testTimeout=10000 --hookTimeout=10000` | pass | Environment-reset suspect subset passed. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000` | pass | `fullMatrix` passed in isolation after a full-suite failure. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/inventoryXlsxImport.test.ts tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000` | pass | Immediate predecessor plus `fullMatrix` passed. |
| `npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose tests/integration/auth.test.ts tests/integration/masterData.test.ts tests/integration/planPickupFlow.test.ts tests/integration/calculationFlow.test.ts tests/integration/operationsApi.test.ts tests/integration/backup.test.ts tests/integration/shipmentXlsxImport.test.ts tests/integration/actualPickupXlsxImport.test.ts tests/integration/inventoryXlsxImport.test.ts tests/integration/fullMatrix.test.ts --testTimeout=10000 --hookTimeout=10000` | pass | Ordered Stoka API prefix through `fullMatrix` passed. |
| `npm run test` | fail | Final root gate failed in Stoka API with `socket hang up` in `operationsApi.test.ts`. An earlier FB12 `npm run test` rerun failed in different Stoka API tests. |
| `git diff --check` | pass | No whitespace errors after FB12 blocker/report edits. |
| `git status --short` | pass with dirty tree | Large split diff and pre-existing dirty entries are visible; no additional validation blocker beyond the Stoka API test failure. |

## Failed Commands

| Command | Failure Type | Blocking? | Next Action |
|---|---|---:|---|
| `npm run test` | Stoka API full-suite instability; first FB12 rerun failed with 404 mismatches in `parameters.test.ts` and `users.test.ts`. | yes | Investigate full-suite Stoka API test harness/resource lifetime before claiming completion. |
| `npm --workspace ./backend/apps/stoka run test:run:verbose` | Stoka API full-suite instability; `fullMatrix.test.ts` expected 201 but got 400. | yes | The same file and ordered prefixes passed, so isolate non-deterministic suite state. |
| `npm run test` | Stoka API full-suite instability; final rerun failed with `socket hang up` in `operationsApi.test.ts`. | yes | Treat FB12 as blocked until the root command passes or maintainer explicitly accepts this as an external test risk. |

## Boundary Guard

- Strict mode: pass
- Negative test performed: yes, `node --test trada/tooling/scripts/check-boundaries.test.mjs`
- Notes: Guard checks split source roots, direct import boundaries, package manifest runtime dependency boundaries, generated coverage ignores, and business source folders named `coverage`.

## Build

- Web apps: pass for Platform, FormDesk, and Stoka.
- API apps: pass for Platform, FormDesk, and Stoka.
- UI package: pass.
- Shared packages: pass for `trada/foundation/contracts` and `trada/foundation/shared` through root/package build scripts.

## Test

- Full test status: fail in FB12 final gate.
- Focused test status: pass for the affected Stoka API files/subsets that were rerun.
- Hanging tests: none observed; Stoka API is slow and quiet under the default reporter.
- Investigation file: blocker recorded in `docs/architecture/frontend-backend-split/blockers/FB12-blocker.md`; historical Stoka test context remains in `docs/architecture/stoka-test-hang-investigation.md`.

## Final Validation Status

FAIL
