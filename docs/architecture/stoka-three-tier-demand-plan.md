# Stoka 三档需求 + 实时库存进化方案（需求与执行计划）

本文是 Stoka 模块从「两档需求 (estimated/precise) + 静态库存」演进到
「三档覆盖需求 + 实时库存 runway + 大仓额度预留」的**完整方案**：业务需求、
现状评估、目标架构、6 个 Phase 的执行细节、跨阶段约定、开放问题与验收清单
全部收拢在本文档。

- 适用范围：`apps/stoka/`
- 现状基准：[docs/domain/stoka-rules.md](../domain/stoka-rules.md)、`apps/stoka/server/db/schema.ts`、`apps/stoka/server/modules/calculation/calculationEngine.ts`、`apps/stoka/src/App.tsx`（4072 行单文件）
- 计划周期：约 10 个工作日，6 个阶段，每个阶段独立可交付
- 目标读者：实施者（任意能读 TS + SQL 的工程师）+ 产品/业务确认者

> 阅读顺序建议：
> - 业务方：第 1、3、9 节
> - 实施工程师：第 2、4、5、6、8 节
> - 评审者：第 1、3、5、8、10 节

> **后续 UX 重构**：本计划解决数据 + 计算 + 基础 UI 落地。
> 业务驱动的 UX 重构（客户覆盖面板、周度矩阵、计划对比、演示模式等）见
> [docs/ui/stoka-ux-redesign-plan.md](../ui/stoka-ux-redesign-plan.md)。
> UX 重构以本计划的 P1-P4 为前置。

---

## 1. 业务需求

### 1.1 业务背景

Stoka 是 Trada 内部的供应链需求与库存匹配应用，第一版面向内部计划员，
覆盖：客户需求 → 库存 → 船期 → 参数 → 分配建议 → 缺口 → 预警 → 总览。

当前实现已有基本的需求录入、库存、船期、参数、分配、缺口、预警与备份能力
（详见 [stoka-rules.md](../domain/stoka-rules.md)），但与下面 1.2 节列出的实际业务诉求仍有
明显差距，本文档提出演进方案。

### 1.2 用户提出的核心需求

#### 需求 R1：三档需求录入与覆盖关系

业务方按时间先后给出同一客户、同一产品的需求，分为三档：

| 档位 | 名称 | 典型颗粒度 | 给出时点 |
|---|---|---|---|
| 1 | 粗略中期需求 (rough_midterm) | 季度/月 | 最早 |
| 2 | 详细近期需求 (detailed_nearterm) | 月/周 | 中间 |
| 3 | 实际提货需求 (actual_pickup) | 周/日 | 最晚（接近交付时） |

覆盖关系（业务方原话整理）：

> 同一客户、同一产品的同一时间段：
> **实际提货需求覆盖详细近期需求**，**详细近期需求覆盖粗略中期需求**。
>
> 给到的时间顺序通常是：先给粗略中期 → 再给详细近期 → 然后给实际提货。
>
> 这几档会有不一致的情况，**以最新（更高档位）的为准**。

#### 需求 R2：拆分与额度分配

> 我方根据经验和客户给到的预估数据，拆分至不同的客户仓库 (DC)，
> 同时分配客户仓库额度至港口大仓，
> 上游安排船期将预计好的产品在客户需求时间到达前运送至指定港口大仓（以防断货）。

具体含义：

- 同一笔客户总量需求 → 按客户 DC 拆分（按比例 / 按规则）
- 各 DC 上的需求 → 落到具体的港口大仓（成为该大仓需要预留的额度）
- 上游根据港口大仓的额度安排船期，确保 ETA + 清关 + 港到仓 时间 ≤ 客户需求日

#### 需求 R3：不缺口 + 不压仓 + 安全库存

> 拆分时，我方应保障客户提货不应有缺口（即断货），
> 同时不应堆积过多的库存在仓库（即压仓库存）形成滞留
> （但应保留安全库存供设置调整）。

两个相反方向的约束：

- **缺口控制**：现有 shortage 已实现
- **压仓控制**：当前未做；需要增加"库存堆积/滞留"检测
- **安全库存**：必须可配置，供应链调整时用作缓冲

#### 需求 R4：DC ↔ 港口大仓灵活匹配

> 不同客户的仓库 DC 跟我方的港口大仓应有灵活的匹配机制，
> 可设置默认的，也可更改，
> 不同大仓的安全库存应可以设置。

具体要点：

- 默认仓 + 备用仓（已存在）
- 运营人员可随时调整映射
- 安全库存按 (大仓 × SKU) 维度独立配置

#### 需求 R5：实时库存更新 + 精确叫货

> 我方还会实时更新各个大仓的剩余库存，
> 以供更精确的船期叫货和供应预测与预警。

具体含义：

- 大仓库存数据源是实时变动的（操作员、上游推送等）
- 系统应基于"实时剩余库存"反算 runway（能撑几天）
- 叫货时机由 runway + 船期 lead time 共同决定
- runway 见底前 N 天必须发船

#### 需求 R6：预警时间可设置

> 同时，应对船期到达的时间，库存见底的预警时间有设置。

具体要点：

- 船期延误预警阈值可设
- 库存见底预警阈值可设（多档：警告 / 紧急）
- 当前 P0/P1/P2/P3 风险等级对应的提前天数硬编码（7/14/30），需放到参数中心

### 1.3 业务规则细化（澄清后）

