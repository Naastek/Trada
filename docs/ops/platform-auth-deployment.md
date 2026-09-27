# PassAuth Deployment

PassAuth is the shared account authority for Trada. It owns shared usernames,
password hashes, account status, sessions, module grants, and platform audit
entries only. FormDesk, Stoka, Seal, Expenses, Richer, Calculator, Folio, and
ButterCheck keep their
module-owned business data and any module-local profiles, permissions, assets,
and audit logs. Retired applications have no business-data adapters; account
erasure retains only fail-closed checks for old checkpoint compatibility.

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
/trada/expenses/
/trada/expenses/api/*
/trada/richer/
/trada/richer/api/*
/trada/calculator/
/trada/calculator/api/*
/trada/folio/
/trada/folio/api/*
/trada/buttercheck/
/trada/buttercheck/api/*
/trada/label/
/trada/label/api/*
```

Label uses required-mode PassAuth verification and an explicit module grant,
without a local profile. Its repository routes and local runtime are implemented;
production onboarding and its independent SQLite backup plan remain a separate
authorized release step.

These module-prefixed API routes are the current Trada deployment contract. Root
`/api/*` is retired and is not present in the Trada template; do not use it for
PassAuth, FormDesk, Stoka, Seal, Expenses, Richer, Calculator, Folio,
ButterCheck, compatibility routing, or future module APIs.
Legacy root-level Trada routes such as `/login`, `/formdesk/`, `/stoka/`,
`/seal/`, `/expenses/`, `/richer/`, `/calculator/`, `/folio/`,
`/buttercheck/`, and `/passauth/api/*` are
also not public Trada routes on the shared server.

Retired `/trada/fapiao/*` and `/trada/fapiaorule/*` requests must return 404;
they are not compatibility aliases for Expenses.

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

Expenses:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=<passauth-internal-verify-url>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
SQLITE_PATH=<expenses-sqlite-path>
EXPENSES_STORAGE_DIR=<absolute-path-outside-release-root>
EXPENSES_FEISHU_SECRET_KEY=<long-random-expenses-only-encryption-secret>
```

Expenses has its own SQLite, uploads, grant, Feishu App, encryption key, and
approval workflow. Do not reuse Seal connection/token/secret or mapping state.

ButterCheck:

```env
NODE_ENV=production
HOST=127.0.0.1
PORT=8798
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
PLATFORM_SESSION_COOKIE_NAME=passauth_session
BUTTERCHECK_MAX_MEMORY_MIB=256
```

ButterCheck is stateless: the production service has no database, upload
directory, or application env file to back up. Its systemd unit permits only
private temporary files, disables swap and core dumps, and caps the service at
1 GiB. Nginx must disable request and response buffering on its API location so
uploaded files and generated responses are not written to Nginx temporary
files. See [ButterCheck first production release](./buttercheck-production-first-release.md).

All production secrets and tokens must be at least 32 UTF-8 bytes and must not
use repository placeholder values. Every production-like deployment requires
the explicit `required` authentication mode; `bridge` and `off` are local
migration or development modes and are rejected in production-like environments.
After the first admin
account exists, remove `PLATFORM_INITIAL_ADMIN_PASSWORD` from the runtime env,
then restart `passauth`; `PLATFORM_INITIAL_ADMIN_USERNAME` may remain configured
by itself and bootstrap stays disabled. Configuring a non-empty password with a
missing or blank username is invalid in every production-like environment.

`NODE_ENV` follows one fail-closed rule across PassAuth, FormDesk, Stoka, Seal,
Expenses, Richer, Folio, and ButterCheck: an empty value, `development`, and
`test` are non-production; every other
non-empty value is production-like, including `production`, `staging`, and
`qa`. Production-like environments enforce the existing strong-secret,
non-placeholder, explicit auth-mode, secure-cookie, and trusted-proxy guards.
Stoka also serves its SPA deep-link fallback in every production-like
environment. Calculator independently rejects every PassAuth mode except
`required`. Do not use a custom environment name to bypass production guards.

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
5. Install or update service units for PassAuth, FormDesk, Seal, Expenses,
   Calculator, Folio, and ButterCheck. If a retired service is found, stop this
   deployment and reconcile it separately; deployment must not recreate or
   manage it.
6. Restart PassAuth, FormDesk, Seal, Expenses, Calculator, Folio, and
   ButterCheck, and replace the Stoka and Richer compose services.
7. Install the production Nginx config from the shared server information
   directory, run `nginx -t`, and reload Nginx only after the test succeeds.
8. Require `TRADA_PUBLIC_ORIGIN=<https-origin>` in the private deployment env;
   the deploy script performs normal-TLS shell checks through that origin.
9. Verify the broader public routes with `trada/docs/ops/online-dual-app-runbook.md`.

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
node trada/tooling/scripts/ops/passauth-required-cutover.mjs manifest --backup-dir <backup-dir>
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

### Account deletion App adapters

`delete-auth-user.mjs` owns the destructive-operation invariants only: the
CLI first opens every SQLite source read-only, validates the current erasure
schema, inspects the target rows/files, and preflights Stoka. No account freeze,
quarantine recovery, backup write, or App mutation is allowed until that
all-App preflight succeeds. `apply` then requires `--confirmation 完全删除`,
freezes PassAuth, and verifies SQLite/file backups plus the manifest before any
App erasure phase starts. Each active App has an independent adapter; there is
no archived invoice-App adapter or shared rules, upload, or Feishu integration.

The current ownership coverage is deliberately App-local:

- PassAuth removes the account, grants, sessions, and permission-debug sessions;
  retained audit actor/target/JSON identity is pseudonymized.
- FormDesk removes the local profile, sessions, customer grants, permission
  overrides, signing presets, and only the target local user ID from each master
  data visibility JSON array. A visibility configuration is retained even when
  its resulting array is empty. Customer, visibility, and FormDesk permission
  audits retain their rows with a deterministic tombstone local user plus
  pseudonymized auth ID and blank/deleted actor names.
- Seal removes the local profile/permission overrides, case grants, per-admin
  encrypted Feishu draft, Feishu identity link, and approval/event rows selected
  from that identity before either table is changed. Retained cases, FTS rows,
  assets, audits, shared connection updater, and mapping updater are
  pseudonymized. Shared connection secrets remain Seal-owned and are not moved
  into Expenses.
- Expenses follows the separate durable upload/quarantine rules below.
- Calculator deletes saved profitability calculations by `owner_auth_user_id`.
  Production account deletion must pass `--calculator-sqlite` explicitly or
  load `TRADA_CALCULATOR_SQLITE_PATH` from the private deploy env. Once
  Calculator is active, a missing production database path is an operator
  error; do not accept a `skipped` Calculator inspection before deleting the
  PassAuth account.
- Label deletes only the target `label_user_templates.owner_auth_user_id` row.
  Run both `dry-run` and `apply` with `--label-sqlite` or load
  `TRADA_LABEL_SQLITE_PATH` from the private deploy environment; the path must
  be absolute and the database must already exist. Missing configuration,
  or unexpected schema fails before the account is frozen. Source identity
  drift after backup fails before deletion and may leave the account frozen.
  The online SQLite backup and manifest bind the original
  source device/inode and target-row fingerprint; a retry uses the same backup
  and accepts an already empty target while preserving every other owner's row.
  A completed Label checkpoint phase still rechecks zero target rows before
  subsequent phases and final success; renewed target data stops the operation
  before PassAuth deletion and requires investigation.
  A checkpoint created before Label was added has no Label phase and is rejected
  on resume. Keep its backup set intact and coordinate an offline recovery plan;
  do not start a fresh deletion attempt to bypass that checkpoint.
- Stoka covers the local profile, scopes, permission overrides, preferences,
  default managed customers, all current nullable creator/operator/trigger/
  adjustment/backup/restore references, inventory snapshot/entry references,
  inventory-import template authorship and short-lived preview ownership,
  free-text alert/shortage owner identity, operation-log identity, and both the
  Stoka-user and direct PassAuth-account sides of reauthentication blocks. Its
  `users(id)` foreign keys are an exact schema contract with an explicit
  retain/null/delete policy: an unknown future FK fails preflight and again
  inside the deletion transaction instead of being silently nulled. Every known
  reference participates in the initial snapshot and zero-residual postcondition.
  Nested operation-log JSON is recursively scrubbed as JSON values/keys; it is
  never anonymized by replacing bytes in serialized JSON text.

### Account deletion initial backup and resume checkpoint

The first complete backup set is authoritative. Each SQLite phase compares its
live target-row fingerprint, inside the write transaction, with the target
snapshot in that initial metadata backup. Stoka captures the target snapshot
before and after `pg_dump`; the two values must match, and the exact snapshot is
checked again inside the Stoka deletion transaction. A target row added or
changed after backup is a hard stop and is never absorbed into a new backup or
silently deleted.
If Calculator or Label already committed its local transaction before its phase
checkpoint was published, a retry recognizes the zero-row live postcondition
as completed and continues with the same verified backup set.

Expenses metadata/file snapshot pairing uses a new private UUID
artifact basename for every attempt. An unstable or interrupted attempt is
retained byte-for-byte and is never removed or reused by the online deletion
command; only the final mutually consistent attempt is bound into the manifest.
This avoids treating a final basename inspected after creation as if it proved
ownership. Extra attempt artifacts are sensitive backup evidence and follow the
offline cleanup policy below. SQLite and file-backup artifacts are created under
a process-scoped `0077` umask and then verified as private single-link regular
files; the deletion command never applies `chmod` to a pathname after creation.

`apply` writes `delete-auth-user-checkpoint.json` in the private backup
directory. It binds the normalized auth user ID, Stoka mode, frozen-account
result, exact `backup-manifest.json` SHA-256, artifact key set, per-App initial
target fingerprints, and ordered phase results. Active App phases run before
PassAuth, so the shared account is removed last. A retired schema v1/v2 phase
is only a verified-empty checkpoint slot, never a business adapter. Checkpoint
replacement is atomic and fsynced.
The first checkpoint publication is a verified no-replace rename. Each later
publication atomically exchanges a private UUID temporary file with the current
checkpoint only when the current device, inode, link count, and SHA-256 still
match the generation pinned by the validated read/write. Schema v2 stores a
`displacedGeneration` recovery record in the replacement checkpoint before the
exchange: the exact strict-UUID temporary basename plus the displaced device,
inode, mode, link count, and SHA-256. Schema v1 checkpoints remain readable; the
next publication upgrades them to v2.

The displaced old generation is then truncated through its verified held
descriptor, rewritten, verified, and fsynced as a mode-`0600` fixed
non-sensitive marker; only then is that marker published into the terminal
directory through held parent descriptors. A process kill after the exchange
but before this cleanup may temporarily leave the displaced checkpoint
plaintext at the recorded temporary basename, and the interrupted command does
not report completion. The next `apply`, after validating the current checkpoint
and its original backup binding, accepts only the exact generation recorded by
that current checkpoint, sanitizes it through the held descriptor, completes
terminal capture, and only then continues or reports success. A kill after
sanitization leaves only the fixed marker. Strict-UUID plaintext without that
exact durable record, or any identity/digest mismatch, remains `FOREIGN`, is
never overwritten or truncated, and causes a fail-closed stop.

If a process stops after an App transaction commits but before its phase is
checkpointed, rerun the same command with the same backup directory. The App
recognizes the completed postcondition against the original backup, records the
phase, and continues. A resumed run validates every original artifact and the
manifest digest; it never creates a second backup set. Do not edit the
checkpoint/manifest, replace an artifact, or add target-owned rows between
attempts. A `preparing` checkpoint without a complete valid manifest, an
artifact/digest mismatch, or target drift requires operator investigation and
fails closed.

Expenses recognizes an uncheckpointed completed phase only from the original
metadata backup. The live target selectors must be empty and every upload path
owned by that backup snapshot must already be absent, unless a valid durable
quarantine journal is completing the existing recovery protocol. Empty live
metadata with any original owned upload still present is an orphaned-file hard
stop, not an idempotent success.

Expenses is included with `--expenses-sqlite` and `--expenses-storage-dir`
(defaulting to `EXPENSES_SQLITE_PATH` and `EXPENSES_STORAGE_DIR`). Its adapter
removes only the deleted account's batches/uploads, Feishu identity link,
encrypted native account material, per-admin Feishu connection draft, local
submissions, and inbound Feishu event rows whose `applicant_feishu_user_id`
matches that identity or whose instance is the native-account source / an owned
submission. It pseudonymizes retained local audit/config references. The adapter
never calls a Feishu API or changes the independent Seal integration.

Expenses inspection fails closed unless the selected SQLite file already exists
and contains the current batch, item, audit, exception, Feishu connection,
identity/native-account, draft, submission, and event schema. Dry-run opens this
database read-only and never creates an empty replacement. Dry-run and apply
both reject a database symlink or non-regular file and verify the opened
descriptor and path still identify the same inode before using the SQLite
connection. During apply, the
live database is locked with `BEGIN IMMEDIATE`; all target rows are fingerprinted
again and must match the verified metadata backup before any file or row is
removed. A missing upload, unsafe storage path, post-backup file change, missing
file backup, or metadata drift aborts before Expenses metadata deletion. The
backup directory itself is verified as a real private directory with no-follow
semantics before any artifact is written.

Owned Expenses uploads are not unlinked without a durable recovery record.
After backup/hash validation, the adapter creates a unique mode-`0700`
operation directory beneath the same Expenses storage root and publishes a
mode-`0600` journal before the first file move. The journal records only
storage-root-relative original/quarantine paths, SHA-256 values, associated row
IDs, the target pseudonym/fingerprint, file/operation phases, and authenticated
terminal-entry intent (basename, device/inode, link count, source digest, and
transition state). The journal is one fixed private inode containing two
checksummed generation slots. Updates write and fsync the inactive slot first;
startup selects the highest complete valid generation, so a kill during a short
write cannot leave a displaced `.tmp` pathname or destroy the preceding state.

Every storage mutation, including quarantine/terminal directory creation,
journal publication/replacement, upload capture, control-file sanitization, and
operation-directory capture, is resolved from opened directory handles. The
adapter keeps the storage root, every ancestor, and the final parent open with
`O_DIRECTORY | O_NOFOLLOW` and verifies their inode identities. A fixed Python
3 bridge receives those descriptors directly and performs basename-only
`mkdirat`/exclusive file creation plus atomic no-replace/exchange rename
operations (`renameat2` on Linux or `renameatx_np` on macOS). If the required
primitive or Python 3 runtime is unavailable, destructive file changes fail
closed. The conventional-path fallback exists only for tests whose storage root
is below the operating-system temporary directory; it is not available from the
production CLI.

Before publishing a journal, the adapter groups distinct managed upload paths
by device and inode. Each inode's link count must equal the number of distinct
managed directory entries in the deletion set. Multiple database rows may
reference one path, and multiple managed paths may intentionally hard-link the
same inode, but any unexplained external hard link aborts before quarantine.
The journal retains the inode group and managed-link count, and recovery checks
the live count at each phase. A source-plus-quarantine double-link is supported
only as a legacy/interrupted-state recovery shape; the current move is one
atomic no-replace rename and does not create that intermediate state. Legacy
multi-path groups are fully detached from the old inode before any old alias is
sanitized, including a partial group where only the first path was duplicated.

The original-to-quarantine operation is one verified atomic no-replace rename;
it never uses an existence-check-plus-overwriting rename and never performs a
raw final-basename unlink. The source device/inode/link count/SHA-256 captured
before the mutation must be the entry captured by the atomic bridge. If another
same-UID process replaces the basename, the bridge restores or retains that
`FOREIGN` entry without truncating or deleting it, and the database transaction
fails or the committed state remains explicitly recoverable.

Every `apply`, including the CLI pre-backup stage, scans this journal before an
upload-missing check. Under `BEGIN IMMEDIATE`, all journaled target rows present
with the original fingerprint means the SQLite deletion did not commit, so
files are restored in reverse order. All journaled rows absent and no remaining
target snapshot means the deletion committed, so residual quarantine files are
cleaned. A mixed row state, fingerprint drift, or target-identity mismatch fails
closed without moving files. Dry-run performs no recovery writes and reports
the number of pending quarantine operations as `pendingQuarantines`.

Only after SQLite commits are verified quarantined files terminally sanitized.
Each expected inode is atomically captured to a UUID tombstone, opened with
`O_NOFOLLOW`, truncated through the held descriptor, rewritten to the fixed
`TRADA_ERASED_ENTRY_V1` marker, descriptor-chmodded to `0600`, and fsynced.
Every terminal basename must match its journal-pinned inode/digest/transition;
a declared name alone is never sufficient. Journal/control data is captured to
the same fixed marker only during finalization. If finalization stops after the
journal is captured, a precisely named staged operation containing only verified
private fixed markers is resumed; an unknown file or non-marker still fails
closed for offline review. The completed mode-`0700` operation directory is
then atomically moved from the retry-scanned quarantine root into
`.trada-account-erasure-terminal`; it is never removed online. Terminal markers
contain no path, auth ID, digest, journal, or business bytes. A replacement
installed before or after capture remains `FOREIGN` and is never sanitized.

A cleanup failure does not claim that the database rolled back: the command
returns an explicit warning and retains the private journal plus any recoverable
quarantine file for the next `apply`; the verified deletion-file backup and
manifest remain authoritative. Terminal operation directories are deliberately
outside the retry scan, so completed terminal state does not block a later
deletion.

At the cross-App orchestration boundary, any Expenses post-commit warning is a
recovery-required stop, not a completed phase. The durable checkpoint keeps
`phases.expenses=false`; later App phases do not start.
The next `apply` with the same backup directory revisits the existing Expenses
journal or the already-committed postcondition, finishes terminal cleanup, and
only then checkpoints Expenses and continues to later Apps. The orchestrator
never attempts to roll back or restore Expenses rows merely because cleanup
after a successful SQLite commit failed.

A work error is compensated immediately only after SQLite confirms that
`ROLLBACK` ended the transaction. Any `COMMIT` error is treated as an unknown
commit outcome, and a failed or incomplete `ROLLBACK` is treated as an unknown
rollback outcome. In either case the adapter performs no file compensation,
marks and fsyncs the journal as `recovery-required`, closes the database, and
returns a distinct recovery-required error. The next `apply` decides from the
journaled row identities: all rows still present restores uploads, while all
rows absent cleans the committed quarantine. Mixed state continues to fail
closed for operator investigation.

Do not delete `.trada-account-erasure-terminal`, checkpoint temporary files, or
unmanifested UUID snapshot attempts while any Trada service or deletion process
can access the storage/backup root. They may be removed only during an explicit
offline exclusive maintenance window after all relevant services are stopped,
the active manifest and checkpoint are validated, recoverable quarantine state
is absent, exact candidate paths are reviewed, and a separate backup/retention
decision has been recorded. The online deletion command intentionally provides
no automatic garbage collection for these entries.
