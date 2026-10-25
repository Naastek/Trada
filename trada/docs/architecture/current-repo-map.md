# Current Repo Map

## 1. Monorepo Overview

Trada is an npm workspaces monorepo with ten runtime-enabled frontend/backend application pairs. The machine-readable source of truth is `trada/foundation/shared/src/app-manifest.json`.

| App | Frontend | Backend | Persistence / primary ownership |
| --- | --- | --- | --- |
| PassAuth | `frontend/apps/platform` | `backend/apps/platform` | SQLite; shared accounts, sessions, App grants, account center, internal module-admin forwarding |
| FormDesk | `frontend/apps/formdesk` | `backend/apps/formdesk` | SQLite and app-local files; master data, document authoring, PDF export, signatures, FormDesk permissions |
| Stoka | `frontend/apps/stoka` | `backend/apps/stoka` | PostgreSQL/Drizzle; supply-chain planning, inventory, shipments, roles, operation logs, backup/restore |
| Seal | `frontend/apps/seal` | `backend/apps/seal` | SQLite and app-local files; Feishu approval intake, sealing assets, PDF workspace, archives, audit/search |
| Expenses | `frontend/apps/expenses` | `backend/apps/expenses` | SQLite and app-local files; invoice review, rules, reimbursement batches, Feishu expense approval, exports |
| Richer | `frontend/apps/richer` | `backend/apps/richer` | Independent PostgreSQL and app-local files; Trade Deals, executions, freight, settlement evidence, profit projections, Richer profiles and audit |
| Calculator | `frontend/apps/calculator` | `backend/apps/calculator` | Independent SQLite; saved profitability calculations scoped to the authenticated account |

| Folio | `frontend/apps/folio` | `backend/apps/folio` | Independent SQLite; shared master data, projections and audit history |
| ButterCheck | `frontend/apps/buttercheck` | `backend/apps/buttercheck` | Authenticated session memory only; delivery evidence and reconciliation, no persistent archive |
| Label | `frontend/apps/label` | `backend/apps/label` | Independent SQLite; account-isolated food sample-label templates and server-side Folio catalog reads |

Fapiao is retired. It is not a workspace, manifest entry, technical key, grantable App, runtime service, or public route. Historical references are limited to retired-path guards, audit evidence, and fail-closed checkpoint validation.

Root scripts group the workspaces through `build:web`, `build:api`, `lint:web`, `lint:api`, `test:web`, `test:api`, and `test:ops`. `npm run verify:architecture` validates generated manifest artifacts, registered workspaces, shared-package compilation, and dependency boundaries.
`backend/integrations/feishu-ingress` is a separate backend integration workspace hosted by PassAuth. It is not an App pair or a shared foundation module.

## 2. Frontend Apps

### `frontend/apps/platform`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api.ts`, and the static `/trada/` switching shell under `static/`.
- Owns: shared login, forced password change, account center, module grants, module business-permission forwarding UI, and App switching.
- Must not own: module business data, module business-permission persistence, or server-only secrets.

### `frontend/apps/formdesk`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, document-preview components, and app-local helpers under `shared/`.
- Owns: document intake/authoring, master-data UI, preview/export flows, current-user signature maintenance, and FormDesk permission presentation.
- Uses `@trada/formdesk-domain` for pure raw-input parsing shared with its backend adapter.

### `frontend/apps/stoka`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, hooks, pages, and domain-specific components.
- Owns: planning, inventory, shipment, full-matrix/workbench, configuration, role/permission, log, and backup/restore UI.
- Must not own PostgreSQL config, Drizzle migrations, backup implementation, or operation-log persistence.

### `frontend/apps/seal`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, `src/components/PdfWorkspace.tsx`, and app-local geometry helpers.
- Owns: Feishu inbox, sealing workbench, stamp/signature placement UI, integration administration, archives, and audit/search presentation.
- Must not own Seal secrets, uploaded source files, archived PDFs, asset persistence, or authorization enforcement.

### `frontend/apps/expenses`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, and components for workbench, review, rules, exports, audit, and Feishu integration.
- Owns: invoice/reimbursement workflow UI, pre-submit review, rule and export settings, approval progress, and user/admin Feishu mapping presentation.
- Must not own invoice files, OCR/PDF runtime, encrypted connection data, reimbursement persistence, or server-side authorization.

### `frontend/apps/richer`

