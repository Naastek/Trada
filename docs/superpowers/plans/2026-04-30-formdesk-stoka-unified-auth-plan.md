# Trada Unified Codex Project And Auth Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `/Users/junyu/DevProjects/Trada` the single Codex project for FormDesk and Stoka, migrate the relevant Codex project/session records to that destination, centralize common online server access context, and then implement shared login while keeping all business data isolated.

**Architecture:** `/Users/junyu/DevProjects/Trada` becomes the only active project root. The repository uses an app-based monorepo layout (`apps/formdesk`, `apps/stoka`, future `apps/platform`) and keeps app business systems separate. Codex local settings and historical session records are backed up, copied into a non-versioned project-local archive, and re-pointed to the new Trada root before source consolidation continues.

**Tech Stack:** Codex local config (`~/.codex/config.toml`, `~/.codex/.codex-global-state.json`, `~/.codex/sessions`, `~/.codex/archived_sessions`), npm workspaces, React, TypeScript, Vite, Express, SQLite for FormDesk business data, PostgreSQL/Drizzle for Stoka business data, future shared auth/session service, Vitest, ESLint.

---

## Canonical Plan Status

This file is the single active plan for the merge.

The previous standalone migration plan has been integrated into this document and removed from `docs/superpowers/plans` to avoid conflicting execution paths. The previous unified-auth requirements are also integrated here and remain binding.

Current destination:

- Unified Codex project root: `/Users/junyu/DevProjects/Trada`
- Existing FormDesk source root: `/Users/junyu/DevProjects/Trada-pre`
- Existing Stoka source root: `/Users/junyu/DevProjects/Stoka`

Observed Codex local state at plan time:

- `~/.codex/config.toml` has trusted project entries for `/Users/junyu/DevProjects/Trada-pre` and `/Users/junyu/DevProjects/Stoka`.
- `~/.codex/.codex-global-state.json` contains saved/project-order roots for `/Users/junyu/DevProjects/Trada-pre`, `/Users/junyu/DevProjects/Stoka`, and `/Users/junyu/DevProjects/Trada`.
- `~/.codex/sessions` and `~/.codex/archived_sessions` contain historical records referencing the old project roots.
- `~/.codex/ambient-suggestions` contains one project-root record for each old project.

## Non-Negotiable Boundaries

- `/Users/junyu/DevProjects/Trada` is the merge destination.
- Do not delete, reset, clean, or rewrite `/Users/junyu/DevProjects/Trada-pre` or `/Users/junyu/DevProjects/Stoka`.
- Do not merge FormDesk and Stoka business data.
- Do not share customers, warehouses, products, permissions, operation logs, backups, signatures, phone numbers, or business roles.
- Share only platform account username, password hash, account status, and login session.
- Server SSH access context is common to this unified project, but plaintext passwords, private keys, tokens, and certificates must not be committed to git.
- Any project-local Codex session archive that may contain secrets must live under a git-ignored private directory.

## Target Repository Layout

```text
/Users/junyu/DevProjects/Trada/
  README.md
  package.json
  package-lock.json
  .gitignore
  .codex-local/                  # local only, git-ignored
    backups/
    session-records/
    project-root-map.json
  .private/                      # local only, git-ignored
    ops/
      server-access.md           # optional local-only SSH/server note
  docs/
    migration/
      2026-04-30-source-status.md
      2026-04-30-codex-settings-migration.md
    ops/
      server-access-template.md  # safe template only, no secrets
    superpowers/
      plans/
        2026-04-30-formdesk-stoka-unified-auth-plan.md
  apps/
    formdesk/
    stoka/
    platform/                    # future shared shell/auth host
  packages/
    shared/
  scripts/
    codex/
    migration/
```

## Secret Handling Rules

Versioned files may contain:

- Host names or IP addresses only if already intended for operational docs.
- Environment variable names.
- Placeholder examples.
- Safe deployment descriptions.

Versioned files must not contain:

- SSH passwords.
- Private keys or key contents.
- API tokens.
- Database passwords.
- Cookie/session secrets.
- Production `.env` files.
- Raw Codex session logs if those logs may contain credentials.

