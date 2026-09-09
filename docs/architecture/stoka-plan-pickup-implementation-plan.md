# Stoka 客户计划 + 实际提货落地方案（历史版）

> 本文记录 2026-05-06 的历史落地方案，其中“客户计划拆到客户 DC、再映射大仓”的部分已于 2026-05-07 被港口大仓直拆方案取代。当前权威规则见 [docs/domain/stoka-rules.md](../domain/stoka-rules.md)，当前使用说明见 [docs/user/stoka-user-guide.md](../user/stoka-user-guide.md)。旧「三档需求」方案也已经废弃，不再作为实现依据。

- 适用范围：`frontend/apps/stoka/`、`backend/apps/stoka/`
- 决策日期：2026-05-06
- 目标读者：业务确认者、实施工程师、review agent
- 配套流程图：[stoka-business-flow.md](stoka-business-flow.md)
- UI 规范：[trada/docs/ui/trada-ui-design-system.md](../../trada/docs/ui/trada-ui-design-system.md)

---

## 1. 目标

Stoka 的需求与库存计算改为两条业务线：

1. **客户计划线**：客户给未来一段时间的计划量，通常 2-3 个月。Stoka 按客户、SKU、起止日期录入计划量，拆到各客户 DC，再映射到每个 DC 唯一绑定的大仓，计算补货需求、缺口和船期安排。
2. **实际提货线**：客户给实际要提货的量。Stoka 只用于校验该提货在我方大仓出库日是否有库存、记录提货量、驱动库存趋势和缺口预警；不做合同、提单、订单流转或调拨流程。

核心目标：

- 用实际库存、已入仓船期安排和已录入实际提货计算缺口。
- 客户计划只做补货和预警基准，不再和实际提货做三档覆盖。
- 所有吨数必须能按 SKU 箱规换算为整数箱。
- 删除备用仓概念；每个客户 DC 同一时间只绑定一个服务大仓。
- 在看板里用折线图展示单个 SKU 在选定时间段内的计划、实际提货和库存余量走势。

## 2. 已确认业务决策

| 编号 | 决策 |
|---|---|
| D1 | 旧三档数据直接删除；软件未投入使用，不做历史迁移兼容。 |
| D2 | 每个客户的每个 SKU 单独录入，每次仅查看或编辑一个 SKU。 |
| D3 | 客户计划必须包含起止日期；默认按日平均分摊，不以月为默认颗粒度。 |
| D4 | DC 拆分合计必须完全等于计划总量。 |
| D5 | 计划量、DC 拆分量、实际提货量都必须符合 SKU 箱规，不能出现小数箱。 |
| D6 | 合同与 Stoka 无关；Stoka 内的实际提货不绑定合同。 |
| D7 | 实际提货日期指我方大仓出库日期。 |
| D8 | 实际提货库存不足时不允许保存；用户需要先手动修改大仓库存，再保存提货。 |
| D9 | 实际提货可以吃掉安全库存；安全库存就是为这类提货波动准备的。 |
| D10 | 所有船期库存都是为提货准备的；只要在出库日前已入仓，即可参与提货校验。 |
| D11 | 备用仓概念彻底删除。调货不做独立流程，调货后由用户手动修改对应大仓库存。 |
| D12 | 船期安排流程固定为：预计到港时间 -> 预计清关完成时间 -> 预计 CIQ 发证时间 -> 预计入仓时间。 |
| D13 | 清关和 CIQ 发证按工作日计算，支持中国节假日和调休工作日。生产、海运、港到仓默认仍按自然日。 |
| D14 | 计划安全库存默认 120%，按每个 DC 单独放大；UI 同时显示每个 DC 放大量和总放大量。 |
| D15 | 检视看板必须提供单 SKU 趋势折线图：已提货日波动、计划提货走势、库存余量走势。 |

## 3. 非目标

