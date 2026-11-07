# Folio 资料中心后端

当前方向：Folio 正式维护共同资料，飞书只接收单向备份。primary 正常同步自动接入 FormDesk、Stoka、Richer 各自支持的有效资料，并扫描补齐以往漏接记录；不以已有 baseline 或旧任务成功作为跳过新资料的依据。接入和原字段投影都完成后才报告应用同步成功，飞书备份独立执行。自动接入适配器按消费端登记；已支持 FormDesk、Stoka、Richer，按已配置连接投递，缺失连接和接入失败如实报未完成；缺本地业务配置的资料先进入可见待配置目录。primary 模式包含持久发送任务、填写/编辑入口和受许可的生产装配；正式切换走[专用发布入口](../../../docs/runbooks/folio-primary-cutover.md)，不能直接换开关启用。见 [当前契约](../../../docs/product/master-data-center/FOLIO_PRIMARY_CONTRACT.md)。以下 legacy/read-model 内容只描述兼容行为。

Folio 在自己的 SQLite 中保存五类日常共同资料、历史集团主体关系、来源映射、飞书同步基线、冲突、任务、附件登记与最小审计元数据。它不访问或写入 FormDesk、Stoka、Richer 的业务数据库。

接口契约见 [FOLIO_RUNTIME_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_RUNTIME_CONTRACT.md)。`GET /api/health` 无需认证；其余 `/api/*` 使用 PassAuth required。primary 和 legacy 模式下具备 Folio grant 的账号可新增、编辑资料；来源投影冲突仍只允许平台管理员处理。

整合候选的正式入口支持受持久许可约束的 `FOLIO_RUNTIME_MODE=read-model`，默认仍是 `legacy`。只读装配不构造旧同步 writer，主档 mutation 被拒绝，联系人、任务状态与 App 选用登记仍由本地权限控制。隔离测试模式不能代替生产许可；存量对账、启动屏障和发布证明见 [单向主档契约](../../../docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md) 与 [切换门槛](../../../docs/runbooks/folio-read-model-cutover.md)。

日常资料类别是 `groups`（往来集团）、`entities`（主体）、`products`、`skus` 和 `locations`（仓库资料）。`memberships` 只保留历史记录、来源映射和修订供读取，不再新增、编辑或同步。维护字段由 `server/catalog.ts` 定义；自动编号、飞书记录 ID、旧仓库客户/收货主体关联和来源证据仍独立保存，不用名称合并，也不把客户关联推断为仓库所属。空标量值是 `null`，可选单条关联是 `[]`，资料状态可为 `null`（待确认），新建记录默认明确写入“正常”。

只读模型兼容切换前已可用的空状态资料：须在首批冻结基线中保持同一外部身份，基线修订有可用性证据（旧修订缺字段时须有切换前同身份消费映射），且基础记录未归档。历史修订或任一完整持久快照（包括拒收批次）出现明确状态决定、真实归档/删除或身份变化后，不再享有空值兼容；新记录及未知状态仍不可用。该兼容只恢复读模型可用性和正常投影，不改飞书空字段，不绕过必需父项或应用权限。

联系人使用独立的 `folio_contacts` 与不可变版本表，按稳定主体 ID 关联姓名、联系电话和使用状态，由 Folio 授权账号在“联系人”页维护。在 legacy/read-model 兼容模式中该资料只存在 Folio SQLite，未加入原五表飞书同步；primary 模式另有专用联系人单向备份表，也不进入 FormDesk/Stoka/Richer 旧 consumer 目录。归档联系人或主体会立即退出 Label 新标签候选，已保存的标签应保留所选 ID、版本和文字快照。`GET /internal/label/catalog` 使用独立 `FOLIO_LABEL_TOKEN` 的 `x-folio-service-token` 头，仅返回可用主体 `{id,version,name,usage}` 与联系人 `{id,version,name,phone,entityId,entityVersion}`；未配置令牌时路由拒绝所有请求，既有 Folio 服务仍可运行。预发和生产环境配置非空令牌时必须满足共享强密钥校验。此路由只能经内网调用，公网反代不得开放 `/internal/*`。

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

生产环境必须提供有效飞书应用凭据、绝对配置路径和独立来源投影令牌。来源应用的逐记录字段映射与 Folio 投影基线由同一审核产物生成；旧静态受管清单仅用于历史身份核对，新资料通过动态自动接入登记，无需逐条修改配置。未绑定字段继续在原应用维护。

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

Administrator-only recovery uses `GET /api/sync/change-events` (at most 100 failed pending events) and `POST /api/sync/change-events/:eventId/retry` with `{ "actionIndex": 0 }`. The latter releases the retry delay; the normal worker processes the event on its next cycle. A repeated recovery request before processing is a no-op. Recovery records the actor, event identity and time and cannot bypass an earlier event for the same record. These are operational administrator endpoints; no ordinary business UI is added. See [recovery and validation](../../../docs/runbooks/folio-change-event-recovery.md).

