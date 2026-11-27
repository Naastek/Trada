# 共享主机缓存维护

这里保存 2026-11-07 已安装的可审查脚本，不含服务器凭据；不由 Trada 应用发布自动安装。三个项目仍各自发布。修改这些主机工具须取得相应服务器维护授权。

- `shared-builder-cache-gc`：每 3 小时（`02/3:30` 上海时区，随机延迟最多十分钟，避开 `03:30–03:55` 每日备份窗口）独立检查默认 BuildKit 缓存，超过现有策略的 4 GB 目标才清理，沿用 2 GB reserved 和旧 fallback。只调用缓存 prune，不操作镜像、卷、应用服务或 hwsc 图片缓存。
- `shared-storage-gc`：每日 04:30（上海时区）执行非构建缓存与残留清理：空闲时清理超期 Chrome/Node 编译缓存、`/home/ubuntu/.npm`（避让活跃 npm 进程，绝不触碰 `~/.tds`）、超期轮转 `/var/log/apport.log.*` 与 `/var/crash/*`，并调用 `prune-trada-rollbacks.py` 裁剪 `/opt/trada/.trada-deploy/rollbacks/`（默认保留最近 10 个普通发版回滚目录，无条件保留现存发布/活跃回滚基线、手工非标准快照与含中断/恢复证据的记录）。仍保留 `hwsc` 图片缓存超限保护，不能用它代替独立构建缓存命令。
- `backup-health.py`：每小时巡检每日备份新鲜度、容量安全余量、磁盘余量预警（可用率 `< 20%`、绝对可用空间 `< 20 GiB`、Inode 可用率 `< 15%`）以及 `shared-builder-cache-gc.service` / `shared-storage-gc.service` 等维护单元状态。
- 现有共享维护锁、备份锁、Trada flock 与 Cogentia 目录锁用于互斥。忙碌时退出 75，systemd 将其视为正常跳过，次日重试；其他错误保留失败状态并触发现有健康检查。
- 未纳入共同锁的手动构建或 hwsc 发布使用进程检查补充；检查之后仍可能启动手动构建，因此不是全服务器调度器。Docker 只删除未使用缓存。每日 4 GB 是执行后的目标，非实时硬配额。

安装位置：两个可执行脚本在 `/usr/local/sbin/`，新 service/timer 在 `/etc/systemd/system/`。保留现有每周 timer，但已移除其中的 BuildKit 实现，避免重复清理。没有改变备份策略配置。

验证：`node --test trada/tooling/host-maintenance/shared-builder-cache-gc.test.mjs`；两个脚本运行 `bash -n`。测试在临时目录替换系统命令，验证容量、忙碌互斥、失败及锁归属，不访问真实 Docker。

线上只读检查：`systemctl list-timers shared-builder-cache-gc.timer`、`journalctl -u shared-builder-cache-gc.service`、`docker system df`。独立手动检查可运行 `sudo systemctl start shared-builder-cache-gc.service`；这可能清闲置缓存，需在维护授权范围内使用。

回退（仅机制故障且具备维护授权时）：停止并禁用新 timer，待缓存 service 完成，恢复 `/usr/local/libexec/shared-maintenance/cache-mechanism-20261107/shared-storage-gc.before` 到原脚本位置，移除本次新 service/timer 并 daemon-reload；现有每周 timer 恢复负责构建缓存。旧脚本备份在新机制完成下一次定时验收、无需回退后可退役，不能无限积累版本。无需重启应用或恢复数据。

## 历史依赖压缩（限本次存量整改）

`retired-dependencies.py` 沿用原任务实现，部署在 `/usr/local/libexec/shared-maintenance/`；只压缩根 `node_modules`，不压缩源码、配置或业务备份。持有既有部署和备份锁，拒绝 pending、非 active journal，以及 current、JSON、后端依赖清单和进程中仍被引用的发布。历史引用保守保留，不擅自宣布失败恢复结束。

工具先构建归档并解压到本次临时目录，对比全部普通文件 SHA-256、权限、目录和符号链接，再复核原依赖未变。归档落盘并同步后才移除展开依赖；已有归档时拒绝重做，防止覆盖中断现场。此操作不是共享运行依赖池，也不改变各项目版本约束。

恢复：在持有同样的锁且确认没有发布运行时，将对应发布下 `.trada-retired-node-modules.tar.gz` 解压到该发布根目录（先确认 `node_modules` 不存在），再验证归档内容和目标源码身份；无需重新联网安装。不要直接从压缩状态启动旧发布。

退役条件：本次历史发布依赖清理全部结束后删除本工具、测试及服务器副本；归档随其所属旧发布在确认无恢复引用后退役。它不是新的每日任务或发布门禁。验证：`python3 trada/tooling/host-maintenance/retired-dependencies.test.py`。

## 项目独立去重仓库

三个项目已沿用原 systemd timer 接管每日备份、仓库保留、小时健康和文件恢复入口，旧全量原件等待名单确认。本目录保存六个实际主机工具源码；完整流程、失败恢复及回退见[独立去重仓库说明](project-backup-dedup.md)。验证入口为 `project-backup-dedup.test.py`、`project-backup-lifecycle.test.py`、`backup-health.test.py`，真实仓库回归需要 restic。具体服务结果和主线同步差异见本轮交付报告。

## Expenses 文字备份

每日生产者和验证器以 `expenses_attachments=excluded` 区分不含附件的新集合；历史混合集合保留读取能力。新增归档拒绝重新捕获 Expenses 附件；旧集合须先保全文字及其他 App 的恢复范围。本文目录源自前序已部署工具，具体来源和本次安装 hash 见整改报告；其他项目策略不变。