- 不做合同管理。
- 不做提单安排。
- 不做客户订单状态流转。
- 不做自动调货建议或调货执行模块。
- 不做 ML 需求预测。
- 不把 Stoka 业务数据放入 platform/auth 或 `trada/foundation/shared/`。

## 4. 核心业务对象

### 4.1 客户计划

客户计划表示客户对某个 SKU 在未来一段时间的预计提货需求。

建议表：

```text
customer_plans
  id
  customer_id
  product_id
  plan_start_date
  plan_end_date
  total_qty_ton
  total_box_qty
  planning_buffer_pct default 120
  source manual/import
  status active/cancelled
  created_by
  created_at
  updated_at
```

规则：

- `customer_id + product_id + plan_start_date + plan_end_date` 是业务查看主键，但不强行唯一；允许重录，旧计划直接删除或取消。
- `total_qty_ton` 必须能换算为整数箱。
- 默认每日计划量 = `total_qty_ton / 日期天数`，用于趋势和补货计算。
- 箱规校验使用产品主数据中的箱规字段，不能前端自行写死。

### 4.2 客户计划 DC 拆分

计划必须拆到客户自己的 DC。

建议表：

```text
customer_plan_splits
  id
  plan_id
  customer_id
  dc_id
  product_id
  split_qty_ton
  split_box_qty
  split_ratio_pct
  buffered_qty_ton
  buffered_box_qty
  buffer_extra_qty_ton
  mapped_warehouse_id
  created_at
  updated_at
```

规则：

- `sum(split_qty_ton) = customer_plans.total_qty_ton`，不能有尾差。
- `sum(split_box_qty) = customer_plans.total_box_qty`，不能有小数箱。
- `buffered_qty_ton = split_qty_ton * planning_buffer_pct / 100`，但最终仍要按整箱取值。
- UI 要显示每个 DC 放大了多少，以及全部 DC 合计放大了多少。
- `mapped_warehouse_id` 来自该 DC 唯一服务大仓，保存快照方便审计。

### 4.3 实际提货

实际提货表示客户实际要在某天从我方大仓出库的量。它不是合同，也不是订单工作流。

建议表：

```text
actual_pickups
  id
  customer_id
  dc_id
  product_id
  warehouse_id
  outbound_date
  qty_ton
  box_qty
  status posted/cancelled
  created_by
  created_at
  cancelled_by
  cancelled_at
  remark
```

规则：

- `warehouse_id` 由 `customer_id + dc_id` 的唯一仓库映射解析得到。
- 提货量必须符合 SKU 箱规。
- 保存前必须做发货日库存校验；库存不足时返回缺口，不写入记录。
- 实际提货可以吃掉安全库存，因此校验不扣减安全库存。
- 撤销实际提货只把记录标记为 `cancelled`，并写操作日志。
- 实际大仓库存仍由库存日更/手动库存调整维护；实际提货记录用于计算和趋势展示，避免把日更库存和提货记录重复扣减。

### 4.4 船期安排

船期安排表示后续到港、清关、CIQ 和入仓可发货计划。

建议保留/新增字段：

```text
shipments
  expected_arrival_date              -- 预计到港时间
  expected_customs_complete_date     -- 预计清关完成时间
  expected_ciq_certification_date    -- 预计 CIQ 发证时间
  expected_warehouse_date            -- 预计入仓时间
```

计算规则：

- 有上游手工填写日期时，以手工日期为准。
- 没有手工填写时：
  - 清关完成 = 到港 + customs_days 个工作日。
  - CIQ 发证 = 清关完成 + ciq_days 个工作日。
  - 入仓 = CIQ 发证 + port_to_warehouse_days 个自然日。
- `expected_warehouse_date <= 实际提货 outbound_date` 的船期库存可以参与提货校验。

### 4.5 节假日和调休

建议表：

```text
business_calendar_days
  date
  kind holiday/makeup_workday
  name
  created_at
  updated_at
```

规则：

- 周一到周五默认工作日。
- 周六周日默认非工作日。
- `holiday` 覆盖为非工作日。
- `makeup_workday` 覆盖为工作日。
- 初版由管理员手工维护中国节假日和调休。

