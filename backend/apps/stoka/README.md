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
