# Trada PassAuth And FormDesk Performance Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Trada into a unified platform with a dedicated PassAuth module for shared accounts and global permission administration, while improving FormDesk startup, bootstrap, PDF export, and production runtime performance.

**Architecture:** Trada should become four bounded runtime surfaces: `apps/platform` owns shared login, account state, module access, and the PassAuth UI; `apps/formdesk` keeps FormDesk business profiles, signatures, customer permissions, document generation, SQLite data, and PDF rendering; `apps/stoka` keeps Stoka roles, module permissions, operation logs, backups, and PostgreSQL business data; `packages/shared` contains only safe cross-app primitives such as auth types and validation helpers. Platform coordinates module permissions through explicit app-owned APIs or adapters, but the apps remain the final enforcers of their own business permissions.

**Tech Stack:** npm workspaces, TypeScript, React, Vite, Express, SQLite for FormDesk business data, PostgreSQL/Drizzle for Stoka business data, a separate platform auth database, secure HTTP-only cookies, module bridge tokens during migration, Vitest, Node test runner for static platform checks, ESLint, Nginx, systemd, Docker Compose where appropriate.

---

## Scope And Execution Order

This plan intentionally covers several related subsystems, but they should be implemented as independent tracks with clear gates:

1. **Measure and stabilize FormDesk performance first.** This gives immediate user-facing improvement without changing account semantics.
2. **Introduce platform auth and PassAuth as a separate module.** This removes the current two-app password synchronization problem.
3. **Migrate FormDesk and Stoka to `authUserId`.** Shared account data moves to platform; module-local profile and permission data stays in each app.
4. **Add global permission administration.** The PassAuth UI can edit module permissions, but it does so through explicit module APIs and audit logs.

Do not merge FormDesk and Stoka business databases. Do not store FormDesk signatures, phone numbers, customer permissions, Stoka roles, Stoka operation logs, warehouses, products, inventory, or backups in shared auth tables.

## Target Runtime Model

```text
Browser
  |
  | /login, /passauth/, /account-center, /api/auth/*
  v
apps/platform
  - shared accounts
  - password hashes
  - account status
  - sessions
  - module access grants
  - PassAuth UI
  - permission orchestration/audit

  | internal signed API calls, no business data ownership
  |------------------------------------------------------|
  v                                                      v
apps/formdesk                                      apps/stoka
  - FormDesk profile                              - Stoka profile
  - signature/phone                               - roles/status
  - customer permissions                          - module permissions
  - document/PDF flow                             - operation logs
  - SQLite business data                          - PostgreSQL business data
```

## Planned File Structure

### Platform / PassAuth

- Create: `apps/platform/package.json`
- Create: `apps/platform/README.md`
- Create: `apps/platform/vite.config.ts`
- Create: `apps/platform/tsconfig.json`
- Create: `apps/platform/server/index.ts`
- Create: `apps/platform/server/createApp.ts`
- Create: `apps/platform/server/env.ts`
- Create: `apps/platform/server/db/schema.ts`
- Create: `apps/platform/server/db/migrate.ts`
- Create: `apps/platform/server/db/repository.ts`
- Create: `apps/platform/server/auth/password.ts`
- Create: `apps/platform/server/auth/session.ts`
- Create: `apps/platform/server/modules/moduleRegistry.ts`
- Create: `apps/platform/server/modules/formdeskAdapter.ts`
- Create: `apps/platform/server/modules/stokaAdapter.ts`
- Create: `apps/platform/src/App.tsx`
- Create: `apps/platform/src/api.ts`
- Create: `apps/platform/src/main.tsx`
- Create: `apps/platform/tests/integration/auth.test.ts`
- Create: `apps/platform/tests/integration/idManager.test.ts`
- Create: `apps/platform/tests/integration/moduleAccess.test.ts`
- Modify: `apps/platform/static/index.html`
- Modify: `apps/platform/static/index.test.mjs`
- Modify: `package.json`

### Shared Package

- Create: `packages/shared/src/auth.ts`
- Create: `packages/shared/src/moduleAccess.ts`
- Create: `packages/shared/src/index.ts`
- Create: `packages/shared/package.json`

Only put shared types and safe pure helpers here. Do not put database credentials, business permissions, backups, FormDesk signatures, Stoka roles, products, customers, warehouses, or app-specific repository code here.

### FormDesk Performance And Auth Integration