### 4.6 客户 DC 大仓映射

备用仓删除后，每个客户 DC 同一时间只能绑定一个服务大仓。

建议改造：

```text
customer_dc_warehouse_routes
  remove route_role
  remove priority
  keep transport_days if still needed for display/future use
```

唯一约束：

```text
unique(customer_id, dc_id) where status = 'active'
```

规则：

- 同一客户 DC 只能有一个 active 仓库映射。
- 修改映射是主数据变更，必须写 operation log。
- 如果业务发生调货，Stoka 不建调货单；用户在库存模块手动调整对应大仓库存。

## 5. 计算口径

### 5.1 箱规校验

任何计划、拆分、实际提货保存前都必须通过箱规校验。

```text
box_qty = qty_ton * box_conversion_rate
```

或等价：

```text
box_qty = qty_ton * 1000 / box_weight_kg
```

校验：

- `box_qty` 必须是整数。
- 允许极小浮点误差，例如 `abs(box_qty - round(box_qty)) < 0.000001`。
- 保存时建议同时存 `qty_ton` 和 `box_qty`，展示时优先展示吨，箱数作为校验和参考。

### 5.2 客户计划每日分摊

```text
days = plan_end_date - plan_start_date + 1
daily_plan_qty = total_qty_ton / days
```

每个 DC：

```text
daily_dc_plan_qty = split_qty_ton / days
daily_dc_buffered_qty = buffered_qty_ton / days
```

说明：

- 日分摊可以产生小数吨，因为这是计算趋势，不是实际出库箱数。
- 原始保存的计划总量和 DC 拆分量必须满足整箱。

### 5.3 计划补货缺口

按 `客户 + DC + SKU + 日期` 计算计划需求，再映射到该 DC 唯一大仓。

计划补货需求：

```text
buffered_plan_qty = dc_plan_qty * planning_buffer_pct / 100
```

计划缺口按滚动库存判断：

```text
projected_balance(day)
  = opening_inventory
  + inbound_shipments_until(day)
  - actual_pickups_until(day)
  - buffered_plan_until(day)
```

当 `projected_balance(day) < 0` 时生成计划缺口。

说明：

- 计划缺口用于补充船期安排和预警。
- 实际提货优先级高于计划；实际提货已经占用的库存应先扣减。
- 计划安全库存是 120% 缓冲，不是实际提货的禁止线。

### 5.4 实际提货保存校验

保存实际提货前，系统计算该出库日的可用库存：

```text
available_on_outbound_date
  = current_inventory
  + shipments_with_expected_warehouse_date_lte_outbound_date
  - posted_actual_pickups_before_or_on_outbound_date
```

若：

```text
available_on_outbound_date < new_pickup_qty
```

则拒绝保存，返回：

```text
{
  canSave: false,
  availableQtyTon,
  requestedQtyTon,
  shortageQtyTon,
  warehouseId,
  productId,
  outboundDate
}
```

规则：

- 不扣安全库存。
- 不使用备用仓。
- 不生成调货建议。
- 用户需要先通过库存模块调整大仓库存，再重新保存实际提货。

## 6. 检视看板趋势图

### 6.1 筛选

趋势图至少支持：

- SKU，必选。
- 时间段，必选。
- 客户，可选。
- DC，可选。
- 大仓，可选。

默认口径：

- 选 SKU 后，默认展示全部大仓汇总。
- 可下钻到单个客户、DC 或大仓。

### 6.2 折线

同一图表展示以下走势：

1. **已提货日波动**：每天实际提货吨数，来自 `actual_pickups`。
2. **计划提货走势**：客户计划按天平均分摊后的每日计划吨数。
3. **120% 安全计划走势**：每个 DC 放大后的每日计划吨数汇总。
4. **库存余量走势**：按日滚动库存余额。

库存余量走势：

