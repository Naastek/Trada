# Richer P0 静态资料现状盘点

> 盘点日期：2026-09-12。范围限于仓库静态源码、迁移和运维脚本；未连接数据库、未读取生产配置、未启动服务。本文件不包含真实业务资料、连接信息或凭据。

## 结论与边界

Richer 现在以独立 PostgreSQL 数据库保存资料与管理会计事实。共同资料候选为：客户集团、往来单位、我方主体、品类、产品及历史客户抬头；业务组属于 Richer 的管理聚合，合同、订单/执行、对账、价格、成本、利润和文件属于 Richer 业务事实，不能直接迁入资料中心。

源码中没有飞书/Lark/Bitable 客户端、`app_token`/`table_id` 映射、来源游标、同步任务或来源版本表。合同识别调用 Qwen，但只产生人工复核草稿，既不导入飞书资料，也不写入正式资料。因此，任何“Richer 资料来自飞书”或双向同步的结论都仍待服务器/飞书侧核实，不能由本仓库证明。

Richer 没有仓库、地点、收货地址、收货人、港口或地点—客户关系的数据模型；它也没有产品净重、包装单位或换算依据。`products.unit` 仍是旧兼容列（非空、默认空字符串），当前 API 明确拒绝读写；计量单位必须由合同和执行依据逐份填写，不能把该列当作生效资料。

## 资料字段对照

下表 `/api/...` 是应用内部相对路由；公开前缀为 `/trada/richer/api/...`，不是退役的根 `/api/*`。

| Richer 资料类型 | 表与主键 | 当前字段及语义 | 空值/状态语义 | 写入与读取入口 | 可作为共同资料的判断 |
| --- | --- | --- | --- | --- | --- |
| 客户集团 | `customer_groups.id` | `name` 是经营归总身份；`status`；创建/更新时间 | 名称非空且全局唯一；`active`/`inactive` | `GET/POST/PATCH/DELETE /api/customer-groups` | 候选共同事实。它不是签约、开票或收付款法律主体。 |
| 业务组 | `business_portfolios.id` | `customer_group_id`、同集团内唯一 `name`、创建人、`status` | `active`/`archived`；必须归属集团 | `GET/POST/PATCH/DELETE /api/business-portfolios` | **Richer 私有**管理层级，不迁入共同资料。 |
| 往来单位 | `parties.id` | `name`、可选 `tax_id`、可选 `customer_group_id`、`status`；角色在 `party_roles`；联系人在 `party_contacts` | 名称全局唯一；非空税号全局唯一；`customer_group_id` 只允许有 `customer` 角色时设置；角色为 `customer`/`supplier`/`carrier`；`active`/`inactive` | `GET/POST/PATCH/DELETE /api/parties` | 候选共同法律身份及角色关系。一个实体可多角色；不能把角色拆成重复身份。 |
| 往来单位联系人 | `party_contacts.id` | `party_id`、`name`、`phone`、`is_primary` | 名称/电话存储层默认为空字符串；可多条；API 返回、更新“主联系人优先且最早”的一条 | 随 `/api/parties` 返回；在 Party 新增/更新中写入 | 应留在往来单位的附属资料，不能推断为地点联系人或客户集团联系人。 |
| 历史客户抬头 | `customer_titles.id` | `customer_party_id`、`name`、可选 `tax_id`、`status` | 同一客户单位下名称唯一；非空税号全局唯一；`active`/`inactive` | 仅 `GET /api/customer-titles`（清理用，响应不含税号）及 `DELETE /api/customer-titles/:id`；合同流程仍可引用 | **历史/合同抬头资料**。必须保留 ID 与合同引用，不应因“客户抬头=客户单位”直接删除或重写。 |
| 我方主体 | `own_entities.id` | `name`、可选 `short_name`、可选 `tax_id`、`status` | 名称全局唯一；非空税号全局唯一；`active`/`inactive` | `GET/POST/PATCH/DELETE /api/own-entities` | 候选共同法律身份；不得只按名称与往来单位合并，需逐项核验税号及我方/对方角色。 |
| 品类 | `categories.id` | `name`、`status` | 名称唯一；`active`/`inactive` | `GET/POST/PATCH/DELETE /api/categories` | 当前是 Richer 业务字典。除非证明有长期跨 App 的相同含义与消费者，不上移。 |
| 产品/规格 | `products.id` | 系统生成且不可修改的 `code`、`name`、`category_id`、可选 `specification`、`status`，以及旧 `unit` 兼容列 | `code` 唯一；`specification` 可为 `NULL`，表示未记录规格而非零/默认规格；`active`/`inactive` | `GET/POST/PATCH/DELETE /api/products`；服务端生成 `PRD-######` 编码并拒绝 API 的 `code`、`unit` 写入 | 候选共同产品资料，但未表达 SKU 包装、净重、包装单位或换算。实质规格变化不能靠推测覆盖现有产品。 |
| 收货地点/仓库 | 无 | 无 | 不适用 | 无 | 不存在于 Richer；不可从 `price_basis=delivered`、合同地址文本或往来单位联系人推导。 |