- Modify: `apps/formdesk/package.json`
- Create: `apps/formdesk/tsconfig.server.json`
- Modify: `apps/formdesk/server/runtimeConfig.ts`
- Modify: `apps/formdesk/server/createApp.ts`
- Modify: `apps/formdesk/server/repository.ts`
- Create: `apps/formdesk/server/metrics.ts`
- Create: `apps/formdesk/server/bootstrapCache.ts`
- Modify: `apps/formdesk/server/documentPdfRenderer.ts`
- Create: `apps/formdesk/server/moduleAdminRoutes.ts`
- Modify: `apps/formdesk/src/App.tsx`
- Modify: `apps/formdesk/server/createApp.test.ts`
- Create: `apps/formdesk/server/bootstrapCache.test.ts`
- Modify: `apps/formdesk/server/documentPdfRenderer.test.ts`
- Modify: `docs/ops/nginx-trada-dual-app.conf`
- Modify: `docs/ops/online-dual-app-runbook.md`

### Stoka Auth Integration

- Modify: `apps/stoka/server/env.ts`
- Modify: `apps/stoka/server/index.ts`
- Modify: `apps/stoka/server/modules/auth/*`
- Create or modify: `apps/stoka/server/modules/platformAdminRoutes.ts`
- Modify: `apps/stoka/tests/integration/auth.test.ts`
- Create: `apps/stoka/tests/integration/platformAdmin.test.ts`

## Database Model

Platform auth database should be separate from FormDesk SQLite and Stoka PostgreSQL business data.

Recommended minimum tables:

```sql
shared_accounts (
  id text primary key,
  username text not null unique,
  password_hash text not null,
  status text not null,
  is_platform_admin integer not null default 0,
  created_at text not null,
  updated_at text not null
)

shared_sessions (
  id text primary key,
  account_id text not null references shared_accounts(id) on delete cascade,
  token_hash text not null unique,
  created_at text not null,
  expires_at text not null,
  revoked_at text
)

module_grants (
  account_id text not null references shared_accounts(id) on delete cascade,
  module_key text not null,
  enabled integer not null default 0,
  created_at text not null,
  updated_at text not null,
  primary key (account_id, module_key)
)

platform_audit_logs (
  id text primary key,
  actor_account_id text not null,
  target_account_id text,
  action text not null,
  module_key text,
  detail_json text not null default '{}',
  created_at text not null
)
```

FormDesk should add or preserve module-local profile linkage:

```sql
users.auth_user_id text unique
```

Stoka should use or add equivalent local profile linkage:

```sql
users.auth_user_id text unique
```

The exact Stoka table name must be confirmed from its existing schema before implementation.

## Phase 0: Baseline Metrics Before Any Optimization

**Files:**
- Create: `docs/ops/2026-05-01-formdesk-performance-baseline.md`
- Create: `apps/formdesk/server/metrics.ts`
- Modify: `apps/formdesk/server/createApp.ts`

- [ ] **Step 1: Capture current online response timings**

Run:

```bash
for url in \
  http://111.231.23.215/formdesk/ \
  http://111.231.23.215/formdesk/assets/index-Cj9uZEdM.js \
  http://111.231.23.215/formdesk/assets/index-DvIeWHiK.css \
  http://111.231.23.215/formdesk/api/bootstrap; do
  printf '%s ' "$url"
  curl -sS -o /tmp/trada-perf-body -w 'status=%{http_code} ttfb=%{time_starttransfer}s total=%{time_total}s size=%{size_download}\n' "$url"
done
```

Expected: static files and unauthenticated bootstrap status are recorded without exposing secrets.

- [ ] **Step 2: Add request timing middleware test**

Add a focused test in `apps/formdesk/server/createApp.test.ts`:

```ts
it('adds server timing for api requests', async () => {
  const response = await request(app).get('/api/bootstrap')
  expect(response.headers['server-timing']).toMatch(/app;dur=/)
})
```

Expected first run: fail because the header does not exist yet.

- [ ] **Step 3: Implement timing middleware**

Create `apps/formdesk/server/metrics.ts`:

```ts
import type express from 'express'

export function requestTimingMiddleware(): express.RequestHandler {
  return (_request, response, next) => {
    const start = performance.now()
    const writeHead = response.writeHead.bind(response)

    response.writeHead = ((...args: Parameters<typeof response.writeHead>) => {
      const duration = Math.max(0, performance.now() - start)
      response.setHeader('Server-Timing', `app;dur=${duration.toFixed(1)}`)
      return writeHead(...args)
    }) as typeof response.writeHead

    next()
  }
}
```

