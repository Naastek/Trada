# 备份维护与保留

状态：现行维护契约。共享主机维护工具于 2026-09-29 安装并完成当时范围的真实日备份验证；现行 v5 生产者的安装状态以主机 `--installed` 检查及实际执行回执为准，不能仅凭覆盖声明推断。本文记录可公开的规则；服务器位置、脚本哈希、权限、锁、回滚副本和执行回执保存在[共享服务器信息目录](../../docs/runbooks/online-dual-app-runbook.md)的 `docs/shared-backup-maintenance.md`。

## Expenses 的备份范围

Expenses 仅备份 SQLite 中的文字记录、用户归属、权限与必要关系，不备份上传附件二进制。每日元数据以 `expenses_attachments=excluded` 明确声明此范围，文件集合和校验清单均不包含 `expenses-uploads.tar.gz`；不生成空附件包。用户删除清单仅保留附件路径与 SHA-256，删除前继续核对原件，旧清单仍可安全读取。

旧混合备份保留读取能力，但不得直接重新归档附件。历史点先逐文件验证其他 App 和文字记录、完成隔离数据库恢复，再发布剥离附件的替代点；替代点保留业务日期及原有覆盖缺口，不把旧策略伪装为完整新策略。现行业务上传原件不属于副本清理范围。

## 每次发布与新应用接入的硬要求

每次发布都要核对候选版本中全部 `runtimeEnabled` 应用的维护与备份覆盖。创建新应用时即登记数据归属；新增数据库、附件目录、持久化任务或外部资产引用时同步评估覆盖变化，不能沿用旧应用数量或旧清单默认为完整。

- 新应用默认停用。启用前补齐维护入口、发布 checkpoint、每日备份、保留校验和恢复验证，并以隔离 fixture 覆盖服务启动、静态切换、健康与回滚；无持久数据的应用须明确声明 `ephemeral` 及理由，不能以缺少备份实现代替声明。
- `trada/tooling/scripts/ops/release-coverage.json` 记录公开的应用存储覆盖、PassAuth 托管的飞书身份独立 sidecar 三态及受审查的主机维护工具候选字节哈希；身份库不是新增 App。业务数据、私有存储路径与备份策略仍归 App 和仓库外运维配置所有。
- `verify-release-coverage.mjs` 对照 manifest、实际前端构建/资源发布、维护/备份/后端发布适配器与每日覆盖声明，并检查经过完整发布布线审查的应用名单。架构验证和正式 launcher 都执行检查；launcher 只检查确认提交的归档，在读取生产配置和联网前拒绝漏项。
- 远端在进入任何发布模式前执行 `--installed`，只读核验主机三个维护脚本的实际哈希、文件类型、所有者和权限；缺失或漂移时拒绝继续。更新声明不能代替安装对应版本，安装也不能代替验证备份内容。
- 数据模型或存储范围变化必须逐项更新覆盖声明、实现、回归和恢复步骤。现有结构门禁仍负责阻止普通发布隐含迁移；覆盖门禁不能自动识别任意业务代码新增的全部持久化行为，评审须核对存储清单。
- 发布前保留旧格式备份和读取能力；发布后核对新格式的数据库身份、附件清单、哈希和实际任务终态。新增持久化范围须完成包含该范围的备份与隔离恢复验收，才能宣告接入完成。
- 纯前端发布验证覆盖与已安装维护能力，不因此增加业务数据写入或扩大备份/停机范围。工具发布同样核验覆盖；未满足时先通过单独授权的运维流程修复主机工具。

门禁证明范围和受审计实现一致，不等于已完成真实备份或恢复演练。保留策略、timer、私有路径及业务可读性仍按主机运行回执核对。

## 三类备份

### Folio 持久运行模式的源码保留

read-model / primary 完整发布在运行身份核验和 `current` 提交之后写入 `.trada-committed.json`。源码回收仅处理带匹配成功凭据的旧 release，保留当前、上一版本、后台/工具引用，以及未关闭失败候选和其记录的前序依赖。无凭据的历史目录进入复核清单；不能以目录年龄或 journal 中曾到达 `active` 作为自动删除许可。

`folio-release-retention.mjs plan <deploy-root> <journal> <full-commit>` 仅输出只读计划。正式控制器在同一部署锁内生成计划并退役其中的源码目录；清理失败会报告非零退出，但不会回滚已提交服务。journal、启动 guard、primary 原库、数据库备份及 rollback 证据保持原归属，不由源码清理器删除。历史 `previousBindings` 是审计记录，不将所有历史源码永久固定；未关闭失败链仍保护，缺少依赖记录时拒绝清理。

