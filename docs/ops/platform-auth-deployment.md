# PassAuth Deployment

PassAuth is the shared account authority for Trada. It owns shared usernames,
password hashes, account status, sessions, module grants, and platform audit
entries only. FormDesk, Stoka, Seal, and Fapiao keep their own business profiles,
permissions, data, assets, and audit logs.

Deployment and online SQLite backup tooling requires Node.js `>=22.16.0`.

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
/trada/
/trada/login
/trada/passauth/
/trada/account-center
/trada/passauth/api/auth/*
/trada/passauth/api/passauth/*
/trada/formdesk/
/trada/formdesk/api/*
/trada/stoka/
/trada/stoka/api/*
/trada/seal/
/trada/seal/api/*
/trada/fapiao/
/trada/fapiao/api/*
```

These module-prefixed API routes are the current Trada deployment contract. Root
`/api/*` is retired and is not present in the Trada template; do not use it for
PassAuth, FormDesk, Stoka, Seal, Fapiao, compatibility routing, or future module APIs.
Legacy root-level Trada routes such as `/login`, `/formdesk/`, `/stoka/`,
`/seal/`, `/fapiaorule/`, `/fapiao/`, and `/passauth/api/*` are also not public Trada routes on the shared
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
AUTH_BRIDGE_SECRET=<long-random-bridge-secret>
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
```

Stoka:

```env
STOKA_SESSION_SECRET=<long-random-session-secret>
AUTH_BRIDGE_SECRET=<long-random-bridge-secret>
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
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

Fapiao:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
SQLITE_PATH=<fapiaorule-sqlite-path>
```

Fapiao is a grant-controlled shared tool: each account needs an enabled
`fapiaorule` entry in `module_grants`; new accounts and newly registered apps
default to disabled. It does not use a module-local profile or business role.
Its systemd unit reads `TRADA_INTERNAL_TOKEN` from the same shared
auth environment file as Seal; the required-mode verifier URL and cookie name
use the same production values as Seal.

All production secrets and tokens must be at least 32 UTF-8 bytes and must not
use repository placeholder values. The production steady state is `required`. `bridge` is allowed only as an explicit,
time-bounded migration mode after dry-run and verified backups; production must
never fall back to it because the variable was omitted. After the first admin
account exists, remove `PLATFORM_INITIAL_ADMIN_PASSWORD` from the runtime env,
then restart `passauth`; `PLATFORM_INITIAL_ADMIN_USERNAME` may remain configured
by itself and bootstrap stays disabled. Configuring a non-empty password with a
missing or blank username is invalid in every production-like environment.

`NODE_ENV` follows one fail-closed rule across PassAuth, FormDesk, Stoka, Seal,
and Fapiao: an empty value, `development`, and `test` are non-production; every other
non-empty value is production-like, including `production`, `staging`, and
`qa`. Production-like environments enforce the existing strong-secret,
non-placeholder, explicit auth-mode, secure-cookie, and trusted-proxy guards.
Stoka also serves its SPA deep-link fallback in every production-like
environment. Do not use a custom environment name to bypass production guards.

PassAuth derives a global administrator-operation lock database at
`<PLATFORM_SQLITE_PATH>.admin-operation-lock.sqlite`. During blue-green or
rolling deployment, every live PassAuth process must use the same resolved
`PLATFORM_SQLITE_PATH`, so they also contend on the same stable lock file. Keep
that file beside the main SQLite database, writable by the service account, and
do not copy or delete it independently during a live rollout. The lock covers
remote module side effects as well as local account commits; acquisition timeout
is a retryable 503, while a release failure after known business success is
non-retryable and reports `committed: true`.

## Deployment Sequence Shape

1. Upload the full Trada workspace to the remote root recorded in the shared
   server information directory, excluding local private files, runtime data,
   build output, and `node_modules`.
2. Run `npm ci` at the remote root.
3. Build shared code and apps.
4. Copy frontend build outputs to the host paths recorded in the shared server
   information directory.
5. Install or update service units for PassAuth, FormDesk, Seal, and Fapiao.
6. Restart PassAuth, FormDesk, Seal, Fapiao, and the Stoka compose service.
7. Install the production Nginx config from the shared server information
   directory, run `nginx -t`, and reload Nginx only after the test succeeds.
8. Require `TRADA_PUBLIC_ORIGIN=<https-origin>` in the private deployment env;
   the deploy script performs normal-TLS shell checks through that origin.
9. Verify the broader public routes with `docs/ops/online-dual-app-runbook.md`.

## Migration Gate

Before switching either module to `PLATFORM_AUTH_MODE=required`:

1. Run account migration dry-run.
2. Review `createAccounts`, `linkProfiles`, `passwordConflicts`, and
   `unlinkedProfiles`.
3. Resolve all password conflicts manually.
4. Create `passauth.sqlite`, `formdesk.sqlite`, and a complete plain-format
   `stoka.sql` dump in one guarded backup directory.
5. Inspect the artifacts and write their versioned `backup-manifest.json`:

```bash
node scripts/ops/passauth-required-cutover.mjs manifest --backup-dir <backup-dir>
```

   Schema version 2 of the manifest binds each fixed filename to its logical
   source/database identity, artifact format, schema identity, byte size, and
   SHA-256. Manifest creation and apply both require the PassAuth
   `shared_accounts` schema and FormDesk `users` schema. The shared Stoka gate
   requires a substantive PostgreSQL plain dump with source/`pg_dump` version
   identity, the critical `users`, `customers`, `products`, `warehouses`,
   `inventories`, `shipments`, and `actual_pickups` schemas, closed `COPY`
   blocks for each critical table, at least one user row, and the completion
   footer. A tiny marker-only or `SET`-only file is not a backup.
   The backup directory is a real mode-`0700` directory; every backup, manifest,
   and checkpoint is a stable regular mode-`0600` file with exactly one hard
   link. Symlinks, non-regular files, inode replacement, and `nlink != 1` are
   rejected. Before `apply`, the PassAuth and FormDesk live SQLite files are also
   compared with their corresponding backups by device and inode; a backup path
   that aliases its live database is rejected before any mutation.
6. Apply migration with explicit `确认迁移`; apply rejects missing, swapped,
   truncated, size-mismatched, or hash-mismatched artifacts before mutation.
7. Verify:

```text
PassAuth admin can grant FormDesk access.
PassAuth admin can grant Stoka access.
Disabled shared account cannot open either app.
FormDesk permissions still come from FormDesk.
Stoka roles still come from Stoka.
```

### Interrupted apply and checkpoint recovery

`apply` writes `passauth-required-cutover-checkpoints.json` in the guarded backup
directory after each completed Platform, FormDesk, and Stoka phase. Checkpoint
schema version 2 is bound to both the deterministic migration-plan digest and the
validated `backup-manifest.json` digest. A resumed phase is skipped only after its
live account, grant, session-revocation, active-platform-admin, and profile-link
postconditions still match the original plan.

If `apply` stops after one or more phases, rerun the exact same `apply` command
with the same source databases, unchanged backup artifacts, and the existing
manifest and checkpoint. Do **not** rerun `manifest`, replace a backup artifact,
edit the checkpoint, or regenerate the migration plan between attempts. Any
checkpoint digest mismatch or live postcondition-drift error is a hard stop:
inspect and reconcile the reported state instead of bypassing the gate.

If the cutover must be abandoned after a partial apply, restore PassAuth,
FormDesk, and Stoka together from the bound backup set. Remove the checkpoint
only after that coordinated rollback has been verified; a new plan then requires
a new backup directory, manifest, and dry-run.

Granting module access in PassAuth is only one gate. A user can open a module
only when the shared account is active, the module grant is enabled, and the
target module has an active local profile linked by the same `auth_user_id`.

If data migration has already been applied, restore the FormDesk, Stoka, and
PassAuth backups together. Do not restore only one side of the identity mapping.

The destructive `delete-auth-user.mjs apply` workflow uses the same Stoka dump
validator, verifies each SQLite backup's expected schema identity, and writes a
versioned size/SHA manifest before deleting any account data. Treat a missing or
failed manifest as a failed backup and stop the operation.
