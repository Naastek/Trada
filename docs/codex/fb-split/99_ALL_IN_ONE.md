# Trada Final Frontend / Backend Split — All In One


---


# Trada Final Frontend / Backend Split Prompt Pack

目标：让 Codex 按阶段把 Trada 从当前 `apps/*` 混合结构，迁移成标准物理前后端分离 monorepo。

本套件只处理 **前后端物理拆分、workspace、依赖边界、构建/测试/部署路径、最终验证**。
不包含 Claude Design、handoff、UI redesign、Design System 落地任务。

## 最终目标结构

```txt
frontend/
  apps/
    platform/        # @trada/platform-web
    formdesk/        # @trada/formdesk-web
    stoka/           # @trada/stoka-web
  packages/
    ui/              # @trada/ui

backend/
  apps/
    platform/        # @trada/platform-api
    formdesk/        # @trada/formdesk-api
    stoka/           # @trada/stoka-api

packages/
  contracts/         # @trada/contracts
  shared/            # @trada/shared
```

## 你应该放进项目的位置

建议把文件放到：

```txt
docs/codex/fb-split/
  00_README.md
  01_CODEX_GOAL.md
  02_ARCHITECTURE_DECISION.md
  03_DEVELOPMENT_PHASES_FB0_FB12.md
  04_VERIFICATION_GATES_FB0_FB12.md
  05_BOUNDARY_RULES.md
  06_REPORT_TEMPLATES.md
```

也可以只放：

```txt
docs/codex/fb-split/99_ALL_IN_ONE.md
```

## 给 Codex 的用法

Codex Goal 里只粘贴 `01_CODEX_GOAL.md` 的内容。
不要把长文档全部粘进 Goal；让 Codex 读取 repo 内文档执行。

## 强制原则

1. 一个阶段一个验证门。
2. 使用 `git mv` 保留历史。
3. 不做 UI redesign。
4. 不改 API 行为。
5. 不改数据库 schema。
6. 不打印 secrets。
7. 不删除本地 env、数据库、private、backup、generated assets。
8. 如果某个阶段失败，停止并写 blocker report，不要猜。


---


# Codex Goal — Trada Full Frontend / Backend Physical Split

Read and follow these documents exactly:

1. `docs/codex/fb-split/02_ARCHITECTURE_DECISION.md`
2. `docs/codex/fb-split/03_DEVELOPMENT_PHASES_FB0_FB12.md`
3. `docs/codex/fb-split/04_VERIFICATION_GATES_FB0_FB12.md`
4. `docs/codex/fb-split/05_BOUNDARY_RULES.md`
5. `docs/codex/fb-split/06_REPORT_TEMPLATES.md`

Execute phases FB0 through FB12 in order.

Primary objective: physically split Trada into a standard monorepo with separated frontend and backend workspaces:

- `frontend/apps/platform`, `frontend/apps/formdesk`, `frontend/apps/stoka`
- `frontend/packages/ui`
- `backend/apps/platform`, `backend/apps/formdesk`, `backend/apps/stoka`
- root-level `packages/contracts` and `packages/shared`

Architecture rule: apps must remain separate workspace packages. Shared UI belongs in `frontend/packages/ui`; app-specific business components stay inside their app until proven reusable.

Do not create one giant frontend SPA.
Do not do UI redesign or Design System implementation.
Do not change API response behavior.
Do not change database schema.
Do not delete local env files, databases, private files, backups, `node_modules`, `dist`, or generated assets.
Do not print secrets.
Use `git mv` where practical.
Make small phase-based diffs.

After every phase, run the required self-verification from the verification document and update the migration report.
If a phase is unsafe or validation fails, stop and document the blocker instead of guessing.

Final deliverables: completed physical split, updated workspaces/scripts/lockfile/boundary guards/docs, validation reports, and final migration report.


---


# Trada Frontend / Backend Split — Architecture Decision

## BLUF

Use **frontend-centralized + app-separated packages**.

Recommended structure:

