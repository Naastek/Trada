# Stoka 订单线与计划线拆分落地方案

> 本方案已于 2026-06-11 落地，stoka-rules.md 已按第 7 节清单同步修订；当前权威口径以 [docs/domain/stoka-rules.md](../domain/stoka-rules.md)、`frontend/apps/stoka/` 和 `backend/apps/stoka/` 代码为准。

- 适用范围：`frontend/apps/stoka/`、`backend/apps/stoka/`
- 决策日期：2026-06-10
- 目标读者：业务确认者、实施工程师、review agent
- 业务规则：[docs/domain/stoka-rules.md](../domain/stoka-rules.md)
- 配套流程图：[stoka-business-flow.md](stoka-business-flow.md)

---

## 1. 背景与目标

当前「客户订单 + 客户计划共同扣库存」的口径有四个已核实的问题：

1. 订单预扣计划线库存：`calculationEngine.ts` 的 `reserveCustomerOrders` 在计划分配前原地扣减库存/船期安排桶。进行中月份里，订单先扣库存、整月计划量又全额参与需求，同一笔真实消耗被计两次，结果过度保守。
2. 计划读取无日期过滤：`listCustomerPlanDemandRows` 只看 `status = 'active'`，过期计划仍按 `plan_start_date` 进计算并直接生成 `current_shortage`。
3. 仓库库存页只读 `plan_start_date >= today` 的计划，进行中计划被整体排除，与计算服务口径不一致。
4. 全盘透视/库存走势用 `max(计划量 - 订单量, 0)` 做数量去重（`inspectionService.ts`），订单和计划在数量维度互相抵扣，口径难以解释。

目标：拆成两条独立计算线，订单和计划只做对比展示，不做数量抵扣、不重复计需求。

1. **订单线**：只判断真实订单（posted）是否会导致当前/近期断货；临时加单立即进入这条线。
2. **计划线**：只判断计划结合当前库存和船期安排后，船期安排是否连续；备货要求从「计划开始日整月 ready」放松为「按周线性、逐周 ready」。
3. **时间接管**：订单覆盖到的日期段接管对应计划段；接管段退出供应计算，转为「计划 vs 实际叫货」准确性对比。

## 2. 已确认业务决策

| 编号 | 决策 |
|---|---|
| D1 | 订单线与计划线独立计算，只做对比展示；任何环节不得做数量维度的抵扣或叠加。 |
| D2 | 订单覆盖在 `大仓 + SKU` 桶内对全部客户订单按出货日期全局累计；客户只是预警归属和展示维度，不参与排序分组。 |
| D3 | 计划备货要求从「计划开始日整月 ready」改为「按 ISO 周线性拆分、每周开始前 ready 当周份额」（2026-06-10 选定方案 2「逐周」）。 |
| D4 | 订单按时间接管计划：对每个 `客户 + SKU + 大仓`，接管线 `horizon` = posted 订单的最晚出货日期；计划在 `[planStart, horizon]` 段退出供应计算，`(horizon, planEnd]` 尾段按整周期日速率留在计划线。 |
| D5 | 过期计划（`plan_end_date < today`）不参与当前计算，只保留在计划列表和历史视图。 |
| D6 | 过期订单（`outbound_date < today`）保留历史，不进入订单覆盖计算。 |
| D7 | 订单线只精确匹配订单 SKU，不走备选产品分配；备选产品分配器仍只服务计划线。 |
| D8 | 订单覆盖预警窗口维持 `p1LeadDays`（默认 14 天，近两周）；窗口外的未来订单缺口不生成预警。 |
| D9 | 周拆量是派生计算口径，按吨保留三位小数，不受整箱箱规约束；箱规仍只约束存储的计划、拆分和订单记录。 |
| D10 | 叫货率（计划准确性）对比使用未放大计划量 `split_qty_ton`；供应连续性模拟和补货需求使用 120% 放大量 `buffered_qty_ton`；预测余量走势出库使用未放大量（沿用现有约定）。 |
| D11 | 计划/订单读取口径收口为两个共享查询助手；所有消费方（计算服务、仓库库存、全盘透视、库存走势）不得自写过滤条件。 |
| D12 | 计划生命周期状态由后端确定性派生，优先级：`已过期 > 已接管 > 进行中 > 未开始`。 |
| D13 | 不需要数据库结构迁移；`alerts.alert_type` 是文本字段，新增 `plan_supply_shortage` 即可（`order_coverage_shortage` 已存在）。 |