Keep the implementation small and avoid logging request bodies or cookies.

- [ ] **Step 4: Run FormDesk tests**

Run:

```bash
npm --workspace ./apps/formdesk run test:run -- server/createApp.test.ts
```

Expected: timing middleware test passes.

- [ ] **Step 5: Commit**

```bash
git add apps/formdesk/server/metrics.ts apps/formdesk/server/createApp.ts apps/formdesk/server/createApp.test.ts docs/ops/2026-05-01-formdesk-performance-baseline.md
git commit -m "perf(formdesk): add baseline request timing"
```

## Phase 1: FormDesk Production Runtime

**Purpose:** Stop running production FormDesk through `tsx`, remove the resident esbuild process from the service, and make startup predictable.

**Files:**
- Modify: `apps/formdesk/package.json`
- Create: `apps/formdesk/tsconfig.server.json`
- Modify: `docs/ops/online-dual-app-runbook.md`

- [ ] **Step 1: Add failing package script check**

Create or extend a package metadata test. If no metadata test exists, use a Node test file:

```js
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))

test('production server starts compiled JavaScript', () => {
  assert.equal(pkg.scripts['build:server'], 'tsc -p tsconfig.server.json')
  assert.equal(pkg.scripts['start:server'], 'node dist-server/server/index.js')
})
```

Expected first run: fail because scripts still use `tsx`.

- [ ] **Step 2: Add server tsconfig**

Create `apps/formdesk/tsconfig.server.json`:

```json
{
  "extends": "./tsconfig.node.json",
  "compilerOptions": {
    "outDir": "dist-server",
    "rootDir": ".",
    "noEmit": false
  },
  "include": ["server/**/*.ts", "shared/**/*.ts"]
}
```

Adjust if the existing `tsconfig.node.json` conflicts with emission.

- [ ] **Step 3: Update scripts**

Change `apps/formdesk/package.json`:

```json
{
  "scripts": {
    "build": "tsc -b && npm run build:server && vite build",
    "build:server": "tsc -p tsconfig.server.json",
    "start:server": "node dist-server/server/index.js"
  }
}
```

Use the actual emitted path after running `tsc`; if it emits `dist-server/index.js`, update `start:server` and the test accordingly.

- [ ] **Step 4: Verify local build and start command**

Run:

```bash
npm --workspace ./apps/formdesk run build
node apps/formdesk/dist-server/server/index.js
```

Expected: build succeeds; server starts without `tsx`. Stop the server after the startup line appears.

- [ ] **Step 5: Update deployment docs**

Update `docs/ops/online-dual-app-runbook.md` to state that FormDesk production systemd should run compiled Node output, not `tsx`.

- [ ] **Step 6: Commit**

```bash
git add apps/formdesk/package.json apps/formdesk/tsconfig.server.json docs/ops/online-dual-app-runbook.md
git commit -m "perf(formdesk): run compiled server in production"
```

## Phase 2: Nginx Static Asset Caching And Compression

**Purpose:** Make repeated FormDesk/Stoka visits faster and reduce bandwidth.

**Files:**
- Modify: `docs/ops/nginx-trada-dual-app.conf`
- Modify: `docs/ops/online-dual-app-runbook.md`

- [ ] **Step 1: Add cache policy to tracked Nginx template**

For hashed assets:

```nginx
location /formdesk/assets/ {
    root /var/www;
    expires 1y;
    add_header Cache-Control "public, max-age=31536000, immutable";
    try_files $uri =404;
}

location /stoka/assets/ {
    proxy_pass http://127.0.0.1:3000/assets/;
    proxy_http_version 1.1;
    add_header Cache-Control "public, max-age=31536000, immutable";
}
```

For HTML:

```nginx
location /formdesk/ {
    root /var/www;
    add_header Cache-Control "no-cache";
    try_files $uri $uri/ /formdesk/index.html;
}
```

Enable gzip for JS/CSS/JSON/HTML in the server block if not already globally enabled.

- [ ] **Step 2: Test Nginx config on server before reload**

Run:

```bash
sudo nginx -t
```

Expected: syntax is ok.

- [ ] **Step 3: Reload Nginx**

Run:

```bash
sudo systemctl reload nginx
```

