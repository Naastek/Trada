# 宿主机维护与备份工具

本目录保存共享宿主机上可审查的维护与备份脚本源码（不含服务器凭据，不由业务应用发布自动安装；修改与安装须具备维护授权）。完整备份策略、restic v2 去重仓库路径、恢复与演练命令见 [备份维护与保留](../../../docs/runbooks/backup-maintenance.md)。

## 主要脚本

- `shared-builder-cache-gc`：每 3 小时检查 BuildKit 缓存（4 GB 目标 / 2 GB reserved，避开 `03:30–03:55` 日备窗口），不操作镜像、卷或应用服务。
- `shared-storage-gc` & `prune-trada-rollbacks.py`：每日 04:30 清理空闲非构建缓存，并按安全保护规则裁剪 `/opt/trada/.trada-deploy/rollbacks/`（无条件保留活跃/回滚基线与含中断证据目录）。
- `trada-daily-backup-helper.mjs`：自包含 Node 22.16+ 日备助手，负责各 SQLite 在线备份、飞书身份库三态探测与锁持有，以及对 Core PostgreSQL 容器 `richer-postgres-1`（承载 Folio / Stoka / Pacta / Richer）执行 `pg_dump -Fc` 与附件归档；Expenses 仅备份 SQLite 文字（`expenses_attachments=excluded`）。
- `shared-project-daily-backup`、`shared-backup-retention`、`shared-project-backup-producer`、`project-backup-dedup.py`、`project-backup-lifecycle.py`、`trada-release-references.py`、`backup-health.py`、`verify-backup-manifest.mjs`：三项目独立 restic v2 每日去重备份、保留、引用保护与每小时健康巡检。

## 本地验证

```bash
node --test trada/tooling/host-maintenance/*.test.mjs
python3 -m unittest discover -s trada/tooling/host-maintenance -p '*.test.py'
```
