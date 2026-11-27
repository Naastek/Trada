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

See [Stoka Domain Language](CONTEXT.md) for the current web adaptive matrix workflow (Feishu Bitable/Sheets synchronization and legacy Excel import templates have been retired).

## Global manual Feishu synchronization

`POST /api/feishu-sync/manual` is available to every authenticated, enabled Stoka user. It accepts no body or query parameters and synchronizes both configured sources globally, preserving the initiating user in the audit. Source edits stay in Feishu; connection/mapping administration and business reads retain their existing permissions. Plans/orders and inventory/transit each retain full validation and a separate transaction including calculation and success audit. The response contains only safe per-source outcomes and committed calculation IDs, never raw source records, credentials or mapping diagnostics.

## 周度到港延迟

库存与在途的周度到港表支持按行调整延迟天数，最低为 0；有船期读写权限的用户可保存，未修改时保存禁用。保存以原到港周周日加天数计算可入仓日期，原到港周和数量保持不变，并在同一事务内审计、重新计算。保存后刷新业务数据；每次成功同步新快照后延迟重置为 0，失败同步保留现有调整。迁移 `0057_youthful_silver_centurion.sql` 仅增加默认值为 0 的非负整数列，需先于新版 API 运行。

## 周计划进度验收

每个仓库/SKU 的周格上方显示完整周期计划与已登记订单的落实情况，浅底将其与下方库存卡片组成一组。分母跟随当前有效放大设置；订单含未来到货日期，不代表实际提货。显示日期、订单、计划或放大设置变动后，各周重新计算。月时间进度在矩阵上方只显示一次，采用北京时间当天日期 / 当月天数（含当天）。

超过 100% 保留实际数值并列出超出数量，条形封顶；无计划、零基数和来源未配置保持独立状态，不触发新的异常规则。文案分层：订单落实、未下单/超出数量和缺失状态直接显示；完整计划与预测余量的区别、含未来订单及时间含当天等口径放入共享 HelpTip。点击库存卡片可查看本期完整计划、已登记订单及库存增减来源。

### 数量抵扣与周度计划进度

库存预测改用完整计划先放大、再抵扣同客户/SKU/大仓/计划周期已发布订单的数量，余量从北京时间业务日均摊至计划结束日；日线性逐日扣除，周线性仍按周提前备货。已过期余量只留在计划复盘，不作历史实盘消耗回放。断供颜色只表示完整计划情景下的库存预测；同周期仅订单逐日可覆盖、完整计划有缺口时，返回独立的计划风险标记；资料不足返回待确认。计划风险提醒核实后续需求，不替代断供颜色，也不推定计划失准。

侧栏统计全部授权范围、业务今天起未来30天的连续风险事件，同仓SKU连续跨周缺货在每类角标内只计一次，恢复后再次缺货另计；按断供、计划风险、高风险、风险的优先级最多显示3种角标，各类计数不能相加。点击同步矩阵统计日期并定位事件涉及的周卡。计划分析保留原始100%准确度基准，与全盘当前有效备货计划分母不同。

### Historical manual pending binding recovery

A retry reuses the original source ID and must preserve the creator, common fields, field bindings, record links and local business settings. It may advance versions for exactly the same Folio IDs, after checking the current catalog and obtaining a new matching registration receipt. Missing/corrupt fingerprints, version rollback or changed fields/settings return 409; another creator returns 403. Activation compares the original pending fingerprint, so a late concurrent request cannot overwrite an already changed binding. An active replay returns the existing source rather than creating another identity.

## Folio 自动接入

共同资料在 Folio 新增、编辑，普通同步自动加入本应用或待配置目录，不再需要人工首次选用/激活。待配置资料明确显示缺失项，补齐前不能用于业务。本地业务配置、权限及历史引用保留；旧资料身份对账仍走显式关联。页面可见时每 30 秒及重新聚焦刷新共同资料，保留未保存草稿并显示真实错误。类型、HTTP、存储与权限边界见 [自动消费者契约](../../../docs/product/master-data-center/FOLIO_AUTOMATIC_CONSUMERS.md)。

Production Docker consumers use `FOLIO_API_BASE_URL=http://host.docker.internal/trada/folio`. Nginx restricts `/trada/folio/internal/consumers/` to loopback and the Docker private network, and Folio additionally validates each application's dedicated service token. Public requests are denied.

### Folio 库存仓接入范围

Stoka 只接入已在本应用明确登记为“星双耀港口大仓”、并已有 Folio 地点来源映射的库存仓。以本地仓库 ID 与 Folio 地点 ID 的映射判断，不按名称、城市或集团名称猜配。原有八仓沿用原 ID、配置和业务引用。今后新增库存仓先由维护人在原仓库资料入口建立真实业务仓库，再通过既有 Folio 绑定入口关联地点；仅在 Folio 新建地点不会自动创建库存仓。

`GET /internal/folio/inventory-locations` 使用既有 Folio 服务认证，返回明确登记的库存地点 ID。Folio 自动接入、Stoka ensure、待配置读取与配置写入均复用该范围；范围读取失败会报错，不退回全量地点。正常/归档仍由原生命周期检查处理，库存范围不替代资料可用状态。

历史自动接入产生但未成为库存仓的候选保留来源映射与登记记录，读取时退出待配置目录，配置入口拒绝转正；不删除、不归档 Folio 地点，不影响 FormDesk。当前修复无需生产数据清理。若后续要物理清理历史候选，应另行核查最新业务引用、备份对应登记与映射、明确恢复方式，并取得删除授权；本轮不执行。

工作台仅显示待配置分类数量，可展开详情；产品及合格库存仓的真实缺项、归档提示与读取失败继续保留。详情页面维持原维护权限。
