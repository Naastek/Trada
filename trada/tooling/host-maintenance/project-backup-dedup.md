# 各项目独立去重仓库

三个项目的原 systemd 每日入口已接管，原定时器和小时健康检查继续使用，没有新增并行定时任务。每日生成一致备份后写入各自 restic 仓库、完整还原比对，成功才清除本轮生成的临时集合。历史全量原件等待具体名单确认，不由本工具删除。部署检查点由原规划器决定热副本保留，再同步同项目去重副本；历史材料继续受名单与收据保护，不伪造完整恢复身份。

## 目录及源码归属

使用 Ubuntu 软件源的 restic 0.16.4，仓库格式 v2。三个仓库、密码、索引和恢复点各自独立，不跨项目共享数据。

| 项目 | 仓库 | 控制器状态、临时集合及恢复输出 |
|---|---|---|
| Trada | `/var/backups/trada-dedup/repository` | `/var/lib/project-backup-dedup/trada` |
| Cogentia | `/var/backups/cogentia-dedup/repository` | `/var/lib/project-backup-dedup/cogentia` |
| hwsc | `/var/backups/hwsc-dedup/repository` | `/var/lib/project-backup-dedup/hwsc` |

密码分别在 `/etc/project-backup-dedup/<project>.password`，由主机随机生成，root 所有、0600。每项目 `.enabled` 标记表示已接管；仓库容器和控制器状态0700。不改业务服务权限。密码不进入源码或聊天。同机仓库不等于异机灾备；迁往独立介质必须同时保护密码和完整仓库。

源码位于本目录，服务器对应位置：

| 文件 | 服务器路径 |
|---|---|
| `shared-project-daily-backup` | `/usr/local/sbin/shared-project-daily-backup` |
| `shared-backup-retention` | `/usr/local/sbin/shared-backup-retention` |
| `project-backup-dedup.py` | `/usr/local/libexec/shared-maintenance/project-backup-dedup.py` |
| `project-backup-lifecycle.py` | `/usr/local/libexec/shared-maintenance/project-backup-lifecycle.py` |
| `shared-project-backup-producer` | `/usr/local/libexec/shared-maintenance/shared-project-backup-producer` |
| `backup-health.py` | `/usr/local/libexec/shared-maintenance/backup-health.py` |

主机工具源码统一在 Trada 的运维目录交付，不冒充 Cogentia/hwsc 业务仓库变更。安装不经应用联合发布；仓库分支是否进入主线与服务器是否已安装分别核对。`release-coverage.json` 及其既有字节组合绑定同步新入口 hash，没有放宽检查；具体 SHA 与最小同步范围见本轮交付报告。

## 自动生成和同日幂等

原定时器仍调用 `shared-project-daily-backup@<project>.service`。公共命令仍接受 `--project=trada|cogentia|hwsc`、`--backup-only`；无项目参数依次处理三项目。共享锁忙时沿用原等待及退出75语义，绝不删除别人的锁。

1. 从本项目已验证仓库恢复当天已有的所有身份版本到私有 staging，让原生产者保留 r1..rN 的同日语义。
2. 原生产者复用现行 SQLite 在线备份、PostgreSQL dump 和附件一致性验证，写入 `/var/lib/project-backup-dedup/<project>/staging`。Expenses 只保存文字 SQLite，不复制上传附件；其他 App 的备份范围不变。生产者还提供受控 staging 和继承锁入口。
3. 校验项目身份、SHA256SUMS、完整文件集合；Cogentia 原 dump manifest/sha256 额外证据也完整验证保留。只有固定项目目录及明确集合身份可导入。
4. 分块去重后完整还原，逐文件比对 SHA-256、大小、权限、uid/gid，SQLite quick_check 通过，并再次核对源集合未改变。原子发布并同步本地收据及目录后，才清除本轮 staging。
5. 应用仓库日期保留，最后发布成功记录。`--backup-only` 跳过保留，但生成结果仍在仓库，不再在旧 daily 目录累积新的全量。

同日未发生身份状态变化时复用已有恢复点，不反复新增快照。同日身份变化仍由原生产者创建下一 revision，整条版本链保留。源生成或仓库写入失败会保留 staging 与旧恢复点，service 失败；不做假成功或自动删除未知现场。

## 保留与健康检查

沿用 `/etc/shared-project-backup-policy.conf`：Trada/Cogentia 各七个、hwsc 十四个**实际可验证业务日期**。同日期全部身份 revision 成套保留；历史 Trada 非 v4 材料继续待核对。不会按导入时间、路径分组或简单“七天前”删除。缺失日期继续告警，不补造过去数据。

原 `shared-backup-retention` 的 daily 分支为启用项目委托给仓库保留；原目录不会进入旧 daily 删除逻辑。checkpoint 的备份完整性、成套配对和最近四个有效提交规则沿用原实现；引用来源改为正式发布规划器及实际运行依赖闭包，保留器在执行后调用检查点归档维护入口。每日控制器继续调用原 checkpoint 保留分支，处理以后新增检查点，避免停掉原有清理。`legacy-checkpoints.list` 逐路径保护切换时已存在的检查点及其子项，等待具体材料确认；不按年龄猜测。完成本次历史检查点确认后移除此一次性名单及保护分支。历史事故材料不因切换自动退役。

