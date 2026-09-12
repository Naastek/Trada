# FormDesk P0 静态现状盘点

状态：仅基于仓库当前源码的静态盘点，未启动服务、未打开本地或服务器数据库、未访问飞书或生产环境。本文不含真实业务数据、服务器路径或凭据。服务器只读执行结果和旧库差异见同目录实施记录。

## 结论和边界

FormDesk 的资料权威目前是应用私有 SQLite，不存在飞书连接、同步游标、来源映射或资料版本表。`serviceCompanies` 在 UI 中叫“主体”，语义是提货/送货单上的我方抬头；`upstreamCompanies` 是上游公司名称字典；`customers`、`products`、`warehouses` 均是制单资料。合同和签章与这些资料存在引用，必须随迁移影响分析纳入，但不属于本期自动共享的对象。

制单在浏览器中保留草稿并调用解析/PDF 导出；后端不保存正式单据、PDF 或逐单资料快照。因此，资料迁移不能把今天的资料回填为过去单据事实，也没有 FormDesk 内部单据表可供反向更新。

## 存储、对象和字段

运行时默认通过 `SQLITE_PATH` 解析 SQLite 文件；默认相对路径为 `data/formdesk.sqlite`。模式由启动时的 `ensureSchema` 原地补列，非迁移文件。表中 `id` 均为应用生成的字符串；没有统一资料 ID、`created_at`/`updated_at` 或对象状态字段（签章与用户除外）。

| 当前资料类型 / 表 | 字段与当前语义 | 必填和空值语义 | 现有关系、唯一性与注意事项 |
| --- | --- | --- | --- |
| 客户 `customers` | `id`；`name` 客户名称；`short_name` 客户简称；`created_by_user_id` 创建人本地 user id；`pickup_service_company_id` / `delivery_service_company_id` 默认提货/送货我方抬头 | `name` 写入时 trim 后不得为空；其余列保存空字符串。API 输出时两个抬头 ID 会保持为空字符串而非省略。 | `name` 在可建立索引时全局唯一；若旧库已有同名记录，代码不会建立该唯一索引，但新建/修改仍按名称拒绝重复。两个主体 ID 没有 SQLite 外键。普通用户新建客户会自动获得该客户权限。 |
| 我方主体 `service_companies` | `id`；`name` 我方抬头全称；`short_name` 简称 | `name` 必填；简称可为空字符串。 | `name` SQLite 唯一。客户的默认抬头通过裸 ID 指向它；签章的 `service_company_id` 也通过裸 ID 指向它。删除主体会同时删除关联业务章，却不会由数据库阻止或清理客户默认抬头。 |
| 上游公司 `upstream_companies` | `id`；`name` 上游公司全称；`short_name` 简称 | `name` 必填；简称可为空字符串。 | `name` SQLite 唯一。制单草稿实际保存/解析的是自由文本 `upstreamCompanyName`，并没有 `upstream_company_id`；字典只用于预填和选择，不能将历史或草稿文本当成稳定外键。 |
| 产品 `products` | `id`；`official_name` 正式名称；`alias_name` 别名；`specification` 规格；`unit` 单位；`requires_contract` 是否制单必须填写上游合同号 | 正式名称必填。别名、规格、单位都可为空字符串；`requires_contract` 为 `0/1`，API 转为 boolean，新建缺省为 `true`。 | 没有名称、规格或 SKU 唯一约束，也没有包装、净重、换算、启停或版本字段。草稿仅保留 `productId`，导出时按当时读取的产品资料显示名称/规格；无已导出单据快照。 |
| 仓库 `warehouses` | `id`；`customer_id` 所属客户；`destination_name` 目的地；`warehouse_name` 收货仓；`receiver_name`、`receiver_phone`、`receiver_address` 收货信息 | `customer_id`、目的地、收货仓必须是 trim 后非空；收货人、电话、地址可为空字符串。 | `customer_id` 是 SQLite 外键，删除客户会级联删除仓库。仓库代表“客户专属收货地点及联系人”的组合，不能仅按地址或城市自动合并为共同地点。无唯一约束、状态、地理/港口类型字段。 |
| 合同 `contracts`（影响项） | `id`、`customer_id`、`contract_number`、`contract_type`（`upstream`/`downstream`/`general`）、`added_date`、`description` | 客户 ID 和合同号必须有值；合同号唯一。`added_date`、说明可为空；启动时会给已有关联客户但日期为空的旧记录补当天日期。 | 新建库的 `customer_id` 是级联外键；旧库通过 `ALTER TABLE ADD COLUMN` 补列时没有该外键。合同号在制单草稿中是文本，不是合同 ID；应保留为应用私有合同关系与历史事实。 |
| 签章 `signing_presets`（影响项） | `kind`、`name`、`image_data`、`user_id`、`service_company_id`、`document_sides` JSON 数组、`default_layers` JSON 对象、默认标记与时间 | 图片数据、名称必填；关联主体和用户可为空字符串。`document_sides` 解析失败回退为双面。 | 业务章可关联主体，且每主体最多一条 `kind='stamp'` 的非空主体关联记录。签章、图片和几何位置不应进入共同主体资料。 |

