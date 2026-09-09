# File Move Map

Generated during FB0 on 2026-06-17.

| Source | Target | Type | Move Method | Risk | Validation |
|---|---|---|---|---|---|
| `packages/ui/` | `trada/design-system/` | ui-package | `git mv` | Path references in docs/scripts/lockfile may go stale. | `npm --workspace ./trada/design-system run build`, stale path search. |
| `apps/formdesk/src/` | `frontend/apps/formdesk/src/` | frontend | `git mv` | Imports from FormDesk app-local `shared/` must remain resolvable without importing backend code. | `npm --workspace ./frontend/apps/formdesk run build`, boundary guard. |
| `apps/formdesk/index.html` | `frontend/apps/formdesk/index.html` | frontend | `git mv` | Vite root path changes. | FormDesk web build. |
| `apps/formdesk/vite.config.ts` | `frontend/apps/formdesk/vite.config.ts` | frontend | `git mv` then update aliases/proxy if needed | Proxy config must preserve behavior. | FormDesk web build and tests. |
| `apps/formdesk/tsconfig.app.json` | `frontend/apps/formdesk/tsconfig.app.json` | frontend | `git mv` | Includes must not point to backend-only files. | TypeScript build. |
| `apps/formdesk/server/` | `backend/apps/formdesk/server/` | backend | `git mv` | Runtime paths for SQLite/assets/PDF renderer must remain configurable. | FormDesk API build/tests. |
| `apps/formdesk/shared/` | `trada/foundation/contracts` or app-local shared package decision during FB3 | shared-pure | move only after import audit | Used by both FormDesk web and API; moving blindly can create illegal frontend/backend imports. | FormDesk web/API builds and boundary guard. |
| `apps/formdesk/server/assets/` | `backend/apps/formdesk/server/assets/` | backend | `git mv` | Assets may be runtime business/signing files; do not delete local overrides. | FormDesk API tests. |
| `apps/formdesk/.env.example` | split into `frontend/apps/formdesk/.env.example` and `backend/apps/formdesk/.env.example` | secret/env | edit/move placeholders only | Must not expose server secrets to frontend. | FB9 env scan. |
| `apps/formdesk/.env.production` | no tracked target | secret/env | no content read; remove from index only if tracked | Local secret file must not be deleted or printed. | `git ls-files | grep "\.env.production"`. |
| `apps/formdesk/data`, `dist`, `dist-server`, `node_modules`, `output`, `.playwright-cli` | no move | runtime-data/generated | do-not-move | User/local/generated data. | Ensure not tracked or deleted. |
| `apps/platform/src/` | `frontend/apps/platform/src/` | frontend | `git mv` | Preserve PassAuth UI/API behavior and module switching. | Platform web build/tests. |
| `apps/platform/index.html` | `frontend/apps/platform/index.html` | frontend | `git mv` | Vite root path changes. | Platform web build. |
| `apps/platform/vite.config.ts` | `frontend/apps/platform/vite.config.ts` | frontend | `git mv` then update proxy/env if needed | `VITE_API_BASE_PATH` must stay public-only. | Platform web build/tests. |
| `apps/platform/static/` | `frontend/apps/platform/static/` or documented static shell location during FB4 | frontend | `git mv` if still source-owned | Root switching shell tests/scripts reference old path. | `node frontend/apps/platform/static/index.test.mjs` or updated root script. |
| `apps/platform/server/` | `backend/apps/platform/server/` | backend | `git mv` | Auth/session DB paths and internal module admin clients must preserve behavior. | Platform API build/integration tests. |
| `apps/platform/tests/` | `backend/apps/platform/tests/` | backend | `git mv` | Integration tests import server modules. | Platform API test script. |
| `apps/platform/.env.example` | split into frontend/backend examples | secret/env | edit placeholders only | Frontend cannot include server secrets. | FB9 env scan. |
| `apps/platform/.env.production` | no tracked target | secret/env | no content read; remove from index only if tracked | Local secret file must not be deleted or printed. | `git ls-files | grep "\.env.production"`. |
| `apps/platform/data`, `dist`, `dist-server`, `node_modules` | no move | runtime-data/generated | do-not-move | User/local/generated data. | Ensure not tracked or deleted. |
| `apps/stoka/src/` | `frontend/apps/stoka/src/` | frontend | `git mv` | Large app; ensure no server/db imports remain. | Stoka web build/tests and boundary guard. |
| `apps/stoka/public/` | `frontend/apps/stoka/public/` | frontend | `git mv` | Static asset path changes. | Stoka web build. |
| `apps/stoka/index.html` | `frontend/apps/stoka/index.html` | frontend | `git mv` | Vite root path changes. | Stoka web build. |
| `apps/stoka/vite.config.ts`, `apps/stoka/vitest.config.ts` | `frontend/apps/stoka/` | frontend | `git mv` then update root paths | Tests and aliases may need frontend-only include paths. | Stoka web build/tests. |
| `apps/stoka/server/` | `backend/apps/stoka/server/` | backend | `git mv` | Must not change Stoka API behavior, DB schema, import/export, operation logs, or auth checks. | Stoka API build/tests/focused shipment checks. |
| `apps/stoka/tests/` | `backend/apps/stoka/tests/` | backend | `git mv` | Integration tests import server modules and fixtures. | Stoka API test script. |
| `apps/stoka/drizzle/`, `apps/stoka/drizzle.config.ts` | `backend/apps/stoka/drizzle/`, `backend/apps/stoka/drizzle.config.ts` | backend | `git mv` | Schema/migration paths must remain exact; no schema change. | `db:generate` only if needed; API build/tests. |
| `apps/stoka/Dockerfile`, `apps/stoka/docker-compose.yml`, `.dockerignore` | `backend/apps/stoka/` or deploy docs/scripts decision during FB10 | backend | `git mv` if app-owned deploy files | Build context paths refer to old layout. | Deploy doc/path search. |
| `apps/stoka/.env.example` | split into frontend/backend examples | secret/env | edit placeholders only | Frontend cannot receive server-only placeholders. | FB9 env scan. |
| `apps/stoka/.env.production` | no tracked target | secret/env | no content read; remove from index only if tracked | Local secret file must not be deleted or printed. | `git ls-files | grep "\.env.production"`. |
| `apps/stoka/backups`, `uploads`, `output`, `.playwright-cli`, `dist`, `dist-server`, `node_modules` | no move | runtime-data/generated | do-not-move | User/local/generated data. | Ensure not tracked or deleted. |
| `trada/foundation/contracts/` | `trada/foundation/contracts/` | shared-contracts | no physical move | Must stay pure; already pre-existing untracked workspace work. | `npm --workspace ./trada/foundation/contracts run build`. |
| `trada/foundation/shared/` | `trada/foundation/shared/` | shared-pure | no physical move | Must not import frontend/backend/runtime frameworks. | `npm --workspace ./trada/foundation/shared run build`, boundary guard. |
| `trada/tooling/scripts/check-boundaries.mjs` | same path | docs/tooling | edit | Must understand new frontend/backend layout and package manifests. | `node --check`, strict positive/negative checks. |
| `package.json`, `package-lock.json` | same path | docs/tooling | edit/regenerate lockfile | Workspaces and scripts must match new package paths. | `npm install --package-lock-only --ignore-scripts`, lockfile grep. |
| `README.md`, `AGENTS.md`, `docs/**` | same paths | docs | edit references only | Historical references must be clearly marked; live commands must be correct. | Path search and docs review. |