到期时先完整 `restic check --read-data`，记录可恢复的保留事务，明确 forget 到期快照及等价的接管前来源别名，再 prune 并再次读取校验仓库。中断后通过事务继续，不抢锁或忽略未完成状态；收据转入 expired 仅发生在清理与检查完成后。不同内容的未知快照不作为等价副本擅自清除。

原小时健康脚本改读各项目收据与真实快照绑定，核对元数据摘要、日期和 r1..rN 链，继续报告 unit 结果、空间与日志限制。旧原件仅作为待退役数量及 legacy 提示。仓库不可读或绑定损坏显示 inspection-failed，不退回旧目录冒充健康。正常短时 staging 不报事故，超过原有两小时窗口才报遗留现场。

```bash
sudo systemctl start shared-project-daily-backup@trada.service
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py status --project trada
sudo /usr/local/sbin/shared-backup-retention --project=trada --category=daily --dry-run
# 保留事务中断时，在已授权维护范围内继续；不是删除锁文件。
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py retention --project trada --apply
```

## 恢复入口及实际演练

```bash
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py restore \
  --project trada --set daily-20261107-v4 --destination recovery-unique-name
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py drill \
  --project trada --set daily-20261107-v4
sudo python3 -B /usr/local/libexec/shared-maintenance/project-backup-dedup.py check --project trada
```

`restore` 只能创建本项目 `restores/<新名称>`，不覆盖已有目标或生产路径；从仓库完整恢复并校验原字节，返回 payload 路径。即使原 staging/daily 原件不存在也能恢复。随后仍走原应用的数据库/附件恢复流程，覆盖生产前先做 pre-restore 备份；这个文件恢复命令不授权覆盖生产。

`drill` 对 Trada 使用现行 daily-trada 验证器；对 PostgreSQL 用对应运行数据库的同一镜像，在无网络、无端口的新容器实际 pg_restore，遇错退出并验证业务表。等待最终 postgres 主进程，避免误连初始化临时服务。每库限制1 CPU/1 GiB，数据落独立临时目录，结束删除本任务容器与临时数据；不停止生产库。hwsc 校验 JSON。演练需预留数据库还原后的临时空间，不能仅按压缩 dump 估计。

本地协议回归使用临时仓库，测试原件删除后恢复、拒绝覆盖目标、真实到期回收、坏仓库、保留中断恢复、源归档失败保留现场和项目健康隔离。真实业务数据库的验收证据另见报告。

## 失败恢复及回退

不要因工具失败直接清 staging、pending 或 restic 锁；先核对本项目失败阶段及活动进程。源已生成但归档失败时，下次会验证并重试现有集合；已写快照但未完成收据时，按相同内容绑定复用后验证，不反复创建相同点。保留失败留事务，下一次每日运行先完成它。

单份旧脚本回退副本在 `/usr/local/libexec/shared-maintenance/dedup-cutover-20261107`。如需回退，先暂停三个原备份 timer、等任务结束并取得共享锁；确保所有需要保留的仓库点已物化、校验并放回原 daily 目录，再恢复旧入口/保留/健康脚本、停用各项目 enabled 标记，按已核对的保留范围恢复 timer。历史原件仍待确认时，只运行旧入口的 `--backup-only`，不能恢复会删除未批准材料的旧自动保留。仓库、密码与收据继续保留，不删除任何恢复材料。若旧全量已经退役，不能只恢复旧脚本就声称历史恢复点可用。

回退副本在下一次自动运行验收且本轮源码同步主线后可退役；不要累积多份。临时验收导出、审查胶囊和演练仓库在本轮验收后清除。本工具不删除历史业务证据，也不改变恢复日期。