Local-only paths for sensitive project context:

- `/Users/junyu/DevProjects/Trada/.codex-local/`
- `/Users/junyu/DevProjects/Trada/.private/`

Both paths must be in root `.gitignore` before copying any private data.

## Phase 1: Create Root Guardrails

**Files:**

- Create: `/Users/junyu/DevProjects/Trada/.gitignore`
- Create: `/Users/junyu/DevProjects/Trada/README.md`
- Create: `/Users/junyu/DevProjects/Trada/docs/ops/server-access-template.md`
- Create: `/Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-source-status.md`

- [ ] **Step 1: Confirm destination**

Run:

```bash
test -d /Users/junyu/DevProjects/Trada
find /Users/junyu/DevProjects/Trada -maxdepth 2 -type f | sort
```

Expected: the destination exists and contains this plan only, or only files intentionally created for the merge.

- [ ] **Step 2: Create required directories**

Run:

```bash
mkdir -p /Users/junyu/DevProjects/Trada/{apps,packages,scripts/codex,scripts/migration,docs/migration,docs/ops,.codex-local/backups,.codex-local/session-records}
mkdir -p "/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada"
chmod 700 /Users/junyu/DevProjects/Trada/.codex-local
chmod 700 "/Users/junyu/DevProjects/SC Server Info/tencent cloud 1"
```

Expected: private workspace and shared server information directories exist and are accessible only to the local user.

- [ ] **Step 3: Add root `.gitignore` before private copies**

Create `/Users/junyu/DevProjects/Trada/.gitignore`:

```gitignore
node_modules/
dist/
build/
coverage/
tmp/
output/
outputs/
.playwright-cli/
*.tsbuildinfo

.env
.env.*
!.env.example

*.sqlite
*.sqlite3
*.db
*.db-shm
*.db-wal

*.pem
*.key
*.p12
*.crt
*密钥*/

.codex-local/
.private/
.DS_Store
```

Expected: `.codex-local/` and `.private/` are excluded before any session archive or SSH material is copied.

- [ ] **Step 4: Add safe server access template**

Create `/Users/junyu/DevProjects/Trada/docs/ops/server-access-template.md`:

```markdown
# Server Access Template

This project uses one shared online server access context for FormDesk, Stoka, and the future platform host.

Do not write passwords, private keys, tokens, or production `.env` values in versioned files.

Local-only secret note location:

`/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`

Suggested local fields:

- host:
- ssh_user:
- ssh_port:
- auth_method:
- key_path_or_keychain_item:
- production_domain_or_ip:
- notes:
```

Expected: the repo documents where common server access belongs without exposing the actual SSH password.

## Phase 2: Migrate Codex Settings And Session Records

Purpose: make Codex treat `/Users/junyu/DevProjects/Trada` as the single project root, while preserving historical Stoka and Trada-pre session records locally under the new destination.

Important: do this when no other Codex task is actively writing to the old project sessions. If possible, close old Codex project windows before applying settings edits.

**Files:**

- Create: `/Users/junyu/DevProjects/Trada/.codex-local/backups/`
- Create: `/Users/junyu/DevProjects/Trada/.codex-local/session-records/`
- Create: `/Users/junyu/DevProjects/Trada/.codex-local/project-root-map.json`
- Create: `/Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-codex-settings-migration.md`
- Modify local Codex config: `~/.codex/config.toml`
- Modify local Codex state: `~/.codex/.codex-global-state.json`

- [ ] **Step 1: Back up Codex local state**

Run:

```bash
stamp="$(date +%Y%m%d-%H%M%S)"
backup_dir="/Users/junyu/DevProjects/Trada/.codex-local/backups/$stamp"
mkdir -p "$backup_dir"
cp ~/.codex/config.toml "$backup_dir/config.toml"
cp ~/.codex/.codex-global-state.json "$backup_dir/codex-global-state.json"
cp ~/.codex/session_index.jsonl "$backup_dir/session_index.jsonl" 2>/dev/null || true
```

Expected: backup files exist under the git-ignored `.codex-local/backups/` directory.

