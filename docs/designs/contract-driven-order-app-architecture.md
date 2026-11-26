# 「Pacta（合同履约）独立新应用 + FormDesk 归属同步 + Stoka 观测 + Richer 成本」四端落地方案

> **文档性质**：跨四端核心架构、统一数据模型、信息架构与分批实施蓝图（只读架构梳理交付物，未修改任何生产数据库或现网运行代码）。
>
> **代码基线**：已基于 `origin/main` 最新提交（含 `8c34faf7` Stoka 更名「计划」及 `9cf79fb0` Richer ↔ Folio 主档自愈与合同附件互通）核实全部表结构、路由与依赖边界。
>
> **安全与脱敏说明**：遵循仓库 `AGENTS.md` 硬约束，本文不转载任何真实单价、金额、毛利、个人联系方式或生产凭据；Pacta 与 Stoka 全链路在数据库契约层物理隔离 Richer 敏感商业条款。

---

## 一、拍板结论与现网四端基线核实

### 1.1 已确认的产品形态与核心原则

1. **新建独立子应用 `Pacta`（中文名：`合同履约`）**：在 `trada/foundation/shared/src/app-manifest.json` 注册 `key: "pacta"`，路径 `/trada/pacta/`，左侧底部托盘严格遵循全站个人「偏好设置」与管理员「Pacta 设置」双入口规范。
2. **严格以已录好的采销合同为根（Contract-root）往下延伸**：主视图以 `Folio / Richer` 已登记的采购合同与销售合同为根节点，分产品实时呈现 **「约定总量 / 在途待收量 / 已实收量 / 剩余可用量」**（物理屏蔽单价、税率、账期、金额与毛利）；业务人员直接从某份合同往下发起提货/交货派车、复用制单与签章引擎输出《提货委托书》《送货单》PDF，并在到货后回填客户实收数量。
3. **过渡期无损接纳现网 `FormDesk`（制单）日常出单**：现网用户在 `FormDesk` 照常制单导出 PDF 时，服务端幂等同步派车与货物明细至 `Pacta`；命中合同则自动归入对应采销合同树，改单重复导出 PDF 原位更新不重复扣量，缺合同号、多候选歧义或旧合同尾量不足则进入 `Pacta`「待归属单据」确认队列。
4. **`Stoka`（计划）收口为「客户计划」+ 只读「客户订单」**：左侧拆分为独立的「客户计划」与只读「客户订单」列表，按选定时间段展示「关联有效合同量 vs 期间订单拿货量（在途待收 + 已实收）vs 当期计划量」，并与星双耀港口大仓盘点日 `D` 后的可用库存推演及当月计划余量冲减严密衔接、零双重扣减。
5. **`Richer`（管理会计）免重录围绕同一笔履约核算成本与资金**：直接消费 `Pacta` 已确认的履约明细与同车分组（`vehicle_group`），自动匹配合同报价行冻结采/销结算价，按整车一键分摊运费、登记其他成本与途损特殊单，并自动汇入经营毛利透视、最大现金占用曲线与收付款到期提醒。

### 1.2 现网代码与数据库真实基线对照

| 端 / 模块 | 现网持久化与 Schema | 已就绪能力（代码实查） | 待补齐的关键断层 |
|---|---|---|---|
| **Folio（资料中心）** + `@trada/core-db` | Core PG `folio.*`（`records`, `contracts`, `contract_parties`, `contract_products`, `contract_files`, `files`, `signing_assets`） | 原生序列 `FG/FE/FP/FL/FC` 发号；统一存储集团、主体、产品规格、仓库地点、合同头与公章/个人签名资产 | `folio.contract_products` 仅存 `(contract_id, product_id, sort_order)`，**尚未存储分产品约定数量与包装净重快照** |
| **FormDesk（制单）** | 本地 SQLite（草稿、偏好、`document_export_evidence`）+ 只读 Core PG `folio.*` | `DraftFormValues` 已含 `upstreamContractNumber`、`downstreamContractNumber`、`lineItems`、`vehicleKey`、`receiverWarehouseId`；已直读 `folio.contracts` 与 `folio.signing_assets` | 导出 PDF 仅留存本地 SQLite 证据，未沉淀结构化履约记录；改单重导会生成新 `exportId`；`pickupWarehouseName`/`originName` 仍为纯文本；单据解析与 PDF 渲染位于应用私有目录 |
| **Stoka（计划）** | Core PG `stoka.*`（`STOKA_DB_SCHEMA=stoka`）+ 读取 `folio.records` | 已纳管 `planning_product_settings`（`0063`）与 `planning_customer_settings`（`0065`）；具备盘点日 `D` 基线回放（`effectiveInventoryBaseline.ts`）与周期计划扣减（`customerPlanSupply.ts`） | 客户订单原依赖飞书多维表格同步进 `actual_pickups`；缺合同总量/余量对照视图；历史 `arrival_date > D` 过滤对「盘点日已出库、盘点日后才到货」的跨途订单存在潜在二次扣减风险 |
| **Richer（管理会计）** | Core PG `public.*` + 同库读写 `folio.*` | 已完成单层业务项目 `trade_deals`、`legal_contracts` 与 `folio.contracts` 严格 1:1（`UNIQUE(folio_contract_id)`）、多产品报价行 `contract_lines`、主档自愈同步与附件互通（`9cf79fb0`）、运费按重分摊（`postgresFreight.ts`） | `executions` 仍需人工单独补录，且只有单一 `quantity` 列（无法区分「采购按提货/订单量结算、销售按客户实收量结算」），跨负责人拼车运费分摊受阻 |

### 1.3 四端总体协同全景图

```mermaid
flowchart TB
    subgraph CORE["Core PostgreSQL（按 Schema 严格物理隔离，经 @trada/core-db 契约交互）"]
        FOLIO_DB[("folio.*\n主档 FG/FE/FP/FL\n合同根 FC-xxxxxx\n分产品约定额度（无价格）\n签章资产 signing_assets")]
        PACTA_DB[("pacta.*\n派车批次 dispatch_batches\n同车分组 vehicle_groups\n履约货物行 fulfillment_lines\n采/销合同分摊 contract_allocations")]
        STOKA_DB[("stoka.*\n客户计划 customer_plans\n港口大仓库存 inventories\n周度在途 shipment_schedule")]
        RICHER_DB[("public.*（Richer 私有）\n业务项目 trade_deals\n商业条款与单价 contract_lines\n履约财务快照 / 运费单 / 其他成本 / 对账")]
    end

    FD["FormDesk（制单）\n日常快速制单导出 PDF"]
    PACTA["Pacta（合同履约 · 新应用）\n合同余量树 -> 延伸派车制单 -> 回填实收\n+ 待归属单据确认队列"]
    STOKA["Stoka（计划）\n左侧：客户计划 + 只读客户订单\n期间合同量 vs 拿货量 + 库存/计划联动"]
    RICHER["Richer（管理会计）\n免重录消费履约行与同车组\n挂价算毛利 + 分摊整车运费 + 现金流提醒"]
    SHARED_DOC["共享单据与签章引擎\n@trada/formdesk-domain +\n@trada/logistics-pdf-renderer +\nlogisticsDocumentPreview"]

    FOLIO_DB <-->|"1:1 合同头与分产品物理额度同步\n（单价/税点/账期留存 Richer）"| RICHER_DB
    FOLIO_DB -->|"只读无价合同根 + 主档 + 签章"| PACTA
    PACTA <-->|"读写履约树、拆分与实收"| PACTA_DB
    FD -->|"导出 PDF 时幂等同步\n（source_export_key）"| PACTA_DB
    SHARED_DOC -.->|"同构解析 / 签章图层 / Chrome PDF"| FD
    SHARED_DOC -.->|"同构解析 / 签章图层 / Chrome PDF"| PACTA
    PACTA_DB -->|"只读有效客户订单投影\n（仅星双耀大仓 normal_trade）"| STOKA
    FOLIO_DB -->|"只读关联销售合同物理额度"| STOKA
    STOKA <--> STOKA_DB
    PACTA_DB -->|"只读已归属履约行 + 同车组 PV-*"| RICHER
    RICHER <--> RICHER_DB
```

