# 按范围发布与中断恢复

本页定义 Trada 现有正式发布入口的自动分流。提交、push、生产部署各自需要授权；改变验证脚本或部署脚本不等于已上线。服务器地址、目录和凭据仍只从仓库外服务器信息目录读取。

## 使用方式

```bash
npm run verify:affected -- --dry-run
# 检查实际变更范围后执行对应验证；已提交的改动要显式传入真实 --base。
npm run verify:affected -- --base <本次变更基线提交>

# 仅在得到生产发布授权后执行：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
# 明确只允许更新 Expenses；无法满足时拒绝扩大，不过滤其它源码差异：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --app expenses
# 私有运行配置变化或主动选择完整发布时：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
```

`--full` 只扩大范围，`--app` 只限制范围，两者不能同时使用；不存在跳过门禁的参数。源码、环境、依赖等输入未变且已通过的本轮验证可以复用；当前未实现跨环境的测试结果缓存。验证入口显示每条命令和总耗时，部署 controller 在阶段切换和退出时显示耗时。使用这些实测数据评估收益，不把 fixture 耗时当作生产发布速度。

## 模式选择

| 条件 | 模式 |
| --- | --- |
| FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio 中一个或多个 App 的 manifest 前端 sourceRoots 发生变化，可附带普通 Markdown 文档 | 批量前端 |
| 共享 UI 的 `trada/design-system/src/**` 源码变化，可同时包含业务前端变化；但 `styles/typography.css` 与 `styles/fonts/**` 除外 | 八个前端（含 PassAuth） |
| 共享排版定义 `trada/design-system/src/styles/typography.css` 或其 `styles/fonts/**` 字体资源变化 | 完整 |
| 七个业务 App 的普通后端源码变化，可附带业务前端源码和普通说明文档；启动/数据库结构指纹不变、后端运行基线有效 | 按应用前后端 |
| PassAuth 自有源码、其它共享包、UI package/config/test、迁移、seed、数据库结构、启动入口、根依赖、构建配置、运维文件、符号链接或未知路径变化；共享 UI 与业务后端混合变化 | 完整 |
| 生产源码基线缺失、损坏或前端叠加状态无法证明一致 | 完整 |
| 本地 Nginx 模板变化或显式 `--full` | 完整 |
| 实际在线 Nginx 与已记录的模板不一致 | 快速路径拒绝，核对漂移后选择完整发布 |
| 上次切换留下 `frontend-pending`、`app-pending` 或 `stoka-retirement-pending.json` | 拒绝所有发布模式，先恢复 |

Stoka 继续通过原后端容器和 Nginx 路由提供静态文件，但文件来自只读挂载的宿主机目录，更新文件无需重启容器。PassAuth 仅在共享 UI 源码更新时随批次重建，其自有源码变化仍完整发布。应用切换器是独立静态模板；构建时会复制共享排版样式与字体，但前端快速发布不会替换它，所以这些排版源文件必须走完整发布。前端 sourceRoots 以 manifest 为准；App 根目录配置、`index.html`、`public` 等未声明为 sourceRoots 的路径仍保守完整发布。纯文档或无源码差异也不会被当成一次前端更新；无需上线时不要调用部署命令。

首次发布这套改造必然走完整模式，以建立后端运行身份基线；后续局部更新才可复用。先在仓库外私有部署配置中设置绝对路径 `TRADA_STOKA_STATIC_PARENT`，其父目录必须已存在，目标应为专用、空的目录或尚未创建的路径，不能与其它静态目录、业务数据或项目资源重叠。发布器创建 `.trada-stoka-static` 所有权标记，非空且无有效标记的目录会被拒绝。`live` 子目录保存当前静态文件，稳定父目录只读挂入容器 `/app/frontend-static`，容器读取 `/app/frontend-static/live`；不要直接绑定会被更名的 `live` 子目录。Compose 使用 long syntax 和 `create_host_path:false`，避免配置错误时自动创建任意路径。

首次完整发布会记录 `.trada-static-topology.json`；后续修改静态父目录参数会被拒绝，须另行受控迁移，不能借发布命令隐式迁移。完整发布保留旧镜像和旧静态树，既支持首次从内置静态文件迁移失败的回滚，也支持之后已挂载容器的回滚。后续按**已上线源码组合到候选完整提交**比较全部路径及删除项，既不只看最后一个 commit，也不使用本地未提交 diff 代替生产基线。部分发布后再次发布另一个 App，仍检查所有此前部分发布 App 的实际静态版本与文件哈希，漂移时回退完整模式。

