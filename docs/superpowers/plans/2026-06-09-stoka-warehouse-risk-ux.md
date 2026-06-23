# Stoka Warehouse Risk UX Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Stoka's warehouse inventory view a risk-first replenishment workbench and make customer plan entry clearly distinguish the requested/preferred SKU from accepted substitute SKUs.

**Architecture:** Keep Stoka business data inside `apps/stoka/`. The backend continues to store inventory, shipments, plans, and allocations by concrete SKU, but the warehouse overview response also exposes product-family pool summaries for UI scanning. The frontend keeps the existing compact operations style, adding risk summary, filters, a warehouse/product-family matrix, row detail drawer, and clearer customer-plan helper copy.

**Tech Stack:** React + TypeScript + Vite, Express + TypeScript, PostgreSQL via existing Stoka services, Vitest + Testing Library + Supertest.

---

## File Structure

- Modify `apps/stoka/server/modules/warehouseInventory/warehouseInventoryService.ts`
  - Add product-family stock pool aggregation on top of existing SKU rows.
  - Treat the pool as a warehouse scanning aid, not as universal substitutability.
  - Only mark or describe a SKU as usable substitute when `same product_family + is_substitutable + customer binding` all hold.
  - Preserve existing SKU row shape for compatibility.
  - Return deterministic risk counts, shortage totals, affected-customer counts, earliest shortage, and suggested product labels.
- Modify `apps/stoka/tests/integration/warehouseInventory.test.ts`
  - Verify pool summaries group 土维艺/紫维艺 by product family without losing SKU-level traceability.
  - Verify current/future shortage totals and earliest shortage are deterministic.
  - Verify same-family but non-substitutable or not-customer-approved SKUs are not described as accepted substitutes.
- Modify `apps/stoka/src/types.ts`
  - Add `WarehouseInventorySummary` and `WarehouseInventoryPoolRow`.
  - Add product label/name fields where the UI needs to explain accepted substitutes.
- Modify `apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`
  - Default to risk-first sort.
  - Add summary metric strip.
  - Add risk segmented filter.
  - Add product-family pool table for warehouse scanning.
  - Keep SKU detail table but rename it as traceable SKU details.
  - Add a detail drawer-style panel for the selected pool/SKU row.
- Modify `apps/stoka/src/pages/entry/DemandPage.tsx`
  - Rename visible plan product field from `SKU` to `需求首选 SKU`.
  - Add a compact explanation of accepted substitute SKUs for the selected customer and product family.
  - Add the same wording for edit mode where helpful.
- Modify `apps/stoka/src/App.test.tsx`
  - Add UI coverage for warehouse inventory risk summary/filter and customer-plan substitute explanation.
- Modify `docs/domain/stoka-rules.md`
  - Clarify that customer plan SKU is the preferred/requested SKU, while customer-approved substitutable SKUs are the coverage pool.
- Modify `docs/user/stoka-user-guide.md`
  - Update operator-facing instructions for warehouse inventory and plan entry.
- Modify `docs/ui/trada-ui-design-system.md`
  - Update Stoka warehouse inventory UI rule from one plain SKU table to risk-first summary + pool scan + SKU traceability.

## Task 1: Backend Pool Summary

**Files:**
- Modify: `apps/stoka/server/modules/warehouseInventory/warehouseInventoryService.ts`
- Modify: `apps/stoka/src/types.ts`
- Test: `apps/stoka/tests/integration/warehouseInventory.test.ts`

