# Online Dual App Runbook

## Public Routes

Current public fallback routes on port 80:

- Selector: `http://111.231.23.215/`
- Shared login: `http://111.231.23.215/login`
- PassAuth: `http://111.231.23.215/passauth/`
- Account center: `http://111.231.23.215/account-center`
- FormDesk: `http://111.231.23.215/formdesk/`
- Stoka: `http://111.231.23.215/stoka/`

HTTPS is configured on the VM at `https://111.231.23.215/`. Public clients can
use it only after the cloud edge/security group allows inbound TCP 443. Until
that is verified, keep HTTP serving the app instead of forcing a redirect.

The current public API contract uses module prefixes:

```text
/passauth/api/*
/formdesk/api/*
/stoka/api/*
```

Root `/api/*` is a FormDesk compatibility route only. Do not use it for new modules
or new platform APIs.

## Verification

```bash
curl -sS -o /tmp/verify-root.html -w 'root:%{http_code}\n' http://111.231.23.215/
curl -sS -o /tmp/verify-login.html -w 'login:%{http_code}\n' http://111.231.23.215/login
curl -sS -o /tmp/verify-passauth.html -w 'passauth:%{http_code}\n' http://111.231.23.215/passauth/
curl -sS -o /tmp/verify-account-center.html -w 'account_center:%{http_code}\n' http://111.231.23.215/account-center
curl -sS -o /tmp/verify-formdesk.html -w 'formdesk:%{http_code}\n' http://111.231.23.215/formdesk/
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' http://111.231.23.215/stoka/
curl -sS -o /tmp/verify-passauth-me.json -w 'passauth_me:%{http_code}\n' http://111.231.23.215/passauth/api/auth/me
curl -sS -o /tmp/verify-formdesk-bootstrap.json -w 'formdesk_api:%{http_code}\n' http://111.231.23.215/formdesk/api/bootstrap
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' http://111.231.23.215/stoka/api/health
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' http://111.231.23.215/stoka/api/me
```

Expected status codes:

```text
root:200
login:200
passauth:200
account_center:200
formdesk:200
stoka:200
passauth_me:200
formdesk_api:401
stoka_health:200
stoka_me:401
```

Static asset headers should keep hashed Vite assets cacheable while app shells stay fresh:

```bash
formdesk_asset="$(curl -sS http://111.231.23.215/formdesk/ | grep -oE '(src|href)="\./assets/[^"]+' | head -n 1 | sed -E 's/^(src|href)="\.//; s#^#/formdesk#')"
stoka_asset="$(curl -sS http://111.231.23.215/stoka/ | grep -oE '(src|href)="\./assets/[^"]+' | head -n 1 | sed -E 's/^(src|href)="\.//; s#^#/stoka#')"

curl -sSI "http://111.231.23.215${formdesk_asset}" | sed -n '1,20p'
curl -sSI http://111.231.23.215/formdesk/ | sed -n '1,20p'
curl -sSI "http://111.231.23.215${stoka_asset}" | sed -n '1,20p'
curl -sSI http://111.231.23.215/stoka/ | sed -n '1,20p'
curl -sSI -H 'Accept-Encoding: gzip' "http://111.231.23.215${formdesk_asset}" | sed -n '1,20p'
```

Expected headers:

```text
/formdesk/assets/...: Cache-Control: public, max-age=31536000, immutable
/formdesk/: Cache-Control: no-cache
/stoka/assets/...: Cache-Control: public, max-age=31536000, immutable
/stoka/: Cache-Control: no-cache
gzip request: Content-Encoding: gzip
```

## Services

- Shared workspace root: full Trada repo checkout, for example `/opt/trada`.
- PassAuth systemd service: `passauth`
- PassAuth production command: run compiled Node output with `npm --workspace ./apps/platform run start:server` after `npm --workspace ./apps/platform run build`; production systemd should not run `tsx`.
- FormDesk systemd service: `formdesk`
- FormDesk production command: from the shared workspace root, run compiled Node output with `npm --workspace ./apps/formdesk run start:server` after `npm --workspace ./apps/formdesk run build`; production systemd should not run `tsx`.
- Stoka compose root: full Trada repo checkout, for example `/opt/trada`; the compose file lives at `apps/stoka/docker-compose.yml` and builds with repo-root context so it can access the root lockfile and `packages/shared`.
- Stoka compose command: from `apps/stoka`, run `sudo docker compose --env-file .env up -d --build`; from repo root, run `sudo docker compose -f apps/stoka/docker-compose.yml --env-file apps/stoka/.env up -d --build`.
- Stoka app port: `STOKA_PORT`, default `3000`. If this changes, update the Nginx Stoka proxy targets and PassAuth `STOKA_INTERNAL_BASE_URL` together.
- Nginx site config: `/etc/nginx/sites-available/formdesk`
- Tracked Nginx template: `docs/ops/nginx-trada-dual-app.conf`
- Local env examples: `apps/formdesk/.env.example`, `apps/stoka/.env.example`

## HTTPS

- Public traffic should move to `https://111.231.23.215/` after inbound TCP 443 is open and externally verified.
- HTTP currently remains available as a fallback, with ACME challenge files served from `/var/www/letsencrypt`.
- The current server uses a Let's Encrypt IP address certificate for `111.231.23.215`.
- IP address certificates are short-lived certificates, so automatic renewal must stay enabled. Certbot should renew with `--preferred-profile shortlived --webroot --webroot-path /var/www/letsencrypt --ip-address 111.231.23.215` and reload Nginx from the deploy hook after successful renewal.
- Certbot stores the active certificate at `/etc/letsencrypt/live/111.231.23.215/fullchain.pem` and key at `/etc/letsencrypt/live/111.231.23.215/privkey.pem`; do not copy certificate private keys into the repository.
- Server-local HTTPS verification can bypass cloud edge routing while still checking Nginx and certificate trust:

```bash
curl -sS --resolve 111.231.23.215:443:127.0.0.1 -o /tmp/verify-https-root.html -w 'https_root:%{http_code} verify:%{ssl_verify_result}\n' https://111.231.23.215/
```

After the cloud edge/security group allows inbound TCP 443, verify from an external client:

```bash
curl -sS -o /tmp/verify-https-root.html -w 'https_root:%{http_code} verify:%{ssl_verify_result}\n' https://111.231.23.215/
```

Keep secret values in `.private/ops/` locally and in deployed server env files such as `/etc/passauth/passauth.env`, `/etc/formdesk/auth-bridge.env`, and `/opt/trada/apps/stoka/.env`. Do not commit them.

PassAuth should initially run with module auth in `bridge` mode for FormDesk and Stoka. Switch modules to `PLATFORM_AUTH_MODE=required` only after migration dry-run, backups, apply, and manual login checks have completed.

Stoka UI backups are application-level JSON business-data snapshots. They do not
replace PostgreSQL `pg_dump` / `pg_restore` disaster-recovery backups for the full
database.

## Nginx Config Deployment

After copying the tracked template into the active site config, test Nginx before reload:

```bash
sudo nginx -t
```

Expected result includes:

```text
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
```

Reload only after the config test succeeds:

```bash
sudo systemctl reload nginx
```