## 按应用前后端模式

七个业务 App（FormDesk、Stoka、Seal、Expenses、Richer、Calculator、Folio）共用 `app` 模式。计划分别输出 `frontendApps` 与 `backendApps`：Expenses 后端活动类型匹配规则变化只更新 Expenses API；同一候选还改了它的页面才替换对应静态文件。多个业务 App 的变化可组成一批，所有候选构建通过后才开始切换。`--app expenses` 要求整批实际范围恰好为 Expenses；如果存在其他未发布改动、需要完整发布或首次基线尚未建立，则明确拒绝，不自动扩大授权范围。Folio 首次从禁用骨架启用、建立数据库与服务拓扑须完整发布；后续普通业务代码且启动/结构指纹不变时才能使用 `--app folio`。生产 SQLite 在 `/var/lib/folio/folio.sqlite`，两种模式都使用 Node SQLite 在线备份、验证表身份与备份清单。失败回滚恢复代码和单元，不覆盖可能已有写入的数据库。首次发布前须准备 root 持有、权限 0600 的 `/etc/trada/folio.env`，并使该文件指向的飞书配置和投影配置 JSON 可由 `ubuntu` 读取；部署 preflight 会拒绝缺失或无法读取的配置。Stoka、Richer 的 Folio 管理来源文件由各自私有 env 指向，只以单文件只读挂载进入容器；缺失的显式挂载路径不能由 Docker 自动创建。

后端路径判定之外还比较目标旧版本与候选的启动/结构 AST 指纹，涵盖构造函数、建表、迁移、seed、动态 SQL、模块顶层执行及所解析的本地/namespace/re-export 依赖。同一文件里的普通业务函数可以独立变化，因此 Expenses `feishuIntegration.ts` 的活动类型修复可以走此路径。`db/`、`drizzle/`、启动入口、repository、runtimeConfig 等保守路径仍完整发布；新增或删除运行模块、导入或启动指纹无法证明不变时也回退完整发布。它不是数据库兼容性的任意代码证明，不能用新增的动态加载或间接执行绕过迁移门禁。

执行顺序：

1. 在统一部署锁内比较完整线上源码组合，校验目标及已局部发布后端的实际进程目录或容器镜像、构建文件哈希、服务单元、私有配置指纹，并核对 Nginx 与旧静态资源。
2. 仅安装目标 workspace 及必要 workspace 依赖，执行架构/目录边界检查；构建真正变化的前端与后端。Stoka/Richer 另构建各自候选镜像，标记完整提交号；不构建其他应用镜像。
3. 把前后端旧版本、候选位置和原源码状态写入并同步 `app-pending`。先在 Nginx 临时锁定目标应用的外部路由为 503，再只停止目标后端，然后使用既有 SQLite 在线备份接口、Stoka 一致性 `pg_dump`、或 Richer 数据库与附件备份流程，生成只包含目标应用的备份清单。
4. systemd 服务只替换目标单元的 `WorkingDirectory`，指向独立、不可变的候选 release，保留原环境、权限和服务策略。容器只运行 `up -d --no-deps --no-build app`，不重启 PostgreSQL 或其他应用、不切换全局 `current`。维护期间仅改目标 App 的 Nginx location，其他应用和非 Trada 路由保持原配置；结束时恢复原配置。
5. 后端直连健康和运行身份通过后再替换选中前端，核验本机静态字节与版本。原子提交源码组合后解除目标路由的维护门禁，再核验公网静态字节及受保护 API 的匿名 401，最后同步移除 journal。launcher 再经独立 SSH 回读后端版本及实际运行身份，并从公网核对页面和授权门禁。
6. 解除门禁前失败按整批恢复原静态文件、systemd 单元/旧镜像和源码状态，验证旧进程及健康后才恢复路由、清除 journal。准备解除门禁时先持久化提交标记；此后失败保留新版本及 journal，要求核对并完成发布，不再自动回退代码，防止对外开放后的新写入遇到旧逻辑。回滚不覆盖业务数据库。每个应用的当前及上一后端根保留，清理只针对具有本发布器所有权标记且已无引用的成功发布；失败证据和业务备份不自动删除。

