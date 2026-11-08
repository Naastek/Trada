# 备份内容共享归档

状态：新增显式工具，默认不接自动发布、日备份或保留任务。功能验收以统一候选的测试收据为准。工具不会创建业务快照、覆盖数据库、安装主机脚本、删除旧备份或执行GC。

`trada/tooling/scripts/ops/backup-content-store.py`将已完成备份中的相同**完整文件字节**保存为一个SHA-256对象，每个恢复点保留自己的清单。SQLite原件必须来自在线备份，PostgreSQL/附件仍由原生产者产生一致快照。它不重压缩或改写原文件，也不把硬链接塞进现有备份目录；原备份/清单/保留工具继续可用。

Expenses 的每日 v3 材料须先形成声明 `expenses_attachments=excluded` 的文字投影，才允许新增 CAS 归档；已存在的旧混合归档仍可读取。该限制不改变其他 App 附件范围。

## 显式入口

运行身份必须能读取原件。普通用户只读取自身私有文件；root只读源允许所选根目录owner与root混合，以兼容正式停写checkpoint。源模式保持不变；CAS库、输出容器及其父目录必须是当前用户所有的私有目录。不要通过修改原备份权限绕过错误。

```bash
python3 -B trada/tooling/scripts/ops/backup-content-store.py capture-checkpoint \
  --source "$completed_checkpoint" --store "$cas_store" --point "$point_id"
# checkpoint包含Richer时，必须明确提供 --richer-source "$completed_richer_backup"
python3 -B trada/tooling/scripts/ops/backup-content-store.py capture-daily \
  --source "$completed_daily_v3" --store "$cas_store" --point "$point_id"
python3 -B trada/tooling/scripts/ops/backup-content-store.py capture-richer \
  --source "$completed_richer_backup" --store "$cas_store" --point "$point_id"
python3 -B trada/tooling/scripts/ops/backup-content-store.py verify \
  --store "$cas_store" --point "$point_id"
python3 -B trada/tooling/scripts/ops/backup-content-store.py materialize \
  --store "$cas_store" --point "$point_id" --destination "$new_private_container"
```

仅支持已完成的标准release目录及schemaVersion=2清单、daily-v3、Richer-v1。未知旧格式、不完整集合和额外未分类证据明确拒绝，原件保留。full checkpoint允许正式生产者省略未初始化的可选应用，点清单明确记录实际components；不能据此宣称包含省略的应用。纯临时应用的空artifact清单保留其原manifest，不凭空制造业务文件。

checkpoint中Richer的原绝对路径只作为历史证据保存，绝不自动跟随。明确提供的Richer目录必须匹配顶层记录的完整manifest哈希，且包括database.dump、attachments.tar、attachments-manifest.json。每日集合按v3完整文件集合验证。CAS读取会重新从对象内的原清单重建依赖闭包，缺项不能因为剩余对象hash正确而通过。

## 物化与恢复

输出为新容器下的`payload/<原备份目录名>/`，恢复文件独立inode、单链接、0600，目录0700；原清单字节保持。不覆盖已有目标。点清单、所有对象hash/大小及原清单闭包先验证，输出文件验证后才发布payload。返回`databaseRestorePerformed:false`，它只证明备份字节已物化。

随后仍需执行既有恢复流程：SQLite完整性/外键/表身份与业务证据检查；Stoka真实隔离PostgreSQL恢复；Richer `backup-manifest.mjs verify`及`restore-production.sh`原有维护/确认/附件验证。含Richer checkpoint需要用显式物化目录传给原恢复入口，不能让旧绝对路径把恢复导向原主机。每日v3和checkpoint目录内部不添加CAS sidecar，因此不改变原验证器的精确文件集合。

## 原子性、并发与失败

单store写入串行，`.writer-lock`存在时失败退出，不按年龄自动抢锁。对象临时文件完整写入/fsync后无覆盖发布；所有对象完成并重验闭包后才发布恢复点。相同点/内容幂等，不同内容同ID拒绝。读取坏/缺对象、未知版本、非法相对路径、符号/硬链接、超预算文件均失败。上限为10,000文件、1TiB逻辑总字节和4MiB元数据；流式处理文件。

异常或进程中断可能留下未引用对象、`.pending-*`、写锁，或者link/unlink窗口中的双链接文件；失败不能被视为“绝无已发布文件”。双链接会被验证器拒绝。不要直接删除锁就继续：先确认本store无活动写者，记录原件/临时文件inode、完整hash和已有points，隔离核对后才人工处理该store的残留；工具没有自动修复、GC或删除命令。输出容器身份改变时保留现场，不清理替换后的目录。

CAS库要置于独立目录，不能嵌入原备份集合。既有备份/保留/日任务不因工具存在而切换。停用只停止显式调用，原件不受影响；旧reader保留。

## 证据与边界

`npm run test:ops`包含CAS协议单测，使用合成SQLite及正式Richer清单生产者；合成PG/tar占位字节只证明归档协议，不能代替真实数据库/附件恢复。集成验收必须包含混合格式FormDesk正式在线checkpoint经CAS复制、物化后真实API/PDF恢复，以及真实PG/附件隔离恢复。

原型6个相同+1个不同恢复点的比例不是生产节省率。原件全部保留，因此本次没有释放原有空间。CAS对象损坏会影响多个点；跨机灾备需完整复制store.json、points和全部引用objects，并在空环境验证/物化后完成数据库恢复。CAS本身不提供加密、异地冗余或生产自动启用。
