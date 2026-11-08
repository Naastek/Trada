# Trada 旧功能与架构退役实施记录

## 本轮范围与状态

用户已将原任务的只读核查更新为正式退役授权，并明确 Fapiao 完全删除。本记录取代前一份核查报告中“本轮不实施、Fapiao 专属拒绝路由继续保留”的建议；其他候选仍按实际依赖筛选。本轮已经修改源码与规范，不停留在候选清单。

本轮清理 Fapiao 专属发布配置、服务探测、路由配置与过时文档。应用工作区、manifest 和运行应用列表中本来已没有 Fapiao，未伪造再次删除应用目录的成果。其他 App 的发票、报销、财务和附件业务没有删除。

源码通过本会话分支交付，尚未合入 main，也未安装到生产。本轮没有生产写入。生产读取确认仍运行原发布；本轮末提交产生后，需按下面的依赖关系合入、重新制定发布计划。不能把源码清理完成说成服务器全部生效。

## 分工边界

- 本任务：Fapiao 应用入口、发布 controller/launcher、专属 fixture、Nginx 模板和规范清理。
- 文件清理任务：已列出的五个服务器纯静态目录及重复审计文件；本任务不重复删除或统计。
- 备份任务（LGYDGeWZJBt7usJzvH2qn）：Expenses/Fapiao 备份内容规则，以及 `delete-auth-user*.mjs` 整组，包含 cli、checkpoint、label-calculator、helper 和测试。本任务未编辑该组，已向 Chief 通知发布参数变化需要同步。
- Expenses 现行业务附件原件保持；其备份副本规则由独立任务处理。本任务不改共享备份生产器、保留工具或 release-coverage hash。
- Cogentia 不在本项目实施范围内。

## 已删除与修复

### Fapiao 专属发布协议

`trada/tooling/scripts/ops/deploy-production.sh` 删除 `TRADA_FAPIAORULE_WEB_ROOT`、`TRADA_FAPIAORULE_SQLITE_PATH`、`TRADA_FAPIAORULE_STORAGE_DIR` 的读取、默认上传目录、可选路径校验及参数传输。

`deploy-production-remote.sh` 从 39 参数改为 36 参数。删除原第 23、24、25 项，其后每项前移三位：

| 当前位置（从 1 开始） | 内容 |
| --- | --- |
| 1–22 | 原有部署路径、账号、Seal、Expenses 参数，顺序不变 |
| 23–26 | Richer web、env、storage、backup |
| 27–28 | Calculator web、SQLite |
| 29–30 | Folio web、SQLite |
| 31 | 完整确认提交号 |
| 32 | Stoka 静态父目录 |
| 33 | Buttercheck web |
| 34–35 | Label web、SQLite |
| 36 | Buttercheck SQLite |

同时删除 `assert_fapiaorule_retired`、旧服务 is-active 检查和四个专属边缘/公网探测。发布器不再打开、备份、恢复、注册或检查该旧应用。独占的旧安装/sidecar/服务/路由暴露发布测试随旧实现成套删除；保留当前 App 的备份失败、部署中断、锁、静态切换及回滚测试。

`deploy-production-fixtures.mjs`、`deploy-production-remote-fixtures.mjs` 删除专属路径、旧服务、fixture 开关及快照字段，参数数组同步为 36。`deploy-production-transport.test.mjs` 对齐新下标。

备份任务负责的 `delete-auth-user.deployment.test.mjs` 仍需按此协议更新其传输数组、下标及旧场景，不得用尚未包含本轮变化的旧远端提交对齐。launcher/controller/fixture 必须同版本交付，不能只替换其中一个脚本。

### Fapiao 路由与配置

`docs/ops/nginx-trada-dual-app.conf` 删除两种旧应用前缀的 11 个专属拒绝 location，不留下专用代理、别名、静态根或重定向。用普通 `location /trada/ { return 404; }` 接住所有未注册工作区路径；`location = /trada/` 的选择器及其他 App 的具体路由继续存在。未知路径不会作为 Expenses 的别名。

既有 Nginx 配置保护器原来拒绝删除任何 location，直接使用新模板会在安装时失败。因此修复 `verify-preserved-nginx-locations.mjs` 的既有受控更新路径：只有直接属于现有 Trada server、内容仅为 `return 404`、且同一候选 server 有统一 `/trada/` 404 接收的旧 Trada 叶子拒绝路由可以撤下。带代理、其他指令、嵌套结构、其他项目路径或无统一接收的删除继续拒绝。未新增 CLI 开关、发布步骤或门禁；替代现有无法撤下旧拒绝入口的限制。

对应回归验证移除、缺少兜底、活跃 handler、附带指令、其他项目路径及默认严格模式。现有非 Trada 配置、父 server、指令顺序及共享项目保护测试保留。维护门测试中一处旧期望仍封锁 Folio 内部消费者通道，已对齐现有生成器的 ACL 通道豁免；没有更改维护门生成逻辑或放宽 ACL。

### 规范与旧架构操作指引