`legal_contracts.quantity_unit`、`legal_contract_revisions.quantity_unit`、`execution_bases.quantity_unit` 是合同或执行依据自身的商业约定；可为 `NULL`，且不是产品资料字段。完整合同/已完成执行依据的业务校验会要求相应资料齐备，但草稿可以未填。

## 引用、历史与快照保护

| 被引用资料 | 主要引用表 | 历史保护与切换含义 |
| --- | --- | --- |
| 客户集团 | `business_portfolios.customer_group_id`、`parties.customer_group_id`、`trade_deals.customer_group_id` | 业务、业务组和客户单位以 ID 引用。销售合同与对账还校验销售往来单位属于业务的客户集团。不能按当前名称重配历史业务。 |
| 往来单位 | `party_roles`、`party_contacts`、`customer_titles`、`trade_deals.customer_party_id`、`deal_leg_terms.party_id`、`legal_contracts.party_id`、`legal_contract_revisions.party_id`、`freight_orders.carrier_party_id`、`settlement_periods.party_id`、`document_links` | 合同当前行和修订行均保留 Party ID；删除前会检查合同、对账、执行、运费、条款和文件等引用。角色不可从已引用单位移除；已存在销售合同的客户单位不可换客户集团。 |
| 我方主体 | `legal_contracts.own_entity_id`、`legal_contract_revisions.own_entity_id` | 主合同与每次修订都引用主体 ID；生效合同正在使用时不能停用，任一当前/历史合同引用会阻止删除。不存在主体字段快照，历史显示仍依赖保留的主体记录。 |
| 产品/品类 | `trade_deals.product_id/category_id`、`legal_contract_products`、`legal_contract_revision_products` | 合同及每次修订用关联表保存产品 ID 和顺序，未保存产品名称/规格的文本快照。已有合同、执行或结算证据的业务不能换产品；已有业务或合同引用的产品不能删除。资料中心切换必须保留 Richer ID 映射和旧版本可读性。 |
| 客户抬头 | `legal_contracts.customer_title_id`、`legal_contract_revisions.customer_title_id` | 仅销售合同可使用，且复合外键要求该抬头属于同一 `party_id`。当前与历史修订任一引用均阻止删除。 |

除资料引用外，Richer 已形成以下不可被主资料更新覆盖的业务快照/证据：

- `legal_contract_revisions` 保存每次合同修订的主体、往来单位、客户抬头、数量单位、价格、税、期间与状态；`legal_contract_revision_products` 保存该修订的产品关联。
- `executions` 冻结采购/销售合同、合同修订、执行依据和价格区间 ID；`profit_snapshots` 按执行记录与 revision 保存利润输入哈希和金额快照。
- `settlement_revisions`/`settlement_lines` 保存已确认对账修订及金额；`verified_profit_declarations` 保存月度确认利润组件和证据文档 ID。
- `documents` 有根文件、版本和当前标记；合同主件、报价、补充协议、订单和对账单均为证据。`audit_events` 只记录操作者、动作、目标和时间，`reason` 由当前实现写为固定的 `Richer business operation`，不保存字段前后值。

资料中心接管共同字段时，应只新增统一 ID、来源映射和有效版本投影；不得重写以上合同、执行、结算、利润、文件或审计证据。若要展示历史名称/规格，需要明确保留旧资料或增设经授权的历史展示快照，不能以当前资料伪造过去。

## 权限与可见范围