所有上述“空”均是当前存储实现，不代表业务上“未知”为零或可被资料中心默认补齐。特别是产品没有净重/包装资料，缺失字段必须继续保持未知。

## 当前读写入口和引用

下表 `/api/...` 是应用内部相对路由；公开前缀为 `/trada/formdesk/api/...`，不是退役的根 `/api/*`。

| 行为 | 当前入口与后端检查 | 资料中心切换时的含义 |
| --- | --- | --- |
| 初始读取 | `GET /api/bootstrap` 返回可见的全套 `masterData`、签章和当前用户；按 `dataVersion` 产生 ETag。 | 这是前端主读取入口；切换后应保持每个调用者可见范围，不将未授权对象塞入 bootstrap。 |
| 单类读取 | `GET /api/master-data/:resource`，支持六个资源。 | 可作为逐类有效投影读取入口；不得直接跨库读新中心表。 |
| 新建、修改、删除 | `POST /api/master-data/:resource`、`PUT` / `DELETE` 同一路径。当前删除为物理删除，主体删除会删关联业务章；客户删除在新建库由外键级联删合同和仓库，旧库合同补列路径可能没有该外键，须以实际 schema 核对。 | 资料中心应先提供停用和引用影响预览；在未完成切换前不要把旧物理删除改造成双写。 |
| 客户归属 | `GET /api/customer-assignments`、`PUT /api/customer-assignments/:customerId`。 | 这是 FormDesk 私有客户可见范围，不迁入 PassAuth；资料中心若维护共用客户仍须让 FormDesk 保留此本地规则。 |
| 主体/产品白名单 | `GET/PUT /api/master-data-visibility/:resource/:recordId`，仅主体和产品。`user_ids` 存在 JSON 文本中。 | 当前有“未配置则沿用旧规则”的兼容分支；迁移要明确是继承、显式映射还是新资料中心权限，不能以空数组猜测。 |
| 制单解析与 PDF | `POST /api/document/resolve`、`POST /api/document-export/pdf/:side` 各自在请求时读取当前可见资料。 | 输出是即时解析，未落库；共同资料更新只影响未来请求，不能声称修改历史单据。 |
| 浏览器资料导出 | 设置页在拥有 `formdesk.settings.exportData` 时下载当前 bootstrap 可见资料 JSON。 | 这是客户端导出，不是服务器备份、审计或版本快照；迁移后需要单独决定是否保留。 |

前端维护页直接调上述 CRUD；创建/修改成功后局部更新内存 bootstrap，主体变动则重新请求 bootstrap。草稿会根据上游公司名称、客户默认主体和客户仓库进行预填，但草稿仍可保留自由文本。FormDesk 没有飞书 SDK、Base ID、表 ID、record ID、同步任务、来源字段或 webhooks。

## 权限与可见范围

- 逐类 CRUD 要求对应页面权限加资料 `read` / `write` 权限；`/api/bootstrap` 先要求认证，再逐资源过滤无权读取的资料。`admin` 默认拥有全部权限，普通 `user` 默认拥有除“管理资料可见用户”外的权限；平台管理员会被锁定为 FormDesk 管理员。
- 普通用户仅看已分配客户，以及这些客户的合同和仓库。创建客户后只自动赋权给创建者。
- 主体与产品可以有显式普通用户白名单，保存在 `master_data_visibility_configurations.user_ids` JSON。未配置时：产品对普通用户默认可见；主体根据可见客户所关联的默认主体推导，未被任何客户关联的主体仍可见。
- 上游公司不按客户或单项白名单过滤；当前普通用户只要有其页面/读取权限即可取得完整上游字典。
- `master_data_visibility_audit_logs` 保存主体/产品白名单变动前后的 JSON；`customer_permission_audit_logs` 和 `formdesk_permission_audit_logs` 保存由内部账号中心调整的权限快照。资料对象自身的新增、编辑、删除没有通用操作日志或版本历史。

## 快照、历史和备份