针对上述需求，与业务确认后落定的规则：

| 编号 | 规则 |
|---|---|
| BR-1 | 三档枚举值固定：`rough_midterm` / `detailed_nearterm` / `actual_pickup` |
| BR-2 | 覆盖键 = `(customer_id, dc_id, product_id, day)`；同日生效需求取命中该日的最高档行 |
| BR-3 | 同档位重复录入：旧行写 `status='superseded'`、`supersedes_demand_id` 反向指向新行；新行 `status='confirmed'` |
| BR-4 | 历史档行**不删**，便于审计与回溯；用户在 UI 上也能查到被覆盖的旧行 |
| BR-5 | 计算引擎只读「生效需求 (effective_demand)」视图，**不再** union 三档原始行 |
| BR-6 | 大仓库存以 `inventories` 为权威；每次写入同事务追加 `inventory_snapshots` 时间序列 |
| BR-7 | 消耗速率优先：最近 N 天 `actual_pickup` 求和 ÷ N；为 0 时 fallback 到 allocations 同窗口 |
| BR-8 | runway = `(on_hand_qty_ton − safety_stock_qty_ton − frozen_qty_ton) / daily_consumption_rate`；消耗为 0 时 runway = `Infinity`，不报警 |
| BR-9 | 同档跨周期重录视为「整条覆盖」：时间区间相交即旧行整条 superseded（避免半覆盖逻辑） |
| BR-10 | 大仓额度按周聚合（`parameters.quota_period_granularity` 可调） |

---

## 2. 现状评估

### 2.1 后端 / 数据层差距

| 需求 | 现状 | 差距 |
|---|---|---|
| R1 三档 + 覆盖 | 只有 `estimated`/`precise` 两档（[demandService.ts:8](../../apps/stoka/server/modules/demand/demandService.ts)）；多条同 key 行**并存**，引擎用优先级排序但不去重 | ❌ 缺三档枚举；缺覆盖语义；缺生效需求视图 |
| R2 拆分 + 大仓额度 | `customer_dcs.demand_split_ratio` 支持按比例拆 ✅；`customer_dc_warehouse_routes` 默认/备用映射 ✅；但**没有** dc_warehouse_quotas 表，额度只在计算时即兴产生 | ⚠️ 缺显式额度对象 |
| R3 不缺口 + 不压仓 | shortage ✅；压仓 ❌ 完全没做 | ❌ 缺压仓检测 |
| R4 灵活匹配 + 安全库存 | 路由表 + 优先级 + 运输天数 ✅；inventories.safety_stock_qty_ton 按仓 × SKU ✅ | ✅ 基本到位 |
| R5 实时库存 → 精确叫货 | inventories 可手工更新 ✅；但**没有**消耗速率/runway 计算；**没有**snapshot 时间序列 | ❌ 缺 runway/snapshot |
| R6 预警可配置 | `parameters` 中心存在 ✅；但 P0/P1/P2/P3 阈值在 [calculationEngine.ts:61](../../apps/stoka/server/modules/calculation/calculationEngine.ts) 硬编码；缺独立的"船期延误"、"库存见底"、"压仓"alert 类型 | ❌ 阈值不可调；alert 类型不全 |

### 2.2 UI / UX 差距

`apps/stoka/src/App.tsx` 是 4072 行单文件，所有页面、表单、modal 集中其中。

| 需求 | UI 现状 | 差距 |
|---|---|---|
| R1 三档录入 | 表单两档下拉（[App.tsx:1631](../../apps/stoka/src/App.tsx)） | ❌ 缺三档分层视图、覆盖对比、被覆盖标记 |
| R2 拆分预览 + 额度页 | 客户中心可配 demand_split_ratio ✅；分配明细 (`AllocationPanel`) ✅ | ⚠️ 录入无拆分预览；缺额度表 + DC↔仓链路图 |
| R3 缺口 / 压仓 | 仪表盘有"当前缺口"卡片 ✅；压仓 ❌ | ❌ 缺压仓 KPI、库存周转列、矩阵视图 |
| R4 安全库存 | 客户 DC 安全库存% ✅ | ⚠️ 缺仓库 × SKU 默认安全库存配置页 |
| R5 实时库存可视化 | 库存表只有当前数字 | ❌ 缺时间轴/runway 折线/船期叠加 |
| R6 预警阈值可配 | ParameterPage 通用表 ✅ | ❌ 阈值硬编码无入口；alert 类型筛选不全 |

### 2.3 总结

| 维度 | 评分 | 主要缺口 |
|---|---|---|
| 数据模型 | 50% | 三档/覆盖、snapshot、quota 表均缺失 |
| 计算引擎 | 60% | 缺 runway/overstock/船期延误检测；阈值硬编码 |
| UI 信息密度 | 40% | 全表格、无图表、无时间轴 |
| 配置能力 | 65% | 关键阈值无 UI 入口 |
| 操作可追溯 | 80% | operation_log 完善，但需补 supersede/quota_lock 类型 |

---

## 3. 设计目标与原则

### 3.1 业务目标

1. 支持三档需求录入并强制覆盖语义（BR-1 ~ BR-5）
2. 计算引擎只用「生效需求」做分配，避免重复计入
3. 大仓库存可被实时更新，自动产出 runway → 叫货决策与预警
4. 「客户 DC 在某大仓预留多少」从隐式变显式可锁
5. 所有预警阈值可在参数中心配置

### 3.2 非目标

