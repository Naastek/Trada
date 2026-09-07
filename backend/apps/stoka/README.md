# Stoka API

Stoka API owns Stoka's PostgreSQL data, role permissions, operation logs, backups, customer/product/warehouse master data, plans, orders, inventory, shipments, calculation results, and import/export flows.

PassAuth platform administrators always receive the effective Stoka `admin` role, all Stoka permissions, and unrestricted customer scope. Stoka-local roles, overrides, and scopes remain authoritative for ordinary accounts.

These business records must not move into FormDesk, Platform/PassAuth, `packages/shared`, or `packages/contracts`.

Stoka owns a dedicated Feishu Bitable connector. Configure it in Stoka system settings (`?view=settings&section=feishu`); `STOKA_FEISHU_*` env vars are fallback only. Do not reuse Seal or Expenses credentials. Mock mode is development/test only; production rejects it and placeholder secrets.

Every authenticated entry to Stoka (including a hard refresh) triggers one source refresh after the workspace loads. It syncs all fully configured tables in system scope, while recording the actual entering user and `login` trigger in Stoka audit logs. This trigger does not grant connector-settings or manual-sync permission. If any configured table lacks required mappings, the entry refresh is skipped; complete runs report only `success`, `partial`, or `failed` to the caller, without source rows, mappings, counts, or other customers' data. Concurrent entries in one API process share one in-flight refresh; the connector settings row lock also serializes it with manual sync and other API processes.

## Local Run

```bash
npm --workspace ./backend/apps/stoka run dev
```

Default API port is `3000`. Configure server-only values in `backend/apps/stoka/.env` from `.env.example`.

For local full-stack development from the repo root:

```bash
npm run dev:stoka
```

## Production static files

The production container contains the Stoka API and migrations only. The release controller builds Stoka Web once on the host, keeps the active files in the `live` child of a dedicated stable host directory, and passes that parent as `STOKA_STATIC_PARENT` to Docker Compose. Compose mounts the parent read-only at `/app/frontend-static`; the API serves `/app/frontend-static/live` through the existing Stoka routes.

The parent directory itself must stay in place. Frontend cutover replaces only its `live` child, so the running container resolves the new directory without a restart. A frontend-only release therefore does not run Stoka migrations or seed; those still run when the application container starts. The production path is supplied by the repository-external deploy environment and must not be added to this repository.

## Database Commands

```bash
npm --workspace ./backend/apps/stoka run db:generate
npm --workspace ./backend/apps/stoka run db:migrate
npm --workspace ./backend/apps/stoka run db:seed
```

## Validation

Read-only supply-demand table endpoints use `/trada/stoka/api/inspection/supply-demand-table/{query,detail,export}` with independent permission and customer-scope checks. Snapshot, forecast, export and isolated acceptance details: [supply-demand table](../../../docs/development/stoka-supply-demand-table.md).

```bash
npm --workspace ./backend/apps/stoka run test:run
npm --workspace ./backend/apps/stoka run lint
npm --workspace ./backend/apps/stoka run build
```

Full business rules are in `../../../docs/domain/stoka-rules.md`.

## Isolated inventory-date history-gap acceptance

Use synthetic current balances dated August 6 with older August 1 snapshots whose quantities differ. The fixture refuses a configured `DATABASE_URL` and non-development/test environments; it uses only a new in-memory database. Run in separate terminals from the repository root:

```bash
NODE_ENV=development STOKA_DATE_DEMO_API_PORT=3237 STOKA_DATE_DEMO_WEB_PORT=5237 env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-inventory-effective-date.ts --history-gap
STOKA_DEV_SERVER_URL=http://127.0.0.1:3237 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3237 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5237 --strictPort
```

Open <http://127.0.0.1:5237/api/inventory-date-demo/login> as `inventory-date-demo` (development cookie login, no password), select the two `DATE-DEMO` inventories and correct the date to `2026-09-01`. Expect both dates to save while current quantities stay at 100/50 tons. The August 1 historical snapshots remain unchanged, and a subsequent date correction supersedes only the previous correction. Open <http://127.0.0.1:5237/api/inventory-date-demo/readonly> as `inventory-date-readonly` to verify read-only access. Health: <http://127.0.0.1:3237/api/health>.