- `repository_metadata` 的 `data_version` 与 bootstrap 指纹只用于缓存失效。指纹覆盖当前资料、签章、用户和可见性配置，是 hash，不是可恢复的历史版本。
- 制单正式文件不持久化；PDF 渲染响应直接返回，解析输入及其当时使用的资料不保存。没有资料对象的历史版本、合并记录、来源映射或可回滚批次。
- FormDesk 运行时没有资料备份/恢复 API、计划任务或备份目录实现。生产部署工具会对 SQLite 做在线备份，并校验 `quick_check`、表身份、大小和 SHA-256；这是发布保护，不能替代资料中心切换批次的独立备份和恢复演练。

## 建议的服务器只读 SQLite 查询

执行前由主任务在获授权的服务器上确定目标数据库，并使用只读连接及只读事务；SQLite 在线备份副本也可用于离线盘点。以下查询只返回结构、计数、ID 和字段完整性统计；不要在聊天、提交或文档中粘贴业务名称、电话、地址、图片、合同号、用户信息或 JSON 原文。

```sql
-- 0. 先确认文件确为 FormDesk SQLite；仅列出模式，不读取业务行。
SELECT type, name, tbl_name, sql
FROM sqlite_schema
WHERE type IN ('table', 'index')
ORDER BY type, name;

-- 1. 当前各资料类型数量及基础缺失计数。
SELECT
  (SELECT COUNT(*) FROM customers) AS customers,
  (SELECT COUNT(*) FROM service_companies) AS service_companies,
  (SELECT COUNT(*) FROM upstream_companies) AS upstream_companies,
  (SELECT COUNT(*) FROM products) AS products,
  (SELECT COUNT(*) FROM warehouses) AS warehouses,
  (SELECT COUNT(*) FROM contracts) AS contracts;

SELECT
  SUM(TRIM(name) = '') AS empty_name,
  SUM(TRIM(short_name) = '') AS empty_short_name,
  SUM(TRIM(pickup_service_company_id) = '') AS no_pickup_default,
  SUM(TRIM(delivery_service_company_id) = '') AS no_delivery_default
FROM customers;

SELECT
  SUM(TRIM(official_name) = '') AS empty_official_name,
  SUM(TRIM(alias_name) = '') AS empty_alias_name,
  SUM(TRIM(specification) = '') AS empty_specification,
  SUM(TRIM(unit) = '') AS empty_unit,
  SUM(requires_contract NOT IN (0, 1) OR requires_contract IS NULL) AS invalid_contract_flag
FROM products;

SELECT
  SUM(TRIM(destination_name) = '') AS empty_destination,
  SUM(TRIM(warehouse_name) = '') AS empty_warehouse,
  SUM(TRIM(receiver_name) = '') AS empty_receiver,
  SUM(TRIM(receiver_phone) = '') AS empty_phone,
  SUM(TRIM(receiver_address) = '') AS empty_address
FROM warehouses;
```

```sql
-- 2. 仅查引用完整性；返回计数或匿名 ID，避免暴露业务字段。
SELECT
  SUM(pickup_service_company_id <> '' AND sc_pickup.id IS NULL) AS missing_pickup_subject,
  SUM(delivery_service_company_id <> '' AND sc_delivery.id IS NULL) AS missing_delivery_subject
FROM customers c
LEFT JOIN service_companies sc_pickup ON sc_pickup.id = c.pickup_service_company_id
LEFT JOIN service_companies sc_delivery ON sc_delivery.id = c.delivery_service_company_id;

SELECT
  (SELECT COUNT(*) FROM warehouses w LEFT JOIN customers c ON c.id = w.customer_id WHERE c.id IS NULL) AS warehouse_missing_customer,
  (SELECT COUNT(*) FROM contracts k LEFT JOIN customers c ON c.id = k.customer_id WHERE c.id IS NULL) AS contract_missing_customer,
  (SELECT COUNT(*) FROM signing_presets sp LEFT JOIN service_companies sc ON sc.id = sp.service_company_id
   WHERE sp.kind = 'stamp' AND sp.service_company_id <> '' AND sc.id IS NULL) AS stamp_missing_subject;

-- 3. 重复候选仅按规范化显示字段统计；它们不是自动合并依据。
SELECT 'customer' AS object_type, COUNT(*) AS duplicate_groups, COALESCE(SUM(n), 0) AS involved_records
FROM (SELECT COUNT(*) AS n FROM customers GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1)
UNION ALL
SELECT 'subject', COUNT(*), COALESCE(SUM(n), 0)
FROM (SELECT COUNT(*) AS n FROM service_companies GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1)
UNION ALL
SELECT 'upstream', COUNT(*), COALESCE(SUM(n), 0)
FROM (SELECT COUNT(*) AS n FROM upstream_companies GROUP BY LOWER(TRIM(name)) HAVING COUNT(*) > 1)
UNION ALL
SELECT 'product name+spec+unit', COUNT(*), COALESCE(SUM(n), 0)
FROM (SELECT COUNT(*) AS n FROM products
      GROUP BY LOWER(TRIM(official_name)), LOWER(TRIM(specification)), LOWER(TRIM(unit)) HAVING COUNT(*) > 1);
```

