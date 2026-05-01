# Online Dual App Runbook

## Public Routes

- Selector: `http://111.231.23.215/`
- FormDesk: `http://111.231.23.215/formdesk/`
- Stoka: `http://111.231.23.215/stoka/`

## Verification

```bash
curl -sS -o /tmp/verify-root.html -w 'root:%{http_code}\n' http://111.231.23.215/
curl -sS -o /tmp/verify-formdesk.html -w 'formdesk:%{http_code}\n' http://111.231.23.215/formdesk/
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' http://111.231.23.215/stoka/
curl -sS -o /tmp/verify-formdesk-bootstrap.json -w 'formdesk_api:%{http_code}\n' http://111.231.23.215/formdesk/api/bootstrap
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' http://111.231.23.215/stoka/api/health
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' http://111.231.23.215/stoka/api/me
```

Expected status codes:

```text
root:200
formdesk:200
stoka:200
formdesk_api:401
stoka_health:200
stoka_me:200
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

- FormDesk systemd service: `formdesk`
- FormDesk production command: run compiled Node output with `npm --workspace ./apps/formdesk run start:server` after `npm --workspace ./apps/formdesk run build`; production systemd should not run `tsx`.
- Stoka compose root: full Trada repo checkout, for example `/opt/trada`; the compose file lives at `apps/stoka/docker-compose.yml` and builds with repo-root context so it can access the root lockfile and `packages/shared`.
- Stoka compose command: from `apps/stoka`, run `sudo docker compose --env-file .env up -d --build`; from repo root, run `sudo docker compose -f apps/stoka/docker-compose.yml --env-file apps/stoka/.env up -d --build`.
- Nginx site config: `/etc/nginx/sites-available/formdesk`
- Tracked Nginx template: `docs/ops/nginx-trada-dual-app.conf`
- Local env examples: `apps/formdesk/.env.example`, `apps/stoka/.env.example`

Keep secret values in `.private/ops/` locally and in the deployed Stoka compose env file, for example `/opt/trada/apps/stoka/.env` on the server. Do not commit them.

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
