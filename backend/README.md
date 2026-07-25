# Trada Backend Workspaces

Backend API packages live under:

```txt
backend/apps/platform
backend/apps/formdesk
backend/apps/stoka
backend/apps/seal
backend/apps/expenses
```

Each backend app owns its runtime service, persistence access, uploads, operation logs, backups, business permission checks, and external integration state. Platform/PassAuth owns shared accounts, sessions, and App grants only; module business data and permissions remain in the owning business app.

Shared root packages have narrow roles:

```txt
packages/contracts       stable wire DTOs and schemas
packages/shared          App manifest and pure cross-app runtime utilities
packages/backend-kit     proven backend transport invariants
packages/formdesk-domain FormDesk-only pure intake parsing
```

The five application workspaces above are the active backend set declared by `packages/shared/src/app-manifest.json`. Fapiao is retired; only explicitly documented legacy data-erasure compatibility may remain.

Run all backend builds, lint checks, or tests from the repository root with:

```bash
npm run build:api
npm run lint:api
npm run test:api
```

Stoka alone uses PostgreSQL and Drizzle migrations. Platform, FormDesk, Seal, and Expenses use app-local SQLite persistence and must use their app-specific backup rules.
