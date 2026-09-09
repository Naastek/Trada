# API / Server Boundary Audit

## 1. Summary

Trada currently has usable API boundaries, but they are uneven:

- Platform has a centralized frontend API module in `frontend/apps/platform/src/api.ts`, but server route, validation, permission, forwarding, and repository orchestration are concentrated in `backend/apps/platform/server/createApp.ts`.
- FormDesk has a request helper and error normalization in `frontend/apps/formdesk/src/api/client.ts`. The server uses a repository abstraction, but route logic is centralized in `backend/apps/formdesk/server/createApp.ts`.
- Stoka has the clearest frontend API client in `frontend/apps/stoka/src/api/client.ts` and common hooks such as `useApi`. Server code is modular by domain and often uses services, but read routes still frequently query `request.pool` directly and there is no separate repository layer.

No broad API rewrite was performed in A4.

## 2. Frontend API Entry Points

| App | API files | Raw fetch in pages? | Typed responses? | Error handling | Risk |
|---|---|---:|---:|---|---|
| Platform | `frontend/apps/platform/src/api.ts` | no direct page fetch found in A4 scan | partial, with exported interfaces for account/module responses | centralized `requestJson` throws generic `Error` with server message | Medium: API module is centralized, but response validation is type assertions only and account-center pages are tightly coupled to many endpoint-specific shapes. |
| FormDesk | `frontend/apps/formdesk/src/api/client.ts` | remaining direct PDF/browser workflow fetches are intentionally app-local | partial, using app/shared types and local payload guards for bootstrap | local `createRequestError`, 401 session-expired event, bootstrap cache handling | Medium: API client behavior is centralized, but the large app workflow still owns substantial UI state. |
| Stoka | `frontend/apps/stoka/src/api/client.ts`, `frontend/apps/stoka/src/hooks/useApi.ts`, `frontend/apps/stoka/src/hooks/useAppData.ts` | no page-level raw `fetch` found outside client/hooks in A4 scan | partial, generic `requestJson<T>` plus app `types.ts` | centralized request errors, 401 session-expired event, optional row fallbacks | Medium: client is centralized, but endpoint strings and response shapes are still scattered across hooks/pages. |

## 3. Backend Entry Points

| App | Route files | Service layer | Repository layer | Validation | Risk |
|---|---|---:|---:|---:|---|
| Platform | `backend/apps/platform/server/createApp.ts` | no dedicated service layer | yes: `backend/apps/platform/server/db/repository.ts` | manual helpers such as `isPlainObject`, `stringField`, typed field parsers | High: many account, auth, module grant, business-permission, and internal routes live in one file. |
| FormDesk | `backend/apps/formdesk/server/createApp.ts`, `backend/apps/formdesk/server/moduleAdminRoutes.ts` | limited, mostly helper modules plus repository methods | yes: `backend/apps/formdesk/server/repository.ts` | manual route helpers and shared type narrowing | High: HTTP route logic, document export orchestration, auth compatibility, bootstrap, and repository calls are concentrated in one large route file. |
| Stoka | `backend/apps/stoka/server/createApp.ts`, many `backend/apps/stoka/server/modules/*/*Routes.ts` files | yes, domain services exist for many modules | partial: services use `Queryable` directly; no separate repository layer | mixed: Zod in auth routes, manual helpers in most services/routes | Medium: modular shape is good, but read routes often query `request.pool` directly and validation style is inconsistent. |

## 4. Boundary Issues

### Issue: FormDesk API Client Lives Inside the Main App Component

- Priority: P1
- Evidence before A7: `frontend/apps/formdesk/src/App.tsx` defined `apiUrl`, `requestJson`, session-expired handling, bootstrap cache fetch, PassAuth logout fetch, and PDF export fetch.
- A7 status: completed for the frontend HTTP boundary. The helpers now live in `frontend/apps/formdesk/src/api/client.ts`, with `frontend/apps/formdesk/src/api/README.md` documenting the browser-only boundary.
- Risk remaining: FormDesk UI state and document workflow logic still live in the large `App.tsx`. That is intentional; A7 did not split UI components or change endpoint behavior.
- Recommended next fix: move additional UI-only sections out of `App.tsx` only after focused tests are in place.
- Safe to fix now: completed for the API client slice

### Issue: Platform Server Route Module Is Too Broad

- Priority: P1
- Evidence: `backend/apps/platform/server/createApp.ts` contains auth routes, account center routes, module grant routes, business permission forwarding, permission-debug launch, internal access status, session handling, and error handling.
- Risk: Account/auth changes have a large review surface and can accidentally mix shared account persistence with module business permission forwarding.
- Recommended fix: After guardrails are accepted, extract route groups such as auth, account management, module grants, and business permission forwarding into small modules that share repository/module-client contracts.
- Safe to fix now: no

### Issue: Stoka Routes Still Query the Database Directly

- Priority: P1
- Evidence before A8: Route files such as `masterDataRoutes.ts`, `shipmentRoutes.ts`, `inventoryRoutes.ts`, `calculationRoutes.ts`, and `operationLogRoutes.ts` contain `request.pool.query` reads alongside service calls.
- A8 status: completed for the shipment list route only. `/shipments` now calls `listShipments()` in `shipmentService.ts`, which delegates the list SQL to `shipmentRepository.ts`.
- Risk: Read behavior, permission filters, and response mapping can diverge from service-layer rules as features grow.
- Recommended fix: Continue moving one route family at a time toward route -> validation -> service -> repository/query helper. The next shipment slice can move update/delete lookup queries after adding focused tests.
- Safe to fix now: partially completed for the shipment list read

