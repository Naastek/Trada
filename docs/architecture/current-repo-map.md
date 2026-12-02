# Current Repo Map

## 1. Monorepo Overview

Trada is an npm workspaces monorepo with eleven runtime-enabled frontend/backend application pairs. The machine-readable source of truth is `trada/foundation/shared/src/app-manifest.json`.

| App | Frontend | Backend | Persistence / primary ownership |
| --- | --- | --- | --- |
| PassAuth | `frontend/apps/platform` | `backend/apps/platform` | SQLite; shared accounts, sessions, App grants, account center, internal module-admin forwarding |
| FormDesk | `frontend/apps/formdesk` | `backend/apps/formdesk` | SQLite and app-local files + read-only Core PostgreSQL (`folio.*`) master data; document authoring, PDF export, signatures, FormDesk permissions |
| Stoka | `frontend/apps/stoka` | `backend/apps/stoka` | Core PostgreSQL (`stoka.*` schema + `folio.records` reads)/Drizzle; supply-chain planning, inventory, shipments, roles, operation logs, backup/restore |
| Seal | `frontend/apps/seal` | `backend/apps/seal` | SQLite and app-local files; Feishu approval intake, sealing assets, PDF workspace, archives, audit/search |
| Expenses | `frontend/apps/expenses` | `backend/apps/expenses` | SQLite and app-local files; invoice review, rules, reimbursement batches, Feishu expense approval, exports |
| Richer | `frontend/apps/richer` | `backend/apps/richer` | Core PostgreSQL (`public.*` + same-DB `folio.*` writes) and app-local files; Trade Deals, executions, freight, settlement evidence, profit projections, Richer profiles and audit |
| Calculator | `frontend/apps/calculator` | `backend/apps/calculator` | Independent SQLite; saved profitability calculations scoped to the authenticated account |
| Folio | `frontend/apps/folio` | `backend/apps/folio` | Core PostgreSQL (`folio.*` schema) and app-local attachments; shared master data, entities, products, contacts, and audit history |
| Buttercheck | `frontend/apps/buttercheck` | `backend/apps/buttercheck` | Session memory for delivery evidence and reconciliation; separate SQLite for permission overrides/audit only, no persistent evidence archive |
| Label | `frontend/apps/label` | `backend/apps/label` | Independent SQLite; account-isolated food sample-label templates and server-side Folio catalog reads |
| Pacta | `frontend/apps/pacta` | `backend/apps/pacta` | Core PostgreSQL (`pacta.*` schema + `folio.*` reads/writes); contract performance, deliveries, collections, invoices, and reconciliation |


Root scripts group the workspaces through `build:web:apps`, `build:api:apps`, `lint:web`, `lint:api`, `test:web`, `test:api`, and `test:ops`. `npm run check:architecture` validates generated manifest artifacts, registered workspaces, shared-package compilation, and dependency boundaries.
`backend/integrations/feishu-ingress` is a separate backend integration workspace hosted by PassAuth. It is not an App pair or a shared foundation module.

## 2. Frontend Apps

### `frontend/apps/platform`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api.ts`, and the static `/trada/` switching shell under `static/`.
- Owns: shared login, forced password change, account center, module grants, module business-permission forwarding UI, and App switching. The global personal Feishu settings entry uses `frontend/integrations/feishuIdentity` and explicit App/identity APIs.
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

### `frontend/apps/folio`

- Entry points: `src/main.tsx`, `src/App.tsx`, and `src/api.ts`.
- Owns: master-data lists, search/filter URL state, details, local selections, source and sync status, and permission presentation.
- The backend runtime mode determines which mutations are available. A frontend build does not activate read-model mode or retire the legacy writer.

### `frontend/apps/buttercheck`

- Entry points: `src/main.tsx`, `src/App.tsx`, and `src/api.ts`.
- Owns: temporary evidence intake, automatic comparison, original evidence navigation, and session workspace state.
- Must not persist source material, recognition results, or business archives in browser storage.

### `frontend/apps/label`

- Entry points: `src/main.tsx`, `src/App.tsx`, and `src/api.ts`.
- Owns: sample-label editing, account-scoped template selection/save, and A4 print presentation.
- Uses its backend for Folio catalog reads; Folio service credentials never reach the browser.

All browser code reads only public `VITE_*` variables and reaches its backend through the app-local API adapter. App-specific pages and business components remain inside the owning workspace.

