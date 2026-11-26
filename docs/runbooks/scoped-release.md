# 按范围发布与中断恢复

本页定义 Trada 现有正式发布入口的自动分流。交付终点与阶段授权统一见 [AGENTS](../../AGENTS.md#git--提交约定)；改变验证脚本或部署脚本不等于已上线。服务器地址、目录和凭据仍只从仓库外服务器信息目录读取。

## 使用方式

```bash
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json
# 检查实际变更范围后执行对应验证；已提交的改动要显式传入真实 --base。
npm run verify:affected -- --base <本次变更基线提交>

# 仅在得到生产发布授权后执行：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
# 明确只允许更新 Expenses；无法满足时拒绝扩大，不过滤其它源码差异：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --app expenses
# 私有运行配置变化或主动选择完整发布时：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
```

`--full` 只接受显式完整发布，`--app` 只限制范围，两者不能同时使用；不存在跳过门禁的参数。`--tools-only` 是独立的工具状态发布，不与 `--app` 或 `--full` 组合。源码、环境、依赖等输入未变且已通过的本轮验证可以复用；当前未实现跨环境的测试结果缓存。验证入口显示每条命令，部署 controller 在阶段切换和退出时显示耗时。使用这些实测数据评估收益，不把 fixture 耗时当作生产发布速度。

所有模式均执行[维护与备份覆盖门禁](../runbooks/backup-maintenance.md)：本地核对确认提交的 manifest/实现/覆盖声明，远端在模式分流前核对已安装维护工具。缺项或版本漂移会阻止发布，`--full` 和 `--tools-only` 均不豁免。新增持久化范围还必须有实际备份与恢复验收。

## 发布前空间与任务归属

先读取仓库外服务器信息目录，核对当前提交、已有发布进程、锁、pending journal 和实际线上组合。断连后的重试先走下文对应恢复检查，不在另一环境重复启动发布。候选工作树只纳入本次已完成、已验收的相关改动。

在已授权的目标主机上，用 `df -h`、`df -i` 及针对已确认发布/备份目录的 `du -sh <目录>` 只读核对磁盘、inode 和占用；容器发布可用 `docker system df` 查看构建/镜像占用。估算必须同时容纳候选源码、依赖、构建产物、目标备份及旧版本回滚资料。当前 launcher/controller 未提供统一磁盘余量阈值门禁，不能把构建并发的内存预算当作磁盘预检。

空间不足时停在切换前。只按 [备份维护与保留](../runbooks/backup-maintenance.md) 审查归属和保留策略；不自动删除业务备份、未终结 journal、其他项目或任务的资源，不执行全局 prune。成功发布的有界制品清理与业务备份保留是两套规则，失败证据按对应恢复章节处理。

## 模式选择

| 条件 | 模式 |
| --- | --- |
| manifest 中一个或多个 `runtimeEnabled` App 的前端 sourceRoots 变化，可附带文档或测试 | `frontend` |
| 共享 UI 的 `trada/design-system/src/**`、纯前端共享模块（`trada/foundation/shared/src/{browserTransport,browserPreview,releaseVersions,navigationState}.ts` 及其同批伴随更新的 `dist/*.{js,d.ts}`）、纯类型契约文件（`trada/foundation/contracts/src/{platform,passauth,formdesk,stoka}.ts`） | `frontend`、`noop`（仅类型契约且无运行时消费端时），或随同批业务改动进入 `app`（排版 selector 与字体资源、无源码伴随的孤立 `dist` 变更除外） |
| 当前按应用发布链路支持的业务 App 普通后端源码，以及无表结构/无 PassAuth 后端影响的共享后端库（`packages/formdesk-domain/src/**`、`packages/document-text/src/**`、`packages/trada-core-db/src/{folioFields,contracts,index}.ts` 等非迁移源码、`packages/feishu-identity/src/client.ts`、`trada/foundation/backend-kit/src/{capabilityPermissions,httpError,passauthRequest}.ts`）；启动/结构 guard 与运行基线均通过 | `app` |
| 应用本地 Vite / TypeScript 配置 | 对应应用的 `frontend` / `app` |
| 仅发布工具或其受控 wrapper/测试变化 | `tooling`；必须显式 `--tools-only` |
| 工具与可局部发布的业务源码混合 | 先安装独立工具 overlay，再按实际业务范围执行 `frontend` / `app` |
| PassAuth 后端及被 PassAuth 运行时消费的共享模块（如 `app-manifest.json`、`moduleAccess.ts`、`runtimeTopology.ts`、`internalToken.ts`、`sqlite.ts`、`feishu-identity/src/{store,types,migration}.ts`、`feishu-ingress`）、无对应源码变更的 `dist` 文件、根依赖、根构建配置、selector 字体、未知路径 | `full`，无需额外审批 |
| 迁移 / seed（含 `packages/trada-core-db` 的 schema、迁移实现模块 `src/{schema,migration,sequences,richerContractSimplification,formdeskConsolidation,signingAssets}.ts` 与 `scripts/*.mjs`） | `full`，一次人工确认 |
| Nginx、符号链接、基线或叠加状态漂移 | `blocked`，先处理真实资源或恢复问题 |
| 显式 `--full` | 完整 |
| 上次切换留下 `frontend-pending`、`app-pending` 或 `stoka-retirement-pending.json` | 拒绝所有发布模式，先恢复 |

Folio 持久保护记录经校验且处于 `active` 时，纯前端和其他应用的局部发布可继续使用原保护记录。Folio 后端局部发布在停服并验证 SQLite 备份后更新目录、提交和备份摘要绑定，启动后检查受鉴权的就绪探针与实际运行目录。符合自动回滚条件时，先恢复旧保护记录和系统服务配置，再启动旧版。未完成的保护记录恢复会阻断构建和切换，完整发布仍使用 `--folio-read-model`。

验证只覆盖实际影响。发布器继续执行目标备份、维护、身份、健康、构建文件哈希与匿名门禁验证，保护正在运行的数据。纯文档或测试不构成发布；无需上线时不要调用部署命令。

## 普通协调发布

共享运行时、根依赖和构建配置、PassAuth 后端、selector 字体以及混合工具/业务变更直接生成 `full` 计划，无需签名、审查回执、独立评审或先发工具再发业务。当前完整安装器统一安装这些输入，因此会协调切换全部服务；验证仍只按实际影响选择，不随安装方式扩大。未知路径同样交给完整安装器，不增加审批。获批的 Trada Nginx 路由新增可使用完整发布。将实际加载的生产站点配置快照作为私有发布环境的 `TRADA_DEPLOY_NGINX_BASELINE`，并通过 `TRADA_DEPLOY_NGINX_CONFIG` 指定候选配置。预检和发布器分别核对线上基线与候选清单指纹，发布器在部署锁内重读站点，验证全部既有指令和路由。其他 Nginx 改动、符号链接、漂移或缺失的线上基线仍停止。

`--tools-only` 仅把已验证的发布工具状态叠加到当前完整运行基线；它不构建或替换业务静态文件、不读写业务数据库、不迁移、不重启服务或容器，也不修改 Nginx。它保存当前和上一份工具状态及不可变源码根；launcher 在收到结果后通过独立 SSH 再次核验工具 SHA、运行基线和文件字节。需要回退时，取得同一部署锁，使用该不可变源码根内的 `tooling-release-state.mjs rollback <deployRoot> <runtimeRoot> <当前工具完整SHA>`；SHA 不符或旧状态无法验证时拒绝回退。

尚未建立后端运行身份或 Stoka 静态拓扑基线时，需要专门初始化计划；已有可信基线的部署可先发布工具，再直接按应用发布，无需为工具升级重复完整发布。先在仓库外私有部署配置中设置绝对路径 `TRADA_STOKA_STATIC_PARENT`，其父目录必须已存在，目标应为专用、空的目录或尚未创建的路径，不能与其它静态目录、业务数据或项目资源重叠。发布器创建 `.trada-stoka-static` 所有权标记，非空且无有效标记的目录会被拒绝。`live` 子目录保存当前静态文件，稳定父目录只读挂入容器 `/app/frontend-static`，容器读取 `/app/frontend-static/live`；不要直接绑定会被更名的 `live` 子目录。Compose 使用 long syntax 和 `create_host_path:false`，避免配置错误时自动创建任意路径。

首次完整发布会记录 `.trada-static-topology.json`；后续修改静态父目录参数会被拒绝，须另行受控迁移，不能借发布命令隐式迁移。完整发布保留旧镜像和旧静态树，既支持首次从内置静态文件迁移失败的回滚，也支持之后已挂载容器的回滚。后续按**已上线源码组合到候选完整提交**比较全部路径及删除项，既不只看最后一个 commit，也不使用本地未提交 diff 代替生产基线。部分发布后再次发布另一个 App，仍检查所有此前部分发布 App 的实际静态版本与文件哈希；漂移时输出 `blocked`，先核实并恢复可信基线，不能用 `--full` 绕过。

## 迁移与一次人工确认

迁移、seed、内联启动结构变化、删除数据、不可逆迁移和改变权限，执行前说明实际影响并取得一次人工确认。已包含在任务或本次发布授权中的同一操作不再重复询问。发布器使用 `--confirm-risky-change` 表达这次确认，并绑定已确认的完整候选 SHA；不生成回执、不逐路径登记、不设短时签名。不能因为提供了参数就声称用户已批准实际业务数据操作。

```bash
npm run deploy:production -- --confirm-production-head <完整SHA> --full --confirm-risky-change
# 已有 Folio 持久保护记录时，保留对应模式与恢复处理：
npm run deploy:production -- --confirm-production-head <完整SHA> --folio-read-model --confirm-risky-change
```

机器不能可靠推断所有业务权限变化，执行者须在改动时说明并取得确认；产品服务端鉴权保持不变。正常迁移保留维护窗口、一致备份及失败证据；不会自动恢复数据库覆盖已写入数据。确认参数只取代人工流程，不能越过并发锁、待恢复状态或备份失败。

## 按应用前后端模式

`app` 模式仅处理当前发布工具链支持的业务 App 后端；前端和后端候选工作区、技术键与路径从 manifest 读取，维护门禁是额外准入条件。本轮已在本地补齐 Label 维护适配，并用 manifest 全部运行中业务 App 的回归检查覆盖；上线须先完成相应工具发布。PassAuth 后端同样不在 `app` 模式。计划分别输出 `frontendApps` 与 `backendApps`：Expenses 后端活动类型匹配规则变化只更新 Expenses API；同一候选还改了它的页面才替换对应静态文件。多个业务 App 的变化可组成一批，所有候选构建通过后才开始切换。`--app expenses` 要求整批实际范围恰好为 Expenses；如果存在其他未发布改动、`blocked` 条件或首次基线尚未建立，则明确拒绝，不自动扩大授权范围。任何 App 的首次运行基线、数据库建立或迁移均须专门发布计划。生产 SQLite 使用 Node SQLite 在线备份、验证表身份与备份清单；失败回滚恢复代码和单元，不覆盖可能已有写入的数据库。ButterCheck 完全以内存处理文件，没有数据库、上传目录或持久业务文件，因此其备份清单不含数据制品；完整发布仍照常备份其它所有有状态 App。应用私有环境、来源映射和只读挂载仍须由对应 preflight 验证，缺失的显式挂载路径不能由 Docker 自动创建。

后端启动/结构比较只用于提示需要一次人工确认；普通业务代码不受阻。确认后继续原按应用备份和切换，不再要求独立迁移回执。迁移文件由计划器选择完整安装器。

执行顺序：

1. 在统一部署锁内比较完整线上源码组合，校验目标及已局部发布后端的实际进程目录或容器镜像、构建文件哈希、服务单元、私有配置指纹，并核对 Nginx 与旧静态资源。
2. 仅安装目标 workspace 及必要 workspace 依赖；构建真正变化的前端与后端。Stoka/Richer 另构建各自候选镜像，标记完整提交号；不构建其他应用镜像。
3. 把前后端旧版本、候选位置和原源码状态写入并同步 `app-pending`。先在 Nginx 临时锁定目标应用的外部路由为 503，再只停止目标后端，然后使用既有 SQLite 在线备份接口、Stoka 一致性 `pg_dump`、或 Richer 数据库与附件备份流程，生成只包含目标应用的备份清单。
4. systemd 服务只替换目标单元的 `WorkingDirectory`，指向独立、不可变的候选 release，保留原环境、权限和服务策略。容器只运行 `up -d --no-deps --no-build app`，不重启 PostgreSQL 或其他应用、不切换全局 `current`。维护期间仅改目标 App 的 Nginx location，其他应用和非 Trada 路由保持原配置；结束时恢复原配置。
5. 后端直连健康和运行身份通过后再替换选中前端，核验本机静态字节与版本。原子提交源码组合后解除目标路由的维护门禁，再核验公网静态字节及受保护 API 的匿名 401，最后同步移除 journal。launcher 再经独立 SSH 回读后端版本及实际运行身份，并从公网核对页面和授权门禁。
6. 解除门禁前失败按整批恢复原静态文件、systemd 单元/旧镜像和源码状态，验证旧进程及健康后才恢复路由、清除 journal。准备解除门禁时先持久化提交标记；此后失败保留新版本及 journal，要求核对并完成发布，不再自动回退代码，防止对外开放后的新写入遇到旧逻辑。回滚不覆盖业务数据库。每个应用的当前及上一后端根保留，清理只针对具有本发布器所有权标记且已无引用的成功发布；失败证据和业务备份不自动删除。

此模式会在备份和后端切换期间造成目标 API 短暂不可用，不承诺零停机。与前端静态模式一样，多应用/前后端切换有先后次序；候选必须遵守已登录客户端与应用接口的兼容要求。

## 完整发布的停写备份与启动顺序

完整发布保留维护前的全量在线备份，不覆盖、不改名，也不把它当作停写时点证据。Trada 全局维护门验证为 503 后，发布器依次停止 FormDesk、Stoka、Richer，再停止 Folio，并核对 systemd、Compose 进程及 Stoka 数据库连接已经停稳。随后另建 `<release-id>-quiesced` 私有备份目录：用 Node SQLite 在线备份保存 FormDesk 与已初始化的 Folio，以一致性 `pg_dump` 保存 Stoka，并把 Richer 已验证的数据库与附件备份清单纳入同一 `app-manifest`；目录和清单 fsync 完成后才允许切换代码。维护前与停写后的两份备份都保留，已存在任一目标目录会拒绝覆盖。

候选启动顺序与停写方向相反。先启动并验证 FormDesk 及其余 systemd 消费端，再启动并验证 Richer、Stoka；只有这些消费端全部健康后才启动 Folio 和后台同步，最后才解除维护门。普通向前兼容迁移在代码切换前、备份失败或后续健康检查失败时，恢复已停止的旧 systemd 服务及旧 Stoka/Richer 容器并验证健康，不自动用备份覆盖业务数据库。Stoka controlled-retirement 仍按其专用 journal 和流量边界决定数据库恢复；Folio v2/v3 联合切换仍保持旧 Folio 不重启、候选在四 App 维护门下运行的既有规则。

## 前端模式执行内容

1. 确认已存在的完整提交 SHA（不要求等于本地 HEAD），仅校验本地实际执行的启动脚本与归档一致；控制器和辅助工具一律执行归档版本，生成不含源码正文的 Git tree 清单 `.trada-source.json`；使用原有 SSH 传输和部署锁。
2. 核对运行中完整发布的身份、部分发布叠加状态、各个静态目录边界、Nginx 配置，以及所有目标 App 旧版本的公网文件哈希。Stoka 静态根尚未建立时输出 `blocked`，由维护者建立可信基线后显式选择后续发布。
3. 在隔离候选目录执行一次按 workspace 限定的 `npm ci`，只安装目标前端、共享 UI、contracts/shared 及需要的 FormDesk domain 依赖，显式保留构建用 devDependencies，排除根工作区及无关后端。`--prefer-offline` 优先复用 npm 下载缓存，缓存缺失仍正常下载并由 lockfile 校验；不复用旧 `node_modules`，不缓存测试结果或构建产物。构建必要共享依赖，共享 UI 只构建一次，再按资源容量构建独立前端。
4. 全部候选产物构建、暂存和校验通过后，先依据已锚定的 `frontend-source.json` 或上一次完整发布不可变 `frontend/apps/<workspace>/dist`（及 `.trada-static-retained.json`）核验线上静态目录无漂移，再将**上一版自产**的带哈希静态分片（`assets/*`，含 Stoka 的 `-date-picker.js` 分片，不含未哈希文件与更早一代已过渡保留的 N-2 文件，绝不覆盖新版同名文件）按摘要校验后复制到暂存目录，完成 `www-data` 权限与候选清单校验，再写入包含整批目录的恢复 journal。逐个将旧目录保留为同目录下带 release ID 的回滚副本，再替换目标目录。
5. 通过正常 TLS 核对整批 HTML、发布身份、全部产出文件哈希（含保留的上一版过渡分片）和匿名 API 的 401，文件检查允许短暂重试但绝不接受旧字节；全部成功后一次原子记录源码叠加状态（`frontend-source.json` 的 `frontends.<app>.artifacts` 绑定包含过渡分片在内的完整线上哈希，并在 `retainedAssets` 记录过渡文件清单，供下一轮发布有界淘汰 N-2 旧分片）。完整发布同样在切换静态目录时保留上一版自产哈希分片，并把清单写入候选 release 的 `.trada-static-retained.json` 供后续局部发布与恢复校验衔接。本地 launcher 再逐个独立检查目标页面、API 与完整提交号。
6. 每个 App 保留最近一次静态回滚副本，仅在新发布成功后清理同 App 带发布器标记的更旧副本。

构建调度最多同时运行两个 App。只有有效 CPU 容量至少为 2、可用内存至少为 5 GiB 时才启用两个任务；否则保持串行。容量判断取本机与进程内存约束中的较小值，并检查 Linux cgroup CPU 配额；这是保守的调度估计，不是内存硬隔离。每个 App 和准备阶段独立显示耗时。任何构建失败后不再启动排队任务，等待已启动任务结束后才退出；收到终止信号或输出管道断开时会终止整个 npm 进程组，并在 5 秒后强制结束仍存活的子进程，controller 等待其退出后处理清理。所有 App 成功后才开始静态暂存与切换。

前端模式不读写业务数据库、不执行迁移、不重启服务或容器、不修改 Nginx，也不切换后端 `current`。确认成功前的普通退出失败及 HUP/INT/TERM 会按逆序恢复整批旧静态文件和旧源码状态；恢复失败则保留证据并阻止后续发布。同一批内各目录顺序切换，期间可能短暂出现新旧前端组合和目录更名间隙；批次只在全部验证成功后确认，不能把它视为跨 App 的瞬时原子切换或零停机承诺。

## 版本和证据

- `.trada-deploy/current` 始终指向最后一次完整服务发布；不能用它独自证明最近一次前端更新。
- 每个在线 App 的 `release-metadata.json` 记录实际静态构建 SHA，前端更新后的 App 显示新版本，未发布 App 保持原版本。
- 完整 release 内 `.trada-backends.json` 是不可变的后端运行基线，记录各业务 API 的提交号、不可变源码根、systemd/镜像身份与配置指纹；它仅在完整发布成功前生成，不在局部发布时修改。
- `.trada-deploy/frontend-source.json` 记录最新源码组合、完整发布锚点、各个已部分发布 App 的实际构建 SHA/文件哈希和回滚位置。schemaVersion 2 还记录 `backends` 与 `backendRollbacks`，前端-only 后续更新必须保留它们；后端版本不能从网页静态元数据推断。完整发布成功会清除该叠加状态；相同 SHA 的新完整发布实例也会使旧锚点失效。
- PassAuth 随共享 UI 发布时，登录页和账号中心更新到新静态版本；独立应用切换器仍属于上次完整发布。完整发布后遗留的静态回滚目录不代表当前可恢复的组合；以后该 App 成功部分发布时会有界清理旧标记副本。完整发布回滚继续使用原有完整 release 机制。
- `TRADA_DEPLOY_RESULT` 是 controller 的最终机器结果，launcher 只接受唯一且与确认 SHA 一致的结果。SSH 断线或缺失结果不等于服务器没有提交，重试前应先回读实际版本。

## 按应用模式硬中断恢复

SIGKILL/掉电后 `app-pending` 阻止前端、按应用和完整三种模式继续。必须先取得同一 `deploy.lock` 并确认原发布/构建进程已结束；不要仅删除标记来解锁。

```bash
node "$candidate_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" inspect-app-pending "$deploy_root"
```

`candidate_root` 和 `deploy_root` 从本次 journal/私有部署目录确认。只读输出包含持久化的 `committed` 标记及 Nginx 恢复文件位置、各后端的旧/候选身份匹配状态、前端旧/候选字节匹配状态及恢复证据路径，服务停止时匹配为 false；这不是恢复成功证明。

恢复由原发布授权覆盖。先检查 `rollbackRoot/app-committed`：存在表示版本已提交、可能已对外服务，应验证并完成新版本及 Nginx 恢复，不得自动退回旧代码。无提交标记时，对 journal 中的整批目标恢复旧 systemd 单元（`rollbackRoot/APP.service`）或 `expectedBackends` 的旧镜像及 compose 源码根，只启动目标 app；恢复前端旧目录，逐一核对 `frontend-previous-APP.json`。然后使用 `backend-verify` 检查旧后端记录、核验健康/公网受保护 API及旧静态资源，最后通过 `restore-state` 恢复 `app-source.previous.json`（首次没有旧 overlay 时删除源码状态），使用 `install-nginx-config.sh` 恢复 `rollbackRoot/app-nginx.conf` 并验证公网，再同步删除 `app-pending`。维护配置和原配置均保存在同一证据目录。原单元/目录/镜像缺失、任何身份或哈希不符时保留全部证据并停止；不得直接还原业务数据库或继续候选迁移。

## 前端模式硬中断恢复

SIGKILL 或主机掉电无法运行进程内回滚。发布器会在改名前写入并同步 `frontend-pending`，内容是整批 App 的在线目录、旧目录、回滚证据目录和状态文件路径（schemaVersion 2）。所有后续模式都拒绝越过这个标记。

先在服务器持有原来的 `deploy.lock`，确认没有仍在运行的发布进程。用当前完整 release 中的工具只读检查（`deploy_root` 从服务器信息目录解析，不在文档中硬编码）：

```bash
node "$deploy_root/current/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" inspect-pending "$deploy_root"
```

输出的 `surfaces` 会逐个判断在线目录是否匹配旧/候选文件清单，以及回滚目录是否匹配旧清单；只读检查也支持第一阶段 schemaVersion 1 的单 App journal。若文件路径、清单或任何状态无法确认，保留标记和全部目录，停止写入并检查原因。不要仅为解除阻塞而删除标记。

恢复到上一个已确认版本时，维护者按该次 journal 的精确路径执行：

1. 对 journal 的每个 surface，确认 `backupMatchesPrevious=true`，或在线树本身已经 `liveMatchesPrevious=true`。恢复整批，不能只恢复报错 App；不启动业务数据库或修改其它服务。
2. 若要恢复目录，先保留候选在线树作为失败证据，按相反切换顺序将每个需要恢复的旧目录移回原位置；移除发布器自身的 `.trada-frontend-backup` 标记，用 `compare <在线目录> <rollbackRoot/frontend-previous-APP.json>` 校验完整旧文件清单（旧 schemaVersion 1 无 APP 后缀）。
3. 若存在 `frontend-source.previous.json`，用 helper 的 `restore-state <状态路径> <旧状态文件>` 原子恢复；否则用 `restore-state <状态路径>` 清除首次部分发布产生的状态。
4. 对整批旧在线 `release-metadata.json` 的 App/SHA 分别执行 helper 的 `public <在线目录> <公网origin> <app> <旧SHA>`，再逐个检查匿名 API 401（Stoka 为 `/api/me`，Expenses 为 `/api/rules/state`，PassAuth 为 `/api/passauth/accounts`，其它 App 为 `/api/bootstrap`；均使用对应 `/trada/<app>` 前缀。PassAuth 的 `/api/auth/me` 在匿名时返回 200，不用于 401 探针）。只有静态与源码状态都恢复、实际公网验证通过，才删除 journal 指定的 `frontend-pending` 并释放锁。

这些恢复写入使用原部署授权范围内的回滚权限；没有有效发布/恢复授权时，只做检查。不得把 `.frontend-previous-*` 当作业务数据库备份，或在一次后续完整发布后随意恢复旧的部分前端。

## Label 首次生产接入

Label 首次接入须使用单独审阅过的完整发布计划；没有既有服务、静态目录和数据库时不能假设 `--app label` 已有可核验基线。预先在服务器上准备由 root 持有、权限为 0600 的 `/etc/trada/label.env`（systemd 以管理权限读取）。至少配置 `FOLIO_BASE_URL=http://127.0.0.1:8797`、`PLATFORM_AUTH_MODE=required`、`PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176`、`PLATFORM_SESSION_COOKIE_NAME=passauth_session`，并配置与 Folio 私有环境一致的强 `FOLIO_LABEL_TOKEN`；不得在发布日志或仓库中记录凭据值。发布预检会核对这些条件和两端令牌一致性，也会拒绝私有环境中与控制器不一致的 SQLite 路径、监听地址、端口或运行模式；失败时不切换业务。

默认独占资源为 `/var/www/label`、`/var/lib/label/label.sqlite`、`/etc/systemd/system/trada-label.service`、`127.0.0.1:8799` 和 `/trada/label/`。首次发布前控制器校验静态目录与所有已保留 Web、数据、发布和 Nginx 路径互不重叠，并拒绝符号链接路径。首次发布时由控制器创建数据目录、静态目录和服务单元；数据库由 Label 启动初始化。若数据库已存在，发布前使用 SQLite 在线备份，验证 `label_user_templates` 表与清单；若服务已存在但数据库缺失，则拒绝发布。切换失败恢复原代码、静态目录和单元状态，保留备份，不用旧数据库覆盖可能已产生的新写入。切换后分别验证服务、`/api/health`、匿名 `/api/bootstrap` 的 401、页面 200、私有路径 404 与发布身份；有登录态的 Folio 目录读取和模板保存仍须独立业务验收。

首次接入成功并记录 Label 后端/静态基线后，后续无 schema 或启动变化的 Label 修改可进入按范围发布。发布工具本身的变更仍按工具发布前置规则处理；不能把 `--full` 当作自动扩大范围。

## 完整发布的 PostgreSQL 身份保护

完整发布要求 Stoka、Richer 各已有唯一、运行且健康的 PostgreSQL 容器，使用具名数据卷，并在运行网络中具有 `postgres` 别名。停止或改名的同项目、同 service 容器也计入身份检查；存在重复容器或竞争数据卷消费者时，在进入维护前拒绝继续。首次数据库建立、数据库容器更换和日志轮转调整须使用单独计划，不由普通完整发布隐式完成。

应用切换和回滚仅执行 `up -d --no-deps --no-build app`；旧应用容器仍存在且镜像符合快照时，优先启动该原容器。数据库的 ID、镜像、启动时间、具名卷、网络、别名及日志配置在切换前后和解除维护前必须一致。检测到漂移时保留维护门及恢复证据，不能通过删除旧容器或重新运行全项目 `compose up` 绕过检查。

容器健康检查失败时，在替换失败容器之前，将固定错误码、启动阶段和运行身份写入 `.trada-deploy/diagnostics/<release-id>/<app>.startup.json`。目录权限 0700、文件 0600；不持久化原始日志、环境变量或业务 SQL。此目录独立于回滚快照，成功回滚后仍保留，后续清理必须单独评估诊断留存需要。

## 本地验收

```bash
npm run test:ops
# 已有本地 node:24-slim、postgres:16 与可用 Docker 时，运行真实目标容器切换：
TRADA_RUN_APP_CONTAINER_TEST=1 node --test trada/tooling/scripts/ops/app-release-containers.test.mjs
# 本地已有实际 Richer 候选镜像及 postgres:16 时，验证真实 CMD 和完整发布恢复函数：
TRADA_RUN_FULL_CONTAINER_TEST=1 TRADA_RICHER_TEST_IMAGE=sha256:<本地候选镜像完整ID> \
  node --test trada/tooling/scripts/ops/full-release-containers.test.mjs
# 已有本地 nginx:1.27-alpine 时，验证目标维护、其他路由可用和恢复：
TRADA_RUN_APP_NGINX_TEST=1 node --test trada/tooling/scripts/ops/app-release-maintenance.test.mjs
node --test --test-name-pattern='launcher|confirmation' trada/tooling/scripts/ops/deploy-production.test.mjs
node --test --test-name-pattern='deployment keeps only Trada|quiesced backup failure|controlled Stoka retirement' trada/tooling/scripts/ops/deploy-production.test.mjs
npm run check:architecture
# Docker 已运行且本地已有 node:24-slim 时，验证真实只读父目录挂载：
TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1 node --test docs/ops/stoka-static-bindmount.test.mjs
```

fixture 在系统临时目录构造合成静态文件、版本清单和命令替身，执行真实 controller/planner/artifact helper；不连接服务器、不启动业务数据库。覆盖范围包括连续发布、路径/身份校验、失败和信号回滚、源码状态恢复与独立 launcher 检查。fixture 结束自动清理，不留示例账号或业务数据。Docker 验收使用任务独占容器和随机本机端口，验证 A→B→A 静态切换时容器 ID/PID 不变、只读挂载拒绝写入，结束后清理容器和样例。默认不启用 Docker 用例时明确 skip，显式启用后 Docker 或本地镜像不可用即失败，不自动拉取镜像。此发布工具改造不更改业务 API、页面或数据库规则；本地业务 App 无需另建示例数据，使用上述脚本和静态容器验收。自动化检查复用本轮输入未变的通过结果，改动后的工具和 Docker 拓扑须重新验证。

按应用测试同样仅使用系统临时目录、合成 SQLite/备份与命令替身，执行真实 controller、范围/结构/版本 helper，覆盖后端-only、前后端整批、切换/状态提交失败、信号退出与恢复。不会连接生产或真实飞书，也不会创建业务示例账号；这证明本地编排行为，不等于已经生产部署。无受影响的业务本地服务，无需启动其他业务应用或准备业务示例数据。

完整发布容器验收拒绝远程 Docker endpoint，只用本地缓存镜像、独占 internal 网络、合成强配置和新具名卷，不挂载宿主业务文件或开放主机端口。它实际执行 Richer 镜像的迁移与启动，检查健康、匿名门禁、重复启动、失败诊断，以及持有 PostgreSQL advisory lock 时的应用失败和原容器恢复；也验证重复数据库身份被拒绝。应使用与生产一致的 Compose 版本运行，并保留版本及镜像 ID。`TRADA_CONTAINER_PROOF_OUTPUT=<绝对路径>` 可保存运行证明；结束后自动删除任务拥有的容器、网络、数据卷和临时配置，不创建示例账号或保留访问地址。它覆盖真实 Richer CMD 与控制器恢复函数，完整主流程的故障编排仍由上述 fixture 测试覆盖。


## Folio primary 升级与恢复的发布门禁

本节用于已启用 primary 的完整升级与失败恢复，沿用 `--folio-read-model` 参数。首次切出旧 writer 的入口和步骤已退役，未完成的历史提升仅按[正式运行与恢复](folio-primary-cutover.md)继续。持久 fence 的校验见[启动屏障](folio-read-model-guard.md)。工具提交与生产 `current` 的身份分别记录，纯工具发布无需启动应用维护。

1. **维护前预检。** 既有 PassAuth 与 Folio 私有 env 必须各有唯一、足够强且相同的 `TRADA_INTERNAL_TOKEN`；探针只在服务器进程内读取，不生成、复制、打印或回传 token。缺失或不一致在维护前失败。公开构建输出先规范为文件 `0644`、目录 `0755`；rsync 暂存后再次验证，并以 `www-data` 实际读/遍历。只处理专用公开 dist/stage；链接、私有文件和测试源码拒绝进入公开树，后端、env、数据库权限不放宽。
2. **同会话许可转换。** 一致性备份、持久 fence 和消费者启动在受控维护内执行。Folio 投影前，原 PostgreSQL 会话先取得 `821074002` 的共享许可，再释放同键独占许可；重叠阶段逐项验证持锁状态，持续保留 `821074001` 备份/恢复独占锁、legacy 独占锁、部署 flock 和 watchdog。不得先解锁再重建会话。开始转换后任何失败保留维护与候选证据，不自动启动旧 writer 或恢复旧数据库。
3. **有界认证 readiness。** 正式内部探针使用总计 180 秒截止时间，每次请求最多 5 秒，只有认证响应 `ready === true` 才通过。`staged`、采集进行中和投影失败均不能当成功；超时保留维护。PostgreSQL `idle_session_timeout` 只限制空闲，不是发布总时限，不把心跳续期称为固定租约。
4. **基线与开门。** readiness 后、开放流量前记录九个业务后端真实运行基线；late-health 后、提交 current 前再次校验。Folio 只接受精确的持久 fence：root 所有权、guard 哈希、唯一 drop-in、runtime env、active journal、候选/旧版本与备份摘要、配置来源身份全部绑定。所有捕获/校验入口通过窄的 `sudo node` 只读 helper 返回非敏感 proof；控制器仍负责写自己的基线文件。额外 drop-in、所有权或状态漂移一律拒绝。
5. **提交后保护。** 异常 trap 同时核对 current 实际链接；current 已切至候选后，不因后续清理失败停止已提交 Folio，也不回滚数据库。未提交且 fence 已建立时保留维护、锁故障证据和备份，按原授权恢复同一候选。不要删除 journal 解锁。

### 失败候选后的向前换版

仅适用于已证明的完整失败组合：生产 `current` 仍指向旧逻辑版本，cutover journal 为指定失败 SHA 的 `recovery-required`，Folio 单元存在但 MainPID 为 0，全局 Trada 维护门持续返回 503，其他 systemd 单元的工作目录与启动命令、Stoka/Richer 运行容器的镜像 revision、十一个前端目录与 selector 的全部文件字节都与 journal 指向的失败 release 一致，且原 PostgreSQL 身份快照仍能验证。预检只读；任何一项不符都保留现场，先重新只读核对，不把旧逻辑 `current` 误当作实际运行的业务版本。本协议不适用于任意阶段或混合候选的自动恢复。

修复在**新完整提交**内，先以 `--tools-only --recover-failed-commit <失败完整 SHA>` 固化同一新 SHA 的工具状态并独立 proof，再以 `--folio-read-model --recover-failed-commit <同一失败完整 SHA>` 运行完整发布；两次都使用 `--confirm-production-head <新完整 HEAD>`。本恢复计划中的工具发布必须携带精确失败 SHA，以证明现场；普通 `--full` 和普通 `--folio-read-model` 不绕过待恢复门禁。第二步在新备份通过后，journal 以锁内 compare-and-swap 从指定失败 SHA 的 `recovery-required` 转为新 SHA 的 `prepared`，保留逻辑旧 current、失败候选绑定、历史、来源与数据库身份；安装独立守卫后才进入初始化。新停写备份记录的是当时实际失败组合的恢复检查点，不能冒称最初切换前的原始备份。成功需通过同一套消费者、Folio readiness、后端基线、边缘及公网验证后才原子切换 `current`；原失败 release、回滚目录、原备份和新备份均保留。

预检确认现场后，控制器立即进入“只保留并围栏”的失败路径；任何构建、备份、切换、readiness 或验证失败，都保持维护和 Folio 停止，绝不回到旧 writer，也不删 journal 指向的候选。若新候选切换途中再次失败，服务和静态目录可能是混合组合，自动入口会拒绝再次尝试；先只读核对实际组合并制定下一次受控恢复。SSH keepalive 只降低闲置连接中断概率，不构成发布成功证明或重试授权。

回归覆盖真实 Vite 构建、保留 `0600/0700` 的 rsync 复制、完整 controller 故障注入、认证 HTTP 超时及 fence 漂移。`.github/workflows/deploy-protocol.yml` 在隔离 PostgreSQL 16 验证真实会话锁互斥/转换，并在 Linux 使用真实 root-only 文件和 sudo 验证普通控制器读取边界；不使用生产凭据或生产数据库。本地没有 PostgreSQL 时会明确跳过数据库场景，必须查看该 CI 结果，不能用 SQL 字符串断言替代协议验收。

## 发布耗时与恢复目标

2026-10-09 的已观测事实：原 full 宿主构建 209 秒、镜像导入 21 秒，均在维护前；失败收据到最终开门相隔 1 小时 7 分 33 秒，是诊断与恢复历时。最终一次恢复复用既有构建/备份，46 秒完成、38 秒至开门；这不是从零发布基准。日志缺首次开维护与中间重开维护的完整绝对时间，精确累计维护时长未知。

减少同类延误优先依靠维护前验证 token、公开文件读权限、已安装 fence 兼容和许可协议；构建/下载本来已在维护前，不把它们重复计算为新收益。停旧 writer、最终一致备份、首次采集/投影、边缘门禁仍须保留。暂不承诺零停机或固定几分钟；多版本服务并行、schema 扩展/收缩、SQLite 持久状态共享和 writer 租约需要另行设计及故障演练。

后续可验收目标：配置/静态权限故障在维护前拒绝；readiness 在 180 秒内成功或明确保留维护；锁丢失不得开放流量；故障后可以从 journal 确认当前身份并完成同一候选；current 已提交则清理失败不退回旧 writer。下一轮演练应记录 UTC gate enable/disable、writer drained、backup、build/download/import、first publish、projection ready、current commit 及单调耗时，按实际维护区间求并集，再据多次测量设切换/恢复时限。当前阶段计时不能精确代替停机计时。


### 按影响交付工具更新（2026-10-26）

发布预检和执行器共用有效源码组合：完整 release + 前后端 overlay + tooling overlay。`deploy:status` 保留轻量版本/锁查询；`deploy:plan` 读取并校验组合、静态字节及后端身份，不能仅按全局完整 release 推断已发布内容。旧工具无法返回有效组合时，先按同一 SHA 安装工具再重新预检；来源漂移时停止。`--offline --baseline <full-sha>` 仅是显式 Git 基线分析，不是生产状态证明。

FormDesk domain 归属 FormDesk 双端；document-text 归属 Expenses/Buttercheck 后端；themePreference 和 feishuIdentity 前端集成归属全部运行前端。可解析的 App 独占依赖允许按消费者发布；根工具链/脚本/拓扑及变化的安装脚本依赖仍需专门处理。前端发布保留按 Git blob 核对的依赖源码，候选临时树清理后仍能规划下一次依赖更新。

后端守卫允许新增/移除仅含类型、函数、字面量常量及可解析静态导入的声明模块；引入模块的依赖也须满足边界。已确认 Express 实例上、字面量路径和延迟 handler 的普通路由可局部发布。receiver 别名/逃逸、factory 遮蔽、动态加载、DDL、顶层 I/O、构造/初始化变化及未知注册工厂会停止并列出目标 App 的 schema/startup 审查项。`createApp` 是具名启动入口；不会以全量测试成功替代启动判断。原有目标备份、授权、schema、候选健康、原子切换和故障恢复门禁继续执行。

本地、CI 与普通上线复用受影响检查；完整检查仅按实际需要显式运行。

## 已收拢的安装范围

工具与应用混合变更先独立安装并验证不可变工具 overlay，再执行目标前端或后端发布。后续构建失败时应用保持原版本，已验证的工具保留，重试仍从有效组合计划；工具变更本身不再触发全部应用维护。应用自己的 Vite 与 TypeScript 配置由同一个 workspace 构建器消费，按该应用发布。

根构建/lifecycle、根共享配置、PassAuth 后端及其运行时依赖的共享模块仍由完整安装器处理：它们决定安装钩子、统一登录进程、systemd/容器和所有应用构建输入，现有局部安装器不能替代全站协调切换。无 PassAuth 后端运行时消费的共享模块（`shared` 纯前端模块、`contracts` 契约文件、`backend-kit` 业务侧模块、`feishu-identity/src/client.ts`、`trada-core-db` 非迁移源码）以及已明确消费者的 `formdesk-domain`、`document-text`、`trada/design-system/src` 均由按范围执行器按消费映射局部构建与发布，并受 `app-release-schema.mjs` 启动/DDL 守卫与静态导入消费一致性测试约束。未知输入和 Nginx 配置变化不静默缩小范围。
