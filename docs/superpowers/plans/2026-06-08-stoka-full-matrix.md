# Stoka Full Matrix Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a read-only `全盘透视` Stoka workbench page that scans customer x SKU x warehouse inventory risk across future weeks or days.

**Architecture:** Add a backend inspection aggregation endpoint that rolls inventory, shipments, customer orders, customer plans, shortages, and alerts into bounded matrix rows. Add a React workbench page that renders a dense horizontal matrix, summary stats, metric/risk filters, and drill-down navigation into existing shortage and trend pages. Preserve current plan semantics: customer plans post only on `plan_start_date`, not as daily averages.

**Tech Stack:** Express + TypeScript, PostgreSQL SQL queries through `Queryable`, React + TypeScript + Vite, Vitest, Supertest, Testing Library, existing Stoka components and CSS tokens.

---

## Files

- Modify: `docs/superpowers/specs/2026-06-05-stoka-full-matrix-design.md`
  - Keep the spec aligned with the current plan-start-date calculation model.
- Modify: `apps/stoka/server/modules/inspection/inspectionService.ts`
  - Add full-matrix query validation, period generation, row aggregation, risk filtering, and response DTO.
- Modify: `apps/stoka/server/modules/inspection/inspectionRoutes.ts`
  - Add `GET /api/inspection/full-matrix`.
- Create: `apps/stoka/tests/integration/fullMatrix.test.ts`
  - Cover API validation, plan-start-date posting, SKU isolation, and read-only access.
- Create: `apps/stoka/src/pages/workbench/FullMatrixPage.tsx`
  - Render full-matrix filters, summary, matrix, drill drawer, and navigation callbacks.
- Modify: `apps/stoka/src/navigation.ts`
  - Add `full_matrix` under `工作台` after `供货总览`.
- Modify: `apps/stoka/src/App.tsx`
  - Route `full_matrix` to `FullMatrixPage`.
- Modify: `apps/stoka/src/styles/workbench.css`
  - Add full-matrix table, filter, cell, and drawer styles using existing tokens.
- Modify: `apps/stoka/src/App.test.tsx`
  - Cover navigation entry, default 6-week matrix, plan-start-date display, drill actions, and page fallback behavior.
- Modify: `docs/user/stoka-user-guide.md`
  - Document `全盘透视` in the workbench flow.
- Modify: `docs/domain/stoka-rules.md`
  - Update UI rules to include the fourth workbench path.
- Modify: `docs/ui/trada-ui-design-system.md`
  - Update the Stoka workbench note to include `全盘透视`.

## Task 1: Backend API Tests

**Files:**
- Create: `apps/stoka/tests/integration/fullMatrix.test.ts`

- [x] **Step 1: Write failing integration tests**

Test cases:

```ts
// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

describe('full matrix inspection', () => {
  it('aggregates customer plan only on the plan start week', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query('delete from actual_pickups')
    await pool.query('delete from shipments')
    await pool.query('delete from inventories')
    await pool.query('delete from customer_plans')

    await agent.post('/api/customer-plans').send({
      id: 'PLAN-FULL-MATRIX-MONTH',
      customerId: 'CUST-001',
      productId: 'SKU-001',
      planStartDate: '2026-06-01',
      planEndDate: '2026-06-30',
      totalQtyTon: 300,
      planningBufferPct: 100,
      splits: [{ warehouseId: 'WH-001', splitQtyTon: 300 }],
    }).expect(201)
    await agent.post('/api/inventories').send({
      id: 'INV-FULL-MATRIX',
      warehouseId: 'WH-001',
      productId: 'SKU-001',
      onHandQtyTon: 200,
    }).expect(201)

    const response = await agent
      .get('/api/inspection/full-matrix?from=2026-06-01&to=2026-06-21&grain=week')
      .expect(200)

    const row = response.body.rows.find((item: { rowKey: string }) => item.rowKey === 'CUST-001::SKU-001::WH-001')
    expect(row).toBeTruthy()
    expect(response.body.planPostingMode).toBe('plan_start_date')
    expect(row.cells['2026-06-01'].plannedQtyTon).toBe('300.000')
    expect(row.cells['2026-06-01'].projectedBalanceQtyTon).toBe('-100.000')
    expect(row.cells['2026-06-08'].plannedQtyTon).toBe('0.000')
    expect(row.cells['2026-06-15'].plannedQtyTon).toBe('0.000')
  })

  it('rejects ranges that are too wide for the selected grain', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await agent
      .get('/api/inspection/full-matrix?from=2026-01-01&to=2026-05-01&grain=day')
      .expect(400)
  })
})
```

