# Stoka Customer Order Forecast Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework Stoka's current "实际提货" flow into a customer-order forecast flow that supports editable customer orders, two-week inventory coverage prediction, and clearer vessel replenishment shortages without mutating physical inventory.

**Architecture:** Phase 1 keeps the existing `actual_pickups` table as the storage compatibility layer but removes old "实际提货" user-facing semantics from UI, API contracts, calculations, docs, and tests. Customer orders become forecast inputs only: they reserve/consume inventory inside calculation snapshots and trend APIs, but never write deductions back to `inventories`. Phase 2 can optionally rename the database table and retired API paths after the business behavior is stable.

**Tech Stack:** React + TypeScript + Vite frontend, Express + TypeScript backend, PostgreSQL/Drizzle schema definitions, Vitest + Testing Library + Supertest, ExcelJS for order import/export.

---

## Confirmed Business Rules

- "订单日期" means **出货日期**, i.e. the date the order is expected to leave our port warehouse.
- Customer order quantity is **forecast/reference only**. Saving, editing, expiring, or deleting an order must not decrement `inventories`.
- Physical stock remains authoritative in the Current Inventory module and inventory import flow.
- Forecast stock is computed at read/calculation time:
  - `forecast balance = current physical inventory + scheduled inbound by date - active customer orders by date`
  - Results are used only for coverage, warnings, replenishment decisions, and SKU trend.
- Orders whose `outbound_date < system today` and are still active are shown as **已过期**:
  - Row is greyed out.
  - Row remains visible for traceability.
  - Default forward-looking coverage and two-week warnings exclude expired orders.
  - Editing the date back to today or a future date makes the row active again.
- "船期安排" in this plan is treated as existing Stoka ship schedule records. No separate inbound module is added in Phase 1 unless the user later defines a distinct business source.

## Current Code Impact Map

- `apps/stoka/server/modules/actualPickup/actualPickupService.ts`
  - Currently validates stock before save and blocks shortage.
  - Needs to become customer-order service behavior: save/edit regardless of forecast shortage, compute warnings separately.
- `apps/stoka/server/modules/actualPickup/actualPickupRoutes.ts`
  - Existing `/api/actual-pickups/*` routes should be hidden behind new customer-order UI/API names in Phase 1.
  - Add new preferred routes under `/api/customer-orders/*`; keep old routes temporarily only as internal compatibility if needed by existing tests during migration.
- `apps/stoka/server/modules/actualPickup/actualPickupXlsxService.ts`
  - Template should become "客户订单" with `出货日期` and `订单吨数`.
  - Import should update/overwrite orders by `客户 + 港口大仓 + SKU + 出货日期`.
- `apps/stoka/src/pages/entry/OutboundRegistrationPage.tsx`
  - Rename page to customer order entry.
  - Remove blocking inventory check as a required save step.
  - Add edit flow and expired row state.
- `apps/stoka/server/modules/calculation/calculationEngine.ts`
  - Add customer orders as high-priority forecast demand that reserves stock in calculation memory only.
  - Do not produce physical inventory updates.
- `apps/stoka/server/modules/inspection/inspectionService.ts`
  - Rename actual pickup series to order forecast series.
  - Exclude expired orders from forward-looking balance unless explicitly viewing historical dates.
- `apps/stoka/server/modules/coverage/coverageService.ts`
  - Split "coverage" and "shortage" semantics into order-based near-term coverage and vessel replenishment shortage.
- `apps/stoka/src/pages/workbench/CoverageBoardPage.tsx`
  - Surface two-week customer-order coverage and warnings.
- `apps/stoka/src/pages/analytics/ResultPage.tsx`
  - Rename shortage worklist to vessel replenishment shortage and make formula explicit.
- `apps/stoka/src/pages/analytics/InventoryTimelinePage.tsx`
  - Rename labels from "已提货" to "客户订单" or "订单预测".
- `docs/domain/stoka-rules.md`, `docs/user/stoka-user-guide.md`
  - Replace outdated "实际提货" blocking-stock rules with customer order forecast rules.

## Implementation Strategy

Use two staged releases.

### Stage 1: Behavior and UI Semantics, No Physical Table Rename

Keep `actual_pickups` as the table name to avoid risky backup/migration churn, but treat it as `customer orders` in service DTOs, frontend copy, import/export, and calculations. This lets the business behavior ship quickly and safely.