---

## 二、专题一：「以合同为根（Contract-root）」统一核心数据模型

### 2.1 单一事实源边界：为什么分产品约定数量下沉至 `folio.contract_products`

要让 `Pacta` 与 `Stoka` 实时读取每份采购/销售合同的分产品约定数量，同时**绝对不触碰 Richer 的敏感价格与财务表**，必须在数据底座解决两个结构性问题：

1. **权限与敏感字段物理隔离**：Richer 的 `public.contract_lines` 在同一行中存放了 `unit_price`、`total_amount`、`tax_rate`、`payment_days`。根据 `AGENTS.md` 硬约束，`Pacta` 与 `Stoka` 严禁直接查询 `public.*` 财务表，且普通运营响应/导出中绝不能出现成本、售价与利润字段。
2. **物理约定总量与阶段调价行解耦**：一份约定总量为 `1,000 吨` 的年度或季度合同，在 Richer 中若发生中途调价，会在 `public.contract_lines` 中产生多条按日期截断的价格区间行。若直接对 `contract_lines.quantity` 求和，会导致物理合同总量被虚增翻倍。

**落地解法**：在 `@trada/core-db` 管理的 `folio.contract_products` 表上增量补齐**纯物理、非敏感**的合同产品额度列，作为全站「合同分产品约定总量」的**唯一事实源（Single Source of Truth）**：
- 在 Folio 或 Richer 登记/编辑合同的产品及约定量时，通过 `@trada/core-db` 同事务同步写入 `folio.contract_products`；
- Richer 的 `public.contract_lines` 专注承载商业单价、税率、贸易术语与调价有效期区间；
- `@trada/core-db` 对 `Pacta` 与 `Stoka` 仅暴露无价投影接口（显式排除 `folio.contracts.total_amount`、`folio.contracts.currency` 及一切 `public.*` 表）。

### 2.2 核心表结构设计（`folio` 增量列 + `pacta.*` 独立 Schema）

```mermaid
erDiagram
    FOLIO_CONTRACTS ||--o{ FOLIO_CONTRACT_PRODUCTS : "1份合同含1..N种产品额度"
    FOLIO_RECORDS ||--o{ FOLIO_CONTRACT_PRODUCTS : "product_id (FP-*)"
    PACTA_DISPATCH_BATCHES ||--o{ PACTA_VEHICLE_GROUPS : "包含1..N台物理车辆"
    PACTA_DISPATCH_BATCHES ||--o{ PACTA_FULFILLMENT_LINES : "包含1..N行货物明细"
    PACTA_VEHICLE_GROUPS ||--o{ PACTA_FULFILLMENT_LINES : "同车装载明细"
    PACTA_FULFILLMENT_LINES ||--o{ PACTA_CONTRACT_ALLOCATIONS : "按采购/销售方向挂接1或N份合同"
    FOLIO_CONTRACTS ||--o{ PACTA_CONTRACT_ALLOCATIONS : "扣减/累计履约量"
    PACTA_DISPATCH_BATCHES ||--o{ PACTA_DISPATCH_DOCUMENTS : "提货单/送货单PDF快照"
```

#### （1）`folio.contract_products` 增量物理额度列（只增不删迁移）

| 列名 | PostgreSQL 类型 | 约束与默认值 | 业务语义与对照依据 |
|---|---|---|---|
| `id` | `text` | `UNIQUE NOT NULL`（UUID，回填存量行） | 稳定的合同产品明细项标识，保留原 `(contract_id, product_id)` 主键兼容既有查询 |
| `agreed_quantity` | `numeric(18, 3)` | `NULL` 或 `> 0` | 合同原文约定数量；**无固定总量的框架合同保持 `NULL`**，绝不填 `0` |
| `agreed_unit` | `text` | `NULL`（如 `'箱'` / `'吨'` / `'桶'`） | 合同原约定单位；与 `agreed_quantity` 成对出现 |
| `unit_weight_kg` | `numeric(18, 4)` | `NULL` 或 `> 0` | 签约时冻结的单包装净重快照（如紫维艺 `16.0000`、红维郁 `20.0000`），不随日后主档修改漂移 |
| `agreed_qty_ton` | `numeric(18, 3)` | `NULL` 或 `> 0` | 标准化约定总吨数：`吨`直取；包装单位存在净重时取 `round(agreed_quantity * unit_weight_kg / 1000, 3)` |
| `quota_deduction_basis` | `text` | `NOT NULL DEFAULT 'auto_direction'` | 额度核销基准：`auto_direction`（采购按提货/发运量、销售按实收量，在途期间均先占待收量）/ `outbound` / `received` |

#### （2）`pacta.dispatch_batches`（派车与履约批次头，原生序列 `PD-000001`）

| 字段组 | 核心列名与类型 | 业务含义与防错规则 |
|---|---|---|
| **身份与幂等源** | `id text PK`, `code text UNIQUE` (`PD-xxxxxx`), `source_kind text` (`'pacta_native' \| 'formdesk_sync' \| 'historical_import'`), `source_export_key text UNIQUE`, `export_revision integer DEFAULT 1` | `source_export_key` 唯一锁定一次 FormDesk 制单会话，确保改单重复导出 PDF 时幂等原位更新 |
| **业务性质与状态** | `business_type text NOT NULL DEFAULT 'normal_trade'` (`'normal_trade' \| 'stockpile' \| 'transfer' \| 'sample'`), `attribution_status text` (`'matched' \| 'pending_attribution' \| 'uncontracted_confirmed' \| 'cancelled'`), `fulfillment_status text` (`'draft' \| 'dispatched' \| 'partially_received' \| 'received' \| 'cancelled'`) | 严格对应正新台账 Q 列中的「普通采销 / 囤货 / 调货 / 样品」；**仅 `normal_trade` 且从星双耀大仓出库的记录进入 Stoka 客户订单** |
| **往来主体与抬头** | `customer_group_id text` (`FG-*`), `customer_entity_id text` (`FE-*`), `receiving_company_name text`, `upstream_entity_id text` (`FE-*`), `pickup_service_entity_id text`, `delivery_service_entity_id text` | 同时保留签约客户主体（`FE-*`）与实际收货子公司原文（如集团下属各分子公司），不混淆签约买方与收货点 |
| **双仓物理分列** | `ship_from_warehouse_id text` (`FL-*`), `ship_from_warehouse_kind text` (`'xsy_port_warehouse' \| 'supplier_factory' \| 'external_other'`), `ship_from_warehouse_raw text`, `ship_to_location_id text` (`FL-*`), `ship_to_warehouse_raw text`, `destination_city text` | **硬隔离规则**：`ship_from_warehouse_id` 对应我方发货大仓（Excel B 列），`ship_to_location_id` 对应客户收货仓/DC（Excel D 列），绝不互覆 |
| **受限收货联络** | `receiver_name text`, `receiver_phone text`, `receiver_address text`, `customer_receiving_time text` | 仅在 Pacta / FormDesk 制单权限内读取，**禁止投影进 Stoka 或普通统计接口** |
| **四维业务日期** | `fill_date date`, `pickup_date date`, `shipping_date date`, `arrival_date date`, `actual_received_date date` | 严格区分提货日、发货出库日、预计到货日与实际签收日，禁止拿预计到货日覆盖实际出库日 |
| **原始合同号留痕** | `raw_upstream_contract_number text`, `raw_downstream_contract_number text` | 原样保留制单输入的上下游合同号文本，供未建档合同事后自动重匹配与人工溯源 |

