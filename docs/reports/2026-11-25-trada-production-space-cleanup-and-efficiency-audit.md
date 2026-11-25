# Trada 生产服务器空间无损清理与运行架构提效排查报告

- **排查与执行时间**：2026-11-25 19:14 – 19:23 CST
- **目标主机**：`111.231.23.215`（2 vCPU / 7.5 GiB RAM / 1.9 GiB Swap / 148 GiB 系统盘 `/dev/vda2`）
- **线上基准版本**：Trada `v1.42.82`（`af657303300d-20261125T105256Z`），已完成全应用资料融合上线（`#202`）
- **隔离边界声明**：全程仅操作 Trada 自身发布产物、静态目录、Trada 专属 Docker 镜像、官方共享 BuildKit 缓存 GC 与 Trada 数据库维护；同机独立项目 Cogentia（`cogentia-staging-*`、`/opt/cogentia`、`/var/backups/cogentia-dedup`、`cogentia-staging_postgres-data`）与 HWSC（`/opt/hwsc`、`/var/backups/hwsc-dedup`）零触碰。

---

## 一、核心结果对比（清理与优化前后实测）

| 维度 | 优化前 | 优化后 | 净变化 / 收益 |
|---|---:|---:|---|
| 根分区磁盘已用（`/dev/vda2` 148G） | **122 GB（86%）** | **85 GB（61%）** | **释放 37 GB**（使用率下降 25 个百分点） |
| 根分区可用空间 | **20 GB（14%）** | **57 GB（39%）** | **可用空间 +37 GB**（解除 `<20%` 磁盘告警） |
| 文件系统 Inode 占用 | **2,756,090（29%）** | **1,373,842（14%）** | **释放 1,382,248 个 Inode（-50.2%）** |
| `/var/lib/containerd`（镜像与层） | **32 GB** | **11 GB** | **释放 21 GB**（清理 282 个 Trada 历史镜像标签 + BuildKit GC） |
| `/opt/trada`（发布与部署目录） | **43 GB** | **31 GB** | **释放 12 GB**（清理 54 个无引用历史发布目录） |
| `/var/www`（静态站点目录） | **4.2 GB** | **209 MB** | **释放 4.0 GB**（清理 368 个残留静态切换/暂存目录） |
| Docker 镜像总数 / 体积 | 233 个 / 33.15 GB | 71 个 / 10.86 GB | 减少 162 个镜像实体（Cogentia 65 个镜像完整保留） |
| Docker BuildKit 缓存 | 5.962 GB | 3.987 GB | 释放 1.975 GB（通过官方 `shared-builder-cache-gc.service`） |
| `expenses.sqlite-wal` 体积 | 4,120,032 B（4.0 MB） | **0 B** | 在线 `PRAGMA wal_checkpoint(TRUNCATE)` 刷盘归零 |
| Core PG (`richer`) 死元组峰值 | 60 / 50 / 36 / 34 … | **全表 0** | 在线 `VACUUM (ANALYZE)` 清理死元组并刷新统计信息 |
| `backup-health.py` 容量告警 | `disk:less-than-20-percent-free` | **已消除** | `available_bytes` 由 23.2 GB 增至 60.7 GB |

---

## 二、主机 122 GB → 85 GB 全量空间盘点