成功源码保留规则不等于整台主机已完成清理。历史无凭据产物、备份配对和镜像标签须分别盘点并取得对应删除授权；其数量和容量必须在运维结果中显式报告，不能称为已自动回收。

Folio 完整发布成功后，还会删除本次控制器生成、路径与当前发布 ID 严格匹配的静态旧树。先检查全部路径再删除；不会扫描或删除其它发布的旧树、失败现场、rollback 记录或镜像标签。

| 类型 | 用途 | 边界 |
|---|---|---|
| Stoka 应用内 JSON 备份 | 业务数据导入、导出和恢复 | 不替代完整 PostgreSQL 灾备；由 Stoka 权限与事务约束 |
| 发布 checkpoint | 对应一次完整发布、按 App 发布或停写阶段 | 以清单声明的实际范围为准，单 App 备份只证明该 App 的备份范围 |
| 主机每日备份 | 数据库与脚本明确纳管的业务附件 | 与发布版本保留策略分别管理；恢复仍需各 App 的授权、维护态和审计 |

SQLite 使用在线备份 API。只读核验已有 SQLite 快照时使用 immutable 只读连接，避免核验动作新增 WAL/SHM。检查通过只证明备份可读与完整性，不等于已做真实恢复演练。

## 每日覆盖

现行 Trada 每日备份使用 `policy_version=6`（Core PG 统一架构 + 去重友好归档），覆盖：

- SQLite：PassAuth、FormDesk、Seal、Expenses、Calculator、Label、Buttercheck 权限库（`buttercheck-permissions.sqlite`）。
- Core PostgreSQL（`trada-richer-daily-YYYYMMDD/database.dump`）：统一核心库 `richer-postgres-1` 的单份一致性逻辑快照，同时覆盖 `folio.*`、`stoka.*`、`pacta.*` 与 `public.*`（Richer）业务 schema（不再同日重复拷贝顶层 `core.dump`）。
- 附件：Folio 附件（`folio-attachments.tar.gz`）、Seal 文件（未压缩有序归档 `seal-files.tar`，便于 restic 原生块去重与 zstd 压缩）、Richer 附件及附件清单（`trada-richer-daily-YYYYMMDD/`）。Expenses 保留 SQLite 文字数据，元数据标记 `expenses_attachments=excluded`。