- [x] **Step 2: Run tests and verify RED**

Run:

```bash
npm --workspace ./apps/stoka run test:run -- apps/stoka/tests/integration/fullMatrix.test.ts
```

Expected: failure because `/api/inspection/full-matrix` does not exist.

## Task 2: Backend Full Matrix Service

**Files:**
- Modify: `apps/stoka/server/modules/inspection/inspectionService.ts`
- Modify: `apps/stoka/server/modules/inspection/inspectionRoutes.ts`

- [x] **Step 1: Implement query validation and period generation**

Add exported `getFullMatrix(pool, query)` with:

- `from` and `to` required date-only values.
- `grain` default `week`, allowed `week | day`.
- `day` max 92 days.
- `week` max 13 ISO weeks.
- response periods keyed by period start date, e.g. `2026-06-01`.

- [x] **Step 2: Implement row aggregation**

Aggregate rows by `customer_id::product_id::warehouse_id`.

Include active rows from:

- `customer_plan_splits` joined to active `customer_plans`, customers, products, warehouses, product_customer_bindings.
- `actual_pickups` with `status = 'posted'`.
- `inventories` with `status = 'normal'`.
- `shipments` with status not `cancelled/deleted`.
- open `alerts`.
- current `shortages`.

For each period:

- opening balance starts from current inventory for the row.
- inbound adds when expected warehouse date is within the period.
- orders subtract when outbound date is within the period.
- planned and buffered planned add only when `plan_start_date` is within the period.
- projected balance = previous balance + inbound - customer orders - max(planned - customer orders, 0).
- buffered planned is returned for risk explanation and shortage alignment, but is not double-counted into the projected-balance trend.
- runway days = projected balance / daily consumption when daily consumption > 0, else null.
- status derives from shortage, alert severity, and projected balance.

- [x] **Step 3: Implement filters and row caps**

Support comma-separated `customerIds`, `productIds`, `warehouseIds`, `riskOnly`.

Sort rows by:

1. nearest risk level P0/P1/P2/P3,
2. lowest projected balance,
3. customer name,
4. product name,
5. warehouse name.

Cap unfiltered response at 300 rows and return `truncated` plus `totalRowCount`.

- [x] **Step 4: Add route**

In `createInspectionRoutes`, add:

```ts
router.get('/inspection/full-matrix', requireAuth, async (request, response, next) => {
  try {
    response.json(await getFullMatrix(request.pool, request.query as Record<string, unknown>))
  } catch (error) {
    next(error)
  }
})
```

- [x] **Step 5: Run backend tests and verify GREEN**

Run:

```bash
npm --workspace ./apps/stoka run test:run -- apps/stoka/tests/integration/fullMatrix.test.ts
```

Expected: pass.

## Task 3: Frontend Tests

**Files:**
- Modify: `apps/stoka/src/App.test.tsx`

- [x] **Step 1: Add failing UI tests**

Add tests that:

- Mock `/api/inspection/full-matrix?...`.
- Assert `全盘透视` appears under `工作台`.
- Click `全盘透视` and assert heading `全盘透视`.
- Assert default label includes `6 周` or the mocked six week periods.
- Assert `计划量` appears only in the first mocked week cell.
- Click a risk cell and assert drawer contains `看补货清单` and `看库存走势`.

- [x] **Step 2: Run UI tests and verify RED**

Run:

```bash
npm --workspace ./apps/stoka run test:run -- apps/stoka/src/App.test.tsx
```

Expected: failure because `full_matrix` page and nav do not exist.

## Task 4: Frontend Page and Navigation

**Files:**
- Create: `apps/stoka/src/pages/workbench/FullMatrixPage.tsx`
- Modify: `apps/stoka/src/navigation.ts`
- Modify: `apps/stoka/src/App.tsx`

