# Current Repo Map

## 1. Monorepo Overview

Trada is an npm workspaces monorepo with physically separated frontend and backend application packages:

- `frontend/apps/platform`: PassAuth shared login, module switcher, account center, and permission-debug UI.
- `frontend/apps/formdesk`: FormDesk browser workstation for document intake, previews, signatures, and FormDesk-specific UI.
- `frontend/apps/stoka`: Stoka browser application for supply-chain planning, inventory, shipments, analytics, and configuration UI.
- `frontend/packages/ui`: shared frontend-only UI primitives, shell controls, tokens, themes, motion, and shared style entry points.
- `backend/apps/platform`: PassAuth API, account/session persistence, module access grants, internal module-admin forwarding, and migration helpers.
- `backend/apps/formdesk`: FormDesk API, SQLite repository, PDF rendering, signatures/stamps assets, module-admin API, logs, and runtime config.
- `backend/apps/stoka`: Stoka API, PostgreSQL/Drizzle runtime, imports/exports, operation logs, backups, role/business permissions, and domain services.
- `packages/contracts`: pure API contract/schema/type package.
- `packages/shared`: pure cross-app utilities and runtime topology helpers.

Root scripts group the split workspaces through `build:web`, `build:api`, `lint:web`, `lint:api`, `test:web`, `test:api`, and `test:ops`.

## 2. Frontend Apps

### `frontend/apps/platform`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/routes/*`, `src/api.ts`, and the static switching shell under `static/`.
- Runtime boundary: browser code reads only `VITE_*` public variables and uses the Vite `/api` proxy in development.
- Must not own: shared auth persistence, module business permissions, or server-only secrets.

### `frontend/apps/formdesk`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/api/client.ts`, `src/components/DocumentPreview.tsx`, and FormDesk app-local shared helpers under `shared/`.
- Runtime boundary: requests go through the app-local API client and `VITE_API_BASE_PATH`.
- Must not own: SQLite files, PDF renderer runtime, signatures/stamps assets, or server-only auth bridge secrets.

### `frontend/apps/stoka`

- Entry points: `src/main.tsx`, `src/App.tsx`, `src/pages/StokaApp.tsx`, `src/api/client.ts`, page folders, and app-local UI components.
- Runtime boundary: requests go through the app-local API client and `VITE_API_BASE_PATH`.
- Must not own: PostgreSQL config, Drizzle migrations, backups, import/export server logic, operation-log persistence, or server-only secrets.

## 3. Backend Apps

### `backend/apps/platform`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/auth/*`, `server/db/*`, `server/moduleAdminClient.ts`, and migration helpers.
- Runtime data: local SQLite defaults under the backend workspace unless `PLATFORM_SQLITE_PATH` is configured.
- Must not own: FormDesk/Stoka business data or business permission persistence.

### `backend/apps/formdesk`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/repository.ts`, `server/runtimeConfig.ts`, `server/moduleAdminRoutes.ts`, and `server/documentPdfRenderer.ts`.
- Runtime data: local SQLite and generated data remain backend/local concerns; bundled business image assets live under `backend/apps/formdesk/server/assets/`.
- Must not own: shared account lifecycle or Stoka data/roles.

### `backend/apps/stoka`

- Entry points: `server/index.ts`, `server/createApp.ts`, `server/env.ts`, `server/db/*`, `server/modules/*`, `server/shared/*`, Drizzle migrations, and backend integration tests.
- Runtime data: PostgreSQL, backups, operation logs, import/export processing, and Stoka permission/profile state are backend-owned.
- Static compatibility: the API can serve a configurable frontend dist path through `FRONTEND_DIST_PATH`; otherwise it resolves `frontend/apps/stoka/dist`.

## 4. Shared Packages

### `frontend/packages/ui`

- Owns business-agnostic React UI primitives, app switch metadata, allowed themes, shared styles, shell controls, auth screens, and motion helpers.
- Must not import app code, backend code, database modules, env loaders, or app-specific business logic.

### `packages/contracts`

- Owns pure DTO/schema/type definitions that are safe for frontend and backend use.
- Must not import React, Express, database drivers, env loaders, CSS, or app runtime modules.

### `packages/shared`

- Owns pure cross-app utilities and runtime topology/module-access helpers.
- Must not import React UI, Express apps, database drivers, env loaders, app-specific persistence, backup logic, or production credentials.

## 5. Dependency Direction

```txt
frontend/apps/* -> frontend/packages/ui
frontend/apps/* -> packages/shared
frontend/apps/* -> packages/contracts
frontend/apps/formdesk -> frontend/apps/formdesk/shared

backend/apps/* -> packages/shared
backend/apps/* -> packages/contracts
backend/apps/formdesk -> backend/apps/formdesk/shared
backend/apps/stoka -> backend/apps/stoka/server/shared and server/modules

frontend/packages/ui -> React, CSS, and optional pure shared utilities only
packages/contracts -> schema/type-only dependencies
packages/shared -> pure TypeScript utilities only
```

The enforced boundary guard is `npm run check:boundaries`, which runs `node scripts/check-boundaries.mjs --strict` against split source roots and package manifests.

## 6. Runtime and Deployment Notes

- Frontend env templates live under `frontend/apps/*/.env.example` and contain only public `VITE_*` keys.
- Backend env templates live under `backend/apps/*/.env.example` and contain server-only placeholders.
- `.env.production` files must not be tracked; remove historical tracked copies from the git index only, without deleting local files.
- Standard production static deployment serves frontend build output separately; Stoka keeps a backend static-dist compatibility path for Docker/runtime compatibility.

## 7. Current Risks

- The worktree contains staged historical removals for old tracked `.env.production` paths; local files must not be deleted or printed.
- Some dated audit and planning docs intentionally reference historical `apps/*` paths. Active runtime/build/deploy docs should use the split paths.
- Platform, FormDesk, and Stoka still have large app-local modules; split migration should not be used as a broad refactor or UI redesign.
