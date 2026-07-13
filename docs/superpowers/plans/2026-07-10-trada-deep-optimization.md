# Trada Deep Optimization Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix every confirmed High, Medium, and Low issue from the 2026-07-10 Trada full-stack audit, then review, verify, deploy, and smoke-test production.

**Architecture:** Work is partitioned by file ownership so independent leaf agents can run concurrently without editing the same files. Each behavior change follows red-green-refactor; one root-owned commit is created only after independent review and full verification because the post-commit hook deploys production.

**Tech Stack:** Node.js 22+, TypeScript 5.9, React 19, Vite 8, Express, Drizzle ORM, SQLite/Postgres, Vitest 4, shell/Node ops tests.

## Global Constraints

- Preserve FormDesk, Stoka, Seal, and PassAuth data and permission boundaries from `AGENTS.md`.
- Do not delete or rewrite production data, applied migrations, generated `dist/`, secrets, backups, or server configuration outside the repository.
- Write and run a failing regression test before production code for every behavior change.
- Common modal, state, shell, and permission UI must use `@trada/ui`; check all four applications when shared UI changes.
- Keep the z-index ladder exactly `mobile-header(120) < modal(1000) < popover(2147483000) < session-gate(2147483600)` so an expired session cannot leave an older portal interactive above the hard gate.
- Preserve native confirmation only for browser unload/navigation where asynchronous Modal cannot satisfy the browser contract.
- Do not use `npm audit fix --force`; do not downgrade Drizzle; production runtime packages stay in `dependencies`, build/test-only packages move to `devDependencies`.
- Leaf agents must not commit. The root agent makes one final commit after review and verification so production deploys once.
- End every worker report with files changed, tests run including observed red/green results, and remaining issues.

---

### Task 1: Stoka data correctness, permissions, validation, calculation audit, and backup scheduling

**Files:**
- Modify: `backend/apps/stoka/server/modules/shipment/shipmentService.ts`
- Modify: `backend/apps/stoka/server/modules/actualPickup/actualPickupService.ts`
- Modify: `backend/apps/stoka/server/modules/calculation/calculationService.ts`
- Modify: `backend/apps/stoka/server/modules/calculation/calculationRoutes.ts`
- Modify: `backend/apps/stoka/server/modules/calculation/autoCalculation.ts`
- Modify: `backend/apps/stoka/server/modules/warehouseInventory/warehouseInventoryService.ts`
- Modify: `backend/apps/stoka/server/modules/inspection/inspectionService.ts`
- Modify: `backend/apps/stoka/server/modules/masterData/masterDataService.ts`
- Modify: `backend/apps/stoka/server/modules/auth/permissions.ts`
- Modify: `backend/apps/stoka/server/modules/platformAdminRoutes.ts`
- Modify: `backend/apps/stoka/server/modules/backupRoutes.ts`
- Modify: `backend/apps/stoka/server/modules/parameterRoutes.ts`
- Modify/Create: focused helpers under `backend/apps/stoka/server/modules/shared/`
- Modify/Create: backup scheduler/service files under `backend/apps/stoka/server/modules/`
- Modify: `backend/apps/stoka/server/createApp.ts`
- Test: focused files under `backend/apps/stoka/tests/integration/`

**Interfaces:**
- Produce one reusable predicate equivalent to `isNull(inventoryEnteredAt) && isNull(inventoryEntrySnapshotId)` for pending arrivals.
- Produce strict calendar-date and `numeric(12,3)` quantity validators returning stable 400 errors.
- Produce `runCalculation(input, { trigger: 'manual' | 'automatic', actorId? })` behavior that records an operation log keyed by run ID.
- Produce an injectable backup scheduler with daily execution, retention cleanup, failed backup records, and alert/audit hooks.

- [ ] **Step 1: Write failing regression tests**

Add tests equivalent to:

```ts
expect(markerOnlyShipment.futureArrivalTons).toBe(0)
expect(markerOnlyShipment.availableTons).toBe(16)
expect(await requestAsJessie('/api/backups')).toHaveProperty('status', 403)
expect(await requestAsJessie('/api/parameters/x').patch({ value: 1 })).toHaveProperty('status', 403)
expect(await postCrossFamilyBinding()).toHaveProperty('status', 400)
expect(await readBinding()).toBeNull()
expect(await postCalculation({ today: '2026-02-31' })).toHaveProperty('status', 400)
expect(await postShipment({ quantityTons: 0.0004 })).toHaveProperty('status', 400)
expect(await operationLogFor(runId)).toMatchObject({ objectId: runId, trigger: 'manual' })
expect(forecast.latestWarehouseDate).toBe('2026-06-15')
```