#### （3）`pacta.vehicle_groups`（同车运输分组，原生序列 `PV-000001`）

| 列名 | 类型与约束 | 业务语义 |
|---|---|---|
| `id` / `code` | `text PK` / `text UNIQUE` (`PV-xxxxxx`) | 唯一物理车次分组标识；支持单批次多车（FormDesk `第一车 / 第二车`），也支持将同日同车两张独立批次手工合并为同一 `PV-*` 组 |
| `vehicle_number` / `vehicle_type` | `text` | 车牌号与车型；送货单与提货单同车明细共享 |
| `driver_name` / `driver_phone` / `driver_id_card` | `text` | 司机要素；导出送货单 PDF 与对下展示时自动将 `driver_id_card` 脱敏为 `/` |
| `external_shared_tonnage` / `external_tonnage_note` | `numeric(12, 3)` / `text` | 承接真实台账（如《合同2026051805》第 531 行 `本车16吨 + 表外8吨`）的拼车外部基数与出处说明，供 Richer 精准计算本业务应摊运费 |

#### （4）`pacta.fulfillment_lines`（履约货物原子明细行）

| 列名 | 类型与约束 | 业务语义与计算不变式 |
|---|---|---|
| `id` / `dispatch_batch_id` / `vehicle_group_id` / `line_no` | `text PK` / `FK` / `FK` / `integer` | 一车一产品一收货点为一行原子履约明细 |
| `product_id` | `text NOT NULL REFERENCES folio.records(id)` | 关联 Folio 标准产品（`FP-*`） |
| `package_unit` / `unit_weight_kg` | `text NOT NULL` / `numeric(18, 4) NOT NULL` | 行级包装单位与单包装净重快照（如 `16.0000` kg/箱 vs `20.0000` kg/箱），精确换算整克不丢精度 |
| `ordered_box_qty` / `ordered_qty_ton` | `integer NOT NULL (> 0)` / `numeric(18, 3) NOT NULL` | 订单/送货单计划发运件数与吨数（对应 Excel G 列与 FormDesk `deliveryQuantity`） |
| `pickup_box_qty` / `pickup_qty_ton` | `integer` / `numeric(18, 3)` | 提货单/仓库实装出库件数与吨数（默认同发运量；若装车微调可单独记录，作为港口大仓实际出库量与上游采购结算基准） |
| `received_box_qty` / `received_qty_ton` | `integer NULL (>= 0)` / `numeric(18, 3) NULL` | **客户到货实收件数与吨数（Excel H/I 列）**：未回填时**必须保持 `NULL`**（绝不用 `0` 冒充未收货）；整单拒收时显式填 `0` 并置 `receipt_status = 'received_with_variance'` |
| `variance_box_qty` / `variance_reason` | `integer` / `text` | 当 `received_box_qty IS NOT NULL` 时记录 `ordered_box_qty - received_box_qty`（如发 1000 实收 999 则途损短少 `1` 箱）及破损/短少原因 |
| `receipt_status` | `text NOT NULL DEFAULT 'pending_receipt'` | `'pending_receipt'`（在途待收）/ `'received'`（足额实收）/ `'received_with_variance'`（差异实收） |
| `batch_text` / `pickup_notes` / `delivery_notes` | `text` | 生产批次与提/送货单行备注 |

#### （5）`pacta.contract_allocations`（采/销合同挂接与跨合同拆分表）

| 列名 | 类型与约束 | 业务语义 |
|---|---|---|
| `id` | `text PK` | 独立分摊记录主键 |
| `fulfillment_line_id` | `text NOT NULL REFERENCES pacta.fulfillment_lines(id) ON DELETE CASCADE` | 指向物理履约行；同一履约行可同时挂接 `purchase`（上游采购合同）与 `sale`（下游销售合同） |
| `contract_direction` | `text NOT NULL CHECK (IN ('purchase', 'sale'))` | 严格区分上游提货扣减采购合同、下游交货扣减销售合同 |
| `folio_contract_id` / `product_id` | `text NOT NULL REFERENCES folio.contracts(id)` / `folio.records(id)` | 指向唯一根合同（`FC-xxxxxx`）及对应产品 |
| `allocation_mode` / `split_sequence` | `'single' \| 'cross_contract_split'` / `integer DEFAULT 0` | 单合同直挂为 `single(0)`；跨新旧合同拆分为 `cross_contract_split(0, 1, ...)` |
| `allocated_ordered_box_qty` / `allocated_ordered_qty_ton` | `integer NOT NULL (> 0)` / `numeric(18, 3) NOT NULL` | 本合同分担的发运/在途数量；同一 `(fulfillment_line_id, contract_direction)` 下已确认分摊之和不得超过该行发运总量 |
| `allocated_pickup_box_qty` / `allocated_pickup_qty_ton` | `integer` / `numeric(18, 3)` | 本合同分担的实际提货量（采购侧结算与扣量依据） |
| `allocated_received_box_qty` / `allocated_received_qty_ton` | `integer NULL` / `numeric(18, 3) NULL` | 本合同分担的客户实收量（销售侧结算与扣量依据） |
| `variance_disposition` | `'keep_open' \| 'close_as_fulfilled'` | 当发生途损（如发 1000 实收 999）时，默认 `keep_open`（按实收 999 计已履约，释放 1 箱可用余量）；若双方确认不再补发 1 箱，可标为 `close_as_fulfilled` |
| `allocation_status` | `'confirmed' \| 'pending_confirm' \| 'cancelled'` | **仅 `'confirmed'` 且批次未作废（`<> 'cancelled'`）的记录计入合同正式已用与在途统计** |

### 2.3 每份采销合同的四维余量实时计算公式与框架合同兼容

在 `Pacta` 合同主树中，对每份采购/销售合同（`folio.contracts`）及其下每个产品行（`folio.contract_products`），聚合其名下 `allocation_status = 'confirmed'` 且 `fulfillment_status <> 'cancelled'` 的分摊记录，实时输出箱数与吨数双口径指标：

| 指标名称 | 精确计算口径（按合同产品行） | 边界与特殊场景处理 |
|---|---|---|
| **1. 约定总量** (`agreedQty`) | 读取 `folio.contract_products.agreed_quantity`（原单位）与 `agreed_qty_ton`（吨） | **无固定总量框架合同**（`document_nature = 'framework'` 且 `agreed_quantity IS NULL`）：返回 `null`，界面展示 **「框架不限量」**，绝不伪造为 `0` |
| **2. 在途待收量** (`inTransitPendingQty`) | 汇总 `receipt_status = 'pending_receipt'` 的分摊行：<br/>- 销售合同：`SUM(allocated_ordered_qty)`<br/>- 采购合同：`SUM(coalesce(allocated_pickup_qty, allocated_ordered_qty))` | 已派车出单但尚未回填实收的在途占用量；一旦回填实收，该笔自动从「在途待收」移入「已实收」，绝不两头重复累加 |
| **3. 已实收量** (`receivedQty`) | 汇总 `receipt_status IN ('received', 'received_with_variance')` 的分摊行：<br/>- 销售合同：`SUM(allocated_received_qty)`（另附途损差额说明）<br/>- 采购合同：默认按合同 `quota_deduction_basis` 取实际提货量 `allocated_pickup_qty`（出厂自提制）或到厂实收量 | 真实还原正新统计表「采购按提货/订单量扣款、销售按客户实收量对账」的行业惯例 |
| **4. 剩余可用量** (`remainingAvailableQty`) | - **定量合同**：`约定总量 − 在途待收量 − 已实收量`（若某行勾选 `variance_disposition = 'close_as_fulfilled'`，额外扣除不再补发的途损尾差）<br/>- **无固定总量框架合同**：`null`（展示「累计已执行：`已实收 + 在途`」） | 1）为什么必须同时扣减「在途待收」？避免前一天刚派车在途 30 吨未签收时，今天调度误判余量充足而超发；<br/>2）若人工强制超发，`remainingAvailableQty < 0` 如实显示红色负值 **「超发 X 箱（Y 吨）」**，不静默截断为 0；<br/>3）年度框架协议下挂批次子合同（`parent_contract_id`）时，父框架行可折叠汇总全部子合同的累计履约量。 |