- [ ] **Step 2: Record project-root map**

Create `/Users/junyu/DevProjects/Trada/.codex-local/project-root-map.json`:

```json
{
  "destinationRoot": "/Users/junyu/DevProjects/Trada",
  "sourceRoots": [
    "/Users/junyu/DevProjects/Trada-pre",
    "/Users/junyu/DevProjects/Stoka"
  ],
  "policy": "Trada is the only active Codex project root after migration. Source roots remain local read-only references until the migration is accepted."
}
```

Expected: local-only map documents that both old roots now belong to the Trada project.

- [ ] **Step 3: Copy old Codex session records into the Trada local archive**

Run:

```bash
archive_root="/Users/junyu/DevProjects/Trada/.codex-local/session-records"
mkdir -p "$archive_root/trada-pre" "$archive_root/stoka"

rg -l --fixed-strings '/Users/junyu/DevProjects/Trada-pre' ~/.codex/sessions ~/.codex/archived_sessions 2>/dev/null |
while IFS= read -r file; do
  dest="$archive_root/trada-pre/${file#$HOME/.codex/}"
  mkdir -p "$(dirname "$dest")"
  cp "$file" "$dest"
done

rg -l --fixed-strings '/Users/junyu/DevProjects/Stoka' ~/.codex/sessions ~/.codex/archived_sessions 2>/dev/null |
while IFS= read -r file; do
  dest="$archive_root/stoka/${file#$HOME/.codex/}"
  mkdir -p "$(dirname "$dest")"
  cp "$file" "$dest"
done

chmod -R go-rwx "$archive_root"
```

Expected: historical session `.jsonl` files that reference old roots are copied into `.codex-local/session-records/` and remain out of git.

- [ ] **Step 4: Create sanitized Codex migration note**

Create `/Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-codex-settings-migration.md`:

```markdown
# Codex Settings Migration

Destination project root: `/Users/junyu/DevProjects/Trada`

Old roots consolidated:

- `/Users/junyu/DevProjects/Trada-pre`
- `/Users/junyu/DevProjects/Stoka`

Local-only raw session archive:

- `/Users/junyu/DevProjects/Trada/.codex-local/session-records/`

Security policy:

- Raw Codex session logs may contain credentials or operational details.
- Raw session logs are excluded from git.
- Versioned docs contain counts and paths only, not secrets.
```

Expected: versioned migration note contains no raw session content and no SSH credentials.

- [ ] **Step 5: Update Codex trust config**

Edit `~/.codex/config.toml` so the active trusted project is:

```toml
[projects."/Users/junyu/DevProjects/Trada"]
trust_level = "trusted"
```

Remove or stop relying on these old active project entries after the new Trada root is opened:

```toml
[projects."/Users/junyu/DevProjects/Trada-pre"]
[projects."/Users/junyu/DevProjects/Stoka"]
```

Expected: Codex trust is centered on `/Users/junyu/DevProjects/Trada`.

- [ ] **Step 6: Update Codex workspace ordering/state**

Update `~/.codex/.codex-global-state.json` carefully:

- `active-workspace-roots` should contain `/Users/junyu/DevProjects/Trada`.
- `electron-saved-workspace-roots` should contain `/Users/junyu/DevProjects/Trada`.
- `project-order` should put `/Users/junyu/DevProjects/Trada` first.
- Remove duplicate active entries for `/Users/junyu/DevProjects/Trada-pre` and `/Users/junyu/DevProjects/Stoka` after their sessions are archived.

Expected: when Codex starts, Trada is the primary project destination.

- [ ] **Step 7: Handle ambient suggestions**

Either delete old ambient suggestion folders for the old roots or leave them as backup-only. Do not edit their raw content into versioned docs.

Run this check after Codex is restarted:

```bash
rg -n --fixed-strings '/Users/junyu/DevProjects/Trada-pre' ~/.codex/config.toml ~/.codex/.codex-global-state.json ~/.codex/ambient-suggestions 2>/dev/null || true
rg -n --fixed-strings '/Users/junyu/DevProjects/Stoka' ~/.codex/config.toml ~/.codex/.codex-global-state.json ~/.codex/ambient-suggestions 2>/dev/null || true
```