`frontend/integrations/themePreference`、`frontend/integrations/feishuIdentity`、`frontend/integrations/folioCatalog` 和 `frontend/integrations/passAuthSession.ts` 提供跨 App 的前端产品集成适配器。其中 `folioCatalog` 供 Folio、FormDesk、Richer、Stoka、Label 复用主档展示与原位编辑能力；PassAuth 会话适配器向设计系统的会话门禁提供核验和续期结果，业务权限和持久化由各自服务负责。

## 3. Backend Apps

### `backend/apps/platform`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/auth/*`, `server/db/*`, `server/moduleAdminClient.ts`, and migration helpers. `createApp.ts` assembles middleware and the account, authentication, preview, permission, and internal route modules; `appContext.ts` supplies their shared dependencies.
- Runtime data: PassAuth SQLite, shared accounts, sessions, login state, App grants, bootstrap markers, and account-operation state.
- Must not persist FormDesk, Stoka, Seal, or Expenses business permissions or business records.
- Optionally hosts the separate Feishu identity SQLite through `@trada/feishu-identity`, and callback admission through `@trada/feishu-ingress`. The identity store is distinct from the PassAuth account database; both integrations require explicit runtime configuration.

### `backend/apps/formdesk`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, `server/runtimeConfig.ts`, `server/moduleAdminRoutes.ts`, and `server/documentPdfRenderer.ts`. `createApp.ts` keeps middleware and assembles the FormDesk route modules.
- Runtime data: FormDesk SQLite, generated PDFs, bundled signing/stamp assets, master data, profiles, permissions, and logs.
- Uses `@trada/formdesk-domain` for pure intake parsing and keeps all other FormDesk behavior app-local.

### `backend/apps/stoka`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/db/*`, `server/modules/*`, `server/shared/*`, and Drizzle migrations.
- Runtime data: PostgreSQL, backups, operation logs, imports/exports, Stoka profiles/permissions, plans, orders, inventory, shipments, and calculations.
- Static compatibility: it can serve `FRONTEND_DIST_PATH`; otherwise it resolves `frontend/apps/stoka/dist`.

### `backend/apps/seal`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, PDF conversion/rendering modules, permission modules, and Feishu integration/store modules. `createApp.ts` keeps middleware and assembles the Seal route modules.
- Runtime data: Seal SQLite, uploaded contracts, previews, stamp/signature asset versions, archived PDFs, Feishu connections/mappings, search data, and audit logs.
- Seal owns its connection configuration, versioned credentials, mappings, approvals, durable event inbox, and files. Canonical organization credentials and shared personal identity use explicit integration contracts; legacy credentials and approval ownership remain available under Seal's historical access rules.

### `backend/apps/expenses`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, rule/OCR/PDF modules, and Feishu integration modules.
- Runtime data: Expenses SQLite, uploads, previews, rule backups, reimbursement batches, exports, receipt accounts, Feishu connections/mappings, approval state, and audit logs.
- Expenses has no module-local user profile or role table; effective administrator/user status derives from PassAuth, while business data remains Expenses-owned.
- Shared Feishu identity does not move connection defaults, receipt accounts, approval definitions, credential history, or reimbursement ownership out of Expenses.

### `backend/apps/richer`

- Entry points: `server/createApp.ts`, `server/index.ts`, `server/postgresBusinessRepository.ts`, `server/db/*`, and app-local backup helpers.
- Runtime data: Core PostgreSQL (`public.*` tables plus `@trada/core-db` `folio.*` contract writes), Parties, Trade Deals and versioned terms, Executions, freight allocations, Settlement Revisions, profit projections, documents, Richer Profiles, audit, and backups.
- Richer business roles and owner scope remain Richer-owned. PassAuth supplies identity and App grants only.
- Richer must not open or mutate Stoka's `stoka.*` schema, volumes, or business modules.

### `backend/apps/calculator`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/calculation.ts`, and `server/repository.ts`.
- Runtime data: independent SQLite saved calculations, isolated by PassAuth `authUserId`.
- Owns calculation validation and results; it has no module-local profile or business role table.

### `backend/apps/folio`

- Entry points: `server/index.ts`, `server/createCoreApp.ts`, `server/postgresRepository.ts`, and `server/catalog.ts`.
- Runtime data: Core PostgreSQL (`folio.*` schema managed via `@trada/core-db`) and app-local attachments (`FOLIO_STORAGE_DIR`); shared master records, contacts, capability overrides, and audit.
- Serves business consumers directly through `@trada/core-db` (Folio/Richer/Stoka/FormDesk) and serves Label through the internal `/internal/label/catalog` HTTP contract.

