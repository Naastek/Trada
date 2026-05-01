# Source Status

Destination project root: `/Users/junyu/DevProjects/Trada`

Source roots:

- FormDesk: `/Users/junyu/DevProjects/Trada-pre`
- Stoka: `/Users/junyu/DevProjects/Stoka`

## FormDesk Source State

Command:

```bash
git -C /Users/junyu/DevProjects/Trada-pre -c core.quotePath=false status --short --branch
```

Output:

```text
## No commits yet on main
?? .env.example
?? .gitignore
?? README.md
?? docs/
?? eslint.config.js
?? index.html
?? outputs/
?? package-lock.json
?? package.json
?? server/
?? shared/
?? src/
?? tmp/
?? tsconfig.app.json
?? tsconfig.json
?? tsconfig.server.json
?? vite.config.ts
?? 腾讯云密钥/
```

Notes:

- FormDesk has no initial commit, so its working tree is treated as source material.
- Generated output folders and credential folders are excluded during copy.

## Stoka Source State

Command:

```bash
git -C /Users/junyu/DevProjects/Stoka -c core.quotePath=false status --short --branch
```

Output:

```text
## main
 M docs/superpowers/specs/2026-04-29-stoka-mvp-design.md
 M drizzle/meta/_journal.json
 M server/db/schema.ts
 M server/db/schemaSql.ts
 M server/db/seed.ts
 M server/modules/calculation/calculationEngine.test.ts
 M server/modules/calculation/calculationEngine.ts
 M server/modules/demand/demandRoutes.ts
 M server/modules/demand/demandService.ts
 M server/modules/inventory/inventoryRoutes.ts
 M server/modules/inventory/inventoryService.ts
 M server/modules/masterData/masterDataService.ts
 M server/modules/shipment/shipmentRoutes.ts
 M server/modules/shipment/shipmentService.ts
 M src/App.css
 M src/App.tsx
 M tests/integration/masterData.test.ts
 M tests/integration/operationsApi.test.ts
 M tests/integration/schema.test.ts
 M tests/integration/seed.test.ts
?? drizzle/0003_dc_demand_split_ratio.sql
?? drizzle/0004_remove_inventory_batch_no.sql
?? drizzle/0005_normalize_inventory_unallocated_qty.sql
?? src/customerDcRouteTable.test.ts
?? src/customerDcRouteTable.ts
?? src/demandBulkSelection.test.ts
?? src/demandBulkSelection.ts
?? src/inventoryTable.test.ts
?? src/inventoryTable.ts
?? src/shipmentTable.test.ts
?? src/shipmentTable.ts
?? src/tableControls.test.ts
?? src/tableControls.ts
```

Tracked diff:

- `/Users/junyu/DevProjects/Trada/docs/migration/2026-04-30-stoka-working-tree.diff`
- Line count: 6263

Untracked Stoka files, not included in `git diff`:

```text
drizzle/0003_dc_demand_split_ratio.sql
drizzle/0004_remove_inventory_batch_no.sql
drizzle/0005_normalize_inventory_unallocated_qty.sql
src/customerDcRouteTable.test.ts
src/customerDcRouteTable.ts
src/demandBulkSelection.test.ts
src/demandBulkSelection.ts
src/inventoryTable.test.ts
src/inventoryTable.ts
src/shipmentTable.test.ts
src/shipmentTable.ts
src/tableControls.test.ts
src/tableControls.ts
```
