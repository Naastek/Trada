# Current State After Frontend / Backend Split

Originally generated during FB0 on 2026-06-17 and refreshed during DR0 on 2026-06-18.

## Repository Shape

Trada is currently an npm workspaces monorepo with physically separated frontend and backend app packages:

```txt
frontend/apps/platform   PassAuth React/Vite web package
frontend/apps/formdesk   FormDesk React/Vite web package
frontend/apps/stoka      Stoka React/Vite web package
frontend/apps/seal       Seal React/Vite web package
trada/design-system     shared frontend UI package
backend/apps/platform    PassAuth Express API package
backend/apps/formdesk    FormDesk Express API package
backend/apps/stoka       Stoka Express API/Postgres package
backend/apps/seal        Seal Express API package
trada/foundation/shared          pure shared module access/runtime topology helpers
trada/foundation/contracts       pure contract package
```

Root `package.json` currently lists:

```json
[
  "frontend/apps/*",
  "frontend/packages/*",
  "backend/apps/*",
  "packages/*"
]
```

## App Package Observations

| App | Current package | Frontend source | Backend source | Notes |
|---|---|---|---|---|
| Platform / PassAuth | `@trada/platform-web` / `@trada/platform-api` | `frontend/apps/platform/src`, `frontend/apps/platform/static`, `frontend/apps/platform/vite.config.ts` | `backend/apps/platform/server`, `backend/apps/platform/tests/integration` | Auth/session/module switching must preserve behavior. `static/` is the root switching shell. |
| FormDesk | `@trada/formdesk-web` / `@trada/formdesk-api` | `frontend/apps/formdesk/src`, `frontend/apps/formdesk/shared`, `frontend/apps/formdesk/vite.config.ts` | `backend/apps/formdesk/server`, `backend/apps/formdesk/shared` | FormDesk-specific pure domain helpers remain app-local; do not promote business data to shared packages. |
| Stoka | `@trada/stoka-web` / `@trada/stoka-api` | `frontend/apps/stoka/src`, `frontend/apps/stoka/public`, `frontend/apps/stoka/vite.config.ts`, `frontend/apps/stoka/vitest.config.ts` | `backend/apps/stoka/server`, `backend/apps/stoka/tests`, `backend/apps/stoka/drizzle`, Docker files | Do not change schema, import/export behavior, Stoka business rules or permissions while improving frontend readiness. |
| Seal | `@trada/seal-web` / `@trada/seal-api` | `frontend/apps/seal/src`, `frontend/apps/seal/shared`, `frontend/apps/seal/vite.config.ts` | `backend/apps/seal/server`, `backend/apps/seal/shared` | Seal owns use-seal records, uploaded originals, stamp/signature assets, archive PDFs, search and audit data. |

## Shared Packages

| Package | Current path | Current role | Target |
|---|---|---|---|
| `@trada/ui` | `trada/design-system` | Shared business-agnostic UI primitives, styles, shell helpers | stays `trada/design-system` |
| `@trada/contracts` | `trada/foundation/contracts` | Pure DTO/schema/API contracts | stays root `trada/foundation/contracts` |
| `@trada/shared` | `trada/foundation/shared` | Pure runtime topology/module access helpers | stays root `trada/foundation/shared` |

## Runtime, Generated, and Local-Only Data

Do not delete or move local runtime/generated data after the split:

```txt
frontend/apps/*/node_modules
frontend/apps/*/dist
backend/apps/*/node_modules
backend/apps/*/dist-server
backend/apps/*/data
backend/apps/stoka/backups
backend/apps/stoka/output
backend/apps/stoka/.playwright-cli
backend/apps/seal/uploads
```

Local `.env.production` files are not printed. `git ls-files | grep "\.env.production"` returns no tracked files. Local files may still exist on disk and must not be deleted.

## Existing Dirty Worktree

DR0 design-readiness baseline on 2026-06-18 started with one untracked user-provided plan file:

```txt
?? docs/codex/design-readiness-dr0-dr4.md
```

Do not revert unrelated user/worktree state.

## Baseline Validation

| Command | Result | Notes |
|---|---|---|
| `git status --short` | pass with dirty tree | DR0 plan file recorded above. |
| `git diff --check` | pass | No whitespace errors at DR0 baseline. |
| `npm --workspace ./frontend/apps/stoka run test:run -- --reporter=verbose` | pass | Stoka frontend passed 37 files / 231 tests, with existing act warnings recorded in `docs/ui/design-readiness-baseline.md`. |

The historical Stoka backend full-suite blocker remains separate and must not be marked resolved until root tests pass.
