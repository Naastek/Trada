# Frontend / Backend Split Deployment

This document describes deployment expectations after Trada's physical frontend/backend split.

## Workspace Roots

Deploy from the full Trada repository checkout recorded in the shared server information directory, so npm workspaces can resolve the root `package-lock.json`, shared packages, frontend apps, and backend apps.

```txt
frontend/apps/platform
frontend/apps/formdesk
frontend/apps/stoka
frontend/packages/ui
backend/apps/platform
backend/apps/formdesk
backend/apps/stoka
packages/contracts
packages/shared
```

The old combined app roots under `apps/*` are no longer workspace package roots. They may still contain untracked local env/data/generated files during migration, but they must not contain tracked source, server, Vite config, or package manifest files.

## Preferred Production Model

Build and serve frontend assets separately from backend APIs:

```bash
npm install
npm run build:web
npm run build:api
```

Recommended static asset targets:

```txt
frontend/apps/platform/dist -> /path/to/passauth-web/
frontend/apps/platform/static -> /path/to/trada-selector/
frontend/apps/formdesk/dist -> /path/to/trada-web-roots/formdesk/
frontend/apps/stoka/dist    -> /path/to/trada-web-roots/stoka/
```

Recommended API services:

```txt
backend/apps/platform -> PassAuth API service
backend/apps/formdesk -> FormDesk API service
backend/apps/stoka    -> Stoka API service or Docker app service
```

Nginx should serve hashed frontend assets with immutable caching and HTML shells with no-cache headers. API prefixes should continue to route through the existing deployment paths:

```txt
/Trada/passauth/api/*
/Trada/formdesk/api/*
/Trada/stoka/api/*
```

Do not restore root `/api/*` compatibility routes as new deployment defaults.

## Stoka Static Compatibility

Stoka's backend can serve a configurable built frontend path for Docker/runtime compatibility.

```txt
FRONTEND_DIST_PATH=/absolute/path/to/frontend/apps/stoka/dist
```

If `FRONTEND_DIST_PATH` is unset, the Stoka API resolves the split workspace default at `frontend/apps/stoka/dist`.

The Docker deployment uses repository-root build context from `backend/apps/stoka/docker-compose.yml` so it can build both:

```txt
frontend/apps/stoka
backend/apps/stoka
```

## Environment Files

Frontend env examples live under `frontend/apps/*/.env.example` and must contain only public `VITE_*` keys.

Backend env examples live under `backend/apps/*/.env.example` and contain server-only placeholders for ports, persistence, sessions, internal tokens, bridge secrets, admin bootstrap placeholders, and optional runtime paths.

No `.env.production` file should be tracked. If a historical production env file appears in git, remove it from the index only:

```bash
git rm --cached <path-to-.env.production>
```

Do not delete local env files from disk.

## Verification

Before deployment after a path or workspace change, run:

```bash
npm install --package-lock-only --ignore-scripts
npm run check:boundaries
npm run lint
npm run test
npm run build
git diff --check
```

For a narrower static-deploy change, also run the ops checks:

```bash
npm run test:ops
node frontend/apps/platform/static/index.test.mjs
node docs/ops/stoka-compose-topology.test.mjs
```
