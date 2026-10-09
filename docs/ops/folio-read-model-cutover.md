# Folio 单向主档切换与回退门槛

本文件是发布准备清单，不代表已切换或批准任何生产维护。候选正式index已支持受持久许可约束的read-model，默认仍为legacy；线上尚未切换。不得把 NODE_ENV 改成 development 来绕过生产拒绝，也不得伪造旧 folio-v2-pending.json：该工具验证的是历史目录/SKU迁移，不适用于本次读模型。

## 业务边界

五类主档由飞书原生录入，Folio只读采集、校验和发布，各App保留本地选用、业务字段、稳定ID映射与历史快照。Expenses报销审批、重提及其业务附件写飞书已获确认，使用独立adapter/凭据/审计；不得因此恢复主档写入或Folio主档附件上传。联系人不能从仓库联系人字段自动转换为主体联系人；没有明确来源时保留本地联系人能力。

## 上线前必须形成的证据

1. 对应候选完整SHA与工作区清单；现有源身份、所有Folio ID/来源映射/基线/业务历史摘要，以及local-only/pending/uncertain/conflict盘点。不要在报告输出资料正文或凭据。
2. 合成隔离库验证全批校验/原子发布、真实消费者router的CAS/失败重试/回执丢失/业务字段保留；另以已有真实元数据/汇总及经批准的最小范围证明当前资料契约。完整生产SQLite下载不是必要条件；如需正文，先明确脱敏、用途、保留和清理，不能把合成测试标成真实源验证。
3. 停写后SQLite在线备份、校验与恢复演练；PG备份需一致性快照。绝不裸复制运行中的SQLite主文件。
4. 运行时显式读模型入口及能力隔离、定时采集/错误恢复、真实身份鉴权、旧writer关闭证明。候选已提供 `FOLIO_BACKGROUND_MODE=paused`，覆盖启动/定时/关闭及HTTP写入口；它不跳过DDL，也不能阻止旧binary。正式read-model生产装配只构造窄读客户端并校验持久许可；paused不替代该装配。启动/就绪/撤销/旧binary门槛须以专项验证为准。
5. 持久切换台账与独立于旧binary的启动阻断：绑定候选SHA、原发布、备份摘要、源身份、阶段和允许启动的候选路径。发生异常时保留维护，禁止自动启动旧Folio。候选已增加独立root控制台账、drop-in与正式full路径；失败不走普通full回滚、不清理证据。必须完成故障注入验证再发布。
6. 已审共享工具版本与全部App维护/备份覆盖、日志10m×3保护；只更改hash而不审差异不是通过门禁。

## 窗口内顺序（仅在上述门槛通过并批准后）

- 与其他共享服务器项目协调独占发布窗口；只有一个Trada发布执行器。不要创建或解除其它项目的锁。先确认部署锁空闲、无pending状态和生产源码组合未漂移。
- 通过正式launcher准备候选及备份。混合工具/业务需同SHA先tools-only后业务；本次存在schema变化，普通app范围会被阻断，是否full必须列明实际服务范围并确认。
- 进入经验证的Trada维护门后，停止旧Folio，等待其退出及进行中的任务结束；记录停止前后来源请求类别、队列/记录摘要。HTTP维护不能代替停后台worker。
- 在旧writer不可再启动的保护下执行批准的增量初始化，检查历史payload、ID、映射、版本与快照未覆盖。用候选只读模式启动；不要手动调用sync.run，也不要自动恢复原有双向定时器。
- 验证匿名401、授权边界、采集状态、单域消费者投影和故障恢复。仅在数据、权限、后台能力和独立公网版本证明都通过后解除维护；Expenses独立审批写入不被主档切换关闭。

## 可执行的故障收敛动作

下列命令仅供取得维护窗口的唯一执行器使用，不能在准备阶段运行。它们只停止处理，不恢复数据库或启动旧版本：

```bash
sudo systemctl stop trada-folio
if sudo systemctl is-active --quiet trada-folio; then
  echo 'Folio is still active; stop recovery and investigate' >&2
  exit 1
fi
sudo systemctl show trada-folio --property=ActiveState --property=SubState --property=MainPID
```

此后保持既有维护门和切换台账，不删除pending标记，不清理候选/备份，不执行旧sync或事件重试。按故障阶段处理：

|阶段|回退动作|禁止事项|
|---|---|---|
|首次迁移前，生产库与来源均未变化|在正式发布器原有回退流程中恢复前一源码/静态/配置；确认与停写快照一致后才按获批运行策略恢复服务|不能把未经验证的候选库替换生产库|
|增量schema已开始，尚未开放|保留新增结构与全部队列，优先修复候选并向前完成；Folio继续停止，其他服务只能由正式控制器按已验证分支恢复|旧worker不理解退避/隔离，不能因能打开库就自动重启|
|已开放或消费者已写入|重新维护并停止处理，保留新写入和审计；对比源/发布/投影版本后前向修复|禁止用旧备份覆盖新业务写入、删除事件或把quarantine标processed|

只有单独批准恢复数据、证实停写后没有需保留的新写入、校验备份完整且完成恢复演练，才可考虑数据恢复；本计划不包含默认覆盖数据库的命令。旧writer恢复会违反单向主档目标，需另作明确业务决定，不能作为隐含回退。

## 必须先通过的故障注入

备份失败、首列DDL后失败、索引失败、候选启动失败、权限验证失败、维护解除失败、执行端断连；均要求维护及台账保留、旧writer不起、原始事件不丢、重复执行幂等、日志上限不丢。预算超时应停止扩大动作并报告，不能跳过门禁赶窗口。

## 当前候选显式入口

正式命令（仅获准的生产执行者在窗口内执行）：`npm run deploy:production -- --confirm-production-head <完整SHA> --folio-read-model`。这隐含full范围，不能作为小范围发布。混合工具/业务仍须按现有同SHA tools-only审批与基线门禁先行，不绕过。

控制器用实际停写后的quiesced manifest摘要绑定台账；root安装的 `/var/lib/trada-folio-cutover/guard.mjs`、`pending.json`、`runtime.env` 和 `trada-folio.service.d/90-read-model-fence.conf` 独立于候选目录/原unit。先加载屏障再许可initializing。台账为active时后续候选可prepare-next，保留旧绑定与不可撤回的writer禁令；pending/recovery不自动重绑，需核对保留证据后按同候选恢复。

全量schema检测器目前未覆盖Folio，不能拿它的绿色结果替代Folio专门启动/DDL事务回滚/历史ID测试。所有新台账与表均为增量；未授权任何数据恢复或历史表删除。
