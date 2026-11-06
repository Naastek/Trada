# Stoka API

Stoka API owns Stoka's PostgreSQL data, role permissions, operation logs, backups, customer/product/warehouse master data, plans, orders, inventory, shipments, calculation results, and import/export flows.

PassAuth platform administrators always receive the effective Stoka `admin` role, all Stoka permissions, and unrestricted customer scope. Stoka-local roles, overrides, and scopes remain authoritative for ordinary accounts.

These business records must not move into FormDesk, Platform/PassAuth, `trada/foundation/shared`, or `trada/foundation/contracts`.

Stoka owns a dedicated Feishu Bitable connector. Configure it in Stoka system settings (`?view=settings&section=feishu`); `STOKA_FEISHU_*` env vars are fallback only. Do not reuse Seal or Expenses credentials. Mock mode is development/test only; production rejects it and placeholder secrets.

Stoka reads its configured Feishu Bitable plan/order source and Feishu Sheets inventory/in-transit source automatically once each day at 09:00 Asia/Shanghai. Starting the API never starts a refresh. At other times, a user must explicitly use the source's manual synchronization flow; entering or hard-refreshing Stoka does not read Feishu. The two sources run independently, use their existing full-batch validation and transaction guards, and leave a system audit record for success, failure, or an unconfigured source. A successful source transaction then recalculates Stoka and emits a data-change event only after commit. The retired authenticated `POST /api/feishu-bitable/login-sync` endpoint returns 410 and performs no read or write.

## Local Run

```bash
npm --workspace ./backend/apps/stoka run dev
```

Default API port is `3000`. Configure server-only values in `backend/apps/stoka/.env` from `.env.example`.

For local full-stack development from the repo root:

```bash
npm run dev:stoka
```

## Folio common-master integration

When `FOLIO_SERVICE_TOKEN` is configured, local development defaults `FOLIO_API_BASE_URL` to `http://127.0.0.1:8797`. Docker and production must set `FOLIO_API_BASE_URL` explicitly to an HTTPS, host-gateway, or private-network Folio address; do not use a container-local loopback address. The service token is dedicated to Folio and is not a PassAuth credential.

Products, customers, and warehouses are created and named only through Folio. Stoka rejects their old `POST`, common-field `PATCH`, and `DELETE` endpoints with 409. Folio normal synchronization automatically receives supported identities through service-authenticated `POST /internal/folio/ensure/:resource`; incomplete warehouse or mass facts enter `/api/folio-intake` without fictitious business defaults. Pending or Folio-archived sources cannot be selected for new business.

Stoka-only settings remain available with `config.master_data.write`: `PATCH /api/products/:id/business-settings` permits only `productFamily`, `specificationNotes`, `shelfLifeDays`, and `minProductionQty`; `PATCH /api/warehouses/:id/business-settings` permits only `portName` and `warehouseType`. Product-customer relations remain Stoka business configuration. These writes retain Stoka audit records.

## Production static files

The production container contains the Stoka API and migrations only. The release controller builds Stoka Web once on the host, keeps the active files in the `live` child of a dedicated stable host directory, and passes that parent as `STOKA_STATIC_PARENT` to Docker Compose. Compose mounts the parent read-only at `/app/frontend-static`; the API serves `/app/frontend-static/live` through the existing Stoka routes.

The parent directory itself must stay in place. Frontend cutover replaces only its `live` child, so the running container resolves the new directory without a restart. A frontend-only release therefore does not run Stoka migrations or seed; those still run when the application container starts. The production path is supplied by the repository-external deploy environment and must not be added to this repository.

## Database Commands

```bash
npm --workspace ./backend/apps/stoka run db:generate
npm --workspace ./backend/apps/stoka run db:migrate
npm --workspace ./backend/apps/stoka run db:seed
```

## Validation

Read-only supply-demand table endpoints use `/trada/stoka/api/inspection/supply-demand-table/{query,detail,export}` with independent permission and customer-scope checks. Snapshot, forecast, export and isolated acceptance details: supply-demand table.

```bash
npm --workspace ./backend/apps/stoka run test:run
npm --workspace ./backend/apps/stoka run lint
npm --workspace ./backend/apps/stoka run build
```

