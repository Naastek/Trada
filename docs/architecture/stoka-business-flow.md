# Stoka 端到端业务流程图

本文记录 2026-05-06 的业务流程图。旧三档需求覆盖模型已废弃，其中客户 DC 映射部分也已于 2026-05-07 被港口大仓直拆方案取代。当前权威规则见
[../domain/stoka-rules.md](../domain/stoka-rules.md)。

---

## 1. 端到端主流程

```text
═══════════════════════════════════════════════════════════════════════
             Stoka 整体业务流：客户计划线 + 实际提货线
═══════════════════════════════════════════════════════════════════════

【1】客户计划线：用于补货和预警

  客户给计划
      │
      ▼
  客户计划（客户 + SKU + 起止日期 + 总量，默认按日平均分摊）
      │
      ▼
  按经验拆分各 DC 需求量
      │  ├─ 拆分总量必须等于计划总量
      │  └─ 每个 DC 拆分必须符合 SKU 整箱
      ▼
  每个客户 DC 映射唯一大仓（无备用仓）
      │
      ▼
  每个 DC 单独按 120% 安全计划放大
      │
      ▼
  导出各大仓补货需求（时间 + 数量）
      │
      ▼
  缺口计算 / 预警设置
      │
      ▼
  补充船期安排
      │
      ▼
  监控船期安排到港和各仓实时库存


【2】实际提货线：用于实际出库日库存校验

  客户实际提货
      │
      ▼
  录入实际提货（客户 + DC + SKU + 我方大仓出库日期 + 提货量）
      │
      ├─ 系统解析该 DC 唯一服务大仓
      ├─ 校验提货量是否符合 SKU 整箱
      └─ 计算出库日该大仓库存是否足够
             │
             ├─ 足够：允许保存实际提货
             └─ 不足：拒绝保存，显示缺口；用户需先手动修改大仓库存
      ▼
  实际提货进入趋势、缺口和库存滚动计算
      │
      ▼
  根据实际提货情况，判断是否需要调整船期安排增减库存


【3】船期安排流程

  维护船期安排
      │
      ▼
  预计到港时间
      │
      ▼  查验天数按工作日，支持节假日和调休
  预计查验完成时间
      │
      ▼  清关天数按工作日，支持节假日和调休
  预计清关完成时间
      │
      ▼  CIQ 天数按工作日，支持节假日和调休
  预计 CIQ 发证时间
      │
      ▼  港到仓默认自然日
  预计入仓时间
      │
      └─ 预计入仓时间 <= 实际提货出库日 时，可参与库存校验
```

## 2. Mermaid 主流程

```mermaid
flowchart TB
  Start[客户需求] --> PlanLine[客户计划线]
  Start --> PickupLine[实际提货线]

  subgraph P["客户计划线"]
    PlanLine --> CP[客户计划<br/>客户 + SKU + 起止日期 + 总量]
    CP --> Split[拆分至客户 DC<br/>总量完全相等 + 整箱校验]
    Split --> Map[客户 DC 绑定唯一大仓<br/>无备用仓]
    Map --> Buffer[每个 DC 单独 120% 放大]
    Buffer --> Replenish[导出大仓补货需求<br/>时间 + 数量]
    Replenish --> Shortage[缺口计算 / 预警]
    Shortage --> ShipmentPlan[补充船期安排]
    ShipmentPlan --> Monitor[监控船期安排与实时库存]
  end

  subgraph A["实际提货线"]
    PickupLine --> Pickup[实际提货记录<br/>客户 + DC + SKU + 出库日 + 数量]
    Pickup --> ResolveWh[解析 DC 唯一服务大仓]
    ResolveWh --> Feasibility{出库日库存足够?}
    Feasibility -->|否| Reject[拒绝保存<br/>显示缺口]
    Feasibility -->|是| SavePickup[保存实际提货]
    SavePickup --> Trend[进入趋势和库存滚动计算]
    Trend --> AdjustShipment[判断是否调整船期安排]
  end

  subgraph S["船期安排"]
    ShipmentPlan --> Ship[船期安排记录]
    Ship --> ETA[预计到港]
    ETA --> Inspection[预计查验完成<br/>工作日]
    Inspection --> Customs[预计清关完成<br/>工作日]
    Customs --> CIQ[预计 CIQ 发证<br/>工作日]
    CIQ --> Warehouse[预计入仓]
    Warehouse --> Feasibility
  end

  Monitor --> Trend
```

## 3. 实际提货库存校验

```text
用户提交实际提货
    │
    ▼
校验客户-DC 归属、客户-SKU 供应关系、SKU 整箱
    │
    ▼
读取该 DC 唯一服务大仓
    │
    ▼
计算出库日可用库存：

  current_inventory
  + 出库日前已入仓船期安排
  - 出库日前已保存实际提货

    │
    ▼
库存是否足够？
    ├─ 否：400，返回可提吨数、请求吨数、缺口吨数
    └─ 是：保存 actual_pickups，写 operation_log
```

## 4. 检视看板 SKU 趋势

```text
筛选：SKU + 时间段 + 可选客户 / DC / 大仓

折线/柱状：

  已提货日波动
      = 每日实际提货吨数

  计划提货走势
      = 客户计划按天平均分摊

  120% 安全计划走势
      = 每个 DC 放大后的计划量汇总

  库存余量走势
      = 期初库存
        + 当日及之前船期安排入仓
        - 当日及之前实际提货
        + 当日及之前手动库存调整
```

没有期初库存快照时，趋势图必须提示“缺少期初库存快照，库存趋势可能不准”。

## 5. 数据到页面映射

| 页面 | 数据源 | 用途 |
|---|---|---|
| 客户计划录入 | `customer_plans`, `customer_plan_splits` | 录入计划、拆分 DC、显示 120% 放大量 |
| 实际提货录入 | `actual_pickups`, `inventories`, `shipments` | 保存前校验出库日库存 |
| 船期安排录入 | `shipments`, `business_calendar_days` | 维护到港、查验、清关、CIQ、入仓日期 |
| 客户 DC 配置 | `customer_dcs`, `customer_dc_warehouse_routes` | 维护唯一服务大仓 |
| 检视看板 | 计划、实际提货、库存快照、船期安排 | 单 SKU 趋势折线图和缺口预警 |

## 6. 修订记录

| 日期 | 变更 |
|---|---|
| 2026-05-06 | 废弃三档覆盖流程，改为客户计划线 + 实际提货线。 |
