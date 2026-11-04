# Folio 资料变更事件恢复

变更收件箱只保存已验证回调。队列按既有 `received_at, event_id, action_index` 顺序处理；同一 `appToken + tableId + recordId` 只处理最早未完成事件。这里保留的是接收顺序，不声称能修正上游乱序投递。

每轮最多尝试 100 条。失败后从 30 秒开始指数退避，上限一小时；八次失败后暂停该事件的自动重试。同记录的后续事件保持等待，其他记录继续处理。暂停不是删除或处理成功；重启不会清空状态。管理员恢复也不能跳过同记录更早的事件。

## 管理员操作

使用有效 PassAuth 会话和 Folio 授权访问：

- `GET /trada/folio/api/sync/change-events`：最多返回 100 条仍失败的事件，只含事件标识、动作序号、次数、退避/隔离时间和脱敏错误，不返回原始 payload。
- 先修正失败原因，再调用 `POST /trada/folio/api/sync/change-events/<eventId>/retry`，JSON 为 `{ "actionIndex": 0 }`。必须使用列表返回的真实动作序号，不猜测。响应 `retried: true` 表示解除退避并排队，不表示处理已经成功。
- 同一恢复请求在工作进程开始前重复提交返回 `retried: false`；完成事件返回 404，正在执行一轮处理时返回 409，可稍后重试。普通编辑者不能查看或恢复该队列。
- 成功处理后事件从失败列表消失；超过 100 条时，处理前面的失败后再读取列表。恢复审计写入 Folio 自有的 `folio_feishu_change_retries`，保留操作者、事件/动作和时间。

入口属于 `admin only` 运维恢复，不新增普通业务页面，不复用旧双向 `sync.run`，不直接写飞书。本功能不改变 Feishu → Folio → App 的目标，也不删除 App 本地业务配置或历史快照。

## 迁移与验收

只加 `next_attempt_at`、`quarantined_at`、查询索引及恢复审计表；不改原始 payload、已完成时间或已有 attempts。旧表首次启动和重复启动均有隔离 SQLite 回归。生产执行须另行确认备份与发布计划；本地测试不构成生产迁移授权。

```bash
npm --workspace ./backend/apps/folio run test:run -- server/feishuChangeInbox.test.ts server/feishuChangeInboxRetry.test.ts server/createApp.test.ts
```

覆盖：100 条持续失败后正常记录可推进、同记录不能越过失败队首、重启保留退避与隔离、管理员恢复后按序处理、重复回调/恢复不重复处理、旧 schema 幂等升级、普通编辑者拒绝及参数校验。

新增文字只用于操作后的错误/阻断状态，直接显示；重试策略和操作说明放在本运维文档，不增加业务页常驻说明。

## 独立发布与回退边界

本次队列优化应只与 Richer 列表组装、读取刷新治理一起发布，不依赖未提交的资料页入口或 Folio 只读主档改造。上线前须比对线上完整源码组合与候选父提交，不能只比最新单个运行目录的提交。

既有 `app-release-schema.mjs` 对本次 Folio 建表/加列和 Richer 调用链指纹变化均会拒绝按 App 发布。不能绕过 guard、删除指纹或自动追加 `--full`。完整发布会触及其他运行服务，须单独确认执行范围、现有 PostgreSQL 日志保护和维护窗口；在确认前候选只完成本地验证与提交。

发布前应保存当前及候选源码身份，停止 Folio 事件处理和同步，再通过 SQLite 在线备份接口生成停写备份，核验 checksum、quick_check 和原事件条数/幂等键。升级只添加元数据、索引和恢复审计表。既有 payload、已完成时间及原业务记录不得改写；新版本启动后核对健康、权限、队列与同记录顺序，再解除维护。

本地已验证旧 worker → 新 worker → 旧 worker → 新 worker 能打开同一升级库，完成事件不会重新处理，在线备份可校验并再次打开。该结论仅证明结构与数据兼容：旧 worker 不识别退避或隔离，会恢复旧重试行为。因此失败发布不得无条件重启旧 Folio 自动处理；应保持 Folio 停止和维护门，核查未完成队列后决定恢复旧处理或修复候选。不能用旧备份覆盖开放后的新增业务写入，也不以数据库回退代替队列状态核查。线上授权核验必须使用既有管理员/普通授权会话，不创建真实业务数据或修改飞书资料。