Expected: old roots no longer appear in active config/state. Historical raw sessions may still contain old paths; those are archived records, not active project settings.

## Phase 3: Capture Source Project State

**Files:**

- Modify: `/Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-source-status.md`

- [ ] **Step 1: Record FormDesk source state**

Run:

```bash
git -C /Users/junyu/DevProjects/Trada-pre status --short --branch
```

Expected: status is copied into the source-status note. FormDesk currently has no initial commit, so treat its working tree as source material.

- [ ] **Step 2: Record Stoka source state**

Run:

```bash
git -C /Users/junyu/DevProjects/Stoka status --short --branch
```

Expected: status is copied into the source-status note. Stoka has modified and untracked files; all relevant source files must be preserved.

- [ ] **Step 3: Export Stoka tracked diff for audit**

Run:

```bash
git -C /Users/junyu/DevProjects/Stoka diff > /Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-stoka-working-tree.diff
```

Expected: tracked Stoka changes are auditable from the new project. Also record untracked file names because `git diff` does not include them.

## Phase 4: Copy Source Projects Into Trada

**Files:**

- Create: `/Users/junyu/DevProjects/Trada/apps/formdesk/`
- Create: `/Users/junyu/DevProjects/Trada/apps/stoka/`

- [ ] **Step 1: Copy FormDesk**

Run:

```bash
rsync -a /Users/junyu/DevProjects/Trada-pre/ /Users/junyu/DevProjects/Trada/apps/formdesk/ \
  --exclude .git \
  --exclude node_modules \
  --exclude dist \
  --exclude build \
  --exclude coverage \
  --exclude tmp \
  --exclude output \
  --exclude outputs \
  --exclude .playwright-cli \
  --exclude .env \
  --exclude '.env.*' \
  --exclude '腾讯云密钥'
```

Expected: FormDesk source is copied without dependencies, generated outputs, local env files, or credential folders.

- [ ] **Step 2: Copy Stoka**

Run:

```bash
rsync -a /Users/junyu/DevProjects/Stoka/ /Users/junyu/DevProjects/Trada/apps/stoka/ \
  --exclude .git \
  --exclude node_modules \
  --exclude dist \
  --exclude build \
  --exclude coverage \
  --exclude tmp \
  --exclude output \
  --exclude outputs \
  --exclude backups \
  --exclude .playwright-cli \
  --exclude .env \
  --exclude '.env.*'
```

Expected: Stoka source, including currently untracked source/migration files, is copied without dependencies, generated outputs, backups, or local env files.

- [ ] **Step 3: Verify copied package metadata**

Run:

```bash
node -e "const p=require('/Users/junyu/DevProjects/Trada/apps/formdesk/package.json'); console.log(p.name, Object.keys(p.scripts || {}))"
node -e "const p=require('/Users/junyu/DevProjects/Trada/apps/stoka/package.json'); console.log(p.name, Object.keys(p.scripts || {}))"
```

Expected: FormDesk and Stoka package files are readable from their new app folders.

## Phase 5: Add Root Workspace

**Files:**

- Create: `/Users/junyu/DevProjects/Trada/package.json`
- Create: `/Users/junyu/DevProjects/Trada/packages/shared/README.md`
- Create: `/Users/junyu/DevProjects/Trada/apps/platform/README.md`

- [ ] **Step 1: Create private npm workspace root**

Create `/Users/junyu/DevProjects/Trada/package.json`:

```json
{
  "name": "trada-platform",
  "private": true,
  "type": "module",
  "workspaces": [
    "apps/formdesk",
    "apps/stoka",
    "packages/*"
  ],
  "scripts": {
    "dev:formdesk": "npm --workspace ./apps/formdesk run dev",
    "dev:stoka": "npm --workspace ./apps/stoka run dev",
    "build": "npm run build --workspaces --if-present",
    "lint": "npm run lint --workspaces --if-present",
    "test": "npm run test:run --workspaces --if-present"
  }
}
```

Expected: root scripts operate through npm workspaces.

