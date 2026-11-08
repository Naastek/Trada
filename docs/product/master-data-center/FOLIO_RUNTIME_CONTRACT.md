# Folio 运行接口实施契约

> 本文描述仍供兼容环境使用的运行路径，不是生产操作指引。生产采用 [Folio 正式资料与飞书单向备份](FOLIO_PRIMARY_CONTRACT.md)；正式运行许可和恢复见 [正式资料运行与恢复](../../runbooks/folio-primary-cutover.md)。兼容实现与历史数据不可因旧操作文档撤下而自动删除。


本文件记录本轮实施约定，不是上线完成证明。

- Folio 独立 SQLite 保存共同资料、版本、来源映射、同步基线、任务与审计；沿用 Calculator 的 Node SQLite 运维模式，不访问其他应用数据库。
- 日常资料类别：`groups` 往来集团、`entities` 主体、`products` 产品、`skus` 产品规格、`locations` 仓库资料。`memberships` 仅保留历史读取，不再维护或同步。集团角色、可选归属、联系人及生产切换要求见 [目录 v2](FOLIO_CATALOG_V2.md)。合同与参与方仍由 Richer 管理。
- 业务字段使用飞书整理后的中文名称；后端 `catalog.ts` 是可维护字段与校验来源。编号由系统生成，关联值为 Folio 记录 ID 数组，附件值为 `{fileToken,name,size?,type?}` 数组。空值为 `null`，关联、多选、附件空值为 `[]`。来源说明不进入维护表单。
- 记录返回 `{id,kind,code,fields,version,createdAt,updatedAt,syncStatus,availability}`；后端保留飞书编号与记录映射，不以名称判定身份。
- `GET /api/bootstrap` 返回 `{actor:{authUserId,displayName,isPlatformAdmin,canEdit},catalogs,records,sync}`。catalog 为 `{key,label,nameField,fields:[{name,type,required?,options?,target?}]}`，type 为 `text|number|date|select|multiSelect|link|attachment`。
- `POST /api/records/:kind` 接收 `{fields}`，`PUT /api/records/:kind/:id` 接收 `{fields,version}`，返回 `{record}`。更新是完整可维护字段提交，未知字段拒绝；乐观锁冲突返回 409。无硬删除；归档通过资料状态字段，引用影响须明确展示并由专门确认处理。
- `GET /api/records/:kind/:id/impact` 返回 `{references:[{id,kind,code,label}]}`；归档更新需要 `confirmDeactivate:true`，不得抹去旧引用。
- `GET /api/sync` 返回状态与冲突；`POST /api/sync/run` 触发任务，`POST /api/sync/conflicts/:id/resolve` 接收 `{version,choice:'local'|'external'}`。普通编辑不需要审批。
- `POST /api/attachments` 上传原始文件字节，`x-file-name` 为 URL 编码文件名；返回 `{attachment}`。后端校验大小与允许文件类型，保存已验证附件归属；业务写入不得接受未知文件令牌。下载通过已鉴权的附件 API。
- 有效 Folio module grant 的用户可以直接新增、编辑共同资料；未开通者不能进入。来源投影冲突管理仍仅平台管理员可操作。业务权限不继承 FormDesk、Stoka 或 Richer。
- 用户会话接口只接受 PassAuth Cookie，服务调用使用 Folio 专属内部凭据及应用身份，不能以普通请求参数冒充操作者。
- 飞书同步保存共同基线，逐字段三方合并；冲突与源缺失不覆盖双方。先完整读取分页，再判定缺失；不确定的创建不盲目重试。每次远端写回只提交本轮变化的业务字段，保留未纳入 Folio 的字段和原表。

## 来源应用与同步范围

`GET /api/source?app=&table=&id=&kind=` 按稳定来源 ID 定位，返回资料和已绑定的 `managedFields`。同一原产品可分别关联产品与规格；不传 `kind` 时优先产品。原应用共同资料的新建、共同字段编辑和删除入口退役，并提供 Folio 维护入口；客户权限、签章、产品品类、库存单位及历史单据等仍由所属应用管理。新建 Folio 资料会进入飞书同步；适用业务选择器直接提供可选共同资料，首次选择时按稳定 ID 自动核对和登记应用身份。不会按同名自动归并，也不为尚未使用资料的应用批量建档。实现与证据边界见 [共同资料选用与修改记录](FOLIO_DIRECT_USE_AND_HISTORY.md)。