## 3. 非目标

- 不做客户级「前重系数」参数（月初提货比例偏高的客户）；先靠 120% 放大量、订单线近期兜底和叫货率指标观察，确有需要再加。
- 不改库存权威（`inventories`）、箱规、船期安排参数、备份和操作日志等既有规则。
- 不让订单生成补货需求；补货清单仍只来自计划线。
- 不做历史数据迁移；新口径自下次计算批次起生效。

## 4. 计算口径定义

### 4.1 订单覆盖线

输入：`posted && outbound_date >= today` 的客户订单（`actual_pickups`），当前可用库存与船期的独立副本（不得改动计划线使用的桶）。

```text
按 大仓 + SKU 分桶；桶内全部订单按 出货日期, id 全局排序
逐单消耗：先扣当前可用库存，再扣 入仓可发货日 <= 出货日期 的船期量
缺口 = 订单量 - 该单可消耗量
缺口 > 0 且 daysBetween(today, 出货日期) <= p1LeadDays
  → order_coverage_shortage 预警（风险等级按 riskLevel 推导，归属订单的客户/大仓/SKU/出货日期）
```

订单线不写计划缺口、不生成补货需求、不修改计划线任何输入。订单保存不拦截，保存后由预警表达风险（订单页按 `客户 + 大仓 + SKU + 出货日期` 覆盖键关联展示）。

### 4.2 时间接管规则

```text
对每个 客户 + SKU + 大仓：
  horizon = posted 订单的最晚出货日期（含过去日期；无订单则视为无穷早）
对每个计划拆分：
  接管段 = [planStart, min(horizon, planEnd)]      → 退出供应计算
  对比段 = [planStart, min(max(horizon, today - 1天), planEnd)]
           （已被订单接管或已成为过去的部分）
  剩余有效区间 = [max(planStart, horizon + 1天, today), planEnd]
           （为空则该拆分完全退出供应线）
叫货率 = 对比段内 posted 订单合计 / (split_qty_ton × 对比段天数 / 周期总天数)
```

接管是日期截断，不是数量抵扣：订单数量永远不减计划数量，订单覆盖到的日期截断计划的时间范围。接管段计划份额与实际订单的差额是准确性信号，不是供应需求；客户少叫导致的多备库存由现有 overstock/DOS 预警接住。

生命周期状态（后端从 `status + planStart + planEnd + horizon + today` 派生）：

| 状态 | 条件 |
|---|---|
| 已过期 | `planEnd < today` |
| 已接管 | `horizon >= planEnd` |
| 进行中 | `planStart <= today <= planEnd` |
| 未开始 | `planStart > today` |

部分接管（`horizon` 落在周期内）不单设状态，由剩余有效区间和接管段量在 UI 上表达。

### 4.3 计划供应连续性线

输入：`status = 'active' && plan_end_date >= today` 的计划拆分，经 4.2 截断后剩余有效区间非空者。

```text
r = buffered_qty_ton / 计划周期总天数      （整周期日速率，不按剩余区间重摊）
对剩余有效区间内每个 ISO 周 w：
  需求点日期 Dw = max(w 周一, 剩余区间起点)
  需求点份额 = r × |Dw .. min(w 周日, planEnd)| 的天数
  可用供应 = 当前可用库存 + Σ 船期安排(入仓可发货日 <= Dw)，按日期顺序逐点累计消耗
首个 供应不足的周需求点：
  风险日期 = Dw，缺口 = 份额 - 可分配量
  → 计划类 shortage、补货需求（到仓截止 = 所在 ISO 周周一）、plan_supply_shortage 预警
```

实现要点：