```txt
frontend/
  apps/
    platform/
    formdesk/
    stoka/
  packages/
    ui/

backend/
  apps/
    platform/
    formdesk/
    stoka/

packages/
  contracts/
  shared/
```

Do **not** create one giant frontend SPA. Each app remains an independently buildable package.

---

## Why App Packages Should Stay Separate

| Option | Decision | Reason |
|---|---:|---|
| One giant `frontend/src/apps/*` SPA | No | Dependency bloat, routing coupling, testing coupling, hard to add apps cleanly |
| Completely separate repos | No | Too much operational overhead at current scale |
| `frontend/apps/*` + `frontend/packages/ui` | Yes | Clean workspace, independent apps, shared UI, easy future app creation |

---

## Sharing Model

### Shared globally in `frontend/packages/ui`

Only business-agnostic UI primitives and layout primitives:

```txt
tokens
theme
motion
Button
IconButton
Field
SelectField
DateInput
Panel
Modal
Page
Stack
PageActions
RowActions
TableActions
AppSwitchMenu
ThemeChoiceGroup
EmptyState
ErrorState
LoadingState
```

### Stay in app packages

Business-specific components stay local:

```txt
frontend/apps/stoka/src/components/
  ShipmentMilestoneBar
  CoverageBadge
  InventoryRiskCell
  MatrixTable
  ImportFlow

frontend/apps/formdesk/src/components/
  DocumentPreview
  DraftWorkbench
  PDFPreview
  Signature / Stamp components

frontend/apps/platform/src/components/
  account / auth / module-management-specific components
```

Promote a component to `frontend/packages/ui` only when:

1. it is used by at least two apps,
2. it has no business rules,
3. it can be documented with stable props and states,
4. it does not import app code.

---

## Package Names

Target package names:

```txt
@trada/platform-web
@trada/formdesk-web
@trada/stoka-web

@trada/platform-api
@trada/formdesk-api
@trada/stoka-api

@trada/ui
@trada/contracts
@trada/shared
```

Package names can be adjusted only if current tooling requires it, but the web/api suffix distinction must remain clear.

---

## Dependency Direction

```txt
frontend/apps/* -> frontend/packages/ui
frontend/apps/* -> packages/contracts
frontend/apps/* -> packages/shared

backend/apps/* -> packages/contracts
backend/apps/* -> packages/shared

frontend/packages/ui -> React + CSS + optional pure shared utilities
packages/contracts -> pure schemas / DTOs / types
packages/shared -> pure cross-app logic
```

Forbidden:

```txt
frontend -> backend
frontend -> server/db/env/repository
backend -> frontend
backend -> @trada/ui
backend -> React / Vite / CSS modules
packages/ui -> frontend/apps/* or backend/apps/*
packages/shared -> React / Express / DB / env
packages/contracts -> React / Express / DB / env
```

---

## Runtime Model

Frontend and backend are separate deployable surfaces.

Development can use either:

1. `VITE_API_BASE_URL`, or
2. Vite dev proxy.

Do not leak server secrets into frontend env. Frontend env variables must use `VITE_` prefix and contain only public client-side configuration.

Backend may temporarily serve static frontend assets if the existing deployment relies on it, but that path must be explicit and configurable, for example:

```txt
FRONTEND_DIST_PATH=/absolute/path/to/frontend/apps/stoka/dist
```

No backend code should hardcode old paths like:

```txt
apps/stoka/dist
```

without a documented compatibility reason.

---

## What This Migration Must Not Do

- No UI redesign.
- No Design System implementation.
- No Claude Design export.
- No API behavior changes.
- No database schema changes.
- No auth/session behavior changes.
- No XLSX import/export behavior rewrites.
- No deletion of local data/env/private/generated files.


---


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


---


# Trada Full Frontend / Backend Split — Verification Gates FB0-FB12

## Global Verification Rules

Run `git diff --check` after every phase.

Never mark a phase complete if:

```txt
- required package cannot build due to migration-caused errors
- check:boundaries fails
- package-lock does not reflect workspace changes
- tracked secrets remain
- old tracked source paths remain after final cleanup
```

If an environment issue blocks validation, document:

```txt
command
output summary
suspected environment cause
whether code is likely affected
exact command for local re-run
```

Common environment issue example:

```txt
missing native optional dependency after zip transfer
```

Recommended local clean install if needed:

```bash
rm -rf node_modules frontend/*/node_modules frontend/apps/*/node_modules frontend/packages/*/node_modules backend/apps/*/node_modules packages/*/node_modules
npm install
```

Do not commit `node_modules`.

---

# Baseline Commands

Run before and after migration when practical:

```bash
git status --short
node -v
npm -v
npm run check:boundaries
npm run lint
npm run test
npm run build
git diff --check
```

If baseline already fails before migration, record it in:

```txt
docs/architecture/frontend-backend-split/03-validation-baseline.md
```

---

# FB0 Verification

```bash
git status --short
npm run check:boundaries
git diff --check
```

Expected:

```txt
No code moved.
Audit docs created.
Move map exists.
Risk register exists.
```

---

# FB1 Verification

```bash
npm install --package-lock-only --ignore-scripts
npm run check:boundaries
git diff --check
git status --short
```

Expected:

```txt
frontend/ and backend/ skeleton exists.
Root workspaces include new paths.
No product code moved yet.
```

---

# FB2 Verification — UI Package Move

```bash
npm install --package-lock-only --ignore-scripts
npm --workspace ./frontend/packages/ui run build
npm --workspace ./frontend/packages/ui run lint --if-present
npm run check:boundaries
git diff --check
```

Also search:

```bash
grep -R "packages/ui" -n package.json package-lock.json tsconfig*.json frontend backend packages scripts docs 2>/dev/null || true
```

Expected:

```txt
@trada/ui resolves from frontend/packages/ui.
No stale source path references unless documented.
```

---

# FB3 Verification — FormDesk Split

```bash
npm install --package-lock-only --ignore-scripts
npm --workspace ./frontend/apps/formdesk run build
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./frontend/apps/formdesk run lint --if-present
npm --workspace ./backend/apps/formdesk run lint --if-present
npm --workspace ./frontend/apps/formdesk run test:run --if-present
npm --workspace ./backend/apps/formdesk run test:run --if-present
npm run check:boundaries
git diff --check
```

Dependency scan:

```bash
node scripts/check-boundaries.mjs --strict
```

Expected:

```txt
FormDesk web package has no backend-only deps.
FormDesk api package has no frontend-only deps.
Existing behavior preserved.
```

---

# FB4 Verification — Platform Split

```bash
npm install --package-lock-only --ignore-scripts
npm --workspace ./frontend/apps/platform run build
npm --workspace ./backend/apps/platform run build
npm --workspace ./frontend/apps/platform run lint --if-present
npm --workspace ./backend/apps/platform run lint --if-present
npm --workspace ./frontend/apps/platform run test:run --if-present
npm --workspace ./backend/apps/platform run test:run --if-present
npm run check:boundaries
git diff --check
```

Expected:

```txt
Platform web and api split cleanly.
Auth/session/module-switching behavior not intentionally changed.
```

---

# FB5 Verification — Stoka Split

```bash
npm install --package-lock-only --ignore-scripts
npm --workspace ./frontend/apps/stoka run build
npm --workspace ./backend/apps/stoka run build
npm --workspace ./frontend/apps/stoka run lint --if-present
npm --workspace ./backend/apps/stoka run lint --if-present
npm --workspace ./frontend/apps/stoka run test:run --if-present
npm --workspace ./backend/apps/stoka run test:run --if-present
npm run check:boundaries
git diff --check
```

Focused checks if shipment tests exist:

```bash
npm --workspace ./backend/apps/stoka run test:run -- server/modules/shipment --if-present
npm --workspace ./frontend/apps/stoka run test:run -- ShipmentPage --if-present
```

Expected:

```txt
Stoka web builds.
Stoka api builds.
No server code imported by frontend.
No frontend/UI code imported by backend.
```

---

# FB6 Verification — Shared Packages

