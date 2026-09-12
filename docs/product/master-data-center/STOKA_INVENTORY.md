# Stoka 静态现状盘点

日期：2026-09-12
范围：P0 只读代码盘点；未连接服务器、数据库或飞书，未读取真实业务数据、凭据或备份文件。

本文件记录当前仓库实现，不把规划中的资料中心、真实服务器状态或飞书权限当作已核实事实。Stoka 是 PostgreSQL 独立业务边界；产品、仓库、客户供应关系、库存、在途、计划、订单、角色权限、操作日志和备份均由 Stoka 所有，不能直接移动到 PassAuth 或共享包。

## 1. 可纳入核对的资料与不可直接上移的内容

| 资料类型 | 当前持久化模型与稳定身份 | 当前语义 | 资料中心候选判断 |
| --- | --- | --- | --- |
| 可计算 SKU | `products.id`、唯一 `product_code` | `product_name`、`product_family`、`specification`、包装/计量字段、状态；只能以同仓同 SKU 参加供需计算 | 候选：SKU 身份、编码、名称、系列、已核实包装与净重；仍须保留 Stoka 的计算门槛 |
| 待配置规格 | `pending_product_specifications.id`、活动期唯一 `product_code` | 净重无法换算的规格；`lifecycle` 为 `pending`、`promoted` 或 `deleted`，仅 `pending` 经 `/products` 合并读出 | 候选：可作为待核对资料；不得成为 Stoka 可计算 SKU，也不得用零或默认重量补齐 |
| 产品单位词典 | `product_units(kind, name)` 唯一 | `kind` 为 `measure` 或 `package`；还会从 SKU/待配置规格汇总并附带内建常用单位 | 参考字典，不应仅因名称相同独立迁移为全局业务规则 |
| 港口大仓 | `warehouses.id`、唯一 `warehouse_code` | `warehouse_name`、`port_name`、`region`、自由文本 `warehouse_type`、`status`；库存、在途、计划拆分和订单均指向该对象 | 候选：身份、名称、别名、经确认地点和类型；“港口大仓”与库存核算范围继续由 Stoka 解释 |
| 客户主体 | `customers.id`、唯一 `customer_code` | 仅代码和名称；客户范围是 Stoka 本地授权 | 候选：需与其它 App 逐条核对的实际主体；不能从名称自动合并 |
| 客户供应关系 | `product_customer_bindings(product_id, customer_id)` 唯一 | 表达当前为某客户供应的主 SKU；没有启停字段，删除表示停止供应 | 保留在 Stoka：这是产品对客户的业务可用关系，不是共同产品字段 |
| 备选 SKU 资料 | `product_customer_substitutions` | 同客户、同产品系列、active SKU 的排序参考；当前预测和分配不自动替代 | 保留在 Stoka，不能因目录统一而改变 SKU 独立计算 |
| 计划拆分模板 | `customer_plan_split_templates` 与 `..._lines` | 客户维度的名称/季节标签和港口大仓比例，比例总和必须为 100% | 保留在 Stoka：它是客户计划的业务规则 |
| 飞书来源标签 | Bitable 的 `source`/`feishu_record_id`，Sheets 的设置、快照和映射 | 用于确定来源、全量同步、审计和防止旧来源复活 | 不作为共同主档字段；资料中心须拥有独立连接、Base、表和映射 |

## 2. SKU 与包装字段语义、空值和计算门槛

`products` 是正式 SKU 表。`id` 和 `product_code` 都必须唯一；`product_name`、`product_family`、`specification`、`package_unit`、`measure_unit`、`base_unit`、`status` 非空。`base_unit` 默认吨，库存、计划、订单和船期的业务数量以吨存储，数量精度为 `numeric(12,3)`。

