# Stoka Substitutable Inventory Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build Stoka support for customer-approved substitutable products, warehouse-first inventory risk viewing, guided customer management, user customer scope/default customer, and plan-save forecast warnings.

**Architecture:** Keep physical stock, shipments, orders, and audit rows at concrete SKU level. Use `products.product_family` as the demand category and `products.is_substitutable` as the flag that allows SKUs in the same family to cover a customer's demand when that customer has active `product_customer_bindings` for those SKUs. Add Stoka-local user/customer scope tables and targeted APIs; do not persist any Stoka business fields into PassAuth/shared auth.

**Tech Stack:** React 19 + TypeScript + Vite, Express 5 + TypeScript, PostgreSQL/pg-mem, Drizzle migrations, Vitest/Testing Library/Supertest, Docker Compose deployment.

**Implementation status (2026-06-09):** Tasks 1-11 are implemented in the working tree. Stoka lint, targeted permission/regression tests, full Stoka test suite, and Stoka build have passed locally. Independent subagent found scope-enforcement issues, which were fixed and covered with regression tests; final subagent re-review and Task 12 deployment are still pending in this session.

---

## Business Rules Locked For This Plan

- SKU inventory remains independent. `inventories`, `shipments`, `actual_pickups`, and customer plans continue storing concrete `product_id`.
- Product substitution only applies inside the same `product_family` when both products have `is_substitutable = true`.
- Planner callers must precompute `acceptedProductIds` so substitutes are included only when the requested SKU and candidate SKU are both active, same-family, and `is_substitutable = true`; if the requested SKU is not substitutable, the accepted pool must be exact SKU only.
- A customer can only receive products they explicitly approve/supply through `product_customer_bindings`.
- A customer demand for one SKU can be covered by another approved substitutable SKU in the same family.
- When multiple customers compete for the same stock pool, constrained customers are allocated first: customers with fewer approved substitute SKUs have priority over flexible customers. This prevents double-counting shared stock.
- Substitution allocation is rolling and daily: stock/supply available on or before a demand date can serve that demand; once allocated, it is consumed and cannot serve later dates. Earlier demand dates allocate before later dates.
- User customer scope lives in Stoka local tables keyed by `users.id`; PassAuth remains only the shared identity/module access layer.
- Customer scope must be enforced by Stoka APIs that read or mutate customer-owned data, not just displayed in `/api/me`.
- Plan-save warnings are advisory. Saving a plan still succeeds, then the API returns forecast warnings and suggested ship schedule/production actions.

## Files And Responsibilities

