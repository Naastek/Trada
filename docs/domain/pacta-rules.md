# Pacta 业务规则

定义 Pacta（合同履约）的不可约简履约口径、零金额财务隔离与 UI 适配；通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

## 业务口径与财务可见三层边界

- **核心定位**：业务员 100% 日常履约闭环主工作台（合同录入与管理、订单发运 `PD-xxxxxx`/`PV-xxxxxx`、同源制单、统一业务费用 `BC-xxxxxx` 与货损差额、按卡批量交票协同）。未指派物理仓显式标「待定仓库」；`deriveExpenseAttribution` 按「订单→合同→归组」唯一推导，跨多归组留空不猜。
- **严禁读取 Richer 财务敏感表（`public.*` / `public.ar_ap_*`）**，按三层服务端强制校验权限与汇报树（`subordinateAccountIds`）：
  1. **授权商业条款**：合同报价与条款仅对具备商业条款权限账号开放；
  2. **费用原始输入**：统一业务费用与货损差额受费用细分权限控制，锁账期拒绝在 Pacta 改写历史；
  3. **普通业务员履约视图与交票协同**：仅读写 `pacta.*` 与只读 `pacta.order_finance_status_projections`（由 `fulfillmentDtoWhitelist.test.ts` 锁死），**零单价、零总额、零逾期金额、零税额、零毛利泄露**，仅回显零金额离散微状态与协同布尔；1B 识票不返回任何金额/税额，本人原件仅提交人可读。
- **零金额有界履约进度链路（`GET /api/fulfillment-lineage`）**：严禁引入 `@trada/core-db/richer-finance` 或查询 `public.ar_ap_*` / `profit_snapshots`，按起点单据分层有界查询（默认展示前 5 笔发运单 + 汇总折叠卡按需展开），严格执行交票 P0-1 本人隔离、无费用金额/无 `currency` 键、以及一采多销跨集团 IDOR 剪枝。
- **30 天回收站与删除红线**：未触及 5 类 Richer 财务锁定时可软删入 30 天回收站（共用 `acquireLifecycleFinanceLocks`）；作废批次衍生核算保持 `deleted_reason = 'batch_cancelled'` 恢复绝不复活；满 30 天或已清理合同标记 `purged_or_expired` 仅允许解绑恢复为待归属；单条「立即彻底删除」与「清空回收站」必须走 `confirmMode: 'hold'`；`PD`/`PV` 序号单调递增永不回退；财务拦截 `blockers` 严格零金额脱敏。

## UI 适配

- `contract-entry` 与 `draft` 切页保活防丢草稿；三处 L2a `DocumentTabsBar`（合同录入、合同管理、制单台）严禁跨左侧 L1 混跳。
- 制单台复用 `frontend/integrations/logisticsDocumentPreview` 固定 `1080px` 横版 A4 纸面（`/` 缺值、`YYYY/MM/DD`、居中排版）与底部粘性交付坞；不接入 `DynamicSummary`。
- 「合同管理」原位升级为「客户业务」全景工作台（与 Richer 共用 `frontend/integrations/customerBusiness` 与 `@trada/core-db/customer-business`）：左栏可折叠客户名录 + 底部「备货与公共采购 / 待确认归属」兜底池；右主画布含 12px 销售占比色带（吨数单条 / 多币种含税额自动分条，点选子业务不改 100% 分母）与销售/配套采购双区表（采购关联严格按 `已履约` / `预占` / `关联` 三级单据证据标注，绝不把同组无配货合同误标「供」），点击合同或子业务胶囊滑出 `960px` 满宽单表订单/费用抽屉（完整展开多合同拆分与费用分摊明细，无权外单严格脱敏）；并在子业务、合同行及抽屉顶栏内嵌四环「上下游链路」大弹窗（`GET /api/customer-business/lineage`，左采 — 中单拆分与预占 — 右销与补充协议 — 子业务与客户集团 100% 总归属，支持逐级展开与锚点重查）；行操作收口为点击明细 + 右键/`Shift+F10`/`…` `FloatingPopover`（完整保留多合同保活页签、拖拽移组与 30 天回收站）；非管理员空授权客户集团列表严格返回空集，跨集团拼单费用遮罩整票总额。
- 「合同与业务」导航下新增独立全幅子菜单「业务链路看板」（`?view=business-lineage`，与 Richer 共用 `<CustomerBusinessLineageBoard>` 与 `<CustomerBusinessLineageCanvas>`）：采用单行 `32px` 筛选栏（含顶栏合同状态分段器联动过滤三栏单据）+ 按视角自适应瘦身额头（「全部客户」真全览默认 0 额头直入三栏并在第 3 栏卖出合同提供客户一键切入；单客户单行瘦身额头自动折叠多家签约主体为 `N 家签约主体`、仅 1 块子业务时内联显示去重、≥2 块子业务采用无框 `34px` 底线页签并支持单据聚焦反向归属高亮与 `Escape` 取消聚焦、无费用时不占空位；跨多客户采购单/拼车发货单或未配销备货采购单以 `38px` 细栏诚实列出涉及客户切入链接，绝不张冠李戴）+ 三栏零跳动无框发丝线台账（① 买进合同/现货仓以采购合同名为主标题 → ② 发货订单以送货仓库+吨数为主标题并直出采销路线与费用 → ③ 卖出合同以销售合同名为主标题，点选任一单据原地降噪不删行、固定槽位展示多车累加供货吨数，未知吨数不伪造偏小汇总），严格遵循 `CustomerBusinessScope` 权限裁剪、受限全览整包费用防越界与跨客户拼车送货仓脱敏红线。
