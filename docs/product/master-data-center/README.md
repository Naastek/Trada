# Folio 资料中心文档

## 正式使用与运维

- [正式资料与飞书单向备份](FOLIO_PRIMARY_CONTRACT.md)说明 Folio 主写、资料编号和备份协议。
- [共同资料选用与修改记录](FOLIO_DIRECT_USE_AND_HISTORY.md)、[自动接入消费者](FOLIO_AUTOMATIC_CONSUMERS.md)和 [FormDesk 主体选用](FORMDESK_ENTITY_SELECTION.md)说明业务应用如何取用共同资料。
- [正式运行、升级与恢复](../../runbooks/folio-primary-cutover.md)、[启动屏障](../../runbooks/folio-read-model-guard.md)和[资料变更事件恢复](../../runbooks/folio-change-event-recovery.md)提供运维入口。

## 演进与兼容资料

- [飞书初始建表与导入验收](FOLIO_FEISHU_SETUP.md)和[往来集团与仓库目录演进](FOLIO_CATALOG_V2.md)保留当时的结构和迁移依据。
- [旧模式运行接口](FOLIO_RUNTIME_CONTRACT.md)和[飞书来源删除事件](FOLIO_DELETION_OPERATIONS.md)用于核对 legacy/read-model 兼容行为。生产 primary 的备份写入方向为 Folio 到飞书。

返回 [Trada 文档索引](../../README.md)或[历史资料索引](../../history.md)。
