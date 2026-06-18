# Target Architecture

## 1. Architecture Principle

- Trada remains a standard npm workspaces monorepo.
- Frontend and backend application packages are physically separated.
- Platform, FormDesk, and Stoka remain separate workspace packages; do not merge them into one giant frontend SPA or one shared backend app.
- Platform, FormDesk, and Stoka must keep business data and business permissions separated.
- Shared packages make cross-app reuse safer; they must not become a place for application-specific data, permissions, database access, backup logic, env loading, or production config.

## 2. Current Structure

```txt
frontend/
  apps/
    platform/
    formdesk/
    stoka/
  packages/
    ui/

backend/
  apps/
    platform/
    formdesk/
    stoka/

packages/
  contracts/
  shared/
```

`frontend/packages/ui`, `packages/contracts`, and `packages/shared` are shared packages. Application business components, services, repositories, runtime config, data, and permissions stay inside the owning app until there is proven cross-app reuse.

## 3. App Responsibilities

### Platform

- Frontend: shared login, account center, module switching, account management, module grants, and permission diagnostics UI in `frontend/apps/platform`.
- Backend: shared account username, display name, password hash, account status, platform-admin flag, module grants, login/session state, login records, module-internal API forwarding, and migration helpers in `backend/apps/platform`.
- Must not own: FormDesk customer data, FormDesk signatures, FormDesk customer permissions, Stoka roles, Stoka business permissions, Stoka customer scope/default customer data, inventory, shipment, plans, orders, backups, operation logs, or business tables.

### FormDesk

- Frontend: FormDesk document/form workstation UI, document preview, signature maintenance UI, and FormDesk browser API client in `frontend/apps/formdesk`.
- Backend: FormDesk master data, customer records, customer permissions, PDF export, SQLite repository, FormDesk-local profile, logs, and bundled signing assets in `backend/apps/formdesk`.
- Must not own: shared account lifecycle, shared password reset, platform account status, Stoka roles, Stoka inventory/planning/shipment data, or Stoka operation logs.

### Stoka

- Frontend: Stoka planning, inventory, shipment, analytics, configuration, and workbench UI in `frontend/apps/stoka`.
- Backend: Stoka customers, products, warehouses, customer plans, customer orders, inventory, shipments, calculations, shortages, alerts, role/status/profile data, user customer scope/defaults, operation logs, backups, PostgreSQL schema, and migrations in `backend/apps/stoka`.
- Must not own: shared account lifecycle, shared password reset, platform account status, FormDesk signatures, FormDesk customer permissions, FormDesk document data, or platform-auth persistence.

## 4. Package Responsibilities

### `frontend/packages/ui`

- Owns: business-agnostic design tokens, allowed themes, shared CSS entry points, motion primitives, app switch options, shell controls, generic controls, form fields, layout helpers, surfaces, auth screens, and generic state UI.
- Must not own: app-specific routes, server code, database access, environment loading, module business permissions, Stoka supply-chain semantics, FormDesk document/PDF/signature semantics, production config, or app data.

### `packages/shared`

- Owns: pure cross-app TypeScript utilities and shared models that are safe in frontend and backend contexts, such as module-access enums/parsers and runtime topology constants.
- Must not own: React components, Express apps/routers, database drivers, env loaders, repository logic, app-specific business data, backup logic, or production credentials.

### `packages/contracts`

- Owns: schema/types only for API request and response DTOs that genuinely cross app/package boundaries.
- Must not own: React UI, Express route handlers, database connections, service implementations, env loading, CSS, or app-specific persistence.

## 5. Frontend/Backend Boundary

Target request flow:

```txt
frontend page/component
  -> app API client function
  -> HTTP/API boundary
  -> server route
  -> validation
  -> service
  -> repository
  -> db
```

Frontend code in `frontend/apps/*` should call app-local API client functions rather than importing backend modules or directly reaching database/env/repository code. Backend code in `backend/apps/*` should not import React components, browser hooks, app CSS, frontend pages, or `@trada/ui`.

## 6. UI System Boundary

```txt
frontend/packages/ui = generic foundation and primitives
frontend/apps/stoka components = supply-chain business UI
frontend/apps/formdesk components = document/form business UI
frontend/apps/platform components = account-center business UI
```

Business-agnostic components should move toward `frontend/packages/ui` only when they are stable, shared, and already have clear styling contracts. Business-specific components should remain app-local even when reused within one app.

## 7. Runtime Boundary

- Frontend `.env.example` files live under `frontend/apps/*` and contain only public `VITE_*` variables.
- Backend `.env.example` files live under `backend/apps/*` and contain server-only placeholders.
- `.env.production` files must not be tracked. Historical tracked copies should be removed from the index only; local files must not be deleted.
- Frontend build output is served separately by deployment by default. Stoka keeps a configurable backend `FRONTEND_DIST_PATH` compatibility option for Docker/static serving.

## 8. Migration Strategy

1. Keep boundary guard strict and update tests when adding new package classes.
2. Fix stale runtime/deploy paths before adding new app surfaces.
3. Move app API calls behind app-local API clients page by page.
4. Split large route modules incrementally after validation is stable.
5. Promote stable cross-package DTOs into `packages/contracts` only after a golden path contract is proven.
6. Promote shared UI primitives to `frontend/packages/ui` only when cross-app reuse is proven and behavior is generic.

## 9. Risks and Non-goals

- This architecture does not merge FormDesk and Stoka data models.
- This architecture does not persist module business permissions in Platform.
- This architecture does not remove current app-local data, backup, env, or generated files.
- This architecture does not redesign all pages or force Stoka business components into `frontend/packages/ui`.
- This architecture does not require migrating existing app API behavior into `packages/contracts` immediately.
- This architecture does not replace current Express/Vite/Vitest tooling.