受控投影通过三应用各自的 `GET/PUT /internal/folio/projections/:collection/:sourceId`，使用独立 `x-folio-service-token`。写入同时核验来源 ID、逐字段 Folio UUID、字段白名单和前值；来源先变化时保留冲突。FormDesk 仓库的两个当前名称字段作为同一显示值同步更新，不改历史草稿与单据。原应用只修改自身字段时保留省略的受管字段。

FormDesk 的可选文本使用空字符串存储。投影仅对已绑定的 `shortName`、产品 `specification` 和仓库 `receiverAddress`、`receiverName`、`receiverPhone` 按表白名单将 Folio 的 `null` 转成 `''`，基线及写后读回使用目标表示，来源前值核对仍使用原值。Folio 自身的必填校验不变，规格名称由包装字段生成，不再接受来源文字反向覆盖；Stoka 不采用此转换。自动投影和人工选择 Folio 值使用同一规则。

管理员可通过 `GET /api/projection` 查看应用同步，通过 `POST /api/projection/conflicts/resolve` 按冲突、基线和资料版本选择 Folio 或来源值。Feishu 创建响应不确定时，通过 `POST /api/sync/uncertain/:id/resolve` 核对远端候选身份后恢复；不盲目重建。`GET /api/records/:kind/:id/history` 保留保存版本 `revisions`，新增 `changes` 提供来源、操作者、发生／记录时间、字段前后值与证据类型；旧版本保留为历史快照。冲突裁决和维护动作保留操作者。

## 首次启用与验证

首次导入准备范围为六类 107 条资料、118 条含类别的来源映射、105 个原应用来源、195 个共同字段绑定。原应用记录 ID 与已有业务引用保留。首次安装前封存数据库摘要、完整性检查、来源快照与映射基线；部署前按同一基线逐字段核对三个应用的私有受管配置。飞书共享 Stoka 集成应用身份经过用户授权，Folio 仍独立持久化连接配置、同步基线、任务与审计。

生产运行使用独立 SQLite、`trada-folio` 服务与 8797 端口，正式部署走确认当前完整提交的生产入口，并验证 manifest 中全部 `runtimeEnabled` App 的发布元数据、后端运行身份、备份和权限。初次开启结果以发布收据为准，不以 manifest 开关或本文件代替在线证明。

文案：业务名称、字段、当前同步错误与归档影响直接显示；来源证据、迁移过程和接口细节仅在开发文档与审计中保存。

## SKU 包装 v3

- 字段顺序：所属产品、规格名称（只读派生）、每包装净含量、计量单位、包装单位、每包装净重、净重单位、资料状态。旧“包装内数量”和“每包装净重（kg）”退出当前契约，历史修订保留。
- 净含量数值与计量单位成对填写；净重数值与净重单位成对填写。允许未知整对为空，不以零代替未知。数值为正、最多三位小数；重量换算精确到整克，不自动舍入。
- 计量单位支持 kg/g/MT/mL/L，净重单位只支持 g/kg/MT。MT 为公吨。净重可保留不同但等重的单位表达；容量不默认密度。
- 规格名称由服务端统一生成，客户端不能用自由文本覆盖。SKU 包装五字段作为一组处理双端冲突，并在事务中同时更新记录、基线和审计；Stoka 已使用 SKU 的锁定对本地、同步及冲突裁决均生效。
- 数据库迁移及飞书切换步骤见后端 README 的 catalog v3 小节。迁移本身不授权改写来源业务规格，后续实际包装变化才通过原有 CAS 投影。

## 共同资料写入口收口与应用选用