- [ ] **Step 2: Rename app packages if needed**

If package names conflict or are too generic, update:

```text
/Users/junyu/DevProjects/Trada/apps/formdesk/package.json -> "@trada/formdesk"
/Users/junyu/DevProjects/Trada/apps/stoka/package.json    -> "@trada/stoka"
```

Expected: npm workspace names are unique.

- [ ] **Step 3: Install from root**

Run:

```bash
cd /Users/junyu/DevProjects/Trada
npm install
```

Expected: root `package-lock.json` is created or updated and workspace dependencies install.

## Phase 6: Verify Independent Apps Before Auth Integration

- [ ] **Step 1: Verify FormDesk**

Run:

```bash
cd /Users/junyu/DevProjects/Trada
npm --workspace ./apps/formdesk run lint
npm --workspace ./apps/formdesk run test:run
npm --workspace ./apps/formdesk run build
```

Expected: FormDesk works from the unified root without changing business behavior.

- [ ] **Step 2: Verify Stoka**

Run:

```bash
cd /Users/junyu/DevProjects/Trada
npm --workspace ./apps/stoka run lint
npm --workspace ./apps/stoka run test:run
npm --workspace ./apps/stoka run build
```

Expected: Stoka works from the unified root without changing business behavior.

- [ ] **Step 3: Verify Stoka database-dependent tests if needed**

Run:

```bash
cd /Users/junyu/DevProjects/Trada/apps/stoka
docker compose up -d postgres
npm run db:migrate
npm run db:seed
npm run test:run
```

Expected: Stoka PostgreSQL/Drizzle flow works from the new location.

## Phase 7: Centralize Common Online Server Access Context

Purpose: FormDesk, Stoka, and the future platform deployment use one shared online server access context under the Trada project.

**Files:**

- Create local only: `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md`
- Modify or create versioned docs only if safe: `/Users/junyu/DevProjects/Trada/docs/ops/server-access-template.md`

- [ ] **Step 1: Create local-only server access note if needed**

Create `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md` manually or through a secure local editor.

Allowed content because this file is git-ignored:

```markdown
# Local Server Access

host:
ssh_user:
ssh_port:
auth_method:
password_or_keychain_reference:
private_key_path:
production_root:
systemd_services:
database_paths:
notes:
```

Expected: actual SSH password or key reference exists only in `/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/trada/` or macOS Keychain, not in git.

- [ ] **Step 2: Make app deployment docs point to shared access context**

When deployment docs are copied into `apps/formdesk` and `apps/stoka`, update them to say:

```text
Server access is shared at the Trada project level.
Use local-only details in /Users/junyu/DevProjects/SC Server Info/tencent cloud 1/server-access.md.
Do not duplicate SSH passwords or private keys inside app folders.
```

Expected: there is one operational access source for the unified project.

- [ ] **Step 3: Keep runtime data separate on the server**

Even with shared SSH access, runtime paths stay separate:

```text
FormDesk service/data/logs/backups: app-specific
Stoka service/data/logs/backups: app-specific
Platform auth service/data/logs/backups: shared-auth only
```

Expected: common server access does not imply common business data.

## Phase 8: Initialize Unified Git Repository

- [ ] **Step 1: Confirm no secrets are visible**

Run:

```bash
cd /Users/junyu/DevProjects/Trada
git init
git status --short --branch
find . -name node_modules -o -name dist -o -name '.env' -o -name '*.pem' -o -name '*.key'
```

Expected: git sees source/docs/config only; sensitive and generated files are absent or ignored.

- [ ] **Step 2: Commit baseline only after review**

Run only after manual review:

```bash
cd /Users/junyu/DevProjects/Trada
git add README.md package.json package-lock.json .gitignore docs apps packages scripts
git commit -m "chore: create unified Trada Codex workspace"
```

Expected: first commit creates the unified root baseline.

## Phase 9: Implement Shared Auth And Platform Shell

Purpose: after the repository and Codex settings are unified, add shared login/session/account center.

**Files:**

