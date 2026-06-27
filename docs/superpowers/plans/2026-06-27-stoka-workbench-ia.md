# Stoka Workbench IA Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Rework Stoka so the inventory analysis experience centers on `全盘透视`, keeps the existing trend chart, and moves overlapping inventory views into contextual workbench tabs/drilldowns instead of sidebar-level pages.

**Architecture:** Keep the existing page components and API contracts. Change only the frontend IA layer: navigation, active-view defaults, workbench tab composition, page copy, tests, and docs. Do not change Stoka data, backend routes, migrations, seed, auth, or permissions.

**Tech Stack:** React 19, TypeScript, Vite, Vitest, Testing Library, lucide-react, Trada UI primitives.

---

## File Structure

- Modify `frontend/apps/stoka/src/navigation.ts`: sidebar groups, labels, legacy active-view fallback, default view.
- Modify `frontend/apps/stoka/src/navigation.test.ts`: lock the new IA contract.
- Modify `frontend/apps/stoka/src/App.tsx`: add a workbench subview wrapper for `总览 / 矩阵 / 仓库产品池`; hide redundant sidebar entries while keeping drilldown routes.
- Modify `frontend/apps/stoka/src/App.test.tsx`: update expected default heading, sidebar labels, drilldown labels, and legacy stored-view behavior.
- Modify `frontend/apps/stoka/src/designMode.test.tsx`: verify design-mode full matrix default and internal workbench tabs.
- Modify `frontend/apps/stoka/src/pages/analytics/ResultPage.tsx`: rename `补货建议` to `补货队列` and keep actions.
- Modify `frontend/apps/stoka/src/pages/analytics/ResultPage.test.tsx`: update page-title and summary-label assertions.
- Modify `frontend/apps/stoka/src/pages/analytics/InventoryTimelinePage.tsx`: rename page to `SKU 时间线`; keep the chart and table.
- Modify `frontend/apps/stoka/src/pages/analytics/InventoryTimelinePage.test.tsx`: update chart/page labels only where necessary.
- Modify `frontend/apps/stoka/src/pages/workbench/FullMatrixPage.tsx`: update drilldown button copy from `看库存走势` to `看 SKU 时间线` and `看补货建议` to `看补货队列`.
- Modify `frontend/apps/stoka/src/pages/workbench/FullMatrixPage.test.tsx`: update corresponding button-label assertions.
- Modify `frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`: rename page title from `仓库库存` to `仓库产品池`.
- Modify `frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.test.tsx`: update accessible labels/title assertions.
- Modify `frontend/apps/stoka/src/designMode.ts`: if fixture routing references old labels, preserve API payload but keep UI labels aligned.
- Modify `README.md`, `frontend/apps/stoka/README.md`, `docs/domain/stoka-rules.md`, `docs/ui/trada-ui-design-system.md`: update user-facing descriptions to the new IA.

## Product/UI Guardrails

- `全盘透视` is the default decision cockpit.
- `供货总览` remains as the `总览` workbench subview.
- `仓库库存` becomes `仓库产品池` and remains as a workbench subview.
- `库存走势` becomes `SKU 时间线`; it remains available from matrix and queue drilldowns, not the sidebar.
- `补货建议` becomes `补货队列`; it remains a sidebar-level action list because it is a distinct daily execution task.
- Keep the existing chart visualization, matrix, tables, drawers, and compact operational density.
- Use Trada shell/nav styles and existing primitives. Do not create a marketing layout, hero, decorative palette, or new chart library.

## Task 1: Navigation Contract

**Files:**
- Modify: `frontend/apps/stoka/src/navigation.ts`
- Modify: `frontend/apps/stoka/src/navigation.test.ts`

- [ ] **Step 1: Write failing navigation tests**

Expected new assertions:

```ts
expect(navGroups.find((group) => group.label === '工作台')?.items.map((item) => item.label)).toEqual([
  '全盘透视',
  '补货队列',
])
expect(navGroups.map((group) => group.label)).not.toContain('库存信息')
expect(canAccessView('coverage_board', 'admin')).toBe(false)
expect(canAccessView('warehouse_inventory', 'admin')).toBe(false)
expect(canAccessView('sku_trend', 'admin')).toBe(false)
expect(canAccessView('full_matrix', 'admin')).toBe(true)
```

