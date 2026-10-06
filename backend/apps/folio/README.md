# Folio 资料中心后端

Folio 在自己的 SQLite 中保存五类日常共同资料、历史集团主体关系、来源映射、飞书同步基线、冲突、任务、附件登记与最小审计元数据。它不访问或写入 FormDesk、Stoka、Richer 的业务数据库。

接口契约见 [FOLIO_RUNTIME_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_RUNTIME_CONTRACT.md)。`GET /api/health` 无需认证；其余 `/api/*` 使用 PassAuth required。具备 Folio grant 的账号可维护资料；来源投影冲突仍只允许平台管理员处理。

日常资料类别是 `groups`（往来集团）、`entities`（主体）、`products`、`skus` 和 `locations`（仓库资料）。`memberships` 只保留历史记录、来源映射和修订供读取，不再新增、编辑或同步。维护字段由 `server/catalog.ts` 定义；自动编号、飞书记录 ID、旧仓库客户/收货主体关联和来源证据仍独立保存，不用名称合并，也不把客户关联推断为仓库所属。空标量值是 `null`，可选单条关联是 `[]`，资料状态可为 `null`（待确认），新建记录默认明确写入“使用中”。

联系人使用独立的 `folio_contacts` 与不可变版本表，按稳定主体 ID 关联姓名、联系电话和使用状态，由 Folio 授权账号在“联系人”页维护。该资料当前只存在 Folio SQLite，未加入原五表飞书同步，也不进入 FormDesk/Stoka/Richer 旧 consumer 目录。停用联系人或主体会立即退出 Label 新标签候选，已保存的标签应保留所选 ID、版本和文字快照。`GET /internal/label/catalog` 使用独立 `FOLIO_LABEL_TOKEN` 的 `x-folio-service-token` 头，仅返回可用主体 `{id,version,name,usage}` 与联系人 `{id,version,name,phone,entityId,entityVersion}`；未配置令牌时路由拒绝所有请求，既有 Folio 服务仍可运行。预发和生产环境配置非空令牌时必须满足共享强密钥校验。此路由只能经内网调用，公网反代不得开放 `/internal/*`。

旧资料库必须先在停止 Folio 写入与同步、完成 SQLite 在线备份和飞书字段核对后，使用显式迁移计划升级。新服务对尚未迁移的非空旧库拒绝启动，不在启动时改写业务数据。计划中的每条资料和来源基线都带版本及内容摘要；人工逐条核对新集团角色、主体归属、仓库所属和联系人后才将 `reviewed` 设为 `true`。计划文件包含真实资料，应存放在私有目录、权限 0600，不能提交。

```bash
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --write-plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateCatalogV2.ts --db /absolute/backup.sqlite --plan /absolute/private-plan.json --apply
```

第二条只做校验，第三条在单个事务内写入，并保留旧字段快照、修订、来源映射和全部历史关系。重复执行相同计划返回 `alreadyApplied`；版本、内容、未处理冲突、任何非 `synced` 资料或计划不一致时拒绝写入。线上飞书字段配置和来源投影配置必须与新 Catalog 同步核对后才启动新版本。

运行前从 `.env.example` 创建本地环境文件。开发环境未配置三个 `FOLIO_FEISHU_*` 值时，服务保持可用但同步和附件存储返回“尚未配置”；不会用示例数据伪造已接入状态。飞书字段 ID 配置文件必须留在本地私有目录，不能提交。

```bash
npm --workspace ./backend/apps/folio run test:run
npm --workspace ./backend/apps/folio run lint
npm --workspace ./backend/apps/folio run build
npm run dev:folio
```

默认本地地址为 `http://127.0.0.1:8797`。开发数据库默认位于本应用工作目录下的 `data/folio.sqlite`；测试使用系统临时目录的合成资料，不会写入生产 seed 或真实飞书资料。

生产环境必须提供有效飞书应用凭据、绝对配置路径和独立来源投影令牌。来源应用的逐记录字段映射与 Folio 投影基线由同一审核产物生成；新增受管来源后须原子更新各应用配置并重启相应服务。未绑定字段继续在原应用维护。

## SKU 包装字段（catalog v3）

日常规格改由“每包装净含量 + 计量单位 + 包装单位”生成，不再维护原始规格文字。计量单位为 kg、g、MT（公吨）、mL、L；每包装净重另有 g、kg、MT 单位。重量净含量可以自动补出净重，独立填写的净重必须与其相等；容量不推算重量，未知净重保留为空。已关联 Stoka 的包装事实继续锁定，不改变历史计算。

v2 非空数据库必须显式离线迁移到 v3，服务启动拒绝未迁移库。先停止 Folio 写入和同步、执行 SQLite 在线备份、生成并逐条核对迁移计划，再按计划修改飞书字段与记录、核验实际单元格并生成回执，最后应用 SQLite 迁移并切换匹配的服务版本和字段配置。飞书、配置、数据库和服务版本须作为同一切换及回滚范围，不能提前给运行中的旧服务改名字段。

```bash
node --import tsx backend/apps/folio/scripts/migrateSkuPackaging.ts --db /absolute/folio.sqlite --write-plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateSkuPackaging.ts --db /absolute/folio.sqlite --plan /absolute/private-plan.json
node --import tsx backend/apps/folio/scripts/migrateSkuPackaging.ts --db /absolute/folio.sqlite --plan /absolute/private-plan.json --receipt /absolute/feishu-readback.json --apply
```

回执包含计划 SHA-256、`verified: true` 和逐条实际飞书读回映射得到的 `{recordId, externalId, fields}`；其字段必须与审核计划的飞书基线完全一致。真实计划、回执和备份不提交。迁移保留 ID、来源映射、旧规格审计快照及修订；首次同步不发布新的派生规格文本，只有后续包装事实发生变化才向原绑定应用投影。修改资料状态不会解除这个保护。SKU 的净含量、单位、包装和净重同步冲突按整组裁决，避免混用两端数值及单位。

## Change-event recovery

The verified Feishu change inbox keeps each record's events in its existing `(received_at, event_id, action_index)` order. A failed head blocks only that record; unrelated records can progress. Retry delays start at 30 seconds and double to at most one hour. After eight failed attempts the event remains quarantined until an administrator explicitly retries it. Restarting the service preserves the delay, quarantine, payload and event identity; successful events are never replayed by recovery.

Startup adds only retry metadata, indexes and a recovery audit table to this app's SQLite database. It does not rewrite event payloads or business records. Deploying this change requires a separately approved migration/release review; local tests are not production migration approval.

Administrator-only recovery uses `GET /api/sync/change-events` (at most 100 failed pending events) and `POST /api/sync/change-events/:eventId/retry` with `{ "actionIndex": 0 }`. The latter releases the retry delay; the normal worker processes the event on its next cycle. A repeated recovery request before processing is a no-op. Recovery records the actor, event identity and time and cannot bypass an earlier event for the same record. These are operational administrator endpoints; no ordinary business UI is added. See [recovery and validation](../../../docs/ops/folio-change-event-recovery.md).
