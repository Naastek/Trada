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
