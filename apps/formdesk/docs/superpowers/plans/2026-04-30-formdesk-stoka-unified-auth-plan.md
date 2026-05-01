# FormDesk Stoka Unified Auth Implementation Plan

> Archived source-copy note: this file was carried over with FormDesk history. Use the project-level plan at `/Users/junyu/DevProjects/Trada/docs/superpowers/plans/2026-04-30-formdesk-stoka-unified-auth-plan.md` for current execution.

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Merge FormDesk and Stoka behind one platform login while keeping every non-auth business dataset, permission model, operation log, backup process, and module configuration isolated.

**Architecture:** The current FormDesk repository becomes the platform host. A new platform shell owns login, session loading, account center, and module switching; FormDesk and Stoka are mounted as isolated business modules under `/formdesk` and `/stoka`. A shared auth service stores only username, password hash, account status, and sessions; each business module maps the shared `authUserId` to its own local user profile and permissions.

**Tech Stack:** React 19, TypeScript, Vite, Express 5, PostgreSQL for shared auth and Stoka, SQLite for FormDesk business data in the first integration phase, Drizzle for Stoka/PostgreSQL schema, Vitest, Testing Library, Supertest, bcrypt, express-session/connect-pg-simple or an equivalent shared session adapter.

---

## Scope Boundaries

This plan intentionally shares only:

- Unified account username.
- Unified password hash.
- Unified account enabled/disabled status.
- Unified login session so users stay logged in while switching modules.

This plan intentionally does not share:

- FormDesk phone numbers, signatures, customer permissions, master data, signing presets, PDF/export data, and backup strategy.
- Stoka roles, module permissions, customers, warehouses, products, operation logs, calculation data, backups, and Stoka business tables.
- Cross-module operation logs or cross-module business permissions.

The implementation should treat `authUserId` as the only stable bridge between modules.

## Target Routes

- `/login`: shared login page.
- `/formdesk`: FormDesk module.
- `/stoka`: Stoka module.
- `/account-center`: shared account center.
- `/api/auth/*`: shared auth and account APIs.
- `/api/formdesk/*`: FormDesk APIs.
- `/api/stoka/*`: Stoka APIs.

## Data Model

Shared auth database:

- `auth_users`
  - `id text primary key`
  - `username text unique not null`
  - `password_hash text not null`
  - `status text not null default 'active'`
  - `created_at timestamptz not null`
  - `updated_at timestamptz not null`

- `auth_sessions`
  - If using `express-session`, use its session table and store only `authUserId` in session data.
  - If using explicit token sessions, store hashed tokens, expiry, revocation, and `auth_user_id`.

FormDesk business database:

- Keep FormDesk business tables isolated.
- FormDesk user/profile tables keep `auth_user_id` as an external identity key.
- FormDesk-specific fields remain local: `name`, `phone`, `signature_image`, FormDesk customer permissions, impersonation state if still needed.

Stoka business database:

- Keep Stoka business tables isolated.
- Stoka user/profile tables keep `auth_user_id` as an external identity key.
- Stoka-specific fields remain local: `display_name`, `role`, `status`, Stoka permissions, operation logs, backup ownership, business audit metadata.

## File Structure

Expected new or moved ownership in `/Users/junyu/DevProjects/Trada-pre`:

- Create: `src/platform/PlatformApp.tsx`
  - Top-level app router/state owner for login, module switching, and shared shell.
- Create: `src/platform/AppShell.tsx`
  - Shared sidebar/header shell with module switcher and account actions.
- Create: `src/platform/LoginPage.tsx`
  - Shared login page.
- Create: `src/platform/AccountCenter.tsx`
  - Shared account center for account/password/status only.
- Create: `src/platform/authClient.ts`
  - Frontend client for `/api/auth/*`.
- Create: `src/platform/types.ts`
  - Shared frontend auth/user/module types.
- Modify: `src/main.tsx`
  - Render `PlatformApp` instead of the current FormDesk-only `App`.
- Modify: `src/App.tsx`
  - Export FormDesk as a module component and remove FormDesk-owned login shell.
- Modify: `src/App.css`
  - Preserve FormDesk styles and add platform shell/account center styles without nesting cards in cards.

FormDesk server:

- Create: `server/platform/auth/authRoutes.ts`
  - Shared login/logout/me/password/account-center routes.
