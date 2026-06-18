# Frontend / Backend Split Risk Register

Generated during FB0 on 2026-06-17.

| Risk | Severity | Phase | Mitigation |
|---|---:|---|---|
| Existing worktree is dirty before migration, including app code and lockfile changes. | High | FB0-FB12 | Treat as pre-existing, avoid reverting, and check status after phases. |
| `npm run test` hangs in Stoka before migration. | High | FB0/FB11 | Record baseline hang, use focused verbose Stoka commands if full tests hang after split. |
| Combined packages mixed frontend and backend dependencies before the split. | High | FB3-FB5 | Resolved by distinct web/api package manifests and FB8 package dependency checks. |
| FormDesk `shared/` is app-specific pure code used by both web and API. | Medium | FB3 | Keep app-specific shared code out of root shared unless it becomes a stable cross-app contract. |
| Platform static shell and tests referred to old `apps/platform/static` location. | Medium | FB4/FB7/FB10 | Resolved by moving the shell to `frontend/apps/platform/static` and updating tests/scripts. |
| Stoka Docker/deploy files hardcoded old `apps/stoka` paths. | High | FB5/FB10 | Resolved by repo-root Docker build context, split COPY paths, and `docs/ops/frontend-backend-split-deploy.md`. |
| Stoka static serving hardcoded `apps/stoka/dist`. | High | FB5/FB9/FB10 | Resolved by configurable `FRONTEND_DIST_PATH` with documented split default `frontend/apps/stoka/dist`. |
| `.env.production` files exist locally but should not be tracked. | High | FB9 | Do not read/print/delete local files; ensure no tracked `.env.production` remains. |
| Runtime data/generated directories live under old app paths. | Medium | FB10/FB12 | Leave local data in place; only remove/move tracked source. Document manual runtime migration if needed. |
| Boundary script scanned old `apps/*` roots only before FB8. | High | FB8 | Resolved by split source roots, import rules, generated coverage ignores, and package manifest checks. |
| Package lock may contain stale workspace paths after moves. | High | FB1-FB12 | Run `npm install --package-lock-only --ignore-scripts` at required gates. |
| Relative `file:` dependencies will change after physical moves. | High | FB2-FB7 | Update package manifests to use correct relative paths or workspace package names. |
| Docs may contain historical old paths. | Low | FB10 | Update live commands/path assumptions; leave historical references only when explicitly marked. |