删除已经被 primary 替代的 `docs/product/master-data-center/FOLIO_READ_MODEL_CONTRACT.md` 和 `docs/runbooks/folio-read-model-cutover.md`，修复 Folio 前后端 README、专题索引及 runtime 契约引用，改指正式资料与恢复文档。避免继续按“飞书录入、Folio 只读采集、尚未上线”的旧方向操作。

更新 AGENTS、项目 README、架构和发布文档，去掉维护 Fapiao 专属参数/路由/检测的现行要求。删除 manifest 测试中针对该旧应用字符串的专属断言；保留 manifest 类型、身份、生命周期和运行范围测试。维护门未知应用测试改用普通未知名称。

历史核查报告作为本任务输入保留，其中的文件名和过去判断是历史证据，不再作为当前操作规范。

## 生产前提重新核实

本轮执行只读 `npm run deploy:status` 和 `npm run deploy:plan`。生产发布为 `0c5ca24dddb21381e8388d44d05a493f4a27d8af`，Folio 台账 active，维护门与发布锁占用均为零。另读取真实 Folio 进程白名单环境字段，仍为 primary。

只读核对以下旧专属路径均不存在，`systemctl show fapiaorule.service --property=LoadState --value` 为 `not-found`：

- `/var/www/fapiaorule`
- `/var/lib/fapiaorule/fapiaorule.sqlite` 及 `-wal`、`-shm`、`-journal`
- `/var/lib/fapiaorule/uploads`
- `/etc/systemd/system/fapiaorule.service`
- `/opt/trada/backend/apps/fapiaorule`、`/opt/trada/frontend/apps/fapiaorule`

这支持撤下常规发布中的旧服务/库防复活检查，但不是其他任务的五个静态目录或备份清理证明，也不意味着发布归档里的历史副本被删除。

本轮 plan 明确因工作区未提交而 blocked；其当时 `scope: noop` 只描述已提交基点差异，不能代表本轮尚未提交的工具和 Nginx 改动无需发布。没有绕过阻断，也没有执行旧基点的发布命令。

## 保留的现行能力与原因

| 保留部分 | 核实后的原因 |
| --- | --- |
| Folio primary 保存、飞书备份、自动消费者及共同字段投影 | 当前实际运行链路，不能随旧飞书 writer 名称清理 |
| Folio 许可、台账、屏障、read-model 命名的控制器和恢复模块 | primary 直接引用；首次切换与失败恢复代码交织，不能整组删除 |
| legacy/read-model 兼容运行模块 | 仍由显式装配及默认模式、测试引用；本轮只证明生产 primary，未证明所有兼容环境和未决旧事件已消失；去掉它们会改变现有逻辑 |
| 目录/SKU 一次性迁移工具 | 本轮没有取得所有适用环境完成回执；不能把 primary ready 当作两个独立迁移已结束 |
| 手工旧资料关联、来源映射、历史快照 | 自动接入不替代存量身份核对；当前调用仍存在，删除会影响历史文字和权限 |
| Seal/Expenses 旧实例 reader、凭据谱系、事件回调 | 当前历史审批读取、重试仍有真实调用；未证明全部实例迁移 |
| `@trada/ui` foundation 兼容入口和 App 业务组件 | 仍有直接消费者；未被等价替代的布局不能删 |

本轮未实施数据迁移、删除历史表、改写权限或取消业务能力。上述保留是基于当前调用和证据缺口，不是把已获授权的 Fapiao 删除重新交用户决定。

## 验证与交付衔接

已完成以下验证；测试使用隔离临时目录和模拟部署环境，没有启动生产/本地业务服务，没有读取业务正文或输出凭据。

- Nginx 路由模板：30 项通过，包含现行 App 的 API、静态资源、安全头及未知路径拒绝。
- Nginx 安装保护及两种维护门：33 项通过，包含新增的旧拒绝叶子移除与共享配置保护回归。
- 发布传输测试：初次运行其余 27 项通过，一项旧下标断言失败；同步新下标后，该项单独复跑通过。未为此重复运行其他已通过场景。
- 共享 manifest：6 项通过。
- launcher/controller 的 bash 语法、变更的 fixture/保护器 JavaScript 语法、Markdown 相对链接、git diff --check：通过。
- 发布提交与失败回滚：29 项全部通过，覆盖正常提交、早期/晚期失败、切换中断、现行服务恢复、锁释放及工具独立发布。

合入准备范围为本会话分支的工具、Nginx 与文档改动；主线未合入。需由 Chief 协调备份任务的参数测试改动，再以已提交的最终组合重新运行 deploy:status/deploy:plan，按实际计划执行工具安装与 Nginx 切换。生产现有 Folio journal、维护门、锁及恢复现场不清理。本轮没有声称生产模板已切换。

提交推送后以干净工作区重跑 plan：范围为 full，原因 unknown-path-changed，发布身份有效，无阻断；建议受 Folio 许可控制的 `--folio-read-model` 发布入口，要求全部 Trada App 短暂维护。这个历史参数名不代表把生产改回采集模式，仍须由控制器核验现有 primary 台账。本轮按已确定的“合入准备后交 Chief 协调”终点停在已推送源码，未执行该全量生产发布；需先与备份任务组合，不能将这里记录的单分支命令直接当作最终组合的发布计划。