| 路径 / 资源 | 归属 | 优化前 | 优化后 | 说明 |
|---|---|---:|---:|---|
| `/opt/trada/.trada-deploy/releases` | Trada | 30 GB（86 个） | ~18 GB（32 个） | 已删 54 个无引用旧发布；保留 32 个受保护发布（含 `current`、5 个运行中服务目录、今日上一版本、Folio journal 及其依赖根） |
| `/opt/trada/.trada-deploy/backups` | Trada（业务备份） | 13 GB（63 个） | 13 GB | 历史发布前 checkpoint 快照；**未删除**，列入第六节确认清单 |
| `/opt/trada/.trada-deploy/rollbacks` | Trada | 196 MB | 196 MB | 含刚生成的 `web-before-af657303-20261125T105949Z`（123 MB）与 `pre-190`（24 MB），完整保留 |
| `/var/lib/containerd` | 共享 Docker 运行时 | 32 GB | 11 GB | 已删 282 个 `trada-stoka/richer-candidate/rollback` 历史标签（保留最新 1 组回滚标签 `0445c4395e4c-20261125T005900Z-17901`）+ 官方 BuildKit GC |
| `/var/lib/docker/volumes` | 共享 Docker 卷 | 8.5 GB | 8.5 GB | `cogentia-staging_postgres-data` 7.2 GB（隔离不碰）；`stoka_backups` 1.53 GB、`stoka_db-data` 161 MB、`trada-folio-qa-20260920-history` 121 MB 列入确认清单；`richer-postgres-data` 88 MB（线上运行中） |
| `/var/backups/trada-dedup` | Trada（去重仓库） | 9.3 GB | 9.3 GB | restic 每日去重备份主库，正常保留 |
| `/var/backups/trada` | Trada（业务备份） | 644 MB | 644 MB | 含 `pre-unified-fusion-af657303-20261125T105216Z`（28 MB）及历史手工备份；**未删除**，列入第六节确认清单 |
| `/var/backups/cogentia-dedup` / `hwsc-dedup` | 其他项目 | 2.0 GB / 1.3 MB | 不变 | 隔离边界，未触碰 |
| `/opt/cogentia` / `/opt/hwsc` | 其他项目 | 9.2 GB / 155 MB | 不变 | 隔离边界，未触碰 |
| `/var/www` | Trada 静态站点 | 4.2 GB | 209 MB | 已删 368 个 `.*.trada-old-*` / `.*.trada-stage-*` / `.*.frontend-previous-*` 及两份旧 `.bak-*` 目录；10 个子应用线上站点与 Cogentia 维护页完整保留 |
| `/var/lib/{seal,expenses,folio,formdesk,...}` | Trada 运行库与附件 | ~1.06 GB | ~1.06 GB | `seal` 841 MB（主要为业务上传件）、`expenses` 104 MB、`folio` 92 MB（含 45 MB 历史角色更新备份）、`formdesk` 16 MB、`trada-pre` 5.8 MB |
| `/var/log` | 系统日志 | 1.02 GB | 1.02 GB | `journald` 520 MB（已有 `SystemMaxUse=512M`）；`/var/log/apport.log.1` 426 MB（Ubuntu 崩溃报告轮转日志，属系统级观察项） |
| `/usr` / `/home` / `/var/cache` | 系统基础 | 5.1G / 920M / 169M | 不变 | 系统组件与用户目录 |

---

## 三、本次已落地的无损清理与数据库提效动作

1. **严格持锁执行**：所有文件与镜像清理均先获取三把共享排他锁（`/run/lock/shared-storage-gc.lock`、`/run/lock/shared-project-backup.lock`、`/opt/trada/.trada-deploy/deploy.lock`），无任何与备份或部署冲突风险。
2. **清理 54 个无引用历史发布目录**：通过联合扫描 `current`、全部 `/etc/systemd/system/*.service`、运行进程 `/proc/*/cwd` 与 `cmdline`、`/var/lib/trada-folio-cutover/pending.json`（含 `releasePath`、`previousRelease` 及 8 个 `recovery-required` 历史绑定）以及受保护目录的 `.trada-retained-backend-roots` / `.trada-backends.json`，精准保护全部 32 个有关联目录，仅移除其余 54 个彻底无引用的历史发布（含其展开的 `node_modules`），直接回收 **12 GB** 与上百万 inode。
3. **清理 `/var/www` 下 368 个 Trada 残留静态切换/暂存目录**：此前多次原子发布遗留了大量隐藏目录（`.*.trada-old-*`、`.*.trada-stage-*`、`.*.frontend-previous-*`、`stoka-static/.live.trada-*`、`trada-selector/.current.trada-*` 及 `passauth/formdesk.bak-f381f29a-*`），清理后 `/var/www` 从 **4.2 GB 降至 209 MB**（回收 **4.0 GB**）。
4. **清理 282 个 Trada 历史 Docker 镜像标签 + 执行官方 BuildKit 缓存 GC**：
   - 移除历史积累的 `trada-stoka-candidate`（75）、`trada-richer-candidate`（74）、`trada-richer-rollback`（68）、`trada-stoka-rollback`（65），完整保留运行镜像（`stoka-app:latest`、`trada-richer-app:latest`、`trada-richer-app:34541596f079`、`postgres:16`）以及最新一组回滚镜像（`0445c4395e4c-20261125T005900Z-17901`）。
   - 调用主机既有 `sudo systemctl start shared-builder-cache-gc.service`，将 BuildKit 缓存从 `5.962 GB` 安全压降至 `3.987 GB`（符合 `4 GB` 策略）。
   - `/var/lib/containerd` 总体从 **32 GB 降至 11 GB**（回收 **21 GB**）。
