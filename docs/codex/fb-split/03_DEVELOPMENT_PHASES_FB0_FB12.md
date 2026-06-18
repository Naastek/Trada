# Trada Full Frontend / Backend Split — Development Phases FB0-FB12

## Phase Gate Policy

Each phase must follow this loop:

```txt
1. Plan the exact changes.
2. Make the smallest safe diff.
3. Run the phase verification commands.
4. Update the migration report.
5. Continue only if the gate passes.
```

If validation fails because of an environment problem, document it with exact command/output and whether it blocks the migration.

If validation fails because of code changes, stop and fix the phase before continuing.

---

# FB0 — Pre-Migration Audit

## Goal

Create a complete migration plan before moving files.

## Actions

Read:

```txt
README.md
AGENTS.md
package.json
package-lock.json
apps/*/package.json
apps/*/tsconfig*.json
apps/*/vite.config.*
apps/*/src/**
apps/*/server/**
packages/ui/**
packages/contracts/**
packages/shared/**
scripts/check-boundaries.mjs
docs/architecture/**
docs/ui/**
```

Do not print secrets. Do not open `.env.production` contents.

## Deliverables

Create:

```txt
docs/architecture/frontend-backend-split/
  00-current-state.md
  01-file-move-map.md
  02-risk-register.md
  03-validation-baseline.md
  migration-report.md
```

`01-file-move-map.md` must contain a table:

```md
| Source | Target | Type | Move Method | Risk | Validation |
|---|---|---|---|---|---|
```

Classify each file/directory as:

```txt
frontend
backend
shared-contracts
shared-pure
ui-package
docs
runtime-data
secret/env
generated
do-not-move
```

## Stop Conditions

Stop if the repo has unclear tracked secrets or if the target move map is ambiguous.

---

# FB1 — Create Top-Level Workspace Skeleton

## Goal

Create the new physical workspace shape without moving product code yet.

## Actions

Create directories:

```txt
frontend/apps/
frontend/packages/
backend/apps/
```

Create placeholder README files if needed:

```txt
frontend/README.md
backend/README.md
```

Update root `package.json` workspaces to include:

```json
[
  "frontend/apps/*",
  "frontend/packages/*",
  "backend/apps/*",
  "packages/*"
]
```

Keep old `apps/*` in workspaces temporarily only if required during staged migration. Mark this as temporary in the migration report.

Do not move code yet except harmless README/skeleton files.

## Deliverables

Update:

```txt
docs/architecture/frontend-backend-split/migration-report.md
```

---

# FB2 — Move `@trada/ui` to `frontend/packages/ui`

## Goal

Move the shared UI package into the frontend workspace.

## Actions

Use `git mv` if possible:

```bash
git mv packages/ui frontend/packages/ui
```

Keep package name:

```json
"name": "@trada/ui"
```

Update references to old physical path:

```txt
packages/ui
```

to:

```txt
frontend/packages/ui
```

in:

```txt
package.json
package-lock.json
tsconfig*.json
vite.config.*
eslint config
scripts
docs
tests
```

Do not change visual styling.

## Deliverables

Update migration report with moved files and changed references.

## Stop Conditions

Stop if any app cannot resolve `@trada/ui`.

---

# FB3 — Split FormDesk

## Goal

Move FormDesk frontend and backend into separate workspaces as the first low-risk sample.

## Target

```txt
frontend/apps/formdesk/
backend/apps/formdesk/
```

## Actions

Move frontend files from `apps/formdesk` to `frontend/apps/formdesk`, including files such as:

```txt
src/
public/
index.html
vite.config.*
App.css / frontend CSS
frontend tsconfig files
frontend tests
```

Move backend files to `backend/apps/formdesk`, including files such as:

```txt
server/
server tsconfig files
backend tests
backend config
```

Create or update package manifests:

```txt
frontend/apps/formdesk/package.json
backend/apps/formdesk/package.json
```

Target names:

```txt
@trada/formdesk-web
@trada/formdesk-api
```

Frontend package must not depend on backend-only libraries:

```txt
express
pg
drizzle
bcrypt
multer
exceljs
node-cron
```

Backend package must not depend on frontend-only libraries:

```txt
react
react-dom
vite
@vitejs/*
@trada/ui
```

Update imports and relative paths.

Move `.env.example` only if it contains placeholders.
Do not move or print `.env.production`.

If runtime data exists, do not delete it. Move only tracked non-secret sample data if clearly safe. Otherwise document manual runtime data migration.

## Deliverables

Update migration report.

---

# FB4 — Split Platform / PassAuth

## Goal

Move Platform frontend and backend into separate workspaces.

## Target

```txt
frontend/apps/platform/
backend/apps/platform/
```

## Actions

Same pattern as FB3.

Frontend package target name:

```txt
@trada/platform-web
```

Backend package target name:

```txt
@trada/platform-api
```

Preserve auth/session/module-switching behavior exactly.

Do not duplicate FormDesk/Stoka business permissions into Platform.

Update imports, package scripts, tsconfig, Vite config, tests, and docs.

## Deliverables

Update migration report.

---

# FB5 — Split Stoka

## Goal

Move the most complex app after FormDesk and Platform have proven the pattern.

## Target

```txt
frontend/apps/stoka/
backend/apps/stoka/
```

## Actions

Move frontend files:

```txt
apps/stoka/src
apps/stoka/public
apps/stoka/index.html
apps/stoka/vite.config.*
frontend CSS
frontend tests
```

to:

```txt
frontend/apps/stoka/
```

Move backend files:

```txt
apps/stoka/server
server tsconfig
backend tests
backend config
```

to:

```txt
backend/apps/stoka/
```

Target names:

```txt
@trada/stoka-web
@trada/stoka-api
```

Preserve behavior for:

```txt
shipments
inventory
coverage
warehouse
plans
replenishment
imports/exports
operation logs
auth/session checks
```

Do not change database schema.

Do not rewrite XLSX import/export flows.

Update server static asset serving:

- Prefer API-only mode.
- If static serving must remain for deployment compatibility, make the frontend dist path configurable.
- Remove hardcoded references to old `apps/stoka/dist` paths unless explicitly documented.

## Deliverables

Update migration report.

## Stop Conditions

Stop if Stoka build or focused shipment tests fail due to migration changes.

---

# FB6 — Normalize Shared Packages

## Goal

Ensure root shared packages remain pure and usable from both frontend and backend.

## Actions

Check:

```txt
packages/contracts
packages/shared
```

Rules:

```txt
packages/contracts: DTOs, schemas, request/response types only
packages/shared: pure cross-app utilities/types only
```

Forbidden in both:

```txt
React
React DOM
Express app
DB connection
env loading
CSS imports
frontend app imports
backend app imports
```

Update package manifests, exports, tsconfig, and tests if needed.

## Deliverables

Document any violations and fixes in migration report.

---

# FB7 — Normalize Package Manifests, Lockfile, and Root Scripts

## Goal

Make the monorepo installable and scriptable after the split.

## Actions

Update root `package.json` workspaces.

Add or update scripts. Prefer explicit scripts:

```json
{
  "build:web": "npm --workspace ./frontend/packages/ui run build && npm --workspace ./frontend/apps/platform run build && npm --workspace ./frontend/apps/formdesk run build && npm --workspace ./frontend/apps/stoka run build",
  "build:api": "npm --workspace ./backend/apps/platform run build && npm --workspace ./backend/apps/formdesk run build && npm --workspace ./backend/apps/stoka run build",
  "build": "npm run build:web && npm run build:api",
  "lint": "npm run lint:web && npm run lint:api",
  "test": "npm run test:web && npm run test:api",
  "check:boundaries": "node scripts/check-boundaries.mjs --strict"
}
```

If a package does not have lint/test scripts, either add minimal scripts or use `--if-present`. Record the decision.

Update lockfile:

```bash
npm install --package-lock-only --ignore-scripts
```

Do not commit `node_modules`.

## Deliverables

Update migration report.

---

# FB8 — Update Dependency Boundary Guard

## Goal