共同资料在 Folio 新建与编辑。FormDesk 的客户、主体、上游、产品、仓库在 FormDesk 共享 Modal 填写 Folio 字段，经会话调用 `POST /trada/folio/api/records/:kind` 写入 Folio；Folio 保存后自动同步飞书，FormDesk 不再跳转 Folio 创建、不再提供「选用 Folio」按钮、也不另发飞书。FormDesk 客户对应 Folio `groups`（往来角色含「客户」），主体/上游对应 `entities`，产品对应 `products`/`skus`，仓库对应 `locations`。其他业务 App 若仍打开 `/trada/folio/?kind=<catalog-key>&action=create`，保持其现有入口。左侧资料页保留查询与查看，制单操作不跳转。应用专属的权限、别称、合同、签章、客户关系和业务分类继续由所属 App 管理。旧公开共同资料写 API 必须明确拒绝，不因记录缺少旧静态映射而重新允许本地创建或共同字段修改。

新建共同资料不按名称与旧资料合并，也不替所有应用猜测业务角色。FormDesk 保存后登记 Folio 稳定 ID 与本应用必需配置（客户默认抬头、产品别称/单位/合同要求、仓库服务客户）。登记要求本应用写权限及同一 PassAuth 身份的 Folio grant；已登记资料的日常业务读取仍按原应用权限。

消费者以独立令牌调用 `GET /internal/consumers/:app/catalog` 取得最小资料字段，以 `POST /internal/consumers/:app/bindings` 登记 source ID、共同字段绑定及记录版本；没有可写投影字段的 SKU 关联通过 `recordLinks` 单独登记，必须回读相同身份并核对所属产品。已被应用使用的 SKU 不得更换所属产品，需要调整时新增 SKU。配置由 `FOLIO_API_BASE_URL` 指向 Folio 后端，必须明确配置；不得把浏览器 origin 或用户输入当服务地址。消费者先在本地事务创建 pending 记录，Folio 回读消费者来源身份和值、复查中心版本后登记映射和基线，消费者核对登记回执后才激活。失败保留 pending，不能进入业务候选；同一稳定身份重试不得重复建档、重复激活或改写其他用户配置。

飞书完整读取后发现旧记录缺失，须复核记录确实不存在；源读取失败、分页失败和权限错误不能解释为删除。确认删除后退出可用目录，不等待任何用户批准，保留记录、修订、来源 ID 和历史引用。产品删除导致的规格关联失效保留原有关系，阻止新业务选择，并在通知中说明影响；无法归因于已确认删除的无效关联仍是错误。通知已读、删除生效、管理员恢复是三个独立状态。

删除通知保存在 Folio，自带资料删除前的名称、编号、删除人、发生时间及引用影响。飞书删除人和发生时间只接受验证后的事件证据，姓名另行解析；未知值保持未知，发现缺失的时间不得冒充删除时间。通知按来源映射传播至引用资料的应用（含受影响规格的来源应用），这些应用的有效用户可读取最小通知内容，无需借此获得 Folio 目录维护权限。通知展示复用 Trada 组件，不把资料或审计写入 PassAuth。

已读按通知 ID 与 PassAuth 账号 ID 独立持久化；同一用户跨应用共享已读，其他用户不受影响，离线用户下次打开相关应用补收。通知入口非阻断，不弹出全员审批。普通用户只能标记已知晓；平台管理员可执行“恢复资料”。恢复须保留 Folio 稳定身份，核对或补回飞书记录及必要关联，再核验应用传播；不确定创建结果不得重复新增，失败保留可重试状态。通过新增补回的飞书记录可能取得新的外部 ID 与自动编号，旧身份及变更证据必须保留；不能把补回描述成恢复原飞书编辑历史。恢复完成另发通知并保留原删除记录。

应用投影通过 `PUT /internal/folio/projections/:collection/:sourceId/availability` 同步可选状态；必须验证独立服务身份、来源 ID 和完整字段绑定。归档或显式归档阻止新业务选择，历史存储不删除；恢复后按原权限重新可选。共同资料修改及确认归档后立即执行应用投影；另有独立于飞书连接的每分钟投影重试。跨应用写入不是分布式事务，投影失败期间来源仍可能持有旧状态，必须以应用投影结果判断传播是否完成。界面分别展示飞书同步与应用投影结果，不能用中心保存成功替代消费者成功。

FormDesk 产品不再由管理员配置可见用户。每个用户维护自己的常用产品，制单默认常用并可切换全部；客户授权和主体权限不随此偏好改变。

文案分类：新建、自定义、常用、在 Folio 打开作为直接操作标签；同步错误、保存失败、缺失确认及引用影响是当前状态/操作后果，在发生处显示；来源 ID、pending 和登记协议只记录于本契约，不作为业务界面教学。