Expected: reload succeeds without dropping service.

- [ ] **Step 4: Verify headers**

Run:

```bash
curl -sSI http://111.231.23.215/formdesk/assets/index-Cj9uZEdM.js | sed -n '1,20p'
curl -sSI http://111.231.23.215/formdesk/ | sed -n '1,20p'
```

Expected: assets have long immutable caching; HTML has no-cache.

- [ ] **Step 5: Commit**

```bash
git add docs/ops/nginx-trada-dual-app.conf docs/ops/online-dual-app-runbook.md
git commit -m "perf(ops): cache hashed app assets"
```

## Phase 3: FormDesk Bootstrap Cache And Conditional Loading

**Purpose:** Avoid rebuilding and retransmitting unchanged master data on every load.

**Files:**
- Create: `apps/formdesk/server/bootstrapCache.ts`
- Create: `apps/formdesk/server/bootstrapCache.test.ts`
- Modify: `apps/formdesk/server/repository.ts`
- Modify: `apps/formdesk/server/createApp.ts`
- Modify: `apps/formdesk/src/App.tsx`

- [ ] **Step 1: Write failing cache unit tests**

Create `apps/formdesk/server/bootstrapCache.test.ts`:

```ts
import { describe, expect, it } from 'vitest'
import { createBootstrapEtag } from './bootstrapCache'

describe('createBootstrapEtag', () => {
  it('changes when user scope or data version changes', () => {
    expect(createBootstrapEtag({ userId: 'u1', simulatedUserId: '', dataVersion: 1 }))
      .not.toEqual(createBootstrapEtag({ userId: 'u2', simulatedUserId: '', dataVersion: 1 }))
    expect(createBootstrapEtag({ userId: 'u1', simulatedUserId: '', dataVersion: 1 }))
      .not.toEqual(createBootstrapEtag({ userId: 'u1', simulatedUserId: '', dataVersion: 2 }))
  })
})
```

Expected first run: fail because the module does not exist.

- [ ] **Step 2: Add repository data version**

In `apps/formdesk/server/repository.ts`, expose:

```ts
getDataVersion(): number
```

Increment the version after any write to users, customer permissions, master data, signing presets, and session impersonation changes that alter bootstrap output.

- [ ] **Step 3: Add ETag handling to `/api/bootstrap`**

In `apps/formdesk/server/createApp.ts`:

```ts
const etag = createBootstrapEtag({
  userId: authenticatedUser.id,
  simulatedUserId: request.simulatedUser?.id ?? '',
  dataVersion: repository.getDataVersion(),
})

if (request.headers['if-none-match'] === etag) {
  response.status(304).send()
  return
}

response.setHeader('ETag', etag)
response.json(buildBootstrap(repository, request as AuthenticatedRequest))
```

Use a deterministic hash, not raw user ids, for the final ETag string.

- [ ] **Step 4: Add client conditional bootstrap**

In `apps/formdesk/src/App.tsx`, cache only the current user's bootstrap payload in session storage or local storage with:

```ts
{
  etag: string,
  currentUserId: string,
  payload: BootstrapPayload
}
```

On app boot, send `If-None-Match`. If the server returns `304`, reuse cached payload. If it returns `200`, replace the cache.

- [ ] **Step 5: Run targeted tests**

Run:

```bash
npm --workspace ./apps/formdesk run test:run -- server/bootstrapCache.test.ts server/createApp.test.ts src/App.test.tsx
```

Expected: cache behavior is covered; login and bridge bootstrap tests still pass.

- [ ] **Step 6: Commit**

```bash
git add apps/formdesk/server/bootstrapCache.ts apps/formdesk/server/bootstrapCache.test.ts apps/formdesk/server/repository.ts apps/formdesk/server/createApp.ts apps/formdesk/src/App.tsx apps/formdesk/server/createApp.test.ts apps/formdesk/src/App.test.tsx
git commit -m "perf(formdesk): cache unchanged bootstrap payloads"
```

## Phase 4: FormDesk PDF Export Worker

**Purpose:** Reduce PDF export latency by avoiding a fresh Chrome process per export and by controlling concurrency.

**Files:**
- Modify: `apps/formdesk/package.json`
- Modify: `apps/formdesk/server/documentPdfRenderer.ts`
- Modify: `apps/formdesk/server/documentPdfRenderer.test.ts`
- Modify: `apps/formdesk/server/runtimeConfig.ts`