| 字段 | 语义 | 空值与规则 |
| --- | --- | --- |
| `package_unit` | 包装标签，例如箱、桶；不是质量单位 | 非空，NFKC 归一化，1–12 字符，拒绝 kg/吨等质量单位 |
| `package_quantity` | 每个包装的原始数值表达 | 可空；新式结构化规格与 `measure_unit` 配合。历史兼容 SKU 可以为空，不能仅以该字段为空断言 SKU 不可用 |
| `measure_unit` | `package_quantity` 的计量单位 | 非空；kg、g、吨及其中文别名被规范化，其他合规文本可保留 |
| `box_weight_kg` | 单包装质量的权威换算值（名称沿用 box） | 正式 SKU 非空、正数、三位小数；所有库存/计划/订单计算和吨/包装换算依赖它 |
| `box_conversion_rate` | 吨到包装的兼容/派生换算 | 非空，但写入和展示应由 `box_weight_kg` 重新推导，不能把它作为独立权威 |
| `specification` / `specification_notes` | 可读规格文本与补充说明 | 前者非空、后者非空默认空串；文字不能代替重量换算证据 |
| `shelf_life_days` | 保质期天数 | 可空；提供时为正整数 |
| `min_production_qty` | 最小生产量 | 可空；提供时为非负 `numeric(12,3)` |
| `status` | SKU 运行状态 | 默认 `active`；非 active SKU 不可作为新业务计算输入 |

创建或修改时，若能从 `package_quantity + measure_unit` 精确得到 kg，则写入正式 SKU；未知质量规格写入待配置表，`box_weight_kg` 与 `box_conversion_rate` 对 API 输出为 `null`，`storage_state` 为 `pending`。待配置规格补齐净重后以同一 ID 晋升为正式 SKU，旧待配置记录保留生命周期证据。正式 SKU 不允许改成未知重量。

对于已被计划、订单、库存/库存快照或船期引用的正式 SKU，包装单位或每包装重量不能原地修改；后端会拒绝。这与资料中心计划中的“实质包装或净重变化另建 SKU、保留旧引用”一致。`product_customer_bindings` 的主 SKU 也要求 SKU 为 active 且重量已配置。备选 SKU 不参与自动库存替代。

## 3. 仓库、客户与引用关系

仓库是实际可用港口大仓，字段为 `warehouse_code`、`warehouse_name`、`port_name`、`region`、`warehouse_type`、`status`。`warehouse_type` 是可扩展文本，当前实现不从港口名推导；因此服务器盘点必须取实际值，不能按代码或名称猜类型。计划拆分、订单、库存、在途和计算结果保存 `warehouse_id`；客户计划和订单没有客户 DC 或 DC→仓库映射模型。

客户产品绑定是创建计划/订单的前置条件。停止供应以删除绑定表示；历史需求保留其客户、产品引用，但后续计算把未供应组合视为主数据异常。删除产品或仓库会先检查计划、订单、库存、船期等引用；有活动业务引用时拒绝删除。删除路径会清理派生计算表，但不应用于正式资料整合或历史重写。

## 4. 实际读写入口和权限

下表 `/api/...` 是应用内部相对路由；公开前缀为 `/trada/stoka/api/...`，不是退役的根 `/api/*`。

| 领域 | 读取入口 | 写入入口 | 服务端权限 |
| --- | --- | --- | --- |
| 产品与待配置规格 | `GET /api/products` 合并正式和 `pending` 行，标记 `storage_state` | `POST /api/products`、`PATCH /api/products/:id`、删除及硬删除 | 读只要求登录；创建/更新/普通删除要求 `config.master_data.write`；硬删除额外要求 `config.master_data.hard_delete` |
| 产品单位 | `GET /api/product-units` | `POST /api/product-units` | 读登录；写 `config.master_data.write` |
| 仓库 | `GET /api/warehouses` | `POST /api/warehouses`、`PATCH`、`DELETE` | 读登录；写 `config.master_data.write` |
| 客户及供应关系 | `GET /api/customers`、`GET /api/product-customer-bindings` | 客户和绑定的 POST/PUT/PATCH/DELETE | 客户维护 `config.customer_workbench.write`，读取还受业务读取权限和本地客户范围过滤 |
| 计划/订单飞书连接 | `GET /api/feishu-bitable/status` | settings、probe、字段检测、preview | 设置动作同时要求管理员角色与 `system.parameters.manage` |
| 计划/订单同步 | `POST /api/feishu-bitable/sync` | 按请求表和拥有的计划/订单写权限同步 | 分别要求 `entry.demands.write` / `entry.outbound_registration.write`；客户范围同样校验 |
| 库存/在途飞书来源 | `GET /api/feishu-inventory/settings` | connection、settings、inspect、preview、confirm | 读取设置要求设置读取或库存+船期双写；来源保存还要求 `entry.inventory.write`、`entry.shipments.write`、`system.parameters.manage`；预览/确认要求前两项双写 |
| 备份与恢复 | `GET /api/backups`、告警 | 创建、导入、恢复 | 管理员角色和 `system.backups.manage` |

