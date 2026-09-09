# Codex A9.1-A10 Combined Execution Report

## Summary

A9.1, A9.2, A9.3, and A10 completed. The dependency boundary guard now runs in strict mode through `npm run check:boundaries`, no longer globally ignores every directory named `coverage`, and has a focused Node test for coverage source scanning and strict-mode failure behavior. The workspace lockfile now includes `trada/foundation/contracts`. A9.3 found that default Stoka test output is weak for a slow suite, but full Stoka tests completed successfully in the final validation. A10 completed the shipment backend vertical slice by moving shipment persistence SQL from service into repository helpers while preserving route behavior, operation logs, and automatic calculation orchestration.

## Phase Status

| Phase | Status | Files Changed | Validation | Notes |
|---|---|---|---|---|
| A9.1 Boundary Guard | completed | `package.json`, `trada/tooling/scripts/check-boundaries.mjs`, `trada/tooling/scripts/check-boundaries.test.mjs`, this report | passed | Hard gate passed. |
| A9.2 Workspace Lockfile | completed | `package-lock.json`, this report | passed | Hard gate passed. |
| A9.3 Validation / Test Hang Diagnosis | completed | `docs/architecture/stoka-test-hang-investigation.md`, this report | completed with documented root `npm run test` stop | A10 safe to proceed. |
| A10 Shipment Backend Boundary | completed | `apps/stoka/server/modules/shipment/shipmentRepository.ts`, `apps/stoka/server/modules/shipment/shipmentRepository.test.ts`, `apps/stoka/server/modules/shipment/shipmentService.ts`, this report | passed | No frontend UI, API path, response shape, or DB schema changes. |

## A9.1 Boundary Guard

Changes:

- Updated root `check:boundaries` script to run `node trada/tooling/scripts/check-boundaries.mjs --strict`.
- Replaced basename-only coverage ignoring with relative path checks:
  - ignored: `coverage/`
  - ignored: `apps/*/coverage/`
  - ignored: `packages/*/coverage/`
  - not ignored: `apps/stoka/server/modules/coverage/`
- Added `trada/tooling/scripts/check-boundaries.test.mjs` using a temporary fixture repo to verify:
  - Stoka source modules named `coverage` are scanned.
  - generated coverage report paths are ignored by the path predicate.
  - backend imports of React or `@trada/ui` are reported.
  - CLI strict mode exits non-zero for violations.

Manual ignore verification:

- `git check-ignore -v apps/stoka/server/modules/coverage/coverageRoutes.ts || true`: no output, source not ignored.
- `git check-ignore -v apps/stoka/server/modules/coverage/coverageService.ts || true`: no output, source not ignored.
- `git check-ignore -v coverage/example.txt || true`: matched `.gitignore:7:/coverage/`.
- `git check-ignore -v apps/stoka/coverage/example.txt || true`: matched `apps/stoka/.gitignore:6:/coverage/`.
- `git check-ignore -v packages/ui/coverage/example.txt || true`: matched `.gitignore:9:packages/*/coverage/`.

## A9.2 Workspace Lockfile

Changes:

- Ran `npm install --package-lock-only --ignore-scripts`.
- `package-lock.json` now contains:
  - `node_modules/@trada/contracts` as a workspace link to `trada/foundation/contracts`.
  - `trada/foundation/contracts` package metadata.

Diff scope:

- No dependency version churn was introduced.
- No `node_modules` files are tracked in `git status --short`.
- `npm install --package-lock-only --ignore-scripts` reported existing audit findings: 12 vulnerabilities. No `npm audit fix` was run because that would be outside A9.2 scope.

## A9.3 Validation / Test Hang Diagnosis

Baseline:

- `npm run check:boundaries`: passed.
- `npm run lint`: passed across workspaces.
- `npm run test`: attempted; FormDesk passed, then Stoka showed a transient `planPickupFlow` file-level failure and did not reach a final summary before manual stop, exit 130.
- `npm run build`: passed across workspaces.

Diagnosis:

- `timeout` and `gtimeout` are not installed in this environment, so hung commands were managed through the Codex command session and stopped manually when needed.
- The visible `tests/integration/planPickupFlow.test.ts` failure did not reproduce when the file was run directly.
- The full Stoka suite passed with verbose output and explicit Vitest timeouts: 69 files, 418 tests, duration about 426.73s.
- Focused shipment backend validation passed.
- Required investigation file created: `docs/architecture/stoka-test-hang-investigation.md`.

A10 proceed decision:

- Answer: yes.
- Reason: A9.1 and A9.2 hard gates passed, strict boundaries pass, `package-lock.json` contains `trada/foundation/contracts`, Stoka build/server validation passes, full Stoka verbose tests pass, and focused shipment validation can run.

## A10 Shipment Backend Boundary

## Current Shipment Flow

### List

`shipmentRoutes.ts` -> `listShipments()` -> `listActiveShipments()`.

Status before A10 edits: list SQL already lives in `shipmentRepository.ts`.

### Create

`shipmentRoutes.ts` -> `createShipment()` -> service validates product, reads active warehouse port name, computes dates, inserts shipment row with raw SQL, writes operation log.