## 单向采集基础（尚未切换运行时）

目标与迁移门槛见 [FOLIO_READ_MODEL_CONTRACT.md](../../../docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md)。`createFeishuReadClient` 只提供字段、记录读取，传输层限制目标、路径和方法；仅获取访问令牌允许 POST，不提供业务写入或附件上传。`collectReadSnapshot` 完成五表结构及分页校验后返回内存中的 `unpublished` 原始快照，不写数据库、不发布、不投影，不据缺失记录认定删除，也不保证跨表同一时刻一致性。下述隔离发布服务已负责领域解码、关联校验与原子版本发布；真实存量的稳定 ID 对账和运行时切换尚未执行。

当前 `sync.run` 仍走原有双向同步，不能当作只读刷新入口；联系人仍由 Folio 本地维护。本轮没有修改真实凭据或权限，也没有接入定时任务。可从仓库根目录执行离线验收，全部响应来自注入的合成夹具，不读取环境配置、不访问真实飞书或数据库：

```bash
node --import tsx backend/apps/folio/scripts/verifyFeishuRead.ts
```

## 隔离只读发布验收

第二阶段已实现持久暂存、全批事务发布、失败保留有效字段、版本化停用/删除保护，以及复用现有 consumer/CAS 投影。隔离验收需显式 `createRepository(path, { readModel: 'isolated' })` 与服务 `mode: 'isolated'`，生产/预发仍拒绝隔离模式。正式 `index.ts` 的独立许可装配见下文“正式只读运行装配”；默认 legacy 与旧 `sync.run` 不自动切换。已启用读模型的库不能关开关后按普通库打开。

