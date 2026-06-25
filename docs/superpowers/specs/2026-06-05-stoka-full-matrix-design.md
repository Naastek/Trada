# Stoka 全盘透视设计规格

日期：2026-06-05

## 背景

当前 Stoka 工作台已经形成三条主路径：

- `供货总览`：发现当前周期的供货风险。
- `补货清单`：把风险落到客户、SKU、目标仓和到仓截止。
- `库存走势`：查看单个客户、港口大仓和 SKU 的未来库存链路。

用户提供的 Excel 截图不是要在 Trada 中 1:1 复刻表格，而是参考一种运营观察模式：在同一张宽表中横向扫全盘，快速看到当前库存、船期安排、订单或计划消耗、库存可用天数和高风险日期。

2026-06-08 复核后，当前项目的客户计划口径已经调整：客户计划不再按天平均分摊到整段计划期，而是在 `plan_start_date` 汇总整周期计划量；当月计划默认由当月第一天库存覆盖整月计划。全盘透视必须沿用这个口径，不能回到旧的日均摊算法。

## 目标

新增 `全盘透视` 作为 Stoka 工作台的第四个条目，用于日常扫盘和会议对齐。

页面要回答这些问题：

- 哪些 `港口大仓 x SKU` 在未来周期内会跌破安全范围？
- 当前库存、船期安排、客户订单和按计划开始日入账的客户计划如何共同影响预测余量？
- 哪些红色风险是订单覆盖不足，哪些是计划补货缺口？
- 从全盘宽表能否直接下钻到现有 `补货清单` 和 `库存走势`？

## 非目标

- 不复刻截图中的 Excel 样式、字号、合并单元格或手机查看体验。
- 不新增合同、发货执行、审批或财务 A/R 相关功能。
- 不把 Stoka 业务数据写入 PassAuth 或 `packages/shared/`。
- 不新增新的业务权限模型；沿用现有 Stoka 角色访问规则。
- 不替换 `供货总览`、`补货清单` 或 `库存走势`。

## 信息架构

左侧导航的 `工作台` 分组调整为：

```text
工作台
  - 供货总览
  - 全盘透视
  - 补货清单
  - 库存走势
```

`供货总览` 仍是默认首屏。`全盘透视` 是同级入口，不作为供货总览内部 tab。原因是全盘透视是高密度横向扫盘工具，页面负载和交互模型都比现有供货总览矩阵更重。

## 页面结构

### 顶部筛选

筛选区使用紧凑表单，支持：

- 日期粒度：`按周`、`按日`。
- 日期范围：默认从今天起 6 周；最大 13 周或 92 天。
- 客户：多选或全部。
- SKU：多选或全部。
- 港口大仓：多选或全部。
- 风险过滤：全部、只看风险组合。
- 显示指标：预测余量、订单、计划量、缺口、预警。

默认视图是 `港口大仓 x SKU`。客户只作为筛选和下钻明细里的需求归属，不作为库存池行维度。

### 摘要条

筛选区下方显示 5 个摘要数字：

- 风险组合数。
- P0/P1 组合数。
- 未来周期最低预测余量。
- 最早断货日。
- 未处理预警数，按实际 alert 去重计数；无客户维度的预警可以展开到多个组合单元格，但摘要不重复累加。

每个数字可点击打开抽屉，展示对应明细行。摘要条复用现有 `StatGrid` 语义和状态色，不做营销式大卡片。

### 全盘矩阵

矩阵使用宽表，不使用卡片墙。

冻结列：

- 客户。
- SKU。
- 港口大仓。
- 当前库存。
- 日均消耗。
- 当前可用天数。
- 最近风险。

横向日期列：

- 按周模式：每列一个 ISO 周。
- 按日模式：每列一天。

单元格默认主值是 `客户需求`，用于直接回答“哪个客户在哪个周期需要多少”。主值仍可按当前显示指标切换：

- `客户需求`：周期内客户订单 + 未被客户订单覆盖的客户计划。
- `预测余量`：周期末预测库存吨数。
- `计划量`：周期内计划开始日落在该周期内的客户计划吨数。
- `缺口`：周期内未关闭缺口吨数。
- `预警`：周期内未处理预警数量。

单元格无论当前指标如何切换，都必须固定显示：

- 客户需求吨数。
- 客户订单吨数和客户计划吨数。
- 未下单计划吨数，若客户计划大于客户订单。
- 周期末预测余量。
- 缺口或预警，若存在。

单元格必须同时显示数字和状态，不只依赖颜色：

- 红色：预测余量小于 0，或存在 P0 缺口。
- 橙色：覆盖率低于 80%，或存在 P1 风险。
- 黄色：覆盖率 80% 到 99.9%，需要关注。
- 绿色：覆盖率大于等于 100%。
- 灰色：无需求或无可计算数据。

### 下钻

点击单元格打开 `DrillDrawer`，展示：

- 当前组合和周期。
- 期初库存、船期安排、客户需求、客户订单、计划开始日入账的客户计划、未下单计划、安全计划、周期末预测余量。
- 预测余量沿用 `库存走势` 口径，扣减客户订单和未被客户订单覆盖的客户计划；安全计划用于展示和缺口风险解释。
- 相关缺口。
- 相关预警。
- 已覆盖来源。

抽屉动作：

- `看补货清单`：带入客户、SKU、港口大仓和日期范围。
- `看库存走势`：带入客户、SKU、港口大仓和日期范围。
- `看船期安排`：进入船期安排。

## 数据与 API

新增只读 API：

```text
GET /api/inspection/full-matrix
```

查询参数：