- 每个拆分由「1 个需求点（计划开始日）」改为「N 个周需求点（首个不完整周的需求点为剩余区间起点，其余为各周周一）」，仍走 `planSubstitutableAllocation` 备选产品分配器；补货桶本就按 ISO 周聚合（`replenishmentPeriod`），结构不变。
- 未来计划（未开始、无接管）同样按周线性：月初只需第一周份额 ready，备货压力从「月初压整月」变成「按周滚动压一周」。
- 周拆为计算口径，不要求整箱（D9）。

### 4.4 工作台与页面口径

- **全盘透视 / 库存走势**：删除 `max(计划量 - 订单量, 0)` 去重公式；预测出库 = 当日 posted 订单 + 未接管计划尾段当日线性份额（未放大量）。计划量不再整笔记在 `plan_start_date` 单日，趋势响应的 `planPostingMode` 由 `'plan_start_date'` 改为 `'linear'`。单元格对比展示：计划量 / 已转订单量 / 叫货率 / 生命周期状态。
- **客户订单页**：保留实时新增/编辑，保存不拦截；展示 `有效 / 已过期` 与订单覆盖风险（关联 `order_coverage_shortage`）。
- **客户计划页**：展示四态生命周期；默认显示未开始、进行中和已接管，已过期可筛选查看；指标列含计划量、放大量、接管进度（horizon）、叫货率、船期安排、供应缺口、风险日期。
- **供货总览 / 补货清单**：订单风险归入「订单履约/当前断货」（`order_coverage_shortage`），计划风险归入「船期安排连续性/补货」（`plan_supply_shortage` 与计划类缺口）；补货清单只来自计划线。

算例（贯穿验证用）：6 月计划放大后 1200 吨（30 天，r = 40 吨/日），今天 5 月 20 日，客户已给订单至 6 月 10 日共 350 吨。订单线对 350 吨按日期模拟近期覆盖；计划线 6/1–6/10 被接管退出，尾段 6/11–6/30 共 800 吨按周做连续性模拟；对比段计划份额（未放大口径折算）vs 350 吨订单得出叫货率。月初不再要求 1200 吨整月 ready。

## 5. 实施步骤

1. **修订业务规则文档**：按第 7 节清单改写 `docs/domain/stoka-rules.md`，并在本文标注完成。
2. **共享查询助手（先行，带单元测试）**：
   - `listPlanSupplyInputs(client, { today })`：customerPlan 模块，扩展自 `listCustomerPlanDemandRows`，返回拆分行 + `planStartDate / planEndDate / horizon / remainingStart / lifecycleStatus / splitQtyTon / bufferedQtyTon`。
   - `listOrderCoverageInputs(client, { today })`：actualPickup 模块，封装 `posted && outbound_date >= today`，附带每个 `客户 + SKU + 大仓` 的 horizon（一条 `max(outbound_date) group by` 查询）。
3. **引擎改造**（`calculationEngine.ts`）：
   - `reserveCustomerOrders` 纯函数化：在独立副本上模拟，输出 `order_coverage_shortage`，不再改动共享桶。
   - 计划需求展开为周需求点；缺口走 4.3 公式，新增 `plan_supply_shortage`；`runCalculation` 的 alert 清理列表加入该类型。
4. **读取方迁移**：
   - `calculationService`：计划/订单读取改用两个助手（修掉过期计划进计算）。
   - `warehouseInventoryService`：内联计划查询改用助手（修掉进行中计划被排除）。
   - `inspectionService`：计划/订单窗口查询改用助手；删除两处 `max()` 去重；趋势出库改线性口径。
   - `coverageService`：从计算结果派生，验证周期单元格只含计划线缺口、订单预警归入订单履约即可。
5. **页面表达**：按 4.4 调整客户订单页、客户计划页、全盘透视、库存走势、供货总览和补货清单。
6. **验证**：分别运行 Stoka 前端和后端工作区的 `npm run test:run`、`npm run lint`、`npm run build`。

## 6. API / 类型