```sql
-- 4. JSON 存储布局的健康检查；只计数，不输出 user_ids 或审计内容。
SELECT resource_type,
       COUNT(*) AS configured_records,
       SUM(NOT json_valid(user_ids)) AS invalid_user_ids_json,
       SUM(CASE WHEN json_valid(user_ids) THEN json_type(user_ids) <> 'array' ELSE 0 END) AS non_array_user_ids
FROM master_data_visibility_configurations
GROUP BY resource_type;

SELECT action_type,
       COUNT(*) AS entries,
       SUM(NOT json_valid(old_value) OR NOT json_valid(new_value)) AS invalid_snapshot_json
FROM formdesk_permission_audit_logs
GROUP BY action_type;

SELECT COUNT(*) AS signing_presets_with_invalid_document_sides
FROM signing_presets
WHERE NOT json_valid(document_sides)
   OR (json_valid(document_sides) AND json_type(document_sides) <> 'array');

PRAGMA foreign_key_check;
```

若服务器 SQLite 不包含 `requires_contract`、`document_sides`、`created_by_user_id`、`auth_user_id` 或上述审计/可见性表，先以 `sqlite_schema` 和 `pragma_table_info` 记录版本差异；不要为了查询而启动应用或让启动时补列逻辑改写生产库。

## 必须由用户确认的语义和整合决策

1. `serviceCompanies` 的每条记录是否都是“我方实际法律主体”，还是其中含有代开、服务方或单据抬头角色；若同一法律主体在客户、上游中出现，是否只建立角色关联而不跨角色自动合并。
2. 客户记录是客户集团、实际签约/收货法律主体，还是两者混用；`short_name` 是否仅展示别名；`pickup/delivery_service_company_id` 是默认建议还是业务强约束。
3. `upstreamCompanies` 是否需成为共同往来单位，及其与当前自由文本 `upstreamCompanyName` 的处理：仅为候选匹配、回写正式映射，还是保留所有旧文本为历史快照。当前没有足够证据自动匹配。
4. 产品共同身份应由哪些字段决定。当前只有名称/别名/规格/单位和合同要求，缺少 SKU、包装、净重和换算依据；未知值必须保持未知，不能从名称或单位推断。
5. `warehouses` 中“目的地、仓库、收货人、电话、地址”的边界：共同地点与客户专属收货关系应分开建模，不能按同地址或同城市自动合并。
6. 核定 FormDesk 客户创建人范围、客户/主体/产品白名单的逐项映射及资料中心具体维护人员；中心接管共同字段、权限仍各自校验和签章留在 FormDesk 已由计划确定，不再重新询问。
7. 用户已确认飞书主资料 Base 尚未建立；后续核定新 Base 的所有者、编辑人员、字段权限和来源身份映射。双向同步及无修改审批已确定，实际外部写入仍需覆盖目标的授权。
8. 首批切换的批次边界和回退证据：需先决定使用哪个经校验的 SQLite 在线备份、哪些对象只建立映射、哪些旧 CRUD 在切换后关闭，以及发生新业务引用后的回退策略。

## 关键代码位置

- SQLite 模式、原地兼容补列、缓存指纹和默认 seed：`backend/apps/formdesk/server/repository.ts`。
- 六类资料的 TypeScript 契约：`backend/apps/formdesk/shared/types.ts`。
- 资料 CRUD、可见性、删除和引用检查：`backend/apps/formdesk/server/repository.ts`。
- HTTP 入口及每类资料权限映射：`backend/apps/formdesk/server/createApp.ts`。
- 权限目录和默认角色权限：`backend/apps/formdesk/server/formdeskPermissions.ts`。
- 前端资料维护和浏览器导出：`frontend/apps/formdesk/src/App.tsx`。
- 单据解析中使用当前资料、但不持久化历史：`backend/apps/formdesk/shared/documentResolver.ts`、`backend/apps/formdesk/shared/draftModel.ts`。
- 线上 SQLite 在线备份与校验：`trada/tooling/scripts/ops/create-deploy-backups.mjs`、`trada/docs/ops/online-dual-app-runbook.md`。
