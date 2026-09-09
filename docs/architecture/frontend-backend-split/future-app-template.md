# Adding a New Trada App

Use the guarded scaffold for any future Trada module. It keeps frontend and backend as separate workspace packages, registers ownership in the App manifest, and updates root aggregate commands without replacing their existing steps.

## Agent workflow (required)

Start with the default dry-run and review every planned path:

```bash
npm run scaffold:app -- \
  --key <lowercase-key> \
  --label "<Display label>" \
  --port <backend-port> \
  --public-path /trada/<key>/ \
  --api-path /trada/<key>/api
```

The command writes nothing unless `--write` is present. After reviewing the plan, create the workspaces with the same arguments plus `--write`. The scaffold fails closed on path traversal, symlinks, existing targets, and App manifest identity, port, package, workspace, or route collisions. `--root` exists only to run the same contract against an isolated repository root in tests or tooling.

Every generated business App starts with `lifecycle=active`, `runtimeEnabled=false`, and `grantable=false`. It is intentionally absent from the App switch and receives no Nginx, systemd, production deploy, database, local profile, RBAC, Feishu, upload, backup, or business API wiring. Do not enable it until those app-local boundaries and their tests exist.

Before write mode creates even its private lock, it resolves every generated-workspace dependency and exported CSS entry, every local ESLint/TypeScript/Vite preset, every required package executable, and a `python3` runtime with verified directory-fd no-replace rename and `fcntl.flock` support. The runtime probe operates only in an operating-system temporary directory; missing support makes `--write` fail with zero repository mutation. Scaffold-owned repository files and directories are created and renamed through inherited, identity-checked directory descriptors using create-if-absent operations. On Darwin the bridge uses `renameatx_np(RENAME_EXCL | RENAME_NOFOLLOW_ANY)`; on Linux it uses `renameat2(RENAME_NOREPLACE)`. It never falls back to a check-then-path mutation, and no published file shares an inode with writable staging or retained CAS evidence.

A write runs the existing manifest artifact generator and its TypeScript emit only against private copies in an operating-system temporary directory. It inventories changed generated sources and dist files, records their original/next digests in the transaction journal, and installs or rolls them back through the same descriptor-bound CAS as the manifest; generator and `tsc` path writes never target the live repository. The generator's direct entry point follows the same rule: TypeScript runs only on private copies, managed parents and targets reject symlinks, missing targets use no-replace rename, and existing targets use an atomic exchange that restores a concurrent foreign file. Superseded generated files move to the gitignored mode-0700 `.codex-local/manifest-generator-terminal/` directory. Clean that terminal only during an offline maintenance window after proving no generator or scaffold process is active. The scaffold then checks every planned generated artifact and architecture boundary, runs frontend TypeScript, emits the backend TypeScript build into a private operating-system temporary directory, runs both ESLint checks, loads the Vite config, and completes a real Vite production build into the same private temporary root. It rolls back its own new workspaces, generated artifacts, and manifest/root-package changes if any check fails. It does not update `package-lock.json`; after a successful write, run `npm install --package-lock-only --ignore-scripts`, review the lockfile diff, then run the validation commands below.

Write mode is serialized on Darwin and Linux by `fcntl.flock` on an inherited descriptor for the persistent private `.codex-local/scaffold.lock` file. The Node process retains the same open-file description for the entire mutation and releases it only after recording the final owner state. Owner state is an append-only, digest-chained sequence in `.codex-local/scaffold-owner-records/`; generations are installed with create-if-absent semantics and are never replaced or deleted by the scaffold. Each generation carries only the HMAC tokens referenced by authenticated transaction markers, so retries neither lose recovery authority nor accumulate orphan bootstrap tokens.

Bootstrap is built completely outside `.codex-local/scaffold-transactions/` and becomes a visible `.creating-*` transaction through one atomic rename only after its ownership marker, staged workspaces, and initial journal are durable. A `.creating-*` directory is promoted only when its marker authenticates against an owner token, its digest matches the canonical journal, its directory identity is stable, and its phase-specific file and directory inventories are exact. Journal changes are append-only `journal.NNNNNN.json` generations with contiguous sequence and successor checks; no journal pathname is overwritten. Recovery reconciles an interrupted frontend/backend rename against exact visible workspace content. Rollback has explicit monotonic `rolling-back` intents and a `rollback-ready` recovery branch for the same reason.

The same authentication and exact file/directory inventory checks run again before completion, rollback retention, and `.completed-*` recovery. Successful and rolled-back transactions remain as authenticated `.completed-*` and `.rolled-back-*` tombstones; the scaffold does not unlink transaction content or remove owner history. A separate future maintenance command may prune verified history, but normal writes never do. Root `package.json` and manifest replacement first quarantines the exact compared inode inside the transaction and then installs the prepared version without overwriting a reappearing path. Concurrent foreign, replaced, incomplete, extra, or managed-file content therefore fails closed and remains on disk. After an abrupt process termination, rerun the same command to resume an intact owned transaction; incomplete bootstrap/staging remnants outside the transaction scan are retained and their unreferenced tokens are pruned on the next lock acquisition.

