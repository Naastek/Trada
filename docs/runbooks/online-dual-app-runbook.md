# Online Trada Apps Runbook

Server-specific details for the shared host are not stored in this repository.
Read the shared server information directory before verifying production,
changing Nginx, deploying Trada, or planning a new module:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/
```

The detailed production runbook that used to live here has been moved to:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/docs/runbooks/online-dual-app-runbook.md
```

## Public Route Contract

Trada owns only the `/trada/` prefixed routes on the shared origin:

```text
/trada/                 # app switcher; checks PassAuth session and falls back to login
/trada/login
/trada/passauth/
/trada/account-center
/trada/formdesk/
/trada/stoka/
/trada/seal/
/trada/expenses/
/trada/richer/
/trada/calculator/
/trada/folio/
/trada/buttercheck/
/trada/label/
/trada/passauth/api/*
/trada/formdesk/api/*
/trada/stoka/api/*
/trada/seal/api/*
/trada/expenses/api/*
/trada/richer/api/*
/trada/calculator/api/*
/trada/folio/api/*
/trada/buttercheck/api/*
/trada/label/api/*
```

As verified on 2026-09-29, Label is running with its own service and SQLite templates.
Folio and Label are included in the installed v3 daily backup. Current host
identities and installation receipts belong in the shared server information
directory; this statement does not imply deployment of unrelated local changes.

Root `/api/*` is retired and must not be used as a compatibility entry point,
new module entry point, or new platform API path. Legacy root-level Trada routes
such as `/login`, `/formdesk/`, `/stoka/`, `/seal/`, `/expenses/`, `/richer/`,
`/calculator/`, and `/passauth/api/*` are
not the current shared-server deployment contract.

Retired `/trada/fapiao/*` and `/trada/fapiaorule/*` routes return 404 and never
redirect into Expenses.

Non-Trada prefixes, loopback ports, service names, deploy roots, certificate
paths, and health checks are maintained only in the shared server information
directory.

## Verification Shape

Load the current public origin from the shared server information directory,
then verify Trada routes with commands shaped like:

```bash
TRADA_PUBLIC_ORIGIN='<read-from-shared-server-info>'

curl -sS -o /tmp/verify-trada.html -w 'trada:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/"
curl -sS -o /tmp/verify-login.html -w 'login:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/login"
curl -sS -o /tmp/verify-passauth.html -w 'passauth:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/passauth/"
curl -sS -o /tmp/verify-account-center.html -w 'account_center:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/account-center"
curl -sS -o /tmp/verify-formdesk.html -w 'formdesk:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/formdesk/"
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/"
curl -sS -o /tmp/verify-seal.html -w 'seal:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/seal/"
curl -sS -o /tmp/verify-expenses.html -w 'expenses:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/expenses/"
curl -sS -o /tmp/verify-richer.html -w 'richer:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/richer/"
curl -sS -o /tmp/verify-calculator.html -w 'calculator:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/calculator/"
curl -sS -o /tmp/verify-folio.html -w 'folio:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/folio/"
curl -sS -o /tmp/verify-buttercheck.html -w 'buttercheck:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/buttercheck/"
curl -sS -o /tmp/verify-label.html -w 'label:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/label/"
curl -sS -o /tmp/verify-retired-fapiao.html -w 'fapiao_retired:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/fapiao/"
curl -sS -o /tmp/verify-passauth-me.json -w 'passauth_me:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/passauth/api/auth/me"
curl -sS -o /tmp/verify-formdesk-bootstrap.json -w 'formdesk_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/formdesk/api/bootstrap"
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/api/health"
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/api/me"
curl -sS -o /tmp/verify-seal-bootstrap.json -w 'seal_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/seal/api/bootstrap"
curl -sS -o /tmp/verify-expenses-rules.json -w 'expenses_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/expenses/api/rules"
curl -sS -o /tmp/verify-richer-health.json -w 'richer_health:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/richer/api/health"
curl -sS -o /tmp/verify-calculator-bootstrap.json -w 'calculator_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/calculator/api/bootstrap"
curl -sS -o /tmp/verify-folio-bootstrap.json -w 'folio_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/folio/api/bootstrap"
curl -sS -o /tmp/verify-buttercheck-bootstrap.json -w 'buttercheck_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/buttercheck/api/bootstrap"
curl -sS -o /tmp/verify-label-bootstrap.json -w 'label_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/label/api/bootstrap"
```

Expected status codes for Trada routes:

```text
trada:200
login:200
passauth:200
account_center:200
formdesk:200
stoka:200
seal:200
expenses:200
richer:200
calculator:200
folio:200
buttercheck:200
label:200
fapiao_retired:404
passauth_me:200
formdesk_api:401
stoka_health:200
stoka_me:401
seal_api:401
expenses_api:401
richer_health:200
calculator_api:401
folio_api:401
buttercheck_api:401
label_api:401
```

## Backup Maintenance