### 2.4 单次发货跨新旧合同尾量顺延拆分流程

针对真实台账（如《合同2026051805》第 493 行：单车发运 `1,000 箱 / 16.000 吨`，旧合同仅剩 `502 箱 / 8.032 吨`，其余 `498 箱 / 7.968 吨` 顺延执行新合同）：

1. **延伸发起时自动检测尾量不足**：用户在旧合同 `FC-000010`（剩余可用 `502 箱`）点击「发起提送货」，填入本次发运 `1,000 箱`。系统立即识别超出可用尾量 `498 箱`，自动检索同一客户集团/相对方、同方向、包含同产品的下一份生效合同（如 `FC-000018`），在抽屉内内联生成拆分预览：
   - 分摊 1（`split_sequence = 0`）：`FC-000010` 结清尾量 **`502 箱（8.032 吨）`** → 扣后剩余 `0 箱`；
   - 分摊 2（`split_sequence = 1`）：`FC-000018` 顺延承担 **`498 箱（7.968 吨）`** → 扣后剩余 `N - 498 箱`。
   - 若续签新合同尚未录入系统，允许将超出的 `498 箱` 暂存为一条 `pending_attribution` 待挂合同分摊（或经确认在旧合同上标记超发），不阻断现场派车发运。
2. **物理单据与库存保持唯一**：底层仅生成 **1 条 `pacta.fulfillment_lines`（1,000 箱）** + **2 条 `pacta.contract_allocations`（502 + 498）**。因此：
   - 导出的《送货单》PDF 仍是 **1 份整车单据**（合同号栏自动格式化为 `旧合同号 / 新合同号`，备注栏可选带出拆分明细）；
   - `Stoka` 只观测到 **1 笔 1,000 箱的物理出库订单**，绝不会拆成两笔假订单扰乱历史身份。
3. **回填实收 FIFO 自动落账**：到货回填 `received_box_qty = 1,000` 时，系统自动按 `502 + 498` 足额落入两条分摊；若实收 `999 箱`（途损 1 箱），默认按 `split_sequence` 优先结清旧合同 `502 箱`，将 `497 箱`（及 1 箱途损差额）记入新合同，同时允许操作人在回填弹窗微调归属。

---

## 三、专题二：独立子应用 `Pacta`（合同履约）信息架构与单据引擎共享

### 3.1 应用清单注册、端口选择与权限隔离

- **`app-manifest.json` 声明**：
  - `key: "pacta"`, `technicalKey: "pacta"`, `label: "Pacta"`, `chineseName: "合同履约"`, `kind: "business-app"`
  - `localPort: 8800`（注：仓库运维回归测试 `delete-auth-user.deployment.test.mjs` 对历史退役端口 `8793` 有反向守卫断言，故顺延紧接 `Label (8799)` 采用干净端口 **`8800`**）
  - `publicBasePath: "/trada/pacta/"`, `apiBasePath: "/trada/pacta/api"`
  - `frontend.workspace: "frontend/apps/pacta"` (`@trada/pacta-web`), `backend.workspace: "backend/apps/pacta"` (`@trada/pacta-api`)
  - 遵循 `current-repo-map.md` 第 7 节约束：脚手架与业务开发阶段先置 `runtimeEnabled: false, grantable: false`，待联调验收就绪后在上线批次切换激活并接入 PassAuth 模块授权与 Nginx。
- **数据与 RBAC 边界**：
  - 数据库使用 Core PostgreSQL 独立 Schema **`pacta`**（`PACTA_DB_SCHEMA=pacta`），备份纳入统一快照事务备份体系。
  - 本地角色采用简洁两级角色 + 客户集团范围：`admin`（管理员，全集团可见 + 管理设置）与 `dispatcher`（履约制单员，按授权客户集团/可见服务主体操作合同延伸制单、归属确认与实收回填）；平台管理员固定按 `admin` 生效。

### 3.2 左侧导航结构与核心工作流界面（遵循 `DESIGN.md` 硬约束）

| 侧栏分区 | 导航项 | 核心视图与高频操作闭环 |
|---|---|---|
| **主业务区** | **1. 合同履约**（默认首屏） | 顶部紧凑工具条切换 `销售合同` / `采购合同` / `全部采销` + 搜索与表头漏斗筛选（客户集团、主体、产品、余量状态）。<br/>**主表（Contract-root 树）**：每行展示一份合同（多产品合同可展开产品子行或平铺展示 `合同号 + 产品规格`），列含：`合同编号（原号 + FC 码）`、`往来主体（所属集团）`、`产品与规格`、`有效期`、`约定总量`、`在途待收`、`已实收`、`剩余可用（含进度条与尾量预警色）`。<br/>**展开合同行**：直接原地展开该合同延伸出的历次履约时间线（发运/到货日期、发货大仓→收货仓、车牌、发运量、实收量、PDF 预览下载、行内「回填实收」）。<br/>**主动作「发起提送货」**：点击某销售合同行，抽屉自动锁定该下游销售合同、客户与产品，智能带出同集团/同产品当前可用的上游采购合同（可一键配对同时生成提货单与送货单，也可仅生成单边单据），支持粘贴车队原始文本解析（复用 `@trada/formdesk-domain`）、自动盖发运章与个人签名、同屏预览并导出 PDF，保存即落库为 `dispatched` 在途状态。 |
| **主业务区** | **2. 在途与实收** | 默认筛选 `待回填实收` 的已派车记录，支持按车牌号、客户、发货大仓、预计到货日快速检索。<br/>行内提供一键 **「足额实收」**（按发运箱数一键确认）与 **「差异回填」**（输入实收箱数、实际签收日与破损/短少说明），支持同车多行一并确认。 |
| **主业务区** | **3. 待归属单据 `(N)`** | 实时汇总现网 `FormDesk` 导出同步进来但尚未完成合同归属的单据（原因标签：`未填合同号` / `合同号未建档` / `多合同候选` / `旧合同尾量不足待拆分` / `发货大仓待确认`）。<br/>右侧提供智能推荐合同卡片：一键「归入此合同」、「跨新旧合同拆分归属」或「确认为无合同散单/样品」。 |
| **底部设置托盘** | **偏好设置**（全员可见） | 使用 `@trada/ui/workspaceTabs` 组织：个人默认客户集团、客户默认提/送货我方主体抬头、常用产品与发货大仓排序、**本人电子签名维护**（直写 `folio.signing_assets`）。 |
| **底部设置托盘** | **Pacta 设置**（仅管理员） | 使用 `@trada/ui/workspaceTabs` 组织：账号角色与客户集团权限分配、我方主体发运章及默认盖章坐标维护、星双耀发货大仓别名映射校验、产品制单合同必填规则、FormDesk 同步对账状态与备份管理。 |

