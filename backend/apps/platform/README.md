# Trada Platform / PassAuth API

Platform API owns shared PassAuth login, sessions, shared account state, module access grants, account-center API routes, and internal module-admin forwarding.

It must not persist FormDesk, Stoka, Seal or Richer business roles or permissions. Business permissions remain in each app and are accessed only through each app's internal management API. Expenses, Calculator, Folio, ButterCheck and Label derive their roles from the verified shared account and do not create local profiles. Label templates remain owned by the authenticated user, including platform administrators.

Module display notes use `PUT /api/passauth/accounts/:id/module-grants/:moduleKey/role-label` with only `roleLabel`. The existing administrator serialization and transactional audit preserve the latest stored grant; note editing never provisions a profile or changes App access. The legacy `roleLabel` wire name is a display note, not an authorization role.

Seal local status is managed through `PUT /api/passauth/accounts/:id/business-permissions/seal/status` with `status` (`active` or `inactive`) and the target username `confirmation`. The owning Seal API persists and audits the change. Verified platform administrators receive effective active/admin access without rewriting an existing inactive local profile; demotion restores that local restriction.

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