- [ ] **Step 1: Capture current PDF export timing**

Use an authenticated test fixture locally, or add a benchmark-style integration test with mocked auth and real renderer disabled. Record current online timing manually if using a real account; do not put credentials in docs.

Expected: baseline has pickup/delivery export timing and failure mode if Chrome is missing.

- [ ] **Step 2: Choose renderer implementation**

Preferred implementation: add `puppeteer-core` and connect to the configured system Chrome executable, keeping one browser instance warm per Node process with a small in-process queue.

Alternative if dependency weight is unacceptable: keep the current CLI renderer but cache `resolveChromeExecutable()` and serialize export jobs to protect CPU.

Recommendation: use `puppeteer-core`; FormDesk PDF export is a core workflow and persistent browser reuse is the meaningful gain.

- [ ] **Step 3: Write failing renderer lifecycle tests**

In `apps/formdesk/server/documentPdfRenderer.test.ts`, add tests for:

- renderer resolves Chrome only once per process
- concurrent export requests are queued or bounded
- `closePdfRenderer()` closes the warm browser on shutdown

Expected first run: fail because the lifecycle API does not exist.

- [ ] **Step 4: Implement warm renderer**

Expose from `apps/formdesk/server/documentPdfRenderer.ts`:

```ts
export async function renderDocumentPdf(
  resolved: ResolvedDocumentDraft,
  side: ExportDocumentSide,
): Promise<Buffer>

export async function closePdfRenderer(): Promise<void>
```

Implementation requirements:

- Reuse one browser instance.
- Create a fresh page per export.
- Close the page in `finally`.
- Bound concurrency to a small value, initially `1`.
- Keep the current HTML and CSS generation path.
- Preserve the existing user-facing error message style.

- [ ] **Step 5: Wire shutdown**

In `apps/formdesk/server/index.ts`, call `closePdfRenderer()` during SIGTERM/SIGINT shutdown before process exit.

- [ ] **Step 6: Run tests and build**

Run:

```bash
npm --workspace ./apps/formdesk run test:run -- server/documentPdfRenderer.test.ts server/createApp.test.ts
npm --workspace ./apps/formdesk run build
```

Expected: renderer tests pass; build succeeds.

- [ ] **Step 7: Commit**

```bash
git add apps/formdesk/package.json apps/formdesk/package-lock.json apps/formdesk/server/documentPdfRenderer.ts apps/formdesk/server/documentPdfRenderer.test.ts apps/formdesk/server/runtimeConfig.ts apps/formdesk/server/index.ts
git commit -m "perf(formdesk): reuse pdf browser renderer"
```

## Phase 5: Platform Auth Service Foundation

**Purpose:** Replace two-app password synchronization with one shared account authority.

**Files:**
- Create: `apps/platform/package.json`
- Create: `apps/platform/server/createApp.ts`
- Create: `apps/platform/server/env.ts`
- Create: `apps/platform/server/db/schema.ts`
- Create: `apps/platform/server/db/repository.ts`
- Create: `apps/platform/server/auth/password.ts`
- Create: `apps/platform/server/auth/session.ts`
- Create: `apps/platform/tests/integration/auth.test.ts`
- Modify: `package.json`

- [ ] **Step 1: Add platform workspace**

Modify root `package.json`:

```json
{
  "workspaces": [
    "apps/formdesk",
    "apps/stoka",
    "apps/platform",
    "packages/*"
  ]
}
```

- [ ] **Step 2: Write auth integration tests first**

Create `apps/platform/tests/integration/auth.test.ts` with tests:

- login succeeds for active account
- login fails for disabled account
- `/api/auth/me` returns minimal account data
- logout revokes session
- session cookie is HTTP-only
- production refuses default secrets

Expected first run: fail because platform service does not exist.

- [ ] **Step 3: Implement platform repository and auth routes**

`apps/platform/server/createApp.ts` should expose:

```text
POST /api/auth/login
POST /api/auth/logout
GET  /api/auth/me
POST /api/auth/password
```

Session payload should store only platform account identity. Do not store module roles or business permissions in the shared session.

- [ ] **Step 4: Add platform package scripts**

`apps/platform/package.json`:

```json
{
  "scripts": {
    "dev": "concurrently -k \"npm:dev:server\" \"npm:dev:web\"",
    "dev:web": "vite --host 127.0.0.1 --port 5173",
    "dev:server": "tsx watch server/index.ts",
    "build": "tsc -b && vite build",
    "test:run": "vitest run",
    "lint": "eslint ."
  }
}
```