Status before A10 edits: warehouse port lookup, shipment code lookup, and shipment insert SQL still live in `shipmentService.ts`.

### Update

`shipmentRoutes.ts` -> `updateShipment()` -> service reads existing shipment with raw SQL, merges/validates input, computes dates, updates shipment row with raw SQL, writes operation log.

Status before A10 edits: find and update SQL still live in `shipmentService.ts`.

### Delete

`shipmentRoutes.ts` -> `deleteShipment()` / `deleteShipments()` -> service reads existing shipment with raw SQL, deletes with raw SQL, writes operation log. Bulk delete keeps transaction orchestration in service.

Status before A10 edits: find and delete SQL still live in `shipmentService.ts`.

### Reminder Notification

`shipmentRoutes.ts` -> `notifyShipmentInventoryReminder()` -> service reads existing shipment with raw SQL, returns it unchanged if already acknowledged, otherwise updates reminder fields with raw SQL and writes operation log.

Status before A10 edits: find and reminder update SQL still live in `shipmentService.ts`.

## A10 Extraction Mapping

| Service Responsibility | Repository Function | Status | Notes |
|---|---|---|---|
| list active shipments | `listActiveShipments` | extracted before A10, retained | Route response remains `{ rows }`. |
| generate shipment code | `listShipmentCodesByPrefix` | extracted | Service still owns prefix construction and max-sequence business logic. |
| get active warehouse port name | `findActiveWarehousePortNameById` | extracted | Repository distinguishes missing warehouse from empty port; service still emits `仓库已停用` and fallback `未设置`. |
| create shipment | `insertShipment` | extracted | Service still validates product/warehouse, computes dates, builds payload, and writes operation log. |
| update shipment | `findShipmentById`, `updateShipmentById` | extracted | Service still merges input, validates product/warehouse, computes dates, and writes operation log. |
| reminder notification flag | `findShipmentById`, `markShipmentInventoryReminderNotified` | extracted | Service still returns already-notified rows unchanged and writes operation log only for new notifications. |
| delete shipment | `findShipmentById`, `deleteShipmentById` | extracted | Service still checks existence, preserves transaction orchestration for bulk delete, and writes operation log. |

Post-A10 shape:

- `shipmentRoutes.ts`: HTTP route wiring, auth middleware, request parsing, response shape, and `next(error)`.
- `shipmentService.ts`: validation, date/timing calculation, product/warehouse checks, operation log orchestration, transaction orchestration, and repository calls.
- `shipmentRepository.ts`: shipment persistence SQL and row-returning persistence helpers.
- `shipmentXlsxService.ts`: left unchanged, preserving import/export behavior.

A10 scope confirmations:

- No frontend UI files were changed during A10.
- No endpoint paths, request body shapes, or response body shapes were intentionally changed.
- No database schema files or migrations were changed.
- `withAutomaticCalculation` call sites stayed in `shipmentRoutes.ts`.
- Operation log calls stayed in `shipmentService.ts`.

## Commands Run

