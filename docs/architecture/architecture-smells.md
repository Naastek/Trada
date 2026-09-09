# Architecture Smells

This document tracks current architecture risks after the physical frontend/backend split. Historical A0-A10 reports may still mention pre-split `apps/*` paths.

## Smell: Historical Production Env Files Still Appear as Staged Removals

- Priority: P0
- Evidence: old tracked `.env.production` files for Platform, FormDesk, and Stoka were removed from the current index, while local files may still exist outside the new `frontend/` and `backend/` roots.
- Risk: Historical production-like env files may have contained secrets, tokens, passwords, or private connection strings. No file values were opened or printed during this migration.
- Recommended fix: Keep `.env.production` ignored and untracked. If any real secret was ever committed, rotate the affected credentials and audit deployment history.
- Files involved: historical `apps/formdesk/.env.production`, `apps/platform/.env.production`, `apps/stoka/.env.production`, `.gitignore`.
- Can be auto-fixed now: no
- Reason: Local env files must not be deleted or printed.

## Smell: Large Platform Server Route Module

- Priority: P1
- Evidence: `backend/apps/platform/server/createApp.ts` still contains authentication, account center, module grant, business-permission forwarding, diagnostics, and internal access routes in one module.
- Risk: Route-level validation, permission checks, module forwarding, and persistence orchestration are harder to review when new account-center behavior is added.
- Recommended fix: Incrementally extract route groups into small modules after migration validation; do not do a broad route rewrite as part of the physical split.
- Files involved: `backend/apps/platform/server/createApp.ts`, `backend/apps/platform/server/db/repository.ts`, `backend/apps/platform/server/moduleAdminClient.ts`.
- Can be auto-fixed now: no
- Reason: Broad route refactors are outside the split goal.

## Smell: Large FormDesk Frontend and Server Modules

- Priority: P1
- Evidence: `frontend/apps/formdesk/src/App.tsx` still carries much of the app workflow and page state; `backend/apps/formdesk/server/createApp.ts` and `backend/apps/formdesk/server/repository.ts` centralize route and SQLite behavior.
- Risk: New behavior can couple UI state, request handling, and persistence because there are few smaller route/service/repository boundaries.
- Recommended fix: Pick one FormDesk workflow later and extract API-client/server-route boundaries incrementally with tests.
- Files involved: `frontend/apps/formdesk/src/App.tsx`, `backend/apps/formdesk/server/createApp.ts`, `backend/apps/formdesk/server/repository.ts`.
- Can be auto-fixed now: no
- Reason: The physical split forbids broad API rewrites and route refactors.

## Smell: Inconsistent Server Layering

- Priority: P1
- Evidence: Stoka has module route/service files, but several route modules still query request-scoped database objects directly. Platform and FormDesk also keep many route handlers close to persistence calls.
- Risk: Validation, authorization, business rules, and database access are harder to audit consistently.
- Recommended fix: Document and migrate one route family at a time toward route -> validation -> service -> repository -> db.
- Files involved: `backend/apps/stoka/server/modules/*/*Routes.ts`, `backend/apps/stoka/server/modules/*/*Service.ts`, `backend/apps/platform/server/createApp.ts`, `backend/apps/formdesk/server/createApp.ts`.
- Can be auto-fixed now: no
- Reason: The split goal is path/runtime separation, not server architecture refactoring.

## Smell: Shared UI Adoption Is Uneven

- Priority: P2
- Evidence: `trada/design-system` exports shared controls, forms, layout, surfaces, shell, auth screens, motion, and styles. Platform and FormDesk still keep app-local primitive markup and CSS, while Stoka uses `components/Primitives` but retains substantial app-local state/table/style primitives.
- Risk: Visual behavior, accessibility, and interaction density can drift across PassAuth, FormDesk, and Stoka.
- Recommended fix: Classify generic patterns in the UI boundary audit, then migrate one golden page or primitive family at a time.
- Files involved: `trada/design-system/src`, `frontend/apps/platform/src`, `frontend/apps/formdesk/src`, `frontend/apps/stoka/src`.
- Can be auto-fixed now: no
- Reason: This migration explicitly does not redesign UI or move business components into shared UI.

## Smell: Generated Shared Package Dist Is Tracked

- Priority: P3
- Evidence: `.gitignore` ignores `dist/` but explicitly unignores `trada/foundation/shared/dist/`; `trada/foundation/shared/package.json` exports built `dist` files.
- Risk: Generated output can create noisy diffs and stale build artifacts, but removing it may break current local file-based consumers.
- Recommended fix: Keep as-is for this split. Revisit after a package build/export strategy decision.
- Files involved: `.gitignore`, `trada/foundation/shared/package.json`, `trada/foundation/shared/dist/`.
- Can be auto-fixed now: no
- Reason: The repo appears to intentionally track this package output; changing it is outside the current phase scope.