- `from`：开始日期，必填，`YYYY-MM-DD`。
- `to`：结束日期，必填，`YYYY-MM-DD`。
- `grain`：`week` 或 `day`，默认 `week`。
- `customerIds`：可选，逗号分隔。
- `productIds`：可选，逗号分隔。
- `warehouseIds`：可选，逗号分隔。
- `riskOnly`：可选布尔值；`true` 时只返回有风险、缺口或未处理预警的组合。

响应结构：

```ts
type FullMatrixResponse = {
  from: string
  to: string
  grain: 'week' | 'day'
  truncated: boolean
  totalRowCount: number
  planPostingMode: 'plan_start_date'
  periods: Array<{ key: string; label: string; start: string; end: string }>
  summary: {
    riskComboCount: number
    p0p1ComboCount: number
    lowestProjectedBalanceQtyTon: string
    earliestStockoutDate: string | null
    openAlertCount: number
  }
  rows: FullMatrixRow[]
}

type FullMatrixRow = {
  rowKey: string
  productId: string
  productCode: string
  productName: string
  warehouseId: string
  warehouseCode: string
  warehouseName: string
  currentInventoryQtyTon: string
  dailyConsumptionQtyTon: string
  currentRunwayDays: number | null
  lowestProjectedBalanceQtyTon: string
  earliestRiskDate: string | null
  nearestRiskLevel: 'P0' | 'P1' | 'P2' | 'P3' | null
  cells: Record<string, FullMatrixCell>
}

type FullMatrixCell = {
  periodKey: string
  periodStart: string
  periodEnd: string
  openingBalanceQtyTon: string
  inboundQtyTon: string
  customerOrderQtyTon: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  projectedBalanceQtyTon: string
  runwayDays: string | null
  shortageQtyTon: string
  openAlertCount: number
  riskLevel: 'P0' | 'P1' | 'P2' | 'P3' | null
  status: 'covered' | 'warning' | 'risk' | 'critical' | 'missing' | 'none'
}
```

数据来源只读聚合：

- `inventories`：当前库存和冻结/已分配量。
- `inventory_snapshots`：判断库存快照是否存在。
- `actual_pickups`：当前模型中的客户订单预测线。
- `customer_plan_splits` 和 `customer_plans`：客户计划和安全计划。
- `shipments`：船期安排。
- `shortages`：计划补货缺口。
- `alerts`：订单覆盖、库存见底和船期等预警。
- `products`、`customers`、`warehouses`：显示名称和启用状态。

服务端必须限制查询范围，避免一次拉取无限宽表：

- `grain=day` 最大 92 天。
- `grain=week` 最大 13 周。
- 没有筛选时最多返回前 300 个组合，排序优先风险组合；超出时响应 `truncated: true` 和 `totalRowCount`。
- 计划量只在 `plan_start_date` 所在周期入账；周视图把该周内所有计划开始日的整周期计划量汇总到该周，日视图只在计划开始日当天显示计划量。

## 权限与边界

- 所有已登录 Stoka 角色可读取 `全盘透视`，与 `供货总览` 一致。
- 页面不提供写入、调整、确认或锁定动作。
- 管理员和计划员仍通过现有页面修改库存、订单、客户计划、船期安排和参数。
- PassAuth 不保存或缓存任何全盘透视数据。
- API 不返回平台账号字段，不返回 FormDesk 数据。

## UI 规范

实现必须遵循 `docs/ui/trada-ui-design-system.md`：

- 使用现有 Stoka shell、侧栏、主题 token 和状态色。
- 表格、筛选、抽屉和摘要保持紧凑。
- 卡片仅用于摘要和抽屉小块，不把页面做成卡片墙。
- 宽表容器横向滚动，冻结首列组。
- 单元格状态必须有文字和数字，不只用颜色表达。
- 图标使用 `lucide-react`。

## 与现有页面的关系

- `供货总览` 继续负责四周期决策摘要。
- `全盘透视` 负责横向扫全盘。
- `补货清单` 继续负责可执行缺口列表。
- `库存走势` 继续负责单组合时间线解释。

`全盘透视` 不复制补货清单和库存走势的所有明细，只提供入口和上下文跳转。

## 验收测试

前端：

- 导航中显示 `全盘透视`，且位于工作台分组。
- 进入页面后默认显示 6 周矩阵。
- 客户计划只在计划开始日所在周或当天显示，不按计划期天数摊开。
- 风险单元格显示数字、状态文本和状态色。
- 点击单元格打开抽屉，并能跳到 `补货清单` 和 `库存走势`。
- 小屏下表格横向滚动，不撑破页面。

后端：

- `/api/inspection/full-matrix` 校验日期格式和最大范围。
- API 不需要写权限。
- 结果按风险优先排序。
- 同一 SKU 不与其他 SKU 混算。
- 客户计划按 `plan_start_date` 入账，与 `库存走势` 和计算引擎保持一致。
- 客户、SKU、港口大仓组合只使用当前 Stoka 业务数据。

回归：

- `供货总览` 默认首屏不变。
- `补货清单` 和 `库存走势` 原有上下文跳转仍可用。
- 共享 auth 不新增 FormDesk/Stoka 业务字段。

## 实施顺序

1. 增加后端 full-matrix 聚合服务和 API 测试。
2. 增加 `FullMatrixPage` 页面和前端类型。
3. 增加导航入口和页面路由。
4. 复用 `DrillDrawer`、`StatGrid`、状态 token 和现有格式化工具。
5. 增加前端交互测试。
6. 更新 `docs/user/stoka-user-guide.md` 和 `docs/domain/stoka-rules.md` 中的工作台说明。