> **UI 防冗余执行要点（对照 `DESIGN.md`）**：合同主树与展开履约子表采用浅底色层级（`--color-surface-subtle`）区分，严禁面板内套带边框卡片；页面不写解释功能的副标题与默认问号气泡（仅在「剩余可用量」列头保留单枚计算公式 `HelpTip`）；桌面端行级次要动作（下载历史 PDF、改单、作废）在 `:hover` / `:focus-within` 显现且固定占位不抖动，主待办按钮（「发起提送货」「回填实收」「确认归属」）常驻可见。

### 3.3 遵循 `npm run check:boundaries` 的单据与签章引擎三层共享方案

`check-boundaries.mjs` 严禁任何 `frontend/apps/*` 或 `backend/apps/*` 跨应用互相 `import`，并强制校验 `path-ownership.mjs` 中每个共享包的角色（`app-domain` / `backend-shared` / `frontend-product-integration`）与白名单消费者（`consumers`）。由于 `FormDesk` 与 `Pacta` 均长期需要「车队文本解析 + 提/送货单排版与签章图层合成 + Chrome 无头 PDF 渲染」，完全满足 `current-repo-map.md`「至少两个长期适配器 + 稳定契约不变式」的共享包准入标准，按三层无损抽取：

```mermaid
flowchart LR
    subgraph APPS["双长期业务适配器（零跨 App 直接引用）"]
        FD_WEB["frontend/apps/formdesk"]
        PA_WEB["frontend/apps/pacta"]
        FD_API["backend/apps/formdesk"]
        PA_API["backend/apps/pacta"]
    end

    subgraph SHARED["合规共享与产品集成层（白名单受控注册于 path-ownership.mjs）"]
        PREVIEW["frontend/integrations/logisticsDocumentPreview\n(role: frontend-product-integration)\nA4 提/送货单纸面预览 + 拖拽旋转签章画布"]
        DOMAIN["packages/formdesk-domain\n(role: app-domain, 纯 TypeScript 无框架/无 I/O)\nintake.ts 车队文本解析 + documentResolver.ts\nsigningLayers.ts + buildDocumentHtml 纯模板"]
        PDF_PKG["packages/logistics-pdf-renderer\n(role: backend-shared)\nChromeCliPdfRenderer 并发队列 + SVG 字体净化的 PDF 渲染"]
        CORE_DB["packages/trada-core-db\n(role: backend-shared)\nsigningAssets.ts 共享发运章与个人签名\n+ pactaSync.ts 合同与履约同库契约"]
    end

    FD_WEB --> PREVIEW
    PA_WEB --> PREVIEW
    FD_WEB --> DOMAIN
    PA_WEB --> DOMAIN
    FD_API --> DOMAIN
    PA_API --> DOMAIN
    FD_API --> PDF_PKG
    PA_API --> PDF_PKG
    FD_API --> CORE_DB
    PA_API --> CORE_DB
```

1. **同构纯逻辑层 `packages/formdesk-domain`（扩展消费者为 `['formdesk', 'pacta']`）**：
   - 保持 100% 纯 TypeScript（零 `node:*`、零 `react`、零 `express`/`pg`），通过 `app-domain-no-framework-or-io-imports` 校验；
   - 将现位于 `backend/apps/formdesk/shared/` 的纯单据类型（`DraftFormValues`、`SignatureLayerState`、`ResolvedDocumentDraft`）、`documentResolver.ts`（含一车多品 `vehicleKey` 聚合与送货单司机身份证自动脱敏 `/`）、`signingLayers.ts`（默认盖章与个人签名自动挂载）以及纯字符串拼接函数 `buildDocumentHtml`、`documentPdfRows.ts`、`documentPdfStyles.ts` 迁入该包；`FormDesk` 与 `Pacta` 前后端产出**字节级一致**的单据版式。
2. **后端共享渲染与签章层 `packages/logistics-pdf-renderer` + `@trada/core-db`**：
   - 将 `documentPdfRenderer.ts` 中依赖 `node:child_process` / `node:fs/promises` 的 `ChromeCliPdfRenderer` 抽入独立工作区包 `packages/logistics-pdf-renderer`（`role: 'backend-shared'`, `consumers: ['backend/apps/formdesk', 'backend/apps/pacta']`）；
   - 在 `path-ownership.mjs` 与 `releaseVersionPolicy.json` 中将 `'pacta'` 加入 `@trada/core-db` 的 `backendApps` / `consumers`，直接复用 `folio.signing_assets` 中的公司发运章与用户名下电子签名，无需跨库复制图片。
3. **前端纸面预览集成层 `frontend/integrations/logisticsDocumentPreview`**：
   - 对齐现有 `frontend/integrations/folioCatalog` 模式，在 `FRONTEND_PRODUCT_INTEGRATIONS` 注册 `scope: 'apps', frontendApps: ['formdesk', 'pacta']`，承载 A4 提货委托书/送货单实时预览与签章拖拽缩放交互组件，仅依赖 `react`、`@trada/ui` 与 `@trada/formdesk-domain`。

---

## 四、专题三：现网 `FormDesk` 导出单据无损同步与合同归属机制

### 4.1 不影响现网日常使用的同步链路与容错兜底

现网同事在过渡期继续使用 `FormDesk` 快速贴文本出单时，`POST /api/document-export/pdf/:side` 保持原有请求响应体验不变：

1. **主路径（同库即时同步）**：PDF 渲染并写入本地 `document_export_evidence` 后，调用 `@trada/core-db` 提供的 `syncFormDeskExportToPacta(corePool, syncPayload)`，在 Core PostgreSQL 单个事务内完成 `pacta.*` 派车批次、车辆组、履约明细及合同自动归属的幂等写入。
2. **异常隔离兜底（PDF 导出绝不因同步中断）**：若导出瞬间 Core PG 连接抖动，FormDesk 本地 SQLite 的 `document_export_evidence` 记录 `pacta_sync_status = 'pending'` 并**照常向浏览器返回 PDF 文件**；后台轻量补偿协程及 `Pacta 设置 → 同步对账` 按钮可随时按 `pending` 证据重放补齐，保证现网制单零阻塞、数据零丢失。

### 4.2 改单重复导出 PDF 的严格幂等机制（消除双倍扣量）

实查 `registerFormdeskDocumentRoutes.ts` 可见：当前 FormDesk 的 `exportId` 与请求内容指纹 `requestFingerprint` 强绑定——同一张草稿先导「提货单 PDF」再导「送货单 PDF」共用同一个 `exportId`；但**一旦用户发现箱数、车牌或合同号填错，改完再次点击导出 PDF，前端会生成全新的 `exportId`**。若仅按 `exportId` 同步，改单重导就会在 `Pacta` 产生两条重复记录，导致合同余量与 Stoka 库存被双倍扣减！

**幂等方案（两级键锁定单据生命周期）**：

```mermaid
sequenceDiagram
    participant U as 制单员 (FormDesk)
    participant FD as FormDesk Backend
    participant PA as Core PG (pacta.*)

    U->>FD: 1. 新建制单（前端生成稳定 dispatchSessionId = S1）
    U->>FD: 2. 导出提货单 PDF (sessionId=S1, exportId=E1, qty=1000箱)
    FD->>PA: UPSERT source_export_key="formdesk:S1" (revision=1, 建批次+明细1000箱+挂提货PDF)
    U->>FD: 3. 导出送货单 PDF (sessionId=S1, exportId=E1, deliveryIndex=0)
    FD->>PA: UPSERT source_export_key="formdesk:S1" (同指纹幂等追加送货PDF快照，数量不变)
    U->>FD: 4. 改单修正数量为 950 箱并补填合同号，重导 PDF (sessionId=S1, exportId=E2)
    FD->>PA: 事务锁 "formdesk:S1" -> 原位更新同一批次 revision=2 (明细改为950箱，重算合同分摊，替换最新PDF)
    Note over PA: 全程仅 1 条履约批次，合同在途占用从 1000 箱精准更新为 950 箱，零重复扣减！
    U->>FD: 5. 点击「清空新建下一单」-> 前端生成全新 dispatchSessionId = S2
```