Use the same production compiled-server approach as FormDesk once Phase 1 is complete.

- [ ] **Step 5: Verify platform tests**

Run:

```bash
npm --workspace ./apps/platform run test:run
npm run test:platform
```

Expected: platform auth tests and static shell tests pass.

- [ ] **Step 6: Commit**

```bash
git add package.json package-lock.json apps/platform
git commit -m "feat(platform): add shared auth foundation"
```

## Phase 6: Account Migration Dry-Run

**Purpose:** Link existing FormDesk and Stoka users to shared platform accounts without silently choosing conflicting passwords.

**Files:**
- Create: `apps/platform/server/migration/accountDiscovery.ts`
- Create: `apps/platform/server/migration/accountMigration.ts`
- Create: `apps/platform/tests/integration/accountMigration.test.ts`
- Modify: `docs/architecture/auth-boundaries.md`

- [ ] **Step 1: Write dry-run tests**

Cases:

- same username and compatible password hash can map to one shared account
- same username with conflicting password hashes is reported as conflict
- FormDesk-only user is reported as create candidate
- Stoka-only user is reported as create candidate
- apply is refused unless latest dry-run has no unresolved conflicts

Expected first run: fail.

- [ ] **Step 2: Implement dry-run output**

Dry-run JSON must include:

```ts
type AccountMigrationDryRun = {
  createAccounts: Array<{ username: string; sources: string[] }>
  linkProfiles: Array<{ username: string; module: 'formdesk' | 'stoka'; profileId: string }>
  passwordConflicts: Array<{ username: string; sources: string[] }>
  unlinkedProfiles: Array<{ module: 'formdesk' | 'stoka'; profileId: string; reason: string }>
}
```

- [ ] **Step 3: Add apply with backup precondition**

Apply must require:

- explicit operator confirmation
- FormDesk SQLite backup path
- Stoka PostgreSQL backup identifier
- no unresolved password conflicts

- [ ] **Step 4: Verify**

Run:

```bash
npm --workspace ./apps/platform run test:run -- tests/integration/accountMigration.test.ts
```

Expected: dry-run and guarded apply tests pass.

- [ ] **Step 5: Commit**

```bash
git add apps/platform/server/migration apps/platform/tests/integration/accountMigration.test.ts docs/architecture/auth-boundaries.md
git commit -m "feat(platform): add account migration dry run"
```

## Phase 7: Module Access Grants And Login Enforcement

**Purpose:** Let platform decide whether an account can open FormDesk or Stoka.

**Files:**
- Create: `packages/shared/src/moduleAccess.ts`
- Modify: `apps/platform/server/createApp.ts`
- Modify: `apps/platform/server/db/schema.ts`
- Modify: `apps/formdesk/server/createApp.ts`
- Modify: `apps/stoka/server/modules/auth/*`
- Create: `apps/platform/tests/integration/moduleAccess.test.ts`
- Modify: `apps/formdesk/server/createApp.test.ts`
- Modify: `apps/stoka/tests/integration/auth.test.ts`

- [ ] **Step 1: Write platform grant tests**

Tests:

- admin can grant FormDesk access
- admin can revoke Stoka access
- non-admin cannot mutate grants
- disabled shared account cannot access any module

Expected first run: fail.

- [ ] **Step 2: Add module grant APIs**

Platform routes:

```text
GET /api/passauth/accounts/:id/module-grants
PUT /api/passauth/accounts/:id/module-grants/formdesk
PUT /api/passauth/accounts/:id/module-grants/stoka
```

- [ ] **Step 3: Add module enforcement**

FormDesk and Stoka should accept platform-authenticated entry only if:

- shared account is active
- module grant is enabled
- local module profile exists and is active where applicable

During migration, keep existing module login behind a feature flag:

```text
PLATFORM_AUTH_MODE=off | bridge | required
```

Default local development can be `bridge`; production cutover becomes `required` only after dry-run and apply are complete.

- [ ] **Step 4: Verify**

Run:

```bash
npm run test
npm run lint
```

Expected: root test suite passes, including platform static tests.

- [ ] **Step 5: Commit**

```bash
git add packages/shared apps/platform apps/formdesk apps/stoka
git commit -m "feat(platform): enforce module access grants"
```

