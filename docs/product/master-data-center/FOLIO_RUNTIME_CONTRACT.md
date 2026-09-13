# Folio 运行接口实施契约

本文件记录本轮实施约定，不是上线完成证明。

- Folio 独立 SQLite 保存共同资料、版本、来源映射、同步基线、任务与审计；沿用 Calculator 的 Node SQLite 运维模式，不访问其他应用数据库。
- 日常资料类别：`groups` 往来集团、`entities` 主体、`products` 产品、`skus` 产品规格、`locations` 仓库资料。`memberships` 仅保留历史读取，不再维护或同步。集团角色、可选归属、联系人及生产切换要求见 [目录 v2](FOLIO_CATALOG_V2.md)。合同与参与方仍由 Richer 管理。
- 业务字段使用飞书整理后的中文名称；后端 `catalog.ts` 是可维护字段与校验来源。编号由系统生成，关联值为 Folio 记录 ID 数组，附件值为 `{fileToken,name,size?,type?}` 数组。空值为 `null`，关联、多选、附件空值为 `[]`。来源说明不进入维护表单。
- 记录返回 `{id,kind,code,fields,version,createdAt,updatedAt,syncStatus}`；后端保留飞书编号与记录映射，不以名称判定身份。
- `GET /api/bootstrap` 返回 `{actor:{authUserId,displayName,isPlatformAdmin,canEdit},catalogs,records,sync}`。catalog 为 `{key,label,nameField,fields:[{name,type,required?,options?,target?}]}`，type 为 `text|number|date|select|multiSelect|link|attachment`。
- `POST /api/records/:kind` 接收 `{fields}`，`PUT /api/records/:kind/:id` 接收 `{fields,version}`，返回 `{record}`。更新是完整可维护字段提交，未知字段拒绝；乐观锁冲突返回 409。无硬删除；停用通过资料状态字段，引用影响须明确展示并由专门确认处理。
- `GET /api/records/:kind/:id/impact` 返回 `{references:[{id,kind,code,label}]}`；停用更新需要 `confirmDeactivate:true`，不得抹去旧引用。
- `GET /api/sync` 返回状态与冲突；`POST /api/sync/run` 触发任务，`POST /api/sync/conflicts/:id/resolve` 接收 `{version,choice:'local'|'external'}`。普通编辑不需要审批。
- `POST /api/attachments` 上传原始文件字节，`x-file-name` 为 URL 编码文件名；返回 `{attachment}`。后端校验大小与允许文件类型，保存已验证附件归属；业务写入不得接受未知文件令牌。下载通过已鉴权的附件 API。
- 初次开放仅平台管理员编辑；普通账号只有显式 Folio module grant 才可进入，默认只读。业务权限不继承 FormDesk、Stoka 或 Richer。
- 用户会话接口只接受 PassAuth Cookie，服务调用使用 Folio 专属内部凭据及应用身份，不能以普通请求参数冒充操作者。
- 飞书同步保存共同基线，逐字段三方合并；冲突与源缺失不覆盖双方。先完整读取分页，再判定缺失；不确定的创建不盲目重试。每次远端写回只提交本轮变化的业务字段，保留未纳入 Folio 的字段和原表。

## 来源应用与同步范围

`GET /api/source?app=&table=&id=&kind=` 按稳定来源 ID 定位，返回资料和已绑定的 `managedFields`。同一原产品可分别关联产品与规格；不传 `kind` 时优先产品。原应用只锁定已绑定的共同字段，并提供 Folio 维护入口；客户权限、签章、产品品类、库存单位及历史单据等仍由所属应用管理。新建 Folio 资料会进入飞书同步；新增来源应用身份及字段绑定仍需核对和登记，不按同名自动归并或为所有应用自动建档。

受控投影通过三应用各自的 `GET/PUT /internal/folio/projections/:collection/:sourceId`，使用独立 `x-folio-service-token`。写入同时核验来源 ID、逐字段 Folio UUID、字段白名单和前值；来源先变化时保留冲突。FormDesk 仓库的两个当前名称字段作为同一显示值同步更新，不改历史草稿与单据。原应用只修改自身字段时保留省略的受管字段。

FormDesk 的可选文本使用空字符串存储。投影仅对已绑定的 `shortName`、产品 `specification` 和仓库 `receiverAddress`、`receiverName`、`receiverPhone` 按表白名单将 Folio 的 `null` 转成 `''`，基线及写后读回使用目标表示，来源前值核对仍使用原值。Folio 自身的必填校验不变，规格名称由包装字段生成，不再接受来源文字反向覆盖；Stoka 不采用此转换。自动投影和人工选择 Folio 值使用同一规则。

管理员可通过 `GET /api/projection` 查看应用同步，通过 `POST /api/projection/conflicts/resolve` 按冲突、基线和资料版本选择 Folio 或来源值。Feishu 创建响应不确定时，通过 `POST /api/sync/uncertain/:id/resolve` 核对远端候选身份后恢复；不盲目重建。`GET /api/records/:kind/:id/history` 提供保存版本，冲突裁决和维护动作保留操作者。

## 首次启用与验证

首次导入准备范围为六类 107 条资料、118 条含类别的来源映射、105 个原应用来源、195 个共同字段绑定。原应用记录 ID 与已有业务引用保留。首次安装前封存数据库摘要、完整性检查、来源快照与映射基线；部署前按同一基线逐字段核对三个应用的私有受管配置。飞书共享 Stoka 集成应用身份经过用户授权，Folio 仍独立持久化连接配置、同步基线、任务与审计。

生产运行使用独立 SQLite、`trada-folio` 服务与 8797 端口，正式部署走确认当前完整提交的生产入口，并验证八应用发布元数据、后端运行身份、备份和权限。初次开启结果以发布收据为准，不以 manifest 开关或本文件代替在线证明。

文案：业务名称、字段、当前同步错误与停用影响直接显示；来源证据、迁移过程和接口细节仅在开发文档与审计中保存。

## SKU 包装 v3

- 字段顺序：所属产品、规格名称（只读派生）、每包装净含量、计量单位、包装单位、每包装净重、净重单位、资料状态。旧“包装内数量”和“每包装净重（kg）”退出当前契约，历史修订保留。
- 净含量数值与计量单位成对填写；净重数值与净重单位成对填写。允许未知整对为空，不以零代替未知。数值为正、最多三位小数；重量换算精确到整克，不自动舍入。
- 计量单位支持 kg/g/MT/mL/L，净重单位只支持 g/kg/MT。MT 为公吨。净重可保留不同但等重的单位表达；容量不默认密度。
- 规格名称由服务端统一生成，客户端不能用自由文本覆盖。SKU 包装五字段作为一组处理双端冲突，并在事务中同时更新记录、基线和审计；Stoka 已使用 SKU 的锁定对本地、同步及冲突裁决均生效。
- 数据库迁移及飞书切换步骤见后端 README 的 catalog v3 小节。迁移本身不授权改写来源业务规格，后续实际包装变化才通过原有 CAS 投影。