## Create Frontend App

```txt
frontend/apps/<app-name>
```

Package name:

```txt
@trada/<app-name>-web
```

Allowed dependencies:

```txt
@trada/ui
@trada/contracts
@trada/shared
react
react-dom
vite
@vitejs/*
browser-safe UI/data libraries
```

Required files:

```txt
frontend/apps/<app-name>/package.json
frontend/apps/<app-name>/src/
frontend/apps/<app-name>/index.html
frontend/apps/<app-name>/vite.config.ts
frontend/apps/<app-name>/tsconfig.json
frontend/apps/<app-name>/.env.example
```

Frontend `.env.example` may contain only public `VITE_*` values.

## Create Backend App

```txt
backend/apps/<app-name>
```

Package name:

```txt
@trada/<app-name>-api
```

Allowed dependencies:

```txt
@trada/contracts
@trada/shared
server/runtime libraries
```

Required files:

```txt
backend/apps/<app-name>/package.json
backend/apps/<app-name>/server/
backend/apps/<app-name>/server/createApp.test.ts
backend/apps/<app-name>/tsconfig.json
backend/apps/<app-name>/.env.example
```

Backend `.env.example` should contain server-only placeholders. Do not put backend secrets in frontend env files.

## Add Contracts

Prefer root shared contracts first:

```txt
trada/foundation/contracts
```

Create an app-specific contract package only if the contract becomes too large or independently versioned. Do not put Express routes, DB code, env loading, CSS, or React UI in contracts.

## UI Rules

Use shared primitives from:

```txt
trada/design-system
```

Keep app-specific business components in:

```txt
frontend/apps/<app-name>/src/components
```

Promote to `trada/design-system` only when a component is business-agnostic, has stable behavior, and is needed by at least two apps.

Keep the scaffold-generated URL navigation contract in place. Top-level pages, business tabs, sidebar records, and drilldowns that replace the main workspace must survive refresh through validated URL state. Permission or stale-data fallbacks must normalize the URL while preserving unrelated query parameters and hashes. When adding navigation values, extend the generated navigation model and its real-DOM refresh regression test instead of introducing React-memory-only page state.

## Backend Rules

Keep app-specific business data, permissions, repositories, migrations, backups, logs, and service logic inside:

```txt
backend/apps/<app-name>
```

Do not persist app business permissions or app business data in Platform/auth.

## Required Scripts

Frontend package scripts:

```json
{
  "dev": "vite",
  "build": "npm --prefix ../../../trada/foundation/shared run build && tsc -b && vite build",
  "lint": "eslint .",
  "test:run": "vitest run --fileParallelism=false"
}
```

Backend package scripts:

```json
{
  "dev": "tsx watch server/index.ts",
  "build": "npm --prefix ../../../trada/foundation/shared run build && tsc -p tsconfig.json",
  "start": "node dist-server/server/index.js",
  "lint": "eslint .",
  "test:run": "vitest run --fileParallelism=false"
}
```

Adjust the commands only when the new app has a documented reason.

## Root Workspace Updates

The root workspace globs already include:

```json
[
  "frontend/apps/*",
  "frontend/packages/*",
  "backend/apps/*",
  "packages/*"
]
```

The scaffold adds `dev:<key>` and appends the frontend/backend workspace to the existing build, lint, and test aggregate scripts. It refuses to invent or overwrite a missing aggregate command. Keep frontend and backend app commands separate.

## Boundary Guard Updates

The scaffold updates `trada/foundation/shared/src/app-manifest.json`; the boundary guard discovers the new source roots from that manifest. Update `trada/tooling/scripts/check-boundaries.mjs` only if the new app introduces a genuinely new forbidden dependency class not covered by existing rules.

Required validation:

```bash
npm install --package-lock-only --ignore-scripts
npm run verify:architecture
npm --workspace ./frontend/apps/<app-name> run build
npm --workspace ./backend/apps/<app-name> run build
npm --workspace ./frontend/apps/<app-name> run lint --if-present
npm --workspace ./backend/apps/<app-name> run lint --if-present
npm --workspace ./frontend/apps/<app-name> run test:run --if-present
npm --workspace ./backend/apps/<app-name> run test:run --if-present
git diff --check
```

## Do Not Do

- Do not add the new app to an existing frontend SPA.
- Do not place business components in `trada/design-system` by default.
- Do not place app-specific permissions, data models, backup logic, env loading, or database code in `trada/foundation/shared`.
- Do not introduce root `/api/*` compatibility routes as the default API surface.
- Do not track `.env.production` or real deployment secrets.
- Do not set `runtimeEnabled=true` or `grantable=true` merely because the generated health-only shell builds.
- Do not add Nginx, systemd, App switch, or deploy wiring in the scaffold change; those are separately reviewed activation steps.