Tests use isolated fork workers, at most two files at a time, while cases within a file remain serial. Setting either `STOKA_PRODUCT_UNITS_TEST_DATABASE_URL` or `STOKA_FEISHU_INVENTORY_TEST_DATABASE_URL` keeps file execution serial for dedicated PostgreSQL acceptance. To reproduce a failure serially, append `-- --fileParallelism=false` to `test:run`; the same tests and timeouts still apply.

HTTP fixtures bind random ports on `127.0.0.1`. Their registry waits for all close attempts before reporting failures, including concurrent cleanup calls; a failed server that remains listening stays registered for retry. Fixture regressions check port ownership, active-response draining and real login cookie isolation between two apps with the same account ID. Close test servers before releasing their database or backup directory.

Full business rules are in [Stoka rules](../../../docs/domain/stoka-rules.md).

## Current allocation and retired runtime paths

The production allocation path is `exactSkuAllocation`: it consumes supply only from the same port warehouse and physical SKU, in deterministic date/source order. Customer substitute preferences remain reference configuration and do not participate in automatic allocation, shortage calculation, or historical replay.

Plans already carry their port warehouse from the current Feishu source. The retired local split-template service and its Excel import path have no live caller; their old API boundary remains a 410 response. Seeding no longer creates default split templates. It preserves existing template tables, records, seed markers, and other historical evidence without reading them into current planning.

The retired standalone inventory-sync modal has likewise been removed. The current authenticated manual path is the global “同步飞书” action; it remains responsible for reporting the independent plan/order and inventory/transit source outcomes.

## Backup test isolation

Test servers create a distinct operating-system temporary backup directory for each fixture or backup integration case and remove it in `afterEach`. This is test-only filesystem isolation: it does not alter the configured production backup directory, its retention policy, or backup contents.

## Feishu-only source retirement acceptance

Stock and transit only read the confirmed batch of the current Feishu Sheets connection; plans and orders only read source keys bound to the currently configured Bitable and table IDs. Legacy demo/manual/Excel data and old calculation caches remain in audit/backup storage but are excluded from business queries. Local writers, file imports, templates and date corrections return 410.

After migration `0048_icy_scalphunter`, existing balances have no proven `source_snapshot_id` and are not silently adopted. Read and confirm the complete Sheets source, sync Bitable, then verify the resulting calculation. Empty or invalid source values block the complete batch; a warehouse absent from a successfully parsed SKU sheet contributes a dated zero baseline, without appearing as an original source row.

Use [Feishu inventory acceptance](../../../docs/user/stoka-feishu-inventory-sheets.md) for the isolated runtime, accounts and cleanup. The old inventory-date correction fixture describes a retired API and is no longer a current acceptance path.

## Isolated Feishu order-ID acceptance

This development/test-only fixture uses a disposable in-memory database and synthetic Feishu records; it never connects to a real database or Feishu. `DATABASE_URL` must be unset. Run these in separate terminals from the repository root:

```bash
NODE_ENV=development node --import tsx backend/apps/stoka/scripts/preview-feishu-order-identity.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3198 npm --workspace ./frontend/apps/stoka run dev -- --port 5198 --strictPort
```

Open <http://127.0.0.1:5198/api/order-identity-demo/login> to enter as `identity-demo` (Mock administrator; no password). Click “同步计划和订单”; the plan is `identity-plan-zero` (0 boxes), and orders `identity-order-A` / `identity-order-B` share customer, warehouse, product and date (100 boxes each, 3.200 tons total). Repeating sync must preserve two distinct orders and the zero plan. The existing plan/order workspace is the verification UI; no new production endpoint or UI control is required.

For update/deletion checks, an authenticated POST to `/api/order-identity-demo/phase/updated` changes only Mock order B to 200 boxes; `/phase/deleted` additionally removes Mock order A from the source. Then run the normal sync: expect 4.800 tons across two orders, or 3.200 tons across one order, respectively. `/phase/baseline` restores the initial Mock source. These fixture endpoints exist only in the explicitly launched script. Stop both terminal processes with Ctrl+C to clean up; all fixture business data disappears when the API process stops, and restarting resets it without touching user data.

## Isolated plan-amplification acceptance