```bash
npm --workspace ./packages/contracts run build --if-present
npm --workspace ./packages/contracts run lint --if-present
npm --workspace ./packages/contracts run test:run --if-present

npm --workspace ./packages/shared run build --if-present
npm --workspace ./packages/shared run lint --if-present
npm --workspace ./packages/shared run test:run --if-present

npm run check:boundaries
git diff --check
```

Expected:

```txt
contracts/shared remain pure.
No React/Express/DB/env leakage.
```

---

# FB7 Verification — Root Scripts and Lockfile

```bash
npm install --package-lock-only --ignore-scripts
grep -n "frontend/apps/stoka" package-lock.json
grep -n "backend/apps/stoka" package-lock.json
grep -n "frontend/packages/ui" package-lock.json

npm run build:web
npm run build:api
npm run build
npm run check:boundaries
git diff --check
```

If script names differ, run actual documented scripts and update docs.

Expected:

```txt
Root scripts work or have documented environment-only blockers.
Lockfile includes all new workspace packages.
```

---

# FB8 Verification — Boundary Guard

```bash
node --check scripts/check-boundaries.mjs
npm run check:boundaries
node scripts/check-boundaries.mjs --strict
git diff --check
```

If tests exist:

```bash
npm run test -- scripts/check-boundaries --if-present
```

Manual negative test method if no automated test:

1. Temporarily create a file under `frontend/apps/stoka/src/__boundary_tmp__.ts`.
2. Add an intentionally forbidden import from `backend/apps/stoka`.
3. Run `node scripts/check-boundaries.mjs --strict`.
4. Confirm it fails.
5. Remove the temporary file.
6. Run the command again and confirm it passes.

Do not commit the temporary file.

Expected:

```txt
Strict boundary guard fails on violations and passes when clean.
Generated coverage folders ignored.
Business source folders named coverage are not ignored.
```

---

# FB9 Verification — Runtime Boundary

```bash
find frontend backend -name ".env.production" -print
git ls-files | grep "\.env.production" || true
npm run check:boundaries
git diff --check
```

Expected:

```txt
No tracked .env.production.
Frontend env examples contain only VITE_ public placeholders.
Backend env examples contain server-only placeholders.
No secrets printed.
```

---

# FB10 Verification — Deploy Docs and Legacy Paths

Search old paths:

```bash
grep -R "apps/stoka" -n package.json package-lock.json frontend backend packages scripts docs 2>/dev/null || true
grep -R "apps/formdesk" -n package.json package-lock.json frontend backend packages scripts docs 2>/dev/null || true
grep -R "apps/platform" -n package.json package-lock.json frontend backend packages scripts docs 2>/dev/null || true
grep -R "packages/ui" -n package.json package-lock.json frontend backend packages scripts docs 2>/dev/null || true
```

These may appear only in migration docs or historical notes. Stale build/runtime references must be fixed.

Check old tracked source paths:

```bash
git ls-files "apps/*/src/**" "apps/*/server/**" "apps/*/vite.config.*" "apps/*/package.json"
```

Expected by final cleanup:

```txt
No tracked old source/runtime package files remain under apps/*.
```

Run:

```bash
npm run check:boundaries
git diff --check
```

---

# FB11 Full Validation Matrix

```bash
npm install --package-lock-only --ignore-scripts

npm run check:boundaries
npm run lint
npm run test
npm run build

npm --workspace ./frontend/packages/ui run build
npm --workspace ./frontend/apps/platform run build
npm --workspace ./frontend/apps/formdesk run build
npm --workspace ./frontend/apps/stoka run build

npm --workspace ./backend/apps/platform run build
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./backend/apps/stoka run build

git diff --check
git status --short
```

