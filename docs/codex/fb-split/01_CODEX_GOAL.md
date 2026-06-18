# Codex Goal — Trada Full Frontend / Backend Physical Split

Read and follow these documents exactly:

1. `docs/codex/fb-split/02_ARCHITECTURE_DECISION.md`
2. `docs/codex/fb-split/03_DEVELOPMENT_PHASES_FB0_FB12.md`
3. `docs/codex/fb-split/04_VERIFICATION_GATES_FB0_FB12.md`
4. `docs/codex/fb-split/05_BOUNDARY_RULES.md`
5. `docs/codex/fb-split/06_REPORT_TEMPLATES.md`

Execute phases FB0 through FB12 in order.

Primary objective: physically split Trada into a standard monorepo with separated frontend and backend workspaces:

- `frontend/apps/platform`, `frontend/apps/formdesk`, `frontend/apps/stoka`
- `frontend/packages/ui`
- `backend/apps/platform`, `backend/apps/formdesk`, `backend/apps/stoka`
- root-level `packages/contracts` and `packages/shared`

Architecture rule: apps must remain separate workspace packages. Shared UI belongs in `frontend/packages/ui`; app-specific business components stay inside their app until proven reusable.

Do not create one giant frontend SPA.
Do not do UI redesign or Design System implementation.
Do not change API response behavior.
Do not change database schema.
Do not delete local env files, databases, private files, backups, `node_modules`, `dist`, or generated assets.
Do not print secrets.
Use `git mv` where practical.
Make small phase-based diffs.

After every phase, run the required self-verification from the verification document and update the migration report.
If a phase is unsafe or validation fails, stop and document the blocker instead of guessing.

Final deliverables: completed physical split, updated workspaces/scripts/lockfile/boundary guards/docs, validation reports, and final migration report.