- Modify `apps/stoka/drizzle/0021_substitutable_inventory_scope.sql`: migration for `products.is_substitutable` defaults/indexes, user customer scope tables, and user default customer.
- Modify `apps/stoka/drizzle/meta/_journal.json`: register migration.
- Modify `apps/stoka/server/db/schema.ts`: Drizzle schema for new tables and exposed product/user fields.
- Modify `apps/stoka/server/db/schemaSql.ts`: runtime schema mirror for tests.
- Modify `apps/stoka/server/db/seed.ts`: seed土维艺/紫维艺 as substitutable and optionally bind塔斯汀 to紫维艺 for local fixtures.
- Modify `apps/stoka/server/modules/masterData/masterDataService.ts`: expose/update `isSubstitutable`; allow guided customer create/update accepted products in one transaction.
- Modify `apps/stoka/server/modules/masterData/masterDataRoutes.ts`: add customer guide endpoint and product updates.
- Create `apps/stoka/server/modules/substitution/substitutionPlanner.ts`: pure allocation/risk planner for approved substitutable SKU pools.
- Create `apps/stoka/server/modules/substitution/substitutionPlanner.test.ts`: fast unit tests for constrained-first allocation.
- Create `apps/stoka/server/modules/warehouseInventory/warehouseInventoryService.ts`: warehouse-first current/future risk summary using substitution planner.
- Create `apps/stoka/server/modules/warehouseInventory/warehouseInventoryRoutes.ts`: `/api/warehouse-inventory/overview`.
- Modify `apps/stoka/server/createApp.ts`: mount warehouse inventory routes.
- Create `apps/stoka/server/modules/userPreferences/userPreferencesService.ts`: local user customer scope and default customer management.
- Create `apps/stoka/server/modules/userPreferences/userPreferencesRoutes.ts`: `/api/user-preferences/customer-scope`, `/api/user-preferences/default-customer`.
- Modify `apps/stoka/server/modules/auth/authRoutes.ts`: include `customerScope` and `defaultCustomerId` in `/api/me`.
- Modify `apps/stoka/server/modules/auth/permissions.ts`: add customer-scope helpers and enforcement utilities.
- Modify customer-owned API modules (`masterData`, `customerPlan`, `actualPickup`, `coverage`, `inspection`, `warehouseInventory`): enforce scoped read/write access.
- Modify `apps/stoka/server/modules/customerPlan/customerPlanRoutes.ts`: after create/update and automatic calculation, merge route-level `forecastWarnings` into the API response.
- Modify `apps/stoka/server/modules/calculation/calculationTypes.ts`: add substitution metadata for product family and accepted products.
- Modify `apps/stoka/server/modules/calculation/calculationService.ts`: load accepted product pools and product family/substitution metadata.
- Modify `apps/stoka/server/modules/calculation/calculationEngine.ts`: use substitution planner for demand and order allocation before writing allocations/shortages.
- Modify `apps/stoka/server/modules/coverage/coverageService.ts`: continue deriving overview cells from the updated calculation outputs.
- Modify `apps/stoka/src/types.ts`: add product substitution fields, user customer scope fields, warehouse inventory DTOs.
- Modify `apps/stoka/src/navigation.ts`: rename customer workbench to客户管理 and add仓库库存 view.
- Modify `apps/stoka/src/App.tsx`: lazy-load `WarehouseInventoryPage`, pass user customer preference into pages.
- Modify `apps/stoka/src/hooks/useAppData.ts`: load user/customer-aware app data where needed.
- Modify `apps/stoka/src/pages/config/MasterDataPage.tsx`: product family/substitution controls.
- Modify `apps/stoka/src/pages/config/CustomerCenterPage.tsx`: guided customer flow, accepted product pool, templates/plans entry.
- Modify `apps/stoka/src/pages/config/CustomerWorkbenchPage.tsx`: rename wrapper title to客户管理.
- Modify `apps/stoka/src/pages/entry/DemandPage.tsx`: default selected customer from user preference; show plan-save warnings modal.
- Create `apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`: warehouse-first inventory/risk UI.
- Modify `apps/stoka/src/styles/workbench.css` and `apps/stoka/src/styles/tables.css`: compact styles only, following Trada UI rules.
- Modify tests under `apps/stoka/tests/integration/` and `apps/stoka/src/**/*.test.tsx`: API, calculation, and UI coverage.
- Modify `docs/domain/stoka-rules.md` and `docs/ui/trada-ui-design-system.md`: document current substitutable-product behavior and new warehouse page.

---

### Task 1: Migration And Schema

**Status note:** This task was started in the current session before plan review completed. The red schema test has already been written and the migration file has been created. Continue by keeping the test, migration, runtime schema, Drizzle schema, and seed in sync.

**Files:**
- Modify/Create: `apps/stoka/drizzle/0021_substitutable_inventory_scope.sql`
- Modify: `apps/stoka/drizzle/meta/_journal.json`
- Modify: `apps/stoka/server/db/schema.ts`
- Modify: `apps/stoka/server/db/schemaSql.ts`
- Modify: `apps/stoka/server/db/seed.ts`

- [ ] **Step 1: Write schema tests**
  - Add assertions in `apps/stoka/tests/integration/schema.test.ts` that `products.is_substitutable`, `user_customer_scopes`, and `user_preferences.default_customer_id` exist in pg-mem.
  - Expected behavior: migration applies without changing PassAuth/shared tables.

