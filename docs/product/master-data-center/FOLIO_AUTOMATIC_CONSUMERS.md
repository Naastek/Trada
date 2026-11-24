# Folio 自动接入消费者

Folio primary 的每轮普通同步扫描当前有效目录，默认向已经配置连接的 FormDesk、Stoka、Richer 自动接入各自支持的资料，包括以前漏接入的记录。新资料不要求用户在消费者重复建档、选用或首次激活。Label 直接读取窄目录，不建立本地投影；没有 Folio 引用的 App 不加入消费者列表。

## HTTP 边界

`POST /internal/folio/ensure/:resource` 使用该 App 独立 `x-folio-service-token`，请求仅含 `{folioRecordId,recordVersion}`。不能传管理员、用户授权或共同字段。消费端从 Folio `/internal/consumers/:app/catalog` 回读，校验真实 ID、版本、availability、资料状态、用途/角色及 SKU 父产品。集团只作为集团身份，不按名称猜客户主体或集团归属。

| App | resource | Folio 身份 | 业务准备条件 |
|---|---|---|---|
| Stoka | customers | 客户角色的 groups | 不自动增加客户 scope 或供应关系 |
| Stoka | products | 可用产品下的 skus | 实际每包装净重、净重单位可换算吨制，包装单位有效 |
| Stoka | warehouses | locations | 真实港口、仓库类型由本地维护人补齐 |
| Richer | customer_groups | 客户角色的 groups | 不自动增加业务组或用户授权 |
| Richer | own_entities | 我方主体用途的 entities | 名称、简称、税号来自 Folio |
| Richer | parties | 往来主体用途的 entities | 客户/供应商角色来自 Folio；客户须有唯一可用所属客户集团 |
| Richer | products | 可用产品（或旧模型下的 skus） | 默认自动归入系统「未分类」品类（`cat-default`）立即可用；需要细分品类时可在 Richer 系统设置维护并调整 |

Folio catalog v3 的 `每包装净含量/计量单位` 对质量规格派生 `每包装净重/净重单位`；容积等规格不猜密度，须在 Folio 明确补净重。Stoka 仓库地区绑定真实 `所在地区`，空值对应本地空字符串，不猜港口或分区。

消费端事务保存技术身份及 pending 绑定，调用原 `/internal/consumers/:app/bindings` 登记；Folio 校验逐字段及 SKU recordLinks、版本，并从消费者 `/internal/folio/projections/:table/:sourceId` 读回。只有精确回执后 CAS 激活。响应包含 `{app,resource,sourceTable,sourceRecordId,folioRecordId,recordVersion,state:'active'}`。中央再次核对映射、基线和 active 读回。登记失败、回执丢失和并发竞争均可通过普通同步重试，不能把 pending 报完成。

## 待配置身份与本地业务事实

Stoka 新迁移 `0058_folio_automatic_intake`、Richer `0033_folio_automatic_intake` 增加独立 `folio_intake_sources`，保存稳定 source ID、共同字段、明确的本地配置、缺失项与 business_ready。它不放伪造品类、港口、客户关系或重量，也不要求放松原业务表必填约束。

技术登记 active 与业务就绪独立。缺配置的有效资料先进入目录，未向原业务表写入不完整行。`GET /api/folio-intake` 向原有读取权限用户展示缺失项和登记/归档状态；客户仍受 Stoka 原 scope 限制。`POST /api/folio-intake/:resource/:sourceId/configuration` 只接受本应用真实业务配置：Stoka 仓库的 portName/warehouseType 要求原资料维护权限，Richer 产品的 categoryId 要求原产品创建权限。保存后由普通应用同步校验最新 Folio 并使用原 source ID 落入业务表。Folio 共同字段继续在 Folio 维护。

待配置、登记未完成、归档及停用资料不得用于新财务或库存业务。消费者原业务 guard 及 Folio 引用快照都拒绝未就绪身份。Richer 往来主体失去 Folio 客户/供应商角色后，新引用被排除，已有本地业务角色和历史快照保留。技术身份不能锁死尚待补齐的 Stoka SKU 包装信息；进入可计算业务表后按既有规则锁定包装事实。

已有映射优先复用原 source ID；不按名称合并或重建历史身份。已有 active 本地品类、角色、单位、状态、联系人、供应关系及客户权限不被普通自动重试重写。人工 pending 不由服务接管。历史身份关联与对账入口保留，继续检查原权限、Folio grant、原创建人及 fingerprint；这是存量对账能力，不是新资料接入门槛。服务审计使用 Folio 服务身份，不冒充管理员、不创建用户。

## 状态和刷新

缺少目标连接、投递失败、登记或字段投影部分失败均不能报告全部应用同步完成。消费者已接入但等待业务配置时，目录明确展示待配置，并阻止新业务；飞书单向备份使用独立任务和状态。

Stoka、Richer 打开页面时保留现有首次加载；页面可见时每 30 秒及重新聚焦刷新共同资料。Richer 在业务录入页及合同/业务表单下拉框内直接以同源弹窗嵌入 Folio 建档页（`?embed=1&action=create`），保存写入 Folio 数据库后立即通过 `POST /api/folio-intake/ensure` 同步落库并回填选中，无需跳转页面或等待轮询；低频品类维护与历史旧资料关联收敛至 Richer 系统设置。Stoka 普通业务页面也展示原读取权限内的待配置提示，不要求先取得资料维护入口。刷新只替换共同目录，保留业务集合及未保存草稿。

## 自动来源的角色与恢复保护

FormDesk 的自动来源证据取自既有建档审计（service actor 且非历史关联），随受服务令牌保护的读回提供。Folio 将核实的来源身份保存于自己的 `folio_automatic_consumer_sources`，登记及正常投影读回均可补齐已有自动来源。自动客户/上游的新选用分别要求当前客户/供应商角色；明确历史映射不因缺标签被整体停用，既有精确版本快照继续读取。FormDesk 自身还根据本地自动来源证据核实当前客户角色，避免混合版本窗口接受错误的 selectable 回执。

Richer 仅恢复尚未激活的自动业务行。先将实际共同字段、角色/集团或产品品类等初始化配置与原 automaticSnapshot 比较；快照缺失或本地变更返回 409，不用可变配置伪造原快照。验证通过后事务更新真实角色、集团或品类，并保存实际初始化快照；登记回执返回时，在激活事务内再次持锁验证配置和 fingerprint。已激活来源的业务配置不由恢复路径改写。