- 不接船公司 API、不做自动叫货
- 不做需求 ML 预测
- 不动 PassAuth、FormDesk 边界
- 不引入新数据库或缓存中间件（Postgres + Drizzle 即够）
- 不重写计算引擎核心算法，只改输入源 + 增加新 alert/quota 输出

### 3.3 设计原则

| 原则 | 含义 |
|---|---|
| 审计优先 | 三档原始行不删除，覆盖通过 status 表达；永远可回溯 |
| 视图先行 | 生效需求用 SQL 视图（必要时再换物化视图/cache 表） |
| 参数化阈值 | 硬编码阈值全部下沉到 parameters |
| 小步快跑 | 阶段 1-3 完成后即使不动 UI 也能让旧 UI 跑得更准；阶段 5 才动 UI |
| 单事务一致性 | 库存更新 + snapshot 写入同事务，避免时间序列断点 |
| 无破坏迁移 | `demand_type` 老字段保留 1 个版本双写，确认无依赖再删 |

---

## 4. 整体架构

```text
┌──────────────────┐    ┌──────────────────┐    ┌──────────────────┐
│ demand_plans     │    │ inventories      │    │ shipments        │
│ + demand_tier    │───▶│ + snapshots 表    │───▶│ (无字段变化)      │
│ + supersedes_id  │    │                  │    │                  │
└────────┬─────────┘    └────────┬─────────┘    └────────┬─────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌────────────────────────────────────────────────────────────────────┐
│ 视图 effective_demand   函数 consumptionRate / runway              │
└────────┬───────────────────────────────────────────────────────────┘
         ▼
┌────────────────────────────────────────────────────────────────────┐
│ calculation engine                                                 │
│  ├─ 旧：allocations / shortages / alerts                           │
│  └─ 新：+ quota_suggestions + runway alerts + overstock alerts     │
│         + shipment_delay alerts                                    │
└────────┬───────────────────────────────────────────────────────────┘
         ▼
┌──────────────────────┐
│ dc_warehouse_quotas  │  ← 新表，UI 可锁定，导出叫货单
└──────────────────────┘
```

数据流叙事：

1. 业务方录入三档需求 → demand_plans 多行（含覆盖标记）
2. 生效需求视图 effective_demand 把三档折叠成「每天的最权威值」
3. 大仓每次更新库存 → inventories 主表 + snapshots 时间序列
4. 计算引擎读取 effective_demand + 当前库存 + 船期 → 产出 5 类输出
5. dc_warehouse_quotas 给上游叫货使用，可锁定后不被覆盖

---

## 5. Phase 计划

### 5.0 阶段一览表

| Phase | 标题 | 工作量 | 可独立交付 | 依赖 |
|---|---|---|---|---|
| 0 | 规则与文档定稿 | 0.5 d | ✅ | — |
| 1 | 数据模型升级 + 迁移 | 1.5 d | ✅（旧 UI 可继续用） | P0 |
| 2 | 服务层 + 计算引擎进化 | 2 d | ✅ | P1 |
| 3 | 参数中心扩展 | 0.5 d | ✅ | P2 |
| 4 | 大仓额度预留 | 2 d | ✅ | P2、P3 |
| 5 | 前端重构 + 三档/时间轴/额度页 | 3-4 d | 阻塞「让用户感知」 | P1-P4 |
| 6 | 操作日志 + 测试 + 数据校对 | 1 d | 必须最后 | 全部 |

> **并行建议**：P5.1（拆分 App.tsx 不改逻辑）可与 P1-P3 并行进行。

---

### 5.1 Phase 0 — 规则与文档定稿（0.5 d）

#### 任务

在 [docs/domain/stoka-rules.md](../domain/stoka-rules.md) 增加两节：

##### 三档需求覆盖规则

复制本文档第 1.3 节 BR-1 ~ BR-5 + BR-9。

##### 实时库存与消耗速率

复制本文档第 1.3 节 BR-6 ~ BR-8。

#### 验收

- `stoka-rules.md` 顶部出现两节新内容
- 加一行交叉引用本文档

#### 回滚

- 文档变更，无技术风险

---

### 5.2 Phase 1 — 数据模型升级（1.5 d）

#### 5.2.1 schema 改动

文件：[apps/stoka/server/db/schema.ts](../../apps/stoka/server/db/schema.ts)

```ts
// demand_plans 增加：
demandTier: text('demand_tier').notNull(),                  // rough_midterm / detailed_nearterm / actual_pickup
granularity: text('granularity').notNull().default('day'),  // quarter / month / week / day
supersedesDemandId: text('supersedes_demand_id'),           // 反向指针（同档重录时）
// status 允许新值：'superseded'

// 保留 demand_type 一个迁移版本（1-2 周），下个版本删
```

新表 `inventory_snapshots`：

```ts
export const inventorySnapshots = pgTable('inventory_snapshots', {
  id: text('id').primaryKey(),
  warehouseId: text('warehouse_id').notNull().references(() => warehouses.id),
  productId: text('product_id').notNull().references(() => products.id),
  onHandQtyTon: numeric('on_hand_qty_ton', { precision: 12, scale: 3 }).notNull(),
  allocatedQtyTon: numeric('allocated_qty_ton', { precision: 12, scale: 3 }).notNull(),
  frozenQtyTon: numeric('frozen_qty_ton', { precision: 12, scale: 3 }).notNull(),
  safetyStockQtyTon: numeric('safety_stock_qty_ton', { precision: 12, scale: 3 }).notNull(),
  snapshotAt: timestamp('snapshot_at', { withTimezone: true }).notNull().defaultNow(),
  source: text('source').notNull(),  // manual / api / calc
}, (table) => [
  unique().on(table.warehouseId, table.productId, table.snapshotAt),
])
```