### `backend/apps/buttercheck`

- Entry points: `server/index.ts`, `server/createApp.ts`, and `server/repository.ts`.
- Runtime data: bounded, authenticated-session memory for tasks, source documents, recognition jobs, and evidence. Logout, expiry, or restart clears the workspace.
- Uses `@trada/document-text` for generic extraction. Buttercheck owns field parsing, comparison, generation/revision checks, and session isolation; it has no persistent business database.

### `backend/apps/label`

- Entry points: `server/index.ts`, `server/createApp.ts`, and `server/repository.ts`.
- Runtime data: independent SQLite templates and versions scoped to `authUserId`, including administrator-owned templates.
- Reads Folio's `/internal/label/catalog` using a server-only token. It owns template validation and optimistic concurrency, and has no module-local profile.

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

### `packages/feishu-identity`

Owns verified personal organization identity, source proofs, and versioned revocation in a separate SQLite store. PassAuth hosts its authenticated API; PassAuth, Seal, and Expenses are package consumers. Identity is keyed by verified `tenant_key + user_id`, not organization names or an untyped `open_id`. OAuth callbacks and credentials remain with the source App; grants, business roles, approval definitions, receipt accounts, and business history remain App-owned. Runtime enablement and first initialization are separate operations. See the [package contract](../../packages/feishu-identity/README.md) and [enablement procedure](../runbooks/feishu-identity-enablement.md).

### `packages/trada-core-db`

Owns the shared Core PostgreSQL `folio.*` Drizzle schema, native `FG/FE/FP/FL/FC` sequences, schema bootstrap/migrations, and same-DB contract helpers consumed by `backend/apps/folio`, `backend/apps/richer`, `backend/apps/stoka`, and `backend/apps/formdesk`. It must not import App code, React, or Express routes.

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
backend/apps/folio, backend/apps/richer, backend/apps/stoka, backend/apps/formdesk -> packages/trada-core-db
backend/apps/platform, backend/apps/seal, backend/apps/expenses -> packages/feishu-identity
backend/apps/platform -> backend/integrations/feishu-ingress (HTTP host only)

trada/design-system -> React, CSS, and pure shared metadata only
trada/foundation/backend-kit -> trada/foundation/shared + trada/foundation/contracts + narrow backend transport libraries
packages/document-text -> PDF/image parsing and local OCR runtime libraries only
packages/trada-core-db -> pg + drizzle-orm; no App imports
trada/foundation/contracts -> schema/type-only dependencies
trada/foundation/shared -> pure TypeScript utilities only
packages/formdesk-domain -> pure FormDesk domain logic only
packages/feishu-identity -> Node.js built-ins including node:sqlite; no App imports
backend/integrations/feishu-ingress -> trada/foundation/shared + Express; no App or identity storage
```

Cross-App imports at the frontend or backend App layer are forbidden. The strict guard is `npm run check:boundaries`; the broader gate is `npm run check:architecture`.

## 6. Runtime and Deployment Notes

- Frontend env templates contain only public `VITE_*` keys; backend env templates contain server-only placeholders.
- `.env.production`, databases, backups, uploads, generated exports, and credentials must not be committed.
- Public production routes live under `/trada/`; root `/api/*` and old site-root App routes are retired.
- Environment, stage authorization, and delivery endpoints follow [AGENTS](../../AGENTS.md#git--提交约定); release execution, version checks, and recovery follow [release-quickstart](../runbooks/release-quickstart.md). Source or manifest registration is not evidence of production activation.
- Verification runs locally via `npm run verify:affected -- --base <sha>` for the actual affected workspaces and scoped shared-module consumers; deployment pushes directly from the local `main` checkout via `npm run deploy:production`.
- Server addresses, credentials, occupied shared resources, and production env values live only in the external shared server-information directory referenced by `AGENTS.md`.

## 7. Current Structural Constraints

- Several App entry modules remain intentionally large; decompose them only through focused, tested changes rather than broad rewrites.
- Shared-package admission requires multiple long-lived adapters and a stable invariant; similar files or a common vendor do not justify sharing.
- App activation is separate from workspace creation: a new App starts with `runtimeEnabled=false` and `grantable=false` and must not be wired into Nginx, systemd, deployment, or the App switch automatically.
- Dated plans and audit reports may describe historical layouts. This file, the App manifest, current package manifests, and current source are authoritative for the present repository map.