依据：[仓库与密钥](https://restic.readthedocs.io/en/v0.16.4/030_preparing_a_new_repo.html)、[快照操作](https://restic.readthedocs.io/en/v0.16.4/045_working_with_repos.html)、[保留与空间回收](https://restic.readthedocs.io/en/v0.16.4/060_forget.html)。

## 发布代码冷归档与引用边界

`trada-release-references.py` 直接基于当前发布根（`current`）、`.trada-retained-backend-roots`、前后端叠加状态（`frontend-source.json`）与工具层状态（`tooling-source*.json`）收集保护根，再合并进程 cwd/参数/映射、Nginx、systemd 配置、Web 链接、容器挂载及 Compose 路径，最后展开所有受保护根的后端库存和符号链接依赖。只有未被该闭包引用的历史根才能处理。历史目录自己的后端库存不再成为永久自引用；未加载的隐藏 systemd 暂存副本也不作为运行配置。

`retired-dependencies.py` 的本轮旧代码整理已将三份依赖、一百四十个编译目录和已核对 Git blob 的历史源码冷存入 **Trada 自己的仓库**。各根的 `.trada-cold-artifacts.json` / `.trada-cold-sources.json` 与私有状态目录内 `code-archive-*.json` / `source-archive-*.json` 记录快照、清单路径及摘要。全部物化后核对字节、权限、uid/gid、链接，再完整读取仓库、复核实时引用，才清展开副本。私有、数据库、上传、配置及无法核对的文件原地保留，旧根未整体删除。

这两类快照标记为 `retired-artifacts` / `retired-source`，不混入 daily 日期淘汰。需恢复历史代码时先依据所属根的标记定位完整快照，在本项目新的私有目录物化，核对清单摘要和文件签名；经现有发布恢复入口重建候选，不能直接启动已部分冷归档的旧根。命令示意：

```bash
sudo restic --repo /var/backups/trada-dedup/repository \
  --password-file /etc/project-backup-dedup/trada.password --no-cache \
  restore <标记中的完整快照ID> --target <新的私有恢复目录>
```

物化目录保留快照中的绝对路径层级；从清单的 `path` / `relative` 定位文件，不把恢复输出直接覆盖生产。业务恢复仍需原备份和 pre-restore，不由代码归档取代。一次性整理工具在本次历史整理和恢复验收完成后退役，永久引用模块仍供 checkpoint 保留使用。

## 部署检查点成组去重与还原

`project-checkpoint-dedup.py` 是 Trada 专属入口，使用既有 Trada 仓库及密码，不混入其他项目。明确指定部署 ID 后，把现存 base、quiesced、Richer 配对目录放入同一快照；保存原始文件集合、字节、权限与归属，完整还原比对后原子发布收据。缺少的成员如实缺少，不升级历史恢复身份。拒绝同名不同内容覆盖旧收据。`checkpoint` 标签与每日 `daily` 分离，现行每日过期处理不会忘掉这些快照。

```bash
sudo python3 -B /usr/local/libexec/shared-maintenance/project-checkpoint-dedup.py capture --checkpoint <部署ID>
sudo python3 -B /usr/local/libexec/shared-maintenance/project-checkpoint-dedup.py drill --checkpoint <部署ID>
sudo python3 -B /usr/local/libexec/shared-maintenance/project-checkpoint-dedup.py restore --checkpoint <部署ID> --destination /var/lib/project-backup-dedup/trada/recovery-new
```

`drill` 从仓库还原后检查 SQLite，并在无网络、无端口、独立临时数据目录的限额容器中真实恢复 Richer dump 和 Stoka SQL；不写生产库。`restore` 必须使用私有父目录下不存在的新绝对路径，不能覆盖原件。所有操作持有原共享备份锁；不删除锁、不抢占其他任务。

原 `shared-backup-retention` 在 checkpoint/all 的 apply 成功后，持有原共享锁及部署锁调用 `maintain --lock-held`，无需新增 timer。它为现存完成组新增副本；已有新组检查点会继续比较原件与收据。原规划器判定整组到期并实际删除热副本后，才按该准确删除计划忘掉相应新冷副本，执行 prune 和完整仓库读取，避免再积累一层永久新快照。只退出整组、已明确标为 `managed` 的收据；单凭目录丢失不会删除快照。部署生产者仍先生成一致的原格式备份，热副本仍保留最近四个有效提交及真实运行/恢复引用；此处没有把生产恢复入口改成自动从冷仓库恢复。常规成功部署增长受这套窗口控制，未闭环失败或真实引用增加时仍会保留，不能承诺固定总容量。dry-run、daily-only、其他项目不触发此维护。

历史收据（含没有分类字段的旧收据）默认 `historical`；临时名单命中的路径继续此分类，不因引用解除、年龄或导入时间自动淘汰。首次维护将当时的历史来源固定在 `checkpoints/historical-sources.json`，随后新组才归入 `managed`；因此退役一次性名单不会让未来新副本变成永久历史副本。登记前缺少名单时保守归入历史，不据此取消保护。原件退出仍须逐路径确认；历史冷副本维持原日期和证据范围，不受七个日常日期或新检查点到期规则连带清除。不补造不存在的身份侧库或配对成员。

退出事务在 `checkpoints/retention-pending.json` 持久化；forget/prune/校验中断后续做，成功才将收据转入 `checkpoints/expired/`。现有健康检查报告该未完成事务，失败不假报成功。数据库演练按数据库完整 SHA-256、归属、格式和实际镜像身份复用已成功的同字节演练结果；缓存只存摘要和表数，输入或镜像变化必须重新恢复，失败不发布缓存。历史材料退出确认完成后，退役一次性保护名单及对应分支；正常新检查点仍沿用原完整性、真实引用和最近四个有效提交规则。

历史七份 v3 每日材料通过同一项目仓库显式 capture 后仍为 v3：不补侧库、不当成 v4，不自动参与现行 v4 日期淘汰。文件恢复仍走原 `restore --project trada --set daily-YYYYMMDD --destination <新名称>`。两个特殊 Trada 历史目录只接受源码中的准确名称，永久历史保护，不作为新完整部署点或自动退出候选。