#### 5.2.2 迁移脚本

新文件：`apps/stoka/drizzle/00xx_three_tier_demand.sql`

```sql
-- 1. demand_plans 字段
alter table demand_plans add column demand_tier text;
alter table demand_plans add column granularity text not null default 'day';
alter table demand_plans add column supersedes_demand_id text;

-- 2. 老数据映射
update demand_plans set demand_tier = 'rough_midterm'
  where demand_type = 'estimated';
update demand_plans set demand_tier = 'detailed_nearterm'
  where demand_type = 'precise';
alter table demand_plans alter column demand_tier set not null;

-- 3. 索引
create index idx_demand_plans_effective
  on demand_plans (customer_id, dc_id, product_id, demand_start_date, demand_end_date)
  where status = 'confirmed';
create index idx_demand_plans_supersedes
  on demand_plans (supersedes_demand_id)
  where supersedes_demand_id is not null;

-- 4. inventory_snapshots
create table inventory_snapshots (
  id text primary key,
  warehouse_id text not null references warehouses(id),
  product_id text not null references products(id),
  on_hand_qty_ton numeric(12,3) not null,
  allocated_qty_ton numeric(12,3) not null,
  frozen_qty_ton numeric(12,3) not null,
  safety_stock_qty_ton numeric(12,3) not null,
  snapshot_at timestamptz not null default now(),
  source text not null,
  unique (warehouse_id, product_id, snapshot_at)
);
create index idx_inventory_snapshots_lookup
  on inventory_snapshots (warehouse_id, product_id, snapshot_at desc);

-- 5. 把现有 inventories 全部生成一份 snapshot 作为时间序列起点
insert into inventory_snapshots (id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, snapshot_at, source)
select 'IS-' || id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton, safety_stock_qty_ton, update_time, 'manual'
from inventories;
```

#### 5.2.3 effective_demand 视图

```sql
create view effective_demand as
with day_grid as (
  select
    customer_id, dc_id, product_id,
    generate_series(demand_start_date, demand_end_date, interval '1 day')::date as demand_day,
    demand_tier,
    quantity_ton / greatest((demand_end_date - demand_start_date + 1), 1) as daily_qty,
    id as source_demand_id,
    updated_at
  from demand_plans
  where status = 'confirmed'
)
select distinct on (customer_id, dc_id, product_id, demand_day)
  customer_id, dc_id, product_id, demand_day as demand_date,
  daily_qty as quantity_ton,
  demand_tier as source_tier,
  source_demand_id
from day_grid
order by
  customer_id, dc_id, product_id, demand_day,
  case demand_tier
    when 'actual_pickup' then 1
    when 'detailed_nearterm' then 2
    when 'rough_midterm' then 3
    else 99
  end,
  updated_at desc;
```

> 性能基线：seed 数据 ≤ 100 条 demand × 90 天 ≈ 9000 行；视图查询 < 50 ms。
> 真实数据若 > 50000 行/月，再换 materialized view + 触发器刷新。

#### 5.2.4 验收

- `npm run db:generate && npm run db:migrate` 成功
- `select count(*) from demand_plans where demand_tier is null` = 0
- `select * from effective_demand limit 10` 返回结构正确
- 老 UI（不动 frontend）仍可继续录入/编辑（兼容 demand_type 字段）

#### 5.2.5 回滚

- migration 脚本拆成 up/down 两个文件
- 若需回滚：drop view → drop column → drop table
- 老业务数据无损

---

### 5.3 Phase 2 — 服务层 + 计算引擎进化（2 d）

#### 5.3.1 demandService 改造

文件：[apps/stoka/server/modules/demand/demandService.ts](../../apps/stoka/server/modules/demand/demandService.ts)

替换：

```ts
const allowedDemandTypes = new Set(['estimated', 'precise'])
// → 
const allowedDemandTiers = new Set(['rough_midterm', 'detailed_nearterm', 'actual_pickup'])
```

新增函数：

```ts
async function findOverlappingRows(pool, key: {
  customerId: string, dcId: string, productId: string,
  demandStartDate: string, demandEndDate: string, demandTier: string,
}): Promise<Array<{id: string}>>
// 同 (customer, dc, product) + 同档位 + 时间区间相交 + status='confirmed'

async function markSupersededRows(pool, userId, newDemandId, overlaps: Array<{id: string}>)
// update demand_plans set status='superseded', supersedes_demand_id=$newDemandId where id in (...)
// 每条写一条 operation_log（actionType='demand_supersede'）
```

`createDemand` 流程改为：

1. 校验 tier 合法
2. 写新行（status='confirmed'）
3. 调用 `findOverlappingRows` → 若有，调用 `markSupersededRows`
4. 写主操作日志（actionType='create', objectType='demand'）

`updateDemand` 同步处理：tier/period 变化时重新跑 overlap 检测。

兼容：迁移期内同时接受 `demandType` 字段（映射到 tier），1-2 周后下个版本删。

#### 5.3.2 inventoryService 改造

文件：[apps/stoka/server/modules/inventory/inventoryService.ts](../../apps/stoka/server/modules/inventory/inventoryService.ts)

