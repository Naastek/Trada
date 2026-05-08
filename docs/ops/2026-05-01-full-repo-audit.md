# 2026-05-01 Full Repo Audit

## Scope

- Local repo: `/Users/junyu/DevProjects/Trada`
- Apps reviewed: FormDesk, Stoka, platform selector, shared docs/ops files
- Online host: `https://111.231.23.215/`
- HTTPS note: as of 2026-05-08, public HTTP redirects to HTTPS except ACME challenge files.

## Fixed

1. Stoka backup import/restore validation
   - Rejects malformed JSON, unsupported schema versions, unknown tables, missing expected tables, non-object rows, and unsafe column names.
   - Quotes validated identifiers before restore insert statements.
   - Returns `404` for missing backup IDs before creating a pre-restore backup.
   - Stores checksum for the normalized imported file body that is actually written to disk.

2. Stoka dependency vulnerability and lock consistency
   - Upgraded `drizzle-orm` to `0.45.2`.
   - Moved `drizzle-kit` to dev dependencies and upgraded it to `0.31.10`.
   - Regenerated the Stoka app lock with npm 11.12-compatible optional dependency entries so Docker `npm ci` passes.

3. Operational reproducibility
   - Added `apps/formdesk/.env.example`.
   - Added `apps/stoka/.env.example`.
   - Added tracked Nginx template `docs/ops/nginx-trada-dual-app.conf`.
   - Updated the online runbook to point to env examples and the tracked Nginx template.

4. FormDesk network binding
   - Changed the default API bind host from `0.0.0.0` to `127.0.0.1`.
   - Kept `HOST=0.0.0.0` available for explicit local/LAN use.

5. Legacy plan clarity
   - Marked the copied FormDesk-local unified auth plan as an archived source copy and pointed current execution to the project-level plan.

## Verification

Local:

```bash
npm run lint
npm run test
npm run build
STOKA_POSTGRES_PASSWORD=localcheck STOKA_SESSION_SECRET=localcheck-session STOKA_INITIAL_ADMIN_PASSWORD=Localcheck123 docker compose -f apps/stoka/docker-compose.yml config
npm audit --omit=dev --workspaces --json
```

Results:

- Lint passed.
- FormDesk tests: 8 files, 95 tests passed.
- Stoka tests: 15 files, 68 tests passed.
- Build passed for both apps.
- Stoka Compose config keeps app bound to `127.0.0.1:${STOKA_PORT:-3000}` and does not publish PostgreSQL.
- Production dependency audit: 0 vulnerabilities.

Online after deploy:

```text
root:200
formdesk:200
stoka:200
formdesk_api:401
stoka_health:200
stoka_me:200
```

Server status:

- FormDesk systemd service: active.
- FormDesk listens on `127.0.0.1:8791`.
- Stoka app container: running.
- Stoka PostgreSQL container: healthy.
- Stoka app listens through Docker proxy on `127.0.0.1:3000`.
- Stoka runtime image install reported 0 production vulnerabilities during Docker build.

## Remaining Risks

1. `npm audit --workspaces` still reports 4 moderate dev-only vulnerabilities through `drizzle-kit -> @esbuild-kit -> esbuild <=0.24.2`.
   - `npm audit fix --force` proposes a breaking/undesirable Drizzle Kit version change.
   - Production audit is clean, so this is left as dev-tooling risk.

2. The repo has no baseline commit yet, so all project files are currently untracked.
   - This makes normal diff review harder until the first commit is created.

3. HTTPS was enabled after this audit.
   - As of 2026-05-08, the public IP has a Let's Encrypt IP certificate and HTTP redirects to HTTPS except ACME challenge files.
   - Secure cookie and HTTPS hardening headers can now be handled as a separate follow-up.

4. Some historical docs still mention old source roots such as `Trada-pre`.
   - These are migration/history records, not active runtime configuration.

5. Runtime images still carry some build/runtime tooling because the servers execute TypeScript with `tsx`.
   - This is acceptable for the current deployment, but compiling server code to JS would reduce production dependency surface later.