- 不需要数据库迁移（D13）。
- `CustomerOrderInput` 只进入订单覆盖计算；`acceptedProductIds` 对订单线无效（D7）。
- 新增 `PlanSupplyInput`（共享助手返回类型）：`splitId / customerId / warehouseId / productId / planStartDate / planEndDate / splitQtyTon / bufferedQtyTon / horizon / remainingStart / lifecycleStatus`。
- `CustomerPlanRow` 由后端返回 `lifecycleStatus`（四态，D12），各页面不再重复做日期判断。
- `ForecastWarning` 复用，文案改为计划供应连续性表述，不再暗示订单抵扣计划。
- 全盘透视响应：`planPostingMode` 改 `'linear'`；`uncoveredPlannedQtyTon` 保留字段名、语义改为「未接管计划尾段份额」（实施时选定：改语义不改名），前端展示文案同步改为「计划尾段 / 未接管计划尾段」。

## 7. stoka-rules.md 同步修订清单

落地时逐条改写，避免规则漂移：

- 「客户计划线」定义：删除「计算时要求计划开始日库存覆盖整周期计划量」，改为周线性连续性 + 时间接管。
- 「客户订单预测线」定义：删除「预测占用」，改为独立订单覆盖线；「近两周覆盖预警」保留（D8）。
- 「实时库存与消耗速率」节：「计划补货缺口按客户计划开始日……计划开始日库存应覆盖整周期计划量」改为周粒度口径。
- 「默认分配规则」第 2、3 条：「客户订单按出货日期预测占用库存」「客户订单优先于客户计划」改写为两线独立 + 时间接管。
- 「计算引擎」步骤 4、5、7、8：整月判断改周线性；订单预占改独立模拟；预警类型补 `plan_supply_shortage`。
- 「UI 风格」全盘透视条目：预测余量口径 `客户订单 + max(客户计划 - 客户订单, 0)` 改为「全部未来订单 + 未接管计划尾段线性消耗」。
- 新增条目：时间接管规则与 horizon 定义、计划生命周期四态、叫货率指标口径（D10）、过期计划/订单的处理（D5/D6）。

## 8. 测试计划

单元测试：

- 订单覆盖：同一 `大仓 + SKU` 多客户订单按出货日期全局累计，不按客户分组重复计库存（D2）。
- 订单线在独立副本上模拟，计划线可用库存不受订单影响（D1）。
- 过期订单不进订单覆盖；过期计划不进供应计算（D5/D6）。
- 接管截断：horizon 在周期内/早于周期/晚于周期三种位置的剩余区间和生命周期状态。
- 周线性确定性：同输入同输出；周需求点合计 = 剩余区间份额；周拆不取整箱（D9）。
- 船期在风险周周一前入仓可覆盖缺口，晚于则生成 `plan_supply_shortage`。
- 订单覆盖预警仅在 `p1LeadDays` 窗口内生成（D8）。

集成测试：

- 实时新增临时订单 → 触发订单覆盖预警，计划线缺口和补货需求不变。
- 保存客户计划 → 返回周连续性口径的 `forecastWarnings`。
- 同一客户/SKU/大仓同时有计划和订单 → 需求不重复计算（接管而非叠加）。
- 同一计划在计算服务、仓库库存、全盘透视三处可见性与生命周期状态一致（D11 收口验证）。
- 补货清单只含计划线缺口；订单覆盖缺口归订单履约。
- 叫货率：对比段订单合计与未放大计划份额的比值正确。

前端测试：

- 订单页显示有效/过期与覆盖风险。
- 计划页四态展示与默认筛选（已过期默认隐藏）。
- 计划风险文案为「船期安排连续性」，订单风险文案为「订单覆盖」。

## 9. 假设与边界

- `today` 继续使用服务端 date-only 口径。
- 接管只认 `posted` 订单；`cancelled / deleted` 不参与 horizon。
- 周 = ISO 周（周一起算），与现有 `replenishmentPeriod` 一致。
- 临时加单保存后立即进入订单线并推进 horizon，不修改计划记录。
- 当前库存仍以「当前库存」模块为权威；两条线都只做风险预测，不自动扣减库存。
- 线性假设的已知风险：前重型客户第一周份额可能被低估；由 120% 放大量、订单线近期预警和叫货率指标兜底（见非目标）。