- Entry points: `src/main.tsx`, `src/App.tsx`, and `src/api.ts`.
- Owns: Richer access states, Parties, Trade Deals, Executions, reconciliation, freight, documents, reporting, and Richer permission presentation.
- Must not calculate financial results in the browser or own PostgreSQL, uploads, backups, audit persistence, or authorization enforcement.
- Is exposed through the runtime App switch for accounts with an explicit Richer grant; platform administrators retain global access.

### `frontend/apps/calculator`

- Entry points: `src/main.tsx`, `src/App.tsx`, and `src/api.ts`.
- Owns: calculation inputs, result presentation, and the current account's saved calculations.
- Receives authoritative calculation results from its own backend.

All browser code reads only public `VITE_*` variables and reaches its backend through the app-local API adapter. App-specific pages and business components remain inside the owning workspace.

## 3. Backend Apps

### `backend/apps/platform`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/auth/*`, `server/db/*`, `server/moduleAdminClient.ts`, and migration helpers.
- Runtime data: PassAuth SQLite, shared accounts, sessions, login state, App grants, bootstrap markers, and account-operation state.
- Must not persist FormDesk, Stoka, Seal, or Expenses business permissions or business records.

### `backend/apps/formdesk`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, `server/runtimeConfig.ts`, `server/moduleAdminRoutes.ts`, and `server/documentPdfRenderer.ts`.
- Runtime data: FormDesk SQLite, generated PDFs, bundled signing/stamp assets, master data, profiles, permissions, and logs.
- Uses `@trada/formdesk-domain` for pure intake parsing and keeps all other FormDesk behavior app-local.

### `backend/apps/stoka`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/db/*`, `server/modules/*`, `server/shared/*`, and Drizzle migrations.
- Runtime data: PostgreSQL, backups, operation logs, imports/exports, Stoka profiles/permissions, plans, orders, inventory, shipments, and calculations.
- Static compatibility: it can serve `FRONTEND_DIST_PATH`; otherwise it resolves `frontend/apps/stoka/dist`.

### `backend/apps/seal`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, PDF conversion/rendering modules, permission modules, and Feishu integration/store modules.
- Runtime data: Seal SQLite, uploaded contracts, previews, stamp/signature asset versions, archived PDFs, Feishu connections/mappings, search data, and audit logs.
- Seal Feishu credentials, mappings, approvals, and files remain isolated from Expenses and PassAuth.

### `backend/apps/expenses`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, rule/OCR/PDF modules, and Feishu integration modules.
- Runtime data: Expenses SQLite, uploads, previews, rule backups, reimbursement batches, exports, receipt accounts, Feishu connections/mappings, approval state, and audit logs.
- Expenses has no module-local user profile or role table; effective administrator/user status derives from PassAuth, while business data remains Expenses-owned.

### `backend/apps/richer`

- Entry points: `server/createApp.ts`, `server/index.ts`, `server/postgresBusinessRepository.ts`, `server/db/*`, and app-local backup helpers.
- Runtime data: an independent PostgreSQL database, Parties, Trade Deals and versioned terms, Executions, freight allocations, Settlement Revisions, profit projections, documents, Richer Profiles, audit, and backups.
- Richer business roles and owner scope remain Richer-owned. PassAuth supplies identity and App grants only.
- Richer must not share Stoka database tables, volumes, backup roots, or business modules.

### `backend/apps/calculator`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/calculation.ts`, and `server/repository.ts`.
- Runtime data: independent SQLite saved calculations, isolated by PassAuth `authUserId`.
- Owns calculation validation and results; it has no module-local profile or business role table.

## 4. Shared, Domain, and Integration Packages

### `trada/design-system`

Owns business-agnostic shell, navigation, layout, controls, forms, tables, states, modal surfaces, auth/session presentation, motion, toast, and design tokens. It must not import App code or carry App-specific permissions and workflows.

### `trada/foundation/shared`

Owns the App manifest and generated metadata, module-access helpers, runtime topology, browser transport, HTTP navigation, and navigation-state utilities. It must remain pure TypeScript without React, Express app wiring, databases, env loading, or App business state.

### `trada/foundation/contracts`

Owns stable wire DTOs and schema-level types for selected Platform, PassAuth, FormDesk, and Stoka boundaries, including manifest-generated module keys. It must not contain runtime services, routes, persistence, UI, or CSS.