此模式会在备份和后端切换期间造成目标 API 短暂不可用，不承诺零停机。与前端静态模式一样，多应用/前后端切换有先后次序；候选必须遵守已登录客户端与应用接口的兼容要求。

## 前端模式执行内容

1. 确认完整 SHA，校验归档内发布工具字节，生成不含源码正文的 Git tree 清单 `.trada-source.json`；使用原有 SSH 传输和部署锁。
2. 核对运行中完整发布的身份、部分发布叠加状态、各个静态目录边界、Nginx 配置，以及所有目标 App 旧版本的公网文件哈希。Stoka 静态根尚未建立时回退完整发布。
3. 在隔离候选目录执行一次按 workspace 限定的 `npm ci`，只安装目标前端、共享 UI、contracts/shared 及需要的 FormDesk domain 依赖，显式保留构建用 devDependencies，排除根工作区及无关后端。`--prefer-offline` 优先复用 npm 下载缓存，缓存缺失仍正常下载并由 lockfile 校验；不复用旧 `node_modules`，不缓存测试结果或构建产物。构建必要共享依赖、执行架构/目录边界检查，共享 UI 只构建一次，再按资源容量构建独立前端。
4. 全部候选产物构建、暂存和校验通过后，写入包含整批目录的恢复 journal。逐个将旧目录保留为同目录下带 release ID 的回滚副本，再替换目标目录。
5. 通过正常 TLS 核对整批 HTML、发布身份、全部产出文件哈希和匿名 API 的 401，文件检查允许短暂重试但绝不接受旧字节；全部成功后一次原子记录源码叠加状态。本地 launcher 再逐个独立检查目标页面、API 与完整提交号。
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
node "$candidate_root/scripts/ops/frontend-release-artifacts.mjs" inspect-app-pending "$deploy_root"
```

`candidate_root` 和 `deploy_root` 从本次 journal/私有部署目录确认。只读输出包含持久化的 `committed` 标记及 Nginx 恢复文件位置、各后端的旧/候选身份匹配状态、前端旧/候选字节匹配状态及恢复证据路径，服务停止时匹配为 false；这不是恢复成功证明。

恢复由原发布授权覆盖。先检查 `rollbackRoot/app-committed`：存在表示版本已提交、可能已对外服务，应验证并完成新版本及 Nginx 恢复，不得自动退回旧代码。无提交标记时，对 journal 中的整批目标恢复旧 systemd 单元（`rollbackRoot/APP.service`）或 `expectedBackends` 的旧镜像及 compose 源码根，只启动目标 app；恢复前端旧目录，逐一核对 `frontend-previous-APP.json`。然后使用 `backend-verify` 检查旧后端记录、核验健康/公网受保护 API及旧静态资源，最后通过 `restore-state` 恢复 `app-source.previous.json`（首次没有旧 overlay 时删除源码状态），使用 `install-nginx-config.sh` 恢复 `rollbackRoot/app-nginx.conf` 并验证公网，再同步删除 `app-pending`。维护配置和原配置均保存在同一证据目录。原单元/目录/镜像缺失、任何身份或哈希不符时保留全部证据并停止；不得直接还原业务数据库或继续候选迁移。

## 前端模式硬中断恢复

SIGKILL 或主机掉电无法运行进程内回滚。发布器会在改名前写入并同步 `frontend-pending`，内容是整批 App 的在线目录、旧目录、回滚证据目录和状态文件路径（schemaVersion 2）。所有后续模式都拒绝越过这个标记。

先在服务器持有原来的 `deploy.lock`，确认没有仍在运行的发布进程。用当前完整 release 中的工具只读检查（`deploy_root` 从服务器信息目录解析，不在文档中硬编码）：

```bash
node "$deploy_root/current/scripts/ops/frontend-release-artifacts.mjs" inspect-pending "$deploy_root"
```

输出的 `surfaces` 会逐个判断在线目录是否匹配旧/候选文件清单，以及回滚目录是否匹配旧清单；只读检查也支持第一阶段 schemaVersion 1 的单 App journal。若文件路径、清单或任何状态无法确认，保留标记和全部目录，停止写入并检查原因。不要仅为解除阻塞而删除标记。

恢复到上一个已确认版本时，维护者按该次 journal 的精确路径执行：

1. 对 journal 的每个 surface，确认 `backupMatchesPrevious=true`，或在线树本身已经 `liveMatchesPrevious=true`。恢复整批，不能只恢复报错 App；不启动业务数据库或修改其它服务。
2. 若要恢复目录，先保留候选在线树作为失败证据，按相反切换顺序将每个需要恢复的旧目录移回原位置；移除发布器自身的 `.trada-frontend-backup` 标记，用 `compare <在线目录> <rollbackRoot/frontend-previous-APP.json>` 校验完整旧文件清单（旧 schemaVersion 1 无 APP 后缀）。
3. 若存在 `frontend-source.previous.json`，用 helper 的 `restore-state <状态路径> <旧状态文件>` 原子恢复；否则用 `restore-state <状态路径>` 清除首次部分发布产生的状态。
4. 对整批旧在线 `release-metadata.json` 的 App/SHA 分别执行 helper 的 `public <在线目录> <公网origin> <app> <旧SHA>`，再逐个检查匿名 API 401（Stoka 为 `/api/me`，Expenses 为 `/api/rules/state`，PassAuth 为 `/api/passauth/accounts`，其它 App 为 `/api/bootstrap`；均使用对应 `/trada/<app>` 前缀。PassAuth 的 `/api/auth/me` 在匿名时返回 200，不用于 401 探针）。只有静态与源码状态都恢复、实际公网验证通过，才删除 journal 指定的 `frontend-pending` 并释放锁。

这些恢复写入使用原部署授权范围内的回滚权限；没有有效发布/恢复授权时，只做检查。不得把 `.frontend-previous-*` 当作业务数据库备份，或在一次后续完整发布后随意恢复旧的部分前端。

## Stoka 旧库存模型的一次性退役发布

0051/0052 删除已确认退役的库存字段、参数和导入表，因此不能使用普通的向前兼容迁移回滚。完整发布对这一固定迁移组合提供专用路径：校验上一版本截至 0050 的全部迁移字节未变、两条候选迁移的固定 SHA-256 且没有额外迁移，同时继续执行 SQLite 原有结构门禁。它不允许任意 SQL、不提供跳过门禁的开关，后续发布仍使用普通迁移规则。

专用路径先开启 Trada 维护、停止 Stoka 写入服务并核对数据库连接，再创建停写后的完整数据库备份及校验收据。常规完整发布的较早备份仍保留，但不得用它替代这份停写快照。持久化的 `stoka-retirement-pending.json` 记录候选、旧版本、恢复目录及阶段，任何模式都不得越过未完成标记。

在重新开放流量之前失败，发布器先停止候选 Stoka，恢复并验证数据库的旧结构、迁移记录和原始数据，成功后才启动旧代码及解除维护。恢复失败必须保留维护、备份和 journal，不能继续启动旧代码或仅删除标记解锁。准备开放流量前先耐久记录 `trafficMayOpen=true`；此后可能已有新业务写入，失败时保留候选版本和恢复证据，不再自动恢复旧数据库或旧代码。

硬中断后先取得同一部署锁并确认旧发布进程已结束，使用候选工具只读检查：

```bash
node "$candidate_root/scripts/ops/stoka-retirement-release.mjs" inspect "$deploy_root/stoka-retirement-pending.json"
```

恢复须依据 journal、备份校验收据和实际服务状态执行。`trafficMayOpen=true` 时只核对并完成候选发布；不能用停写前的旧快照覆盖可能已经发生的新写入。未知阶段、文件或哈希不符时保持维护，禁止猜测恢复。

例外 owner 为 Trada 发布维护者；退出条件为所有受管生产环境完成 0052，且相关失败发布的恢复证据已核对关闭。届时可删除此组合的准入分支，既有迁移文件和必要备份仍按审计规则保留。

## Folio 目录 v2 一次性联合切换

本次旧版非空 Folio 库与新目录字段不兼容，完整发布只接受已核定的独立切换标记。先在服务器保留原 Nginx 文件的私有字节副本，对 Folio、FormDesk、Stoka、Richer 使用 `create-app-maintenance-nginx.mjs` 生成并安装应用路由 503 门，验证四个 App 的页面与写入路由为 503、非 Trada 路由不变；停止 `trada-folio`，确认后台同步已退出。使用 Node SQLite 在线备份制作**独立、私有、不可覆盖**的 v1 Folio 库，并校验 `quick_check`、107 条资料、118 条来源映射、105 份投影基线、195 个字段绑定及 5 条历史关系。正式发布内随后创建的备份已经是 v2，不能代替这份 v1 恢复证据。切换保护不能预先占用正式发布使用的 `deploy.lock`，该锁由正式远端控制器取得后核验标记。

飞书脚本完整读回后，将两条新集团的真实 `record_id` 填入最终 `catalog-v2-plan.json` 的 `newGroups[].externalId`；用该计划显式迁移线上 Folio 库并更新私有字段配置、来源受管配置。完成投影 preflight 后，把**最终已提交 HEAD** 的 `folio-catalog-v2-release.mjs` 与相邻 `create-app-maintenance-nginx.mjs` 按原字节暂存到服务器私有目录，校验两者与提交归档的 SHA-256 一致，再从暂存目录创建标记。暂存工具不代替正式发布入口的源码归档与字节门禁：

```bash
sudo node <已校验的私有暂存目录>/folio-catalog-v2-release.mjs prepare \
  <私有切换清单.json> <部署目录>/.trada-deploy <线上Nginx站点文件> <线上Folio数据库>
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
```

清单只接受 `candidateSha`（完整 40 位提交）、`v1Backup`、`beforeConfig`、`nginxBefore`、`plan`、`feishuReceipt`、`folioFeishuConfig`（实际安装的 0600 飞书字段配置）与 `afterConfigs`。后者至少两项，写成 `{ "path": "/absolute/config.json", "kind": "private" }`；仅 root 持有、不含凭据的受管来源 ID 映射可写 `"kind": "id-mapping"` 并保持现有 0644，仍按字节摘要锁定，禁止可写给组或其他用户。工具要求实际飞书配置摘要与脚本读回收据一致，再校验目录 v1/v2 身份、计划与飞书新集团 ID、四 App 维护配置字节及旧 Folio 已停用，以 0600 保存持久标记。正式入口归档校验该工具；远端持有 `deploy.lock` 后再次核验标记和候选 SHA，才允许已停用的旧 Folio 跳过通常的活动服务基线。预置维护门被正式完整发布的 Trada 维护门接管。部署成功时仅提交候选版本，四 App 仍返回 503，输出 `TRADA_FOLIO_V2_MAINTENANCE_PENDING <SHA>`；这不是公网 200 验收完成。失败时保留维护门、停止旧 Folio，并保留候选与回滚证据；不得只恢复旧代码来读取 v2 库或新飞书字段。

在维护下独立逐 ID 核对原 107 条、新 2 集团、118 映射、315 绑定及 5 条历史关系，验证飞书读回、来源投影、同步与实际运行版本。将结果写入权限 0600 的独立核验收据，字段为 `candidateSha`、`oldRecordIdsVerified:107`、`newGroupIdsVerified:2`、`sourceMappingsVerified:118`、`fieldBindingsVerified:315`、`historicalMembershipsVerified:5`、`feishuReadbackVerified:true`、`sourceProjectionVerified:true`、`syncVerified:true`、`runningIdentityVerified:true`、`publicOrigin`（HTTPS 源站）。完成动作再次核验当前版本、文件摘要、v2 库和维护门，在同一部署锁下安装最终 Nginx 并探测四 App 的 200 与 Folio 匿名 API 的 401；探测失败恢复 503 门并保留标记：

```bash
sudo node <当前发布目录>/trada/tooling/scripts/ops/folio-catalog-v2-release.mjs complete \
  <部署目录>/.trada-deploy <完整候选SHA> <线上Nginx站点文件> <私有核验收据.json>