## Phase 8: PassAuth UI

**Purpose:** Provide an admin-only UI for account, module access, and module permission assignment.

**Files:**
- Create: `apps/platform/src/App.tsx`
- Create: `apps/platform/src/api.ts`
- Create: `apps/platform/src/routes/IdManager.tsx`
- Create: `apps/platform/src/routes/Login.tsx`
- Create: `apps/platform/src/components/AccountTable.tsx`
- Create: `apps/platform/src/components/ModuleGrantPanel.tsx`
- Create: `apps/platform/src/components/ModulePermissionPanel.tsx`
- Create: `apps/platform/src/styles.css`
- Create: `apps/platform/src/App.test.tsx`

- [ ] **Step 1: Write UI tests first**

Tests:

- platform admin sees account list
- normal user cannot open PassAuth
- admin can enable/disable module access
- password reset requires confirmation
- module permission panel displays FormDesk and Stoka permission summaries separately

Expected first run: fail.

- [ ] **Step 2: Build operational UI**

UI requirements:

- Dense admin console, not marketing layout.
- Account table first screen.
- Filter by username/status/module access.
- Account drawer for details.
- Separate sections for shared account fields, FormDesk profile/permissions, Stoka profile/permissions.
- Every destructive action needs confirmation.
- Show last sync status per module permission write.

- [ ] **Step 3: Verify UI**

Run:

```bash
npm --workspace ./apps/platform run test:run -- src/App.test.tsx
npm --workspace ./apps/platform run build
```

Expected: UI tests pass; build succeeds.

- [ ] **Step 4: Commit**

```bash
git add apps/platform/src
git commit -m "feat(platform): add id manager ui"
```

## Phase 9: Module Permission Adapters

**Purpose:** Let PassAuth administer module-specific permissions from one UI without moving those permissions into platform auth tables.

**Files:**
- Create: `apps/formdesk/server/moduleAdminRoutes.ts`
- Modify: `apps/formdesk/server/repository.ts`
- Create: `apps/formdesk/server/moduleAdminRoutes.test.ts`
- Create: `apps/stoka/server/modules/platformAdminRoutes.ts`
- Create: `apps/stoka/tests/integration/platformAdmin.test.ts`
- Modify: `apps/platform/server/modules/formdeskAdapter.ts`
- Modify: `apps/platform/server/modules/stokaAdapter.ts`
- Modify: `apps/platform/tests/integration/idManager.test.ts`

- [ ] **Step 1: Define internal API contract**

Internal module admin APIs should be protected by a separate internal secret:

```text
X-Trada-Internal-Token: <server-only secret>
```

FormDesk internal routes:

```text
GET /internal/platform/users/:authUserId/profile
PUT /internal/platform/users/:authUserId/profile
PUT /internal/platform/users/:authUserId/customer-permissions
```

Stoka internal routes:

```text
GET /internal/platform/users/:authUserId/profile
PUT /internal/platform/users/:authUserId/role
PUT /internal/platform/users/:authUserId/module-permissions
```

- [ ] **Step 2: Write module route tests**

Test that:

- missing internal token returns 401
- wrong internal token returns 401
- platform can update only module-owned fields
- module operation logs are written for permission changes

Expected first run: fail.

- [ ] **Step 3: Implement adapters**

Platform adapters should:

- call module internal APIs
- normalize success/failure shape
- record platform audit log
- never write module business permission fields directly into platform tables

- [ ] **Step 4: Verify**

Run:

```bash
npm --workspace ./apps/formdesk run test:run -- server/moduleAdminRoutes.test.ts
npm --workspace ./apps/stoka run test:run -- tests/integration/platformAdmin.test.ts
npm --workspace ./apps/platform run test:run -- tests/integration/idManager.test.ts
```

Expected: each module owns and enforces its own permission writes.

- [ ] **Step 5: Commit**

```bash
git add apps/formdesk apps/stoka apps/platform
git commit -m "feat(platform): manage module permissions through adapters"
```

## Phase 10: Production Deployment

**Purpose:** Cut over from dual-login synchronization to platform-first login safely.

**Files:**
- Modify: `docs/ops/online-dual-app-runbook.md`
- Create: `docs/ops/platform-auth-deployment.md`
- Modify: `docs/ops/nginx-trada-dual-app.conf`
- Modify: `.private/ops/server-access.md` locally only if paths change

