# Folio 正式运行启动屏障接口

生产使用 primary；历史文件名中的 read-model 不代表只供旧采集模型使用。正式操作以 [正式资料运行与恢复](folio-primary-cutover.md) 为准。

工具为 `trada/tooling/scripts/ops/folio-read-model-cutover.mjs`，只依赖 Node 内建模块。正式安装由发布控制器负责；本说明不是生产执行授权。

- 独立安装 `/var/lib/trada-folio-cutover/guard.mjs`，目录与工具 root 所有且不可由应用账号修改；journal 同目录 root 所有0644，只含摘要与路径。工具拒绝 group/other writable journal。发布器必须验证目录、helper、drop-in 的所有权/权限，不能仅信环境变量。
- 使用独立 `/etc/systemd/system/trada-folio.service.d/` drop-in 的 `ExecStartPre`；不能放进会被旧 unit 还原覆盖的 release。实际 WorkingDirectory 必须为候选 release 根。helper 从 cwd 的 `.trada-release.json` 独立读取 clean `source.commit`，与 journal 许可路径/SHA一致才允许台账指定的 primary/read-model 模式启动。backend 从实际模块位置推导 release，再独立验证同一台账。
- 创建：`node guard.mjs prepare --journal <absolute-journal> --release <real-candidate> --previous <real-previous> --commit <full-SHA> --database <absolute-sqlite> --source <source-identity-sha256> --backup <backup-manifest-sha256>`。
- 推进：`node guard.mjs advance --journal <journal> --expected prepared --phase initializing`，继而 `initializing -> validating -> active`；任一阶段可进入 `recovery-required`，经明确恢复执行器核对后可 `recovery-required -> validating`。不提供删除/重置台账或回到 prepared 的接口。
- 启动：`node /var/lib/trada-folio-cutover/guard.mjs assert-start --journal <journal> --mode read-model --database <sqlite> --source <source-identity>`。不接受调用者自报 release/SHA 代替实际 cwd。backend permit 另绑定来源和库；既有 permit 每次检查重新读台账，进入恢复状态即失效。
- `verify --journal <journal>` 只检查台账完整性，不声称处于 active；检查运行许可必须用 assert-start，状态验收需另确认 journal.phase 为 active。

文件先以独占临时文件写入、fsync，再原子 rename 并 fsync 目录。进程中断时已有 journal 保留；残余 `.tmp` 不会作为许可读取。`<journal>.lock` 为互斥锁，崩溃残留会阻断修改，不自动抢占。恢复人须先确认无原执行器、保留 journal/临时文件/锁现场并核对最后持久阶段，然后只移除确认失主的空锁目录；不得删 journal 或用新 prepare 覆盖不一致绑定。初始化开始之后旧 writer 被永久拒绝，即使之后进入 recovery-required。

这不是针对 root 恶意改写的防护，也不覆盖任意绕开 systemd 手工执行旧 binary。生产保证依赖受控启动路径、安装权限及发布回滚不移除 drop-in；这些由部署整合与故障注入验证，不能由工具单测代替。

向前升级使用 `prepare-next`，参数与 prepare 相同，另加 `--expected-commit <current-active-SHA>`。只允许当前 active、来源/数据库不变、新 clean metadata SHA 与新路径均不同；保留 previousBindings 和全部历史后进入 prepared。此时 legacy 仍被历史屏障拒绝；recovery-required 不能直接重绑其他候选。普通 advance 不能回到 prepared。升级不会删除旧发布/备份，后续清理由独立保留策略决定。

故障收敛：`recovery --journal <journal>` 在同一持久锁内读取最新合法阶段并原子转为 recovery-required，已处于恢复阶段时幂等；调用方无需先读阶段，避免 read/advance 竞争。`inspect --journal <journal>` 只输出 JSON 的 phase、commit、releasePath，不输出来源或备份摘要；仅用于只读决策，后续变更仍由锁内 CAS 校验。

安全安装入口（只允许 root CLI，无测试绕过参数）：

```
node <candidate>/trada/tooling/scripts/ops/folio-read-model-cutover.mjs secure-directory --directory /var/lib/trada-folio-cutover
# 控制器在受保护目录 prepare journal 后：
node <candidate>/trada/tooling/scripts/ops/folio-read-model-cutover.mjs install-fence --journal /var/lib/trada-folio-cutover/pending.json --guard /var/lib/trada-folio-cutover/guard.mjs --drop-in /etc/systemd/system/trada-folio.service.d/90-read-model-fence.conf --runtime-env /var/lib/trada-folio-cutover/runtime.env --database <sqlite> --source <source-identity>
```

安装器逐级拒绝 symlink、非 root:root 目录、group/other 可写目录；创建新目录为 root:root 0755。已有目标必须是单链接普通文件、root:root 且不可 group/other 写。新目标采用独占临时文件、0644、fsync、rename、目录 fsync；拒绝空白、百分号、引号等 systemd 路径插值。journal/source/database 必须匹配，安装 guard 自身、环境文件，最后写 drop-in。控制器随后必须 daemon-reload 成功，再 advance initializing；安装器不调用 systemd、不自动开启数据库或改台账阶段。测试只在函数层注入临时可信根，CLI 不暴露该能力。
