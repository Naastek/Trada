# Target Architecture

## 1. Architecture Principles

- Trada remains an npm workspaces monorepo with physically separated frontend and backend application packages.
- PassAuth, FormDesk, Stoka, Seal, and Expenses remain separate runtime and data owners; they must not be merged into one SPA, one backend, or one business database.
- `trada/foundation/shared/src/app-manifest.json` is the source of truth for App identity, lifecycle, workspace ownership, paths, ports, runtime enablement, and grantability.
- Shared packages contain only proven, business-agnostic invariants. App-specific permissions, workflows, external integration state, files, persistence, and audit policy stay inside the owning App.
- Fapiao remains retired. Historical data retention or account erasure does not justify recreating its runtime, manifest entry, grant, route, or shared interface.

## 2. Target Structure

```txt
frontend/
  apps/
    platform/
    formdesk/
    stoka/
    seal/
    expenses/
  packages/
    ui/

backend/
  apps/
    platform/
    formdesk/
    stoka/
    seal/
    expenses/

packages/
  backend-kit/
  contracts/
  formdesk-domain/
  shared/
```

Application pages, services, repositories, runtime config, data, business permissions, and vendor integrations remain inside the owner shown above. Promotion into a shared package requires stable consumers and an explicit boundary review.

## 3. App Responsibilities

### PassAuth / Platform

- Frontend: shared login, forced password change, account center, App switching, module grants, and administrator forwarding UI.
- Backend: shared account identity, password hashes, account status, platform-admin flag, App grants, login/session state, login audit/rate limiting, module-internal API forwarding, and migration/recovery helpers.
- Must not own: FormDesk customer visibility, Stoka roles/scopes, Seal assets/permissions, Expenses rules/reimbursements, or any App's business records and vendor credentials.

### FormDesk

- Frontend: document intake/authoring, master-data and permission-aware UI, previews, browser PDF downloads, and current-user signature maintenance.
- Backend: FormDesk master data, customer/subject/product visibility, profiles, documents-in-progress behavior, PDF rendering, SQLite, signing assets, module-admin API, and logs.
- Pure raw-input parsing may be shared between its two adapters through `packages/formdesk-domain`; this does not make the rules cross-App.

### Stoka

- Frontend: planning, inventory, shipment, matrix/workbench, timeline, configuration, operation log, role/permission, and backup/restore UI.
- Backend: customers, products, warehouses, plans, orders, inventory, shipments, calculations, shortages, roles/scopes/profiles, logs, backups, PostgreSQL schema, migrations, and import/export.
- Stoka business rules and persistence must not move into PassAuth or generic shared packages.

### Seal

- Frontend: Feishu inbox, controlled sealing workspace, stamp/signature placement, archive/search/log UI, and Seal integration administration.
- Backend: Seal profiles/roles, Feishu connections and mappings, source contracts, preview/archive PDF generation, stamp/signature asset versions, search, SQLite, and audit logs.
- Seal and Expenses use independent Feishu Apps, credentials, mappings, approvals, storage, permissions, and business workflows.

### Expenses

- Frontend: reimbursement workbench, invoice classification/review, pre-submit visual verification, rules, exports, approval progress, user binding/default connection, and administrator integration UI.
- Backend: invoice files and recognition, rules/backups, batches, export generation, receipt accounts, Feishu connections/mappings/approvals, SQLite, and audit logs.
- Expenses has no module-local profile or role table; PassAuth supplies identity, App grant, and effective platform-admin status, while all reimbursement business state stays in Expenses.

## 4. Package Responsibilities

### `trada/design-system`

- Owns: AppShell, navigation, layout, generic controls/forms/tables, page/modal surfaces, common states, auth/session presentation, toast, motion, and design tokens.
- Must not own: App routes, business copy tied to a workflow, module permissions, server code, data access, vendor integrations, or production config.
- A shared UI change must be evaluated across all five active Apps.

### `trada/foundation/shared`

- Owns: App manifest/generated metadata, module-access helpers, runtime topology, navigation state, browser transport, and other pure cross-App utilities.
- Must not own: React UI, Express apps, database drivers, env loading, repositories, backups, credentials, or App-specific business state.

### `trada/foundation/contracts`

- Owns: stable, schema-level wire DTOs and generated App/module key types with real cross-package consumers.
- Must not own: route handlers, services, repositories, database access, React, CSS, env loading, or speculative copies of app-local response types.

### `trada/foundation/backend-kit`

- Owns: backend transport invariants that have at least two active long-lived adapters, a genuinely shared invariant, a deletion test, and explicit exclusions.
- Must not own: actor creation, profiles, permissions, workflows, Feishu state, persistence, business errors, or audit policy.

### `packages/formdesk-domain`

- Owns: pure FormDesk intake parsing used by both FormDesk adapters.
- Must not own: React, Express, authentication, permission checks, databases, PDF rendering, or I/O.
- Must not be treated as a generic cross-App domain package.

## 5. Frontend / Backend Boundary

Target request flow:

```txt
frontend page/component
  -> app-local API client
  -> HTTP/API boundary
  -> server route
  -> input validation and authorization
  -> service/domain operation
  -> repository
  -> app-owned database or file storage
```

Frontend code must not import backend, database, repository, or secret-loading modules. Backend code must not import React, browser hooks, app CSS, or `@trada/ui`. Frontend permission display supplements but never replaces backend authorization.

## 6. Identity, Permission, and Data Boundary

```txt
PassAuth
  -> shared identity + session + App grant
  -> explicit internal management call
business App
  -> local profile/role where applicable
  -> local permission enforcement
  -> local business data + audit
```

`authUserId` is the stable cross-App identity bridge. Shared sessions remain minimal. FormDesk, Stoka, and Seal keep module-local business permissions; Expenses derives only administrator/user status from PassAuth and keeps reimbursement state local. No business App may infer access from another App's grants, roles, connections, or records.

## 7. Runtime and App Lifecycle Boundary

- New Apps are created through `npm run scaffold:app -- ...`: inspect dry-run output before `--write`.
- Scaffolded Apps start with `runtimeEnabled=false` and `grantable=false`.
- Runtime/App-switch activation, PassAuth grant activation, Nginx, systemd, deployment, and production verification are separate reviewed steps.
- Retiring an App removes it from active workspaces, manifest, grants, runtime routes, builds, tests, and services while preserving historical data according to an explicit retention/erasure decision.
- Public routes use `/trada/`; root `/api/*` and old site-root App routes are not compatibility defaults.

## 8. Governance and Verification

1. Run `npm run generate:app-manifest` after manifest changes.
2. Run `npm run verify:architecture` for App, shared-package, AppShell, directory-boundary, or infrastructure changes.
3. Run `npm run check:boundaries` for a focused strict import/package check.
4. Run the affected App's tests, lint, and build; use the root suites for cross-App changes.
5. Promote code into a shared package only after documenting consumers, invariant, exclusions, deletion test, and lifecycle.
6. Keep architecture exceptions searchable with a reason, owner, and exit condition.

## 9. Non-goals

- Do not merge App data models, databases, files, business permissions, audit logs, or vendor integrations.
- Do not turn `trada/foundation/shared`, `trada/foundation/contracts`, `trada/foundation/backend-kit`, or `trada/design-system` into generic dumping grounds.
- Do not migrate every app-local API type into Contracts or every repeated component into shared UI.
- Do not redesign all pages while changing architecture boundaries.
- Do not edit generated `dist`/`dist-server` output or rewrite applied Stoka migrations.
- Do not treat a successful scaffold, build, or health response as production activation approval.