- [x] **Step 1: Add page component**

Implement `FullMatrixPage` with:

- local state for `from`, `to`, `grain`, `riskOnly`, `metric`.
- default from `todayLocalDate()`, to `addDays(today, 41)`, grain `week`.
- API call to `/api/inspection/full-matrix`.
- `StatGrid` summary.
- compact filter `Panel`.
- horizontal table using `full-matrix-table`.
- `DrillDrawer` with current row/cell metrics.

- [x] **Step 2: Add navigation and routing**

- Add `ScanSearch` or `Table2` lucide icon import in `navigation.ts`.
- Add `{ id: 'full_matrix', label: '全盘透视', icon: ... }` after `供货总览`.
- Import `FullMatrixPage` in `App.tsx`.
- Add switch case:

```tsx
case 'full_matrix':
  return (
    <FullMatrixPage
      onOpenShortage={(context) => {
        setAnalysisContext(context)
        setActiveView('shortage_worklist')
      }}
      onOpenTrend={(context) => {
        setAnalysisContext(context)
        setActiveView('sku_trend')
      }}
      onOpenShipments={() => setActiveView('shipments')}
    />
  )
```

- [x] **Step 3: Run UI tests and verify GREEN**

Run:

```bash
npm --workspace ./apps/stoka run test:run -- apps/stoka/src/App.test.tsx
```

Expected: pass.

## Task 5: Styling and Documentation

**Files:**
- Modify: `apps/stoka/src/styles/workbench.css`
- Modify: `docs/user/stoka-user-guide.md`
- Modify: `docs/domain/stoka-rules.md`
- Modify: `docs/ui/trada-ui-design-system.md`

- [x] **Step 1: Add full-matrix CSS**

Add:

- `.full-matrix-controls`
- `.full-matrix-table-wrap`
- `.full-matrix-table`
- `.full-matrix-cell`
- status variants using existing coverage token variables
- responsive horizontal scroll behavior

- [x] **Step 2: Update docs**

Update Stoka workbench docs to list:

```text
供货总览 -> 全盘透视 -> 补货清单 -> 库存走势
```

Document that `全盘透视` posts customer plans on plan start date.

- [x] **Step 3: Run doc/path checks**

Run:

```bash
test -f docs/user/stoka-user-guide.md && test -f docs/domain/stoka-rules.md && test -f docs/ui/trada-ui-design-system.md && rg -n "全盘透视" docs/user/stoka-user-guide.md docs/domain/stoka-rules.md docs/ui/trada-ui-design-system.md
```

Expected: command exits 0 and shows the new docs references.

## Task 6: Final Verification and Deployment

**Files:**
- All changed files.

- [x] **Step 1: Run targeted Stoka verification**

Run:

```bash
npm --workspace ./apps/stoka run test:run -- apps/stoka/tests/integration/fullMatrix.test.ts apps/stoka/src/App.test.tsx
npm --workspace ./apps/stoka run lint
npm --workspace ./apps/stoka run build
```

Expected: all commands exit 0.

- [x] **Step 2: Use subagent review**

Dispatch a fresh subagent to review:

- backend API correctness against spec,
- UI/route integration,
- data boundary and auth risks,
- test coverage.

Fix any actionable issues and rerun verification.

- [x] **Step 3: Commit**

Run:

```bash
git status --short
git add docs/superpowers/specs/2026-06-05-stoka-full-matrix-design.md docs/superpowers/plans/2026-06-08-stoka-full-matrix.md apps/stoka docs/user/stoka-user-guide.md docs/domain/stoka-rules.md docs/ui/trada-ui-design-system.md
git commit -m "feat(stoka): add full matrix workbench"
```

Expected: commit succeeds. The repository post-commit hook may deploy/build Stoka.

## Notes

- Do not use root `/api/*` as a new cross-module default; Stoka routes remain under Stoka's `/api` server scope and production proxy maps them under `/stoka/api/*`.
- Do not add platform/auth persistence.
- Do not add writes from `全盘透视`.
- Do not reintroduce daily-average customer plan logic.