If full tests hang, use focused diagnosis:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- --reporter=verbose --testTimeout=10000 --hookTimeout=10000 --if-present
npm --workspace ./backend/apps/stoka run test:run -- --reporter=verbose --testTimeout=10000 --hookTimeout=10000 --if-present
```

Create investigation doc if needed:

```txt
docs/architecture/frontend-backend-split/test-hang-investigation.md
```

---

# FB12 Final Completion Verification

```bash
git ls-files "apps/*/src/**" "apps/*/server/**" "apps/*/vite.config.*" "apps/*/package.json"
git ls-files | grep "\.env.production" || true
npm run check:boundaries
npm run build
npm run lint
npm run test
git diff --check
```

Expected:

```txt
No tracked old app source under apps/*.
No tracked .env.production.
Boundary check strict passes.
Build/lint/test results documented.
Final report exists.
Future app template exists.
```

If any command fails, final report must mark the split as:

```txt
NOT COMPLETE
```

until the blocker is resolved or explicitly accepted.


---


# Trada Split Boundary Rules

This document defines enforceable rules after the frontend/backend physical split.

---

## Directory Classification

```txt
frontend/apps/*          frontend application code
frontend/packages/ui     shared frontend UI package
backend/apps/*           backend API/server/runtime code
packages/contracts       pure DTO/schema/API contracts
packages/shared          pure cross-app utilities/types
docs                     documentation
scripts                  repo tooling
```

---

## Frontend Apps

Allowed imports:

```txt
@trada/ui
@trada/contracts
@trada/shared
relative imports within same frontend app
browser-safe libraries
```

Forbidden imports:

```txt
backend/*
../../backend/*
server/*
db/*
repository/*
.env*
Node-only runtime modules unless tooling-only
express
pg
drizzle
bcrypt
multer
node-cron
fs/path/crypto as runtime browser code
```

Allowed package dependencies:

```txt
react
react-dom
vite
@vitejs/*
@trada/ui
@trada/contracts
@trada/shared
browser-safe UI/data libraries
```

Forbidden runtime dependencies:

```txt
express
pg
drizzle-orm if only used server-side
bcrypt
multer
node-cron
server-only SDKs
```

---

## Backend Apps

Allowed imports:

```txt
@trada/contracts
@trada/shared
relative imports within same backend app
server/runtime libraries
```

Forbidden imports:

```txt
frontend/*
@trada/ui
React
React DOM
Vite-only modules
CSS files
frontend page/components
```

Forbidden package dependencies:

```txt
react
react-dom
vite
@vitejs/*
@trada/ui
frontend-only component libraries
```

---

## `frontend/packages/ui`

Allowed:

```txt
React
CSS
tokens
theme
motion
generic UI primitives
optional pure helpers from @trada/shared
```

Forbidden:

```txt
imports from frontend/apps/*
imports from backend/apps/*
business-specific Stoka/FormDesk/Platform logic
database/env/server code
API clients
```

---

## `packages/contracts`

Allowed:

```txt
TypeScript types
DTOs
Zod schemas or equivalent pure validation schemas
enum/constants for API contracts
```

Forbidden:

```txt
React
Express app/router
DB connection
server env loading
CSS
frontend app imports
backend app imports
```

---

## `packages/shared`

Allowed:

```txt
pure utility functions
cross-app pure types
safe constants
```

Forbidden:

```txt
React
Express
DB connection
server env loading
CSS
app-specific business persistence
```

---

## Boundary Guard Requirements

`scripts/check-boundaries.mjs` must run strict by default through:

```bash
npm run check:boundaries
```

which should execute:

```bash
node scripts/check-boundaries.mjs --strict
```

The guard must scan all tracked source files except generated/vendor folders.

Do not globally ignore every directory named `coverage`.
Generated coverage folders can be ignored:

```txt
/coverage/
frontend/apps/*/coverage/
frontend/packages/*/coverage/
backend/apps/*/coverage/
packages/*/coverage/
```

Business source directories named `coverage` must be scanned, for example:

```txt
backend/apps/stoka/server/modules/coverage/
```

---

## Package Manifest Checks

The boundary script should also check `package.json` dependencies.

If a frontend package contains backend-only dependencies, report violation.

If a backend package contains frontend-only dependencies, report violation.

If `frontend/packages/ui` imports app/backend code, report violation.

If `packages/contracts` or `packages/shared` import framework/runtime code, report violation.


---


# Trada Split Report Templates

Use these templates during FB0-FB12.

---

# 1. Migration Report Template

File:

```txt
docs/architecture/frontend-backend-split/migration-report.md
```

Template:

```md
# Trada Frontend / Backend Split Migration Report

## Current Phase

FBx — phase name

## Summary

- What changed:
- Why:
- Scope:
- Not changed intentionally:

## Files Moved

| Source | Target | Method | Notes |
|---|---|---|---|

## Files Modified

| File | Reason | Risk |
|---|---|---|

## Package Changes

| Package | Old Name | New Name | Notes |
|---|---|---|---|

## Dependency Changes

| Package | Added | Removed | Reason |
|---|---|---|---|

## Validation Run

| Command | Result | Notes |
|---|---|---|

## Risks

| Risk | Severity | Mitigation |
|---|---:|---|

## Blockers

- None / list blockers

## Continue to Next Phase?

Yes / No

Reason:
```

---

# 2. Blocker Report Template

Create when a phase cannot safely continue:

```txt
docs/architecture/frontend-backend-split/blockers/FBx-blocker.md
```

Template:

```md
# FBx Blocker

## Phase

FBx — phase name

## What failed

## Command / Evidence

```bash
command here
```

Output summary:

```txt
output summary here
```

## Suspected Cause

- Code migration issue / environment issue / unknown

## Risk if Continuing

## Recommended Fix

## Can User Decide?

Yes / No

## Exact Question for User

```

---

# 3. Validation Report Template

File:

```txt
docs/architecture/frontend-backend-split/validation-report.md
```

Template:

```md
# Validation Report

## Environment

- Node:
- npm:
- OS:
- Clean install performed: yes/no

## Commands

| Command | Result | Notes |
|---|---|---|

## Failed Commands

| Command | Failure Type | Blocking? | Next Action |
|---|---|---:|---|

## Boundary Guard

- Strict mode: pass/fail
- Negative test performed: yes/no
- Notes:

## Build

- Web apps:
- API apps:
- UI package:
- Shared packages:

## Test

- Full test status:
- Focused test status:
- Hanging tests:
- Investigation file:

## Final Validation Status

PASS / FAIL / PASS WITH DOCUMENTED ENVIRONMENT RISK
```

---

# 4. Final Report Template

File:

```txt
docs/architecture/frontend-backend-split/final-report.md
```

Template:

```md
# Trada Frontend / Backend Split Final Report

## Final Status

COMPLETE / NOT COMPLETE

## Final Directory Tree

```txt
frontend/
backend/
packages/
```

## Workspace Packages

| Package | Path | Type |
|---|---|---|

## Dependency Boundary Summary

## Runtime Model

## Deployment Notes

## Old Path Cleanup

- Old tracked frontend source under apps/*: yes/no
- Old tracked backend source under apps/*: yes/no
- Tracked .env.production: yes/no

## Validation Results

| Command | Result | Notes |
|---|---|---|

## Known Risks

| Risk | Severity | Owner | Next Action |
|---|---:|---|---|

## Not Done Intentionally

## Next Recommended Phase
```

---

# 5. Future App Template

File:

```txt
docs/architecture/frontend-backend-split/future-app-template.md
```

Template:

```md
# Adding a New Trada App

## Create frontend app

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
React/Vite/browser libraries
```

## Create backend app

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

## Add contracts

Prefer root shared contracts first:

```txt
packages/contracts
```

Create app-specific contract package only if the contract becomes too large or independently versioned.

## UI rules

Use:

```txt
frontend/packages/ui
```

for shared primitives.

Keep app-specific business components in:

```txt
frontend/apps/<app-name>/src/components
```

until reused by at least two apps.

## Required scripts

Frontend:

```json
{
  "dev": "...",
  "build": "...",
  "lint": "...",
  "test:run": "..."
}
```

Backend:

```json
{
  "dev": "...",
  "build": "...",
  "start": "...",
  "lint": "...",
  "test:run": "..."
}
```

## Required validation

```bash
npm run check:boundaries
npm --workspace ./frontend/apps/<app-name> run build
npm --workspace ./backend/apps/<app-name> run build
```
```