Stop these two task-owned processes with Ctrl+C to clean up; the API deletes its temporary workbook and discards all in-memory data. Restarting the same commands restores the baseline without accumulating records. The port overrides allow other acceptance sessions to keep running.

For a disposable local PostgreSQL 16 check of a 16-row mixed batch, historical reads, repeated corrections, rollback and microsecond ordering:

```bash
NODE_ENV=test env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/inventory-effective-date-postgres-check.ts
```

This command creates a uniquely named, ownership-labelled container with tmpfs storage and a random local port, then removes only that container on completion or interruption. It never connects to an existing business database.

## Isolated Feishu order-ID acceptance

This development/test-only fixture uses a disposable in-memory database and synthetic Feishu records; it never connects to a real database or Feishu. `DATABASE_URL` must be unset. Run these in separate terminals from the repository root:

```bash
NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-feishu-order-identity.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3198 npm --workspace ./frontend/apps/stoka run dev -- --port 5198 --strictPort
```

Open <http://127.0.0.1:5198/api/order-identity-demo/login> to enter as `identity-demo` (Mock administrator; no password). Click “同步计划和订单”; the plan is `identity-plan-zero` (0 boxes), and orders `identity-order-A` / `identity-order-B` share customer, warehouse, product and date (100 boxes each, 3.200 tons total). Repeating sync must preserve two distinct orders and the zero plan. The existing plan/order workspace is the verification UI; no new production endpoint or UI control is required.

For update/deletion checks, an authenticated POST to `/api/order-identity-demo/phase/updated` changes only Mock order B to 200 boxes; `/phase/deleted` additionally removes Mock order A from the source. Then run the normal sync: expect 4.800 tons across two orders, or 3.200 tons across one order, respectively. `/phase/baseline` restores the initial Mock source. These fixture endpoints exist only in the explicitly launched script. Stop both terminal processes with Ctrl+C to clean up; all fixture business data disappears when the API process stops, and restarting resets it without touching user data.

## Isolated plan-amplification acceptance

Run these commands from the repository root in separate terminals. This fixture only uses a disposable in-memory database, rejects non-development/test environments and a configured `DATABASE_URL`, and never contacts real Feishu or business databases:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-plan-scenario.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3186 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3186 npm --workspace ./frontend/apps/stoka run dev -- --port 5186 --strictPort
```

Open <http://127.0.0.1:5186/api/scenario-demo/login> as `scenario-demo`, or append `?role=reader` for `scenario-reader` (read-only). Both use development-only cookie login without a password. The `SCENARIO-` records include three customers, three products, three warehouses, four plans (one customer has two monthly plans), six warehouse splits and three dated orders.

Check the global hover summary, customer tabs, four inline quantities, saving a plan amplification and refreshing, and the setting entry inside “计划与订单”. Saved plans use customer/month/product identity, grouped quantity headers and column filters with a bottom condition/sort summary; right-click a row (or press Shift+F10) to edit, adjust amplification or view permitted history. Filter by warehouse and check that bulk selection counts plans rather than warehouse rows. The read-only account can inspect the workbench but cannot save amplification. A stale editing revision must be rejected. The API health endpoint is <http://127.0.0.1:3186/api/health>.

For plan/order table filters, sorting and plan achievement, add `--plan-order-tables` to the API command. This optional fixture adds previous-month 92%/120% warehouse comparisons, a zero plan, and scoped read-only identities. See [plan/order table acceptance](../../../docs/development/stoka-plan-order-tables.md) for expected totals, account links and cleanup.

Use `--verify-transactions` with the API command to verify the fixture and save/rollback behavior without opening a listener. Stop the API process with Ctrl+C to discard all sample data; restart to restore the baseline without accumulating records. Stop the frontend separately with Ctrl+C.

## Isolated management-page acceptance

The customer/product management and operation-log fixture uses a new in-memory database on every launch, with synthetic records only. It refuses environments other than development/test and refuses a configured `DATABASE_URL`. From the repository root, run in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-management-ui.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3197 npm --workspace ./frontend/apps/stoka run dev -- --port 5197 --strictPort
```

