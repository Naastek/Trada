# ButterCheck first production release

ButterCheck is a PassAuth-protected, memory-only service. Its first production
release must use the full release path because production has no existing
ButterCheck runtime baseline. Later releases may use the scoped `--app
buttercheck` path after the full release proof has recorded that baseline.

## Private configuration

Keep the following value in the private deployment environment; do not copy
server access details into the repository:

```env
TRADA_BUTTERCHECK_WEB_ROOT=/var/www/buttercheck
```

The release controller installs `trada-buttercheck.service` with these runtime
properties:

```text
127.0.0.1:8798
NODE_ENV=production
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
PLATFORM_SESSION_COOKIE_NAME=passauth_session
BUTTERCHECK_MAX_MEMORY_MIB=256
MemoryMax=1024M
MemorySwapMax=0
LimitCORE=0
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=/tmp
```

The 1 GiB service cap is based on a local representative OCR run that reached
about 768 MiB RSS. The server capacity snapshot taken before this release had
about 1.4 GiB available memory; that is a planning observation, not a durable
guarantee. Do not change host-wide swap settings. Run one representative sample
after release and inspect the service peak and restart count before granting
normal users access.

ButterCheck has no SQLite/Postgres database, upload directory, or durable
application files. Full release still backs up every existing stateful Trada
application. ButterCheck app-release backup evidence is intentionally empty and
must never attempt to discover or copy a ButterCheck database.

## Nginx gate

Merge the ButterCheck locations from `docs/ops/nginx-trada-dual-app.conf` into
the private live config without replacing other projects' locations. The API
location must retain:

```nginx
client_max_body_size 52m;
proxy_request_buffering off;
proxy_buffering off;
proxy_read_timeout 180s;
proxy_send_timeout 180s;
```

The two buffering directives are part of the memory-only contract. Removing
either can cause Nginx to write request or response bodies to temporary files.
Run `nginx -t` before reload.

## Release sequence

1. Confirm the exact full commit and ensure the private Nginx config and
   `TRADA_BUTTERCHECK_WEB_ROOT` are ready.
2. If the release includes changed deployment tooling, publish that same commit
   through the tools-only phase first, then invoke the full release for the same
   immutable SHA as required by the scoped-release runbook.
3. Run the formal full release entrypoint:

   ```bash
   npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
   ```

4. The controller accepts a missing `trada-buttercheck.service` only for this
   first installation. An existing but inactive service is a drift condition
   and stops the release. It stages the frontend and unit, verifies the unit,
   enables and starts it, and checks loopback and public routes.
5. Keep new and ordinary accounts ungranted during release proof. After the
   checks below pass, grant only the explicitly selected PassAuth accounts.

## Live proof

Verify all of the following before granting access:

```bash
systemctl is-enabled trada-buttercheck.service
systemctl is-active trada-buttercheck.service
systemctl show trada-buttercheck.service -p MemoryCurrent -p MemoryPeak -p NRestarts
curl --fail --silent --show-error http://127.0.0.1:8798/api/health
curl --fail --silent --show-error https://<public-origin>/trada/buttercheck/
curl --silent --show-error --output /dev/null --write-out '%{http_code}\n' \
  https://<public-origin>/trada/buttercheck/api/bootstrap
```

The unauthenticated bootstrap probe must return `401`. With a selected granted
account, run one representative document through the UI, confirm the result,
then check `MemoryPeak`, `NRestarts`, and the service journal for OOM or core
dump messages. Confirm no business file appears under the release root, web
root, or an application-owned upload/data directory.

## Rollback

Before the release commit point, controller rollback restores the previous
ButterCheck unit and static root. On first installation, where neither existed,
rollback disables and removes the new unit and removes the new static root.
Stateful application backups remain governed by the full release rollback.

After the release commit point, do not delete the live unit or static root by
hand. Prepare a new immutable release or use the documented interrupted-release
recovery procedure, preserving the release state file and evidence. Revoking
the ButterCheck module grant is the immediate fail-closed user-access control;
it does not replace runtime recovery.