5. **在线数据库整理（零停机、零数据改动）**：
   - 对 9 个活跃 Trada SQLite 库执行 `PRAGMA wal_checkpoint(TRUNCATE); PRAGMA optimize;`：`expenses.sqlite-wal` 从 **4.0 MB 归零**，查询规划器统计信息完成刷新。
   - 对 Core PostgreSQL（`richer-postgres-1` 的 `richer` 库，含 `public`、`folio`、`stoka` schema）执行在线 `VACUUM (ANALYZE)`，死元组全部归零。

---

## 四、清理后全量服务健康与延迟核验

- **关键保留项核验**：
  - `/opt/trada/.trada-deploy/current` → `/opt/trada/.trada-deploy/releases/af657303300d-20261125T105256Z`（完整存在）
  - `/opt/trada/.trada-deploy/rollbacks/web-before-af657303-20261125T105949Z`（完整保留）
  - `/var/backups/trada/pre-unified-fusion-af657303-20261125T105216Z`（完整保留）
- **Systemd 服务（9/9 `active`）**：`passauth`、`formdesk`、`seal`、`expenses`、`calculator`、`trada-folio`、`trada-buttercheck`、`trada-label`、`nginx` 全部 `active`。
- **Docker 容器（6/6 `Up`）**：`stoka-app-1`（healthy）、`richer-app-1`（healthy）、`richer-postgres-1`（healthy），同机 `cogentia-staging-*` 3 个容器均未受影响。
- **接口与公网 HTTPS 延迟对比**：

| 子应用 | 本地健康检查（优化前 → 优化后） | 公网 HTTPS 入口（优化后） |
|---|---|---|
| Trada 导航入口 (`/trada/`) | — | `200` / `6.4 ms` |
| PassAuth (`:5176`) | `404` 2.6 ms → `404` 2.0 ms（无 `/api/health` 属既有行为） | `/trada/passauth/` `200` / `4.7 ms` |
| FormDesk (`:8791`) | `401` 1.9 ms → `401` 1.6 ms（鉴权拦截正常） | `/trada/formdesk/` `200` / `5.0 ms` |
| Seal (`:8792`) | `401` 1.1 ms → `401` 1.2 ms（鉴权拦截正常） | `/trada/seal/` `200` / `4.8 ms` |
| Expenses (`:8794`) | `401` 1.4 ms → `401` 1.8 ms（鉴权拦截正常） | `/trada/expenses/` `200` / `4.9 ms` |
| Richer (`:8795`) | `200` 1.0 ms → `200` 0.9 ms | `/trada/richer/` `200` / `4.8 ms` |
| Calculator (`:8796`) | `200` 1.0 ms → `200` 3.0 ms | `/trada/calculator/` `200` / `5.2 ms` |
| Folio (`:8797`) | `200` 1.2 ms → `200` 0.6 ms | `/trada/folio/` `200` / `4.6 ms` |
| ButterCheck (`:8798`) | `200` 0.9 ms → `200` 0.6 ms | `/trada/buttercheck/` `200` / `5.7 ms` |
| Label (`:8799`) | `200` 0.7 ms → `200` 1.6 ms | `/trada/label/` `200` / `5.3 ms` |
| Stoka (`:3000`) | `200` 1.1 ms → `200` 1.2 ms | `/trada/stoka/` `200` / `7.3 ms` |

---

## 五、运行架构深层提效与收敛建议（需走代码 PR / 协同发布）

本次排查发现 **4 项高价值架构优化点**（因涉及发布脚本契约或每日备份状态机，未在生产现场手工漂移修改，建议按优先级安排小步治理）：

1. **【P0】修复 `shared-project-daily-backup@trada.service` 的 checkpoint 保留报错（同时解锁约 8–10 GB 发布目录释放）**
   - **现状**：每日备份本身已成功，但随后的 `shared-backup-retention --project=trada --category=checkpoint` 报错退出，导致 `shared-backup-health.service` 持续处于 `attention`。
   - **根因**：`/var/lib/trada-folio-cutover/pending.json` 仍停留在旧提交 `487e9b6ba3da`（2026-11-23），与当前 `current`（`af657303300d`）不一致，`folio-release-retention.mjs` 校验锚点失败；同时该 journal 中仍挂着 8 个 `recovery-required` 历史发布及其依赖目录（共约 18 GB，占剩余 32 个发布目录的绝大部分）。
   - **建议**：通过标准发布/对账流程对齐 journal 锚点并收口已确认无恢复需求的历史 `recovery-required` 绑定，届时不仅每日备份状态全绿，还可进一步把 `/opt/trada/.trada-deploy/releases` 从 **18 GB 压缩到 ~3 GB**（再省 ~15 GB）。

