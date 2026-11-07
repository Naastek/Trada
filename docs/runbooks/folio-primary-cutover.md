# Folio 正式资料运行与恢复

Folio 已使用 primary 模式维护共同资料，飞书只接收单向备份。首次 read-model→primary 切换入口 `--folio-primary` 和 journal 的 `prepare-primary` 命令已退役，不再重新执行切换或重建批准清单。

普通升级保留 journal、原库保留目录、启动 fence 和备份绑定。完整发布使用 `--folio-read-model`；该历史参数名也用于 primary 升级，模式从现有 journal 继承，不能回退 read-model。

失败恢复使用 `--folio-read-model --recover-failed-commit <失败完整SHA>`，先核对失败候选的服务、容器和静态文件。尚未完成的历史 primary 提升仍由恢复路径继续；已经完成的库不从旧副本覆盖。保留 `primaryCutover` 的数据库和备份初始化实现，是为了处理这类历史失败现场，而不是提供新的首次切换入口。

不得删除 journal、维护门、原库、副本、任务回执或飞书快照。恢复前保留备份；已有新业务写入时禁止自动回灌旧快照。发布后核对实际完整 SHA、匿名 API 的 401、资料编号、消费者投影和备份任务读回；健康接口不能替代数据 readiness。