- Create: `server/platform/auth/authService.ts`
  - Shared auth user lookup, password hashing, password verification, account status checks.
- Create: `server/platform/auth/authMiddleware.ts`
  - Loads `request.authUser` for all authenticated APIs.
- Create: `server/platform/auth/authTypes.ts`
  - Auth request and auth user types.
- Create: `server/platform/createPlatformApp.ts`
  - Mount shared auth, FormDesk routes, Stoka routes, and production static assets.
- Modify: `server/createApp.ts`
  - Convert current FormDesk app creator into a FormDesk router mounted under `/api/formdesk`.
- Modify: `server/repository.ts`
  - Stop treating FormDesk `users` as login accounts. Map or create FormDesk local profiles by `authUserId`.
- Modify: `server/runtimeConfig.ts`
  - Add shared auth DB/session config and FormDesk business DB config.
- Modify: `server/index.ts`
  - Start platform app instead of FormDesk-only app.

Stoka import/adaptation:

- Create: `modules/stoka/`
  - Move or copy Stoka source here in a later task, keeping its server and frontend module boundaries clear.
- Create: `modules/stoka/server/createStokaRouter.ts`
  - Mount Stoka API under `/api/stoka`.
- Create: `modules/stoka/src/StokaModule.tsx`
  - Export Stoka frontend as a module component without owning global login.
- Modify after import: Stoka auth middleware to trust platform `authUserId` and load Stoka local profile/role from Stoka tables.

Tests:

- Create: `server/platform/auth/authRoutes.test.ts`
- Create: `server/platform/auth/accountCenter.test.ts`
- Create: `src/platform/PlatformApp.test.tsx`
- Create: `src/platform/AppShell.test.tsx`
- Modify: `src/App.test.tsx`
- Modify: `server/createApp.test.ts`
- Add or move Stoka integration tests under the merged test structure after import.

Deployment:

- Modify: `package.json`
  - Add or adjust scripts for platform dev/build/test.
- Modify: `vite.config.ts`
  - Proxy `/api` to the platform server.
- Modify deployment/systemd/nginx docs once a deployment file exists in repo.

## Task 1: Create Shared Auth Contract

**Files:**
- Create: `server/platform/auth/authTypes.ts`
- Create: `src/platform/types.ts`
- Test: `server/platform/auth/authRoutes.test.ts`

- [ ] **Step 1: Write failing tests for the shared auth shape**

Test that shared login returns only auth identity:

```ts
expect(response.body.user).toEqual({
  id: expect.any(String),
  username: 'junyu',
  status: 'active',
})
expect(response.body.user).not.toHaveProperty('phone')
expect(response.body.user).not.toHaveProperty('signatureImage')
expect(response.body.user).not.toHaveProperty('role')
```

- [ ] **Step 2: Run the test and verify it fails**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: fail because shared auth routes/types do not exist.

- [ ] **Step 3: Define shared auth types**

Add `AuthUser` with only:

```ts
export interface AuthUser {
  id: string
  username: string
  status: 'active' | 'disabled'
}
```

Add request augmentation so server code can read `request.authUser`.

- [ ] **Step 4: Run the test and verify the failure moves to missing implementation**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: compile succeeds for types, route implementation still missing.

## Task 2: Build Shared Auth Storage

**Files:**
- Create: `server/platform/auth/authService.ts`
- Create: `server/platform/auth/password.ts`
- Create: `server/platform/auth/session.ts`
- Modify: `server/runtimeConfig.ts`
- Test: `server/platform/auth/authRoutes.test.ts`

- [ ] **Step 1: Write failing tests for login, disabled accounts, logout, and `/api/auth/me`**

Cover:

- Valid username/password creates a shared session.
- Invalid password returns 401.
- Disabled auth user returns 403 or 401 consistently.
- Logout clears the shared session.
- `/api/auth/me` returns `{ user: null }` when logged out and the `AuthUser` when logged in.

- [ ] **Step 2: Run the tests and verify they fail**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: fail because service/session storage is missing.

- [ ] **Step 3: Implement auth storage with PostgreSQL first**

Use the existing Stoka direction as the shared auth foundation:

- `bcrypt` for password hashing/verification.
- `express-session` with a PostgreSQL session store, or a typed explicit token store if simpler to integrate with FormDesk.
- Dedicated shared auth tables separate from Stoka business tables.

- [ ] **Step 4: Run auth tests**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: pass.