平台管理员进入 Stoka 时被赋予有效 `admin` 角色和全部 Stoka 权限；普通账户仍以 Stoka 本地 `users`、角色、`user_permission_overrides` 与 `user_customer_scopes` 为准。客户范围与业务角色不能进入 PassAuth 或资料中心共享权限。所有主数据、来源配置和同步写入均调用操作日志；日志 API 另需 `system.operation_logs.read`。

## 5. 两套飞书来源及隔离

Stoka 现有飞书连接是业务数据连接，不能被资料中心复用。

1. **计划和订单：飞书多维表格（Bitable）**。`feishu_bitable_settings` 保存 Stoka 的应用凭据、Bitable token、计划/订单 table ID、字段映射、probe 和 sync 状态。环境变量只作后备。App Secret 不在公开状态响应或审计明文中返回。同步以 Bitable `record_id` 为计划和订单身份；客户、仓库、SKU、日期只是业务维度，不能合并同日同仓的不同飞书订单。来源键由当前应用、表和映射生成；全量校验通过后 upsert 当前记录，并清除当前来源中已缺失或已换来源的同步记录。任一映射/记录错误时不提交部分业务写入。
2. **库存和在途：飞书普通电子表格（Sheets）**。`feishu_inventory_settings` 独立保存来源 URL、按工作表的 SKU 映射、仓库映射、忽略表和合计行规则；它复用 Stoka 应用凭据，但不复用 Bitable 文档、表 ID、列映射或同步状态。来源链接或映射更改会清空 `last_snapshot_id`，使库存事实查询失效关闭，直至完整工作簿重新确认。

两种来源只在每日北京时间 09:00 自动同步；其他时间必须显式触发。登录/硬刷新不会拉取，已退役的 `POST /api/feishu-bitable/login-sync` 返回 410。资料中心后续接入时须保持该时机与现有业务来源不变。

## 6. 库存、在途和历史快照

当前库存事实只接受已确认的 Sheets 完整批次。`inventories` 保存当前仓库+SKU余额、余额日期、来源、来源快照 ID、更新时间和状态；`inventory_snapshots` 保留余额历史和被取代时间。`shipment_schedule_snapshots` 与 `shipment_schedule_lines` 保存不可变周度在途批次及行来源；只有一个 `is_current` 批次可供预测。

确认前先生成账号绑定、单次使用、15 分钟有效的预览令牌；令牌绑定来源内容哈希、来源版本、来源规则、凭据摘要、当前在途快照和现有库存摘要。确认时任一来源、映射、库存或在途变化都要求重新预览。成功确认在同一事务内：创建新在途快照、将旧 `inventories.status='normal'` 全部退役、写入新库存、为每个完整 SKU 工作表中缺失的 active 仓库写入带当日来源日期的 `feishu_sheets_absent` 零余额、更新 `last_snapshot_id`、记录审计并触发计算。来源缺行不会沿用旧余额。

运行期查询以 `feishu_inventory_settings.last_snapshot_id`、当前快照、`source_document.kind='feishu_sheets'` 与当前 `source_url` 联结过滤库存和历史快照；旧人工/演示/Excel 行即使保留在数据库或备份，也不能作为回退来源。`shipments` 和 `shipment_import_mappings` 仍是 Stoka 历史/导入模型，不能据此推断为当前库存与在途的可写来源。