- [ ] **Step 2: Run red test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- navigation.test.ts
```

Expected: FAIL because current navigation still exposes `供货总览 / 库存信息 / 库存走势`.

- [ ] **Step 3: Implement navigation**

Change `navGroups` so `工作台` contains only `full_matrix` label `全盘透视` and `shortage_worklist` label `补货队列`. Remove the `库存信息` group. Change `defaultActiveView` to `full_matrix`.

- [ ] **Step 4: Add legacy fallback**

In `readStoredActiveView`, map legacy stored/sidebar views to the new stable entry:

```ts
const legacyWorkbenchViews = new Set(['coverage_board', 'warehouse_inventory', 'sku_trend'])
const requestedView = urlView || localStorage.getItem(activeViewStorageKey(user))
const storedView = requestedView && legacyWorkbenchViews.has(requestedView) ? defaultActiveView : requestedView
```

- [ ] **Step 5: Run green test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- navigation.test.ts
```

Expected: PASS.

## Task 2: Workbench Tabs And Drilldown Composition

**Files:**
- Modify: `frontend/apps/stoka/src/App.tsx`
- Modify: `frontend/apps/stoka/src/App.test.tsx`
- Modify: `frontend/apps/stoka/src/designMode.test.tsx`

- [ ] **Step 1: Write failing app tests**

Add/adjust assertions:

```ts
expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
expect(within(mainNav).getByRole('button', { name: '补货队列' })).toBeInTheDocument()
expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
expect(screen.getByRole('tab', { name: '仓库产品池' })).toBeInTheDocument()
```

Also update legacy stored-view tests:

```ts
window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'coverage_board')
expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
```

- [ ] **Step 2: Run red test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- App.test.tsx designMode.test.tsx
```

Expected: FAIL because tabs and labels do not exist yet.

- [ ] **Step 3: Implement `SupplyWorkbenchView`**

In `App.tsx`, add local state:

```ts
const [workbenchSubview, setWorkbenchSubview] = useState<'overview' | 'matrix' | 'warehouse_pool'>('matrix')
```

Create a small component or render helper that shows a `role="tablist"` with `总览 / 矩阵 / 仓库产品池`, then renders:

- `overview` -> `CoverageBoardPage`
- `matrix` -> `FullMatrixPage`
- `warehouse_pool` -> `WarehouseInventoryPage`

Use existing callbacks so `补货队列` and `SKU 时间线` drilldowns still call `setActiveView('shortage_worklist')` and `setActiveView('sku_trend')`.

- [ ] **Step 4: Keep hidden drilldowns renderable**

Leave switch cases for `shortage_worklist` and `sku_trend`. Remove direct sidebar access but do not remove lazy imports or components.

- [ ] **Step 5: Run green test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- App.test.tsx designMode.test.tsx
```

Expected: PASS.

## Task 3: Page Copy And Preserved Trend Chart

**Files:**
- Modify: `frontend/apps/stoka/src/pages/analytics/ResultPage.tsx`
- Modify: `frontend/apps/stoka/src/pages/analytics/ResultPage.test.tsx`
- Modify: `frontend/apps/stoka/src/pages/analytics/InventoryTimelinePage.tsx`
- Modify: `frontend/apps/stoka/src/pages/analytics/InventoryTimelinePage.test.tsx`
- Modify: `frontend/apps/stoka/src/pages/workbench/FullMatrixPage.tsx`
- Modify: `frontend/apps/stoka/src/pages/workbench/FullMatrixPage.test.tsx`
- Modify: `frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`
- Modify: `frontend/apps/stoka/src/pages/workbench/WarehouseInventoryPage.test.tsx`

- [ ] **Step 1: Write failing copy tests**

Expected labels:

