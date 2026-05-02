# Stoka Parameter Defaults And Demand Range Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Stoka default parameters belong to the modules that consume them, and move customer demand period entry from global parameter management into each demand record.

**Architecture:** Keep `parameters` as editable defaults only for behavior that is actually consumed by a module. Store per-demand start and end dates on `demand_plans`; keep `demand_date` as the calculation required date. Use parameter defaults to prefill future-supply lead times and customer DC safety stock ratio while preserving per-record manual overrides.

**Tech Stack:** TypeScript, React, Express, Postgres/pg-mem, Vitest, Drizzle migrations.

---

### Task 1: Demand Period Per Demand

**Files:**
- Modify: `apps/stoka/server/db/schema.ts`
- Modify: `apps/stoka/server/db/schemaSql.ts`
- Create: `apps/stoka/drizzle/0008_demand_period_defaults_cleanup.sql`
- Modify: `apps/stoka/drizzle/meta/_journal.json`
- Modify: `apps/stoka/server/modules/demand/demandService.ts`
- Modify: `apps/stoka/server/modules/demand/demandRoutes.ts`
- Modify: `apps/stoka/src/App.tsx`
- Test: `apps/stoka/tests/integration/operationsApi.test.ts`
- Test: `apps/stoka/tests/integration/schema.test.ts`

- [ ] Write failing API and schema tests for `demand_start_date` and `demand_end_date`.
- [ ] Add migration/schema columns and route selection.
- [ ] Update demand creation/update/historical forecast to accept start/end dates and reject end before start.
- [ ] Update UI demand forms and tables to show/edit start/end dates.
- [ ] Run focused tests.

### Task 2: Module-Owned Default Parameters

**Files:**
- Modify: `apps/stoka/server/modules/parameters/parameterService.ts`
- Modify: `apps/stoka/server/modules/masterData/masterDataService.ts`
- Modify: `apps/stoka/server/modules/shipment/shipmentService.ts`
- Modify: `apps/stoka/src/App.tsx`
- Test: `apps/stoka/tests/integration/parameters.test.ts`
- Test: `apps/stoka/tests/integration/operationsApi.test.ts`

- [ ] Write failing tests that parameter defaults are consumed by future-supply and new customer DC records.
- [ ] Add typed helper to read multiple parameter defaults.
- [ ] Prefill UI forms from parameters instead of hardcoded values.
- [ ] Persist omitted future-supply lead-time fields from parameter defaults.
- [ ] Use `safety_stock_ratio` as the default for new customer DC safety stock percent.

### Task 3: Remove Unused Global Parameters

**Files:**
- Modify: `apps/stoka/server/db/seed.ts`
- Modify: `apps/stoka/src/App.tsx`
- Test: `apps/stoka/tests/integration/parameters.test.ts`
- Test: `apps/stoka/tests/integration/seed.test.ts`

- [ ] Remove `planning_horizon_days`, `safety_stock_days`, and `shipment_delay_alert_days` from default seed data.
- [ ] Add seed cleanup so existing databases no longer show unused global parameters.
- [ ] Rename `safety_stock_ratio` label to `默认安全库存比例`.
- [ ] Update tests so parameter management only exposes active defaults.

### Task 4: Verification And Review

**Files:**
- Review all modified files.

- [ ] Run Stoka focused integration tests.
- [ ] Run Stoka frontend tests or build for type/UI coverage.
- [ ] Dispatch subagent review against the final diff.
- [ ] Fix all valid review findings and rerun verification.