### Stage 2: Optional Database Rename Cleanup

After Stage 1 is live and verified, add a migration that renames:

- `actual_pickups` -> `customer_orders`
- `outbound_date` can stay because it matches business meaning.
- API compatibility can be removed or explicitly return retired-route errors.

This stage should be separate because it touches backup schema, restore schema, docs, test fixtures, and old route compatibility.

## Task 1: Lock Customer Order Contract With Tests

**Files:**
- Modify: `apps/stoka/tests/integration/planPickupFlow.test.ts`
- Modify: `apps/stoka/tests/integration/actualPickupXlsxImport.test.ts`
- Modify: `apps/stoka/src/pages/entry/OutboundRegistrationPage.test.tsx`

- [ ] **Step 1: Write failing backend test for non-blocking order save**

Add a test proving customer orders can be saved even when forecast stock is insufficient and that `inventories` remains unchanged.

Expected test shape:

```ts
it('saves customer orders as forecast references without deducting physical inventory', async () => {
  const { app, pool } = await createSeededTestApp()
  const agent = await loginAdmin(app)

  await agent.post('/api/inventories').send({
    id: 'INV-ORDER-REF',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    onHandQtyTon: '8.000',
  }).expect(201)

  await agent.post('/api/customer-orders').send({
    customerId: 'CUST-001',
    warehouseId: 'WH-001',
    productId: 'SKU-001',
    outboundDate: '2026-06-10',
    qtyTon: '16.000',
  }).expect(201)

  const inventory = await pool.query("select on_hand_qty_ton from inventories where id = 'INV-ORDER-REF'")
  expect(inventory.rows[0].on_hand_qty_ton).toBe('8.000')
})
```

- [ ] **Step 2: Run test and confirm it fails**

Run:

```bash
npm --prefix apps/stoka run test:run -- tests/integration/planPickupFlow.test.ts
```

Expected: FAIL because `/api/customer-orders` does not exist or existing save blocks insufficient stock.

- [ ] **Step 3: Write failing edit/expired test**

Add a test proving `PATCH /api/customer-orders/:id` can change `qtyTon` and `outboundDate`, and list responses return `isExpired: true` when `outboundDate < today`.

- [ ] **Step 4: Write failing frontend test**

In `OutboundRegistrationPage.test.tsx`, assert:

- Page title/navigation copy uses `客户订单`, not `实际提货`.
- Form labels are `出货日期` and `订单吨数`.
- Save button does not require a blocking stock check.
- Expired rows show `已过期` and use a grey row class.
- Existing row has an `编辑` action.

## Task 2: Backend Customer Order Service and Routes

**Files:**
- Modify: `apps/stoka/server/modules/actualPickup/actualPickupService.ts`
- Modify: `apps/stoka/server/modules/actualPickup/actualPickupRoutes.ts`
- Optional later rename: create `apps/stoka/server/modules/customerOrder/customerOrderService.ts`
- Test: `apps/stoka/tests/integration/planPickupFlow.test.ts`

- [ ] **Step 1: Add customer-order DTO fields**

Return DTO fields with customer-order terminology while reading the existing table:

```ts
{
  id,
  customerId,
  warehouseId,
  productId,
  outboundDate,
  qtyTon,
  boxQty,
  status,
  source,
  remark,
  isExpired: outboundDate < today && status === 'posted'
}
```

- [ ] **Step 2: Add `/api/customer-orders` route aliases**

Add preferred routes:

```text
GET    /api/customer-orders
POST   /api/customer-orders
PATCH  /api/customer-orders/:id
DELETE /api/customer-orders/:id
GET    /api/customer-orders/template
POST   /api/customer-orders/import/preview
POST   /api/customer-orders/import/confirm
```

Phase 1 may keep `/api/actual-pickups/*` internally for compatibility, but new frontend code must call `/api/customer-orders/*`.

- [ ] **Step 3: Remove blocking stock validation from save**

`createCustomerOrder` should still validate:

- customer exists
- customer supplies SKU
- warehouse active
- SKU active
- date valid
- quantity > 0 and box rule if current business rules still require it

It should not call `badRequestWithDetails('库存不足...')`.

- [ ] **Step 4: Implement edit**

`updateCustomerOrder(pool, userId, id, input)` should:

- load existing row
- validate the merged payload
- update `customer_id`, `warehouse_id`, `product_id`, `outbound_date`, `qty_ton`, `box_qty`, `remark`
- keep `source` unless explicitly provided
- write operation log with old/new values

- [ ] **Step 5: Implement delete**

Use Stoka's hard-delete expectation for user-facing delete unless the UI explicitly uses "取消". If delete is exposed, remove the row and write an operation log. If "取消" remains, label it as cancel and keep status semantics separate.

- [ ] **Step 6: Run backend tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- tests/integration/planPickupFlow.test.ts
```

Expected: PASS.

## Task 3: Customer Order Excel Import/Export

**Files:**
- Modify: `apps/stoka/server/modules/actualPickup/actualPickupXlsxService.ts`
- Modify: `apps/stoka/tests/integration/actualPickupXlsxImport.test.ts`
- Potential later rename test file: `customerOrderXlsxImport.test.ts`

- [ ] **Step 1: Update failing tests for template wording**

Expected worksheet/header wording:

```text
工作表: 客户订单
列: 仓库名称, 产品名称, 出货日期, 订单吨数, 备注
```

- [ ] **Step 2: Remove stock-shortage preview errors**

Import preview should report row validity, duplicate/overwrite behavior, and master-data errors. It should not reject because forecast stock is insufficient.

- [ ] **Step 3: Keep customer-scoped template download**

Use `customerId` query param like the current pickup template behavior. Inventory remains unified and is not customer-scoped.

- [ ] **Step 4: Run import tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- tests/integration/actualPickupXlsxImport.test.ts
```

Expected: PASS after test wording and behavior update.

## Task 4: Frontend Customer Order Entry and Editing UI

**Files:**
- Modify: `apps/stoka/src/navigation.ts`
- Modify: `apps/stoka/src/pages/entry/OutboundRegistrationPage.tsx`
- Modify: `apps/stoka/src/pages/entry/OutboundRegistrationPage.test.tsx`
- Modify: `apps/stoka/src/types.ts`
- Modify CSS if needed: `apps/stoka/src/styles/workspace-layout.css` or existing page styles

- [ ] **Step 1: Rename navigation and page copy**

Change visible labels:

- `实际提货` -> `客户订单`
- `实际提货录入` -> `客户订单录入`
- `发货日期` -> `出货日期`
- `提货吨数` -> `订单吨数`
- `下载提货模板` -> `下载订单模板`
- `上传提货数据` -> `上传订单数据`

- [ ] **Step 2: Remove mandatory stock check from save**

Replace "校验库存" with a non-blocking "预测覆盖" action or remove it from the primary form. Save should call `POST /api/customer-orders` directly.

- [ ] **Step 3: Add edit modal**

For each active row, expose `编辑`. The modal reuses fields:

- customer is inherited from current customer selector
- warehouse
- SKU
- outbound date
- qtyTon
- remark

Submit calls `PATCH /api/customer-orders/:id`, then `onRecalculate()` and `reload()`.

- [ ] **Step 4: Add expired row UI**

If `row.isExpired`:

- add `已过期` badge
- add grey row class, e.g. `data-row--muted`
- keep edit action available
- default sort should keep recent/future orders easy to see; expired rows should not dominate the first screen

