# Current State Before Frontend / Backend Split

Generated during FB0 on 2026-06-17.

## Repository Shape

Trada is currently an npm workspaces monorepo with combined frontend/backend app packages:

```txt
apps/formdesk       combined React/Vite web + Express API package
apps/platform       combined PassAuth React/Vite web + Express API package
apps/stoka          combined React/Vite web + Express API/Postgres package
packages/ui         shared frontend UI package
packages/shared     pure shared module access/runtime topology helpers
packages/contracts  pure contract package already present as pending workspace work
```

Root `package.json` currently lists:

```json
[
  "packages/*",
  "apps/formdesk",
  "apps/stoka",
  "apps/platform"
]
```

## App Package Observations

| App | Current package | Frontend source | Backend source | Notes |
|---|---|---|---|---|
| Platform / PassAuth | `@trada/platform` | `apps/platform/src`, `apps/platform/index.html`, `apps/platform/vite.config.ts` | `apps/platform/server`, `apps/platform/tests/integration` | Auth/session/module switching must preserve behavior. `static/` is the root switching shell. |
| FormDesk | `@trada/formdesk` | `apps/formdesk/src`, `apps/formdesk/index.html`, `apps/formdesk/vite.config.ts` | `apps/formdesk/server`, `apps/formdesk/shared` | `shared/` contains FormDesk-specific pure domain helpers used by both sides; keep inside the app boundary unless proven cross-app. |
| Stoka | `@trada/stoka` | `apps/stoka/src`, `apps/stoka/public`, `apps/stoka/vite.config.ts`, `apps/stoka/vitest.config.ts` | `apps/stoka/server`, `apps/stoka/tests`, `apps/stoka/drizzle`, Docker files | Most complex split. Do not change schema, import/export behavior, or Stoka business rules. |

## Shared Packages

| Package | Current path | Current role | Target |
|---|---|---|---|
| `@trada/ui` | `packages/ui` | Shared business-agnostic UI primitives, styles, shell helpers | `frontend/packages/ui` |
| `@trada/contracts` | `packages/contracts` | Pure DTO/schema/API contracts | stays root `packages/contracts` |
| `@trada/shared` | `packages/shared` | Pure runtime topology/module access helpers | stays root `packages/shared` |

## Runtime, Generated, and Local-Only Data

Do not delete or move local runtime/generated data during the split:

```txt
apps/*/node_modules
apps/*/dist
apps/*/dist-server
apps/*/data
apps/stoka/backups
apps/stoka/output
apps/stoka/.playwright-cli
```

Local `.env.production` files are not printed. At audit time, `git status` shows staged deletions for:

```txt
apps/formdesk/.env.production
apps/platform/.env.production
apps/stoka/.env.production
```

`git ls-files | grep "\.env.production"` returns no tracked files. Local files may still exist on disk and must not be deleted.

## Existing Dirty Worktree

The branch was dirty before FB0 docs were created. Pre-existing changes include:

- root `package.json` / `package-lock.json`
- `.gitignore`
- app source changes in Platform, FormDesk, and Stoka
- staged `.env.production` removals
- untracked `packages/contracts`
- untracked boundary/docs work
- untracked archive `Trada_Codex_Final_FB_Split_Prompt_Pack.zip`

These changes are treated as pre-existing user/worktree state. The migration must not revert them.

## Baseline Validation

| Command | Result | Notes |
|---|---|---|
| `git status --short` | pass with dirty tree | Dirty state recorded above. |
| `node -v && npm -v` | pass | Node `v25.2.1`, npm `11.6.2`. |
| `npm run check:boundaries` | pass | Boundary script scanned 194 source files. |
| `npm run lint` | pass | All current workspaces linted. |
| `npm run test` | stopped after timeout | FormDesk passed 13 files / 200 tests. Stoka produced no output for more than 3 minutes after starting and was interrupted with Ctrl-C. Recorded as pre-migration test hang risk. |
| `npm run build` | pass | Current combined packages build. |
| `git diff --check` | pass | No whitespace errors at FB0 baseline. |