每个业务请求先要求有效 PassAuth `richer` grant 和有效 Richer profile。Richer 本地保存 `admin`、`finance`、`sales` 角色、启停状态和逐用户 allow/deny 覆盖；平台管理员在 Richer 内固定提升为 `admin`。销售人员的业务、合同、执行和聚合查询按 `trade_deals.owner_auth_user_id` 限制，财务/管理员可读全局；该数据范围不会因功能权限 allow 扩大。

资料读取目前较宽：`parties`、客户集团、我方主体、品类和产品列表对已认证 Richer 用户开放，Party 读取包含税号及主联系人；历史客户抬头列表需要 `master_data.manage` 且 API 不返回税号。资料新建权限分为 `master_data.customer_groups.create`、`master_data.parties.create`、`master_data.products.create`；普通业务员只能新增单一角色 Party。编辑、停用和删除均要求 `master_data.manage`，且当前默认仅管理员/财务拥有；显式 deny 优先于角色默认。资料中心不能把这些授权写入 PassAuth，需将其自身查看/新建/编辑/合并/停用权限与 Richer 的候选可用规则并列校验。

## 飞书来源与维护入口

- **源码证据：无 Richer 飞书来源。** 检索 Richer 前后端与运维目录未发现 Feishu/Lark/Bitable SDK、API 路由、连接配置、Base/表/record ID、同步游标、同步队列或来源版本字段。
- **不能误判为飞书：** `POST /api/contract-recognitions` 仅将用户提交的 PDF/PNG/JPEG 或粘贴文本送至 Qwen，返回可编辑、未正式写入的识别建议；它不是资料来源集成。
- **现行维护路径：** “基础资料”前端通过 Richer API 直接写入上述 PostgreSQL 表；合同录入的就地新增同样调用 `/api/parties`、`/api/customer-groups`、`/api/products` 等 Richer API。
- **待服务器核实：** Richer 之外是否存在人工导出/导入、飞书表、定时脚本或反向代理环境变量。该核实必须在获授权的服务器与飞书范围内进行，不能用本地源码替代。

## 备份与恢复

生产脚本 `scripts/backup-production.sh` 对指定 Richer Postgres 库使用 `pg_dump --format=custom --serializable-deferrable`，验证 dump 可由 `pg_restore --list` 读取；同时打包 Richer 附件存储，并在归档前后核对附件清单，再生成和验证 manifest。数据库和附件根目录必须分离。

`scripts/restore-production.sh` 先验证备份 manifest 与精确确认文本、创建 pre-restore 备份，停止 Richer app，再以 `pg_restore --clean --if-exists --single-transaction` 恢复数据库，交换已验证的附件目录，并在健康检查通过后完成。资料中心迁移若涉及 Richer 数据，必须沿用“先可恢复备份、映射/版本批次一致、正式写入另行授权”的约束；不能只备份数据库而遗漏合同附件。

## 建议的只读 SQL（待获授权后执行）

以下 SQL 仅用于结构/数量/引用盘点，不选择客户名称、税号、联系人、合同金额、文件名或正文。先在确认的 Richer PostgreSQL 只读连接中执行；不要在本地或其他 App 数据库猜测运行。

