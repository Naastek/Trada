# Dependency Boundaries

## 1. Allowed Dependency Direction

```txt
frontend/apps/*
  -> trada/design-system
  -> trada/foundation/shared pure utilities
  -> trada/foundation/contracts, if present
  -> frontend/integrations/* (feishuIdentity, themePreference, folioCatalog, passAuthSession.ts)
  -> app-local shared/contracts

frontend/apps/formdesk and backend/apps/formdesk
  -> packages/formdesk-domain

backend/apps/*
  -> trada/foundation/backend-kit proven backend transport invariants
  -> trada/foundation/shared pure utilities
  -> trada/foundation/contracts, if present
  -> app-local shared/contracts

backend/apps/expenses and backend/apps/buttercheck
  -> packages/document-text for business-neutral PDF/image text extraction

backend/apps/platform, backend/apps/seal, and backend/apps/expenses
  -> packages/feishu-identity

backend/apps/platform
  -> backend/integrations/feishu-ingress (HTTP host only)

backend/apps/folio, backend/apps/richer, backend/apps/stoka, and backend/apps/formdesk
  -> packages/trada-core-db for shared Core PostgreSQL schema, native FG/FE/FP/FL/FC sequences, and same-DB contract transactions

trada/foundation/backend-kit
  -> trada/foundation/shared pure utilities
  -> trada/foundation/contracts wire DTOs
  -> backend runtime libraries required by a proven transport invariant
  -> no frontend/apps/* or backend/apps/* source/package dependency
  -> no React, @trada/ui, Vite, CSS, or other frontend runtime dependency
  -> no App-owned permissions, data, workflow, credentials, or Feishu implementation

packages/document-text
  -> PDF/image parsing, preprocessing, and local OCR runtime libraries only
  -> no frontend/apps/* or backend/apps/* source/package dependency
  -> no invoice classification, contract fields, App permissions, persistence, provider credentials, or workflow policy

Its only permitted App consumers are Expenses invoice OCR and ButterCheck immediate evidence. They share bounded bytes, MIME, processing limits and original-image coordinate evidence; document field interpretation/comparison, sessions/permissions, storage and audit remain App-owned. The boundary test rejects every other consumer; if either permitted adapter is removed, retain this invariant and its deletion regression, and remove the package if both are removed.

trada/design-system
  -> no frontend/apps/* or backend/apps/*
  -> no server/db/env/repository
  -> no business-specific Stoka/FormDesk logic

trada/foundation/shared
  -> no React
  -> no Express/server runtime
  -> no database driver
  -> no env loading
  -> no app-specific business data

trada/foundation/contracts
  -> schema/types only
  -> no React
  -> no Express app
  -> no database connection
  -> no env loading or CSS
```

## 2. Forbidden Imports

### Frontend forbidden

`frontend/apps/*/src/**` must not import:

- `../server`
- `../../server`
- `backend/apps/*/server`
- database modules such as `db`
- `repository` or `repositories`
- server-only env modules such as `env.server`
- `secrets`

### Backend forbidden

`backend/apps/*/server/**` must not import:

- `frontend/apps/*/src/components`
- `frontend/apps/*/src/pages`
- React components
- browser-only hooks
- browser-only CSS modules
- `@trada/ui`

### trada/design-system forbidden

`trada/design-system/**` must not import:

- `frontend/apps/*`
- `backend/apps/*`
- database code
- env/secrets
- Stoka-only or FormDesk-only business logic
- Express, PostgreSQL, SQLite, Drizzle, or dotenv modules

### trada/foundation/shared forbidden

`trada/foundation/shared/**` must not import:

- React
- React DOM
- Express
- Vite/browser-only modules
- database drivers
- env loaders
- `@trada/ui`
- `frontend/apps/*`
- `backend/apps/*`

### trada/foundation/contracts forbidden

`trada/foundation/contracts/**` must not import:

- React
- React DOM
- `@trada/ui`
- `frontend/apps/*`
- `backend/apps/*`
- Express
- Vite/browser-only modules
- database drivers
- env loaders
- repository, service, or server modules
- CSS

### trada/foundation/backend-kit forbidden

`trada/foundation/backend-kit/**` and `packages/document-text/**` must not import or declare a runtime/development dependency on:

- `frontend/apps/*` or `backend/apps/*` source
- any frontend or backend App package registered in `trada/foundation/shared/src/app-manifest.json`
- React, React DOM, `@trada/ui`, Vite, CSS, and other frontend runtime imports or package dependencies
- App-owned permissions, profiles, workflows, database clients, credentials, Feishu connections, tokens, mappings, approval states, or event handling

`@trada/contracts` and `@trada/shared` remain allowed because they expose wire DTOs and business-neutral invariants. Admission to `backend-kit` still requires two long-lived adapters and a shared invariant; passing this dependency gate alone does not justify promotion.

## 3. Recommended Enforcement

Use staged enforcement:

1. Run `npm run check:boundaries` before broad frontend, backend, shared package, or UI package work.
2. Keep `trada/tooling/scripts/check-boundaries.test.mjs` updated when adding new forbidden dependency classes.
3. Add ESLint `no-restricted-imports` only after the custom script rules are accepted, so local editor feedback matches CI.
4. Consider architecture tests for known critical boundaries, such as Platform not persisting module business permissions.

Current script behavior:

- Dynamically discovers registered frontend/backend App source roots from `trada/foundation/shared/src/app-manifest.json` and shared/integration ownership from `trada/tooling/scripts/path-ownership.mjs`, then scans `trada/design-system/src`, `trada/foundation/contracts/src`, `trada/foundation/shared/src`, `trada/foundation/backend-kit/src`, `frontend/integrations/{feishuIdentity,themePreference,folioCatalog,passAuthSession.ts}`, `packages/{formdesk-domain,document-text,feishu-identity,trada-core-db}/src`, and `backend/integrations/feishu-ingress/src` under explicit roles.
- Rejects missing manifest workspaces, unregistered App directories, and same-layer imports from one App into another App.
- Scans split package manifests for forbidden frontend/backend runtime dependencies. The backend-shared role additionally scans `devDependencies` and rejects every manifest-registered App package plus frontend runtimes such as React, `@trada/ui`, and Vite, while allowing its current `@trada/contracts`, `@trada/shared`, Node/Express transport, test, and type-tool dependencies.
- Ignores generated/private/local directories including `node_modules`, `dist`, `dist-server`, generated coverage roots, `output`, `outputs`, `.private`, `.codex-local`, `.playwright-cli`, `data`, `backups`, and `uploads`.
- Prints only file paths, rule names, import specifiers, and dependency names.
- Exits non-zero through the root script because `npm run check:boundaries` invokes the guard with `--strict`.

## 4. Current Violations

`npm run check:boundaries` reports the current dynamic scan counts on every run. Fixed historical counts are intentionally not recorded because registered source roots and package manifests come from the App manifest.

```txt
Dependency boundary check: ok
Scanned source files: <current manifest-derived count>
Scanned package manifests: <current manifest-derived count>
```

No source-import or package-manifest boundary violations were found by the strict script.

Known limitations:

- The script checks imports, ownership and manifests, not route complexity or raw `fetch` usage.
- The script does not parse TypeScript ASTs; it intentionally uses conservative import-specifier matching.
- The script is a conservative scanner rather than a full TypeScript module resolver.

## 5. Migration Plan

1. Keep the strict check in daily use for architecture-sensitive edits.
2. Fix any future reported violations before broad refactors.
3. Split large route modules incrementally only after guardrails are stable.
4. Move app API calls behind app-local API clients page by page.
5. Promote shared UI primitives to `trada/design-system` only when they are business-agnostic and already have stable usage.