每次 `upsertInventory` 写完后**同事务**追加：

```sql
insert into inventory_snapshots (...) values (...);
```

新增函数：

```ts
export async function getConsumptionRate(
  pool: Queryable,
  warehouseId: string,
  productId: string,
  lookbackDays: number,
): Promise<number>
```

实现优先 actual_pickup → fallback allocations：

```sql
with lookback as (
  select sum(quantity_ton) as qty
  from demand_plans
  where demand_tier = 'actual_pickup'
    and product_id = $1
    and status = 'confirmed'
    and demand_date >= current_date - $2 * interval '1 day'
    and dc_id in (
      select dc_id from customer_dc_warehouse_routes
      where warehouse_id = $3 and status = 'active'
    )
)
select coalesce(qty, 0) / $2 from lookback;
-- 为 0 时再查 allocations 同窗口
```

#### 5.3.3 calculation engine 改造

文件：[apps/stoka/server/modules/calculation/calculationEngine.ts](../../apps/stoka/server/modules/calculation/calculationEngine.ts)

**输入改 effective_demand**

`CalculationInput.demands` 从查询 `demand_plans` 改为查询 `effective_demand` 视图（在 [calculationRoutes.ts](../../apps/stoka/server/modules/calculation/calculationRoutes.ts) 中改 SQL）。

`DemandInput.demandType` 改名为 `sourceTier`，priority 表：

```ts
const tierPriority: Record<string, number> = {
  actual_pickup: 1,
  detailed_nearterm: 2,
  rough_midterm: 3,
}
```

> 视图已按 (customer, dc, product, day) dedupe，priority 表只用作同日多需求行的二级排序。

**风险等级阈值参数化**

```ts
function riskLevel(today: string, date: string, params: AlertParams): 'P0' | 'P1' | 'P2' | 'P3' {
  const days = daysBetween(today, date)
  if (days <= params.p0LeadDays) return 'P0'
  if (days <= params.p1LeadDays) return 'P1'
  if (days <= params.p2LeadDays) return 'P2'
  return 'P3'
}
```

`CalculationInput` 新增 `params: AlertParams`，由 routes 层从 parameters 表读出注入。

**新增 runway / overstock / 船期延误检测**

```ts
export function calculateInventoryRunway(input: {
  inventories: InventoryInput[]
  consumptionRates: Map<string, number>  // key = `${warehouseId}::${productId}`
}): Array<{
  warehouseId: string
  productId: string
  runwayDays: number
  dailyConsumptionTon: number
}>

export function detectInventoryAlerts(
  runways: Array<{...}>,
  params: { runwayWarningDays, runwayCriticalDays, overstockDosThresholdDays },
): AlertOutput[]

export function detectShipmentDelayAlerts(
  shipments: ShipmentInput[],
  today: string,
  params: { shipmentDelayWarnDays },
): AlertOutput[]
```

`calculateAllocationPlan` 末尾合并：

```ts
return {
  allocations,
  shortages,
  alerts: [
    ...alerts,
    ...detectInventoryAlerts(runways, params),
    ...detectShipmentDelayAlerts(input.shipments, input.today, params),
  ],
  quotaSuggestions: [],  // Phase 4 实现
}
```

新增 alert types：

| type | 说明 | 触发等级 |
|---|---|---|
| `inventory_runway` | 库存按当前消耗见底 | P0 < critical_days, P1 < warning_days |
| `overstock` | DOS > 阈值 | P2 |
| `shipment_delay` | ETA 推迟 ≥ 阈值 | P0/P1 视延误天数 |

#### 5.3.4 验收

- `npm run test:run` 全过；新增单元测试覆盖：
  - 三档同 day 时 actual > nearterm > midterm
  - 同档重录 supersede 行为
  - runway = (on_hand − safety) / consumption；consumption=0 不报警
  - overstock 在 dos > 阈值时报警
  - 风险等级随 params 变化

#### 5.3.5 回滚

- 服务层改动是纯代码层；回滚到上一 commit 即可（schema 不动）

---

### 5.4 Phase 3 — 参数中心扩展（0.5 d）

#### 5.4.1 seed 增量

文件：[apps/stoka/server/db/seed.ts](../../apps/stoka/server/db/seed.ts) 的 `defaultParameters`：

```ts
['alert_runway_warning_days', 14, '库存见底预警天数 (P1)', 'alert'],
['alert_runway_critical_days', 7, '库存见底紧急天数 (P0)', 'alert'],
['overstock_dos_threshold_days', 60, '压仓 DOS 阈值', 'alert'],
['shipment_delay_warn_days', 5, '船期延误预警天数', 'alert'],
['risk_lead_p0_days', 7, '风险 P0 提前天数', 'alert'],
['risk_lead_p1_days', 14, '风险 P1 提前天数', 'alert'],
['risk_lead_p2_days', 30, '风险 P2 提前天数', 'alert'],
['demand_consumption_lookback_days', 30, '消耗速率回看天数', 'inventory'],
['quota_period_granularity', 'week', '大仓额度周期粒度', 'inventory'],
```

幂等迁移（用现有 `xxxMigration` 命名规范）。

#### 5.4.2 parameterService 校验

[apps/stoka/server/modules/parameters/parameterService.ts](../../apps/stoka/server/modules/parameters/parameterService.ts)：

