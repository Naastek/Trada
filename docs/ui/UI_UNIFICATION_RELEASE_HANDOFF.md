## UI Unification Release Handoff

> **Historical snapshot only (2026-07-01); this is not a current release handoff or operating procedure.** It preserves the branch, deployment and smoke context at that time. The Git `post-commit` auto-deploy and `TRADA_SKIP_DEPLOY` mechanisms described below were retired by `a5ad5959` on 2026-08-31. Do not use those instructions today. Current commit, push and production deployment are separate; after explicit production authorization, follow the sole formal entry documented in [development.md](../../trada/docs/development.md#提交ci-与生产发布) and the [production runbook](../../trada/docs/ops/online-dual-app-runbook.md#deployment-notes).
>
> Original status: release handoff ready; main deliverable branch was clean at `67e8dad8fd2d420c611795c175fec4899fc87f74`; post-handoff production deploy/smoke fields were to be stamped after the real close-out deploy.

## Final Branch / HEAD

| Item | Value |
|---|---|
| Branch | `codex/trada-deep-optimization-deploy` |
| HEAD | `67e8dad8fd2d420c611795c175fec4899fc87f74` |
| HEAD subject | `docs(ui): post-release acceptance review (NO_BLOCKERS) + ledger E-phase status correction` |
| Main worktree | clean |
| `main...HEAD` | `0 366` |
| Main relation | `main` is a fast-forward ancestor of `HEAD` |
| Git remote | **NO git remote configured** |

Notes:
- `HEAD` is 366 commits ahead of local `main`.
- Main worktree `/Users/junyu/DevProjects/Trada` is clean.
- Secondary worktree state is tracked under cleanup risk below.

## Historical Production Runtime

Historical deploy mechanism (retired on 2026-08-31):
- At that time, the Git `post-commit` hook ran `trada/tooling/scripts/ops/deploy-production.sh`; it no longer does so.
- Target: `ubuntu@111.231.23.215:/opt/trada`（Tencent Cloud）.
- Historical pipeline: `git archive HEAD` → `rsync` → `npm ci` → per-app builds (`platform/passauth`, `formdesk`, `seal`) → systemd restart `passauth` / `formdesk` / `seal` → Stoka `docker compose up -d --build` → nginx copy + `nginx -t` + reload.
- Pre-handoff production commit: `67e8dad8`.
- Post-handoff production commit: `_recorded in the release close-out summary after deploy_`.

## Final Reports

| Path | Role |
|---|---|
| `docs/ui/FINAL_UI_UNIFICATION_COMPLETION_REPORT.md` | Final completion report |
| `docs/ui/POST_RELEASE_ACCEPTANCE_REVIEW.md` | Post-release acceptance review |
| `docs/ui/FINAL_UI_UNIFICATION_EXECUTION_LEDGER.md` | Execution ledger |
| `docs/ui/UI_UNIFICATION_RELEASE_HANDOFF.md` | This release handoff |

## Key Commits

| Short SHA | Subject |
|---|---|
| `67e8dad8` | `docs(ui): post-release acceptance review (NO_BLOCKERS) + ledger E-phase status correction` |
| `d8a567be` | `docs(ui): stamp final release facts (deploy + smoke + branch==prod)` |
| `304077d6` | `docs(ui): finalize UI unification completion report + reconcile docs drift` |
| `d4b1c97b` | `test(ui): strengthen regression guards for AppShell adoption + form primitives` |
| `503640dd` | `docs(ui): record Stoka deploy + Platform AppShell deferral (review-approved)` |
| `c6484ad7` | `refactor(ui): migrate Stoka to shared AppShell` |
| `f2b2b21d` | `docs(ui): record execution-mode correction, Codex review verdicts, blocker fixes in ledger` |
| `ac7de9b7` | `fix(ui): restore highlighted date aria-invalid + correct mobile-header z-index ladder` |
| `70439883` | `refactor(ui): migrate FormDesk to shared AppShell` |
| `7913d916` | `refactor(ui): extract shared AppShell + migrate Seal (pilot)` |
| `0c936084` | `docs(ui): record Phase D gate + production deploy result in ledger` |
| `ef42babc` | `refactor(ui): unify form primitives — upgrade @trada/ui/form + migrate FormDesk wrappers` |
| `94cd8dba` | `docs(ui): add AppShell extraction design + record D/E audit in ledger` |
| `3e9dd73b` | `docs(ui): sync CX3–CX10 governance + post-release verification` |
| `ccca6192` | `fix(ui): raise shared modal above mobile header, below popover layer` |
| `0f8ae98a` | `test(ui): add regression guards locking in CX2–CX7 UI unification` |
| `0f974a75` | `feat(stoka): add shortage-worklist owner/status processing entry` |
| `4f1ca249` | `feat(ui): add shared state components + PermissionGate, adopt conservatively` |
| `c65e6efa` | `refactor(ui): migrate simple dialogs to shared @trada/ui Modal` |
| `efd46d92` | `refactor(ui): consolidate duplicated shell CSS into @trada/ui/styles/shell.css` |

## Historical Deploy / Smoke Status

The historical close-out required a **REAL production deploy** and instructed the operator not to use `TRADA_SKIP_DEPLOY`. This records what that release required; it is not a current instruction or production authorization.

Smoke target host: `https://111.231.23.215`.

Smoke targets:
- `/trada`
- `/trada/login`
- `/trada/formdesk`
- `/trada/stoka`
- `/trada/stoka/api/health`
- `/trada/seal`
- `/hwsc/health`

Results: `_recorded in the release close-out summary after deploy_`.

## Historical Rollback Plan

- Nginx config rollback: deploy script auto-restores `.bak` on `nginx -t` failure.
- Historical app-code rollback: the handoff proposed checking out `67e8dad8` or another known-good commit and re-committing to re-trigger deployment, or re-running the old script from a prior `HEAD`. Re-committing no longer triggers deployment and this instruction must not be followed today; use the current runbook, obtain explicit authorization, and deploy the intended complete `HEAD` through the formal confirmation entry.
- Services: deploy path restarts systemd services `passauth`, `formdesk`, and `seal`; Stoka is recreated by Docker Compose.
- Durability caveat: no remote exists. Rollback refs, branch names, stashes, and dirty worktree changes are local-only unless backed up first.

## Main Merge Recommendation

Recommendation: fast-forward only. **NEEDS HUMAN AUTH.** Not done in this phase.

```bash
# DRAFT — DO NOT RUN
git -C /Users/junyu/DevProjects/Trada merge-base --is-ancestor main codex/trada-deep-optimization-deploy
git -C /Users/junyu/DevProjects/Trada switch main
git -C /Users/junyu/DevProjects/Trada merge --ff-only codex/trada-deep-optimization-deploy
git -C /Users/junyu/DevProjects/Trada switch codex/trada-deep-optimization-deploy
```

## Worktree / Branch / Stash Cleanup Recommendation

Risk classification from read-only git inventory:

| Classification | Count | Items / action |
|---|---:|---|
| KEEP | 2 | `codex/trada-deep-optimization-deploy`; main worktree `/Users/junyu/DevProjects/Trada` |
| SAFE-TO-DELETE-CANDIDATE | 6 | `claude/funny-tereshkova-b3aaba`, `codex/passauth-performance`, `codex/stoka-three-tier-demand`, `feature/stoka-ux-phase-a-split`, `feature/stoka-ux-phases-b-i`, `main` local label |
| NEEDS-MERGE-OR-ARCHIVE | 1 | `codex/unify-trada-ui-components`, 1 patch-unique commit `7bebc7d`, possibly superseded but not patch-equivalent |
| DO-NOT-DELETE-DIRTY | 1 | `/Users/junyu/.config/superpowers/worktrees/Trada/unify-trada-ui-components`, 16 modified tracked files |
| NEEDS-REVIEW-BEFORE-DROP | 5 | `stash@{0}` through `stash@{4}` |

No deletions were performed. All destructive operations, including branch deletion, worktree removal, stash drop/prune, reset, or checkout-based cleanup, need human authorization.

## Local-Only Loss Risk + Backup Recommendation

Current durability risk:
- No git remote exists.
- The repo state is a single local disk copy.
- Branch refs, the unique `codex/unify-trada-ui-components` commit, 5 stashes, and the dirty secondary worktree are local-only.

Top mitigation: **NEEDS HUMAN AUTH** before any merge/tag/cleanup. Create an offline backup bundle plus per-stash binary patches plus dirty-worktree patch.

```bash
# DRAFT — DO NOT RUN
backup_dir="/Users/junyu/DevProjects/Trada-release-backups/2026-07-01-ui-unification-67e8dad"
repo="/Users/junyu/DevProjects/Trada"
wt="/Users/junyu/.config/superpowers/worktrees/Trada/unify-trada-ui-components"

mkdir -p "$backup_dir"

git -C "$repo" bundle create "$backup_dir/trada-all-refs.bundle" --all
git -C "$repo" for-each-ref --format='%(refname)%09%(objectname)%09%(subject)' refs/heads refs/tags refs/stash > "$backup_dir/refs-manifest.tsv"
git -C "$repo" stash list --format='%gd%x09%H%x09%gs' > "$backup_dir/stash-list.tsv"

git -C "$wt" diff --binary > "$backup_dir/unify-trada-ui-components-dirty-worktree.patch"
git -C "$wt" diff --stat > "$backup_dir/unify-trada-ui-components-dirty-worktree.stat"

git -C "$repo" stash show --include-untracked --binary -p 'stash@{0}' > "$backup_dir/stash-0.patch"
git -C "$repo" stash show --include-untracked --binary -p 'stash@{1}' > "$backup_dir/stash-1.patch"
git -C "$repo" stash show --include-untracked --binary -p 'stash@{2}' > "$backup_dir/stash-2.patch"
git -C "$repo" stash show --include-untracked --binary -p 'stash@{3}' > "$backup_dir/stash-3.patch"
git -C "$repo" stash show --include-untracked --binary -p 'stash@{4}' > "$backup_dir/stash-4.patch"

git -C "$repo" bundle verify "$backup_dir/trada-all-refs.bundle" > "$backup_dir/bundle-verify.txt"
```

Suggested annotated release tag only, not created in this phase:

```bash
# DRAFT — DO NOT RUN
git -C /Users/junyu/DevProjects/Trada tag -a trada-ui-unification-2026-07-01 \
  67e8dad8fd2d420c611795c175fec4899fc87f74 \
  -m "Trada UI Unification release close-out"
```

## Pending Human Visual Checklist

Manual visual pass remains required across all 4 apps on desktop and mobile widths.

- Platform / PassAuth: login, forced password change, unavailable/access-denied states, account center/admin views, app/module selector, logout.
- FormDesk: shared `AppShell` header/sidebar/mobile menu, required/missing form states, date-field `aria-invalid` highlight, document preview/PDF export path.
- Stoka: shared `AppShell` header/sidebar/mobile menu, collapsed desktop mode with `app-shell--collapsed`, app switcher, shortage-worklist admin/planner affordance.
- Seal: shared `AppShell` header/sidebar/mobile menu, PDF workspace, stamp/signature/date placement, save/archive/search flows.
- Z-index: modal above mobile header; popover/choice dropdown above modal.
- Form primitives: shared field/select/date/textarea states render correctly and do not change business form density unexpectedly.

## 24–48h Stability Observation Plan

Observe production for 24–48 hours before the next consolidation wave.

Watch:
- `journalctl` for `passauth`, `formdesk`, and `seal`.
- Stoka Docker logs.
- Nginx error rate and any 5xx spikes.
- Service/container restarts.
- Memory growth or repeated restarts after deploy.

## Next Backlog

- Platform AppShell adoption remains deferred per ledger / review-approved exception.
- Resolve or triage the 5 local stashes before any cleanup.
- Decide fate of `codex/unify-trada-ui-components` unique commit `7bebc7d`: merge, archive, or mark superseded.
- Add a git remote for durability, then push the deliverable branch and any approved tags/backup refs.