2. **【P1】消除 10 个常驻空转 `npm run start` 父进程（立省约 490 MB 常驻内存）**
   - **现状**：实测 Trada 全部 Node + npm 进程共占 **1,282.7 MB RSS**，其中 **10 个空转的 `npm run start` + `sh -c` 包装进程**（8 个 systemd 服务占 ~346 MB + 2 个容器 `stoka-app-1`/`richer-app-1` 占 ~144 MB）白白吃掉 **~490 MB 内存（占 Trada 进程总内存的 38%！）**，在 7.5 GiB 主机上间接推高了 Swap（当前 678 MiB）。
   - **为何本次未直接改线上 unit**：代码核查确认 `trada/tooling/scripts/ops/app-release-runtime.mjs` 与 `folio-runtime-fence.mjs` 严格校验 `WorkingDirectory=<releaseRoot>` 和 `ExecStart=/usr/bin/npm --workspace ./backend/apps/<app> run start`，单方面改线上 systemd 文件会导致后续增量发布报拓扑漂移。
   - **建议**：在仓库内同步改造 `deploy-production-remote.sh`、`app-release-runtime.mjs`、`folio-runtime-fence.mjs` 及 Stoka/Richer Dockerfile，改为直接以 `/usr/bin/node ./backend/apps/<app>/dist-server/server/index.js`（或 `exec node ...`）启动，零成本立省 ~490 MB 内存并改善 `SIGTERM` 优雅停机。

3. **【P1】为发布脚本补齐自动防膨胀机制（避免空间再次堆积）**
   - 本次清理掉的 **25 GB** 垃圾主要来自两处缺少自动回收的环节：
     - `trada-stoka/richer-candidate` 与 `trada-stoka/richer-rollback` Docker 镜像标签每次发布只增不减（积累了 284 个标签 / 21 GB）。
     - `/var/www` 下每次前端原子切换留下的 `.*.trada-old-*` 与 `.*.trada-stage-*` 隐藏目录未在提交成功后清理（积累了 368 个目录 / 4.0 GB）。
   - **建议**：在发布成功提交（commit）后自动仅保留最近 1 组 rollback 镜像标签，并清理本次切换前的旧 `.trada-old-*` / 失败残留 `.trada-stage-*`。

4. **【P2】多后端进程资源收敛评估**
   - 当前 `calculator`（30 MB）、`label`（29 MB）、`buttercheck`（53 MB）等轻量服务各自独立运行一个完整 Node 进程与 V8 堆。中短期先落地上述 #2 即可释放 ~490 MB；若后续同机新增服务导致内存吃紧，可为低流量服务配置 `--max-old-space-size=192` 或评估将低频纯内部接口收敛。

---

## 六、不可逆数据/历史备份清理确认清单（本次均未删除）

以下各项涉及业务历史备份原件、旧数据库卷或封存文件，按规范**严禁擅自物理删除**；如需进一步释放空间，请您按项确认后再执行：

| 序号 | 路径 / 资源 | 体积 | 内容与影响说明 | 建议处理方式 |
|---|---|---:|---|---|
| 1 | `/opt/trada/.trada-deploy/backups/`（63 个目录） | **13 GB** | 2026-09 至 2026-11 历史发布前 checkpoint 备份；每日最新数据均已进入 `/var/backups/trada-dedup`（restic 去重库） | 保留最近 3–5 次发布前快照，清理更早旧目录（可再省 **~11 GB**） |
| 2 | Docker 卷 `stoka_backups` | **1.53 GB** | Stoka 迁入 Core PG 前的历史容器内备份卷 | 确认业务无需旧版 Stoka 独立备份后移除（可省 **1.53 GB**） |
| 3 | `/var/backups/trada/` 下历史手工备份（不含本次 `pre-unified-fusion-af657303`） | **616 MB** | 含 `postgres-log-maintenance`（196M）、`folio-product-merge-20261119`（108M）、`trada-source-20260502.tgz`（70M）、`richer`（68M）、`pre-core-db-cutover`（66M）、`feishu-unification`（57M）等 | 按需保留近期切库与本次上线备份，归档或清理早期旧件（可省 **~450 MB**） |
| 4 | 已停止容器 `stoka-postgres-1` 及卷 `stoka_db-data` | **161 MB** | Stoka 合并入 Core PG（`richer-postgres-1`）后已于 11-24 停止的旧 PG16 实例 | 观察期（如 7 天）无回退需求后整体退役删除 |
| 5 | Docker 卷 `trada-folio-qa-20260920-history`（0 挂载） | **121 MB** | 2026-09-20 Folio QA 历史测试卷，无任何容器引用 | 确认无需审计留存后 `docker volume rm` |
| 6 | `/var/lib/` 下零散历史 SQLite 备份副本 | **~54 MB** | `/var/lib/folio/role-update-20261106/`（45M）、`/var/lib/trada-pre/`（5.8M）、`/var/lib/formdesk/formdesk.sqlite.bak-20260430-033944`（2.9M）、`/var/lib/passauth/manual-backups/`（256K） | 确认无需保留后统一归档或清理 |
| 7 | （系统级观察，非 Trada 专属）`/var/log/apport.log.1` | **426 MB** | Ubuntu 崩溃报告旧轮转日志 | 如需释放可截断或待系统 `logrotate` 自动轮转清理 |

