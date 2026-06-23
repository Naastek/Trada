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
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/docs/ops/online-dual-app-runbook.md
```

## Public Route Contract

Trada owns only the `/Trada/` prefixed routes on the shared origin:

```text
/Trada/
/Trada/login
/Trada/passauth/
/Trada/account-center
/Trada/formdesk/
/Trada/stoka/
/Trada/seal/
/Trada/passauth/api/*
/Trada/formdesk/api/*
/Trada/stoka/api/*
/Trada/seal/api/*
```

Root `/api/*` is retired and must not be used as a compatibility entry point,
new module entry point, or new platform API path. Legacy root-level Trada routes
such as `/login`, `/formdesk/`, `/stoka/`, `/seal/`, and `/passauth/api/*` are
not the current shared-server deployment contract.

Non-Trada prefixes, loopback ports, service names, deploy roots, certificate
paths, and health checks are maintained only in the shared server information
directory.

## Verification Shape

Load the current public origin from the shared server information directory,
then verify Trada routes with commands shaped like:

```bash
TRADA_PUBLIC_ORIGIN='<read-from-shared-server-info>'

curl -sS -o /tmp/verify-trada.html -w 'trada:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/"
curl -sS -o /tmp/verify-login.html -w 'login:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/login"
curl -sS -o /tmp/verify-passauth.html -w 'passauth:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/passauth/"
curl -sS -o /tmp/verify-account-center.html -w 'account_center:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/account-center"
curl -sS -o /tmp/verify-formdesk.html -w 'formdesk:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/formdesk/"
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/stoka/"
curl -sS -o /tmp/verify-seal.html -w 'seal:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/seal/"
curl -sS -o /tmp/verify-passauth-me.json -w 'passauth_me:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/passauth/api/auth/me"
curl -sS -o /tmp/verify-formdesk-bootstrap.json -w 'formdesk_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/formdesk/api/bootstrap"
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/stoka/api/health"
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/stoka/api/me"
curl -sS -o /tmp/verify-seal-bootstrap.json -w 'seal_api:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/Trada/seal/api/bootstrap"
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
passauth_me:200
formdesk_api:401
stoka_health:200
stoka_me:401
seal_api:401
```

## Deployment Notes

Keep secret values and server-specific config in the shared server information
directory locally and in deployed server env files on the host. Do not commit
SSH details, production env values, certificate paths, deploy roots, or non-Trada
project resource reservations.

`scripts/ops/deploy-production.sh` loads its Trada-specific deployment settings
from:

```text
/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/trada-deploy.env
```

PassAuth should initially run with module auth in `bridge` mode for FormDesk and
Stoka. Switch modules to `PLATFORM_AUTH_MODE=required` only after migration
dry-run, backups, apply, and manual login checks have completed.

Stoka UI backups are application-level JSON business-data snapshots. They do not
replace PostgreSQL `pg_dump` / `pg_restore` disaster-recovery backups for the full
database.
