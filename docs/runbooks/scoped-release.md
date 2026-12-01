# 按范围发布与中断恢复

本页定义 Trada 正式发布入口的自动分流与中断恢复流程。授权与提交约定见 [AGENTS](../../AGENTS.md#git--提交约定)；服务器地址、目录和凭据只从仓库外服务器信息目录读取。

## 使用方式

```bash
node trada/tooling/scripts/verify.mjs --base HEAD~1 --json
npm run verify:affected -- --base <本次变更基线提交>

# 获得生产发布授权后执行：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)"
# 仅更新单个应用（无法满足时拒绝扩大）：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --app expenses
# 私有运行配置变化或主动选择完整发布：
npm run deploy:production -- --confirm-production-head "$(git rev-parse HEAD)" --full
```

`--full`、`--app` 和 `--tools-only` 互斥。所有模式均执行[维护与备份覆盖门禁](../runbooks/backup-maintenance.md)：本地核对 manifest 与覆盖声明，远端在模式分流前核对已安装维护工具；新增持久化范围须有实际备份与恢复验收。

## 发布前空间与任务归属

读取仓库外服务器信息目录，核对当前提交、已有发布进程、锁、pending 标记与线上组合；断连重试前先执行对应恢复检查，不在另一环境重复启动发布。

在目标主机上用 `df -h`、`df -i`、`du -sh <目录>`（容器发布另查 `docker system df`）核对磁盘与 inode，确保可同时容纳候选源码、依赖、构建产物、目标备份与回滚副本。空间不足时停在切换前，按[备份维护与保留](../runbooks/backup-maintenance.md)核查归属和保留策略，不自动删除业务备份、未终结恢复记录或其他项目资源，不执行全局 prune。

## 模式选择

| 条件 | 模式 |
| --- | --- |
| manifest 中一个或多个 `runtimeEnabled` App 的前端 sourceRoots 变化（可附带文档或测试） | `frontend` |
| 共享 UI 的 `trada/design-system/src/**`（叶子模块如 `table`、`deletionNotices`、`evidence`、`pendingCount`、`radio`、`syncStatus`、`dynamicSummary`、`workspaceTabs`、`sessionDataCache`、`chunkPreload` 仅路由到实际消费端，其余共享 UI 路由到全部前端）、纯前端共享模块（`trada/foundation/shared/src/{browserTransport,browserPreview,releaseVersions,navigationState}.ts` 及其伴随 `dist/*.{js,d.ts}`）、纯类型契约文件（`trada/foundation/contracts/src/{platform,passauth,formdesk,stoka}.ts`） | `frontend`、`noop`（仅类型契约且无运行时消费端时），或随同批业务改动进入 `app`（排版 selector、字体资源、孤立 `dist` 变更除外） |
| 支持按应用发布的业务 App 普通后端源码及无表结构/无 PassAuth 后端影响的共享后端库（`packages/formdesk-domain/src/**`、`packages/document-text/src/**`、`packages/trada-core-db/src/{contractEditor,contracts,folioFields,pacta}.ts` 按实际消费子应用路由、`packages/feishu-identity/src/client.ts`、`trada/foundation/backend-kit/src/{capabilityPermissions,httpError,passauthRequest}.ts`） | `app` |
| 应用本地 Vite / TypeScript 配置 | 对应应用的 `frontend` / `app` |
| 仅发布工具或其受控 wrapper/测试变化 | `tooling`（显式 `--tools-only`） |
| 工具与可局部发布的业务源码混合 | 先安装独立工具 overlay，再按实际业务范围执行 `frontend` / `app` |
| PassAuth 后端及被 PassAuth 运行时消费的共享模块（如 `app-manifest.json`、`moduleAccess.ts`、`runtimeTopology.ts`、`internalToken.ts`、`sqlite.ts`、`feishu-identity/src/{store,types,migration}.ts`、`feishu-ingress`）、孤立 `dist`、根依赖、根构建配置、selector 字体、未知路径 | `full` |
| 迁移 / seed（含 `packages/trada-core-db` 的 schema、迁移实现模块 `src/{schema,migration,sequences,richerContractSimplification,formdeskConsolidation,signingAssets}.ts` 与 `scripts/*.mjs`） | `full` + 一次人工确认 |
| Nginx、符号链接、基线或叠加状态漂移 | `blocked`，先处理资源或恢复问题 |
| 显式 `--full` | 完整发布 |
| 上次切换留下 `frontend-pending`、`app-pending` 或 `stoka-retirement-pending.json` | 拒绝所有发布模式，先恢复 |

Folio 持久保护记录校验通过且处于 `active` 时，纯前端和其他应用的局部发布继续沿用原保护记录；Folio 后端局部发布停服并验证备份后更新绑定，启动后核验就绪探针与实际运行目录。完整发布使用 `--folio-read-model`。

## 普通协调发布与工具叠加

共享运行时、根依赖和构建配置、PassAuth 后端、selector 字体及未知路径由完整安装器协调切换全部服务，验证仍按实际影响执行。获批的 Trada Nginx 路由新增可通过私有发布环境设置 `TRADA_DEPLOY_NGINX_BASELINE` 和 `TRADA_DEPLOY_NGINX_CONFIG` 走完整发布。

`--tools-only` 仅将已验证的发布工具状态叠加到当前完整运行基线，不触碰业务静态文件、数据库、迁移、服务容器或 Nginx。需要回退时，持有同一部署锁执行不可变源码根内的 `tooling-release-state.mjs rollback <deployRoot> <runtimeRoot> <当前工具完整SHA>`。

Stoka 静态拓扑基线需在私有配置中设置专用目录 `TRADA_STOKA_STATIC_PARENT`（发布器写入 `.trada-stoka-static` 标记，`live` 子目录存放当前静态文件，父目录以只读方式挂入容器 `/app/frontend-static`，Compose 使用 `create_host_path:false`）。首次完整发布记录 `.trada-static-topology.json`，后续按**已上线源码组合到候选完整提交**计算变更；部分发布后再次发布其他 App 时校验所有已局部发布 App 的实际静态版本与哈希，漂移时报 `blocked`。

## 迁移与一次人工确认

真实数据库表结构 / DDL、迁移、seed、删除数据、不可逆迁移与权限变更前，说明实际影响并取得一次人工确认，使用 `--confirm-risky-change` 绑定目标候选 SHA（普通业务模块增删与非 DDL SQL 查询无需此确认）：

```bash
npm run deploy:production -- --confirm-production-head <完整SHA> --full --confirm-risky-change
```

迁移发布保持维护窗口、一致备份与失败现场，不自动覆盖已写入的业务数据库；确认参数不绕过并发锁、待恢复状态或备份失败。

## 按应用前后端模式

`app` 模式处理 manifest 中支持维护门禁的业务 App 后端（PassAuth 后端走 `full`）。计划分别输出 `frontendApps` 与 `backendApps`；`--app <app>` 要求整批实际范围恰好为该应用，否则拒绝。首次运行基线、数据库建立或迁移需单独计划。生产 SQLite 使用 Node SQLite 在线备份并验证表身份与清单；ButterCheck 仅内存运行，无持久化数据制品。

执行顺序：

1. 在部署锁内比较线上源码组合，校验目标及已局部发布后端的进程目录/容器镜像、构建哈希、服务单元、私有配置指纹、Nginx 与旧静态资源。
2. 仅安装目标 workspace 及必要依赖，构建变化的前端、后端及 Stoka/Richer 候选镜像。
3. 写入并同步 `app-pending`；在 Nginx 将目标应用入口切为 503，停止目标后端并完成单应用在线备份或一致性 `pg_dump`。
4. systemd 仅替换目标单元的 `WorkingDirectory` 至不可变候选 release；容器执行 `up -d --no-deps --no-build app`，不重启 PostgreSQL 或其他应用。
5. 核验后端直连健康与运行身份后替换目标前端并核验静态字节与版本，原子提交源码组合、解除目标维护门、核验公网页面与匿名 401，移除 journal；launcher 经独立 SSH 复核。
6. 解除门禁前失败按整批恢复旧静态文件、单元/旧镜像和源码状态，不覆盖业务数据库；持久化提交标记后失败保留新版本与 journal，等待核对完成。

## 完整发布的停写备份与启动顺序

完整发布保留维护前全量在线备份。Trada 全局维护门返回 503 后，依次停止 FormDesk、Stoka、Richer、Folio 并确认连接停稳，再新建 `<release-id>-quiesced` 私有备份目录完成停写备份与清单 fsync，两份备份均保留且不覆盖已有目录。

启动顺序相反：先启动并验证 FormDesk 及其他 systemd 消费端，再启动 Richer、Stoka，全部健康后再启动 Folio 和后台同步，最后解除维护门。切换前或健康检查失败时恢复旧 systemd 服务与旧容器，不自动用备份覆盖业务数据库。

## 前端模式执行内容

1. 确认目标完整提交 SHA，在隔离候选目录按 workspace 限定执行 `npm ci`（`--prefer-offline`，保留构建用 devDependencies），构建必要共享依赖与目标前端（CPU ≥ 2 且可用内存 ≥ 5 GiB 时最多并发 2 个 App，否则串行）。
2. 核验线上静态目录无漂移后，将上一版自产哈希分片（`assets/*`，不含未哈希文件与更早一代 N-2 文件，不覆盖新版同名文件）复制到暂存目录，校验 `www-data` 权限与候选清单并写入 `frontend-pending`。
3. 逐个将旧目录保留为带 release ID 的回滚副本并替换目标目录，通过 TLS 核验 HTML、版本身份、全部文件哈希与匿名 401，全部通过后原子更新 `frontend-source.json`（保留 `retainedAssets` 供下轮有界清理）。
4. 每个 App 保留最近一次静态回滚副本，仅在新发布成功后清理更旧的带标记副本。确认成功前失败按逆序恢复旧目录与旧源码状态；不读写业务数据库、不重启服务、不修改 Nginx。

## 版本和证据

- `.trada-deploy/current` 指向最后一次完整服务发布。
- 每个在线 App 的 `release-metadata.json` 记录实际静态构建 SHA。
- 完整 release 内的 `.trada-backends.json` 是不可变后端运行基线。
- `.trada-deploy/frontend-source.json`（schemaVersion 2）记录完整发布锚点及已局部发布前后端的构建 SHA、文件哈希与回滚位置；完整发布成功后清除叠加状态。
- `TRADA_DEPLOY_RESULT` 是 controller 最终机器结果；SSH 断线时重试前先回读实际线上版本。

## 按应用模式硬中断恢复

SIGKILL 或掉电后 `app-pending` 阻止后续发布。先取得 `deploy.lock` 并确认原进程已结束，运行只读检查：

```bash
node "$candidate_root/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" inspect-app-pending "$deploy_root"
```

- 若 `rollbackRoot/app-committed` 存在，表示版本已提交，核验并完成新版本及 Nginx 恢复，不自动退回旧代码。
- 若无提交标记，按 journal 整批恢复旧 systemd 单元（`rollbackRoot/APP.service`）或旧容器镜像，恢复前端旧目录并核对 `frontend-previous-APP.json`，通过 `backend-verify`、健康/公网 401 与旧静态校验后，用 `restore-state` 恢复 `app-source.previous.json`，用 `install-nginx-config.sh` 恢复 `rollbackRoot/app-nginx.conf` 并验证公网，最后移除 `app-pending`。任一校验不符时保留现场并停止，不直接还原业务数据库。

## 前端模式硬中断恢复

SIGKILL 或掉电后 `frontend-pending` 阻止后续发布。取得 `deploy.lock` 并确认无运行中发布进程后，运行只读检查：

```bash
node "$deploy_root/current/trada/tooling/scripts/ops/frontend-release-artifacts.mjs" inspect-pending "$deploy_root"
```

恢复到上一已确认版本：

1. 确认 journal 中每个 surface 的 `backupMatchesPrevious=true` 或 `liveMatchesPrevious=true`，整批恢复。
2. 保留候选在线树作为失败证据，按逆序移回旧目录，移除 `.trada-frontend-backup` 标记并用 `compare <在线目录> <rollbackRoot/frontend-previous-APP.json>` 校验。
3. 用 `restore-state` 恢复 `frontend-source.previous.json`（首次局部发布则清除状态文件）。
4. 逐个执行 `public <在线目录> <公网origin> <app> <旧SHA>` 并核验匿名 API 401（Stoka `/api/me`、Expenses `/api/rules/state`、PassAuth `/api/passauth/accounts`，其余 `/api/bootstrap`，均带 `/trada/<app>` 前缀），全部通过后删除 `frontend-pending` 并释放锁。

## Label 首次生产接入

Label 首次接入使用完整发布计划。预先准备 root 持有、`0600` 的 `/etc/trada/label.env`，配置 `FOLIO_BASE_URL=http://127.0.0.1:8797`、`PLATFORM_AUTH_MODE=required`、`PLATFORM_AUTH_VERIFY_URL=http://127.0.0.1:5176`、`PLATFORM_SESSION_COOKIE_NAME=passauth_session` 及与 Folio 一致的强 `FOLIO_LABEL_TOKEN`。默认独占资源为 `/var/www/label`、`/var/lib/label/label.sqlite`、`/etc/systemd/system/trada-label.service`、`127.0.0.1:8799` 和 `/trada/label/`。首次切换后核验服务、`/api/health`、匿名 `/api/bootstrap` 401、页面 200、私有路径 404 及登录态 Folio 目录读取与模板保存；建立基线后无 schema/启动变化的改动进入按范围发布。

## 完整发布的 PostgreSQL 身份保护

完整发布要求 Stoka、Richer 各有唯一、健康、使用具名数据卷且网络别名为 `postgres` 的 PostgreSQL 容器；存在重复容器或竞争卷时在维护前拒绝继续。应用切换和回滚仅执行 `up -d --no-deps --no-build app`，切换前后数据库容器 ID、镜像、卷、网络、别名与日志配置须保持一致。容器健康检查失败时，将错误码、启动阶段与运行身份写入 `.trada-deploy/diagnostics/<release-id>/<app>.startup.json`（目录 `0700`、文件 `0600`，不写敏感日志或环境变量）。

## 本地验收

```bash
npm run test:ops
# 本地有 node:24-slim、postgres:16 与可用 Docker 时：
TRADA_RUN_APP_CONTAINER_TEST=1 node --test trada/tooling/scripts/ops/app-release-containers.test.mjs
# 本地有 Richer 候选镜像及 postgres:16 时：
TRADA_RUN_FULL_CONTAINER_TEST=1 TRADA_RICHER_TEST_IMAGE=sha256:<本地候选镜像完整ID> \
  node --test trada/tooling/scripts/ops/full-release-containers.test.mjs
# 本地有 nginx:1.27-alpine 时：
TRADA_RUN_APP_NGINX_TEST=1 node --test trada/tooling/scripts/ops/app-release-maintenance.test.mjs
node --test --test-name-pattern='launcher|confirmation' trada/tooling/scripts/ops/deploy-production.test.mjs
node --test --test-name-pattern='deployment keeps only Trada|quiesced backup failure|controlled Stoka retirement' trada/tooling/scripts/ops/deploy-production.test.mjs
npm run check:architecture
TRADA_RUN_DOCKER_STOKA_STATIC_TEST=1 node --test docs/ops/stoka-static-bindmount.test.mjs
```

## Folio primary 升级与失败恢复门禁

用于已启用 primary 的完整升级与失败恢复（当前生产已统一为 Core PostgreSQL，常规发布直接使用 `npm run deploy:production`）：

1. **维护前预检**：PassAuth 与 Folio 私有 env 均须具备一致的强 `TRADA_INTERNAL_TOKEN`；公开构建输出权限规范为文件 `0644`、目录 `0755` 并验证 `www-data` 可读。
2. **同会话许可转换**：一致性备份、持久 fence 与消费者启动在受控维护内执行；Folio 投影前原 PostgreSQL 会话先取 `821074002` 共享许可再释放同键独占许可，持续保留 `821074001` 备份/恢复独占锁、部署 flock 与 watchdog。
3. **有界认证 readiness**：正式内部探针总超时 180 秒、单次 5 秒，仅认证响应 `ready === true` 视为通过；超时保留维护。
4. **基线与开门**：readiness 后记录九个业务后端真实运行基线，late-health 后复核再原子切换 `current`。
5. **提交后保护**：`current` 已切至候选后，不因清理失败停止已提交 Folio 或回滚数据库；未提交且 fence 已建立时保留维护与证据，不删 journal 解锁。

### 失败候选后的向前换版

当生产 `current` 仍指向旧版本且 journal 处于指定失败 SHA 的 `recovery-required`、其余服务/镜像/静态字节均与失败 release 一致且 PostgreSQL 身份快照可验证时，在**新完整提交**中依次执行：

1. `--tools-only --recover-failed-commit <失败完整 SHA>` + `--confirm-production-head <新完整 HEAD>`
2. `--folio-read-model --recover-failed-commit <同一失败完整 SHA>` + `--confirm-production-head <新完整 HEAD>`

新备份通过后 journal 在锁内 CAS 转为新 SHA 的 `prepared`，通过全部消费者、Folio readiness、后端基线与公网验证后原子切换 `current`，并保留原失败 release 与备份证据。

## 有效源码组合与安装范围

发布预检与执行器统一以“完整 release + 前后端 overlay + tooling overlay”为有效源码组合；`deploy:plan` 核对组合、静态字节与后端身份。

- `packages/formdesk-domain` 归属 FormDesk 双端，`packages/document-text` 归属 Expenses/Buttercheck 后端，`themePreference` 与 `feishuIdentity` 前端集成归属全部运行前端。
- 后端启动/DDL 守卫（`app-release-schema.mjs`）放行普通静态声明模块与标准 Express 路由，遇到 DDL、顶层 I/O、构造/初始化变化或动态加载时列出目标 App 的审查项。
- 根构建/lifecycle、根共享配置、PassAuth 后端及其运行时依赖的共享模块由完整安装器处理；无 PassAuth 后端消费的共享模块按消费映射局部构建与发布。