- **会话键生成与重置规则**：`DraftFormValues` 新增可选字段 `dispatchSessionId`（UUID）。页面初始化、「清空重做新单」或「复制新建下一车」时生成新 UUID；在当前单据上反复修改字段、调整印章位置、多次导出提货单/送货单 PDF 时，**始终携带同一个 `dispatchSessionId`**。历史未带该字段的旧请求自动回退为 `exportId`。
- **并发与实收保护**：`@trada/core-db` 更新 `source_export_key = 'formdesk:' || dispatchSessionId` 时加 `pg_advisory_xact_lock`。若该单在 `Pacta` 尚未回填实收（`pending_receipt`），直接原位覆盖更新货物行与自动分摊；若该单已在 `Pacta` 人工回填过实收（`received`）或人工拆分过合同，原位更新单据快照的同时将变更标记在 `Pacta` 提醒栏（「上游制单台已修订原单数量，请复核实收与合同分摊」），防止静默冲掉人工核定结果。

### 4.3 上下游合同、客户集团、发货大仓与产品规格四维匹配规则

| 维度 | FormDesk 输入来源 | 归一与匹配规则 | 未命中或异常时的分流去向 |
|---|---|---|---|
| **1. 客户与集团** | `draft.customerId`（已对齐 Folio `FE-*` 客户主体） | 直接读取该主体在 `folio.records` 的 `所属集团`（`FG-*`）；送货单客户抬头保留为 `receiving_company_name` | 已为标准 Folio UUID，天然精确命中 |
| **2. 产品与净重** | `lineItem.productId`（已对齐 Folio `FP-*` 产品） | 读取 Folio 产品 `包装单位` 与 `每包装净含量/每包装净重`（如 `16kg/箱`、`20kg/箱`）冻结至行级快照；优先取 `deliveryQuantity` 作为下游订单箱数、`pickupQuantity` 作为上游提货箱数 | 若历史产品未维护单箱净重，行级吨数留空并进入 `待归属/待核` 提示补全产品规格 |
| **3. 发货大仓 vs 客户收货仓** | - 我方发货仓：`pickupWarehouseName` / `originName`<br/>- 客户收货仓：`receiverWarehouseId` (`FL-*`) | **严格双轨隔离**：<br/>1）`receiverWarehouseId` 只写入 `ship_to_location_id`（客户收货 DC），**严禁写入发货大仓**；<br/>2）`FormDesk` 将「发货仓/提货仓」升级为可搜索选择 Folio 仓库地点的组合框（兼容自由输入）；匹配命中 Folio「星双耀港口大仓」或已配置别名（如 `上海仓`/`太仓`）时写入 `ship_from_warehouse_id` 且标为 `xsy_port_warehouse`；命中上游工厂地点时标为 `supplier_factory`（工厂直发，不扣星双耀港口库存） | 若手填发货仓文本无法识别归属（既非星双耀大仓也非已知工厂），批次正常入库但标为 `发货大仓待确认`，确认前暂不扣减 Stoka 港口库存 |
| **4. 上游采购合同 & 下游销售合同** | `upstreamContractNumber`（采购侧）<br/>`downstreamContractNumber`（销售侧） | 两侧独立执行匹配（去空格、统一连字符、剥离前缀「合同」后比对 `folio.contracts.original_contract_number` 或 `code`）：<br/>- **唯一精确命中 + 余量充足（或框架不限量）**：自动创建 `allocation_status = 'confirmed'` 分摊，直接挂入对应合同树；<br/>- **唯一命中但剩余可用量 `< 本次箱数`（跨合同尾量）**：生成 `pending_confirm` 候选并推送至 `Pacta 待归属单据`，提供一键顺延拆分至新合同； | - **合同号未填 / 命中多份同名或同期框架候选 / 所填新合同号尚未在 Folio 建档**：保留原始合同号文本，整单进入 **`Pacta → 待归属单据 (N)`**，支持补录合同后一键自动重匹配或人工点选归属 |

---

## 五、专题四：`Stoka`（计划）拆分与库存/计划防双重扣减机制

### 5.1 左侧菜单拆分与数据源切换

1. **导航收口**：将原左侧合并入口「计划与订单」拆分为两个并列一级菜单：
   - **客户计划**：保留月度/周期计划查看、按大仓拆分明细与个人/全员计划放大（`entry.demands.*` 权限不变）；
   - **客户订单（只读）**：纯观测列表（`entry.outbound_registration.read` 权限），停用飞书订单表同步（对齐统一数据库解耦飞书基座前提），改为通过 `@trada/core-db` 只读消费 `Pacta` 中满足 **`business_type = 'normal_trade'` 且 `ship_from_warehouse_kind = 'xsy_port_warehouse'` 且 `fulfillment_status <> 'cancelled'`** 的客户履约行（通过 `folio_source_bindings` 精确映射为 Stoka 的 `customer_id`、`product_id`、`warehouse_id`）。
2. **显示范围与排序对齐**：客户筛选器与产品列顺序直接复用 `Stoka 设置` 已纳管的 `planning_customer_settings`（`0065`）、`planning_product_settings`（`0063`）以及当前账号的 `user_customer_scopes`。

### 5.2 指定时间段「合同量 vs 订单拿货量」双层呈现口径

由于销售合同在签订时通常只约定 **`客户集团 × 产品规格 × 合同总量`**（不预先锁死从哪个港口大仓发货），而客户月度计划与每次实际派车订单明确到了**具体星双耀港口大仓**，为避免强行按大仓均摊合同总量造成失真，「客户订单」页面采用**上汇总、下明细**双层联动结构（顶部统一受 `[起日, 止日]`、客户、产品、发货大仓筛选控制，默认当月）：

1. **上层：期间合同与订单拿货进度汇总表（按 `客户 × 产品规格` 聚合，无任何价格/金额列）**
   - **关联有效销售合同量**：统计与所选时间段有交集（或期间内发生过订单归属）的生效销售合同物理约定总量（箱 / 吨）；若关联无固定总量的年度框架协议，显式标记 `框架协议`；支持点击展开查看具体每份合同（`FC-*` / 原合同号）的**整份合同累计已拿量与当前剩余可用量**。
   - **所选时间段订单已拿量（合计数 = 在途待收 + 已实收）**：按订单日期落入 `[起日, 止日]` 汇总：
     - `在途待收`（已派车出单、待客户签收回填的发运箱/吨）；
     - `已实收`（已回填实收的订单对应箱/吨，旁注是否含途损差额）；
     - 若顶部勾选了特定「发货大仓」，此列精准反映**该大仓在所选时间段被拿走的数量**。
   - **同期客户计划量 & 计划落实进度**：并列展示同一筛选条件下当期有效客户计划量及 `期间订单拿货量 / 同期计划量` 百分比，一眼看清「合同还剩多少池子、本月报了多少计划、实际已经提走了多少货」。
2. **下层：只读客户订单履约明细表**
   - 逐行展示匹配的履约单：`预计到货日`、`出库/发货日`、`客户`、`归属销售合同号`（未归属标「待归属」）、`产品规格`、`星双耀发货大仓`、`送达城市/收货仓`（仅展示城市与收货仓简称，不暴露收货人隐私电话地址）、`出库发运量（箱/吨）`、`客户实收量（箱/吨 或 在途待收徽章）`、`近两周库存覆盖预警`。

### 5.3 大仓盘点日 `D` 后库存扣减与当月计划冲减的「零双重扣减」闭环

