# 按范围发布与中断恢复

本页定义 Trada 现有正式发布入口的自动分流。提交、push、生产部署各自需要授权；改变验证脚本或部署脚本不等于已上线。服务器地址、目录和凭据仍只从仓库外服务器信息目录读取。

## 使用方式

```bash
npm run verify:affected -- --dry-run
# 检查实际变更范围后执行对应验证；已提交的改动要显式传入真实 --base。
npm run verify:affected -- --base <本次变更基线提交>

# 仅在得到生产发布授权后执行：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
# 私有运行配置变化、需要重启服务或主动选择完整发布时：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
```

`--full` 只扩大范围；不存在跳过门禁的参数。源码、环境、依赖等输入未变且已通过的本轮验证可以复用；当前未实现跨环境的测试结果缓存。验证入口显示每条命令和总耗时，部署 controller 在阶段切换和退出时显示耗时。使用这些实测数据评估收益，不把 fixture 耗时当作生产发布速度。

## 模式选择

| 条件 | 模式 |
| --- | --- |
| FormDesk、Stoka、Seal、Expenses、Richer、Calculator 中一个或多个 App 的 manifest 前端 sourceRoots 发生变化，可附带普通 Markdown 文档 | 批量前端 |
| 共享 UI 的 `frontend/packages/ui/src/**` 源码变化，可同时包含业务前端变化；但 `styles/typography.css` 与 `styles/fonts/**` 除外 | 七个前端（含 PassAuth） |
| 共享排版定义 `frontend/packages/ui/src/styles/typography.css` 或其 `styles/fonts/**` 字体资源变化 | 完整 |
| PassAuth 自有源码、其它共享包、UI package/config/test、后端、迁移、根依赖、构建配置、运维文件、符号链接或未知路径变化 | 完整 |
| 生产源码基线缺失、损坏或前端叠加状态无法证明一致 | 完整 |
| 本地 Nginx 模板变化或显式 `--full` | 完整 |
| 实际在线 Nginx 与已记录的模板不一致 | 快速路径拒绝，核对漂移后选择完整发布 |
| 上次前端切换留下 `frontend-pending` | 拒绝继续，先恢复 |

Stoka 继续通过原后端容器和 Nginx 路由提供静态文件，但文件来自只读挂载的宿主机目录，更新文件无需重启容器。PassAuth 仅在共享 UI 源码更新时随批次重建，其自有源码变化仍完整发布。应用切换器是独立静态模板；构建时会复制共享排版样式与字体，但前端快速发布不会替换它，所以这些排版源文件必须走完整发布。前端 sourceRoots 以 manifest 为准；App 根目录配置、`index.html`、`public` 等未声明为 sourceRoots 的路径仍保守完整发布。纯文档或无源码差异也不会被当成一次前端更新；无需上线时不要调用部署命令。

首次发布这套改造必然走完整模式。先在仓库外私有部署配置中设置绝对路径 `TRADA_STOKA_STATIC_PARENT`，其父目录必须已存在，目标应为专用、空的目录或尚未创建的路径，不能与其它静态目录、业务数据或项目资源重叠。发布器创建 `.trada-stoka-static` 所有权标记，非空且无有效标记的目录会被拒绝。`live` 子目录保存当前静态文件，稳定父目录只读挂入容器 `/app/frontend-static`，容器读取 `/app/frontend-static/live`；不要直接绑定会被更名的 `live` 子目录。Compose 使用 long syntax 和 `create_host_path:false`，避免配置错误时自动创建任意路径。

首次完整发布会记录 `.trada-static-topology.json`；后续修改静态父目录参数会被拒绝，须另行受控迁移，不能借发布命令隐式迁移。完整发布保留旧镜像和旧静态树，既支持首次从内置静态文件迁移失败的回滚，也支持之后已挂载容器的回滚。后续按**已上线源码组合到候选完整提交**比较全部路径及删除项，既不只看最后一个 commit，也不使用本地未提交 diff 代替生产基线。部分发布后再次发布另一个 App，仍检查所有此前部分发布 App 的实际静态版本与文件哈希，漂移时回退完整模式。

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
- `.trada-deploy/frontend-source.json` 记录最新源码组合、完整发布锚点、各个已部分发布 App 的实际构建 SHA/文件哈希和回滚位置。完整发布成功会清除该叠加状态；相同 SHA 的新完整发布实例也会使旧锚点失效。
- PassAuth 随共享 UI 发布时，登录页和账号中心更新到新静态版本；独立应用切换器仍属于上次完整发布。完整发布后遗留的静态回滚目录不代表当前可恢复的组合；以后该 App 成功部分发布时会有界清理旧标记副本。完整发布回滚继续使用原有完整 release 机制。
- `TRADA_DEPLOY_RESULT` 是 controller 的最终机器结果，launcher 只接受唯一且与确认 SHA 一致的结果。SSH 断线或缺失结果不等于服务器没有提交，重试前应先回读实际版本。

## 硬中断后的恢复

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

## 本地验收

```bash
npm run test:ops:frontend
node --test --test-name-pattern='launcher|confirmation' scripts/ops/deploy-production.test.mjs
npm run verify:architecture
# Docker 已运行且本地已有 node:24-slim 时，验证真实只读父目录挂载：
TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1 node --test docs/ops/stoka-static-bindmount.test.mjs
```

fixture 在系统临时目录构造合成静态文件、版本清单和命令替身，执行真实 controller/planner/artifact helper；不连接服务器、不启动业务数据库。覆盖范围包括连续发布、路径/身份校验、失败和信号回滚、源码状态恢复与独立 launcher 检查。fixture 结束自动清理，不留示例账号或业务数据。Docker 验收使用任务独占容器和随机本机端口，验证 A→B→A 静态切换时容器 ID/PID 不变、只读挂载拒绝写入，结束后清理容器和样例。默认不启用 Docker 用例时明确 skip，显式启用后 Docker 或本地镜像不可用即失败，不自动拉取镜像。此发布工具改造不更改业务 API、页面或数据库规则；本地业务 App 无需另建示例数据，使用上述脚本和静态容器验收。自动化检查复用本轮输入未变的通过结果，改动后的工具和 Docker 拓扑须重新验证。