Use fake time and injected scheduler/IO in backup tests to assert one scheduled run, retention deletion, and a persisted failed record plus alert on failure.

- [ ] **Step 2: Run tests and verify RED**

Run:

```bash
npm --workspace ./backend/apps/stoka run test:run -- tests/integration/planPickupFlow.test.ts tests/integration/platformAdmin.test.ts tests/integration/masterData.test.ts tests/integration/operationsApi.test.ts tests/integration/calculationFlow.test.ts tests/integration/customerPlanForecast.test.ts tests/integration/backup.test.ts
```

Expected: each new assertion fails for the audited baseline behavior, not setup or syntax errors.

- [ ] **Step 3: Implement minimal fixes**

Use a shared pending-arrival predicate in every audited query; reject sensitive overrides and add route-level admin checks; wrap binding plus substitute writes in `db.transaction`; validate real calendar dates, scale three, and `numeric(12,3)` maximum before writes; log manual/automatic calculations; derive `latestWarehouseDate` from ISO-week Monday; extract backup creation from the HTTP route so scheduler and route share identical snapshot/checksum logic.

- [ ] **Step 4: Run focused and full Stoka backend tests GREEN**

```bash
npm --workspace ./backend/apps/stoka run test:run -- tests/integration/planPickupFlow.test.ts tests/integration/platformAdmin.test.ts tests/integration/masterData.test.ts tests/integration/operationsApi.test.ts tests/integration/calculationFlow.test.ts tests/integration/customerPlanForecast.test.ts tests/integration/backup.test.ts
npm --workspace ./backend/apps/stoka run test:run
```

Expected: zero failures and no unhandled rejections.

### Task 2: Cross-application backend authentication, secrets, timeouts, and profile consistency

**Files:**
- Modify/Test: `backend/apps/platform/server/env.ts` and Platform env/auth tests
- Modify/Test: `backend/apps/formdesk/server/runtimeConfig.ts` and runtime config tests
- Modify/Test: `backend/apps/stoka/server/env.ts` and env tests
- Modify/Test: `backend/apps/seal/server/runtimeConfig.ts` and runtime config tests
- Modify/Test: `packages/shared/src/moduleAccess.ts` and shared tests
- Modify/Test: FormDesk, Stoka, and Seal authentication error handlers
- Modify/Test: `backend/apps/platform/server/moduleAdminClient.ts`
- Modify/Test: `backend/apps/platform/server/createApp.ts`
- Modify/Test: `backend/apps/platform/server/db/repository.ts`

**Interfaces:**
- Production secrets reject known placeholders and values whose UTF-8 byte length is less than 32.
- Upstream explicit 401/403 statuses survive; upstream network/parse errors become 502 and configured timeouts become 504.
- Module HTTP calls use an injected timeout, defaulting to a finite production-safe duration.
- Profile mutation keeps local state unchanged if module provisioning fails, records a failed synchronization audit, and compensates already-updated modules where possible.

- [ ] **Step 1: Add failing tests for weak secrets and upstream failures**

```ts
expect(() => loadProductionEnv({ SESSION_SECRET: 'x' })).toThrow(/32/)
expect(() => loadProductionEnv({ BRIDGE_SECRET: 'change-me' })).toThrow(/placeholder/i)
expect(await apiWithVerifierError(Object.assign(new Error('denied'), { status: 403 }))).toHaveProperty('status', 403)
expect(await apiWithVerifierError(new Error('upstream unavailable'))).toHaveProperty('status', 502)
expect(await apiWithNeverResolvingFetch()).toHaveProperty('status', 504)
```

For profile PATCH, inject a failing module provision call and assert the previous local display name remains, a failure audit exists, and successful earlier module changes receive compensation.

- [ ] **Step 2: Verify RED in shared and four backend suites**

Run focused `runtimeConfig`, `env`, `auth`, `createApp`, `moduleConnectionDiagnostics`, and `idManager` test files. Expected: failures match the audited weak-secret, status mapping, timeout, and partial-write behavior.

- [ ] **Step 3: Implement strict configuration and integration behavior**

Normalize verifier errors into a typed shared error without losing status/cause; use `AbortSignal.timeout` or an injected AbortController; stage/compensate profile provisioning before the local SQLite transaction and always audit failed synchronization without storing sensitive values.

- [ ] **Step 4: Run focused tests and all Platform/FormDesk/Seal backend suites GREEN**

```bash
npm --workspace ./backend/apps/platform run test:run
npm --workspace ./backend/apps/formdesk run test:run
npm --workspace ./backend/apps/seal run test:run
```

Expected: zero failures; Task 1 owns the final full Stoka backend run.