四端打通后，一笔业务会依次经历「月度客户计划 → 派车出单（在途待收）→ 客户签收（已实收）→ 周度盘点更新大仓库存基线 `D`」。以下三条硬规则从数学上根绝任何双重扣减：

```mermaid
flowchart LR
    D_ANCHOR["港口大仓实盘基线\n盘点日 D 日终库存 on_hand_qty_ton"]
    PRE_D["出库日 <= D 的履约单\n（实物已在盘点前离库）"]
    POST_D["出库日 > D 的履约单\n（盘点后离库，无论在途或已实收均只计 1 次物理出库量）"]
    PLAN["当月客户计划有效总量\nceil(原始计划 × 放大比例)"]
    PLAN_REM["当月剩余未落实计划\nmax(0, 有效计划量 - 同周期全部已派车订单量)\n仅裁剪 max(今天, D+1) 至月末日历"]

    PRE_D -.->|"不参与 D 之后库存回放与预测\n（防盘点后二次扣库存）"| D_ANCHOR
    PLAN -->|"同周期订单只冲减 1 次计划"| PLAN_REM
    D_ANCHOR -->|"自 D+1 起：+ 周度到港在途\n- 出库日>D的订单 - 裁剪后剩余计划"| FORECAST["动态可用库存与覆盖预警"]
    POST_D --> FORECAST
    PLAN_REM --> FORECAST
```

1. **防双扣规则一：「在途待收」转「已实收」绝不产生第二笔扣减，且港口大仓按实际离库量扣减**
   - 在 `Pacta` 中，「派车在途」与「回填实收」是同一条 `pacta.fulfillment_lines.id` 的生命周期演进，不是两张表相加。
   - **物理出库口径区分**：一旦 `1,000 箱` 货物从星双耀上海大仓装车发出，即使途中破损 `1 箱`、客户实收 `999 箱`，那 `1 箱` 破损品也不会回到上海港口大仓。因此，Stoka 库存与计划冲减统一读取该行的**实际离库量 `outbound_box_qty = coalesce(pickup_box_qty, ordered_box_qty)`**（`1,000 箱`），而界面「客户订单」列表同时如实展示 `出库 1,000 箱 / 实收 999 箱`；状态从在途变为实收时，库存预测扣减值恒定不变，零抖动、零双扣。
2. **防双扣规则二：库存盘点基线日 `D` 切换以「物理出库日」为分界锚点**
   - 检视现网 `effectiveInventoryBaseline.ts`（第 47、108 行）：旧飞书订单因缺少出库日，只能用 `arrival_date > balance_date (D)` 过滤。但在真实业务中，若周一（`11-23`）下午车队已从上海大仓提货离库、当晚仓库完成日终盘点（`D = 2026-11-23`），而货车周三（`11-25`）才抵达外地客户仓——此时周一晚的实盘库存其实**已经扣掉了这车货**；若仍按 `arrival_date (11-25) > D (11-23)` 判断，就会把这车货再扣第二次！
   - **精确修正口径**：对每条履约订单定义 **`warehouse_deduction_date = coalesce(pickup_date, shipping_date, arrival_date)`**（即货物离开星双耀港口大仓的真实/预计出库日）：
     - 若 `warehouse_deduction_date <= D`：实物已在 `D` 日终盘点前出库，**退出 `D+1` 起的库存扣减**；
     - 若 `warehouse_deduction_date > D`：实物在盘点后出库，**在 `D+1` 起的库存回放与预测中精确扣减 1 次**。
   - 同时保留「客户计划分析 / 订单落实进度」按客户要求到货月（`arrival_date`）归属自然月的统计口径，做到**「仓库扣库存看出库日、客户看达成率看到货日」**各司其职。
3. **防双扣规则三：订单冲减当月计划后，仅剩余计划参与后续供给消耗；非销售单严格隔离**
   - 沿用并加固 `customerPlanSupply.ts` 口径：在同一 `客户 + 产品 SKU + 星双耀大仓 + 计划周期` 内，先用周期内全部有效客户订单冲减放大后的计划总量（`remainingBoxes = max(0, amplifiedBoxes - cycleOrderedBoxes)`），再把剩余计划分摊至月末并按 `max(业务今天, D + 1)` 裁剪。这样同一笔订单既已从月度计划池中剔除，又只在 `> D` 时消耗一次现货/在途，计划与订单绝不重叠抢占库存。
   - 凡 `Pacta` 标记为 `stockpile`（我方囤货入仓）、`transfer`（大仓间调拨）、`sample`（少量寄样）或 `supplier_factory`（上游工厂直发客户、未动用星双耀大仓库存）的履约记录，**一律不进入 Stoka 客户订单流**，防止误冲减客户月度计划或误扣港口大仓库存。

---

## 六、专题五：`Richer`（管理会计）免重录核算与四端分批实施路线

### 6.1 免重录消费 `Pacta` 履约记录与采/销双口径自动计价

`Richer` 不再要求财务或业务助理手工二次录入每一笔订单执行，而是直接通过 `@trada/core-db` 读取 `Pacta` 已归属合同的履约明细（`pacta.fulfillment_lines` + `pacta.contract_allocations`），在 `public.executions` 建立一一受控映射：

1. **`public.executions` 增量扩展字段（只增不删迁移）**：
   - 关联追溯列：`pacta_fulfillment_line_id`、`pacta_purchase_allocation_id`、`pacta_sale_allocation_id`、`pacta_vehicle_group_id`、`product_id`、`purchase_contract_line_id`、`sale_contract_line_id`；
   - 采销异构数量列：`ordered_quantity`、`pickup_quantity`、`received_quantity`、`quantity_unit`、`unit_weight_kg`、`settlement_qty_status`（`'estimated_in_transit' | 'actual_received'`）；
   - 放宽旧约束 `chk_executions_source`：允许单边先行挂接（例如先发生采购囤货 `purchase_contract_id IS NOT NULL, sale_contract_id IS NULL`，或框架销售已发运但上游采购合同待补绑），待双边齐备后计算完整毛利快照。
2. **自动命中价格区间与两阶段毛利快照（严格遵守 `richer-rules.md` 追加不覆盖原则）**：
   - **自动挂价**：根据 `Pacta` 绑定的采购/销售 `folio_contract_id` 定位 Richer 1:1 的 `legal_contracts.id`，再按 `product_id` 与履约日期（采购取 `pickup_date ?? shipping_date`，销售取 `shipping_date ?? arrival_date`）自动匹配生效中的 `public.contract_lines` 报价行；若框架合同当期尚未录入报价单，记录自动进入 Richer **「订单与对账 → 待补报价履约」** 视图，补录报价单后一键批量生成快照，全程零手工重录订单。
   - **阶段一（已派车在途 `pending_receipt`）**：采购成本按 `pickup_quantity × 采购单价`，销售收入按 `ordered_quantity × 销售单价` 生成 `revision = 1` 预估毛利快照，界面明确标注 `已执行预估收入（在途待实收）`。
   - **阶段二（`Pacta` 回填客户实收后）**：若足额实收（如 `1,000 = 1,000`），状态平滑转为 `actual_received`；若存在途损差额（如发 `1,000 箱`、实收 `999 箱`），系统自动追加 `profit_snapshots` 新修订（`revision + 1`），**下游销售收入自动按实收 `999 箱` 重算**，同时在 Richer 自动生成一条 **「待处理途损/短少特殊单候选（差额 1 箱）」**，供登记承运商/供应商赔付或责任认定（`contract_amount_items`），严防「既按 999 箱少算收入、又重复扣减 1 箱客户扣款」。

### 6.2 基于同车分组（`PV-*`）的整车运费分摊与其他成本、现金流联动