```text
inventory_balance(day)
  = opening_inventory_before_period
  + inbound_shipments_on_or_before(day)
  - actual_pickups_on_or_before(day)
  + manual_inventory_adjustments_on_or_before(day)
```

说明：

- `opening_inventory_before_period` 优先取所选时间段开始前一天的库存快照。
- 没有期初库存快照时，图表必须提示“缺少期初库存快照，库存趋势可能不准”。
- 船期入仓作为库存补充点叠加到库存余量线。
- 实际提货日波动建议用柱状或折线点展示；计划和库存用折线展示。

### 6.3 图表交互

- Hover 某天显示：计划吨数、120% 计划吨数、实际提货吨数、船期入仓吨数、库存余额。
- 库存余额小于 0 的区间标红。
- 缺少库存快照、缺少 DC 大仓映射、船期日期不完整时显示明确状态。

## 7. API 建议

### 7.1 客户计划

```text
GET    /api/customer-plans?customerId=&productId=&from=&to=
POST   /api/customer-plans
PATCH  /api/customer-plans/:id
DELETE /api/customer-plans/:id
```

`POST /api/customer-plans` 请求：

```json
{
  "customerId": "CUST-001",
  "productId": "PROD-001",
  "planStartDate": "2026-06-01",
  "planEndDate": "2026-08-31",
  "totalQtyTon": "120.000",
  "planningBufferPct": "120.00",
  "splits": [
    { "dcId": "DC-001", "splitQtyTon": "80.000" },
    { "dcId": "DC-002", "splitQtyTon": "40.000" }
  ]
}
```

服务端校验：

- 产品仍在供应给该客户。
- DC 都属于该客户。
- 每个 DC 都有且只有一个 active 大仓映射。
- 总量和拆分均符合整箱。
- 拆分合计严格等于总量。

### 7.2 实际提货

```text
GET    /api/actual-pickups?customerId=&productId=&from=&to=
POST   /api/actual-pickups/feasibility
POST   /api/actual-pickups
POST   /api/actual-pickups/:id/cancel
```

`POST /api/actual-pickups/feasibility` 只校验不保存。

`POST /api/actual-pickups` 校验通过后保存；校验失败返回 400，不写数据。

### 7.3 船期日期

```text
GET   /api/business-calendar
POST  /api/business-calendar
PATCH /api/business-calendar/:date

POST  /api/shipments/calculate-dates
```

`calculate-dates` 用于前端预览到港、清关、CIQ、入仓日期。

### 7.4 趋势图

```text
GET /api/inspection/sku-trend?productId=&from=&to=&customerId=&dcId=&warehouseId=
```

响应结构：

```json
{
  "productId": "PROD-001",
  "period": { "from": "2026-06-01", "to": "2026-06-30" },
  "warnings": [],
  "points": [
    {
      "date": "2026-06-01",
      "plannedQtyTon": "4.000",
      "bufferedPlannedQtyTon": "4.800",
      "actualPickupQtyTon": "3.000",
      "inboundShipmentQtyTon": "0.000",
      "inventoryBalanceQtyTon": "80.000"
    }
  ]
}
```

## 8. 数据删除和迁移策略

因为 Stoka 尚未投入使用，旧三档数据直接删除。

实施时应：

1. 删除或废弃 `demand_tier`、`granularity`、`supersedes_demand_id` 等三档字段。
2. 删除或废弃 `effective_demand` 相关视图和三档计算代码。
3. 删除 `route_role='backup'` 数据。
4. 移除 `route_role` 和 `priority` 的业务使用。
5. 清理 seed、测试、备份恢复 normalize 中对三档和备用仓的兼容逻辑。
6. 更新 UI 文案：不再出现“粗略中期 / 详细近期 / 实际提货档位 / 备用仓”。

如果保留旧表名以减少代码改动，也必须改业务语义和 UI 文案；不允许继续暴露三档模型。

## 9. 实施阶段

### Phase 0 文档和测试基线

