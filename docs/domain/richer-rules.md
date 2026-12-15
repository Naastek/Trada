# Richer 业务规则

定义 Richer（管理会计）的不可约简财务口径与 UI 适配；通用 UI 规范见 [DESIGN.md](../../DESIGN.md)。

## 核心定位、权限与读写边界

- **与 Pacta 分工**：业务员日常履约（合同录入、订单调度、制单、业务费用 `BC-xxxxxx` 与交票投递）归 [Pacta](./pacta-rules.md)；Richer 不再作为业务员录单台。
- **读写边界**：看板与下钻只读看数；获授权的 AR/AP 五页签（总览 / 对账单 / 发票 / 收付款 / 到期提醒）对账核销与提醒结清、ERP 期初导入、月度已核实利润申报（`verified_profit_declarations`）、特殊单确认与受控条款修订可写。**5 类锁账红线**（已确认对账单/结算期间、已核销提醒、已提交利润申报、已财务确认特殊单、实绩对账费用）期间拒绝改写历史，共用 `@trada/core-db` `acquireLifecycleFinanceLocks` 双向互斥锁并在锁内复检存活态（软删/作废返 `409`）。
- **权限与 IDOR**：全站无子软件固定角色；服务端校验细分 capability 权限并叠加 PassAuth 汇报树（`subordinateAccountIds`），含收付款提醒结清记录（`listReminderSettlements`）均按可见合同/执行/费用范围裁剪返回，遵守只读模拟拒写。
- **全链路查账透视（`/api/lineage`）**：仅建在 `richer` 服务内，以起点单据（归组/合同/执行/业务费用/特殊单/对账单/发票/水单）做有界分层批量查询（上限 200 节点，同类超 5 条默认折叠汇总卡并经 `/api/lineage/group` 分页展开）；非全局视野跨越汇报树关联他组单据时，后端在 DTO 层对跨权节点及跨组拼车/合包容器执行局部遮罩，严禁暴露越权单号、整单总额或毛利。
- **多币种与缺失值**：金额强带 ISO 币种，严禁跨币种相加、排序或默认人民币；精确计算全用纯 `BigInt`/十进制（`formatMicroUnitsToMoney`，禁经 JS `Number` 浮点转换）；缺失、未覆盖与人工核实为零严格区分，禁把 `null` 静默补 `0`。

## 经营毛利、业务费用防双计与现金占用

- **经营毛利** = `销售确认收入 − 采购成本 − 本公司承担运费 − 统一业务费用 − 未获补偿的特殊损失`（不计人力/办公/租金；单份合同不称「合同利润」，经营毛利不称「净利润/贡献毛利」）。
- **统一业务费用防双计**：`other_cost_items` 采用追加式账本（实绩追平冲抵预估，跨月差记 `crossMonthCostAdjustmentAmount` 不回写历史月）；汇总与风险聚合必须复用 `@trada/core-db/richer-finance` `isCompanyContractOnlyBusinessCost` / `COMPANY_CONTRACT_ONLY_BUSINESS_COST_SQL_FILTER`，**仅计 `borne_by = 'company'` 且 `allocation_scope = 'contract_only'` 的未结净额**，严禁重复累加已计入订单快照的 `order_allocated` 费用。
- **合同嵌套与 MWAC**：`public.legal_contracts` 与 `folio.contracts` 1:1 绑定；补充协议区分 `incremental` 与 `override`（有效区间禁重叠、禁总价反算伪装单价）；采销 M2M 走 `folio.contract_supply_links`，港口/自有库存仓走 MWAC 分桶；AI 视觉识图仅出草稿不自动落账。
- **特殊损失与赔付**：独立登记于 `contract_amount_items` 不回写单价；支持无 `contract_id` 但带 `party_id` / `own_entity_id` 的独立应收物流承运商赔款（进入 AR 对账估值、到期提醒与经营毛利/月度核实利润冲回）。部分签收（`partial_receipt` / `damaged_loss`）下，销售收入与客户 AR 统一按实签量、上游采购成本与应付统一按原实提量，中间差额直入当单经营毛利损耗；应付物流费货损扣减（`:claim` 抵扣分录）同步扣减应付物流估值、当单成本与月度核实运费；防双计跳过（`variance_resolved_amount_item_id`）仅跳过已由实收缩量体现的销售减收/可退货采购减付，绝不误跳物流追偿应收或自担货损项。
- **最大现金占用** = `max(0, 截至日累计预计流出 − 截至日累计预计流入)`（按 `Asia/Shanghai` 同日合并，不把「应收减应付」冒充峰值；缺锚点日期单列缺口不编造日期）。
- **Pacta 零金额回写**：核心核销事务内原子回写 `pacta.order_finance_status_projections`，仅含离散微状态与锁定/逾期布尔，严禁回传任何金额、税额或比例。

## UI 适配

- 「客户业务」（原「合同归组」，URL `view=business` 保持兼容）原位替换为与 Pacta 100% 单源统一的客户业务全景工作台（含左栏客户名录、12px 占比色带、销售/配套采购双区表与 `960px` 满宽单表订单/费用抽屉及内嵌「业务往来链路」大弹窗 `GET /api/customer-business/lineage`，采用顶栏可切换子业务归属横幅 + 三栏零跳动无框台账，按真实单据证据展示采销与送货仓配对、多车累加供货吨数及费用分摊明细，日常写操作经带上下文的「在 Pacta 办理 ↗」深链承接），同时保留 L2a `DocumentTabsBar` 并行开合多归组财务详情与「业财链路」全宽透视页签；「合同与业务」下紧随新增独立全幅子菜单「业务链路看板」（`?view=businessLineage`，共用 `<CustomerBusinessLineageBoard>` 与 `GET /api/customer-business/lineage-options`），支持单行 `32px` 筛选栏与合同状态分段器联动过滤三栏、「全部客户」默认 0 额头真全览（第 3 栏卖出合同支持点击客户切入）、单客户单行瘦身额头（多签约主体折叠、单子业务内联去重、多子业务 `34px` 极简底线页签与 `Escape` 取消聚焦）、跨多客户单据/备货单 `38px` 诚实提示细栏，以及零跳动三栏原地聚焦（严格遵循汇报树范围裁剪、受限全览整包费用防越界与跨客拼车无可见销售送货仓脱敏）；「履约核算」用 L2b `WorkspaceTabsPage`；「应收应付」（`?view=finance`）提供总览 / 对账单 / 发票 / 收付款 / 到期提醒（`subview=reminders`）五页签，到期提醒行支持直接跳转预填新建对账单或登记收付款，凭证抽屉、合同详情与履约台账提供宽幅右滑全链路透视抽屉；「经营透视」（`?view=analysis`）内置「经营毛利分析」与「月度核实利润」双模式切换，整合预估经营毛利 vs 月度已核实利润对比与五项成本费用核实留证弹窗；多币种金额拆卡或并列展示（如 `1,234.00 CNY / 56.00 USD`），空值显示 `—`。