```ts
expect(await screen.findByRole('heading', { name: '补货队列' })).toBeInTheDocument()
expect(await screen.findByRole('heading', { name: 'SKU 时间线' })).toBeInTheDocument()
expect(await screen.findByRole('heading', { name: '仓库产品池' })).toBeInTheDocument()
expect(screen.getByRole('img', { name: '库存时间线交互图' })).toBeInTheDocument()
expect(within(drawer).getByRole('button', { name: /看 SKU 时间线/ })).toBeInTheDocument()
```

- [ ] **Step 2: Run red test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- ResultPage.test.tsx InventoryTimelinePage.test.tsx FullMatrixPage.test.tsx WarehouseInventoryPage.test.tsx
```

Expected: FAIL on old labels.

- [ ] **Step 3: Rename page copy only**

Do not remove chart code. Only update user-facing labels:

- `补货建议` -> `补货队列`
- `补货建议概览` -> `补货队列概览`
- `库存走势` -> `SKU 时间线`
- `库存走势交互图` -> `库存时间线交互图`
- `仓库库存` -> `仓库产品池`

- [ ] **Step 4: Run green test**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run -- ResultPage.test.tsx InventoryTimelinePage.test.tsx FullMatrixPage.test.tsx WarehouseInventoryPage.test.tsx
```

Expected: PASS.

## Task 4: Docs And Validation

**Files:**
- Modify: `README.md`
- Modify: `frontend/apps/stoka/README.md`
- Modify: `docs/domain/stoka-rules.md`
- Modify: `docs/ui/trada-ui-design-system.md`

- [ ] **Step 1: Update docs**

Replace descriptions that say Stoka has sidebar-level `供货总览 / 仓库库存 / 库存走势` with the new current state: `全盘透视` is the cockpit; `总览` and `仓库产品池` are workbench subviews; `SKU 时间线` is a drilldown; `补货队列` is the action list.

- [ ] **Step 2: Run targeted checks**

Run:

```bash
npm --workspace ./frontend/apps/stoka run test:run
npm --workspace ./frontend/apps/stoka run lint
npm --workspace ./frontend/apps/stoka run build
git diff --check
```

Expected: PASS.

- [ ] **Step 3: Browser QA**

Run Stoka design-mode frontend:

```bash
VITE_DESIGN_MODE=true npm --workspace ./frontend/apps/stoka run dev -- --host 127.0.0.1 --port 5175
```

Validate:

- `/trada/stoka/` opens `全盘透视`.
- Sidebar shows `工作台: 全盘透视 / 补货队列`.
- Sidebar does not show `库存信息`, `仓库库存`, or `库存走势`.
- Workbench tabs switch between `总览`, `矩阵`, and `仓库产品池`.
- Matrix drilldown opens `看 SKU 时间线` and renders the trend chart.
- Mobile menu exposes the same reduced top-level IA without layout overlap.

- [ ] **Step 4: Commit**

Run:

```bash
git status --short
git add README.md frontend/apps/stoka docs/domain/stoka-rules.md docs/ui/trada-ui-design-system.md docs/superpowers/plans/2026-06-27-stoka-workbench-ia.md
git commit -m "feat(stoka): consolidate inventory workbench navigation"
```

- [ ] **Step 5: Deploy**

Run the existing production script after commit:

```bash
scripts/ops/deploy-production.sh
```

The script uses `git archive HEAD`, so the commit must exist before deployment.

- [ ] **Step 6: Online verification**

Use the public origin from the shared server information directory and verify:

```bash
curl -sS -o /tmp/verify-stoka.html -w 'stoka:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/"
curl -sS -o /tmp/verify-stoka-health.json -w 'stoka_health:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/api/health"
curl -sS -o /tmp/verify-stoka-me.json -w 'stoka_me:%{http_code}\n' "$TRADA_PUBLIC_ORIGIN/trada/stoka/api/me"
```

Expected: `stoka:200`, `stoka_health:200`, `stoka_me:401` when unauthenticated.

## Self-Review

- Spec coverage: covers sidebar consolidation, full-matrix default, preserved trend chart, merged old page content as workbench tabs/drilldowns, tests, browser QA, commit, deploy.
- Placeholder scan: no `TBD`/`TODO` placeholders.
- Type consistency: subview keys are `overview | matrix | warehouse_pool`; active view ids keep existing `full_matrix | shortage_worklist | sku_trend`.