### 历史版本读取与持久事项（2026-09-20 本地实现）

消费者服务接口新增 `GET /internal/consumers/:app/records/:kind/:recordId/revisions/latest` 与 `GET /internal/consumers/:app/records/:kind/:recordId/revisions/:version`。复用既有应用服务令牌和目录字段白名单；不返回附件、操作者身份或额外业务权限。响应包含 `recordId/kind/version/evidenceAt/source/metadataCompleteness/code/availability/fields`。exact 只读对应不可变版本；旧编号/可用状态证据不完整时返回 null 与 `legacy-partial`，禁止从当前记录拼接旧快照。latest 读取当前对应版本并标为 `current`，不等于新业务已获准引用；应用仍须独立校验权限、归档/归档和同步状态。

`GET /api/history` 为已鉴权 Folio 用户提供全局字段变更；`GET /api/tasks` 及 `POST /api/tasks/:id/read|assign|transfer|resolve` 支持持久事项。`GET /api/tasks/counts` 只返回授权后的计数。已读与解决分离。有权查看该事项的账号可分配或转交，服务端实时核验接收人的处理资格；裁决仍要求资料维护权限，应用投影异常仍仅平台管理员可见与处理。历史事项与处理记录不随通知关闭而删除。

用户已确认业务首次保存时固定版本，已保存草稿也不自动升级；新业务默认最新可用版本，旧业务只有明确重新选用才更换并审计。FormDesk、Stoka、Richer 已接入业务引用固定；FormDesk 在首次成功导出时持久化同批次证据，Stoka/Richer 在首次保存时持久化，实际验证范围见对应验收记录。详见 [共同资料选用与修改记录](./FOLIO_DIRECT_USE_AND_HISTORY.md)。


### 业务首次保存的来源快照解析

`POST /internal/consumers/:app/source-snapshots` 接受 `{sources:[{sourceTable,sourceRecordId}]}`，一次一至一百条、不允许重复。来源应用只由路由和独立服务令牌决定，不能在请求正文切换应用。服务器按已确认的来源映射和字段绑定取得最新不可变修订，不按名称匹配，不返回附件或操作者身份。

响应 `snapshots` 按请求顺序包含来源身份、`managed/selectable`、`fields`（应用共同字段）、`fieldRefs`（应用字段到 Folio 身份、版本及字段的映射）、`revisions`（包含仅有关联而没有投影字段的 SKU）、`resolvedAt` 和 `selectionIssues`。`fields` 来自对应修订，不用同步基线旧值；FormDesk 可空短文本沿用空串规范。同步基线中的包装迁移兼容文本不冒充最新修订，但应用原有包装计算及历史限制仍然有效。

只有可用、未归档且同步状态为 pending/synced 的全部引用才允许新选用。冲突、错误、缺失、待核对均返回 `selectable:false` 与证据；应用仍独立检查其业务权限及用途。没有映射和基线时明确返回 `managed:false`，消费者若已知本地资料受 Folio 管理必须拒绝降级。映射/基线残缺或不一致、当前修订缺失时整批失败，不以部分资料保存业务。

解析为只读服务能力，无单独业务 UI；各应用在自己的保存事务中持久化引用和字段快照。解析时间表示取得证据的时刻，不冒充原始修改时间，也不是跨应用数据库事务。已经保存的业务直接读取本应用快照；后台同步和普通编辑不能重取 latest 覆盖。非 Folio 的本地资料仍以应用自己的业务事实和权限处理。

既有已核实映射保留原资料身份：FormDesk 客户可引用单一主体，Richer 往来单位可引用单一集团。来源快照读取兼容这两种旧关联，继续校验字段基线、确切版本、可用状态及往来用途，不创建或改写映射，不接受混合类别；新建入口的类别规则不因此改变。

## 生命周期兼容

当前生命周期选项为“正常”和“归档”。旧“使用中”“停用”分别兼容为“正常”“归档”，历史修订不批量重写。空状态与来源删除仍保留原证据核对，不静默恢复。状态映射、各应用读取边界与业务缺项说明见 [Folio 后端说明](../../../backend/apps/folio/README.md#正常与归档)。
