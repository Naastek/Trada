# Folio 正式资料切换

共同资料由 Folio 维护，飞书只接收单向备份。本入口是已审查的 read-model→primary 切换，不是普通 `--full` 的别名；不要改 `NODE_ENV`、删除旧台账或手工重启旧 writer。

2026-11-02 批准的业务范围为 104 条现有集团、主体、产品、规格和仓库档案；保留 ID、编号、公共字段、版本、映射和历史。另 5 条历史关系保留但不新排备份任务。5 条待核对的 FormDesk 资料继续未关联，不补号、不新建档案、不自动关联。真实名单只存私有目录。

## 发布准备

1. 只读核对生产身份、台账、104 条档案及历史关系的稳定 ID/现有编号、附件引用及联系人数量。按批准清单生成纯元数据数组 `{id,kind,code}`，由唯一执行者以 root 私有文件保存到 `/var/lib/trada-folio-cutover/primary-approved.json`，不提交 Git。
2. 完成本地真实 SQLite 副本提升、原库/历史保留、失败中断恢复、production 装配、投影/备份、许可撤销和正式 shell 顺序验证；完成独立复核。备份字段由程序核对类型，不覆盖现有字段定义。
3. 提交完整候选，工作区须干净。先依次读取 `npm run deploy:status` 与 `npm run deploy:plan`。生成 primary 专用审查记录：

```bash
npm run deploy:plan -- --prepare-primary-full /private/tmp/folio-primary-review.json \
  --reviewed-input backend/apps/folio/.env.example \
  --reviewed-input trada/tooling/file-size-baseline.json
npm run deploy:plan -- --reviewed-full /private/tmp/folio-primary-review.json
```

只列实际变化的精确非运行输入。记录绑定真实生产源码、候选 SHA 和 Nginx 摘要；primary 记录不放行 PassAuth 后端、未知路径、其他迁移或共享运行时。混合工具/业务仍按计划先安装同一 SHA 的 `--tools-only`，再重新读取状态、复核、用新路径生成审查记录。只有计划 ready 才执行给出的命令：

```bash
npm run deploy:production -- --confirm-production-head <完整SHA> \
  --folio-primary --reviewed-full /private/tmp/folio-primary-review.json
```

## 窗口内行为

正式 full 控制器复用现有维护门、数据库一致备份、PostgreSQL 保护和消费者切换流程。旧 Folio 先停止并核验 PID 已退出。journal 的 `prepare-primary` 只从 active read-model、相同数据库路径和来源身份转入 primary，保留上一绑定、备份摘要和全部历史。

独立 fence 安装后先处于 `initializing`，此时 primary 生产服务拒绝启动。所有消费者代码、静态文件、unit 和容器切换且健康之后，再执行有资料写入的 primary 初始化；这使数据库/飞书准备失败处于既有正式失败候选恢复流程能识别的拓扑。

初始化使用 SQLite `backup()` 创建并核验副本。原库停止并完成 checkpoint 后，物理主文件以硬链接保留，WAL/SHM 归档到 quiesced 备份目录的 `folio-primary-original/`，副本原子替换原路径，原路径始终可读。新增 primary 结构在副本完成；所有旧表的行摘要须保持一致。原子替换失败时原路径仍保留原库，可通过正式恢复前置检查后继续；提升完成后不再从旧库覆盖新编辑。切换记录和目录变更持久化后才继续。

飞书结构准备先保存五类表的字段与记录快照以及原私有配置，再补缺少的 `Folio ID`、`Folio编号`、`Folio版本`、`Folio状态` 字段，建立或明确复用专用联系人备份表。已有同名错型字段停止处理，配置合并保留 `memberships` 等历史键。联系人为零时不新增联系人记录。字段中如有尚未纳入本地存储的附件，须先完成对应附件对账，不能把引用登记数当作字节备份证明。

生产服务进入 `validating` 后启动。首次开放须通过内部令牌探针，证明投影及首批备份均成功；首次 primary 批量备份含逐条外部写入和读回，最多等待 600 秒，后续升级及 read-model 仍为 180 秒；普通健康接口不构成该证明。通过后台账进入 active，并记录首次备份已验证。后续 primary 升级保留模式与原库，不重做副本提升；飞书备份失败继续作为可重试任务，不把飞书恢复成资料输入。HTTP 和每次外发请求都复核同一许可，撤销后不发新的备份或投影请求。

## 失败与验收

失败保留维护门、原库、副本、任务回执、飞书快照和 journal，不自动启动旧 Folio。数据库/配置准备的失败在消费者已切换后发生，按正式 `--recover-failed-commit <失败SHA>` 流程核对完整失败拓扑；primary 模式和原保留目录随 journal 继承。只在此前失败绑定明确匹配时继续未完成的提升；完成的库绝不回灌旧副本。

线上核对完整 SHA、公开页面、匿名 API 的 401、管理员编辑入口、消费者 Folio 编号与原业务编号、单向备份任务和记录回读。正式资料不做试写；新增/编辑试写使用隔离验收库，正式业务试写须另有明确对象。已经开放后若有新写入，禁止用旧快照自动覆盖。
