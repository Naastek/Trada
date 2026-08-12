# Dependency Boundaries

## 1. Allowed Dependency Direction

```txt
frontend/apps/*
  -> frontend/packages/ui
  -> packages/shared pure utilities
  -> packages/contracts, if present
  -> app-local shared/contracts

backend/apps/*
  -> packages/backend-kit proven backend transport invariants
  -> packages/document-text for business-neutral PDF/image text extraction where needed
  -> packages/shared pure utilities
  -> packages/contracts, if present
  -> app-local shared/contracts

packages/backend-kit
  -> packages/shared pure utilities
  -> packages/contracts wire DTOs
  -> backend runtime libraries required by a proven transport invariant
  -> no frontend/apps/* or backend/apps/* source/package dependency
  -> no React, @trada/ui, Vite, CSS, or other frontend runtime dependency
  -> no App-owned permissions, data, workflow, credentials, or Feishu implementation

packages/document-text
  -> PDF/image parsing, preprocessing, and local OCR runtime libraries only
  -> no frontend/apps/* or backend/apps/* source/package dependency
  -> no invoice classification, contract fields, App permissions, persistence, provider credentials, or workflow policy

frontend/packages/ui
  -> no frontend/apps/* or backend/apps/*
  -> no server/db/env/repository
  -> no business-specific Stoka/FormDesk logic

packages/shared
  -> no React
  -> no Express/server runtime
  -> no database driver
  -> no env loading
  -> no app-specific business data

packages/contracts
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

### frontend/packages/ui forbidden

`frontend/packages/ui/**` must not import:

- `frontend/apps/*`
- `backend/apps/*`
- database code
- env/secrets
- Stoka-only or FormDesk-only business logic
- Express, PostgreSQL, SQLite, Drizzle, or dotenv modules

### packages/shared forbidden

`packages/shared/**` must not import:

- React
- React DOM
- Express
- Vite/browser-only modules
- database drivers
- env loaders
- `@trada/ui`
- `frontend/apps/*`
- `backend/apps/*`

### packages/contracts forbidden

`packages/contracts/**` must not import:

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

### packages/backend-kit forbidden

`packages/backend-kit/**` and `packages/document-text/**` must not import or declare a runtime/development dependency on:

- `frontend/apps/*` or `backend/apps/*` source
- any frontend or backend App package registered in `packages/shared/src/app-manifest.json`
- React, React DOM, `@trada/ui`, Vite, CSS, and other frontend runtime imports or package dependencies
- App-owned permissions, profiles, workflows, database clients, credentials, Feishu connections, tokens, mappings, approval states, or event handling

`@trada/contracts` and `@trada/shared` remain allowed because they expose wire DTOs and business-neutral invariants. Admission to `backend-kit` still requires two long-lived adapters and a shared invariant; passing this dependency gate alone does not justify promotion.

## 3. Recommended Enforcement

Use staged enforcement:

1. Run `npm run check:boundaries` before broad frontend, backend, shared package, or UI package work.
2. Keep `scripts/check-boundaries.test.mjs` updated when adding new forbidden dependency classes.
3. Add ESLint `no-restricted-imports` only after the custom script rules are accepted, so local editor feedback matches CI.
4. Consider architecture tests for known critical boundaries, such as Platform not persisting module business permissions.

Current script behavior:

- Dynamically discovers registered frontend/backend App source roots from `packages/shared/src/app-manifest.json`, then scans `frontend/packages/ui/src`, `packages/contracts/src`, `packages/shared/src`, `packages/backend-kit/src`, and `packages/document-text/src` under explicit roles.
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
5. Promote shared UI primitives to `frontend/packages/ui` only when they are business-agnostic and already have stable usage.
