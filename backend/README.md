# Trada Backend Workspaces

Backend API packages live under:

```txt
backend/apps/platform
backend/apps/formdesk
backend/apps/stoka
backend/apps/seal
backend/apps/expenses
backend/apps/richer
backend/apps/calculator
backend/apps/folio
backend/apps/buttercheck
backend/apps/label
```

Each backend app owns its runtime service, persistence access, uploads, operation logs, backups, business permission checks, and external integration state. Platform/PassAuth owns shared accounts, sessions, and App grants only; module business data and permissions remain in the owning business app.

Shared root packages have narrow roles:

```txt
trada/foundation/contracts       stable wire DTOs and schemas
trada/foundation/shared          App manifest and pure cross-app runtime utilities
trada/foundation/backend-kit     proven backend transport invariants
packages/formdesk-domain FormDesk-only pure intake parsing
packages/document-text   server-side PDF/image text extraction used by Expenses
```

The ten application workspaces above are the active backend set declared by `trada/foundation/shared/src/app-manifest.json`. Fapiao is retired; only retired-path guards, audit evidence, and fail-closed checkpoint validation remain.

Run all backend builds, lint checks, or tests from the repository root with:

```bash
npm run build:api:apps
npm run lint:api
npm run test:api
```

Stoka and Richer use separate PostgreSQL databases and app-owned migrations. Platform, FormDesk, Seal, Expenses, Calculator, Folio, and Label use app-local SQLite persistence and must use their app-specific backup rules. Buttercheck intentionally keeps authenticated evidence in session memory only.
