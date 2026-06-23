# PassAuth Deployment

PassAuth is the shared account authority for Trada. It owns shared usernames, password hashes, account status, sessions, module grants, and platform audit entries only. FormDesk, Stoka, and Seal keep their own business profiles, permissions, data, assets, and audit logs.

## Server Layout

- Workspace root: `/opt/trada`
- PassAuth API workspace: `/opt/trada/backend/apps/platform`
- PassAuth web workspace: `/opt/trada/frontend/apps/platform`
- PassAuth systemd service: `passauth`
- PassAuth static shell: `/var/www/passauth`
- Trada prefix redirect shell: `/var/www/trada-selector/current`
- PassAuth SQLite: `/var/lib/passauth/passauth.sqlite`
- PassAuth env file: `/etc/passauth/passauth.env`
- Nginx site: `/etc/nginx/sites-available/formdesk`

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

These module-prefixed API routes are the current deployment contract. Root `/api/*`
is retired and is not present in the Nginx template; do not use it for PassAuth,
FormDesk, Stoka, compatibility routing, or future module APIs. Legacy root-level
Trada routes such as `/login`, `/formdesk/`, `/stoka/`, `/seal/`, and
`/passauth/api/*` are also not public Trada routes on the shared server.

`/hwsc/` and `/hwsc/api/*` are reserved for the HWSC WeChat mini-program backend,
which runs outside Trada from `/opt/hwsc/current` on `127.0.0.1:3101`. PassAuth,
FormDesk, Stoka, Seal, future Trada modules, and Nginx deployment cleanups must not
reuse, remove, or retarget this prefix or port.

`/internal/passauth/*`, `/internal/platform/*`, and module-internal admin routes are not public app routes. In production, Nginx may expose a restricted `/internal/passauth/` proxy for Docker bridge clients only, so containerized Stoka can reach PassAuth while public clients are denied. PassAuth uses `/internal/passauth/*` for module-access checks only; FormDesk/Stoka business permissions remain managed inside their own apps.

## Required Env

PassAuth:

```env
NODE_ENV=production
HOST=127.0.0.1
PORT=5176
PLATFORM_SQLITE_PATH=/var/lib/passauth/passauth.sqlite
PLATFORM_SESSION_SECRET=<long-random-secret>
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_SESSION_COOKIE_NAME=passauth_session
PLATFORM_SESSION_COOKIE_PATH=/
PLATFORM_SESSION_COOKIE_SECURE=false
PLATFORM_INITIAL_ADMIN_USERNAME=admin
PLATFORM_INITIAL_ADMIN_PASSWORD=<set-only-for-first-admin-bootstrap>
```

Keep backend session cookie paths as internal `/` when Nginx strips public
`/Trada/...` prefixes before proxying. The public browser cookie scope is narrowed
by `proxy_cookie_path` in `docs/ops/nginx-trada-dual-app.conf`.

After the first admin account exists, remove both `PLATFORM_INITIAL_ADMIN_USERNAME` and
`PLATFORM_INITIAL_ADMIN_PASSWORD` from `/etc/passauth/passauth.env`, then restart
`passauth`. Keeping only one of these bootstrap variables set is invalid in production.

FormDesk:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=bridge
PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176/internal/passauth
PLATFORM_SESSION_COOKIE_NAME=passauth_session
```

Stoka:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=bridge
PLATFORM_AUTH_VERIFY_URL=http://host.docker.internal/internal/passauth
PLATFORM_SESSION_COOKIE_NAME=passauth_session
```

Seal:

```env
TRADA_INTERNAL_TOKEN=<same-internal-token>
PLATFORM_AUTH_MODE=required
PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176
PLATFORM_SESSION_COOKIE_NAME=passauth_session
SQLITE_PATH=/var/lib/seal/seal.sqlite
SEAL_STORAGE_DIR=/var/lib/seal/files
LIBREOFFICE_BIN=/usr/bin/soffice
```

Use `required` mode only after the migration has been applied and verified.

## Backup Commands

```bash
sudo install -d -o ubuntu -g ubuntu /var/backups/trada
sudo sqlite3 /var/lib/formdesk/formdesk.sqlite ".backup '/var/backups/trada/formdesk-$(date +%Y%m%d-%H%M%S).sqlite'"
sudo sqlite3 /var/lib/passauth/passauth.sqlite ".backup '/var/backups/trada/passauth-$(date +%Y%m%d-%H%M%S).sqlite'"
cd /opt/trada/backend/apps/stoka
sudo docker compose --env-file .env exec -T postgres pg_dump -U stoka -d stoka > "/var/backups/trada/stoka-$(date +%Y%m%d-%H%M%S).sql"
```

## Deployment Sequence

1. Upload the full Trada workspace to `/opt/trada`, excluding local private files, runtime data, build output, and `node_modules`.
2. Run `npm ci` at `/opt/trada`.
3. Build shared code and apps:

```bash
npm --workspace ./packages/shared run build
npm --workspace ./backend/apps/formdesk run build
npm --workspace ./frontend/apps/formdesk run build
npm --workspace ./backend/apps/seal run build
npm --workspace ./frontend/apps/seal run build
npm --workspace ./backend/apps/platform run build
VITE_API_BASE_PATH=/Trada/passauth/api npm --workspace ./frontend/apps/platform run build
```

4. Copy static shells:

```bash
sudo rsync -a --delete /opt/trada/frontend/apps/formdesk/dist/ /var/www/formdesk/
sudo rsync -a --delete /opt/trada/frontend/apps/platform/dist/ /var/www/passauth/
sudo rsync -a --delete /opt/trada/frontend/apps/platform/static/ /var/www/trada-selector/current/
sudo rsync -a --delete /opt/trada/frontend/apps/seal/dist/ /var/www/seal/
```

5. Install/update systemd units for `passauth`, `formdesk`, and `seal`.
6. Start PassAuth, restart FormDesk and Seal, rebuild/restart Stoka compose.
7. Copy `docs/ops/nginx-trada-dual-app.conf` to `/etc/nginx/sites-available/formdesk`, run `sudo nginx -t`, then reload Nginx.
8. Verify all public routes and API health checks from `docs/ops/online-dual-app-runbook.md`.

## Migration Gate

Before switching either module to `PLATFORM_AUTH_MODE=required`:

1. Run account migration dry-run.
2. Review `createAccounts`, `linkProfiles`, `passwordConflicts`, and `unlinkedProfiles`.
3. Resolve all password conflicts manually.
4. Confirm FormDesk SQLite backup, Stoka PostgreSQL backup, and PassAuth SQLite backup exist.
5. Apply migration with explicit `确认迁移`.
6. Verify:

```text
PassAuth admin can grant FormDesk access.
PassAuth admin can grant Stoka access.
Disabled shared account cannot open either app.
FormDesk permissions still come from FormDesk.
Stoka roles still come from Stoka.
```

Granting module access in PassAuth is only one gate. A user can open a module only
when the shared account is active, the module grant is enabled, and the target
module has an active local profile linked by the same `auth_user_id`.

## Rollback

```bash
sudo systemctl stop passauth
sudo systemctl restart formdesk
cd /opt/trada/backend/apps/stoka && sudo docker compose --env-file .env up -d
sudo cp /etc/nginx/sites-available/formdesk.bak /etc/nginx/sites-available/formdesk
sudo nginx -t && sudo systemctl reload nginx
```

If data migration has already been applied, restore the FormDesk, Stoka, and PassAuth backups together. Do not restore only one side of the identity mapping.