## 7. 备份、恢复和保留边界

备份为单个 `repeatable read read only` PostgreSQL 快照，生成含 checksum 的私有 JSON 文件。它包含产品单位、待配置规格、正式产品、客户、绑定/备选关系、仓库、计划模板、计划/订单、两套飞书设置和 Bitable 同步记录、库存、库存历史、在途快照与行、导入映射及派生计算结果。因 `feishu_bitable_settings` 在备份清单中，备份介质可能含 Stoka 飞书连接敏感字段，服务器整合时必须按私有敏感备份处理，不能复制入资料中心文档、Git 或普通迁移产物。

备份不包括 Stoka 用户、权限覆盖、客户范围、操作日志、备份/恢复元数据、预览令牌和 `retired_model_audit`。`retired_model_audit` 是不可被应用备份/恢复重新激活的历史证据。恢复要求管理员权限和确认文本，会先创建 restore 前备份；恢复时清空预览令牌，拒绝已退役库存字段和参数回灌，并在恢复后校验目录完整性和重算。它不是资料中心迁移的授权或替代方案。

## 8. 建议的服务器只读核对 SQL

以下 SQL 仅用于获授权后的服务器**只读**盘点。应使用只读账号或显式 `BEGIN READ ONLY`，不输出 `app_secret`、备份路径、来源 URL 或业务明细到聊天/提交记录。查询结果只应写入获授权的、受控的 P0 对照工件。

```sql
BEGIN TRANSACTION READ ONLY;

-- 正式可计算 SKU 与待配置规格数量；不把 pending 当作可计算 SKU。
SELECT
  (SELECT count(*) FROM products) AS product_rows,
  (SELECT count(*) FROM products WHERE status = 'active') AS active_product_rows,
  (SELECT count(*) FROM pending_product_specifications WHERE lifecycle = 'pending') AS pending_specification_rows,
  (SELECT count(*) FROM products WHERE status = 'active' AND box_weight_kg IS NOT NULL AND box_weight_kg > 0) AS active_computable_skus;

-- 包装字段的结构化覆盖情况与不应被猜测的缺失项。
SELECT
  CASE
    WHEN status <> 'active' THEN 'inactive'
    WHEN box_weight_kg IS NULL OR box_weight_kg <= 0 THEN 'not_computable'
    WHEN package_quantity IS NULL THEN 'legacy_weight_only'
    WHEN measure_unit IS NULL OR btrim(measure_unit) = '' THEN 'structured_measure_missing'
    WHEN package_unit IS NULL OR btrim(package_unit) = '' THEN 'package_unit_missing'
    ELSE 'structured_and_computable'
  END AS packaging_state,
  count(*) AS sku_count
FROM products
GROUP BY 1
ORDER BY 1;

-- 待配置规格中哪些字段仍未知；不选择、也不填补任何真实值。
SELECT
  CASE WHEN package_quantity IS NULL THEN 'package_quantity_null' ELSE 'package_quantity_present' END AS package_quantity_state,
  CASE WHEN measure_unit IS NULL OR btrim(measure_unit) = '' THEN 'measure_unit_missing' ELSE 'measure_unit_present' END AS measure_unit_state,
  count(*) AS pending_count
FROM pending_product_specifications
WHERE lifecycle = 'pending'
GROUP BY 1, 2
ORDER BY 1, 2;

-- 仓库类型是自由文本：以实际存量分布而非名称或港口猜测类型。
SELECT warehouse_type, status, count(*) AS warehouse_count
FROM warehouses
GROUP BY warehouse_type, status
ORDER BY warehouse_type NULLS FIRST, status;

-- 仅统计当前飞书库存是否具备当前来源批次；不读取来源地址或数值。
SELECT
  i.update_source,
  i.status,
  CASE WHEN i.source_snapshot_id = s.last_snapshot_id THEN 'current_settings_snapshot' ELSE 'other_or_unbound_snapshot' END AS source_binding,
  count(*) AS inventory_row_count
FROM inventories i
LEFT JOIN feishu_inventory_settings s ON s.id = 'default'
GROUP BY 1, 2, 3
ORDER BY 1, 2, 3;

-- 只核对飞书配置是否存在和最新状态；不要 SELECT app_secret、token、URL 或映射 JSON。
SELECT
  EXISTS (SELECT 1 FROM feishu_bitable_settings) AS bitable_settings_present,
  EXISTS (SELECT 1 FROM feishu_inventory_settings WHERE id = 'default') AS sheets_settings_present,
  (SELECT last_sync_status FROM feishu_inventory_settings WHERE id = 'default') AS sheets_last_sync_status,
  (SELECT last_snapshot_id IS NOT NULL FROM feishu_inventory_settings WHERE id = 'default') AS sheets_current_snapshot_bound;

ROLLBACK;
```