历史 v3、v4 和 v5 集合（含独立 `folio.sqlite`、`stoka.dump`、`core.dump`、`seal-files.tar.gz` 及早期 Expenses 上传附件）继续保持只读核验与恢复兼容。对旧混合集合按[上述文字备份范围](#expenses-的备份范围)核验和处理。

Buttercheck 只持久化权限覆盖与权限审计（`buttercheck-permissions.sqlite`），任务和材料仍只存在于会话内存、退出或重启即清除。详见[后端说明](../../backend/apps/buttercheck/README.md)。

现行 v5 同时以 `feishu_identity_state` 明确飞书身份库状态：

| 状态 | 身份库与首次初始化痕迹 | v5 每日集合 |
|---|---|---|
| `disabled-uninitialized` | 数据库与 marker 均不存在 | 不含身份库快照；记录状态 |
| `disabled-existing` | 数据库与 marker 成对存在，开关关闭 | 必须含 `feishu-identity.sqlite` 在线快照及 marker 原件 |
| `enabled-existing` | 数据库与 marker 成对存在，开关开启 | 必须含 `feishu-identity.sqlite` 在线快照及 marker 原件 |

marker 是首次初始化的不可重建意图证据；marker 存在而数据库缺失必须走恢复，数据库存在却无 marker 也拒绝，备份任务不静默创建或补写。`feishu-identity.sqlite` 是 PassAuth 托管的独立数据库，快照要校验 SQLite 完整性、`integration_identity_schema` 版本和专属表集合；marker 须按原始字节备份并校验元数据、权限与哈希。每日集合带覆盖元数据和 SHA-256 清单；Label 与 Buttercheck 权限快照分别校验 `label_user_templates`、`buttercheck_capability_overrides` 表身份。历史 v3 集合即使校验完整，也属于 `kept-incomplete`，不占 v4/v5 完整集合的保留配额；同日旧目录保留，v5 使用独立目录（`daily-YYYYMMDD-v5`），不覆盖或伪装升级。

## 清单和保留判定

维护工具接受与目录发布身份一致的 `production-deploy`、`app-deploy` 和 `production-deploy-quiesced` 清单；验证已列 artifact 的应用身份、格式、文件名、大小、SHA-256 以及私有单链接常规文件条件。

- 先扫描并校验全部保留范围，再执行删除计划。目录枚举、数据库可读性、压缩包、清单或哈希检查失败时，取消整次删除。
- 发布 checkpoint 按发布时间判定，保护现存发布目录，并依据策略保留不同提交。目录名的 SHA 排序不能替代时间排序。
- base 与同一发布的 quiesced 作为一组。Richer 只有被对应清单以路径和哈希明确绑定时才能一起清理；仅同名不能证明关联。
- 组内清理顺序为 base、quiesced、Richer。中断后剩余无配对证据保留，后续运行不猜测归属。
- Trada checkpoint 的清单外条目会标记为 `extra-evidence`，整组保留，继续检查其它组；清单内文件仍须校验。WAL/SHM 不因大小为零而自动认定可删除。
- v3 与 v4 每日集合的实际目录条目必须与对应校验清单相符，发现额外条目会阻止整次清理。不能套用 checkpoint 的标记策略。
- 旧版每日集合标记 `kept-incomplete` 并保留，不占新完整集合的保留配额；未分类、缺少配对的 checkpoint 同样保留。目录总数可能超过策略中的正常保留数量。
- 每日保留按最新 N 个已验证完整业务日期计数；不足 N 个时全部保留。缺少近期日历日期单独告警，不再阻止更旧完整集合的回收。Trada 同一日期的所有 v4 revision 成组保留，修订链缺口、非法或未来日期、校验失败仍拒绝清理。清理成功不代表备份日期覆盖恢复正常，健康检查继续报告缺日。

保留数量以主机当前私有 policy 为准。备份、静态旧目录、镜像、构建缓存和 QA volume 分别确认所有权与回滚依赖；本流程不执行全局 Docker prune。

## 维护流程

1. 从共享服务器信息目录读取已安装版本、权限、policy、定时器与回滚位置，确认没有其它任务持有备份锁。
2. 工具变更先做隔离 Linux fixture、故障退出和独立审查；旧清单与额外证据都须有用例。临时目录必须有明确归属，不能挂载业务数据做可写测试。
3. 对真实主机运行只读保留预演，核对每个候选删除项与保留原因。安装会使既有每日任务继续执行自动保留策略，授权必须涵盖这一影响。
4. 安装时持有同一把备份锁，核对原件哈希并保存回滚副本；逐文件原子替换，再核对语法、哈希、归属和权限。安装失败恢复原脚本，不删除新备份。
5. 授权执行一次实际日备份。等待 oneshot 退出，再检查 `Result=success`、退出码 0、完整校验和、新增覆盖与快照可读性；运行中显示的 success 不能当作完成证据。
6. 核对 timer 仍启用、业务运行身份未被本任务改变、锁已释放、临时文件已清理，保存实际清理清单和独立验证回执。

共享主机的维护工具保存在仓库外的私有运维归档。本步骤只管理维护脚本，不替代 Trada 业务代码的[正式发布入口](../../docs/runbooks/scoped-release.md)，也不授权数据库恢复。

## 当前交付记录

2026-09-29：新增 Folio/Label 每日覆盖、补齐按 App/停写清单校验、保护额外证据及配对、修复失败传播和保留顺序。隔离 Linux 11 项测试、真实在线 SQLite helper、原机只读预演、安装后实际每日运行及独立核验均通过。Trada 历史备份未删除。

本轮 Stoka 源码清理与算法优化仍是独立的本地变更，历史记录从 git 历史追溯。

## 覆盖门禁本地验收

```bash
node trada/tooling/scripts/ops/verify-release-coverage.mjs "$PWD"
node --test trada/tooling/scripts/ops/verify-release-coverage.test.mjs trada/tooling/scripts/ops/create-app-maintenance-nginx.test.mjs
```

本轮飞书身份库 v4 覆盖声明绑定本地维护工具候选的实际字节哈希；本地 `verify-release-coverage` 只证明声明与候选版本已配对。正式发布的远端 `--installed` 必须重新读取主机三个工具的实际字节及所有者、权限并匹配哈希；随后还需真实每日任务完成、清单核验与隔离恢复验收，才能证明新增范围已受保护。测试使用隔离文件和命令替身，不连接业务数据库，不启动业务服务；临时文件由测试清理。