### Task 3: Shared UI, Platform, and FormDesk UX correctness

**Files:**
- Modify/Test: `frontend/packages/ui/src/surfaces.tsx`, `controls.tsx`, `shell.tsx`, `sessionGuard.ts`, shared styles and guards
- Modify/Test: `frontend/apps/platform/src/App.tsx`, `components/AccountTable.tsx`, `routes/IdManager.tsx`, styles and tests
- Modify/Test: `frontend/apps/formdesk/src/App.tsx`, `App.css`, tests

**Interfaces:**
- Shared Modal initially focuses a meaningful control, traps Tab, closes on Escape when permitted, and restores the opener.
- AppShell mobile menu defaults to a visible icon without changing unrelated IconButton callers.
- Logout rejects non-2xx/network failures and retains current-user UI with a retryable error.
- Row keyboard selection runs only when `event.target === event.currentTarget`.
- Reusable shared promise-based confirmation uses Modal; browser unload confirmation remains native.

- [ ] **Step 1: Add RED tests**

```tsx
expect(document.activeElement).toBe(screen.getByRole('button', { name: /重新登录/ }))
await user.tab()
expect(dialog).toContainElement(document.activeElement)
await user.keyboard('{Enter}')
expect(onResetPassword).toHaveBeenCalledTimes(1)
expect(onSelectAccount).not.toHaveBeenCalled()
expect(screen.getByRole('alert')).toHaveTextContent(/退出失败|请重试/)
expect(screen.getByRole('navigation')).not.toBeVisibleAtMobileWidth()
```

Add mutation failure tests for FormDesk signing/master-data actions and confirmation-dialog tests replacing native confirms except unsaved browser navigation.

- [ ] **Step 2: Run shared, Platform, and FormDesk tests RED**

```bash
npm --workspace ./frontend/packages/ui run test:run
npm --workspace ./frontend/apps/platform run test:run -- src/App.test.tsx
npm --workspace ./frontend/apps/formdesk run test:run -- src/App.test.tsx
```

- [ ] **Step 3: Implement minimal accessible/shared behavior**

Enhance Modal focus lifecycle; add a shared confirmation hook/component; explicitly choose correct mobile icon contrast; remove FormDesk shell/sidebar overrides that defeat shared mobile rules; guard nested row controls; surface rejected mutations and logout failures without fake success; migrate Platform/FormDesk native confirmations to shared Modal except synchronous unload.

- [ ] **Step 4: Run three complete frontend suites GREEN**

Run shared UI, Platform frontend, and FormDesk frontend full test suites. Expected: zero failures and the UI guard rejects local shell/modal z-index regressions.

### Task 4: Stoka and Seal UX, retry safety, page ownership, and state handling

**Files:**
- Modify/Test: `frontend/apps/stoka/src/hooks/useAppData.ts`, API client, logs/system pages, entry pages, state components, responsive styles, tests
- Modify/Test: `frontend/apps/seal/src/App.tsx`, `App.css`, API state helpers, tests

**Interfaces:**
- Operation logs and backup lists load only on their owning view and expose 500/network failures as shared ErrorState with retry.
- Customer plan and order rows expose an object-scoped history drilldown backed by validated `objectType`/`objectId` query parameters instead of forcing users to search the global log table.
- Local Stoka state wrappers are removed in favor of `@trada/ui/states` with accessible alert semantics.
- Seal draft creation stores a created case ID before follow-up uploads/layer saves so retry reuses the same ID.
- Draft/archive pages do not expose disabled final-submit actions; timestamps render in the project locale.
- Seal production build no longer emits the oversized single-chunk warning; split the heavy PDF/document vendor path without changing runtime behavior.

- [ ] **Step 1: Add RED tests**

```tsx
expect(fetchOperationLogs).not.toHaveBeenCalledOnUnrelatedView()
expect(fetchOperationLogs).toHaveBeenCalledWith({ objectType: 'customer_order', objectId: orderId })
expect(screen.getByRole('alert')).toHaveTextContent(/备份.*加载失败/)
expect(createCase).toHaveBeenCalledTimes(1)
expect(saveLayers).toHaveBeenCalledTimes(2)
expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
expect(screen.getByText(/2026\/06\/18/)).toBeInTheDocument()
```

Add logout failure tests, shared-confirm migration tests, and static z-index/mobile header guards.

- [ ] **Step 2: Run Stoka and Seal frontend tests RED**

```bash
npm --workspace ./frontend/apps/stoka run test:run
npm --workspace ./frontend/apps/seal run test:run
```

- [ ] **Step 3: Implement view-owned loading and retry-safe drafts**