Run these commands from the repository root in separate terminals. This fixture only uses a disposable in-memory database, rejects non-development/test environments and a configured `DATABASE_URL`, and never contacts real Feishu or business databases:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-plan-scenario.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3186 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3186 npm --workspace ./frontend/apps/stoka run dev -- --port 5186 --strictPort
```

Open <http://127.0.0.1:5186/api/scenario-demo/login> as `scenario-demo`, or append `?role=reader` for `scenario-reader` (read-only). Both use development-only cookie login without a password. The `SCENARIO-` records include three customers, three products, three warehouses, four plans (one customer has two monthly plans), six warehouse splits and three dated orders.

Check the global hover summary, customer tabs, four inline quantities, saving a plan amplification and refreshing, and the setting entry inside “计划与订单”. Saved plans use customer/month/product identity, grouped quantity headers and column filters with a bottom condition/sort summary; right-click a row (or press Shift+F10) to edit, adjust amplification or view permitted history. Filter by warehouse and check that bulk selection counts plans rather than warehouse rows. The read-only account can inspect the workbench but cannot save amplification. A stale editing revision must be rejected. The API health endpoint is <http://127.0.0.1:3186/api/health>.

For plan/order table filters, sorting and plan achievement, add `--plan-order-tables` to the API command. This optional fixture adds previous-month 92%/120% warehouse comparisons, a zero plan, and scoped read-only identities. See plan/order table acceptance for expected totals, account links and cleanup.

Use `--verify-transactions` with the API command to verify the fixture and save/rollback behavior without opening a listener. Stop the API process with Ctrl+C to discard all sample data; restart to restore the baseline without accumulating records. Stop the frontend separately with Ctrl+C.

## Isolated management-page acceptance

The customer/product management and operation-log fixture uses a new in-memory database on every launch, with synthetic records only. It refuses environments other than development/test and refuses a configured `DATABASE_URL`. From the repository root, run in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-management-ui.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3197 npm --workspace ./frontend/apps/stoka run dev -- --port 5197 --strictPort
```

Open <http://127.0.0.1:5197/api/management-demo/login> for the synthetic administrator, or <http://127.0.0.1:5197/api/management-demo/login/planner> for the planner restricted to the north customer. No password is required; these development-only endpoints issue an httpOnly fixture cookie. The API health endpoint is <http://127.0.0.1:3197/api/health>.

Use <http://127.0.0.1:5197/api/management-demo/login/readonly> to inspect customer/product management without write permissions. The fixture includes the active 30-day consumption lookback parameter. Retired safety-stock and planning-buffer parameters are absent. Check top tabs and URL restoration, compact supply choices with separated save actions, inline product save/cancel and unsaved-switch protection, then change the lookback in system settings and inspect the expandable calculation explanation in the inventory matrix. Repeating the setup starts a fresh in-memory baseline; no real business database is used.

The fixed `MGMT-` records include two customers, four product specifications (active, inactive and pending), two warehouses, customer supply/substitution rules, a 60/40 split template, and three operation actors. Inventory examples contain source stock quantities of 100 tons and 50 tons, with no allocated, frozen, safety-stock or expiry fields. Check customer sections and unsaved-switch protection, edit a product, reload to retain selection, then filter the resulting logs by operator and export. Stop the API with Ctrl+C to discard all sample data; restarting restores the baseline without accumulating duplicates. Stop the frontend separately with Ctrl+C.

## Isolated customer-preference acceptance

This fixture uses synthetic `CUSTOMER-PREF-DEMO` records in a fresh in-memory database and rejects a configured `DATABASE_URL` or environments other than development/test. It never connects to real PassAuth, Feishu or business databases. From the repository root, run in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-customer-preferences.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3217 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3217 npm --workspace ./frontend/apps/stoka run dev -- --port 5217 --strictPort
```

Open <http://127.0.0.1:5217/api/customer-preferences-demo/login?user=alice>. Change the query to `user=bob` for a user restricted to customer A or `user=viewer` for a business-read-only user who can still edit personal preferences. The development-only login issues an httpOnly cookie; no password is needed. All three users can read the team customer-preference directory. The API health endpoint is <http://127.0.0.1:3217/api/health>.

Select responsibility and default customers independently, reorder and save, inspect the team directory, then enter “计划与订单” to verify the ordered default group, individual customer and all-customer views. Switching users must preserve each user's settings and must not expand business-data access. The fixture contains three customers, one plan and one distinct synthetic Feishu order per customer.

Add `--verify-transactions` to the API command to validate the fixture and rollback without a listener. Stop the API with Ctrl+C to discard all sample data; restarting restores the baseline with no accumulation. Stop the frontend separately with Ctrl+C.

## Isolated whole-package plan and order acceptance

The `ORDER-PLAN-DEMO` fixture creates a fresh in-memory database, rejects a configured `DATABASE_URL` and non-development/test environments, and never contacts a business database or Feishu. Run from the repository root in separate terminals:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-order-plan-inventory.ts
STOKA_DEV_SERVER_URL=http://127.0.0.1:3231 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3231 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5231 --strictPort
```

