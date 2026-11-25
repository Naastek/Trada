# Runtime Boundaries

This document records the runtime environment boundary after the physical frontend/backend split.

## Frontend Apps

Frontend packages live under:

```txt
frontend/apps/platform
frontend/apps/formdesk
frontend/apps/stoka
frontend/apps/seal
frontend/apps/expenses
frontend/apps/richer
frontend/apps/calculator
frontend/apps/folio
frontend/apps/buttercheck
frontend/apps/label
```

Frontend `.env.example` files must contain only public Vite variables. The current public API settings use the deployed module API prefixes:

```txt
frontend/apps/platform/.env.example: VITE_API_BASE_PATH=/trada/passauth/api
frontend/apps/formdesk/.env.example: VITE_API_BASE_PATH=/trada/formdesk/api
frontend/apps/stoka/.env.example: VITE_API_BASE_PATH=/trada/stoka/api
frontend/apps/richer/.env.example: VITE_API_BASE_PATH=/api (local development only; production injects /trada/richer/api)
```

The browser clients map existing `/api/*` call sites through `VITE_API_BASE_PATH`:

| App | Client | Default behavior |
|---|---|---|
| Platform | `frontend/apps/platform/src/api.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/passauth/api`. |
| FormDesk | `frontend/apps/formdesk/src/api/client.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/formdesk/api`. |
| Stoka | `frontend/apps/stoka/src/api/client.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/stoka/api`. |
| Seal | `frontend/apps/seal/src/api/client.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/seal/api`; legacy `/seal/api` inputs are normalized to the Trada prefix. |
| Expenses | `frontend/apps/expenses/src/api/client.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/expenses/api`. |
| Richer | `frontend/apps/richer/src/api.ts` | Uses `VITE_API_BASE_PATH`, then falls back to `/trada/richer/api`. |
| Calculator | `frontend/apps/calculator/src/api.ts` | Uses the manifest-derived `/trada/calculator/api` path. |
| Folio | `frontend/apps/folio/src/api.ts` | Uses the manifest-derived `/trada/folio/api` path. |
| ButterCheck | `frontend/apps/buttercheck/src/api.ts` | Uses the manifest-derived `/trada/buttercheck/api` path. |
| Label | `frontend/apps/label/src/api.ts` | Uses the manifest-derived `/trada/label/api` path. |

Frontend Vite dev servers proxy the module-prefixed API paths to the matching backend through these optional local-only shell variables:

```txt
PASSAUTH_DEV_SERVER_URL
FORMDESK_DEV_SERVER_URL
STOKA_DEV_SERVER_URL
SEAL_DEV_SERVER_URL
EXPENSES_DEV_SERVER_URL
RICHER_DEV_SERVER_URL
CALCULATOR_DEV_SERVER_URL
FOLIO_DEV_SERVER_URL
BUTTERCHECK_DEV_SERVER_URL
LABEL_DEV_SERVER_URL
```

The old deployed root `/api/*` compatibility entry is retired. Dev-only Vite proxy compatibility must not be documented or used as the production API base path.

These proxy variables are read by Vite config at dev/build tooling time. They are not `VITE_` variables and must not be placed in frontend `.env.example` files.

Frontend env files must not contain database URLs, session secrets, internal tokens, admin passwords, bridge secrets, cookie signing secrets, backup paths, or server private keys.

## Backend Apps

Backend packages live under:

```txt
backend/apps/platform
backend/apps/formdesk
backend/apps/stoka
backend/apps/seal
backend/apps/expenses
backend/apps/richer
backend/apps/calculator
backend/apps/folio
backend/apps/buttercheck
backend/apps/label
```

Backend `.env.example` files contain server-only placeholders for ports, persistence paths, cookies, sessions, internal module calls, and bootstrap credentials. Production deployments must provide real values outside the repository.

| App | Env template | Server-owned examples |
|---|---|---|
| Platform | `backend/apps/platform/.env.example` | `PLATFORM_SQLITE_PATH`, `PLATFORM_SESSION_SECRET`, `TRADA_INTERNAL_TOKEN`, internal module base URLs (`/internal/platform`), initial admin placeholders. |
| FormDesk | `backend/apps/formdesk/.env.example` | `SQLITE_PATH`, optional Core PG `DATABASE_URL` (read-only `folio.*`), FormDesk session cookie settings, `AUTH_BRIDGE_SECRET`, `TRADA_INTERNAL_TOKEN`, required-mode `PLATFORM_AUTH_MODE` / `PLATFORM_AUTH_VERIFY_URL`, optional `CHROME_BIN`. |
| Stoka | `backend/apps/stoka/.env.example` | Core PG `CORE_DATABASE_URL` / `STOKA_DB_SCHEMA=stoka`, Stoka session and bridge secrets, internal token, auth bridge settings, initial admin placeholder, optional compatibility user JSON, optional `FRONTEND_DIST_PATH`. |
| Seal | `backend/apps/seal/.env.example` | SQLite/data/upload paths, internal token, required-mode PassAuth verifier settings and bootstrap placeholders. Seal does not issue a local session cookie. |
| Expenses | `backend/apps/expenses/.env.example` | SQLite/upload paths, Expenses-only Feishu settings and encryption secret, internal token, and required-mode PassAuth verifier settings. |
| Richer | `backend/apps/richer/.env.example` | Core PostgreSQL (`public.*` + `folio.*`), storage/backup identities, Qwen server settings, internal token, and required-mode PassAuth verifier settings. |
| Calculator | `backend/apps/calculator/.env.example` | SQLite path and required-mode PassAuth verifier settings. |
| Folio | `backend/apps/folio/.env.example` | Core PostgreSQL `DATABASE_URL` (`folio.*` schema), `FOLIO_STORAGE_DIR`, `TRADA_INTERNAL_TOKEN`, `FOLIO_LABEL_TOKEN`, and required-mode PassAuth verifier settings. |
| Buttercheck | `backend/apps/buttercheck/.env.example` | Required-mode PassAuth verifier settings, `BUTTERCHECK_MAX_MEMORY_MIB`, and capability-override SQLite (`buttercheck-permissions.sqlite`). |
| Label | `backend/apps/label/.env.example` | Independent SQLite path, `FOLIO_BASE_URL`, `FOLIO_LABEL_TOKEN`, and required-mode PassAuth verifier settings. |

ButterCheck uses required-mode PassAuth verification and bounded in-memory evidence; it persists only permission overrides and permission audit in `buttercheck-permissions.sqlite`, with no upload directory or persistent business evidence archive.

Label is runtime-enabled in production using required-mode PassAuth with no local profile. Its own SQLite stores per-account templates; Folio owns entities and contacts, and the Folio service token stays server-side.

`FRONTEND_DIST_PATH` is a backend-only Stoka override for serving the built frontend from a non-default path. If unset, the Stoka API resolves the split workspace default at `frontend/apps/stoka/dist`.

## Production Env Files

No `.env.production` file should be tracked in git. If a historical tracked production env file appears, remove it from the index only with:

```bash
git rm --cached <path-to-.env.production>
```

Do not delete local production env files from disk. They may contain deployment-specific private values and must stay local.