- [ ] **Step 2: Run test and verify failure if starting from a clean pre-change tree**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/schema.test.ts`
  - Expected: FAIL because the new tables/columns are not wired.

- [ ] **Step 3: Add migration**
  - Add `user_customer_scopes` table:
    - `id text primary key`
    - `user_id text not null references users(id) on delete cascade`
    - `customer_id text not null references customers(id) on delete cascade`
    - timestamps
    - unique `(user_id, customer_id)`
  - Add `user_preferences` table:
    - `user_id text primary key references users(id) on delete cascade`
    - `default_customer_id text references customers(id)`
    - timestamps
  - Ensure `products.is_substitutable` exists and defaults to false.
  - Add useful indexes for user scope and default customer lookups.

- [ ] **Step 4: Update runtime schema and seed**
  - Mirror tables in `schemaSql.ts` for pg-mem.
  - Update Drizzle schema in `schema.ts`.
  - Seed `SKU-001` and `SKU-002` as `is_substitutable = true`.
  - Do not add new customer-product seed bindings that could mask tests; dedicated tests should create塔斯汀/紫维艺 acceptance explicitly.

- [ ] **Step 5: Verify**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/schema.test.ts`
  - Expected: PASS.

### Task 2: Product And Customer Management API

**Files:**
- Modify: `apps/stoka/server/modules/masterData/masterDataService.ts`
- Modify: `apps/stoka/server/modules/masterData/masterDataRoutes.ts`
- Modify: `apps/stoka/tests/integration/masterData.test.ts`

- [ ] **Step 1: Add failing API tests**
  - Product create/update accepts `isSubstitutable`.
  - Guided customer create can create customer and bind accepted products atomically.
  - Updating accepted products adds/removes `product_customer_bindings` and writes operation logs.

- [ ] **Step 2: Run failing tests**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/masterData.test.ts`
  - Expected: FAIL on missing guided endpoint/product field.

- [ ] **Step 3: Implement API**
  - Include `is_substitutable` in product read/write DTOs.
  - Add `createGuidedCustomer(pool, userId, input)` with transaction:
    - validate customer code/name
    - validate accepted product IDs exist and are active
    - create customer
    - create bindings
    - optional default split template is future-safe but not required in first pass
    - log customer and binding changes
  - Add `replaceCustomerAcceptedProducts(pool, userId, customerId, productIds)`.
  - Add routes:
    - `POST /api/customers/guided`
    - `PUT /api/customers/:id/accepted-products`

- [ ] **Step 4: Verify**
  - Run master data tests.
  - Expected: PASS.

### Task 3: Substitution Planner

**Files:**
- Create: `apps/stoka/server/modules/substitution/substitutionPlanner.ts`
- Create: `apps/stoka/server/modules/substitution/substitutionPlanner.test.ts`

- [ ] **Step 1: Write pure unit tests**
  - Scenario: 土维艺库存100, 紫维艺库存80; 塔斯汀 demand120 accepts both; 客户A demand70 accepts only土维艺; 客户B demand50 accepts only紫维艺.
  - Expected: 客户A covered70, 客户B covered50, 塔斯汀 covered60, 塔斯汀 shortage60.
  - Add future-period scenario with inbound supply.

- [ ] **Step 2: Run test and verify failure**
  - Run: `npm --workspace ./apps/stoka run test:run -- server/modules/substitution/substitutionPlanner.test.ts`
  - Expected: FAIL because module does not exist.

- [ ] **Step 3: Implement planner**
  - Inputs:
    - supplies: `sourceId`, `sourceType`, `warehouseId`, `productId`, `productFamily`, `availableDate`, `qtyTon`
    - demands: `id`, `customerId`, `warehouseId`, `requestedProductId`, `productFamily`, `demandDate`, `qtyTon`, `acceptedProductIds`
  - Allocation:
    - group by `warehouseId + productFamily`
    - process demand dates in ascending daily order; no weekly/monthly allocation buckets inside the planner
    - supplies are cumulative by `availableDate <= demandDate`; a supply line reduced on one demand remains reduced for all later demand dates
    - within the same date, sort demands by accepted pool size asc, requested product ID, customer ID, demand ID
    - accepted SKU pool is `acceptedProductIds` filtered to active same-family substitutable SKUs; if empty, fall back to requested SKU only
    - callers are responsible for passing an exact-only accepted pool when the requested SKU is not substitutable
    - allocate exact requested SKU first, then other accepted substitute SKUs by remaining available quantity desc and product ID stable
    - return allocation lines, shortage lines, risk summaries
  - Keep deterministic ordering.

- [ ] **Step 4: Verify**
  - Run planner unit tests.
  - Expected: PASS.

### Task 4: Integrate Substitution Into Core Calculation

**Files:**
- Modify: `apps/stoka/server/modules/calculation/calculationTypes.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationService.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationEngine.ts`
- Modify: `apps/stoka/server/modules/coverage/coverageService.ts` only if output fields need compatibility handling
- Modify: `apps/stoka/tests/integration/calculationFlow.test.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationEngine.test.ts` if present

- [ ] **Step 1: Write failing calculation tests**
  - Use the same constrained-first scenario as Task 3 through the normal `runCalculation` path.
  - Assert `shortages` and `allocations` reflect substitution, not SKU-only matching.
  - Assert coverage overview derived from calculation no longer reports a false shortage for a flexible customer when substitute stock is available.

- [ ] **Step 2: Run and verify failure**
  - Run targeted calculation tests.
  - Expected: FAIL because core calculation is still SKU-only.

- [ ] **Step 3: Load metadata and call planner**
  - Load products with `product_family` and `is_substitutable`.
  - Load customer accepted product pools from `product_customer_bindings`.
  - Add metadata to demand/order inputs.
  - Replace SKU-only demand allocation with substitution planner output.
  - Preserve concrete allocated `productId` in allocation lines. Shortages should retain requested `productId` plus suggested action listing acceptable substitutes.
  - Keep inventory runway alerts SKU-level; substitution only changes customer demand/order allocation.

- [ ] **Step 4: Verify**
  - Run targeted calculation and coverage tests.
  - Expected: PASS.

### Task 5: Warehouse Inventory API

**Files:**
- Create: `apps/stoka/server/modules/warehouseInventory/warehouseInventoryService.ts`
- Create: `apps/stoka/server/modules/warehouseInventory/warehouseInventoryRoutes.ts`
- Modify: `apps/stoka/server/createApp.ts`
- Create: `apps/stoka/tests/integration/warehouseInventory.test.ts`

- [ ] **Step 1: Write integration tests**
  - GET `/api/warehouse-inventory/overview` returns warehouse/SKU current stock, customer demand coverage, accepted substitutes, current shortage, future shortage.
  - Test that constrained customers consume SKU-specific stock before flexible customers.

- [ ] **Step 2: Run and verify failure**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/warehouseInventory.test.ts`
  - Expected: FAIL because route does not exist.