### Issue: Validation Style Is Mixed

- Priority: P2
- Evidence: Stoka auth routes use Zod schemas, while most other Platform/FormDesk/Stoka routes use manual string/object helpers or service-local parsing.
- Risk: Error shapes and validation strictness can differ between modules.
- Recommended fix: Define app-local validation conventions first; introduce shared contracts only after one app has a stable pattern.
- Safe to fix now: no

### Issue: API Response Types Are Mostly Compile-time Assertions

- Priority: P2
- Evidence: Frontend clients use `requestJson<T>` and cast `response.json()` to `T`; runtime response validation is limited to selected FormDesk bootstrap guards.
- Risk: Backend/frontend drift may surface as UI runtime errors instead of explicit API contract failures.
- Recommended fix: For new or refactored endpoints, colocate request/response DTOs near the API client or service; add runtime schema only where failure cost is high.
- Safe to fix now: no

## 5. Recommended API Client Standard

- Frontend pages call app API client functions, not raw `fetch`.
- App API clients own base path normalization, credentials mode, content-type handling, 401/session-expired handling, and error normalization.
- Blob/download APIs are client functions too, not ad hoc page logic.
- Request/response types live near the app API client or in an app-local `contracts/` folder.
- Shared `trada/foundation/contracts` should be added only for genuinely cross-app contracts.
- API clients should expose typed functions for stable workflows and a lower-level `requestJson<T>` only for incremental migration.

## 6. Recommended Server Standard

Target shape:

```txt
route -> validation -> service -> repository -> db
```

Practical interpretation for this repo:

- Route files should own Express wiring, auth middleware, HTTP status codes, and request/response mapping.
- Validation should be explicit and reusable inside each app.
- Services should own business rules, transactions, operation logs, and cross-module orchestration.
- Repositories or query helpers should own SQL and persistence details.
- Platform must keep module business permission data out of platform persistence; module forwarding should remain a service/client boundary.
- Stoka permissions and FormDesk customer permissions stay in their app servers and app databases.

## 7. Suggested Incremental Migration Plan

1. Keep `npm run check:boundaries` report-only while API/server cleanup begins.
2. Extract `frontend/apps/formdesk/src/api/client.ts` with existing `apiUrl`, `requestJson`, and session-expired behavior; do not change endpoints. Completed in A7.
3. Pick Stoka shipment APIs as a golden path: move direct shipment list SQL behind a shipment service/query helper while keeping route behavior unchanged. Shipment list completed in A8.
4. Extract Platform auth/account route groups from `createApp.ts` after adding focused tests around each group.
5. Add request/response DTOs for the golden path before considering `trada/foundation/contracts`.
6. Repeat page by page or route family by route family; avoid a repo-wide API rewrite.

## Phase A7 - FormDesk API Client Boundary

Before A7, the FormDesk browser HTTP boundary lived inside `frontend/apps/formdesk/src/App.tsx` alongside UI state and rendering. A7 extracted the following behavior into `frontend/apps/formdesk/src/api/client.ts`:

- API base path normalization for `/api/*` requests.
- `requestJson` credentials, JSON content-type, 204 handling, error message normalization, and 401 session-expired dispatch.
- Bootstrap ETag session cache read/write/clear and bootstrap payload validation.
- PassAuth logout revocation request.
- PDF export fetch/blob filename/download handling.

`App.tsx` now imports those client functions and keeps UI state, React hooks, draft state, rendering, and workflow orchestration local. Endpoint paths, request bodies, session-expired event name, and error messages were preserved.

Validation:

- Focused TDD check: `npm --workspace ./frontend/apps/formdesk run test:run -- src/api/client.test.ts` failed before `client.ts` existed, then passed after extraction.
- `npm run check:boundaries`: passed.
- `node --check trada/tooling/scripts/check-boundaries.mjs`: passed.
- `npm --workspace ./frontend/apps/formdesk run test:run`: passed.
- `npm --workspace ./frontend/apps/formdesk run build`: passed.
- `git diff --check`: passed.

## Phase A8 - Stoka Shipment Backend Boundary

Before A8, `backend/apps/stoka/server/modules/shipment/shipmentRoutes.ts` directly queried the database for the `/shipments` list endpoint. A8 moved that read path to:

```txt
shipmentRoutes.ts -> listShipments() -> listActiveShipments()
```

Files:

- `backend/apps/stoka/server/modules/shipment/shipmentRepository.ts`: owns the active shipment list SQL and returns rows.
- `backend/apps/stoka/server/modules/shipment/shipmentService.ts`: exposes `listShipments()` as the route-facing service function.
- `backend/apps/stoka/server/modules/shipment/shipmentRoutes.ts`: keeps Express route wiring, auth/role middleware, HTTP response shape, and error forwarding.

Endpoint paths, response shape (`{ rows }`), authorization middleware, Excel import/export behavior, and write-path business logic were not changed. Other shipment service queries remain in place intentionally; A8 only extracted one safe direct route SQL category.

Validation:

- Focused TDD check: `npm --workspace ./backend/apps/stoka run test:run -- server/modules/shipment/shipmentRepository.test.ts` failed before `shipmentRepository.ts` existed, then passed after extraction.
- `npm run check:boundaries`: passed.
- `node --check trada/tooling/scripts/check-boundaries.mjs`: passed.
- `npm --workspace ./backend/apps/stoka run build`: passed.
- `git diff --check`: passed.
- `npm --workspace ./backend/apps/stoka run test:run`: started but produced no additional output for several minutes and was stopped with exit code 130. The focused shipment test and Stoka build passed; the broad suite hang remains a historical validation gap to investigate separately.