- [ ] **Step 1: Add deployment documentation**

Document:

- platform service root
- platform env variables
- platform database backup command
- rollback command
- dry-run/apply migration commands
- cutover flag sequence

- [ ] **Step 2: Deploy platform in bridge mode**

Expected route map:

```text
/login
/passauth/
/account-center
/api/auth/*
/formdesk
/stoka
/formdesk/api/*
/stoka/api/*
```

Initial mode:

```text
PLATFORM_AUTH_MODE=bridge
```

- [ ] **Step 3: Run migration dry-run on production**

Run the dry-run command and save only a sanitized summary in docs. Do not commit usernames if they are sensitive; if usernames are operationally acceptable, keep the output minimal.

Expected: no unresolved password hash conflicts before apply.

- [ ] **Step 4: Apply migration after backups**

Required preconditions:

- FormDesk SQLite backup exists
- Stoka PostgreSQL backup exists
- platform auth DB backup strategy exists
- admin has reviewed dry-run

- [ ] **Step 5: Cut over to required platform auth**

Set:

```text
PLATFORM_AUTH_MODE=required
```

Restart platform, FormDesk, and Stoka in a controlled order.

- [ ] **Step 6: Verify production**

Run:

```bash
curl -sS -o /tmp/trada-root.html -w 'root:%{http_code}\n' http://111.231.23.215/
curl -sS -o /tmp/trada-login.html -w 'login:%{http_code}\n' http://111.231.23.215/login
curl -sS -o /tmp/trada-passauth.html -w 'passauth:%{http_code}\n' http://111.231.23.215/passauth/
curl -sS -o /tmp/trada-account-center.html -w 'account_center:%{http_code}\n' http://111.231.23.215/account-center
curl -sS -o /tmp/trada-formdesk.html -w 'formdesk:%{http_code}\n' http://111.231.23.215/formdesk/
curl -sS -o /tmp/trada-stoka.html -w 'stoka:%{http_code}\n' http://111.231.23.215/stoka/
```

Manual checks:

- platform admin can create account
- platform admin can grant FormDesk access
- platform admin can grant Stoka access
- disabled shared account cannot open either app
- FormDesk user still sees their own signature in FormDesk
- Stoka user still has only their Stoka role permissions
- app switch no longer posts raw password to both apps

- [ ] **Step 7: Commit deployment docs**

```bash
git add docs/ops/platform-auth-deployment.md docs/ops/online-dual-app-runbook.md docs/ops/nginx-trada-dual-app.conf
git commit -m "docs(ops): document platform auth deployment"
```

## Risk Register

- **Account conflict risk:** Same username may have different password hashes across FormDesk and Stoka. Mitigation: dry-run must block apply until manually resolved.
- **Permission boundary risk:** PassAuth could accidentally become the owner of module business permissions. Mitigation: store only module grants in platform; write module permissions through app-owned APIs and tests that search shared auth for forbidden fields.
- **Bootstrap cache staleness:** Users could see old FormDesk master data. Mitigation: repository data version must increment on every write that affects bootstrap.
- **PDF renderer memory leak:** Persistent browser may accumulate pages. Mitigation: one page per export, `finally` close, shutdown hook, test lifecycle, monitor RSS.
- **Cutover lockout:** Platform auth deployment could block all users. Mitigation: bridge mode first, preserve rollback instructions, verify admin access before required mode.
- **Operational secret leakage:** Platform introduces more secrets. Mitigation: `.env.example` only placeholders; production env in `.private/ops` locally and server env files only.

## Definition Of Done

- FormDesk production service runs compiled JavaScript, not `tsx`.
- FormDesk hashed assets have long-lived cache headers; HTML is no-cache.
- FormDesk bootstrap supports ETag/304 and client-side reuse for unchanged data.
- FormDesk PDF export avoids a new Chrome process per export or has a documented fallback with measured timing.
- `apps/platform` is a real workspace package with auth tests, build, lint, and deployment docs.
- Platform owns shared accounts, passwords, account status, sessions, and module access grants.
- FormDesk and Stoka local users are linked by stable `authUserId`.
- PassAuth can grant/revoke app access and edit module permissions through explicit module adapters.
- Shared auth stores no FormDesk signatures, phone numbers, customer permissions, Stoka roles, operation logs, warehouses, products, inventory, backups, or app-specific business data.
- Root verification passes:

```bash
npm run test
npm run lint
npm run build
```