- 新方案文档成为 source of truth。
- 旧三档文档标记废弃。
- 为箱规、单仓映射、实际提货库存校验补失败测试草案。

### Phase 1 数据模型

- 新增 `customer_plans`、`customer_plan_splits`、`actual_pickups`、`business_calendar_days`。
- 改造 `shipments` 日期字段。
- 删除三档需求字段和备用仓使用。
- 数据库迁移直接清空旧三档数据。

### Phase 2 服务层

- 新增客户计划服务。
- 新增实际提货服务和 feasibility 校验。
- 新增工作日日期服务。
- 改造大仓映射服务为单 active 仓模式。

### Phase 3 计算引擎

- 输入改为客户计划、计划拆分、实际提货、库存、船期安排。
- 输出计划缺口、实际提货缺口、库存趋势数据、预警。
- 删除三档覆盖和备用仓 fallback。

### Phase 4 前端录入

- 客户计划录入：客户 + SKU + 起止日期 + 总量 + DC 拆分。
- 实际提货录入：客户 + DC + SKU + 出库日期 + 提货量，保存前展示可提/缺口。
- 船期录入：展示到港、清关、CIQ、入仓四个日期。
- 客户 DC 配置：只允许一个服务大仓。

### Phase 5 检视看板

- 新增单 SKU 趋势折线图。
- 支持时间段、客户、DC、大仓筛选。
- 展示计划、120% 计划、实际提货、库存余额。
- 库存余额小于 0 或缺少期初快照时明确提示。

### Phase 6 验证和上线

- 跑 Stoka 测试、lint、build。
- 用浏览器验证核心流程。
- 更新备份恢复白名单和 normalize。
- 若部署到服务器，重建并验证线上 API 和页面。

## 10. 验收清单

- [x] 代码和 UI 中不再暴露三档需求模型。
- [x] 代码和 UI 中不再暴露备用仓。
- [x] 一个客户 DC 同一时间只能绑定一个 active 大仓。
- [x] 客户计划总量必须是整数箱。
- [x] DC 拆分必须合计等于计划总量，并且每个 DC 拆分都是整数箱。
- [x] 120% 安全计划按每个 DC 单独计算，UI 显示每个 DC 和总放大量。
- [x] 实际提货保存前校验发货日库存；不足时不写入。
- [x] 实际提货校验可以吃掉安全库存。
- [x] 船期日期顺序为到港、清关、CIQ、入仓。
- [x] 清关和 CIQ 支持中国节假日和调休工作日。
- [x] SKU 趋势图能显示计划、120% 计划、实际提货、库存余额。
- [x] 没有期初库存快照时，趋势图明确提示风险。
- [x] 所有关键写操作都有 operation log。
- [x] Stoka 业务数据仍只在 `backend/apps/stoka/` 内，不进入 platform/auth 或 `trada/foundation/shared/`；Stoka 前端业务 UI 留在 `frontend/apps/stoka/`。

## 11. 待实现时注意的风险

| 风险 | 处理 |
|---|---|
| 当前代码已部分实现三档字段 | 迁移时直接删除数据和业务入口，不做兼容层。 |
| 当前代码已有备用仓枚举和测试 | 全库搜索 `backup`、`route_role`、`priority`，逐项删除或改成单仓。 |
| 当前出库登记会写 `actual_pickup` demand | 改为写 `actual_pickups`，不再写 demand tier。 |
| 库存日更和实际提货可能重复扣减 | 明确 `inventories` 是当前物理库存，趋势图按期初快照滚动；实际提货用于计算消耗，不直接重复解释已日更库存。 |
| 箱规换算浮点误差 | 统一用整数箱为保存校验结果，吨数由箱数或箱规反算。 |
| 节假日每年变化 | 初版手工维护，后续可导入官方日历，但不依赖外部 API。 |

## 12. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-05-06 | 确认两条线模型，废弃三档需求和备用仓，加入实际提货库存校验、CIQ 工作日、SKU 趋势图。 |