Open <http://127.0.0.1:5197/api/management-demo/login> for the synthetic administrator, or <http://127.0.0.1:5197/api/management-demo/login/planner> for the planner restricted to the north customer. No password is required; these development-only endpoints issue an httpOnly fixture cookie. The API health endpoint is <http://127.0.0.1:3197/api/health>.

Use <http://127.0.0.1:5197/api/management-demo/login/readonly> to inspect customer/product management without write permissions. The fixture includes a 30-day consumption lookback parameter and the hidden legacy safety-stock parameter. Check top tabs and URL restoration, compact supply choices with separated save actions, inline product save/cancel and unsaved-switch protection, then change the lookback in system settings and inspect the expandable calculation explanation in the inventory matrix. Repeating the setup starts a fresh in-memory baseline; no real business database is used.

The fixed `MGMT-` records include two customers, four product specifications (active, inactive and pending), two warehouses, customer supply/substitution rules, a 60/40 split template, and three operation actors. Inventory examples show 100 tons on hand with 20 allocated and 5 frozen (75 available), and 50 tons fully available. Check customer sections and unsaved-switch protection, edit a product, reload to retain selection, then filter the resulting logs by operator and export. Stop the API with Ctrl+C to discard all sample data; restarting restores the baseline without accumulating duplicates. Stop the frontend separately with Ctrl+C.

## Isolated customer-preference acceptance

This fixture uses synthetic `CUSTOMER-PREF-DEMO` records in a fresh in-memory database and rejects a configured `DATABASE_URL` or environments other than development/test. It never connects to real PassAuth, Feishu or business databases. From the repository root, run in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-customer-preferences.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3217 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3217 npm --workspace ./frontend/apps/stoka run dev -- --port 5217 --strictPort
```

Open <http://127.0.0.1:5217/api/customer-preferences-demo/login?user=alice>. Change the query to `user=bob` for a user restricted to customer A or `user=viewer` for a business-read-only user who can still edit personal preferences. The development-only login issues an httpOnly cookie; no password is needed. All three users can read the team customer-preference directory. The API health endpoint is <http://127.0.0.1:3217/api/health>.

Select responsibility and default customers independently, reorder and save, inspect the team directory, then enter “计划与订单” to verify the ordered default group, individual customer and all-customer views. Switching users must preserve each user's settings and must not expand business-data access. The fixture contains three customers, one plan and one distinct synthetic Feishu order per customer.

Add `--verify-transactions` to the API command to validate the fixture and rollback without a listener. Stop the API with Ctrl+C to discard all sample data; restarting restores the baseline with no accumulation. Stop the frontend separately with Ctrl+C.

## Isolated whole-package plan and order acceptance

The `ORDER-PLAN-DEMO` fixture creates a fresh in-memory database, rejects a configured `DATABASE_URL` and non-development/test environments, and never contacts a business database or Feishu. Run from the repository root in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-order-plan-inventory.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3231 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3231 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5231 --strictPort
```

Open <http://127.0.0.1:5231/api/order-plan-demo/login> as `order-plan-demo`, or <http://127.0.0.1:5231/api/order-plan-demo/readonly> as `order-plan-reader`. Both use development-only cookie login without a password. Health: <http://127.0.0.1:3231/api/health>.

The fixture has two customers sharing one warehouse and 10kg/box SKU, with separate 100-box monthly plans and distinct Feishu-originated orders on the 7th and 10th. A separate 20kg/barrel SKU has a 50-barrel monthly plan. Inventory is the closing balance on the 6th. In “全盘透视”, compare matrix cells with their order/plan details; in “计划与订单”, select “全部客户” and inspect each customer's own takeover date. Change a draft amplification to 150% and compare its server preview with the saved plan quantities. The preview is read-only, enforces customer permissions and the opening plan revision, and never saves a draft. A failed preview remains unknown with a retry instruction; it does not show a locally multiplied estimate.

Add `--verify` to the API command for the fixture's HTTP permission and forecast-reader checks. This starts only temporary test listeners. The independent hand-calculated regression is `tests/integration/planPackageForecast.test.ts`. Stop these two task-owned processes with Ctrl+C to clean up; the API discards all in-memory data, and restarting restores the original examples without accumulating records.

New user-facing messages are limited to blocking invalid package data and failed preview reads; they appear only in the relevant error state. No permanent explanatory text or production seed was added to the business pages.