- [ ] **Step 3: Implement service and route**
  - Query active products, customers, bindings, inventories, customer plan splits, actual pickups, and shipments.
  - Build a 90-day horizon by default with optional query filters.
  - Use substitution planner for each warehouse/product family period.
  - Return compact rows for UI:
    - warehouse, product family, SKU stock, accepted customer list
    - current available qty
    - nearest shortage date/customer
    - current/future shortage qty
    - suggested action text

- [ ] **Step 4: Verify**
  - Run warehouse inventory integration tests.
  - Expected: PASS.

### Task 6: Plan-Save Forecast Warnings

**Files:**
- Modify: `apps/stoka/server/modules/customerPlan/customerPlanService.ts`
- Modify: `apps/stoka/server/modules/customerPlan/customerPlanRoutes.ts`
- Modify: `apps/stoka/tests/integration/customerPlanSplitTemplateImport.test.ts` or create `customerPlanForecast.test.ts`

- [ ] **Step 1: Write integration test**
  - POST `/api/customer-plans` succeeds and response includes `forecastWarnings` when the new plan creates future shortage under the substitution planner.
  - Response includes suggested SKU(s), shortage date, shortage tonnage, and latest warehouse date.

- [ ] **Step 2: Run and verify failure**
  - Run targeted customer plan test.
  - Expected: FAIL because response lacks warnings.

- [ ] **Step 3: Implement forecast preview**
  - Keep `createCustomerPlan`/`updateCustomerPlan` returning the plan DTO only.
  - In `customerPlanRoutes.ts`, call create/update, then `withAutomaticCalculation(request, { row })`, then calculate forecast warnings for the saved row.
  - Return `{ row, calculation, forecastWarnings }`; do not nest `{ row: { row, forecastWarnings } }`.
  - Keep existing callers compatible: `row` stays the plan DTO and `calculation` stays the automatic calculation summary.