```

完成标记与独立 v1 备份、旧配置、飞书执行 journal、切换回滚目录均保留供审计和必要时人工整体恢复。任何不确定的飞书写入先按记录/字段 ID 对账，不能整体重跑；整体回退必须把 v1 库、旧字段配置和飞书结构共同恢复，并在核验后才恢复旧 Folio 与流量。

## Folio SKU 包装字段 v3 联合切换

v3 沿用上述 `folio-catalog-v2-release.mjs` 的 `prepare`、正式完整部署和 `complete` 命令，以及 `folio-v2-pending.json` 文件名与四 App 503 维护门；标记内容的 `kind` 为 `folio-sku-v3`，由计划的 `catalogVersion:3` 决定。清单字段保持不变，其中历史命名的 `v1Backup` 此次指**停写后、飞书改动前**独立制作的 v2 在线备份。不得以正式发布中已是 v3 的数据库备份替代它。

先封闭四 App、停 Folio 与同步并核对已停用，再备份 v2 数据库。逐条核定计划的 8 条 SKU、101 条其他资料、118 条来源映射、105 份投影基线及 315 个绑定；执行飞书字段与八条 SKU 记录改动并逐条读回。`feishuReceipt` 必须含计划 JSON 的 SHA-256、`verified:true`、八条 `{recordId,externalId,fields}` 读回及 `configSha256`，字段逐项等于计划的 `baselineFields`，配置摘要等于已安装的 Folio 飞书配置。显式迁移 SQLite 后用最终候选提交的工具创建标记；它逐条核对 v2 备份的记录版本、字段摘要、同步基线和来源投影摘要，以及 v3 库应有的版本递增、字段、同步基线、投影绑定，保留全部 109 条原记录 ID 与类别、8 条 SKU、118 映射、105 份基线、315 个绑定、5 条历史关系、8 份旧 SKU 和 105 份旧投影快照，并核对 v3 迁移标记与计划哈希。创建后仍从上述正式发布入口部署，部署成功仅保持维护门，不代表业务恢复。

独立核验收据沿用 v2 字段，v3 的 `oldRecordIdsVerified` 为 109、`newGroupIdsVerified` 为 0，并增加 `skuRecordsVerified:8`；其余字段与上述 v2 核验收据一致。`complete` 再确认运行版本、配置、库、维护门和收据，通过公网四 App 页面 200 与 Folio 匿名 API 401 探针后才解除 503。探针或安装失败恢复维护门并保留待切换标记；每次完成尝试另存不可覆盖的门禁与 Nginx 备份证据，可核对后重试。整体回退须同时处理 v2 数据库、旧飞书字段与记录、旧配置和旧服务，不得只换回代码。

## 本地验收

```bash
npm run test:ops:frontend
npm run test:ops:app
node --test trada/tooling/scripts/ops/stoka-retirement-release.test.mjs
# 已有本地 node:24-slim、postgres:16 与可用 Docker 时，运行真实目标容器切换：
TRADA_RUN_APP_CONTAINER_TEST=1 node --test trada/tooling/scripts/ops/app-release-containers.test.mjs
# 已有本地 nginx:1.27-alpine 时，验证目标维护、其他路由可用和恢复：
TRADA_RUN_APP_NGINX_TEST=1 node --test trada/tooling/scripts/ops/app-release-maintenance.test.mjs
node --test --test-name-pattern='launcher|confirmation' trada/tooling/scripts/ops/deploy-production.test.mjs
npm run verify:architecture
# Docker 已运行且本地已有 node:24-slim 时，验证真实只读父目录挂载：
TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1 node --test docs/ops/stoka-static-bindmount.test.mjs
```

fixture 在系统临时目录构造合成静态文件、版本清单和命令替身，执行真实 controller/planner/artifact helper；不连接服务器、不启动业务数据库。覆盖范围包括连续发布、路径/身份校验、失败和信号回滚、源码状态恢复与独立 launcher 检查。fixture 结束自动清理，不留示例账号或业务数据。Docker 验收使用任务独占容器和随机本机端口，验证 A→B→A 静态切换时容器 ID/PID 不变、只读挂载拒绝写入，结束后清理容器和样例。默认不启用 Docker 用例时明确 skip，显式启用后 Docker 或本地镜像不可用即失败，不自动拉取镜像。此发布工具改造不更改业务 API、页面或数据库规则；本地业务 App 无需另建示例数据，使用上述脚本和静态容器验收。自动化检查复用本轮输入未变的通过结果，改动后的工具和 Docker 拓扑须重新验证。

按应用测试同样仅使用系统临时目录、合成 SQLite/备份与命令替身，执行真实 controller、范围/结构/版本 helper，覆盖后端-only、前后端整批、切换/状态提交失败、信号退出与恢复。不会连接生产或真实飞书，也不会创建业务示例账号；这证明本地编排行为，不等于已经生产部署。无受影响的业务本地服务，无需启动七应用或准备业务示例数据。
