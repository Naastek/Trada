# Richer Production Runbook

Richer is an independent Trada runtime at `/trada/richer/`. It uses a dedicated
Docker Compose project, PostgreSQL identity and volume, attachment root, backup
root, static web root, and loopback port `8795`. These resources may not reuse
Stoka, HWSC, Cogentia, or another Trada App resource.

Before provisioning or deployment, read the repository-external shared-server
source of truth referenced by `AGENTS.md`. Real hostnames, SSH details, absolute
production paths, passwords, and tokens stay there and never enter this repo.

## Required settings

The external deploy environment must define `TRADA_RICHER_WEB_ROOT`,
`TRADA_RICHER_ENV_FILE`, `TRADA_RICHER_STORAGE_DIR`, and
`TRADA_RICHER_BACKUP_DIR` as dedicated absolute paths.

The deploy launcher reads `TRADA_DEPLOY_NGINX_CONFIG` from that same external
server-information directory and copies it over the sanitized repository
template before upload. Before the first Richer release, add the five Richer
locations from `docs/ops/nginx-trada-dual-app.conf` to the external production
config, retaining its real host, certificate, and non-Trada routes. Do not
replace the external file wholesale with the sanitized template. The required
locations are the exact-path redirect, API proxy to loopback port `8795`, the
module and general immutable asset routes, and the no-cache SPA fallback.

The private Richer env file must be mode `0600`, must not be a symlink, and must
define the variables shown in `backend/apps/richer/.env.example`. Provision the
storage and backup roots as private real directories before the first release.
Preflight fails closed on missing directories, symlinks, mismatched paths, or an
identity that does not identify Richer.

## Release and rollback

The standard deployment controller builds a release-scoped Richer image before
mutation, validates Compose and current health, and activates the Trada-only
maintenance gate. On upgrades it stops only the Richer app container, creates a
verified database plus attachment backup, atomically swaps static files, starts
the candidate (which runs Drizzle migrations), and checks loopback plus public
HTTPS health before committing the release pointer.

Failure restores the old static root and image. On a first deployment it stops
the new Richer containers but preserves the PostgreSQL volume. The controller
never uses `docker compose down -v`.

## Backup

```bash
sudo bash backend/apps/richer/scripts/backup-production.sh \
  <richer-env-file> \
  <richer-backup-root>/<backup-id>
```

The custom PostgreSQL dump uses a transactionally consistent snapshot with
`--serializable-deferrable`, stricter than the normal repeatable-read snapshot.
The script verifies it with `pg_restore --list`, archives attachments, compares
SHA-256 inventories before and after archiving, and binds all artifacts into a
private manifest. Existing destinations, links, special files, concurrent
attachment changes, and checksum mismatches fail closed.

## Restore

```bash
sudo env RICHER_RESTORE_CONFIRM='RESTORE_RICHER:<backup-id>' \
  bash backend/apps/richer/scripts/restore-production.sh \
  <richer-env-file> \
  <richer-backup-root>/<backup-id>
```

Restore validates every artifact, creates a verified `pre-restore-*` backup,
stops the app, restores PostgreSQL with `--single-transaction`, validates the
extracted attachments, and only then restarts the app. If a later check fails,
Richer remains stopped and the pre-restore recovery path is printed.

## Verification

```bash
docker compose -p richer --env-file <richer-env-file> \
  -f backend/apps/richer/docker-compose.yml ps
curl -sS -o /dev/null -w 'richer_health:%{http_code}\n' \
  http://127.0.0.1:8795/api/health
curl -sS -o /dev/null -w 'richer_shell:%{http_code}\n' \
  <public-origin>/trada/richer/
curl -sS -o /dev/null -w 'richer_api:%{http_code}\n' \
  <public-origin>/trada/richer/api/health
```

Expected status is `200` for these checks. Authenticated business routes still
require separate PassAuth, App-grant, role, and owner-scope acceptance.