| Phase | Command | Exit Code | Result | Notes |
|---|---:|---:|---|---|
| A9.1 | `node --test trada/tooling/scripts/check-boundaries.test.mjs` | 1 | failed as expected | Red state: source `apps/stoka/server/modules/coverage/coverageRoutes.ts` was not scanned before the fix. |
| A9.1 | `node --test trada/tooling/scripts/check-boundaries.test.mjs` | 0 | passed | Guard test passed after scanner fix. |
| A9.1 | `node --check trada/tooling/scripts/check-boundaries.mjs` | 0 | passed | Syntax check passed. |
| A9.1 | `npm run check:boundaries` | 0 | passed | Strict boundary check passed; scanned 194 source files. |
| A9.1 | `node trada/tooling/scripts/check-boundaries.mjs --strict` | 0 | passed | Direct strict invocation passed; scanned 194 source files. |
| A9.1 | `git diff --check` | 0 | passed | No whitespace errors. |
| A9.1 | `git check-ignore -v apps/stoka/server/modules/coverage/coverageRoutes.ts || true` | 0 | passed | No output; source file not ignored. |
| A9.1 | `git check-ignore -v apps/stoka/server/modules/coverage/coverageService.ts || true` | 0 | passed | No output; source file not ignored. |
| A9.1 | `git check-ignore -v coverage/example.txt || true` | 0 | passed | Root generated coverage path ignored. |
| A9.1 | `git check-ignore -v apps/stoka/coverage/example.txt || true` | 0 | passed | App generated coverage path ignored. |
| A9.1 | `git check-ignore -v packages/ui/coverage/example.txt || true` | 0 | passed | Package generated coverage path ignored. |
| A9.2 | `npm install --package-lock-only --ignore-scripts` | 0 | passed | Lockfile-only install completed; npm reported 12 existing vulnerabilities. |
| A9.2 | `grep -n "trada/foundation/contracts" package-lock.json` | 0 | passed | Found workspace link and package metadata entries. |
| A9.2 | `git diff -- package-lock.json package.json trada/foundation/contracts/package.json` | 0 | passed | Lockfile contains only contracts workspace additions; package.json includes strict boundary script from A9.1. |
| A9.2 | `git diff --check` | 0 | passed | No whitespace errors. |
| A9.2 | `git status --short \| rg 'node_modules\|package-lock\|package.json\|trada/foundation/contracts'` | 0 | passed | Showed package changes and untracked contracts package only; no `node_modules` entries. |
| A9.3 | `command -v timeout` | 1 | unavailable | No Unix `timeout` wrapper in this environment. |
| A9.3 | `command -v gtimeout` | 1 | unavailable | No GNU timeout wrapper in this environment. |
| A9.3 | `npm run check:boundaries` | 0 | passed | Strict boundary check passed; scanned 194 source files. |
| A9.3 | `npm run lint` | 0 | passed | Workspace lint passed. |
| A9.3 | `npm run test` | 130 | stopped | FormDesk passed; Stoka showed a `planPickupFlow` file-level failure and did not reach final summary before manual stop. |
| A9.3 | `npm run build` | 0 | passed | Full workspace build passed. |
| A9.3 | `npm --workspace ./apps/stoka run test:run -- --reporter=verbose tests/integration/planPickupFlow.test.ts --testTimeout=10000 --hookTimeout=10000` | 0 | passed | Visible failing file passed in isolation; 12 tests. |
| A9.3 | `npm --workspace ./apps/stoka run test:run -- --reporter=verbose --testTimeout=10000 --hookTimeout=10000` | 0 | passed | Full Stoka suite passed; 69 files, 418 tests. |
| A9.3 | `npm --workspace ./apps/stoka run test:run -- --reporter=verbose server/modules/shipment` | 0 | passed | Focused shipment repository test passed. |
| A9.3 | `npm --workspace ./apps/stoka run build:server` | 0 | passed | Stoka server TypeScript build passed. |
| A9.3 | `npm --workspace ./trada/foundation/contracts run lint` | 0 | passed | Contracts package TypeScript lint passed. |
| A9.3 | `npm --workspace ./packages/ui run lint` | 0 | passed | UI package TypeScript lint passed. |
| A9.3 | `npm --workspace ./apps/formdesk run build:server` | 0 | passed | FormDesk server TypeScript build passed. |
| A9.3 | `npm --workspace ./apps/platform run build:server` | 0 | passed | Platform server TypeScript build passed. |
| A10 | `npm --workspace ./apps/stoka run test:run -- --reporter=verbose server/modules/shipment/shipmentRepository.test.ts` | 1 | failed as expected | Red state: newly specified repository functions did not exist yet. |
| A10 | `npm --workspace ./apps/stoka run test:run -- --reporter=verbose server/modules/shipment/shipmentRepository.test.ts` | 0 | passed | Repository helper tests passed after implementation; 8 tests. |
| A10 | `npm --workspace ./apps/stoka run build:server` | 0 | passed | Stoka server TypeScript build passed after service wiring. |
| A10 | `npm run check:boundaries` | 0 | passed | Strict dependency boundary check passed; scanned 194 source files. |
| A10 | `npm --workspace ./apps/stoka run test:run -- server/modules/shipment` | 0 | passed | Focused shipment backend tests passed; 8 tests. |
| A10 | `git diff --check` | 0 | passed | No whitespace errors. |
| A10 | `npm --workspace ./apps/stoka run build` | 0 | passed | Full Stoka build passed. |
| Final | `npm run check:boundaries` | 0 | passed | Strict boundary check passed; scanned 194 source files. |
| Final | `npm run lint` | 0 | passed | Workspace lint passed. |
| Final | `git diff --check` | 0 | passed | No whitespace errors. |
| Final | `npm run test` | 0 | passed | FormDesk: 13 files, 200 tests; Stoka: 69 files, 425 tests; Platform and ops tests passed, Platform Vitest: 8 files, 109 tests. |
| Final | `npm run build` | 0 | passed | Full workspace build passed. |
| Final | `git diff --check` | 0 | passed | Final whitespace check passed after report updates. |

## Risks and Follow-ups

- The worktree still contains uncommitted A5.1-A9 changes from the previous sequence; this report treats them as current state and avoids reverting them.
- Tracked `.env.production` paths remain owner-review items. Their contents were not opened or printed.
- `npm install --package-lock-only --ignore-scripts` reported 12 audit vulnerabilities. They were not changed in this phase.
- Default Stoka test output can look hung because the suite is slow and the default reporter emits sparse progress. Use verbose Stoka test runs for reliable progress until the script is improved.
- A10 intentionally did not move SQL inside `shipmentXlsxService.ts`; the plan explicitly forbids rewriting XLSX import/export flows.

## Safe to Proceed to Design System Work?

Answer: yes.

Reason: A9.1 and A9.2 hard gates passed; A9.3 produced a usable Stoka test diagnosis and final full root tests passed; A10 completed the shipment backend vertical slice without frontend UI, API behavior, or schema changes; final strict boundary, lint, test, build, and diff checks passed.