Open <http://127.0.0.1:5231/api/order-plan-demo/login> as `order-plan-demo`, or <http://127.0.0.1:5231/api/order-plan-demo/readonly> as `order-plan-reader`. Both use development-only cookie login without a password. Health: <http://127.0.0.1:3231/api/health>.

The fixture has two customers sharing one warehouse and 10kg/box SKU, with separate 100-box monthly plans and distinct Feishu-originated orders on the 7th and 10th. A separate 20kg/barrel SKU has a 50-barrel monthly plan. Inventory is the closing balance on the 6th. In “全盘透视”, compare matrix cells with their order/plan details; in “计划与订单”, select “全部客户” and inspect each customer's own takeover date. Change a draft amplification to 150% and compare its server preview with the saved plan quantities. The preview is read-only, enforces customer permissions and the opening plan revision, and never saves a draft. A failed preview remains unknown with a retry instruction; it does not show a locally multiplied estimate.

Add `--verify` to the API command for the fixture's HTTP permission and forecast-reader checks. This starts only temporary test listeners. The independent hand-calculated regression is `tests/integration/planPackageForecast.test.ts`. Stop these two task-owned processes with Ctrl+C to clean up; the API discards all in-memory data, and restarting restores the original examples without accumulating records.

New user-facing messages are limited to blocking invalid package data and failed preview reads; they appear only in the relevant error state. No permanent explanatory text or production seed was added to the business pages.

Production Docker consumers use `FOLIO_API_BASE_URL=http://host.docker.internal/trada/folio`. Nginx restricts `/trada/folio/internal/consumers/` to loopback and the Docker private network, and Folio additionally validates each application's dedicated service token. Public requests are denied.


## Isolated operation-log acceptance