- [ ] **Step 4: Verify**
  - Run customer plan tests.
  - Expected: PASS.

### Task 7: User Customer Scope, Default Customer, And Scope Enforcement

**Files:**
- Create: `apps/stoka/server/modules/userPreferences/userPreferencesService.ts`
- Create: `apps/stoka/server/modules/userPreferences/userPreferencesRoutes.ts`
- Modify: `apps/stoka/server/modules/auth/authRoutes.ts`
- Modify: `apps/stoka/server/modules/auth/permissions.ts`
- Modify: `apps/stoka/server/createApp.ts`
- Modify: existing customer-owned routes/services: `masterData`, `customerPlan`, `actualPickup`, `coverage`, `inspection`, `warehouseInventory`
- Create: `apps/stoka/tests/integration/userPreferences.test.ts`

- [ ] **Step 1: Write integration tests**
  - Admin/planner can read and set own default customer.
  - Admin can set user customer scopes.
  - `/api/me` includes `customerScope` and `defaultCustomerId`.
  - Non-admin cannot update another user's scope.
  - Scoped planner cannot list, create, update, or delete another customer's plans/orders.
  - Scoped planner sees only assigned customers in `/api/customers`, coverage/inspection customer dimensions, and warehouse inventory customer detail.
  - Inventory and shipment SKU/warehouse APIs remain SKU/warehouse scoped, but any customer attribution details are filtered.

