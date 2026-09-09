# Repo Hygiene Checklist

## 1. Summary

The repository already ignores most dependency, build, local data, private, log, and OS-artifact paths. A1 tightened the baseline by making `.env.production` ignored again and adding explicit SQLite WAL/SHM patterns.

No sensitive file contents were opened or printed. Historical tracked `.env.production` paths were removed from the current git index only; local files must not be deleted.

## 2. High-risk Paths Found

| Path pattern | Exists? | Git-tracked? | Risk | Recommended action |
|---|---:|---:|---|---|
| `node_modules/` | not audited deeply | no path found tracked | Dependency folders should never be committed. | Keep ignored. |
| `dist/`, `dist-server/`, `build/`, `coverage/` | yes: app/package build output dirs exist | yes: `trada/foundation/shared/dist/` only | Generated artifacts can become stale or noisy. `trada/foundation/shared/dist/` appears intentionally tracked because package exports point to `dist`. | Do not remove automatically. Revisit package export strategy before untracking `trada/foundation/shared/dist/`. |
| `.env` | not found by path scan | no | Local secrets/config. | Keep ignored. |
| `.env.*` | yes: split app `.env.example` paths and possible local `.env.production` paths | yes: `.env.example` templates only in the current index | `.env.production` may contain real production values; `.env.example` is intended template material. | Keep `.env.production` ignored and untracked. Rotate credentials if any real secret was ever tracked. |
| `.private/` | yes | no | Local ops secrets and private keys. | Keep ignored; never commit. |
| `.codex-local/` | yes | no | Local Codex/session artifacts. | Keep ignored; never commit. |
| `.playwright-cli/` | yes | no | Browser verification logs and artifacts. | Keep ignored; never commit. |
| `output/`, `outputs/`, `tmp/` | yes | no | Generated artifacts and temporary files. | Keep ignored; never commit. |
| `*.sqlite`, `*.sqlite-shm`, `*.sqlite-wal`, `*.db` | yes: local SQLite files in app data dirs | no | Local app data and possible production data. | Keep ignored; never commit or delete automatically. |
| `*.pem`, `*.key`, `*.crt`, `*.p12` | yes: private key path under `.private/` | no | Private credentials/certificates. | Keep ignored; never commit. |
| `*.log` | yes under `.playwright-cli/` | no | Local logs can include sensitive request or browser data. | Keep ignored; never commit. |
| `.DS_Store` | yes | no | OS metadata noise. | Keep ignored. |

Historical risky paths removed from the current git index:

```txt
apps/formdesk/.env.production
apps/platform/.env.production
apps/stoka/.env.production
```

Tracked intentionally preserved/template paths:

```txt
frontend/apps/formdesk/.env.example
frontend/apps/platform/.env.example
frontend/apps/stoka/.env.example
backend/apps/formdesk/.env.example
backend/apps/platform/.env.example
backend/apps/stoka/.env.example
trada/foundation/shared/dist/moduleAccess.d.ts
trada/foundation/shared/dist/moduleAccess.js
trada/foundation/shared/dist/runtimeTopology.d.ts
trada/foundation/shared/dist/runtimeTopology.js
```

## 3. `.gitignore` Status

- Added patterns: `*.sqlite-shm`, `*.sqlite-wal`, `*.sqlite3-shm`, `*.sqlite3-wal`.
- Removed high-risk exception: `!.env.production`.
- Already present: `node_modules/`, `dist/`, `dist-server/`, `build/`, `coverage/`, `tmp/`, `output/`, `outputs/`, `.playwright-cli/`, `.env`, `.env.*`, `!.env.example`, `*.sqlite`, `*.sqlite3`, `*.db`, `*.db-shm`, `*.db-wal`, `/data/`, `apps/*/data/`, `backups/`, `uploads/`, `*.pem`, `*.key`, `*.p12`, `*.crt`, `.codex-local/`, `.private/`, `.DS_Store`.
- Intentionally preserved: `!.env.example`, `!trada/foundation/shared/dist/`, and `!trada/foundation/shared/dist/**`.

## 4. Recommended Manual Cleanup Commands

Do not execute these automatically. They are historical commands for removing old tracked production env files from the index only. Do not delete local files.

```bash
git rm --cached apps/formdesk/.env.production
git rm --cached apps/platform/.env.production
git rm --cached apps/stoka/.env.production
```

If the package export strategy changes and generated shared output no longer needs to be tracked, review and then run:

```bash
git rm -r --cached trada/foundation/shared/dist
```

## Phase A5.1 - Repo Hygiene False Positive Fix

`coverage/` was changed from a global unrooted ignore rule to generated-output-specific rules:

```gitignore
/coverage/
apps/*/coverage/
frontend/apps/*/coverage/
frontend/packages/*/coverage/
backend/apps/*/coverage/
packages/*/coverage/
```

This keeps root/app/package coverage reports ignored without hiding tracked source modules such as `backend/apps/stoka/server/modules/coverage/`.

Validation:

- `git ls-files -ci --exclude-standard`: should not report generated coverage or local production env files in the current index.
- `npm run check:boundaries`: passed.
- `node --check trada/tooling/scripts/check-boundaries.mjs`: passed.
- `git diff --check`: passed.

## 5. Secret Rotation Warning

The tracked `.env.production` paths are a secret-leak risk even if the current contents are placeholders. If any real password, token, private key, production database URL, or session secret was ever committed there, rotate the affected credentials and audit deployment history.

## 6. Pre-commit Checklist

- [ ] No tracked `.env.production`
- [ ] No `.private/`
- [ ] No database files
- [ ] No generated output folders
- [ ] No dependency folders
- [ ] No private keys or certificates
