# Folio 业务规则

定义 Folio（资料）的共同主数据口径、合同删除红线与 UI 适配；通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

## 业务口径与边界

- **共同主数据（Core PG `folio.*`）**：维护集团（`FG-xxxxxx`，管理归总层、非签约方、无税号）、法律主体（`FE-xxxxxx`，两层：多选角色 `我方/客户/供应商` + 选供应商必选供应商细分 `货品/物流/仓储` 及允许新增）、产品与规格、严格隔离的「库存仓」与「客户地点」、联系人、「企业印章 / 个人签名」及底层合同主档（`FC-xxxxxx`）。新制单与签约仅选 `FE-xxxxxx`，`FG-xxxxxx` 仅历史只读兼容。
- **细分权限与版本快照**：开通 Folio 不等于拥有编辑权，服务端按 `capabilityPolicy.ts` 校验细分能力与只读模拟拦截；资料修改与审计同事务落库，业务首次保存固定版本快照不静默替换历史引用。原合同号已合入 `title`，界面不再展示独立原编号字段。
- **合同删除、30 天回收站与物理清理**：与 Pacta/Richer 共用 `acquireLifecycleFinanceLocks`；存在未删子合同、活跃 Pacta 订单或 5 类 Richer 财务红线时一律返 `409` 且 `blockers` 零金额脱敏；30 天内可恢复，满 30 天逻辑不可恢复；手动「立即彻底删除」与「清空回收站」走 `confirmMode: 'hold'`；附件经 `folio.file_cleanup_jobs` 异步安全解耦删除，`FC-xxxxxx` 单调递增永不复用。

## UI 适配

- 资料表统一走 `FolioCatalogTable` / `DataTable` + 单轨 `TableToolbar`（`SearchField` + 无标签 `ChoiceSelectControl`，筛选绝不升格顶层 Tab）；双路 `SyncStatusBar` 与删除通知沉入底部粘性交付坞（`.folio-delivery-dock`）。
- 规格净含量/净重按「数值 + 空格 + 同行单位」原样展示（不强补尾零）；缺失值统一 `—`；编辑抽屉含 dirty 未保存保护与 401 会话硬门禁。