- [ ] **Step 2: Run and verify failure**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/userPreferences.test.ts`
  - Expected: FAIL because endpoints do not exist.

- [ ] **Step 3: Implement service and route**
  - Add route mount under `/api`.
  - Read scope from Stoka local tables.
  - Admin with no scope sees all customers; scoped users see assigned customers.
  - Default customer must be in assigned scope unless user is admin.
  - Write operation logs for scope changes and default customer changes.
  - Add helpers:
    - `getAccessibleCustomerIds(pool, user)`
    - `assertCanAccessCustomer(pool, user, customerId)`
    - `customerScopeFilterSql(...)` or small route-specific filters
  - Apply helpers in all customer-owned read/write routes.

- [ ] **Step 4: Verify**
  - Run user preference tests.
  - Expected: PASS.

### Task 8: Frontend Types, Navigation, And Product Controls

**Files:**
- Modify: `apps/stoka/src/types.ts`
- Modify: `apps/stoka/src/navigation.ts`
- Modify: `apps/stoka/src/App.tsx`
- Modify: `apps/stoka/src/pages/config/MasterDataPage.tsx`
- Modify: `apps/stoka/src/pages/config/CustomerWorkbenchPage.tsx`
- Modify: `apps/stoka/src/pages/config/CustomerCenterPage.tsx`

- [ ] **Step 1: Add/adjust component tests where existing coverage is available**
  - Customer management title is客户管理.
  - Product form renders替代组 controls.
  - Customer guide renders accepted product choices grouped by product family.

- [ ] **Step 2: Implement UI**
  - Rename navigation item to客户管理.
  - Product modal/table shows需求类别 and可替代 toggle.
  - Customer management uses a compact guided modal:
    - Step 1 基础信息
    - Step 2 认可产品
    - Step 3 分摊模板/计划入口 summary
  - Existing data-table density and 8px panel radius remain unchanged.

- [ ] **Step 3: Verify**
  - Run targeted frontend tests or full Stoka test suite if no narrow test exists.

### Task 9: Warehouse Inventory Frontend

**Files:**
- Create: `apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`
- Modify: `apps/stoka/src/App.tsx`
- Modify: `apps/stoka/src/navigation.ts`
- Modify: `apps/stoka/src/types.ts`
- Modify: `apps/stoka/src/styles/workbench.css`

- [ ] **Step 1: Write UI test**
  - Mock warehouse inventory API and verify the page shows warehouse rows, shortage status, accepted customer list, and suggested action.

- [ ] **Step 2: Implement page**
  - Add 工作台 item: `仓库库存`.
  - Page layout:
    - top compact filters: warehouse, product family, risk only
    - summary strip: warehouses with risk, current shortage, future shortage, earliest shortage
    - table grouped by warehouse/product family
    - drawer/detail area for customer allocations and suggested ship schedule/production action
  - No marketing hero or decorative cards.

- [ ] **Step 3: Verify**
  - Run frontend test and lint.

### Task 10: Customer Plan Frontend Warnings And Default Customer

**Files:**
- Modify: `apps/stoka/src/pages/entry/DemandPage.tsx`
- Modify: `apps/stoka/src/components/CustomerContextBar.tsx` if needed
- Modify: `apps/stoka/src/hooks/useAppData.ts` if scoped customer loading is added

- [ ] **Step 1: Write UI test**
  - Saving a plan with mocked `forecastWarnings` opens a modal/panel with shortage and suggested action.
  - Initial customer selection uses `/api/me.defaultCustomerId` when present.

- [ ] **Step 2: Implement UI**
  - Parse `forecastWarnings` from create/update response.
  - Show compact modal with:
    - affected customer/SKU family/warehouse
    - shortage date and quantity
    - acceptable SKU pool
    - recommended SKU and latest warehouse arrival date
  - Default selected customer from user preference.

- [ ] **Step 3: Verify**
  - Run target UI tests.

### Task 11: Documentation And Verification

**Files:**
- Modify: `docs/domain/stoka-rules.md`
- Modify: `docs/ui/trada-ui-design-system.md`
- Modify: `apps/stoka/README.md` if needed

- [ ] **Step 1: Update docs**
  - Document substitution rules, user customer scope, warehouse inventory view, and plan-save warnings.
  - Explicitly state PassAuth does not store Stoka customer scope.

- [ ] **Step 2: Run full local verification**
  - Run:
    - `npm --workspace ./apps/stoka run test:run`
    - `npm --workspace ./apps/stoka run lint`
    - `npm --workspace ./apps/stoka run build`
  - If cross-app/shared files changed, also run root relevant checks.

- [ ] **Step 3: Subagent verification**
  - Dispatch an independent verifier subagent with:
    - plan path
    - changed file list
    - verification command outputs
    - explicit checks for auth boundary, SKU independent inventory, substitution allocation, UI density, and deployment safety
  - Fix any real findings and rerun relevant verification.

### Task 12: Deploy To Server

**Status note:** Deployment is an operational release step, not a generic implementation task. Execute it only after local verification and independent subagent verification pass, and only if production credentials are available in local private files/environment.

**Files:**
- No source code changes expected.

- [ ] **Step 1: Ensure deploy preconditions**
  - Confirm local git status.
  - Ensure production deploy key is readable through `scripts/ops/deploy-production.sh`.
  - Do not copy private server details into logs, docs, or final response.

- [ ] **Step 2: Deploy**
  - Run: `scripts/ops/deploy-production.sh`
  - Expected: npm install/build succeeds, PassAuth/FormDesk restart, Stoka Docker Compose rebuild succeeds, Nginx test passes, Nginx reload succeeds.

- [ ] **Step 3: Online verification**
  - Run the status checks from `docs/ops/online-dual-app-runbook.md`, at least:
    - root/login/passauth/account-center/formdesk/stoka HTTP 200
    - `/stoka/api/health` HTTP 200
    - `/stoka/api/me` HTTP 401 without login
    - root `/api/bootstrap` HTTP 404
    - `<reserved-non-trada-health-route>` remains unaffected

---

## Acceptance Criteria

- 塔斯汀 can approve both土维艺 and紫维艺.
- When土维艺/紫维艺 are substitutable and in the same product family, Stoka computes customer shortages using the accepted SKU pool without double-counting inventory.
- Customers with only one accepted SKU are allocated before flexible customers in the same warehouse/family/date pool.
- Warehouse inventory page shows current and future shortage from a warehouse perspective across multiple customers.
- Customer management has a guided customer creation/editing flow and no longer labels the page客户工作台.
- Customer plan save returns and displays advisory future inventory/shipment/production warnings.
- User customer scope/default customer is stored only inside Stoka and is visible through Stoka APIs.
- Local tests, lint, and build pass or any uncovered risk is explicitly documented.
- Independent subagent verification has no unresolved P0/P1 findings.
- If deployment is executed in this session, production deploy completes and online Stoka health checks pass; if blocked by credentials or production access, the final response must state the blocker and exact unrun verification.