```sql
-- 1. 核实目标库是否具有本盘点依赖的资料和历史表（不读取业务行）。
select table_name
from information_schema.tables
where table_schema = 'public'
  and table_name in (
    'customer_groups', 'business_portfolios', 'parties', 'party_roles',
    'party_contacts', 'customer_titles', 'own_entities', 'categories', 'products',
    'trade_deals', 'legal_contracts', 'legal_contract_revisions',
    'legal_contract_products', 'legal_contract_revision_products',
    'executions', 'profit_snapshots', 'settlement_periods', 'settlement_revisions',
    'settlement_lines', 'documents', 'audit_events'
  )
order by table_name;

-- 2. 只输出各候选资料表的总数与状态数，作为迁移 dry-run 输入。
select 'customer_groups' as entity, count(*) as total,
       count(*) filter (where status = 'active') as active,
       count(*) filter (where status = 'inactive') as inactive
from customer_groups
union all
select 'parties', count(*), count(*) filter (where status = 'active'),
       count(*) filter (where status = 'inactive') from parties
union all
select 'own_entities', count(*), count(*) filter (where status = 'active'),
       count(*) filter (where status = 'inactive') from own_entities
union all
select 'categories', count(*), count(*) filter (where status = 'active'),
       count(*) filter (where status = 'inactive') from categories
union all
select 'products', count(*), count(*) filter (where status = 'active'),
       count(*) filter (where status = 'inactive') from products
union all
select 'customer_titles', count(*), count(*) filter (where status = 'active'),
       count(*) filter (where status = 'inactive') from customer_titles;

-- 3. 只计数关键历史引用，确认任何迁移都必须保留映射而非物理删除。
select
  (select count(*) from business_portfolios) as business_portfolios,
  (select count(*) from trade_deals where customer_group_id is not null) as deals_with_group,
  (select count(*) from legal_contracts where own_entity_id is not null) as contracts_with_own_entity,
  (select count(*) from legal_contract_revisions where own_entity_id is not null) as revisions_with_own_entity,
  (select count(*) from legal_contract_products) as current_contract_product_links,
  (select count(*) from legal_contract_revision_products) as revision_product_links,
  (select count(*) from executions) as frozen_executions,
  (select count(*) from profit_snapshots) as profit_snapshots,
  (select count(*) from settlement_revisions) as settlement_revisions,
  (select count(*) from documents) as document_versions;

-- 4. 只统计信息缺口，避免把 NULL/空值自动补成有效资料。
select
  (select count(*) from products where specification is null) as products_without_specification,
  (select count(*) from products where unit = '') as legacy_products_without_unit,
  (select count(*) from parties where tax_id is null) as parties_without_tax_id,
  (select count(*) from own_entities where tax_id is null) as own_entities_without_tax_id,
  (select count(*) from legal_contracts where quantity_unit is null) as contracts_without_quantity_unit,
  (select count(*) from execution_bases where quantity_unit is null) as execution_bases_without_quantity_unit;
```

## 必须由用户确认的语义与服务器整合参数

1. 客户集团是否确认为跨 App 的唯一经营归总对象；其与 FormDesk/Stoka 客户及 Richer 的历史 `customer_titles` 如何匹配，尤其是集团、客户法律主体和旧抬头是否允许一对多。
2. 往来单位与我方主体出现相同名称或税号时，是否以一个统一法律身份加角色关联管理；谁可裁决“同一”及冲突税号，哪些记录只能标为待匹配。
3. 逐条确认产品的真实对应关系、品牌/规格和可证明的包装净重；名称及规格只提供候选证据。未知保持未知、未达 Stoka 条件不得计算已由计划确定；旧 `unit` 不参与有效字段冲突裁决。
4. 确认具体仓库、库存范围和客户收货地点之间的对应；共同地点及其客户专属关系的边界已由计划确定。Richer 没有可迁移的地点来源，不能从合同 `delivered` 条款推导。
5. 用户已确认主资料 Base 尚未建立；核定新建目录的所有者、读写人员和独立连接授权，实测并发与来源归因能力。双向同步、无修改审批及不复用 Stoka 业务连接已确定。
6. 资料中心采用统一 ID 后，Richer 的本地 ID 映射、有效版本投影和历史名称展示保留期；合同修订、执行、利润、结算与附件均不接受批量重写。
7. 资料查看、新增、编辑、合并、停用的授权矩阵。当前 Richer 的资料列表对已认证用户可读，而编辑/停用/删除为 `master_data.manage`；资料中心权限是否更细，以及嵌入 Richer 时如何取两边权限交集，需明确。
8. 主会话已核对服务器数据库、资料和直接引用，见同目录实施记录；尚未完成的是人工/外部定时资料链路、备份恢复演练及资料中心生产资源分配。本文件自身仍是静态实现盘点。

## 关键代码位置

- 模型、约束和外键：`backend/apps/richer/server/db/schema.ts`。
- 资料 DTO、合同/执行快照形态与数据范围：`backend/apps/richer/server/domain.ts`、`backend/apps/richer/server/postgresBusinessRepository.ts`。
- HTTP 读写与合同识别：`backend/apps/richer/server/businessRoutes.ts`。
- 本地角色和功能权限：`backend/apps/richer/server/profile.ts`、`backend/apps/richer/server/permissions.ts`。
- 前端资料/API 入口：`frontend/apps/richer/src/api.ts`、`frontend/apps/richer/src/App.tsx`。
- 独立 Postgres 与备份/恢复实现：`backend/apps/richer/README.md`、`backend/apps/richer/scripts/backup-production.sh`、`backend/apps/richer/scripts/restore-production.sh`。