- [ ] **Step 5: Run frontend tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- src/pages/entry/OutboundRegistrationPage.test.tsx
```

Expected: PASS.

## Task 5: Calculation Engine Forecast Semantics

**Files:**
- Modify: `apps/stoka/server/modules/calculation/calculationTypes.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationEngine.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationRoutes.ts`
- Modify: `apps/stoka/server/modules/calculation/calculationEngine.test.ts`
- Modify: `apps/stoka/tests/integration/calculationFlow.test.ts`

- [ ] **Step 1: Add customer orders to calculation input**

Add:

```ts
export type CustomerOrderInput = {
  id: string
  customerId: string
  warehouseId: string
  productId: string
  outboundDate: string
  quantityTon: number
}
```

Then add `customerOrders: CustomerOrderInput[]` to `CalculationInput`.

- [ ] **Step 2: Write failing engine test**

Test: active future orders reserve inventory before customer plan shortage is calculated.

Example:

- inventory: 100
- order in next week: 40
- customer plan buffered requirement: 80
- no shipment
- replenishment shortage should reflect only 60 inventory remaining for plan, so shortage is 20.

- [ ] **Step 3: Exclude expired orders**

In `calculationRoutes`, load only active posted orders with `outbound_date >= runDate` for forward-looking calculation.

- [ ] **Step 4: Reserve order quantities in memory**

In `calculationEngine`, before allocating customer plan demands:

- bucket inventory by warehouse/SKU
- sort customer orders by outbound date
- subtract order quantity from current inventory and eligible inbound in the in-memory buckets only
- create no physical inventory update and no `allocations` row unless a dedicated order allocation table is introduced later

- [ ] **Step 5: Generate near-term order coverage alerts**

For active customer orders in the next 14 days, calculate daily forecast balance:

```text
opening physical inventory
+ inbound scheduled available on or before date
- customer orders on or before date
```

If balance falls below 0, create alert:

- `alert_type = 'order_coverage_shortage'`
- `risk_level = P0/P1` by how soon the shortage date occurs
- reason: `近两周订单预测库存不足`
- suggested action: `调整订单出货日期、安排调货或确认船期安排`

- [ ] **Step 6: Run calculation tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- server/modules/calculation/calculationEngine.test.ts tests/integration/calculationFlow.test.ts
```

Expected: PASS.

## Task 6: Coverage Board and Shortage Worklist Split

**Files:**
- Modify: `apps/stoka/server/modules/coverage/coverageService.ts`
- Modify: `apps/stoka/server/modules/coverage/coverageRoutes.ts`
- Modify: `apps/stoka/src/pages/workbench/CoverageBoardPage.tsx`
- Modify: `apps/stoka/src/pages/analytics/ResultPage.tsx`
- Modify: `apps/stoka/src/App.test.tsx`
- Modify integration tests: `apps/stoka/tests/integration/coverageRedesign.test.ts`

- [ ] **Step 1: Rename visible concepts**

Use:

- `覆盖看板` can remain, but primary summary should mention "订单覆盖".
- `缺口处理` -> `船期安排补货缺口`.
- Drawer labels should distinguish `订单覆盖预警` from `补货缺口`.

- [ ] **Step 2: Add two-week coverage summary**

Add endpoint or extend `/api/coverage/overview` response with:

```ts
nearTermOrderCoverage: {
  from: string
  to: string
  totalOrderQtyTon: string
  earliestShortageDate: string | null
  shortageWarehouseCount: number
  rows: Array<{
    warehouseId: string
    productId: string
    minForecastBalanceQtyTon: string
    orderQtyTon: string
    inboundQtyTon: string
    status: 'covered' | 'risk' | 'critical'
  }>
}
```

- [ ] **Step 3: Keep vessel replenishment shortage focused on replenishment**

The worklist should show how much additional supply needs to be arranged after active orders reserve stock. It should not be described as physical inventory already deducted.

- [ ] **Step 4: Run coverage tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- tests/integration/coverageRedesign.test.ts src/App.test.tsx
```

Expected: PASS.

## Task 7: SKU Trend Rename and Forecast Balance

**Files:**
- Modify: `apps/stoka/server/modules/inspection/inspectionService.ts`
- Modify: `apps/stoka/src/pages/analytics/InventoryTimelinePage.tsx`
- Modify: `apps/stoka/src/pages/analytics/InventoryTimelinePage.test.tsx`

- [ ] **Step 1: Rename series**

Frontend labels:

- `已提货` -> `客户订单`
- `计划提货` -> `客户计划`
- `库存余量` -> `预测库存余量`

- [ ] **Step 2: Exclude expired orders for forward forecast**

When query range starts today or later, only subtract active orders in that date range. If viewing a historical range, show historical order quantities but clearly label the balance as forecast/reference.

- [ ] **Step 3: Run SKU trend tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- src/pages/analytics/InventoryTimelinePage.test.tsx
```

Expected: PASS.

## Task 8: Docs and Domain Rules

**Files:**
- Modify: `docs/domain/stoka-rules.md`
- Modify: `docs/user/stoka-user-guide.md`
- Optional: add migration note under `docs/architecture/`

- [ ] **Step 1: Update domain rules**

Replace old rules:

- "实际提货保存前必须校验库存，不足时不允许保存"
- "实际提货按出库日期占用库存"

With:

