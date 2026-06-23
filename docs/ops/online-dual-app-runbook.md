# Online Trada Apps Runbook

## Public Routes

Current public routes:

- Trada prefix redirect: `https://111.231.23.215/Trada/`
- Shared login: `https://111.231.23.215/Trada/login`
- PassAuth: `https://111.231.23.215/Trada/passauth/`
- Account center: `https://111.231.23.215/Trada/account-center`
- FormDesk: `https://111.231.23.215/Trada/formdesk/`
- Stoka: `https://111.231.23.215/Trada/stoka/`
- Seal: `https://111.231.23.215/Trada/seal/`
- Reserved for HWSC mini program backend, not Trada: `https://111.231.23.215/hwsc/`
- Separate Cogentia deployment, not Trada: `https://111.231.23.215/cogentia/`

HTTP is kept only for ACME challenge files and redirects all other requests to HTTPS.

The current public API contract uses module prefixes:

```text
/Trada/passauth/api/*
/Trada/formdesk/api/*
/Trada/stoka/api/*
/Trada/seal/api/*
```

Root `/api/*` is retired and must not be used as a compatibility entry point,
new module entry point, or new platform API path. Legacy root-level Trada routes
such as `/login`, `/formdesk/`, `/stoka/`, `/seal/`, and `/passauth/api/*` are
not the current shared-server deployment contract.

`/hwsc/api/*` is reserved for the HWSC WeChat mini-program backend and proxies to
`127.0.0.1:3101`. Trada services, new Trada modules, and Nginx cleanups must not
reuse or remove this prefix or port.

`/cogentia/api/*` belongs to the separate Cogentia retail business OS deployment
and proxies through the Cogentia frontend container on `127.0.0.1:18080`.
It is not a Trada module and does not use PassAuth.

## Verification

```bash
curl -sS -o /tmp/verify-trada.html -w 'trada:%{http_code}\n' https://111.231.23.215/Trada/
curl -sS -o /tmp/verify-login.html -w 'login:%{http_code}\n' https://111.231.23.215/Trada/login
curl -sS -o /tmp/verify-passauth.html -w 'passauth:%{http_code}\n' https://111.231.23.215/Trada/passauth/
curl -sS -o /tmp/verify-account-center.html -w 'account_center:%{http_code}\n' https://111.231.23.215/Trada/account-center
curl -sS -o /tmp/verify-formdesk.html -w 'formdesk:%{http_code}\n' https://111.231.23.215/Trada/formdesk/
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' https://111.231.23.215/Trada/stoka/
curl -sS -o /tmp/verify-seal.html -w 'seal:%{http_code}\n' https://111.231.23.215/Trada/seal/
curl -sS -o /tmp/verify-passauth-me.json -w 'passauth_me:%{http_code}\n' https://111.231.23.215/Trada/passauth/api/auth/me
curl -sS -o /tmp/verify-formdesk-bootstrap.json -w 'formdesk_api:%{http_code}\n' https://111.231.23.215/Trada/formdesk/api/bootstrap
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' https://111.231.23.215/Trada/stoka/api/health
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' https://111.231.23.215/Trada/stoka/api/me
curl -sS -o /tmp/verify-seal-bootstrap.json -w 'seal_api:%{http_code}\n' https://111.231.23.215/Trada/seal/api/bootstrap
curl -sS -o /tmp/verify-hwsc-health.json -w 'hwsc_health:%{http_code}\n' https://111.231.23.215/hwsc/health
curl -sS -o /tmp/verify-cogentia-health.json -w 'cogentia_health:%{http_code}\n' https://111.231.23.215/cogentia/health
curl -sS -o /tmp/verify-root-api.json -w 'root_api:%{http_code}\n' https://111.231.23.215/api/bootstrap
```

Expected status codes:

```text
trada:200
login:200
passauth:200
account_center:200
formdesk:200
stoka:200
seal:200
passauth_me:200
formdesk_api:401
stoka_health:200
stoka_me:401
seal_api:401
hwsc_health:200
cogentia_health:200
root_api:404
```

Static asset headers should keep hashed Vite assets cacheable while app shells stay fresh:

```bash
formdesk_asset="$(curl -sS https://111.231.23.215/Trada/formdesk/ | grep -oE '(src|href)="\./assets/[^"]+' | head -n 1 | sed -E 's/^(src|href)="\.//; s#^#/Trada/formdesk#')"
stoka_asset="$(curl -sS https://111.231.23.215/Trada/stoka/ | grep -oE '(src|href)="\./assets/[^"]+' | head -n 1 | sed -E 's/^(src|href)="\.//; s#^#/Trada/stoka#')"
seal_asset="$(curl -sS https://111.231.23.215/Trada/seal/ | grep -oE '(src|href)="\./assets/[^"]+' | head -n 1 | sed -E 's/^(src|href)="\.//; s#^#/Trada/seal#')"

curl -sSI "https://111.231.23.215${formdesk_asset}" | sed -n '1,20p'
curl -sSI https://111.231.23.215/Trada/formdesk/ | sed -n '1,20p'
curl -sSI "https://111.231.23.215${stoka_asset}" | sed -n '1,20p'
curl -sSI https://111.231.23.215/Trada/stoka/ | sed -n '1,20p'
curl -sSI "https://111.231.23.215${seal_asset}" | sed -n '1,20p'
curl -sSI https://111.231.23.215/Trada/seal/ | sed -n '1,20p'
curl -sSI -H 'Accept-Encoding: gzip' "https://111.231.23.215${formdesk_asset}" | sed -n '1,20p'
```