---

## 七、二期落地实测对比（架构提效上线 + 锚点收口 + 已授权快照与旧卷清理）

- **执行与验收时间**：2026-11-25 20:03 – 21:41 CST
- **上线版本**：`8b8d7d9415d0-20261125T131923Z-68563`（包含 `#204` 提交 `10af0eba` 全部进程直启、自动回收与锚点收口改造，并补齐 Core PG 架构下 Stoka 全量发布兼容、`backend/apps/richer/Dockerfile` 移除无用前端构建阶段修复）
- **隔离与授权边界核验**：
  - 全程持三把共享排他锁（`/run/lock/shared-storage-gc.lock`、`/run/lock/shared-project-backup.lock`、`/opt/trada/.trada-deploy/deploy.lock`）；同机 Cogentia（3 容器、`/opt/cogentia`、`/var/backups/cogentia-dedup`、`cogentia-staging_postgres-data`）与 HWSC（`/opt/hwsc`、`/var/backups/hwsc-dedup`）零触碰；未调用已废弃的 `--folio-read-model` 入口。
  - `/var/backups/trada/`（含 `pre-unified-fusion-af657303-20261125T105216Z`）、`/var/backups/trada-dedup/`、`/var/lib/` 均零删除。
  - **三项现场前提复核与处理记录**：
    1. **`stoka_backups`（1.5 GB）按现场事实完整保留**：复核发现 `stoka-app-1` 仍以读写方式将其挂载至 `/app/backups` 并于每日 10:00 CST 自动写入 JSON 备份（最新为 `automatic-stoka-20261125-020000-*.json`），不满足「0 活跃容器挂载」前提，故予以保留。
    2. **`primaryRetained` 锚点目录协同保护**：`/opt/trada/.trada-deploy/backups/` 清理 61 个早期快照，保留最近 5 份发布前快照（含当前上线 `8b8d7d9415d0-20261125T131923Z-68563` 及其 `-quiesced`）以及 `pending.json` 的 `primaryRetained` 所引用的 `285f90488568-20261102T104449Z-39407-quiesced`。
    3. **经用户二次确认的共享主机修复**：恢复 `/etc/nginx/sites-enabled/formdesk -> /etc/nginx/sites-available/formdesk` 符号链接并同步线上 5 条 Trada PWA 路由至本地私有模板；更新 5 个主机维护脚本（`backup-health.py`、`project-backup-dedup.py`、`project-checkpoint-dedup.py`、`shared-backup-retention`、`shared-project-backup-producer`）移除已退役 `stoka-postgres-1` 引用并兼容已授权退出的检查点原件子集校验，随后安全移除已停止容器 `stoka-postgres-1`、卷 `stoka_db-data`（154 MB）及 0 挂载测试卷 `trada-folio-qa-20260920-history`（116 MB）。

### 7.1 三阶段核心资源实测对比