## 9. 服务器数据整合前必须由用户决定或核实

1. 主会话已依据当前用户的实施请求完成服务器只读盘点，真实资料保存在被 Git 忽略的私有目录；此项不再重复索取只读授权。本文仍只描述静态实现，实际结果以执行记录为准。
2. 每个 Stoka 客户、SKU、仓库与 FormDesk/Richer 记录的实际对应关系、保留 ID、别名和冲突字段采用值；名称相同不是合并依据。
3. 产品包装的业务判定：`legacy_weight_only` 的 SKU 是否已有可证明的结构化包装来源，还是应保留现有兼容表达；待配置规格的未知质量不能由迁移补零或猜测。
4. Stoka 港口大仓与资料中心“仓库/地点”的层级映射：哪些是同一物理地点，哪些只是库存核算桶，哪些客户收货关系必须保持本地。
5. 主资料 Base 尚未建立（本轮用户确认）；需核定新目录所有者、资料中心独立连接和具体人员权限、可接受同步延迟。双向同步和现有 Stoka 两套业务来源隔离已确定。
6. 正式迁移时的引用保留、停写窗口、备份/恢复责任和批准范围；本盘点不授权读写飞书、变更服务器数据、创建备份、提交、push 或部署。

## 10. 关键实现位置

- 数据模型：[schema.ts](../../../backend/apps/stoka/server/db/schema.ts)
- 主数据 API 与服务：[masterDataRoutes.ts](../../../backend/apps/stoka/server/modules/masterData/masterDataRoutes.ts)、[masterDataService.ts](../../../backend/apps/stoka/server/modules/masterData/masterDataService.ts)
- 包装/数量校验：[productPackaging.ts](../../../backend/apps/stoka/server/modules/shared/productPackaging.ts)、[productQuantity.ts](../../../backend/apps/stoka/server/modules/shared/productQuantity.ts)
- 权限：[permissions.ts](../../../backend/apps/stoka/server/modules/auth/permissions.ts)
- Bitable：[feishuBitableRoutes.ts](../../../backend/apps/stoka/server/modules/feishuBitable/feishuBitableRoutes.ts)、[feishuBitableSyncService.ts](../../../backend/apps/stoka/server/modules/feishuBitable/feishuBitableSyncService.ts)
- Sheets、快照与 fail-closed 查询：[feishuInventoryRoutes.ts](../../../backend/apps/stoka/server/modules/feishuSheets/feishuInventoryRoutes.ts)、[feishuInventoryService.ts](../../../backend/apps/stoka/server/modules/feishuSheets/feishuInventoryService.ts)、[feishuSourceSql.ts](../../../backend/apps/stoka/server/modules/feishuSheets/feishuSourceSql.ts)
- 备份/恢复：[backupService.ts](../../../backend/apps/stoka/server/modules/backup/backupService.ts)、[backupRoutes.ts](../../../backend/apps/stoka/server/modules/backup/backupRoutes.ts)
- 领域约束：[stoka-rules.md](../../domain/stoka-rules.md)