Read [backup coverage and retention](../runbooks/backup-maintenance.md) before changing backup tools, reviewing cleanup candidates, or planning recovery. Exact installed hashes, timer and lock details, rollback originals, and the 2026-09-29 completion receipt are maintained in `docs/shared-backup-maintenance.md` under the shared server information directory.

## Deployment Notes

Keep secret values and server-specific config in the shared server information
directory locally and in deployed server env files on the host. Do not commit
SSH details, production env values, certificate paths, deploy roots, or non-Trada
project resource reservations.

`trada/tooling/scripts/ops/deploy-production.sh` loads its Trada-specific deployment settings
from:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/trada-deploy.env
```

Commit、push 和生产部署是独立动作；commit 不会触发或授权生产部署。只有取得明确生产授权后，才可使用唯一正式入口：

```bash
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
```

该 launcher 在读取私有部署环境或发起网络操作前校验传入值与完整当前 `HEAD` 完全一致；发布会归档确认提交、校验 launcher/controller 字节，并在传输前再次校验 `HEAD`。这避免误发布，并使发布版本可复现、可审计。下文的备份、锁、回滚、schema 预检和健康检查仍是必要前提，不能由提交或 CI 成功替代。

`.github/workflows/verify.yml` 仅在推送到 GitHub 后为 PR 执行最小权限的 `verify:affected`（精确 PR base），永不部署生产。须另行在 GitHub 配置分支保护，才会成为强制合并门禁。

`trada/tooling/scripts/ops/deploy-production.sh` requires `TRADA_PUBLIC_ORIGIN` in that private
deployment env. Set it to the HTTPS origin only (for example
`https://example.invalid`, without `/trada`). After the remote deployment and
loopback edge checks finish, the script checks the selector and all seven shells
through this origin with normal TLS validation; it never uses `-k` for public
checks. Certificate, connection, or non-200 responses make deployment fail.

FormDesk, Stoka, Seal, Expenses, Richer, and Calculator use `PLATFORM_AUTH_MODE=required` in the production
steady state. `bridge` is a deliberate migration-only setting: use it only after
dry-run and verified backups, then switch back to `required` after apply and
manual login checks. Production configuration must not silently default to
`bridge` when the variable is missing.

The deployment script waits for every configured local backend, installs Nginx through
a fail-closed backup/test/restore transaction, checks the selector plus every
HTTPS application shell through the local edge, and then repeats those shell
checks through `TRADA_PUBLIC_ORIGIN`. A failed service, edge, certificate, or
public HTTP check makes deployment return nonzero. The broader manual API/login
checks above remain the final acceptance gate.

Before any live mutation, the remote deploy builds the complete release and runs
`verify-forward-compatible-schema.mjs` against the active and candidate source
trees. The gate refuses rewritten or removed Stoka migrations, destructive SQL,
removed SQLite DDL, constraints or unique indexes added to existing tables, and
required columns without defaults. Only forward-compatible additions are
accepted: new tables, non-unique indexes, safe added columns, and constraints or
unique indexes scoped to tables created by the same new migration. This release
gate parses the TypeScript startup schema/migration call graph instead of scanning
arbitrary Repository business methods. It follows lexical helper aliases, only
reachable assignments, constant joins/templates, computed `exec`/`prepare`
members, bound aliases, and `.call`/`.apply` invocation; any new startup SQL that
cannot be resolved safely is rejected. Computed method names, database-method
destructuring, and unresolved helpers that receive a database handle, SQL value,
or callback are treated fail-closed. Destructive `DROP` statements are rejected
regardless of object kind. Removing an existing destructive startup
mutation is allowed, but adding an occurrence is not. Normal request-time DML
outside that startup graph is deliberately out of scope for this deploy gate.
The release policy is intentionally **forward-only**: a failed cutover restores
the old code,
units, web roots, container image, environment, and Nginx while retaining the
additive database schema. It never automatically restores a database while
concurrent writers may exist.

After build/schema preflight and before database backup, deploy opens one bounded
PostgreSQL session named `trada-deploy-<release-id>`. It acquires the legacy Stoka
restore-run advisory lock plus the current restore-maintenance and automatic-
backup locks. The session remains held through backups, service/container
switching, health checks, current-release commit, and any rollback. A live lock,
any `running` restore/backup record, an indeterminate lock session, or a failed
heartbeat aborts before cutover. Deploy does not rewrite a `running` record;
finish it or explicitly reconcile an interrupted job first. The session has a
bounded idle timeout and exits on FIFO EOF, so an interrupted SSH parent cannot
retain locks indefinitely.

