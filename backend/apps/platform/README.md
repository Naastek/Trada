# Trada Platform / PassAuth API

Platform API owns shared PassAuth login, sessions, shared account state, module access grants, account-center API routes, and internal module-admin forwarding.

It must not persist FormDesk, Stoka, Seal or Richer business roles or permissions. Business permissions remain in each app and are accessed only through each app's internal management API. Expenses, Calculator, Folio, ButterCheck and Label derive their roles from the verified shared account and do not create local profiles. Label templates remain owned by the authenticated user, including platform administrators.

Module display notes use `PUT /api/passauth/accounts/:id/module-grants/:moduleKey/role-label` with only `roleLabel`. The existing administrator serialization and transactional audit preserve the latest stored grant; note editing never provisions a profile or changes App access. The legacy `roleLabel` wire name is a display note, not an authorization role.

An authenticated account reads and changes its own preset UI theme through `GET/PUT /api/auth/preferences/theme`. Both methods require `X-Trada-Expected-Account` to match the cookie account and return `{ "theme": "turquoise" | "indigo" | "terracotta" | "graphite", "revision": number }` with `Cache-Control: no-store`. PUT accepts only `{ "theme": ... }` and requires `X-Trada-Theme-Revision` with the non-negative safe-integer revision from the latest GET or successful PUT. The database updates the theme and increments the revision atomically; a stale revision returns HTTP 409 with `code: "THEME_REVISION_CONFLICT"` and makes no change. The preference and revision live only on the shared account row, outside account-management DTOs and business permissions. The additive migration defaults old accounts to turquoise and revision 0, preserving saved values on later starts. Read-only user preview cannot read or change either the actor's or target's preference through this route.

Seal local status is managed through `PUT /api/passauth/accounts/:id/business-permissions/seal/status` with `status` (`active` or `inactive`) and the target username `confirmation`. The owning Seal API persists and audits the change. Verified platform administrators receive effective active/admin access without rewriting an existing inactive local profile; demotion restores that local restriction.

## Read-only user preview

Platform administrators can start a 15-minute preview from the shared sidebar. `GET`, `POST` and `DELETE /api/passauth/readonly-preview` report, start and end the preview. A separate HttpOnly cookie binds the preview to the original login session; only its token hash is stored in `readonly_preview_sessions`. Start, replacement and exit are audited. Expiry, account suspension, required password changes, administrator demotion and session revocation invalidate access. Cleanup remains available after invalidation.

This is an existing-access intersection, not impersonation with elevated access. Each app owns its read-route classification and target business permissions; missing profiles are never provisioned by preview. Unclassified reads and mutations are denied before business handlers. The browser binds every request and response body to the preview ID, stops stale reads across identity changes, and coordinates reloads across tabs. Entering or leaving can discard unsaved local edits, which the shared dialog explains before entry.

Expenses, Calculator, Buttercheck and Label show a restricted workspace for private user/session content. Seal excludes private signatures and binding preferences; Richer excludes private input drafts and credential settings; Folio excludes private attachments and notifications. FormDesk and Stoka retain their app-owned access rules. A global administrator flag alone does not grant access to another person's private records.

The new session table is additive within the existing PassAuth SQLite backup scope. Seal's structured approval outcomes are additive columns in its existing event table and are not backfilled. Rollback must restore a coherent frontend/API release under the normal release protocol; do not delete new tables/columns or restore an older database over newer business writes. Old preview cookies must be cleared before resuming an older client, and Folio's persistent read-model fence must remain intact.

## Local Run

```bash
npm --workspace ./backend/apps/platform run dev
```

Default server port is `5176`. Local SQLite defaults to `backend/apps/platform/data/platform.sqlite` unless `PLATFORM_SQLITE_PATH` is set.

Production must set a non-default `PLATFORM_SESSION_SECRET`. To bootstrap an initial platform admin, explicitly set a strong password before the first start of an empty account database:

```bash
PLATFORM_INITIAL_ADMIN_USERNAME=admin
PLATFORM_INITIAL_ADMIN_PASSWORD=<set-locally>
```

Initial-admin bootstrap is one-time and fail-closed. PassAuth creates the account and a persistent completion marker in one SQLite transaction only when `shared_accounts` is empty. If the database already contains any account, it records the bootstrap as skipped and does not add another administrator. Once completed or skipped, deleting or renaming accounts does not re-enable bootstrap, even if the old environment variables remain configured. A missing or blank `PLATFORM_INITIAL_ADMIN_PASSWORD` disables bootstrap completely, and `PLATFORM_INITIAL_ADMIN_USERNAME` may remain configured. Remove the password from the runtime environment after the first successful start; later administrator recovery must use the explicit account-management/recovery workflow rather than deleting the marker.

See `../../../trada/docs/architecture/auth-boundaries.md` for the full authentication and account-center boundary rules.