Make the physical split enforceable.

## Actions

Update:

```txt
scripts/check-boundaries.mjs
```

It must understand:

```txt
frontend/apps/*
frontend/packages/ui
backend/apps/*
packages/contracts
packages/shared
```

Required violations:

```txt
frontend importing backend
frontend importing server/db/repository/env files
frontend package.json containing backend-only runtime deps
backend importing frontend
backend importing @trada/ui
backend importing React/Vite/CSS frontend files
backend package.json containing frontend-only runtime deps
frontend/packages/ui importing app code or backend code
packages/contracts importing React/Express/DB/env
packages/shared importing React/Express/DB/env
```

Do not globally ignore directories named `coverage`; only ignore generated coverage paths.

Add or update tests for the boundary script if practical.

## Deliverables

Update migration report.

---

# FB9 — API Runtime and Dev Environment Boundary

## Goal

Make frontend/backend runtime boundaries explicit.

## Actions

Frontend apps should use one of:

```txt
VITE_API_BASE_URL
Vite dev proxy
existing API client configuration
```

Do not expose backend secrets to frontend.

Create or update `.env.example` files with placeholders only:

```txt
frontend/apps/*/.env.example
backend/apps/*/.env.example
```

No `.env.production` should be tracked.

If currently tracked, remove from git index only:

```bash
git rm --cached <path-to-.env.production>
```

Do not delete local files.

Update API client paths and docs as needed.

## Deliverables

Update:

```txt
docs/architecture/frontend-backend-split/runtime-boundaries.md
```

---

# FB10 — Deployment, Static Assets, and Legacy Path Cleanup

## Goal

Remove old path assumptions and document the new deploy model.

## Actions

Update docs and scripts referring to old paths:

```txt
apps/platform
apps/formdesk
apps/stoka
packages/ui
```

Replace with:

```txt
frontend/apps/*
backend/apps/*
frontend/packages/ui
```

Handle backend static asset serving:

- Preferred: backend is API-only; frontend served separately.
- Compatibility: backend can serve a configurable dist path.

Create:

```txt
docs/ops/frontend-backend-split-deploy.md
```

Old tracked source paths under `apps/*` should no longer contain source code after migration.

Allowed leftover items:

```txt
untracked local env/data/private/generated files
README explaining migration
```

Do not delete local user data.

## Deliverables

Update migration report.

---

# FB11 — Full Validation and Fix Pass

## Goal

Run full validation and fix migration-caused failures.

## Actions

Run the full validation matrix from the verification document.

Fix only migration-related issues:

```txt
broken imports
broken workspace names
broken package scripts
wrong tsconfig includes
wrong Vite aliases
wrong static dist paths
wrong test paths
boundary guard false positives/negatives
```

Do not use this phase for redesign, refactoring unrelated modules, or changing business behavior.

## Deliverables

Create:

```txt
docs/architecture/frontend-backend-split/validation-report.md
```

---

# FB12 — Final Completion Report

## Goal

Declare the split complete only when tracked source structure, scripts, guardrails, and validation are closed.

## Actions

Create:

```txt
docs/architecture/frontend-backend-split/final-report.md
```

Include:

```txt
final directory tree
package list and package names
workspace list
dependency boundary summary
API/runtime model
deployment notes
validation results
known risks
not done intentionally
next recommended phase
```

Also create:

```txt
docs/architecture/frontend-backend-split/future-app-template.md
```

This must explain how to add a new app:

```txt
frontend/apps/<new-app>
backend/apps/<new-app>
optional packages/<new-app>-contracts if truly needed
shared UI via frontend/packages/ui
contracts via packages/contracts
```

## Completion Criteria

The migration is complete only if:

```txt
1. No tracked frontend source remains under old apps/* paths.
2. No tracked backend source remains under old apps/* paths.
3. @trada/ui lives under frontend/packages/ui.
4. Root package workspaces point to frontend/backend/packages.
5. check:boundaries runs strict.
6. package-lock includes new workspaces.
7. build/lint/test status is documented.
8. .env.production is not tracked.
9. final report exists.
```