1. **同车拼单运费免重录一键分摊**：
   - `Pacta`（或 `FormDesk` 多车/多品制单）生成的 `pacta.vehicle_groups`（`PV-xxxxxx`，含车牌、司机、同车全部履约行及各行实收/发运吨数）直接呈现在 Richer「运费与分摊」待办列表；
   - 财务/助理只需选择物流商（支持原地快捷新增物流商往来单位）、输入**整车总运费**与承担方（`borneBy = 'company' | 'supplier' | 'customer'`），并选择分摊权重基准：
     - **按实收吨数分摊**（默认，在途时暂按发运吨数预分摊，未锁账期间实收回填后可一键重算尾差）；
     - **按发运吨数分摊**；
     - **含表外拼车基数分摊**（当 `PV-*` 记录了 `external_shared_tonnage`，如本业务 `16 吨` + 表外其他货 `8 吨` 共 `24 吨`、整车运费 `2,400 元` 时，仅将 `16 / 24 × 2,400 = 1,600 元` 精确分摊进本业务执行行，余 `800 元` 记录为表外拼车分担说明，完美还原 Excel 第 531 行真实算式）。
   - **放开跨负责人同车分摊限制**：修正现网 `postgresFreight.ts` 第 95 行「一张运费单不能跨业务负责人分摊」的硬拦截，允许 `admin | finance` 对同车跨两个业务负责人的拼单统一录入一张运费单（底层按各自 `execution_id` 写入 `freight_allocations`，`sales` 角色查询时沿用现有按可见分摊汇总逻辑，互不泄密）。
2. **其他成本登记、经营透视与收付款提醒**：
   - **其他成本**：装卸费、换纸箱费（FormDesk 已支持解析 `需要换纸箱 N 个`！可作为提醒线索带入备注）、港口堆存/仓储费、报关检验费等，可直接挂接在 `业务项目 (deal_id)`、`单份合同 (contract_id)` 或 `具体履约行`，沿用 `other_cost_items` / `other_cost_entries` 的 `预估 + 实际 − 冲抵` 追加式账本。
   - **经营透视与收付款提醒**：
     - 上游预计付款日 = `coalesce(pickup_date, shipping_date) + 采购合同 paymentDays`；
     - 下游预计回款日 = `coalesce(actual_received_date, arrival_date) + 销售合同 paymentDays`（已锁入月结对账单 `settlement_periods` 后自动切换为 `对账期末 + paymentDays`）；
     - 运费与其他费用预计付款日 = 费用单 `expected_payment_date`。
     - 三类现金事件自动汇入 Richer「资金与利润」的逐日累计现金占用曲线（输出峰值日期与峰值构成明细），并在临近到期/逾期时在工作台生成**应收回款与应付货款/运费提醒**。

### 6.3 互不阻塞、可渐进交付的五批次实施路线图

为控制每次变更半径、遵守 `AGENTS.md` 受影响验证门禁且全程不影响现网日常制单与排产，建议拆分为 **5 个可独立验收上线的实施批次**：

| 批次 | 实施主题 | 涉及工作区与核心交付物 | 上线后立即可用价值 & 风险隔离 |
|---|---|---|---|
| **Batch 1** | **核心库合同物理额度底座 + 单据引擎共享抽包** | - `packages/trada-core-db`：`folio.contract_products` 补齐分产品约定数量与净重列，建立 `pacta.*` Schema 与无价只读契约，打通 Folio ↔ Richer 物理数量同步<br/>- `packages/formdesk-domain`、`packages/logistics-pdf-renderer`、`frontend/integrations/logisticsDocumentPreview`：完成单据解析、签章图层、HTML/PDF 渲染与预览画布的合规抽包，`FormDesk` 回归测试全绿 + `npm run check:boundaries` 通过 | 纯底层与等行为重构，现网用户体验零变化，为 `Pacta` 铺平全部合规复用积木 |
| **Batch 2** | **独立新应用 `Pacta`（合同履约）MVP 闭环上线** | - `trada/foundation/shared/src/app-manifest.json`（端口 `8800`，`/trada/pacta/`）+ PassAuth 模块授权对接<br/>- `frontend/apps/pacta` & `backend/apps/pacta`：上线「合同履约主树（四维余量实时计算 + 跨新旧合同拆分）」「从合同延伸派车制单签章导出 PDF」「在途与实收回填」及「偏好设置 / Pacta 设置」 | 业务团队可直接在 `Pacta` 从采销合同往下发起提送货、出单盖章并回填实收，实时掌控每份合同余量 |
| **Batch 3** | **现网 `FormDesk` 导出同步归属 + `Pacta` 待归属队列** | - `frontend/apps/formdesk` & `backend/apps/formdesk`：注入 `dispatchSessionId` 会话幂等键、发货大仓 Folio 选择增强、导出 PDF 时非阻塞同步 `pacta.*`（含 SQLite `pending` 补偿）<br/>- `Pacta`：上线「待归属单据 `(N)`」收件箱与一键归属/拆分确认；一次性幂等回填现网历史导出证据（可选） | 过渡期同事无论在 `FormDesk` 还是 `Pacta` 出单，全部无损汇聚到同一棵合同履约树下，改单重导绝不重扣 |
| **Batch 4** | **`Stoka` 拆分为「客户计划」与只读「客户订单」及盘点日锚点升级** | - `frontend/apps/stoka` & `backend/apps/stoka`：左侧拆出「客户计划」与只读「客户订单」（期间合同量 vs 在途/实收拿货量 vs 计划量双层表）；切换读取 `@trada/core-db` 的 `Pacta` 客户订单投影；将盘点日 `D` 过滤锚点升级为 `warehouse_deduction_date > D`；停用旧飞书订单同步 | 计划员在 Stoka 实时看到真实合同池与大仓提货进度，彻底告别飞书双头维护，消除跨盘点日二次扣库存隐患 |
| **Batch 5** | **`Richer` 免重录消费履约、同车运费分摊与收付款提醒** | - `frontend/apps/richer` & `backend/apps/richer`：`executions` 增量对接 `pacta.*`，实现采/销异构数量自动挂价与在途→实收双阶段毛利快照、途损特殊单候选推送、基于 `PV-*` 同车组（含表外拼车基数与跨负责人）一键分摊整车运费及收付款到期提醒 | 财务与管理层零重复录单即可获得精确到车的实绩毛利、途损追踪与最大现金占用峰值预测 |

---

## 七、动工 Batch 1 前仅需顺手确认的 2 项业务默认口径

以下两项均已在方案中内置最稳妥的默认设计，若无特殊异议可直接按推荐口径进入 Batch 1 实施：

1. **上游采购合同的默认扣量口径**：在正新起酥油等真实台账中，上游工厂自提通常按**实际提货/订单装车量**扣减采购合同额度与货款，而下游客户销售合同按**客户到货实收量**结算（在途期间两者均先占用「在途待收量」）。方案默认在 `folio.contract_products.quota_deduction_basis` 采用该 `auto_direction` 口径，并允许单份合同按需切换（如上游也是到货价按实收结算时可切为 `received`）。
2. **存量历史订单的初始化范围**：上线 Batch 3 / Batch 4 时，现网统一核心库中已迁入的存量生效订单（及 FormDesk 近期有效导出批次）建议通过幂等脚本一次性迁入 `pacta.*`（有明确合同号的挂入对应合同，无合同号的标为历史 `uncontracted_confirmed` 保留展示与 Stoka 衔接），而早期 Excel 台账（如《恒伟实创-正新起酥油统计.xlsx》历史已完成月份）待需要复盘历史合同余量时再按独立导入工具核对导入，不在首期自动混入以免污染当前在途余量。
