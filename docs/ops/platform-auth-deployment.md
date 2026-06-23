# PassAuth Deployment

PassAuth is the shared account authority for Trada. It owns shared usernames,
password hashes, account status, sessions, module grants, and platform audit
entries only. FormDesk, Stoka, and Seal keep their own business profiles,
permissions, data, assets, and audit logs.

Server-specific deployment details are not stored in this repository. Read the
shared server information directory before deploying, changing Nginx, or
modifying host paths:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/
```

The detailed production deployment note that used to live here has been moved to:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/docs/ops/platform-auth-deployment.md
```

## Routes

```text
/Trada/
/Trada/login
/Trada/passauth/
/Trada/account-center
/Trada/passauth/api/auth/*
/Trada/passauth/api/passauth/*
/Trada/formdesk/
/Trada/formdesk/api/*
/Trada/stoka/
/Trada/stoka/api/*
/Trada/seal/
/Trada/seal/api/*
```

These module-prefixed API routes are the current Trada deployment contract. Root
`/api/*` is retired and is not present in the Trada template; do not use it for
PassAuth, FormDesk, Stoka, Seal, compatibility routing, or future module APIs.
Legacy root-level Trada routes such as `/login`, `/formdesk/`, `/stoka/`,
`/seal/`, and `/passauth/api/*` are also not public Trada routes on the shared
server.

Non-Trada prefixes, loopback ports, service names, deploy roots, certificate
paths, and health checks are maintained only in the shared server information
directory.

## Required Env Shape

PassAuth:

```env
NODE_ENV=production
HOST=127.0.0.1
PORT=5176
PLATFORM_SQLITE_PATH=<passauth-sqlite-path>
PLATFORM_SESSION_SECRET=<long-random-secret>
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
PLATFORM_SESSION_COOKIE_PATH=/
PLATFORM_SESSION_COOKIE_SECURE=<true-when-served-through-https>
PLATFORM_INITIAL_ADMIN_USERNAME=<set-only-for-first-admin-bootstrap>
PLATFORM_INITIAL_ADMIN_PASSWORD=<set-only-for-first-admin-bootstrap>
```

FormDesk:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=bridge
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
```

Stoka:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=bridge
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
```

Seal:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
SQLITE_PATH=<seal-sqlite-path>
SEAL_STORAGE_DIR=<seal-storage-dir>
LIBREOFFICE_BIN=<soffice-bin-path>
```

Use `required` mode only after migration has been applied and verified. After the
first admin account exists, remove both `PLATFORM_INITIAL_ADMIN_USERNAME` and
`PLATFORM_INITIAL_ADMIN_PASSWORD` from the production env, then restart
`passauth`. Keeping only one bootstrap variable set is invalid in production.

## Deployment Sequence Shape

1. Upload the full Trada workspace to the remote root recorded in the shared
   server information directory, excluding local private files, runtime data,
   build output, and `node_modules`.
2. Run `npm ci` at the remote root.
3. Build shared code and apps.
4. Copy frontend build outputs to the host paths recorded in the shared server
   information directory.
5. Install or update service units for PassAuth, FormDesk, and Seal.
6. Restart PassAuth, FormDesk, Seal, and the Stoka compose service.
7. Install the production Nginx config from the shared server information
   directory, run `nginx -t`, and reload Nginx only after the test succeeds.
8. Verify public routes with `docs/ops/online-dual-app-runbook.md` plus the
   current origin from the shared server information directory.

## Migration Gate

Before switching either module to `PLATFORM_AUTH_MODE=required`:

1. Run account migration dry-run.
2. Review `createAccounts`, `linkProfiles`, `passwordConflicts`, and
   `unlinkedProfiles`.
3. Resolve all password conflicts manually.
4. Confirm FormDesk SQLite backup, Stoka PostgreSQL backup, and PassAuth SQLite
   backup exist.
5. Apply migration with explicit `确认迁移`.
6. Verify:

```text
PassAuth admin can grant FormDesk access.
PassAuth admin can grant Stoka access.
Disabled shared account cannot open either app.
FormDesk permissions still come from FormDesk.
Stoka roles still come from Stoka.
```

Granting module access in PassAuth is only one gate. A user can open a module
only when the shared account is active, the module grant is enabled, and the
target module has an active local profile linked by the same `auth_user_id`.

If data migration has already been applied, restore the FormDesk, Stoka, and
PassAuth backups together. Do not restore only one side of the identity mapping.
