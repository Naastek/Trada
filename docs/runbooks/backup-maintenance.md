# 备份维护与保留

状态：现行维护契约。本文记录可公开的备份与保留规则；服务器路径、脚本哈希、权限、锁、回滚副本与执行回执仅保存在仓库外共享服务器信息目录（`/Users/junyu/DevProjects/SC Server Info/`）的 `docs/shared-backup-maintenance.md`。宿主机工具实际安装状态以主机 `--installed` 核验与运行回执为准。

## 1. 三类备份与发布源码保护

| 类型 | 用途 | 边界 |
|---|---|---|
| Stoka 应用内 JSON 备份 | 业务数据导入、导出与恢复（`schemaVersion: 3`） | 不替代完整 Core PG 灾备；受 Stoka 权限与 Advisory Lock 约束 |
| 发布 checkpoint | 对应一次全量发布、按 App 发布或停写阶段 | 以清单声明的实际范围为准，单 App 备份只覆盖该 App |
| 主机每日备份（restic v2 去重） | 每日全量数据库与纳管业务附件 | 与发布版本保留策略分别管理；恢复须按授权先做 pre-restore 备份 |

- **SQLite 在线备份**：统一使用在线备份 API（不裸复制活跃主文件）；只读核验使用 immutable 连接避免生成 WAL/SHM。
- **发布源码引用保护**：宿主机 `trada-release-references.py --deploy-root /opt/trada/.trada-deploy --lines` 基于 `current`、`.trada-retained-backend-roots`、`frontend-source.json`、`tooling-source*.json` 及实时进程/Nginx/systemd/容器挂载收集保护闭包；仅未被引用的历史目录可按授权回收，不删数据库备份或 rollback 证据。

## 2. 每日覆盖（`policy_version=6`）与 Expenses 范围

现行 Trada 每日备份采用 `policy_version=6`（Core PG 统一架构 + 去重友好归档），目标保留周期配置 `trada_daily_keep = 60`（实际保留数以主机 `/etc/shared-project-backup-policy.conf` 为准）：

- **SQLite**：PassAuth、FormDesk、Seal、Expenses、Calculator、Label（以及当 `feishu_identity_state` 为 `disabled-existing` / `enabled-existing` 时的独立 `feishu-identity.sqlite` 与不可重建初始化 marker 原件）。
- **Core PostgreSQL**（`trada-richer-daily-YYYYMMDD/database.dump`）：统一核心库 `richer-postgres-1` 的单份一致性逻辑快照，同时覆盖 `folio.*`、`stoka.*`、`pacta.*` 与 `public.*`（Richer）业务 schema。
- **纳管业务附件**：Folio 附件（`folio-attachments.tar.gz`）、Seal 文件（未压缩有序归档 `seal-files.tar`，便于 restic 块去重与 zstd 压缩）、Richer 附件及清单（`trada-richer-daily-YYYYMMDD/`），以及 Pacta 导出与业务附件存储范围（随发布覆盖声明 `release-coverage.json` 同步核验）。
- **Expenses 文字备份边界**：Expenses 仅备份 SQLite 中的文字记录、用户归属、权限与关系，不备份上传附件二进制，每日元数据显式声明 `expenses_attachments=excluded`。历史 v3/v4/v5 集合继续保留只读核验与恢复兼容，不伪装升级为新策略。

## 3. 各项目独立 restic v2 去重仓库与常用运维命令

共享主机使用 Ubuntu 软件源 restic `0.16.4`（仓库格式 v2），Trada / Cogentia / hwsc 三个仓库、密码（`/etc/project-backup-dedup/<project>.password`，`0600`）、索引与恢复点严格独立，由原 `shared-project-daily-backup@<project>.service` 与 `shared-backup-retention` 接管调度：

| 项目 | restic v2 仓库路径 | 控制器状态、staging 与恢复输出目录 |
|---|---|---|
| Trada | `/var/backups/trada-dedup/repository` | `/var/lib/project-backup-dedup/trada` |
| Cogentia | `/var/backups/cogentia-dedup/repository` | `/var/lib/project-backup-dedup/cogentia` |
| hwsc | `/var/backups/hwsc-dedup/repository` | `/var/lib/project-backup-dedup/hwsc` |

常用宿主机只读核查、保留预演、隔离恢复与演练命令（均遵守共享备份锁，绝不手删锁或 staging）：

```bash
# 查看仓库收据与快照状态
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py status --project trada
# 校验仓库完整性
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py check --project trada
# 只读预演每日保留策略 / 在授权范围内续做中断的保留事务
sudo /usr/local/sbin/shared-backup-retention --project=trada --category=daily --dry-run
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py retention --project trada --apply
# 从仓库恢复至本项目私有新目录（拒绝覆盖已有目录或生产路径；不授权覆盖生产）
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py restore \
  --project trada --set <daily-set-id> --destination <unique-recovery-name>
# 无网络隔离容器演练真实 pg_restore 与 SQLite/校验清单（不触碰生产库）
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py drill \
  --project trada --set <daily-set-id>
```

> 同机去重仓库不等于异机灾备；迁往独立介质须同时保护完整仓库与密码文件。

## 4. 新应用接入、发布覆盖门禁与保留判定

- 每次发布须核对 `app-manifest.json` 中全部 `runtimeEnabled` 应用的维护与备份覆盖（`trada/tooling/scripts/ops/release-coverage.json` + `verify-release-coverage.mjs`），并在远端执行 `--installed` 只读校验主机维护脚本哈希与权限，漂移即阻断发布。
- 保留清理先全量扫描校验再执行删除；任一校验失败取消整次清理。发布 checkpoint 按发布时间与配对证据（base / quiesced / Richer 哈希绑定）成组判定；未知额外条目（`extra-evidence`）与旧格式 `kept-incomplete` 保守保留不占正常配额。每日保留按最新 N 个已验证完整业务日期计数，缺日单独告警。
- 维护脚本变更须经隔离 Linux fixture 与真实只读预演，持锁原子替换并保存回滚副本，不替代[正式发布入口](release-quickstart.md)。

## 5. Core PG / Richer 生产恢复命令

```bash
sudo env RICHER_RESTORE_CONFIRM='RESTORE_RICHER:<backup-id>' \
  bash backend/apps/richer/scripts/restore-production.sh \
  <richer-env-file> \
  <richer-backup-root>/<backup-id>
```

恢复脚本先校验制品并自动创建 `pre-restore-*` 保护备份，随后停止服务、以 `--single-transaction` 还原 Core PG 并校验附件目录，全部成功后重启；若失败则保持停止并打印 `pre-restore-*` 路径。