```ts
const integerDayParameterKeys = new Set([
  ...,
  'alert_runway_warning_days', 'alert_runway_critical_days',
  'overstock_dos_threshold_days', 'shipment_delay_warn_days',
  'risk_lead_p0_days', 'risk_lead_p1_days', 'risk_lead_p2_days',
  'demand_consumption_lookback_days',
])
```

值范围 1-365；P0 < P1 < P2 校验放在 service 层。

#### 5.4.3 验收

- 新参数全部出现在 `/api/parameters`
- ParameterPage（旧 UI）能直接编辑（Phase 5 再做分组美化）
- calculation engine 能读到新值；改阈值后下次计算结果变化

---

### 5.5 Phase 4 — 大仓额度预留（2 d）

#### 5.5.1 schema

```ts
export const dcWarehouseQuotas = pgTable('dc_warehouse_quotas', {
  id: text('id').primaryKey(),
  customerId: text('customer_id').notNull().references(() => customers.id),
  dcId: text('dc_id').notNull().references(() => customerDcs.id),
  warehouseId: text('warehouse_id').notNull().references(() => warehouses.id),
  productId: text('product_id').notNull().references(() => products.id),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  requiredQtyTon: numeric('required_qty_ton', { precision: 12, scale: 3 }).notNull(),
  reservedQtyTon: numeric('reserved_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
  shortageQtyTon: numeric('shortage_qty_ton', { precision: 12, scale: 3 }).notNull().default('0'),
  source: text('source').notNull(),  // 'auto' | 'manual'
  status: text('status').notNull().default('open'),  // 'open' | 'fulfilled' | 'cancelled'
  calculationRunId: text('calculation_run_id').references(() => calculationRuns.id),
  ...timestamps,
}, (table) => [
  unique().on(table.customerId, table.dcId, table.warehouseId, table.productId, table.periodStart),
])
```

#### 5.5.2 计算引擎产出 quota

`calculateAllocationPlan` 新增输出 `quotaSuggestions`：

1. 按 (customer, dc, product, week) 汇总 effective_demand
2. 乘以 `(1 + safetyStockRatio/100)` 得 `required_qty_ton`
3. 按 `customer_dc_warehouse_routes` 默认仓优先 + 备用仓兜底 → 落到具体大仓
4. 当前库存 + 已知未来船期 ETA 落到该周期 → `reserved_qty_ton`
5. `shortage_qty_ton = required − reserved`

#### 5.5.3 服务路由

新文件：`apps/stoka/server/modules/calculation/quotaRoutes.ts`

```text
GET  /api/quotas?customer_id=&period_start=&period_end=
POST /api/quotas/:id/lock     -- source=auto → manual，下次计算不覆盖
POST /api/quotas/:id/unlock   -- 反向
GET  /api/quotas/export.csv   -- 导出叫货单（按仓汇总）
```

`source='manual'` 行：下次计算只更新 `reserved_qty_ton` 与 `shortage_qty_ton`，不动 `required_qty_ton`。

#### 5.5.4 验收

- 跑一次计算后，`dc_warehouse_quotas` 有 auto 行
- POST `/api/quotas/:id/lock` 后，再计算不覆盖该行 required
- CSV 导出列：仓库 / 产品 / 周期 / 需求吨 / 已预留 / 缺口

#### 5.5.5 回滚

- drop table dc_warehouse_quotas
- 计算引擎去掉 quotaSuggestions 输出

---

### 5.6 Phase 5 — 前端进化（3-4 d）

#### 5.6.1 App.tsx 拆分（先重构不动逻辑）— 0.5 d

> 这一步可与 Phase 1-3 并行（不依赖后端改动）。

当前结构：[apps/stoka/src/App.tsx](../../apps/stoka/src/App.tsx) 4072 行单文件。

目标结构：

```text
apps/stoka/src/
  App.tsx                              ~400 行（路由 + 布局 + Auth）
  pages/
    DashboardPage.tsx
    DemandPage.tsx
    InventoryPage.tsx
    InventoryTimelinePage.tsx          ★ 新
    ShipmentPage.tsx
    QuotaPage.tsx                      ★ 新
    ResultPage.tsx
    AlertWorkspaceContent.tsx
    ParameterPage.tsx
    CustomerCenterPage.tsx
    MasterDataPage.tsx
    SystemSettingsPage.tsx
  components/
    DataTable.tsx, Panel.tsx, Field.tsx, StatGrid.tsx, Badge.tsx, Page.tsx, Message.tsx, ...
  hooks/
    useAppData.ts                      （封装现有 fetch）
  api/
    demands.ts, inventories.ts, ...    （封装现有 postJson/patchJson）
```

约束：

- 拆分这一 commit **零业务逻辑变化**，只搬代码、加 import/export
- 测试 [App.test.tsx](../../apps/stoka/src/App.test.tsx) 全过
- 提交信息：`refactor(stoka): split App.tsx into pages/ and components/ (no behavior change)`

#### 5.6.2 DemandPage 三档视图 — 1 d

文件：`apps/stoka/src/pages/DemandPage.tsx`

UI 要点：

- 顶部 4 个 tab：`粗略中期` / `详细近期` / `实际提货` / `生效需求`
- 前 3 个 tab：每档独立的列表 + CRUD（沿用现有 modal，档位预填且锁定）
- 「生效需求」tab：渲染 `effective_demand` 视图
  - 客户 / DC / 产品 / 日期 / 数量 / 档位 Badge
  - 「来自哪个原始记录」点击 → 跳前 3 个 tab 中对应行