| 维度 | 一期前（`#203` 初始） | 二期前（`#203` 后基线） | 二期后（本次实测） | 本轮净变化（累计变化） |
|---|---:|---:|---:|---|
| 根分区磁盘已用（`/dev/vda2` 148G） | 122 GB（86%） | 85 GB（61%） | **58 GB（41%）** | **-27 GB**（累计 **-64 GB**） |
| 根分区可用空间 | 20 GB（14%） | 57 GB（39%） | **85 GB（59%）** | **+28 GB**（累计 **+65 GB**） |
| 文件系统 Inode 占用 | 2,756,090（29%） | 1,373,842（14%） | **675,617（7%）** | **-698,225**（累计 **-75.5%**） |
| `/opt/trada` 总占用 | 43 GB | 31 GB | **3.1 GB** | **-27.9 GB**（累计 **-39.9 GB**） |
| `/opt/trada/.trada-deploy/releases` | 30 GB（86 个） | 18 GB（32 个） | **2.0 GB（2 个）** | **-16.0 GB**（仅留当前与上一版本） |
| `/opt/trada/.trada-deploy/backups` | 13 GB（63 个） | 13 GB（63 个） | **845 MB（6 个）** | **-12.2 GB**（留最近 5 份 + `primaryRetained`） |
| `/var/lib/containerd` / BuildKit 缓存 | 32 GB / 5.96 GB | 11 GB / 3.99 GB | **11 GB / 4.00 GB** | 发布自动回收 + 官方 GC 维持策略线 |
| `/var/www` 静态站点目录 | 4.2 GB | 209 MB | **209 MB** | 发布后自动清理残留暂存目录 |
| Trada 空转 `npm run start` 包装进程 | 10 个 | 10 个 | **0 个** | **-10 个**（8 个 systemd + 2 容器全直启 `node`） |
| Trada 10 服务常驻内存总 RSS | 1,282.7 MB | 1,282.7 MB | **870.9 MB** | **-411.8 MB（-32.1%）** |
| 主机已用内存（`Mem used`） | — | 2,306 MiB | **1,795 MiB** | **-511 MiB**（可用升至 **5,890 MiB**） |
| 主机 Swap 占用 | 678 MiB | 676 MiB | **404 MiB** | **-272 MiB（-40.2%）** |
| `shared-project-daily-backup@trada` | `failed` | `failed` | **`success`（exit 0）** | 锚点对齐 + 8 条历史 `recovery-required` 收口 |
| `shared-backup-health.service` | `attention`（磁盘+备份） | `attention`（备份） | **`ok`（`issues: []`）** | 全主机 3 项目（Trada/Cogentia/HWSC）全绿 |

### 7.2 二期上线与清理后全量服务健康核验

- **Systemd 服务（9/9 `active`）**：`passauth`、`formdesk`、`seal`、`expenses`、`calculator`、`trada-folio`、`trada-buttercheck`、`trada-label`、`nginx` 全部 `active`，8 个 Trada 后端均直接以 `/usr/bin/node ./backend/apps/<app>/dist-server/server/index.js` 运行。
- **Docker 容器（6/6 `Up`）**：`stoka-app-1`（healthy）、`richer-app-1`（healthy）、`richer-postgres-1`（healthy），同机 `cogentia-staging-*` 3 个容器完整无扰；`stoka-postgres-1` 已安全退役移除。
- **本地接口与公网 HTTPS 实测**：

| 子应用 | 本地健康检查 | 公网 HTTPS 入口 |
|---|---|---|
| Trada 导航入口 (`/trada/`) | — | `200` / `4.7 ms` |
| PassAuth (`:5176`) | `/api/auth/me` `200` / `0.7 ms` | `/trada/passauth/` `200` / `4.5 ms` |
| FormDesk (`:8791`) | `/api/bootstrap` `401` / `1.9 ms` | `/trada/formdesk/` `200` / `4.3 ms` |
| Seal (`:8792`) | `/api/bootstrap` `401` / `2.2 ms` | `/trada/seal/` `200` / `4.4 ms` |
| Expenses (`:8794`) | `/internal/platform/health` `401` / `3.2 ms` | `/trada/expenses/` `200` / `4.4 ms` |
| Richer (`:8795`) | `/api/health` `200` / `0.9 ms` | `/trada/richer/` `200` / `4.6 ms` |
| Calculator (`:8796`) | `/api/bootstrap` `401` / `1.1 ms` | `/trada/calculator/` `200` / `11.0 ms` |
| Folio (`:8797`) | `/api/bootstrap` `401` / `1.5 ms` | `/trada/folio/` `200` / `4.2 ms` |
| ButterCheck (`:8798`) | `/api/bootstrap` `401` / `1.0 ms` | `/trada/buttercheck/` `200` / `5.3 ms` |
| Label (`:8799`) | `/api/bootstrap` `401` / `1.3 ms` | `/trada/label/` `200` / `4.4 ms` |
| Stoka (`:3000`) | `/api/health` `200` / `1.1 ms` | `/trada/stoka/` `200` / `6.6 ms` |