- [ ] **Step 1: Add failing API expectations**
  - Extend `warehouseInventory.test.ts` to expect `summary` and `pools` in `/api/warehouse-inventory/overview`.
  - Scenario: WH-001 has 土维艺 and 紫维艺 in the same `product_family`; 塔斯汀 accepts both; another customer accepts only one. Assert the pool has:
    - one row for `WH-001 + 起酥油`
    - total current available = sum of family SKUs
    - current/future shortage totals from planned demand
    - affected customer count
    - product labels include both physical SKU rows for traceability
    - accepted coverage SKU labels for affected customers include only their customer-approved substitutable SKUs
    - `skuRows` or equivalent references preserve concrete SKU rows.
  - Add negative assertions:
    - same-family SKU with `is_substitutable = false` must still appear as a physical SKU in the pool but not as an accepted coverage SKU.
    - same-family SKU without `product_customer_bindings` for the affected demand customer must not be described as usable substitute for that customer.
    - SKU accepted only by an unaffected customer must not appear in the suggested action for affected customers.

- [ ] **Step 2: Run the failing test**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/warehouseInventory.test.ts`
  - Expected: FAIL because `summary`/`pools` do not exist yet.

- [ ] **Step 3: Implement backend aggregation**
  - In `warehouseInventoryService.ts`, after current `rows` are built:
    - calculate risk counts from product-family pool rows
    - group rows by `warehouseId + productFamily`
    - sum current available, future inbound, current shortage, future shortage
    - collect accepted customers, demand customers, SKU ids/names, and nearest shortage
    - create a suggested action focused on date, product family, shortage, and affected-customer-approved accepted coverage SKUs
    - expose physical `productLabels` separately from `acceptedSubstituteProductLabels`
  - Keep existing SKU rows unchanged.

- [ ] **Step 4: Add TypeScript response types**
  - Add `WarehouseInventorySummary` and `WarehouseInventoryPoolRow` to `apps/stoka/src/types.ts`.
  - Update `WarehouseInventoryOverview` to include `summary` and `pools`.

- [ ] **Step 5: Verify test passes**
  - Run: `npm --workspace ./apps/stoka run test:run -- tests/integration/warehouseInventory.test.ts`
  - Expected: PASS.

## Task 2: Warehouse Risk Workbench UI

**Files:**
- Modify: `apps/stoka/src/pages/workbench/WarehouseInventoryPage.tsx`
- Modify if needed: `apps/stoka/src/styles/tokens-controls.css`
- Test: `apps/stoka/src/App.test.tsx`

- [ ] **Step 1: Add failing UI expectations**
  - Add an App test that opens `warehouse_inventory`.
  - Mock `/api/warehouse-inventory/overview` with summary, pools, and rows.
  - Assert the page shows:
    - current shortage count
    - future shortage count
    - earliest shortage date
    - `当前缺口 / 未来缺口 / 只看需处理` filter controls
    - product-family pool row
    - pool count basis is product-family pool rows, not SKU rows
    - SKU detail row still visible.

- [ ] **Step 2: Run the failing UI test**
  - Run: `npm --workspace ./apps/stoka run test:run -- src/App.test.tsx`
  - Expected: FAIL until UI is implemented.

- [ ] **Step 3: Implement risk-first layout**
  - Add summary metric strip below filters.
  - Add risk segmented buttons.
  - Default sort pools and SKU rows by:
    - `critical`
    - `warning`
    - earliest shortage date
    - shortage quantity desc
    - warehouse/product label.
  - Add product-family pool table first and SKU traceability table second.
  - Add selected detail panel showing customer demand and accepted substitutes.

- [ ] **Step 4: Verify UI test passes**
  - Run: `npm --workspace ./apps/stoka run test:run -- src/App.test.tsx`
  - Expected: PASS.

## Task 3: Customer Plan Preferred SKU Copy

**Files:**
- Modify: `apps/stoka/src/pages/entry/DemandPage.tsx`
- Test: `apps/stoka/src/App.test.tsx`

- [ ] **Step 1: Add failing plan-entry UI expectation**
  - Add/extend an App test for the customer plan page.
  - Mock customer products where 土维艺 and 紫维艺 share a product family and are substitutable.
  - Assert the form label is `需求首选 SKU`.
  - Assert the helper text explains: selected SKU is used first, accepted substitute SKUs in the same product family can cover shortages.
  - Add cases for:
    - no substitute available
    - same-family SKU exists but is not substitutable
    - edit mode keeps the `编辑计划 SKU` control understandable as the preferred/requested SKU.

- [ ] **Step 2: Run the failing test**
  - Run: `npm --workspace ./apps/stoka run test:run -- src/App.test.tsx`
  - Expected: FAIL until copy/helpers are implemented.

- [ ] **Step 3: Implement copy and helper**
  - Rename label in new plan form.
  - Add a compact substitute summary derived from `customerProducts(data, customerId)` filtered by same `product_family` and `is_substitutable`.
  - Include selected SKU and same-family substitutable accepted SKUs.
  - Keep behavior unchanged: the selected product id remains the requested/preferred SKU sent to the backend.

- [ ] **Step 4: Verify test passes**
  - Run: `npm --workspace ./apps/stoka run test:run -- src/App.test.tsx`
  - Expected: PASS.

## Task 4: Documentation

**Files:**
- Modify: `docs/domain/stoka-rules.md`
- Modify: `docs/user/stoka-user-guide.md`
- Modify: `docs/ui/trada-ui-design-system.md`

- [ ] **Step 1: Update business rules**
  - State explicitly:
    - customer plan product is the requested/preferred SKU
    - accepted substitutable products are the coverage pool
    - exact SKU supply is tried first, then approved substitutes
    - physical stock remains SKU-specific.

- [ ] **Step 2: Update user guide**
  - Add warehouse inventory operating guidance.
  - Add plan-entry FAQ explaining 塔斯汀/土维艺/紫维艺.

- [ ] **Step 3: Update UI design system**
  - Define warehouse inventory as risk summary + product-family pool scan + SKU traceability.

- [ ] **Step 4: Check docs paths**
  - Run: `test -f docs/domain/stoka-rules.md && test -f docs/user/stoka-user-guide.md && test -f docs/ui/trada-ui-design-system.md`
  - Expected: exit 0.

## Task 5: Verification, Review, Commit, Deploy

**Files:**
- All changed files.

- [ ] **Step 1: Run focused tests**
  - Run:
    - `npm --workspace ./apps/stoka run test:run -- tests/integration/warehouseInventory.test.ts`
    - `npm --workspace ./apps/stoka run test:run -- src/App.test.tsx`

- [ ] **Step 2: Run Stoka verification**
  - Run:
    - `npm --workspace ./apps/stoka run lint`
    - `npm --workspace ./apps/stoka run test:run`
    - `npm --workspace ./apps/stoka run build`

- [ ] **Step 3: Subagent verification**
  - Dispatch a fresh reviewer with the plan path, diff summary, and verification commands.
  - Reviewer must inspect for:
    - no platform/shared business leakage
    - plan entry wording matches actual substitution behavior
    - warehouse UI still preserves SKU traceability
    - tests cover the changed behavior.

- [ ] **Step 4: Commit**
  - Run: `git status --short`
  - Run: `git add ...`
  - Run: `git commit -m "Improve Stoka warehouse risk UX"`

- [ ] **Step 5: Deploy**
  - The user has explicitly requested upload to the server after subagent verification; no additional approval gate is required in this thread.
  - Before deployment, run the automated UI tests above covering Stoka module entry, warehouse page, and plan entry copy.
  - Run: `scripts/ops/deploy-production.sh`
  - Online checks:
    - `curl -k -sS -o /tmp/trada-verify-stoka.html -w 'stoka:%{http_code}\n' --max-time 20 <shared-server-origin>/stoka/`
    - `curl -k -sS -o /tmp/trada-verify-stoka-health.json -w 'stoka_health:%{http_code}\n' --max-time 20 <shared-server-origin>/stoka/api/health`
    - `curl -k -sS -o /tmp/trada-verify-reserved-health.json -w 'reserved_health:%{http_code}\n' --max-time 20 <shared-server-origin><reserved-non-trada-health-route>`
