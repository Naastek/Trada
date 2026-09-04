# Stoka API

Stoka API owns Stoka's PostgreSQL data, role permissions, operation logs, backups, customer/product/warehouse master data, plans, orders, inventory, shipments, calculation results, and import/export flows.

PassAuth platform administrators always receive the effective Stoka `admin` role, all Stoka permissions, and unrestricted customer scope. Stoka-local roles, overrides, and scopes remain authoritative for ordinary accounts.

These business records must not move into FormDesk, Platform/PassAuth, `packages/shared`, or `packages/contracts`.

Stoka owns a dedicated Feishu Bitable connector. Configure it in Stoka system settings (`?view=settings&section=feishu`); `STOKA_FEISHU_*` env vars are fallback only. Do not reuse Seal or Expenses credentials. Mock mode is development/test only; production rejects it and placeholder secrets.

## Local Run

```bash
npm --workspace ./backend/apps/stoka run dev
```

Default API port is `3000`. Configure server-only values in `backend/apps/stoka/.env` from `.env.example`.

For local full-stack development from the repo root:

```bash
npm run dev:stoka
```

## Database Commands

```bash
npm --workspace ./backend/apps/stoka run db:generate
npm --workspace ./backend/apps/stoka run db:migrate
npm --workspace ./backend/apps/stoka run db:seed
```

## Validation

```bash
npm --workspace ./backend/apps/stoka run test:run
npm --workspace ./backend/apps/stoka run lint
npm --workspace ./backend/apps/stoka run build
```

Full business rules are in `../../../docs/domain/stoka-rules.md`.

## Isolated Feishu order-ID acceptance

This development/test-only fixture uses a disposable in-memory database and synthetic Feishu records; it never connects to a real database or Feishu. `DATABASE_URL` must be unset. Run these in separate terminals from the repository root:

```bash
NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-feishu-order-identity.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3198 npm --workspace ./frontend/apps/stoka run dev -- --port 5198 --strictPort
```

Open <http://127.0.0.1:5198/api/order-identity-demo/login> to enter as `identity-demo` (Mock administrator; no password). Click “同步计划和订单”; the plan is `identity-plan-zero` (0 boxes), and orders `identity-order-A` / `identity-order-B` share customer, warehouse, product and date (100 boxes each, 3.200 tons total). Repeating sync must preserve two distinct orders and the zero plan. The existing plan/order workspace is the verification UI; no new production endpoint or UI control is required.

For update/deletion checks, an authenticated POST to `/api/order-identity-demo/phase/updated` changes only Mock order B to 200 boxes; `/phase/deleted` additionally removes Mock order A from the source. Then run the normal sync: expect 4.800 tons across two orders, or 3.200 tons across one order, respectively. `/phase/baseline` restores the initial Mock source. These fixture endpoints exist only in the explicitly launched script. Stop both terminal processes with Ctrl+C to clean up; all fixture business data disappears when the API process stops, and restarting resets it without touching user data.

## Isolated management-page acceptance

The customer/product management and operation-log fixture uses a new in-memory database on every launch, with synthetic records only. It refuses environments other than development/test and refuses a configured `DATABASE_URL`. From the repository root, run in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-management-ui.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3197 npm --workspace ./frontend/apps/stoka run dev -- --port 5197 --strictPort
```

Open <http://127.0.0.1:5197/api/management-demo/login> for the synthetic administrator, or <http://127.0.0.1:5197/api/management-demo/login/planner> for the planner restricted to the north customer. No password is required; these development-only endpoints issue an httpOnly fixture cookie. The API health endpoint is <http://127.0.0.1:3197/api/health>.

The fixed `MGMT-` records include two customers, four product specifications (active, inactive and pending), two warehouses, customer supply/substitution rules, a 60/40 split template, and three operation actors. Inventory examples show 100 tons on hand with 20 allocated and 5 frozen (75 available), and 50 tons fully available. Check customer sections and unsaved-switch protection, edit a product, reload to retain selection, then filter the resulting logs by operator and export. Stop the API with Ctrl+C to discard all sample data; restarting restores the baseline without accumulating duplicates. Stop the frontend separately with Ctrl+C.