Stop swallowing optionalRows 500 errors; fetch global logs/backups only for active owning pages; add plan/order row history actions that request object-scoped logs; use shared states; migrate native confirms; set mobile header to the shared 120 layer; persist the Seal case into local state immediately after POST before dependent requests; format dates with one helper; remove wrong-page actions and hardcoded modal z-index values; split Seal's heavy PDF/document vendor code so its production build has no chunk-size warning.

- [ ] **Step 4: Run both complete frontend suites GREEN**

Expected: zero failures and no console warnings from state updates after unmount.

### Task 5: Deployment, backup integrity, Nginx, dependencies, and documentation

**Files:**
- Modify/Test: `scripts/ops/deploy-production.sh` and `scripts/ops/*.test.mjs`
- Modify/Test: `scripts/ops/passauth-required-cutover.mjs`, `scripts/ops/delete-auth-user.mjs`
- Modify/Test: `docs/ops/nginx-trada-dual-app.conf`, `docs/ops/nginx-trada-dual-app.test.mjs`
- Modify: relevant `package.json` files and `package-lock.json`
- Modify: `docs/architecture/auth-boundaries.md`, `docs/product/BACKEND_FRONTEND_COVERAGE_STRATEGY.md`, `docs/checklists/ui-regression-checklist.md`, domain/ops docs affected by implementation

**Interfaces:**
- `wait_for_health NAME URL` retries boundedly and exits nonzero with the failing service name.
- Post-deploy public smoke uses the configured public base URL and verifies PassAuth plus three module shells without exposing secrets.
- SQLite backup validation returns size, SHA-256, and `quick_check=ok`; cutover refuses zero-byte/corrupt/mismatched artifacts before any mutation.
- Every Nginx location declaring `add_header` repeats the four baseline security headers.

- [ ] **Step 1: Add RED ops and config tests**

Add static/behavior tests asserting health polling, public smoke, Stoka compose healthcheck, zero-byte backup rejection, SQLite quick-check/checksum, and security headers in every location with `add_header`.

- [ ] **Step 2: Run ops tests RED**

```bash
npm run test:ops
```

Expected: new assertions fail against the baseline scripts/template.

- [ ] **Step 3: Implement bounded deployment and backup validation**

Use curl with explicit connect/max time, retry count, and service-labelled failure; add a Stoka Docker healthcheck; validate artifacts before apply/delete flows; repeat Nginx security headers in affected locations.

- [ ] **Step 4: Apply compatible dependency cleanup**

Move Vite and backend `tsx` packages used only for build/test to `devDependencies`; update compatible patched packages such as Vite, tsx, form-data, undici, and brace-expansion through npm so the lockfile remains authoritative. Do not force upgrades that change Drizzle major behavior.

- [ ] **Step 5: Synchronize current-state documentation and run checks GREEN**

Update role override, forecast date, backup automation, frontend coverage, native-unload exception, deployment health, and Nginx header facts. Run `npm run test:ops`, `npm audit --omit=dev --workspaces`, and path/link checks. Record any remaining dev-only advisory with dependency provenance.

### Task 6: Independent review, full verification, single deploy commit, and live acceptance

**Files:**
- Review all changed tracked files; do not edit ignored runtime artifacts.

- [ ] **Step 1: Generate a full diff package and dispatch fresh reviewers**

Review requirements include correctness, security, data integrity, frontend/API contract, accessibility, test quality, boundary compliance, and unnecessary scope. All Critical, High, Medium, and actionable Low findings must be fixed and re-reviewed.

- [ ] **Step 2: Run full verification from a clean command boundary**

```bash
npm run check:boundaries
npm run test
npm run lint
npm run build
git diff --check
```

Expected: every command exits 0. Re-run any previously flaky suite independently three times if it fails once before classification.

- [ ] **Step 3: Browser acceptance before commit**

Verify desktop and 390px mobile layouts for `/trada/`, `/trada/formdesk`, `/trada/stoka`, and `/trada/seal`; confirm visible mobile menu icons, hidden desktop sidebars, keyboard-contained dialogs, correct page actions, honest error states, and no console errors.

- [ ] **Step 4: Commit once and inspect deployment output**

```bash
git add <reviewed tracked files>
git commit -m "fix: harden Trada data flows and user experience"
```

The post-commit hook must complete deployment and new health gates successfully.

- [ ] **Step 5: Live production verification**

Read the private deployment origin from the external server-information directory / `TRADA_PUBLIC_ORIGIN`, then check its `/trada/` health, PassAuth and all module shells, asset versions, mobile menus, login/module switching, and representative API authorization/error paths. If any issue remains, dispatch a fresh fix Agent, rerun focused plus full verification, create a follow-up commit, and repeat live checks.