从仓库根目录执行 `NODE_ENV=test node --import tsx backend/apps/folio/scripts/verifyReadModel.ts` 可复现合成读取→发布→HTTP消费者→投影→停用/删除→恢复/重试。脚本创建并清理自己的临时 SQLite 与回环服务，不使用真实飞书或业务数据库。行为、失败语义和生产切换前置条件见 [单向主档契约](../../../docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md#第二阶段可执行的隔离发布链路)。


## 隔离完整 HTTP / 页面验收

`NODE_ENV=development node --import tsx backend/apps/folio/scripts/previewReadModel.ts 15317` 在 `127.0.0.1:15317/trada/folio/api` 提供完整 `createApp`，使用临时合成 SQLite、内存飞书响应和固定演示管理员，不加载 dotenv、不访问真实外部服务；仅供本机开发验收，不能部署。Ctrl+C 先排空 HTTP 请求，再删除本次临时库。前端可将 `/trada/folio/api` 代理到该地址；该入口未提供真实 PassAuth 或跨应用生产接入。

隔离 bootstrap 标记 `masterDataMode: read-model-preview`：主档详情只读、刷新走 `POST /api/read-model/run`，旧主档写入/上传/恢复/裁决及 `sync.run` 在 HTTP 层拒绝。联系人、事项分配和已读确认保留各自现有权限。平台管理员可单独重试投影；不会重新采集飞书。不得将此验收入口替换生产 `index.ts`。

## 切换验收的后台暂停

`FOLIO_BACKGROUND_MODE=paused` 是显式运维暂停，缺省 `active` 保持原有行为；未知值启动失败。暂停不运行旧 sync、订阅检查、删除/变更事件处理或定时投影，关闭时也不补跑投影；HTTP 的非读取方法在浏览器、consumer 和飞书回调路由之前返回503。健康响应含 `maintenancePaused: true`，身份校验与已有GET仍可验证。暂停不会跳过数据库初始化/增量DDL，也不是生产只读模式；不应把它理解为整库不可写。

该环境变量不能阻止不支持它的旧binary启动，故普通发布器自动回滚仍不足以保护读模型切换。执行前必须完成持久启动阻断及失败恢复演练，见 [切换与回退门槛](../../../docs/runbooks/folio-read-model-cutover.md)。此机制只属于Folio，Expenses独立审批/附件写入不受影响。

### 正式只读运行装配

`FOLIO_RUNTIME_MODE` 默认 `legacy`，保留原同步入口；显式 `read-model` 才装配 `readModelRuntime.ts`。正式只读运行需要绝对路径的 `FOLIO_READ_MODEL_JOURNAL`、飞书来源配置、至少一个现有 consumer 投影配置及 `TRADA_INTERNAL_TOKEN`。它不构造旧同步服务、删除/变更收件箱或订阅器。联系人与 consumer 选用登记保留，主档创建、修改、删除、恢复、旧同步、附件上传及反向裁决由 HTTP 只读边界拒绝。

许可由独立 `readModelPermit.ts` 验证持久日志、有效阶段、数据库、来源摘要、备份摘要和干净发布身份。入口按实际加载模块位置定位 release 根及 `.trada-release.json`，不接受环境变量自报 release 或 commit；资料发布和投影前再次校验许可，撤销许可后停止新的采集/发布。`isolated` 仍保留原测试用途，不能在 production/staging 中启用。

内部就绪探针为 `GET /internal/read-model/status`，请求头 `x-trada-internal-token` 使用既有 `TRADA_INTERNAL_TOKEN`。响应仅包含 `ready`、`running`、`batchStatus`、`publishedBatchId` 和投影计数，不返回原始采集、映射、凭据或错误原文。只有本进程已确认最新批次发布、投影成功且无错误或冲突、当前无在途任务并且许可有效时，`ready` 才为 true。未配置投影拒绝启动；部署不能仅凭 HTTP 200 开门，必须检查 `ready`。

监听成功后才启动采集轮询。`FOLIO_BACKGROUND_MODE=paused` 继续禁止自动采集和投影，并返回非读请求 503。关闭流程先停止调度，再等待 HTTP 排空与已开始的采集/投影，最后关闭存储；只读关闭不会额外执行一次投影。运行器本身不改变切换日志阶段或撤销维护状态，这仍归独立切换流程所有。

合成验收：`npm run test:run -- server/readModelRuntime.test.ts server/readModelLifecycle.test.ts`。测试使用临时 SQLite、合成来源与 consumer transport，覆盖许可拒绝、生产装配、应用选用、投影失败、内部探针、维护暂停及真实 HTTP 采集中关闭；自动清理本次临时服务与数据库，不访问真实飞书或生产数据。

### 只读采集存储预算

每次网络采集仍先持久预留独立批次，保留顺序、失败和中断语义。新批次的快照与 CAS 基线存入按稳定 JSON SHA-256 寻址的 `folio_read_model_payloads`，批次只保存引用；对象键顺序归一，数组顺序保留。不变资料不重复保存全量载荷，读取状态和原因相同也不推进状态版本。旧 `snapshot_json` / `baseline_json` 直接读取，不重写或清理历史批次、有效记录及修订。

`folio_read_model_storage` 单行保存计数与容量阻止状态。`FOLIO_READ_MODEL_MAX_BYTES` 默认 536870912（512 MiB），范围 16384–2147483648；`FOLIO_READ_MODEL_MAX_BATCHES` 默认及上限 1000000，最小 1。这是批次/载荷的逻辑记账预算：每个批次预留 2048 字节，每个不同载荷记 UTF-8 字节数加 512 字节。旧 inline JSON 首次接入时计入一次；之后在同一写事务中增量预留，多个句柄共享同一持久计数，不按采集次数扫描全表。该值不等于 SQLite 文件、索引、WAL、业务记录/修订、既有投影任务或备份的物理容量上限，仍需原有磁盘容量检查。

超预算的 stage/setSnapshot 整体回滚，单独持久化固定一行阻止原因，不无限新增失败批次；后续采集与投影暂停，`GET /api/sync` 报告失败，内部就绪为 false，即使上次批次仍是 published。重启或省略环境覆盖不会清除阻止状态；核对可用磁盘后，显式提高合法预算且现有计数低于两项上限，再重启，才可解除阻止。额度内已预留批次可完成发布；重新打开时若计数已达到上限会提前阻止下一次采集。无自动删除、压缩或 VACUUM。

新增表共两张：`folio_read_model_payloads` 与 `folio_read_model_storage`；与 `folio_read_model_source`、`folio_read_model_batches`、`folio_read_model_states` 合计五张读模型表。复算逻辑记账时，应按历史 inline JSON 的 UTF-8 长度、所有 batch 行数和 payload UTF-8 长度加上述行预留计算；已经引用化的新 batch 的短引用字符串由每行预留覆盖，不再重复计费。不要把重算工具写成自动删除或重写历史数据的维护任务。

## 正常与归档

日常资料和联系人只提供“正常”“归档”两个生命周期选项。旧“使用中”读取为“正常”，旧“停用”读取为“归档”；接口兼容旧输入，不批量重写历史记录或修订。联系人 SQLite 的旧枚举保留为存储编码，由仓库边界转换，因此无需删表或不可逆迁移。

`availability` 是接口可选用标志：正常且未被归档保护的记录为 `available`，主动归档或已有删除/读模型保护的记录为 `archived`。Folio 目录显示并可筛选归档资料；归档不删除 ID、来源绑定、修订或历史单据引用。主动归档后可编辑回正常；因来源删除而归档的身份仍走既有恢复核对，不能仅改资料字段绕过删除保护。

FormDesk、Stoka、Richer 的目录、绑定和自动接入同时识别旧停用及新归档，已有投影通过原可用性通道传播归档和恢复。Label 仍只读取正常且可用的主体及联系人。飞书仅单向备份，不增加反向覆盖路径。

同步错误、身份待核对、业务待配置是独立技术或业务结果，不是第三种生命周期。Stoka 的包装单位、港口和仓库类型，Richer 的客户集团和品类等缺项仍按原业务规则阻止选用。旧空状态不擅自转换成明确正常；读模型保留已有证据核对和空值兼容边界，不以改状态绕过核对。