- "客户订单按出货日期作为预测消耗，只参与预测和预警，不回写库存"
- "真实库存以当前库存模块为准"
- "过期订单灰调展示，默认不参与未来两周预测"

- [ ] **Step 2: Update user guide**

Explain:

- how to add/edit customer orders
- why stock is not automatically deducted
- what expired means
- how order coverage differs from vessel replenishment shortage

- [ ] **Step 3: Check doc paths**

Run:

```bash
rg "实际提货|已提货|actual pickup|actual_pickups" docs apps/stoka/src apps/stoka/server
```

Expected: Only intentional compatibility references remain.

## Task 9: Full Verification, Review, Commit, Deploy

**Files:** all changed files.

- [ ] **Step 1: Run focused tests**

Run:

```bash
npm --prefix apps/stoka run test:run -- \
  tests/integration/planPickupFlow.test.ts \
  tests/integration/actualPickupXlsxImport.test.ts \
  tests/integration/calculationFlow.test.ts \
  tests/integration/coverageRedesign.test.ts \
  src/pages/entry/OutboundRegistrationPage.test.tsx \
  src/pages/analytics/InventoryTimelinePage.test.tsx \
  src/App.test.tsx
```

- [ ] **Step 2: Run full Stoka verification**

Run:

```bash
git diff --check
npm --prefix apps/stoka run lint
npm --prefix apps/stoka run test:run
npm --prefix apps/stoka run build
```

- [ ] **Step 3: Review checklist**

Before commit, review:

- no user-visible "实际提货" remains unless explicitly historical/compatibility
- customer order save/edit never writes inventory deductions
- expired orders are grey and do not dominate active workflow
- near-term coverage and vessel replenishment shortage are separate concepts
- import/export copy says order/template correctly
- operation logs exist for create/edit/delete/import
- docs reflect current reality

- [ ] **Step 4: Subagent review flow for execution**

When implementing, use separate agents only after confirming execution mode:

- `explorer` reviewer: read-only scan of all old "实际提货"/`actual_pickups` references and report missed semantic mismatches.
- `worker A`: backend order service/routes/import and integration tests.
- `worker B`: calculation/coverage/trend read models and tests.
- `worker C`: frontend UI rename/edit/expired states and component tests.
- Final read-only reviewer: compare implementation against this plan and user requirements.

Workers must have disjoint write scopes. Main agent integrates results and reruns verification.

- [ ] **Step 5: Commit**

Run:

```bash
git status --short --branch
git add <changed files>
git commit -m "Refactor Stoka customer orders and forecast coverage"
```

The local `.git/hooks/post-commit` deploy hook should run automatically.

- [ ] **Step 6: Production verification**

After deploy:

```bash
curl -k -L -I --max-time 20 <shared-server-origin>/stoka/
curl -k -i --max-time 20 <shared-server-origin>/stoka/api/health
curl -k -i --max-time 20 <shared-server-origin>/stoka/api/me
ssh -i "/Users/junyu/DevProjects/SC Server Info/tencent cloud 1/keys/default.pem" <deploy-user>@<shared-server-host> \
  "cd <trada-remote-root>/apps/stoka && sudo docker compose --env-file .env ps"
```

Expected:

- `/stoka/` returns 200.
- `/stoka/api/health` returns `{"ok":true}`.
- unauthenticated `/stoka/api/me` returns 401.
- Stoka app container is Up.

## Suggested Execution Order

1. Customer order save/edit/expired backend contract.
2. Customer order entry UI and import/export wording.
3. Calculation engine order reservation and two-week alerts.
4. Coverage board and shortage worklist split.
5. SKU trend rename and forecast-balance wording.
6. Docs.
7. Full verification, reviewer pass, commit, deploy.

## Risks and Controls

- **Risk:** Renaming everything at once breaks backup/restore.
  - Control: Stage 1 keeps table name and only changes user-facing semantics.
- **Risk:** Orders accidentally decrement physical inventory.
  - Control: Add tests asserting inventory rows are unchanged after save/edit/import.
- **Risk:** Expired orders still influence forward warnings.
  - Control: Add calculation test with expired order and assert no forward coverage impact.
- **Risk:** Coverage and shortage pages remain conceptually mixed.
  - Control: Rename sections and add explicit formula text in UI and docs.
- **Risk:** Old "actual pickup" copy remains in templates or errors.
  - Control: repo-wide `rg` sweep before commit.