## Task 3: Create Platform App Server

**Files:**
- Create: `server/platform/createPlatformApp.ts`
- Create: `server/platform/auth/authRoutes.ts`
- Create: `server/platform/auth/authMiddleware.ts`
- Modify: `server/index.ts`
- Modify: `vite.config.ts`
- Test: `server/platform/auth/authRoutes.test.ts`

- [ ] **Step 1: Write failing integration test for route boundaries**

Assert:

- `/api/auth/me` is served by shared auth.
- `/api/formdesk/bootstrap` requires shared auth.
- `/api/stoka/health` or equivalent requires/uses shared auth once Stoka is mounted.
- FormDesk auth routes under old `/api/auth/login` no longer own FormDesk-specific sessions.

- [ ] **Step 2: Run the test and verify it fails**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: fail because platform app does not mount module routers yet.

- [ ] **Step 3: Implement platform app skeleton**

`createPlatformApp` should:

- Parse JSON and cookies/session.
- Mount `/api/auth`.
- Load `request.authUser` for module routes.
- Mount FormDesk under `/api/formdesk`.
- Reserve `/api/stoka`.
- Serve `dist` in production.

- [ ] **Step 4: Verify auth and route boundary tests**

Run:

```bash
npm run test:run -- server/platform/auth/authRoutes.test.ts
```

Expected: pass for platform/auth routes.

## Task 4: Convert FormDesk API to Module Router

**Files:**
- Modify: `server/createApp.ts`
- Modify: `server/repository.ts`
- Modify: `server/createApp.test.ts`
- Test: `server/createApp.test.ts`

- [ ] **Step 1: Write failing tests for FormDesk using shared `authUserId`**

Cover:

- `/api/formdesk/bootstrap` requires shared login.
- FormDesk bootstrap returns FormDesk local profile fields from FormDesk data, not from shared auth.
- FormDesk customer permissions still come from FormDesk tables.
- FormDesk account/profile management no longer changes shared passwords except through `/api/auth`.

- [ ] **Step 2: Run tests and verify they fail**

Run:

```bash
npm run test:run -- server/createApp.test.ts
```

Expected: fail because FormDesk still owns auth/session.

- [ ] **Step 3: Split FormDesk route creation from login ownership**

Refactor `server/createApp.ts` into a FormDesk router factory that accepts:

```ts
type FormDeskContext = {
  getAuthUser(request: express.Request): AuthUser
}
```

The FormDesk router should not create or revoke shared login sessions.

- [ ] **Step 4: Add FormDesk local profile lookup by `authUserId`**

Repository rules:

- Keep FormDesk-specific `name`, `phone`, `signatureImage`, and customer permissions local.
- Add `auth_user_id` or equivalent local mapping.
- When an auth user first enters FormDesk, either create a local profile lazily or require an admin to provision one. Choose one behavior explicitly in the implementation spec before coding.

- [ ] **Step 5: Run FormDesk server tests**

Run:

```bash
npm run test:run -- server/createApp.test.ts
```

Expected: pass.

## Task 5: Create Platform Frontend Shell

**Files:**
- Create: `src/platform/PlatformApp.tsx`
- Create: `src/platform/AppShell.tsx`
- Create: `src/platform/LoginPage.tsx`
- Create: `src/platform/authClient.ts`
- Modify: `src/main.tsx`
- Modify: `src/App.tsx`
- Modify: `src/App.css`
- Test: `src/platform/PlatformApp.test.tsx`
- Test: `src/platform/AppShell.test.tsx`

- [ ] **Step 1: Write failing tests for shared login and module switcher**

Cover:

- Logged-out users see shared login.
- Login calls `/api/auth/login`.
- After login, user lands on last module or `/formdesk` by default.
- Left brand/module switcher offers `FormDesk`, `Stoka`, and admin-only `账号中心`.
- Switching modules changes the path without logging out.

- [ ] **Step 2: Run tests and verify they fail**

Run:

```bash
npm run test:run -- src/platform/PlatformApp.test.tsx src/platform/AppShell.test.tsx
```

Expected: fail because platform shell does not exist.

- [ ] **Step 3: Implement platform shell**

Use existing FormDesk visual density and sidebar behavior as the baseline. Avoid turning the shell into a marketing page.

Shell responsibilities:

- Current auth user state.
- Module route state.
- Module switcher in the left brand area.
- Shared logout.
- Shared password change action.
- Account center navigation for authorized admins.

- [ ] **Step 4: Convert FormDesk `App` to `FormDeskModule`**

Remove FormDesk login screen from module rendering. The module should assume the platform has authenticated the user and call `/api/formdesk/bootstrap`.

- [ ] **Step 5: Run frontend shell tests**

Run:

```bash
npm run test:run -- src/platform/PlatformApp.test.tsx src/platform/AppShell.test.tsx src/App.test.tsx
```

Expected: pass.

## Task 6: Add Shared Account Center

**Files:**
- Create: `src/platform/AccountCenter.tsx`
- Create: `server/platform/auth/accountRoutes.ts`
- Test: `server/platform/auth/accountCenter.test.ts`
- Test: `src/platform/PlatformApp.test.tsx`

- [ ] **Step 1: Write failing tests for account center scope**

Server assertions:

- Admin can create shared accounts.
- Admin can disable shared accounts.
- Admin can reset shared passwords.
- Normal user can change own password.
- Account center responses do not include FormDesk phone/signature/customer permissions.
- Account center responses do not include Stoka role/backup/log permissions.

Frontend assertions:

- Admin sees `账号中心` in module switcher.
- Normal user does not see admin account management but can change own password.

- [ ] **Step 2: Run tests and verify they fail**

Run:

```bash
npm run test:run -- server/platform/auth/accountCenter.test.ts src/platform/PlatformApp.test.tsx
```

Expected: fail because account center is missing.

- [ ] **Step 3: Implement account center APIs and UI**

Keep the account center deliberately small:

- username
- account status
- password reset/change
- created/updated timestamps if useful

Do not add business roles, phone, signatures, customer access, backup rights, or operation logs here.

- [ ] **Step 4: Run account center tests**

Run:

```bash
npm run test:run -- server/platform/auth/accountCenter.test.ts src/platform/PlatformApp.test.tsx
```

Expected: pass.

## Task 7: Import Stoka as an Isolated Module

**Files:**
- Create: `modules/stoka/`
- Create: `modules/stoka/server/createStokaRouter.ts`
- Create: `modules/stoka/src/StokaModule.tsx`
- Modify: `server/platform/createPlatformApp.ts`
- Modify: `src/platform/PlatformApp.tsx`
- Test: Stoka integration tests after import.

- [ ] **Step 1: Copy Stoka code with preserved boundaries**

Copy from `/Users/junyu/DevProjects/Stoka` into `modules/stoka/` without mixing FormDesk business files into Stoka files.

- [ ] **Step 2: Write failing tests for Stoka using shared auth**

Cover:

- `/api/stoka/*` rejects logged-out users.
- Logged-in shared auth user maps to a Stoka local profile.
- Stoka role and permissions still come from Stoka tables.
- Stoka operation logs and backup records still use Stoka local profile/user references.

- [ ] **Step 3: Run selected Stoka tests and verify expected failures**

Run:

```bash
npm run test:run -- tests/integration/auth.test.ts tests/integration/masterData.test.ts tests/integration/backup.test.ts
```

Expected: fail until paths and auth adaptation are complete.

- [ ] **Step 4: Adapt Stoka auth loading**

Replace Stoka-owned login/password/session logic with:

- shared `authUserId` from platform auth.
- Stoka local profile lookup by `authUserId`.
- Stoka role/status from Stoka tables.

- [ ] **Step 5: Run Stoka tests**

Run:

```bash
npm run test:run -- tests/integration/auth.test.ts tests/integration/masterData.test.ts tests/integration/backup.test.ts tests/integration/calculationFlow.test.ts
```

Expected: pass after import path adjustments.

## Task 8: Migration Plan for Existing Accounts

**Files:**
- Create: `server/platform/auth/migrateExistingAccounts.ts`
- Create: `docs/auth-migration.md`
- Test: `server/platform/auth/accountCenter.test.ts`

- [ ] **Step 1: Write migration test fixtures**

Test these cases:

- Same username exists in FormDesk and Stoka.
- Username exists only in FormDesk.
- Username exists only in Stoka.
- Password hashes differ for same username.
- Disabled/inactive local profiles.

- [ ] **Step 2: Define conflict rules before implementation**

Recommended conflict rules:

- Same username maps to one shared auth account.
- Prefer the password source chosen by the operator during migration. Do not silently pick a password when hashes differ.
- Preserve FormDesk and Stoka local profile records separately.
- Store `auth_user_id` back into both module profile tables.

- [ ] **Step 3: Implement dry-run migration**

The migration must print:

- accounts to create
- accounts to link
- conflicts requiring manual resolution
- module profiles that would remain unlinked

- [ ] **Step 4: Implement apply mode**

Only after dry-run output is accepted. Apply mode should create/update shared auth accounts and module-local `auth_user_id` mappings.

- [ ] **Step 5: Document rollback**

`docs/auth-migration.md` must include:

- database backup commands
- rollback commands
- validation commands
- expected post-migration login behavior

## Task 9: Deployment Cutover

**Files:**
- Modify: `README.md`
- Create or modify deployment documentation under `docs/`
- Modify deployment service/nginx config files if they are added to the repo.

- [ ] **Step 1: Write deployment checklist**

Include:

- backup FormDesk SQLite
- backup Stoka PostgreSQL
- run shared auth migration dry-run
- run shared auth migration apply
- build platform
- deploy static assets
- deploy platform server
- verify `/login`, `/formdesk`, `/stoka`, `/account-center`

- [ ] **Step 2: Run full verification locally**

Run:

```bash
npm run test:run
npm run lint
npm run build
```

Expected: all pass.

- [ ] **Step 3: Verify browser flows**

Use Playwright or the in-app browser:

- Login once.
- Switch from FormDesk to Stoka.
- Switch from Stoka to FormDesk.
- Open account center as admin.
- Verify normal user cannot open account center.
- Logout once and confirm both modules require login.

- [ ] **Step 4: Deploy to server**

Server cutover should keep old service backups and use a new service name if the product is now a platform:

- stop current app service
- deploy platform app
- update nginx root and API proxy
- start platform service
- verify logs and HTTP output

## Task 10: Final Verification and Regression Audit

**Files:**
- No new files unless documenting test results.

- [ ] **Step 1: Run full test suite**

Run:

```bash
npm run test:run
```

Expected: all tests pass.

- [ ] **Step 2: Run lint**

Run:

```bash
npm run lint
```

Expected: no lint errors.

- [ ] **Step 3: Run production build**

Run:

```bash
npm run build
```

Expected: build exits 0 and outputs platform assets.

- [ ] **Step 4: Run isolation checks**

Search and inspect code paths to confirm:

- Account center does not import FormDesk business repositories.
- Account center does not import Stoka business services.
- FormDesk module does not query Stoka tables.
- Stoka module does not query FormDesk tables.
- Shared auth stores no phone, signature, customer permission, role, operation log, backup, product, warehouse, or customer data.

Run:

```bash
rg -n "signature|phone|customerIds|backup|operationLog|warehouse|product" server/platform src/platform
```

Expected: only UI labels or explicit non-auth references where justified; no shared auth persistence of business data.

## Open Decisions Before Implementation

Resolve these before Task 2 or Task 4:

- Whether shared auth sessions use `express-session` plus PostgreSQL session store, or explicit hashed token sessions. Recommendation: use `express-session` because Stoka already uses it and it supports cross-module login cleanly.
- Whether FormDesk local profiles are auto-created on first entry or provisioned by a FormDesk admin. Recommendation: auto-create minimal local profile for active shared accounts, then let FormDesk admins maintain phone/signature/customer permissions.
- Whether Stoka local profiles are auto-created on first entry or provisioned by a Stoka admin. Recommendation: do not auto-grant Stoka access; require Stoka admin profile provisioning because Stoka roles affect backups and planning operations.
- Whether the final repository keeps Stoka under `modules/stoka/` or becomes a formal monorepo with `apps/formdesk`, `apps/stoka`, and `packages/platform`. Recommendation: start with `modules/stoka/` to minimize build-system churn, then consider a monorepo split after the auth integration is stable.

## Success Criteria

- A user logs in once and can switch between FormDesk and Stoka without re-authenticating.
- Disabling a shared auth account blocks access to both modules.
- Changing a shared password affects both modules.
- FormDesk phone/signature/customer permissions remain editable only inside FormDesk.
- Stoka role/log/backup permissions remain editable only inside Stoka.
- Business tables remain separate.
- Tests cover shared auth, module route isolation, FormDesk auth adaptation, Stoka auth adaptation, and account center scope.