### `trada/foundation/backend-kit`

Owns only proven backend transport invariants with at least two long-lived adapters. Current seams cover PassAuth verification requests and internal platform-token validation. App permissions, profiles, workflows, Feishu integrations, persistence, and audit policy remain app-local.

### `packages/document-text`

Owns the business-neutral server-side seam for Chinese OCR and generic PDF/image text extraction. Its two long-lived adapters are Expenses invoice OCR and ButterCheck immediate evidence; Richer contract recognition does not use this package. It accepts bounded document bytes, MIME type, and processing limits and returns text plus extraction evidence in original-image coordinates. Invoice classification, railway-ticket recovery, ButterCheck field parsing/comparison, sessions/permissions, persistence, audit and provider credentials remain app-local. The byte/MIME/limit/coordinate invariant survives deletion of either adapter; delete this package if both adapters are removed.

### `packages/formdesk-domain`

Owns pure FormDesk raw-input parsing used by the FormDesk frontend and backend adapters. It is FormDesk-specific, excludes I/O and framework/runtime code, and is not a cross-App package.

### `backend/integrations/feishu-ingress`

Owns the Feishu callback admission boundary: request verification, bounded decoding, fixed destination discovery, and delivery to the owning App over an explicit HTTP contract. PassAuth is its sole package consumer and HTTP host. The integration owns no account, session, business-permission, or business database; it does not import App storage or the Feishu identity store. A workspace build or source registration does not enable production ingress.

## 5. Dependency Direction

```txt
frontend/apps/* -> trada/design-system
frontend/apps/* -> trada/foundation/shared
frontend/apps/* -> trada/foundation/contracts (only established wire contracts)
frontend/apps/formdesk -> packages/formdesk-domain

backend/apps/* -> trada/foundation/backend-kit (only admitted transport seams)
backend/apps/expenses -> packages/document-text
backend/apps/buttercheck -> packages/document-text
backend/apps/* -> trada/foundation/shared
backend/apps/* -> trada/foundation/contracts (only established wire contracts)
backend/apps/formdesk -> packages/formdesk-domain
backend/apps/platform -> backend/integrations/feishu-ingress (HTTP host only)

trada/design-system -> React, CSS, and pure shared metadata only
trada/foundation/backend-kit -> trada/foundation/shared + trada/foundation/contracts + narrow backend transport libraries
packages/document-text -> PDF/image parsing and local OCR runtime libraries only
trada/foundation/contracts -> schema/type-only dependencies
trada/foundation/shared -> pure TypeScript utilities only
packages/formdesk-domain -> pure FormDesk domain logic only
backend/integrations/feishu-ingress -> trada/foundation/shared + Express; no App or identity storage
```

Cross-App imports at the frontend or backend App layer are forbidden. The strict guard is `npm run check:boundaries`; the broader gate is `npm run verify:architecture`.

## 6. Runtime and Deployment Notes

- Frontend env templates contain only public `VITE_*` keys; backend env templates contain server-only placeholders.
- `.env.production`, databases, backups, uploads, generated exports, and credentials must not be committed.
- Public production routes live under `/trada/`; root `/api/*` and old site-root App routes are retired.
- 环境、阶段授权和交付终点见 [AGENTS](../../../AGENTS.md#git--提交约定)；实际发布、版本核对与恢复见 [按范围发布](../ops/scoped-release.md)。源码/manifest 接入不代表已完成生产上线。
- `.github/workflows/verify.yml` 为 PR 定义了最小权限的 `verify:affected` 检查（精确 PR base，永不部署）。它须先推送到 GitHub 才会运行，且仍需在 GitHub 配置分支保护后才是强制合并门禁。
- Server addresses, credentials, occupied shared resources, and production env values live only in the external shared server-information directory referenced by `AGENTS.md`.

## 7. Current Structural Constraints

- Several App entry modules remain intentionally large; decompose them only through focused, tested changes rather than broad rewrites.
- Shared-package admission requires multiple long-lived adapters and a stable invariant; similar files or a common vendor do not justify sharing.
- App activation is separate from scaffolding: a new App starts with `runtimeEnabled=false` and `grantable=false` and must not be wired into Nginx, systemd, deployment, or the App switch automatically.
- Dated plans and audit reports may describe historical layouts. This file, the App manifest, current package manifests, and current source are authoritative for the present repository map.