- Create: `/Users/junyu/DevProjects/Trada/apps/platform/`
- Modify: `/Users/junyu/DevProjects/Trada/apps/formdesk/`
- Modify: `/Users/junyu/DevProjects/Trada/apps/stoka/`
- Create as needed: `/Users/junyu/DevProjects/Trada/packages/shared/`

Shared platform routes:

- `/login`
- `/formdesk`
- `/stoka`
- `/account-center`
- `/api/auth/*`
- `/api/formdesk/*`
- `/api/stoka/*`

Shared auth database owns only:

- `auth_users.id`
- `auth_users.username`
- `auth_users.password_hash`
- `auth_users.status`
- `auth_users.created_at`
- `auth_users.updated_at`
- Shared session records containing `authUserId`

FormDesk keeps local-only:

- phone numbers
- signatures
- signing presets
- customers
- customer permissions
- FormDesk document/export data
- FormDesk operation/business logs
- FormDesk backups

Stoka keeps local-only:

- users' Stoka profiles/roles
- module permissions
- customers
- warehouses
- products
- inventory/demand/shipment/calculation data
- operation logs
- backups

- [ ] **Step 1: Add platform shell**

Create a platform app that owns login, module switching, shared session loading, and account center. The left-top product switcher should switch between FormDesk and Stoka from the unified shell.

Expected: the product switcher changes modules without requiring a second login.

- [ ] **Step 2: Map shared auth users to local module profiles**

Use `authUserId` as the only bridge:

```text
auth_users.id -> formdesk local profile auth_user_id
auth_users.id -> stoka local profile auth_user_id
```

Expected: local permissions and business identity remain module-specific.

- [ ] **Step 3: Add account center**

Account center may manage:

- username
- password
- account enabled/disabled status
- current login session

Account center must not manage:

- FormDesk phone/signature/customer permissions
- Stoka roles/module permissions/customer/product/warehouse permissions

Expected: account center is shared-auth only.

- [ ] **Step 4: Add isolation tests**

Add tests proving:

- Login once, switch modules, remain logged in.
- Disabling shared account blocks both modules.
- Changing FormDesk profile fields does not affect Stoka profile fields.
- Changing Stoka permissions does not affect FormDesk permissions.
- FormDesk logs/backups stay separate from Stoka logs/backups.

Expected: shared login works without business-data leakage.

## Phase 10: Final Codex Project Cutover

- [ ] Open `/Users/junyu/DevProjects/Trada` as the Codex workspace.
- [ ] Stop opening `/Users/junyu/DevProjects/Trada-pre` and `/Users/junyu/DevProjects/Stoka` as separate active Codex projects.
- [ ] Keep old project folders as read-only references until the unified workspace is verified.
- [ ] Verify Codex new sessions start with cwd `/Users/junyu/DevProjects/Trada`.
- [ ] Verify future plans/docs are created only under `/Users/junyu/DevProjects/Trada/docs/superpowers/plans`.

## Rollback Plan

- If source copy fails, delete only copied app folders inside `/Users/junyu/DevProjects/Trada`; keep original projects untouched.
- If Codex settings migration fails, restore from `/Users/junyu/DevProjects/Trada/.codex-local/backups/<stamp>/`.
- If secrets are accidentally copied into a versioned path, remove them before any commit and rotate credentials if the secret was exposed outside the local machine.
- If shared auth integration fails, keep FormDesk and Stoka independently runnable under `apps/` and postpone platform auth work.

## Completion Criteria

- [ ] `/Users/junyu/DevProjects/Trada` is the only active Codex project root for this work.
- [ ] Old Codex session records for Trada-pre and Stoka are archived under `.codex-local/session-records/`.
- [ ] Codex trust/state config points to `/Users/junyu/DevProjects/Trada`.
- [ ] Common server access context is documented at project level without committing secrets.
- [ ] FormDesk source is under `apps/formdesk`.
- [ ] Stoka source is under `apps/stoka`.
- [ ] Root workspace scripts run both apps' checks.
- [ ] Shared auth is implemented with only account/password/status/session shared.
- [ ] FormDesk and Stoka business data, permissions, logs, and backups remain separate.