- 录入提交检测覆盖：
  - 后端返回 supersededRows 列表
  - 前端弹 confirm：「该录入会覆盖 N 条更低档需求，确认？」并展示被覆盖行
- 被 supersede 的旧行：表格灰色显示 + `已被 XXX 覆盖` 链接

字段调整：

- 录入 modal 的「需求类型」下拉（[App.tsx:1631](../../apps/stoka/src/App.tsx)）改为：
  ```ts
  { value: 'rough_midterm', label: '粗略中期' },
  { value: 'detailed_nearterm', label: '详细近期' },
  { value: 'actual_pickup', label: '实际提货' },
  ```
- 加一个 `granularity` 下拉（quarter/month/week/day）

#### 5.6.3 InventoryPage 增强 — 0.3 d

文件：`apps/stoka/src/pages/InventoryPage.tsx`

新增表格列：

- `日均消耗 (吨)` ← 后端在 `/api/inventories` 列表里附带
- `可撑天数 (runway)` 加色块（< runway_critical 红 / < runway_warning 橙 / > overstock 灰黄）

顶部新增切换按钮：`列表 | 矩阵`

- 矩阵视图：行 = SKU，列 = 仓库，单元格 = runway 数字带色

#### 5.6.4 InventoryTimelinePage（新页）— 1.2 d

文件：`apps/stoka/src/pages/InventoryTimelinePage.tsx`

布局：

- 左侧筛选：仓库（多选）、SKU（多选）、时间窗 30/60/90 天
- 右侧时间轴（每个 SKU × 仓库一行）：
  - 上：当前库存折线，runway 见底点用红圆标记
  - 下：未来船期到货条（按 expected_available_date 横向定位，宽度 = 数量映射）
  - 红色横线 = 安全库存阈值
  - 黄色阴影区 = overstock 区域

实现技术：

- 第一版用 SVG + CSS（不引图表库），约 200 行
- 第二版若信息密度不够，再考虑引入 Recharts（评估 bundle size）

#### 5.6.5 QuotaPage（新页）— 0.5 d

文件：`apps/stoka/src/pages/QuotaPage.tsx`

布局：

- 表格：客户 × DC × 仓库 × 产品 × 周期 × required / reserved / shortage / source / status
- 操作按钮：`锁定`（auto → manual）/ `解锁`（manual → auto）/ `导出 CSV`
- 锁定行高亮黄色

#### 5.6.6 DashboardPage 增强 — 0.2 d

[apps/stoka/src/App.tsx:1262](../../apps/stoka/src/App.tsx) 的 `StatGrid` 增加卡片：

- `runway < 7 天 SKU 数`
- `压仓 SKU 数`
- `未确认 actual_pickup 笔数`（最近 7 天有 nearterm 但没有 actual 的）

#### 5.6.7 AlertWorkspace 增强 — 0.1 d

`alertTypeOptions`（[App.tsx:725](../../apps/stoka/src/App.tsx)）增加：

```ts
{ value: 'inventory_runway', label: '库存见底' },
{ value: 'overstock', label: '库存堆积' },
{ value: 'shipment_delay', label: '船期延误' },
```

#### 5.6.8 ParameterPage 增强 — 0.2 d

按 `category` 分组（`time` / `inventory` / `alert`），每组单独 Panel。alert 组增加图例说明 P0/P1 含义。

#### 5.6.9 验收

- 新建中期需求 → 新建近期同期需求 → 看到「生效需求」tab 显示 nearterm 值，中期行被标灰
- 库存折线页面能加载，时间轴上至少能看到 1 条船期到货条
- QuotaPage 锁定后再计算，required 不变
- Dashboard 新卡片数字与 Alert 中心筛选数量一致

---

### 5.7 Phase 6 — 操作日志 + 测试 + 数据校对（1 d）

#### 5.7.1 operationLog 新增 actionType

文件：[apps/stoka/server/modules/operationLog/operationLogService.ts](../../apps/stoka/server/modules/operationLog/operationLogService.ts)

新增 actionType：

- `demand_supersede`（Phase 2 已用）
- `quota_lock` / `quota_unlock`（Phase 4）
- `inventory_snapshot_recorded`（Phase 1，可选只对手动写入记录）

#### 5.7.2 端到端场景测试

新建 `apps/stoka/server/modules/calculation/threeTierScenario.test.ts`，4 个场景：

**场景 1：覆盖链路**

```text
1. 录入 midterm Q2 = 600 吨
2. 录入 nearterm 4 月 = 200 吨
3. 录入 actual_pickup 4/15 = 80 吨
跑计算 →
  effective_demand 在 4/15 取 actual=80
  4 月其余日取 nearterm 比例
  5-6 月取 midterm 比例
```

**场景 2：同档重录**

```text
录入 nearterm 4 月 = 200，再录入 4 月 = 250
旧行 status=superseded
新行 status=confirmed
operation_log 含 demand_supersede 条目
```

**场景 3：Runway 预警**

```text
仓 W1、产品 P1：
  on_hand=100, safety=20
  最近 30 天 actual_pickup=300 吨 → consumption=10 吨/天
  runway=(100-20)/10 = 8 天
alert_runway_warning_days=14 → 应生成 P1 alert
```

**场景 4：压仓预警**

```text
仓 W2、产品 P2：on_hand=600，consumption=10 吨/天 → DOS=60
overstock_dos_threshold_days=60 → 临界
调到 50 → 生成 P2 alert
```