While those locks are held, deploy creates a release-bound evidence set under
`.trada-deploy/backups/<release-id>/`. The directory is mode `0700`; the SQLite
artifacts, PostgreSQL dumps, and manifest are mode `0600` from creation.
PassAuth, FormDesk, Seal, Expenses, Calculator, Folio, ButterCheck, and Label
require Node.js `>=22.16.0`, use SQLite's online
backup API, and must pass
`quick_check`, database-identity, size, and SHA-256 verification. The separate
Feishu identity store is copied with the same verification plus its
initialization marker. Stoka and Richer each use a
plain `pg_dump` with a consistent serializable-deferrable snapshot and must pass
the critical-schema/COPY/footer validator. The versioned manifest binds every
artifact and is written atomically; directory entries are synced after rename.
Every SQLite source is opened no-follow and checked as a stable, single-link
regular inode before `DatabaseSync` or any destination directory/file is created.
Symlink or hard-link input therefore fails without external backup side effects.
Backup directories are likewise opened with directory/no-follow flags, checked
for a stable device/inode before and after sync, and permissioned through the
validated descriptor; a directory symlink is never chmodded or written through.
Complete evidence sets are retained on success and rollback for controlled,
offline operator recovery. Define and execute an explicit capacity/retention
policy; the deploy script deliberately does not delete database evidence.

Richer creates a separate verified custom-format PostgreSQL and attachment
backup under its private backup root while its app container is stopped behind
maintenance. The Richer manifest binds the database dump, attachment tar, and
deterministic attachment inventory. Provisioning and guarded restore are covered
by `docs/runbooks/richer-production-runbook.md`.

The current-release symlink is committed while the Stoka locks are still held.
If that atomic commit fails, rollback completes before the locks are released.
If the release is already healthy and committed but lock cleanup reports an
error, deploy returns nonzero and retains rollback/lock evidence without rolling
back the committed release; PostgreSQL's bounded session timeout remains the
last-resort release guard.

Before mutation, Stoka is built directly into a release-scoped candidate image;
the compose stable tag is not changed by the build. Immediately before the first
web-root, unit, environment, or container switch,
deploy derives a temporary Nginx candidate from the captured live config. It
replaces existing `/trada` location bodies and injects an exact, first-regex
`^/trada(?:/|$)` 503 gate into every server that owns Trada routes. This prevents
an earlier generic regex location from bypassing maintenance for any Trada shell,
API, or asset path. The preservation verifier accepts only the fixed safe gate
body and removes it virtually before comparing the complete live tree;
ACME, `/internal/passauth`, and every non-Trada/shared-server location remain
byte-for-byte/structurally preserved. Each maintenance response repeats the edge
security headers because Nginx does not merge `add_header` directives. The gate
stays active while all seven web
roots and APIs switch and while local backend health checks run. Only after the
new stack is internally healthy does one atomic Nginx install expose the final
routes, followed by edge/public checks. The release-scoped Stoka image is promoted
to the compose stable tag only behind this gate; rollback restores the captured
old image ID to that tag, while success removes only the temporary candidate tag.
A rollback re-enables maintenance first if the final config was already exposed,
restores and verifies the complete old stack behind the gate, and restores the old
Nginx config last. If initial or rollback maintenance activation fails, no further
stack mutation is attempted. If any old-stack restore or health check fails, the
`503` gate and release/rollback evidence remain in place and old/final Nginx is not
restored. Thus neither the
forward path nor rollback exposes new UI with old APIs (or old UI with new APIs).

The transport accepts only a plain `host` or `user@host` SSH destination and
absolute remote paths. The rsync destination is remote-shell quoted so spaces,
apostrophes, and leading-hyphen path components are data rather than options or
commands. Its local SSH wrapper is outside the archived payload and is never
uploaded; the remote control script is streamed from that exact archived payload.
Both the launcher and controller must exist in the confirmed commit, and deployment
refuses either working-tree copy when it differs from the archived bytes. An rsync
or controller-SSH error attempts
to remove only its unique release-bound incoming tree while the remote deploy
lock is idle, preserves the original controller exit status, and never races a
release that has already started. Do not place SSH options or shell fragments in
`TRADA_DEPLOY_REMOTE`.

Nginx replacement first creates the backup and inventories the normalized full
root configuration tree, including top-level directives, server order, every
direct parent, complete ancestor chain, and sibling order. It refuses a whole-file
candidate that drops, adds, moves, nests, reorders, swallows, or changes anything
outside existing Trada-managed location bodies (including Trada location headers
and every other project on the shared host). It copies the candidate to a temporary file in the live config
directory and atomically renames it into
place. Candidate copy, existence check, `nginx -t`, or reload failure leaves or
restores the old file; a reload failure also validates and reloads the restored
configuration. Never bypass this transaction with a direct `cp`.

After a healthy release commit, bounded rollback-artifact cleanup accumulates all
failures. Any incomplete cleanup emits an operator warning and returns nonzero;
it never triggers rollback of the already committed healthy release.
Failed-release cleanup also reports candidate and rollback image-removal failures
individually instead of masking them. HUP, INT, and TERM first terminate and wait
for any guarded side-effect child, then run idempotent rollback; interrupted
post-mutation releases retain their rollback evidence for inspection.

Stoka UI backups are application-level JSON business-data snapshots. They do not
replace PostgreSQL `pg_dump` / `pg_restore` disaster-recovery backups for the full
database.