Use the management fixture with `--operation-logs` to add 351 synthetic audit records (355 in total) for pagination beyond 300, same-second ordering, manual sync outcomes, quantity/date changes and customer-scoped reads:

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-management-ui.ts --operation-logs
STOKA_DEV_SERVER_URL=http://127.0.0.1:3197 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5197 --strictPort
```

Log in at <http://127.0.0.1:5197/api/management-demo/login>, then open `/?view=logs`. The `MGMT-AUDIT-` examples show 8 pages at 50 records per page; all timestamps display in Asia/Shanghai even when the browser uses another timezone. Check last/previous/first page, reload, actor filtering, safe before/after details and current-page CSV. The planner login above retains its customer scope and excludes connector-wide audit events. Stop both task-owned processes with Ctrl+C; all examples disappear with the in-memory API, and restart recreates the same baseline.


## Global manual Feishu synchronization

`POST /api/feishu-sync/manual` is available to every authenticated, enabled Stoka user. It accepts no body or query parameters and synchronizes both configured sources globally, preserving the initiating user in the audit. Source edits stay in Feishu; connection/mapping administration and business reads retain their existing permissions. Plans/orders and inventory/transit each retain full validation and a separate transaction including calculation and success audit. The response contains only safe per-source outcomes and committed calculation IDs, never raw source records, credentials or mapping diagnostics.

For local browser acceptance, launch `preview-feishu-inventory-sheets.ts` using the environment and ports documented in [Feishu inventory acceptance](../../../docs/user/stoka-feishu-inventory-sheets.md). The `?role=inventory-only` login can trigger both sources from the global button even though it cannot edit connection settings or read customer plans. Check the two source results and then use the administrator login to inspect the initiating user's audit. Close the two task-owned processes to discard all synthetic in-memory data.

## 周度到港延迟

库存与在途的周度到港表支持按行调整延迟天数，最低为 0；有船期读写权限的用户可保存，未修改时保存禁用。保存以原到港周周日加天数计算可入仓日期，原到港周和数量保持不变，并在同一事务内审计、重新计算。保存后刷新业务数据；每次成功同步新快照后延迟重置为 0，失败同步保留现有调整。迁移 `0057_youthful_silver_centurion.sql` 仅增加默认值为 0 的非负整数列，需先于新版 API 运行。

## 周计划进度验收

每个仓库/SKU 的周格上方显示完整周期计划与已登记订单的落实情况，浅底将其与下方库存卡片组成一组。分母跟随当前有效放大设置；订单含未来出货日期，不代表实际提货。显示日期、订单、计划或放大设置变动后，各周重新计算。月时间进度在矩阵上方只显示一次，采用北京时间当天日期 / 当月天数（含当天）。

超过 100% 保留实际数值并列出超出数量，条形封顶；无计划、零基数和来源未配置保持独立状态，不触发新的异常规则。文案分层：订单落实、未下单/超出数量和缺失状态直接显示；完整计划与预测余量的区别、含未来订单及时间含当天等口径放入共享 HelpTip。点击库存卡片可查看本期完整计划、已登记订单及库存增减来源。

### 数量抵扣与周度计划进度本地验收

库存预测改用完整计划先放大、再抵扣同客户/SKU/大仓/计划周期已发布订单的数量，余量从北京时间业务日均摊至计划结束日；日线性逐日扣除，周线性仍按周提前备货。已过期余量只留在计划复盘，不作历史实盘消耗回放。断供颜色只表示完整计划情景下的库存预测；同周期仅订单逐日可覆盖、完整计划有缺口时，返回独立的计划风险标记；资料不足返回待确认。计划风险提醒核实后续需求，不替代断供颜色，也不推定计划失准。

侧栏统计全部授权范围、业务今天起未来30天的连续风险事件，同仓SKU连续跨周缺货在每类角标内只计一次，恢复后再次缺货另计；按断供、计划风险、高风险、风险的优先级最多显示3种角标，各类计数不能相加。点击同步矩阵统计日期并定位事件涉及的周卡。计划分析保留原始100%准确度基准，与全盘当前有效备货计划分母不同。

使用纯内存、合成来源的验收入口（不连接已有数据库）：

```bash
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-order-plan-inventory.ts --weekly-progress --verify
NODE_ENV=development env -u DATABASE_URL node --import tsx backend/apps/stoka/scripts/preview-order-plan-inventory.ts --weekly-progress
STOKA_DEV_SERVER_URL=http://127.0.0.1:3231 PASSAUTH_DEV_SERVER_URL=http://127.0.0.1:3231 VITE_API_BASE_PATH=/api npm --workspace ./frontend/apps/stoka run dev -- --port 5231 --strictPort
```

启动后管理员入口为 `http://127.0.0.1:5231/api/order-plan-demo/login`，只读入口为 `/api/order-plan-demo/readonly`，无需密码。`ORDER-PLAN-RISK` 数据覆盖完整计划断供、订单断供、完整周进度的超出/正好/不足，以及高风险/风险。停止两个本任务进程即可关闭服务，内存数据随进程结束清空；重启可重复生成。

### Historical manual pending binding recovery

A retry reuses the original source ID and must preserve the creator, common fields, field bindings, record links and local business settings. It may advance versions for exactly the same Folio IDs, after checking the current catalog and obtaining a new matching registration receipt. Missing/corrupt fingerprints, version rollback or changed fields/settings return 409; another creator returns 403. Activation compares the original pending fingerprint, so a late concurrent request cannot overwrite an already changed binding. An active replay returns the existing source rather than creating another identity.

## Folio 自动接入

共同资料在 Folio 新增、编辑，普通同步自动加入本应用或待配置目录，不再需要人工首次选用/激活。待配置资料明确显示缺失项，补齐前不能用于业务。本地业务配置、权限及历史引用保留；旧资料身份对账仍走显式关联。页面可见时每 30 秒及重新聚焦刷新共同资料，保留未保存草稿并显示真实错误。类型、HTTP、存储与权限边界见 [自动消费者契约](../../../docs/product/master-data-center/FOLIO_AUTOMATIC_CONSUMERS.md)。