#### 5.7.3 现有 seed 数据回归

```bash
npm run db:migrate
npm run db:seed
npm run test:run
npm run lint
npm run build
```

全部应通过。

#### 5.7.4 灰度建议

| 周次 | 范围 | 监控 |
|---|---|---|
| 第 1 周 | 内部 admin 账号试用三档录入 | demand_type 兼容字段持续双写 |
| 第 2 周 | planner 账号开放三档 | effective_demand 视图查询时间 |
| 第 3 周 | 删除 demand_type 字段 | 确认无服务还在读老字段 |

---

## 6. 跨阶段注意事项

### 6.1 数据兼容期

- demand_type 字段保留 1 个版本（约 2 周），写入同步双写：`demand_tier=X` + `demand_type=mapping(X)`
- 确认无服务在读 demand_type 后再删字段

### 6.2 性能监控

- effective_demand 视图：上线 2 周内每周抽查 `EXPLAIN ANALYZE`，> 200 ms 时换 materialized view
- inventory_snapshots：30 天内监控行数；每月 > 100 万行时考虑按月分区

### 6.3 操作日志归属

参考 [stoka-rules.md L195-205](../domain/stoka-rules.md)：

- demand_supersede 必须记录 `userId`
- PassAuth 平台管理员触发时按 `platformActor` 规范

### 6.4 备份范围

- `inventory_snapshots`、`dc_warehouse_quotas` 加入 UI 备份白名单（参考 [stoka-rules.md L211-218](../domain/stoka-rules.md)）

### 6.5 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| effective_demand 视图性能差 | 计算变慢 | 预留 cache 表设计；监控 EXPLAIN |
| 三档覆盖语义用户理解错 | 录入混乱 | UI 录入时明确显示「将覆盖 N 条」 |
| inventory_snapshots 膨胀 | DB 体积大 | 30 天后归档/月度抽样 |
| 历史 demand_type 残留依赖 | 升级阻塞 | 双写 + 全量审计后再删 |
| App.tsx 重构破坏现有功能 | 全员阻塞 | 测试覆盖 + 提交标 no-behavior-change |

---

## 7. 已确认业务判断

本次执行按下列判断落地。后续如业务方改变口径，另开计划做规则迁移。

| 编号 | 判断 |
|---|---|---|
| Q1 | 同档跨周期重录按整条覆盖：时间区间相交即旧行整条 `superseded`，不做半覆盖拆分。 |
| Q2 | `actual_pickup` 按日聚合，`granularity` 默认 `day`；一天多次提货由前端合并为一条日需求。 |
| Q3 | 大仓额度周期参数化，默认按周，使用 `parameters.quota_period_granularity` 控制。 |
| Q4 | runway 计算排除冻结库存：`runway = (on_hand - safety - frozen) / consumption`。 |
| Q5 | 客户优先级本版本不启用，继续作为后续扩展。 |
| Q6 | 本版本不接外部库存推送，只支持 UI 手工更新和内部 API。 |

---

## 8. Definition of Done

整个计划完成的标准：

- [ ] 三档需求可在 UI 录入，覆盖关系正确显示
- [ ] effective_demand 视图被计算引擎消费，结果与 superseded 行无关
- [ ] inventory_snapshots 每次库存写入自动追加（同事务）
- [ ] runway / overstock / shipment_delay 三类 alert 在测试场景下正确触发
- [ ] 风险等级 P0/P1/P2 阈值由 parameters 控制
- [ ] dc_warehouse_quotas 表存在，自动生成 + 可手动锁定
- [ ] App.tsx 拆分到 pages/ 目录，单文件 ≤ 800 行
- [ ] InventoryTimelinePage、QuotaPage 上线可用
- [ ] DashboardPage、AlertWorkspace、ParameterPage 三处增强生效
- [ ] 全量测试 + lint + build 通过
- [ ] [stoka-rules.md](../domain/stoka-rules.md) 更新到位
- [ ] demand_type 字段双写 1 个版本后清理

---

## 9. 术语表

| 术语 | 含义 |
|---|---|
| 三档 / tier | 需求按精度划分的层级：rough_midterm / detailed_nearterm / actual_pickup |
| 覆盖 / supersede | 高档位需求或同档位新行替代旧行的语义；旧行 status='superseded' 但不删除 |
| 生效需求 / effective_demand | 计算引擎实际使用的"折叠后"需求，每天取最高档值 |
| DC | Distribution Center，客户的下游仓 |
| 港口大仓 / warehouse | 我方在港口的入境仓库 |
| 大仓额度 / quota | 某 (客户, DC, 仓, 产品, 周期) 应预留的吨数 |
| runway | 当前库存按消耗速率还能撑的天数 |
| DOS | Days of Supply，库存能覆盖未来需求的天数（runway 的另一种表达） |
| 压仓 / overstock | DOS 超过阈值，导致库存堆积滞留 |
| consumption rate | 日均消耗，单位吨/天 |
| safety stock | 安全库存，库存计算时优先扣除的部分 |
| inventory snapshot | 每次库存变更同事务追加的时间序列记录 |

---

## 10. 修订记录

| 日期 | 作者 | 变更 |
|---|---|---|
| 2026-05-05 | 初版 | 仅含 Phase 计划 |
| 2026-05-05 | v2 | 合并业务需求 + 现状评估 + Phase 计划 + 术语表为单一文档 |
