# Trada Frontend / Backend Split Final Report

## Final Status

NOT COMPLETE

## Final Directory Tree

```txt
frontend/
  apps/
    platform/
    formdesk/
    stoka/
    seal/
  packages/
    ui/
backend/
  apps/
    platform/
    formdesk/
    stoka/
    seal/
packages/
  contracts/
  shared/
```

## Workspace Packages

| Package | Path | Type |
|---|---|---|
| `@trada/platform-web` | `frontend/apps/platform` | frontend app |
| `@trada/formdesk-web` | `frontend/apps/formdesk` | frontend app |
| `@trada/stoka-web` | `frontend/apps/stoka` | frontend app |
| `@trada/seal-web` | `frontend/apps/seal` | frontend app |
| `@trada/ui` | `trada/design-system` | frontend shared UI |
| `@trada/platform-api` | `backend/apps/platform` | backend app |
| `@trada/formdesk-api` | `backend/apps/formdesk` | backend app |
| `@trada/stoka-api` | `backend/apps/stoka` | backend app |
| `@trada/seal-api` | `backend/apps/seal` | backend app |
| `@trada/contracts` | `trada/foundation/contracts` | shared contracts |
| `@trada/shared` | `trada/foundation/shared` | shared utilities |

Root workspaces:

```json
[
  "frontend/apps/*",
  "frontend/packages/*",
  "backend/apps/*",
  "packages/*"
]
```

## Dependency Boundary Summary

- Frontend apps may use `@trada/ui`, `@trada/contracts`, `@trada/shared`, app-local browser code, and browser-safe libraries.
- Backend apps may use `@trada/contracts`, `@trada/shared`, app-local server code, and server/runtime libraries.
- `trada/design-system` is frontend-only and must not import app business code or backend/server/db/env code.
- `trada/foundation/contracts` is type/schema-only and must not import React, Express, DB, env, CSS, or app runtime modules.
- `trada/foundation/shared` remains pure cross-app utilities and must not own app business data, database access, backup logic, env loading, or production config.
- `npm run check:boundaries` runs `node trada/tooling/scripts/check-boundaries.mjs --strict` and checks both source imports and package manifests.

## Runtime Model

- Frontend apps read only public `VITE_*` browser variables.
- Backend apps own server-only env placeholders, persistence paths, session/cookie config, internal tokens, bridge secrets, and bootstrap/admin placeholders.
- Platform owns shared auth/account/session/module-grant persistence only.
- FormDesk owns FormDesk business data, SQLite repository, signatures/stamps assets, PDF rendering, and FormDesk customer permissions.
- Stoka owns Stoka business data, PostgreSQL/Drizzle runtime, roles/business permissions, operation logs, backups, and imports/exports.
- Seal owns Seal use-seal records, OA screenshots, uploaded originals, stamp/signature assets, archived PDFs, search indexes and audit data.
- Stoka API can serve a compatibility frontend dist path through `FRONTEND_DIST_PATH`; otherwise it resolves `frontend/apps/stoka/dist`.

## Deployment Notes

- Preferred model: serve frontend build outputs separately and run backend API services separately.
- Static outputs:
  - `frontend/apps/platform/dist -> /path/to/passauth-web/`
  - `frontend/apps/formdesk/dist -> /path/to/trada-web-roots/formdesk/`
  - `frontend/apps/stoka/dist -> /path/to/trada-web-roots/stoka/`
  - `frontend/apps/seal/dist -> /path/to/trada-web-roots/seal/`
- API services:
  - `backend/apps/platform`
  - `backend/apps/formdesk`
  - `backend/apps/stoka`
  - `backend/apps/seal`
- Stoka Docker uses repo-root build context from `backend/apps/stoka/docker-compose.yml`.
- Deployment details are documented in `docs/ops/frontend-backend-split-deploy.md`.

## Old Path Cleanup

- Old tracked frontend source under `apps/*`: no.
- Old tracked backend source under `apps/*`: no.
- Old tracked runtime package manifests under `apps/*`: no.
- `@trada/ui` location: `trada/design-system`.
- Tracked `.env.production`: no.
- Local old app directories may still contain ignored user/local/generated files; they were not deleted.

## Validation Results

| Command | Result | Notes |
|---|---|---|
| `git ls-files "apps/*/src/**" "apps/*/server/**" "apps/*/vite.config.*" "apps/*/package.json"` | pass | No tracked old app source/runtime package files. |
| `git ls-files \| grep "\.env.production" \|\| true` | pass | No tracked production env files. |
| `npm install --package-lock-only --ignore-scripts` | pass | Lockfile up to date; existing npm audit findings remain. |
| `npm run check:boundaries` | pass | Strict guard passed. |
| `npm run lint` | pass | Package, web, and API lint passed. |
| `npm run test` | fail | FB12 final gate failed in Stoka API. Repeated reruns failed in different Stoka API tests, including route 404 mismatches, expected 201/got 400, and `socket hang up`. |
| `npm run build` | pass | Root web and API builds passed. |
| Explicit frontend/backend workspace builds | pass | UI, Platform, FormDesk, Stoka, and Seal frontend/backend builds passed where those workspaces were included by the current aggregate scripts. |
| `git diff --check` | pass | No whitespace errors after FB12 blocker/report edits. |

## Known Risks

| Risk | Severity | Owner | Next Action |
|---|---:|---|---|
| FB12 final root test gate is failing. | High | Maintainer | Investigate and stabilize Stoka API full-suite test harness, then rerun `npm run test`. |
| Stoka API full-suite failures vary across runs. | High | Maintainer | Use `docs/architecture/frontend-backend-split/blockers/FB12-blocker.md` as the starting point; focused subsets pass, so isolate long-suite resource or process state. |
| Existing npm audit findings remain. | Medium | Maintainer | Review separately from the split; do not batch with path migration. |
| Stoka API tests are slow and quiet under default reporter. | Medium | Maintainer | Keep `test:stoka:verbose` for diagnosis and consider adopting verbose output in CI. |
| Local ignored files may still exist under old `apps/*` paths. | Medium | Maintainer | Do not delete automatically; clean manually only after confirming no local data is needed. |
| Historical docs still contain old paths. | Low | Maintainer | Keep as history unless the doc is used as current operating guidance. |

## Not Done Intentionally

- No UI redesign or design-system rollout.
- No API response behavior changes.
- No database schema changes.
- No deletion of local env files, data files, backups, `node_modules`, `dist`, or generated assets.
- No migration of FormDesk/Stoka/Seal business permissions into Platform.
- No promotion of app-specific business components into `trada/design-system`.
- No broad route/service/repository refactor beyond path and package-boundary fixes required for the split.

## Next Recommended Phase

1. Resolve the FB12 blocker in `docs/architecture/frontend-backend-split/blockers/FB12-blocker.md`.
2. Rerun `npm run test` from the repository root until it passes cleanly.
3. Rerun `npm run check:boundaries`, `npm run lint`, `npm run build`, and `git diff --check`.
4. Update this report from `NOT COMPLETE` to `COMPLETE` only after the final gate passes or the maintainer explicitly accepts the Stoka API full-suite instability as external to this split.