Expected headers:

```text
/Trada/formdesk/assets/...: Cache-Control: public, max-age=31536000, immutable
/Trada/formdesk/: Cache-Control: no-cache
/Trada/stoka/assets/...: Cache-Control: public, max-age=31536000, immutable
/Trada/stoka/: Cache-Control: no-cache
/Trada/seal/assets/...: Cache-Control: public, max-age=31536000, immutable
/Trada/seal/: Cache-Control: no-cache
gzip request: Content-Encoding: gzip
```

## Services

- Shared workspace root: full Trada repo checkout, for example `/opt/trada`.
- PassAuth systemd service: `passauth`
- PassAuth production command: run compiled Node output with `npm --workspace ./backend/apps/platform run start` after `npm --workspace ./backend/apps/platform run build`; production systemd should not run `tsx`.
- FormDesk systemd service: `formdesk`
- FormDesk production command: from the shared workspace root, run compiled Node output with `npm --workspace ./backend/apps/formdesk run start` after `npm --workspace ./backend/apps/formdesk run build`; production systemd should not run `tsx`.
- Stoka compose root: full Trada repo checkout, for example `/opt/trada`; the compose file lives at `backend/apps/stoka/docker-compose.yml` and builds with repo-root context so it can access the root lockfile, `packages/shared`, `frontend/packages/ui`, and the split Stoka workspaces.
- Stoka compose command: from `backend/apps/stoka`, run `sudo docker compose --env-file .env up -d --build`; from repo root, run `sudo docker compose -f backend/apps/stoka/docker-compose.yml --env-file backend/apps/stoka/.env up -d --build`.
- Stoka app port: `STOKA_PORT`, default `3000`. If this changes, update the Nginx Stoka proxy targets and PassAuth `STOKA_INTERNAL_BASE_URL` together.
- Seal systemd service: `seal`
- Seal production command: from the shared workspace root, run compiled Node output with `npm --workspace ./backend/apps/seal run start` after `npm --workspace ./backend/apps/seal run build`; production systemd should not run `tsx`.
- Seal app port: `8792`. If this changes, update the Nginx Seal proxy target and PassAuth `SEAL_INTERNAL_BASE_URL` together.
- Reserved non-Trada service: HWSC mini program backend, systemd `hwsc`, code root `/opt/hwsc/current`, data root `/var/lib/hwsc`, env file `/etc/hwsc/hwsc.env`, loopback port `127.0.0.1:3101`, public prefix `/hwsc/api/`. Do not change this from Trada deployments.
- Separate non-Trada service: Cogentia retail business OS, Docker Compose root `/opt/cogentia/current`, compose project `cogentia-staging`, env file `/opt/cogentia/current/.env`, Docker volume `cogentia-staging_sqlite-data`, loopback frontend port `127.0.0.1:18080`, internal backend port `8787`, public prefix `/cogentia/` and `/cogentia/api/`. Do not reuse its prefix or port from Trada deployments.
- Nginx site config: `/etc/nginx/sites-available/formdesk`
- Tracked Nginx template: `docs/ops/nginx-trada-dual-app.conf`
- Local env examples: `frontend/apps/platform/.env.example`, `frontend/apps/formdesk/.env.example`, `frontend/apps/stoka/.env.example`, `backend/apps/platform/.env.example`, `backend/apps/formdesk/.env.example`, `backend/apps/stoka/.env.example`, `backend/apps/seal/.env.example`

## HTTPS

- Public Trada traffic should use `https://111.231.23.215/Trada/`.
- HTTP remains available only for redirects and ACME challenge files served from `/var/www/letsencrypt`.
- The current server uses a Let's Encrypt IP address certificate for `111.231.23.215`.
- IP address certificates are short-lived certificates, so automatic renewal must stay enabled. Certbot should renew with `--preferred-profile shortlived --webroot --webroot-path /var/www/letsencrypt --ip-address 111.231.23.215` and reload Nginx from the deploy hook after successful renewal.
- Certbot stores the active certificate at `/etc/letsencrypt/live/111.231.23.215/fullchain.pem` and key at `/etc/letsencrypt/live/111.231.23.215/privkey.pem`; do not copy certificate private keys into the repository.
- Server-local HTTPS verification can bypass cloud edge routing while still checking Nginx and certificate trust:

```bash
curl -sS --resolve 111.231.23.215:443:127.0.0.1 -o /tmp/verify-https-trada.html -w 'https_trada:%{http_code} verify:%{ssl_verify_result}\n' https://111.231.23.215/Trada/
```

Verify from an external client:

```bash
curl -sS -o /tmp/verify-https-trada.html -w 'https_trada:%{http_code} verify:%{ssl_verify_result}\n' https://111.231.23.215/Trada/
```

Keep secret values in `.private/ops/` locally and in deployed server env files such as `/etc/passauth/passauth.env`, `/etc/formdesk/auth-bridge.env`, `/etc/seal/auth-bridge.env`, and `/opt/trada/backend/apps/stoka/.env`. Do not commit them.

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
