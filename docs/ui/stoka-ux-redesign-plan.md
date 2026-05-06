# Stoka UX 重构方案（业务驱动 / 会议可演示）

本文承接 [docs/architecture/stoka-three-tier-demand-plan.md](../architecture/stoka-three-tier-demand-plan.md) —— 后者
解决了**三档需求 + 实时库存 runway + 大仓额度**的数据与计算能力，
但当前 UI 仍是「数据类型导向」（按表分页录入和查看），业务方在会议上
**无法一眼看出某个客户的某个产品在某周是否被满足、缺多少**。

本文提出一次系统性的 UX 重构，把 UI 从「数据维护工具」升级成
「**业务决策驾驶舱 + 操作工作台**」。

- 适用范围：`apps/stoka/src/`
- 阶段周期：约 8-10 个工作日
- 目标读者：前端实施者、产品/业务确认者、会议主持人
- 同步前置依赖：[stoka-three-tier-demand-plan.md](../architecture/stoka-three-tier-demand-plan.md) 的 P1-P4 已完成（数据与 API 已就绪）

---

## 1. 当前 UX 痛点诊断

### 1.1 信息架构是「按数据表组织」，不是「按业务问题组织」

现有导航：

```text
看板 / 数据录入 (需求+库存+船期) / 结果工作区 / 基础配置 / 系统管理
```

业务方要回答「客户 X 的产品 Y 在 4/15 那周是否被满足、缺多少」时，
必须**心算**地拼接：需求页 + 库存页 + 船期页 + 结果工作区 + 预警中心
五个页面的数据。**没有任何单页面能直接回答这个问题。**

### 1.2 没有「客户视角」入口

所有页面都是 (产品 × 仓库 × 时间) 维度的全局表。开会时业务方说
「我要看正新鸡排下周的覆盖情况」，运营人员需要在每个页面手工筛选客户。

### 1.3 时间维度被各页拆碎

- 需求有 `demand_date`
- 船期有 `eta` / `expected_available_date`
- 库存有 `update_time`
- runway 有"还能撑几天"

这些信息分散在 4 个页面，**没有一根主时间轴**把它们对齐到同一周/同一日。

### 1.4 总览看板信息密度低、无叙事

`DashboardPage` 只有 6-9 个统计卡片 + 一个风险表格。
- 「总需求 1200 吨」「当前缺口 80 吨」—— 缺口在哪个客户、哪个产品、哪一周？看不出
- 没有趋势、没有对比、没有「上次会议到现在变化了什么」

### 1.5 无法从结果反向追溯到原因

预警中心点进去看到「P0 库存不足」—— 哪条需求？是哪一档（mid/near/actual）？
对应哪个船期到货？默认仓还是备用仓？只能回到对应表手工翻。

### 1.6 录入交互对高频操作不友好

「实际提货 (actual_pickup)」是高频操作（每天/每周），但当前录入仍是
六字段 modal，与「粗略中期」走同一个 modal。

### 1.7 模块间割裂感

「客户中心」配 DC + 安全库存比例、「产品与仓库」配仓库 + 默认安全库存、
「参数管理」配预警阈值 —— 三页本质上都是「配置同一个客户的供应链参数」，
但分散在 3 个不相关的页面。

---

## 2. 设计目标

| 目标 | 对应业务诉求 |
|---|---|
| G1 一屏回答「某客户某产品某周覆盖如何」 | 会议核心问题 |
| G2 多视角切换（客户视角 / 产品视角 / 仓库视角） | 不同角色不同问题 |
| G3 任何"红/黄"指标可点击下钻到原因链路 | 故障排查 |
| G4 演示模式（全屏、大字、键盘翻页） | 会议投屏 |
| G5 显示「本次计算 vs 上次会议」差异 | 周会刚需 |
| G6 高频录入（actual_pickup）一行一秒 | 运营效率 |
| G7 配置类页面收拢到二级 | 减少日常干扰 |

### 非目标

- 不做移动端原生 App（当前用桌面浏览器演示即可）
- 不做实时协作多人光标
- 不做 BI 报表生成器
- 不引入大型图表库（仍用现有 SVG + CSS，必要时引 Recharts）

---

## 3. 重构后的信息架构

### 3.1 新导航（4 大区 vs 现状 5 区）

```text
🎯 工作台 (Workbench)              ← 业务方/会议主用
  ├─ 客户覆盖面板  (Coverage Board)  ★ 新 / 默认首页
  ├─ 周度需求矩阵  (Weekly Matrix)   ★ 新
  └─ 计划快照对比  (Snapshot Diff)   ★ 新

📥 数据录入 (Data Entry)            ← 计划员日常
  ├─ 客户需求 (三档)
  ├─ 实际提货快录 (Actual Pickup Quick Entry)  ★ 新页（高频专用）
  ├─ 当前库存
  ├─ 未来供应 (船期)
  └─ 大仓额度 (锁定/解锁/导出叫货单)

🔬 分析 (Analytics)                  ← 故障排查/深挖
  ├─ 库存水位时间轴
  ├─ 分配明细
  ├─ 缺口与建议
  └─ 预警中心

⚙️ 配置 (Configuration)              ← 偶尔维护
  ├─ 客户与 DC（合并：客户中心 + DC + 路由 + 安全库存%）
  ├─ 产品与仓库
  ├─ 参数管理
  └─ 系统设置 / 操作日志 / 备份恢复
```

### 3.2 核心理念

| 概念 | 含义 |
|---|---|
| **三视角** | 同一份数据可按「客户视角 / 产品视角 / 仓库视角」三个维度旋转 |
| **覆盖率** | (已分配 + 在途到货) / 生效需求 ∈ [0%, 100%+]，是所有页面的核心指标 |
| **状态色板** | 绿 ≥100% / 黄 80-100% / 橙 50-80% / 红 <50% / 灰 无需求；全站统一 |
| **下钻 (Drill)** | 任何彩色单元格点击 → 右侧滑出抽屉显示原因链路 |
| **快照** | 每次"重新计算"自动存一份；演示模式用快照而非 live data 防数据跳动 |

---

## 4. 核心页面设计

### 4.1 客户覆盖面板 (Coverage Board) ★ 默认首页

**回答的问题**："这周/下周/这月，每个客户的供应总览健康度"

```text
┌────────────────────────────────────────────────────────────────────┐
│  客户覆盖面板                                                      │
│  数据时点：2026-05-05 14:23  |  上次计算：今日 09:00  |  [重新计算] │
│                                                                    │
│  时间窗：[本周][下周][本月][自定义]   视角：[客户][产品][仓库]      │
├────────────────────────────────────────────────────────────────────┤
│                                                                    │
│  ┌─ 塔斯汀 (CUST-001) ────────────────────┐                        │
│  │  本周覆盖率 92% 🟡   缺口 12 吨          │                        │
│  │  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │                        │
│  │  土维艺起酥油 SKU-001    96% 🟢  -      │                        │
│  │  紫维艺起酥油 SKU-002    78% 🟠  12吨   │                        │
│  │  ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │                        │
│  │  ⚠ 1 条 P0 预警  [查看 →]                │                        │
│  └────────────────────────────────────────┘                        │
│                                                                    │
│  ┌─ 正新鸡排 (CUST-002) ──────────────────┐                        │
│  │  本周覆盖率 100% 🟢   缺口 0 吨          │                        │
│  │  ...                                    │                        │
│  └────────────────────────────────────────┘                        │
│                                                                    │
└────────────────────────────────────────────────────────────────────┘
```

#### 设计要点

- 每客户一张大卡片，按缺口严重程度排序（红的在最上）
- 卡片头部：本期覆盖率 + 总缺口 + 与上周对比箭头（↑↓）
- 卡片中部：该客户所有在售产品的覆盖率（mini bar）
- 卡片底部：未处理 P0/P1 预警数量
- 点击产品行 → 右侧抽屉显示该 (客户 × 产品) 的当周时间轴
- 三视角切换：
  - **客户视角**（默认）：每张卡片 = 一个客户
  - **产品视角**：每张卡片 = 一个 SKU，列出所有客户的覆盖情况
  - **仓库视角**：每张卡片 = 一个港口大仓，列出当前 runway / 待发船期 / 服务的 DC

#### 数据来源（无需后端改动）

- `/api/quotas?period_start=本周一&period_end=本周日` → 覆盖率
- `/api/alerts` → P0/P1 计数
- `/api/effective-demands` → 需求基数
- 与上周对比 = 拉两次快照做 diff（依赖 4.3）

---

### 4.2 周度需求矩阵 (Weekly Matrix) ★

**回答的问题**："未来 8 周里，所有客户产品的覆盖热力图"

```text
┌────────────────────────────────────────────────────────────────────────┐
│  周度需求矩阵                                                          │
│  视角：[客户×产品 ▾]   时间窗：未来 8 周                               │
│  筛选：客户 [全部▾]  产品 [全部▾]                                       │
├────────────────────────────────────────────────────────────────────────┤
│                                                                        │
│              W19  W20  W21  W22  W23  W24  W25  W26                    │
│              5/4  5/11 5/18 5/25 6/1  6/8  6/15 6/22                   │
│  塔斯汀 ─────────────────────────────────────────────────              │
│   SKU-001  🟢   🟢   🟡   🟢   🟢   🟢   ⚪   ⚪                       │
│            120   95   88   110  100  130   -    -                      │
│   SKU-002  🟢   🟠   🟠   🔴   🔴   🟡   🟢   ⚪                       │
│            80    65   58   30   25   75   90   -                       │
│                                                                        │
│  正新鸡排 ───────────────────────────────────────────────              │
│   SKU-002  🟢   🟢   🟢   🟢   🟢   🟢   🟢   🟢                       │
│            50    50   50   50   50   50   50   50                      │
│                                                                        │
│  图例：🟢满足 🟡 80-100% 🟠 50-80% 🔴 <50% ⚪无需求                     │
└────────────────────────────────────────────────────────────────────────┘
```

#### 设计要点

- 行 = (客户 × 产品)，列 = 未来 N 周
- 每格：颜色 + 数字（数字 = 该周需求吨数；hover 显示已分配/缺口/在途到货）
- 点击格子 → 右侧抽屉显示该 (客户, 产品, 周) 的完整链路
- 视角切换：
  - **客户 × 产品**（默认）
  - **仓库 × 产品**：行换成大仓
  - **客户 × DC**：行换成 (客户 × DC)，颜色按该 DC 覆盖率
- 列宽固定，行可固定第一列（横向滚动时客户名不消失）

#### 单元格抽屉内容（drill-down）

```text
┌─ 塔斯汀 / SKU-002 / W22 (5/25-5/31) ─────────────┐
│                                                   │
│  生效需求：120 吨                                 │
│   - 来源：detailed_nearterm  来自 [DEM-2399] →    │
│   - 历史：rough_midterm 100 吨 [已被覆盖]         │
│                                                   │
│  已分配：90 吨                                    │
│   - 上海仓现货 60 吨  [INV-12]                    │
│   - 厦门仓船期 30 吨  ETA 5/22  [SH-441]          │
│                                                   │
│  缺口：30 吨  🔴 P0                               │
│   - 原因：船期延误（厦门→上海调拨来不及）         │
│   - 建议：从备用仓青岛调拨 + 加急下一船           │
│                                                   │
│  [查看分配明细] [跳转预警] [跳转船期]              │
└───────────────────────────────────────────────────┘
```

---

### 4.3 计划快照对比 (Snapshot Diff) ★

**回答的问题**："上次开会到现在，哪些客户的覆盖变好/变差了？"

#### 实现要点

- 每次"重新计算"自动存一份快照（轻量 JSON：`{客户, 产品, 周, 覆盖率}`）
- 快照表 `plan_snapshots`：id, calculation_run_id, created_at, summary_json
- 默认对比"最近一次"vs"7 天前最接近的一次"，可手工选其它
- 视图按客户列出：覆盖率变化 ±%，缺口变化 ±吨

```text
┌────────────────────────────────────────────────────────────────────┐
│  计划对比                                                          │
│  基线：04-28 09:00 (周二会议)   目标：05-05 14:23 (今日重算)       │
├────────────────────────────────────────────────────────────────────┤
│                                                                    │
│  改善                                                              │
│   塔斯汀 / SKU-001 / W22    78% → 96%   ↑18%   缺口 22 → 4 吨     │
│   塔斯汀 / SKU-002 / W21    65% → 88%   ↑23%   缺口 28 → 10 吨    │
│                                                                    │
│  恶化                                                              │
│   塔斯汀 / SKU-002 / W22    90% → 50%   ↓40%   缺口 8 → 60 吨     │
│   原因：船期 SH-441 ETA 由 5/22 推迟到 5/29                        │
│                                                                    │
│  新出现风险                                                        │
│   正新鸡排 / SKU-002 / W26  无 → 70%   缺口 15 吨                  │
│   原因：actual_pickup 上调                                         │
└────────────────────────────────────────────────────────────────────┘
```

#### 后端改动（小）

- 新表 `plan_snapshots(id, calculation_run_id, created_at, summary_json)`
- 计算引擎结束时附加写一条 snapshot
- API: `GET /api/snapshots?from=&to=`、`GET /api/snapshots/diff?baseline=&target=`

---

### 4.4 出库登记 (Outbound Registration) ★

**回答的问题**："今天从 W 仓出了 N 吨 SKU 给 X 客户的 Y DC，一次录入两边数据都更新"

#### 设计动机

- 库存更新只回答"仓里剩多少"，不带客户去向
- actual_pickup 只回答"客户提了多少"，不动库存数字
- 两件事在业务流程里其实是**同一次出库动作**，分开录入是双倍工作

→ 合并为一次出库登记，**单事务**完成：
1. `inventories.on_hand_qty_ton -= qty`，写一条 `inventory_snapshots`
2. 写一条 `demand_plans` (`demand_tier='actual_pickup'`)
3. 写两条 operation_log（inventory_outbound + demand_create）

#### 形态

- 单页，无 modal
- 顶部一行 6 个 input：仓库 / 产品 / 数量 / 客户 / DC / 日期
- 回车 → 提交 → 字段保留（仓库/产品/客户/DC），焦点回数量框
- 下方实时显示今日已登记的出库列表，可单击撤销
- 底部显示该 (客户, DC, 产品) 本周 nearterm 计划 vs 已实际提货 vs 剩余

```text
┌──────────────────────────────────────────────────────────────────────┐
│  出库登记                                                            │
├──────────────────────────────────────────────────────────────────────┤
│  从 [上海仓 02-SH▾]  出 [SKU-001 土维艺▾]  [12 吨]                   │
│  给 [塔斯汀▾]  [华东 DC▾]   日期 [2026-05-05]   [↵ 登记]             │
├──────────────────────────────────────────────────────────────────────┤
│  库存预览：                                                          │
│   上海仓 SKU-001  当前 100 吨 → 提交后 88 吨                          │
│   ⚠ 提交后剩余 < 安全库存 (20 吨)，将触发 P0 预警                     │
├──────────────────────────────────────────────────────────────────────┤
│  今日登记：                                                          │
│   上海仓 → 塔斯汀 / 华东 / SKU-001 / 5/5 / 12 吨   [撤销]            │
│   广州仓 → 塔斯汀 / 华南 / SKU-002 / 5/5 / 8 吨    [撤销]            │
├──────────────────────────────────────────────────────────────────────┤
│  本周进度：塔斯汀 / 华东 / SKU-001                                   │
│   nearterm 计划：50 吨                                                │
│   已实际提货：32 吨 (64%)                                             │
│   剩余空间：18 吨                                                     │
└──────────────────────────────────────────────────────────────────────┘
```

#### 后端

新接口（不复用 `/api/demands`，因为要原子化做两件事）：

```text
POST /api/outbound          -- 创建一次出库
POST /api/outbound/:id/undo -- 撤销（24h 内）
```

详细契约见第 13.5 节。

---

## 5. 数据维护页瘦身

现有的录入页（DemandPage 三档 / InventoryPage / ShipmentPage / QuotaPage）
**功能上都已实现**，但下面三件事可以让它们更顺手：

### 5.1 DemandPage 三档 → 一页两 tab

- 一级 tab：「**计划录入**」（rough + nearterm）/ 「**实际提货**」（actual）
- "计划录入" 内再细分中期/近期 sub-tab
- 主题：把「actual_pickup」从普通 tab 升格为独立入口（导航也独立）

### 5.2 客户中心 + 客户 DC + 路由 + 安全库存%「四合一」

```text
配置 → 客户与 DC
  └─ 客户卡片（左列表）
       └─ 选中后右侧显示
            ├─ 该客户的所有 DC
            ├─ 每个 DC 的安全库存%、预估分摊%
            ├─ 每个 DC 的默认/备用仓映射
            └─ 该客户当前供应的产品清单（product_customer_bindings）
```

把现在散在 3 个页面的客户配置拢到一个「客户工作台」，**配置完一个客户离开
不用换页**。

### 5.3 参数管理 → 「业务参数 / 系统参数」分页

- 业务参数（计划员可改）：风险阈值、runway 天数、压仓 DOS、消耗回看天数
- 系统参数（管理员可改）：船期相关、仓储相关、备份相关

---

## 6. 通用组件升级

| 组件 | 当前 | 升级 |
|---|---|---|
| 状态色 | 散落，各页不统一 | 统一 token：`covered/warning/critical/missing` |
| 覆盖率徽章 | 无 | `<CoverageBadge percent={92} />` 自动着色 |
| 时间轴 | InventoryTimelinePage 内一次性 | 抽出 `<MiniTimeline />` 给抽屉用 |
| 抽屉 | 不存在 | `<DrillDrawer />` 右侧滑出，承载所有 drill |
| 三视角切换 | 不存在 | `<LensSwitch lenses={['customer','product','warehouse']} />` |
| 快照对比 diff | 不存在 | `<DiffRow before={} after={} />` |
<!-- 演示模式行已移除：业务方决定不做独立投屏页，常规页面自身需做到会议可读 -->

---

## 7. Phase 计划

### 7.0 阶段一览

| Phase | 标题 | 工作量 | 依赖 |
|---|---|---|---|
| A | 代码结构整理（拆 StokaApp.tsx） | 1 d | — |
| B | 信息架构调整（导航重组 + 路由） | 0.5 d | A |
| C | 通用组件库（状态色、抽屉、徽章、矩阵） | 1.5 d | A |
| D | 客户覆盖面板（默认首页） | 2 d | B、C |
| E | 周度需求矩阵 + 单元格抽屉 | 2 d | C |
| F | 计划快照对比（含后端 plan_snapshots 表） | 1.5 d | C |
| G | 实际提货快录 | 0.5 d | D |
| H | 数据维护页瘦身（客户配置四合一） | 1 d | C |
| I | 验收 + 测试 + 文档 | 0.5 d | 全部 |

总：约 **10 个工作日**，可压缩到 7 d（D/E 并行）。

### 7.1 Phase A — 代码结构整理（1 d）

**目标**：把 [pages/StokaApp.tsx](../../apps/stoka/src/pages/StokaApp.tsx) 4386 行
拆成 12 个独立文件，零业务逻辑变化。这是前置阻塞项，
没有它后面所有 Phase 都难做。

```text
src/
  App.tsx                              ← 路由 + Auth + 布局壳
  pages/
    workbench/
      CoverageBoardPage.tsx            ★ Phase D
      WeeklyMatrixPage.tsx             ★ Phase E
      SnapshotDiffPage.tsx             ★ Phase F
    entry/
      DemandPage.tsx
      ActualPickupQuickEntryPage.tsx   ★ Phase G
      InventoryPage.tsx
      ShipmentPage.tsx
      QuotaPage.tsx
    analytics/
      InventoryTimelinePage.tsx
      AllocationsPage.tsx              ← 从 ResultPage 拆出
      ShortagesPage.tsx                ← 从 ResultPage 拆出
      AlertsPage.tsx                   ← 从 AlertWorkspaceContent 拆出
    config/
      CustomerWorkbenchPage.tsx        ★ Phase H（合并）
      MasterDataPage.tsx
      ParameterPage.tsx
    system/
      SystemSettingsPage.tsx
      LogsPage.tsx
  components/
    DataTable.tsx, Panel.tsx, Field.tsx, StatGrid.tsx, Badge.tsx, Page.tsx, ...
    CoverageBadge.tsx                  ★ Phase C
    DrillDrawer.tsx                    ★ Phase C
    LensSwitch.tsx                     ★ Phase C
    StatusCell.tsx                     ★ Phase C
    MiniTimeline.tsx                   ★ Phase C
  hooks/
    useAppData.ts
    useSnapshots.ts                    ★ Phase F
  api/
    demands.ts, inventories.ts, quotas.ts, snapshots.ts, ...
  styles/
    statusTokens.css                   ★ Phase C
```

**约束**：
- 拆分 commit **零业务逻辑变化**，只 import/export
- 测试 [App.test.tsx](../../apps/stoka/src/App.test.tsx) 全过
- 提交标题：`refactor(stoka): split StokaApp.tsx into feature modules (no behavior change)`

**验收**：
- 单文件最大 ≤ 800 行
- `npm run test:run && npm run lint && npm run build` 通过

---

### 7.2 Phase B — 信息架构调整（0.5 d）

文件：[App.tsx](../../apps/stoka/src/App.tsx) 路由 + 导航定义

变更：
- 把现有 5 区导航重排为 4 区（工作台 / 数据录入 / 分析 / 配置）
- 默认登录后 view 从 `dashboard` 改为 `coverage_board`
- 旧 `dashboard` 路由保留 30 天，重定向到 `coverage_board`，控制台 warn

**验收**：
- 不同角色登录后看到正确的默认页（admin/planner → 覆盖面板，看板账号 → 演示模式）
- 旧 URL 重定向工作

---

### 7.3 Phase C — 通用组件库（1.5 d）

#### 状态色 token

`src/styles/statusTokens.css`：

```css
:root {
  --status-covered: #16a34a;   /* 绿 ≥100% */
  --status-warning: #eab308;   /* 黄 80-100% */
  --status-risk:    #f97316;   /* 橙 50-80% */
  --status-critical:#dc2626;   /* 红 <50% */
  --status-missing: #94a3b8;   /* 灰 无需求 */
}
```

辅助函数 `coverageStatus(percent: number) → 'covered' | 'warning' | 'risk' | 'critical' | 'missing'`

#### `<CoverageBadge percent={92} />`

数字 + 圆点，自动取 token 色。

#### `<StatusCell value={tons} percent={92} />`

矩阵单元格，背景色按 percent，前景显示数字，hover tooltip 显示明细。

#### `<DrillDrawer open={} onClose={} title={}>...</DrillDrawer>`

右侧滑出抽屉（宽 480px），内部用 children 渲染。带快捷键 `Esc` 关闭。

#### `<LensSwitch lenses={['customer','product','warehouse']} value={} onChange={} />`

三视角切换 chips。

#### `<MiniTimeline rows={} weeks={8} />`

复用 InventoryTimelinePage 的渲染逻辑，单行精简版供抽屉使用。

#### `<BriefingShell>{...}</BriefingShell>`

隐藏全局 chrome，放大字号，键盘事件监听。

**验收**：
- Storybook 页（或一个 demo 路由 `/stoka/_components`）能展示所有新组件
- 单元测试覆盖 `coverageStatus()` 边界条件

---

### 7.4 Phase D — 客户覆盖面板（2 d）

文件：`src/pages/workbench/CoverageBoardPage.tsx`

#### 数据接口

需要后端新增/扩展（薄封装现有 API）：

```text
GET /api/coverage/board?period=this_week
  返回：[{
    customerId, customerName,
    coveragePercent, shortageQtyTon, deltaVsLastWeek,
    products: [{ productId, productName, percent, shortage }],
    p0AlertCount, p1AlertCount,
  }]
```

实现：聚合 `effective_demand + allocations + quotas + alerts` 几张表，
按客户分组。可以放在 `apps/stoka/server/modules/calculation/coverageRoutes.ts`。

#### 组件树

```text
CoverageBoardPage
  ├─ PeriodPicker (本周/下周/本月/自定义)
  ├─ LensSwitch
  ├─ CustomerCardGrid
  │    └─ CustomerCoverageCard × N
  │         ├─ CoverageBadge
  │         ├─ DeltaArrow
  │         └─ ProductMiniBar × M
  └─ DrillDrawer (复用)
```

**验收**：
- 至少有 2 个客户的真实数据卡片显示
- 三视角切换工作
- 卡片按缺口严重度排序
- 点击产品行 → 抽屉打开 → 显示 4.2 节描述的内容

---

### 7.5 Phase E — 周度需求矩阵（2 d）

文件：`src/pages/workbench/WeeklyMatrixPage.tsx`

#### 数据接口

```text
GET /api/coverage/matrix?lens=customer_product&from=2026-05-04&weeks=8
  返回：{
    weeks: ['W19','W20',...,'W26'],
    rows: [{
      key: 'CUST-001::SKU-001',
      label: { customer: '塔斯汀', product: '土维艺起酥油' },
      cells: [{ week: 'W19', requiredQty, allocatedQty, shortageQty, percent }, ...]
    }]
  }
```

实现思路：基于 `effective_demand` 按 (customer, product, ISO week) 分组聚合，
join `quotas/allocations` 得到 allocated。

#### 渲染

- HTML table + sticky 第一列
- 每个 cell 用 `<StatusCell>`
- 列宽固定 80px，cell 内显示数字
- hover 弹小 tooltip 显示明细
- 点击 cell → DrillDrawer 打开

#### 视角切换

- `customer × product`（默认）
- `warehouse × product`：行 key = `WH-001::SKU-001`
- `customer × dc`：行 key = `CUST-001::DC-001`

**验收**：
- 8 周 × 10 行的矩阵渲染流畅
- 三视角切换瞬时（< 200 ms）
- Drill 抽屉显示 4.2 节描述的链路

---

### 7.6 Phase F — 计划快照对比（1.5 d）

#### 后端

新表：

```sql
create table plan_snapshots (
  id text primary key,
  calculation_run_id text not null references calculation_runs(id),
  created_at timestamptz not null default now(),
  summary_json jsonb not null  -- {customerId, productId, weekIso, percent, shortage}[]
);
```

计算引擎结束时附加：

```ts
await pool.query(
  `insert into plan_snapshots (id, calculation_run_id, summary_json) values ($1, $2, $3)`,
  [createId('SNAP'), runId, JSON.stringify(buildCoverageSummary(result))]
);
```

API：

```text
GET /api/snapshots?from=&to=             -- 列出快照
GET /api/snapshots/diff?baseline=&target= -- 计算两份 diff
```

diff 算法：按 `(customer, product, weekIso)` 拼 key，对比 percent 变化超过 5% 或缺口变化超过 5 吨即纳入。分类：改善 / 恶化 / 新风险 / 已消除。

#### 前端

文件：`src/pages/workbench/SnapshotDiffPage.tsx`

布局参考 4.3 节示意图。

**验收**：
- 跑两次计算后，`plan_snapshots` 有两条记录
- diff 页面能正确分类显示
- 默认选中"最近一次 vs 7 天前最接近的一次"

---

### 7.7 Phase G — 出库登记（1 d）

> 业务方决定不做独立投屏页：会议靠覆盖面板 + 周度矩阵自身的可读性即可。
> 因此 Coverage Board / Weekly Matrix 必须自身做到「会议级可读」：
> - 卡片字号 ≥ 16px，关键数字 ≥ 28px
> - 色板对比度满足 WCAG AA（前后景对比 ≥ 4.5:1）
> - 默认信息密度适中，复杂细节走 drill 抽屉，不堆在主屏
> - 浏览器全屏 (F11) 即视为"演示状态"，不需要单独路由

#### 出库登记页

文件：`src/pages/entry/OutboundRegistrationPage.tsx`

UI 详细见第 4.4 节。

#### 后端

文件：`apps/stoka/server/modules/outbound/outboundService.ts`（新模块）+ `outboundRoutes.ts`

`POST /api/outbound` 单事务实现：

```ts
await pool.transaction(async (client) => {
  // 1. 校验：客户-DC 归属、客户-产品供应关系、库存足够
  await assertCustomerOwnsDc(client, customerId, dcId)
  await assertCustomerProductBinding(client, customerId, productId)
  const inv = await client.query('select * from inventories where warehouse_id=$1 and product_id=$2 for update', [warehouseId, productId])
  if (Number(inv.rows[0].on_hand_qty_ton) < qty) badRequest('库存不足')

  // 2. 减库存 + 写 snapshot（复用 inventoryService.upsertInventory，它已带事务内 snapshot）
  await upsertInventory(client, userId, { id: inv.rows[0].id, ...newInventoryFields })

  // 3. 写 actual_pickup demand 行（复用 demandService.createDemand，会触发 supersede 检测）
  const demand = await createDemand(client, userId, {
    customerId, dcId, productId, demandTier: 'actual_pickup',
    demandStartDate: date, demandEndDate: date,
    quantityTon: qty.toString(), source: 'outbound_registration',
  })

  // 4. 写出库登记主行用于撤销追溯
  const outboundId = createId('OUT')
  await client.query(`insert into outbound_logs (id, warehouse_id, product_id, customer_id, dc_id, demand_id, qty_ton, occurred_on, created_by) values (...)`, [...])

  // 5. 操作日志
  await logOperation(client, { userId, actionType: 'outbound_register', objectType: 'outbound', objectId: outboundId, newValue: {...} })

  return { outboundId, demandId: demand.id }
})
```

`POST /api/outbound/:id/undo`：
- 仅允许 24 小时内撤销，且仅创建者本人或 admin
- 反向：把库存数字加回去 + cancel 对应 demand 行（不删，标 status='cancelled'）+ 写撤销日志

#### 新表

```sql
create table outbound_logs (
  id text primary key,
  warehouse_id text not null references warehouses(id),
  product_id text not null references products(id),
  customer_id text not null references customers(id),
  dc_id text not null references customer_dcs(id),
  demand_id text references demand_plans(id),
  qty_ton numeric(12,3) not null,
  occurred_on date not null,
  created_by text references users(id),
  created_at timestamptz not null default now(),
  cancelled_at timestamptz,
  cancelled_by text references users(id),
  foreign key (customer_id, dc_id) references customer_dcs(customer_id, id)
);
create index idx_outbound_today on outbound_logs (occurred_on desc, created_by);
```

#### 验收

- 录一条出库 ≤ 5 秒
- 库存数字、actual_pickup 行、operation_log 三处全部更新
- 24h 内可撤销；超过显示"已超撤销窗口，请联系管理员"
- 库存不足时前端提示，**不允许提交**
- 接口契约符合第 13.5 节

---

### 7.8 Phase H — 数据维护页瘦身（1 d）

#### 客户配置「四合一」

文件：`src/pages/config/CustomerWorkbenchPage.tsx`（新）

合并：
- 现 `CustomerCenterPage`（客户基本信息 + DC + 路由）
- 现 `MasterDataPage` 中的「product_customer_bindings」部分
- 现 `ParameterPage` 中的客户级参数（如有）

布局：左侧客户列表（搜索 + 新建），右侧选中客户的 4 个 sub-tab（基本信息 / DC / 路由 / 在售产品）。

#### DemandPage 一级 tab 重组

调整为：
- Tab1「计划录入」(rough + nearterm 用 sub-tab)
- Tab2「实际提货」（链接到 ActualPickupQuickEntryPage）

**验收**：
- 客户工作台一页内能完成单客户全部配置
- 旧链接自动重定向

---

### 7.9 Phase I — 验收 + 测试 + 文档（0.5 d）

- 端到端测试：
  - 录入 actual_pickup 后，覆盖面板对应客户卡片数字立即变
  - 矩阵某 cell drill → 抽屉链路完整
  - 跑两次计算后，diff 页正确显示
  - 浏览器全屏下覆盖面板 / 矩阵字号、对比度满足会议可读
- 更新 [trada-ui-design-system.md](trada-ui-design-system.md) 加入新 token + 组件
- 在 [stoka-rules.md](../domain/stoka-rules.md) UI 风格章节同步更新

---

## 8. 角色 × 页面权限矩阵

| 页面 | admin | planner | upstream_inventory | upstream_shipment | dashboard_only |
|---|---|---|---|---|---|
| 覆盖面板 | ✅ | ✅ | 👁 只读 | 👁 只读 | 👁 只读 |
| 周度矩阵 | ✅ | ✅ | 👁 只读 | 👁 只读 | 👁 只读 |
| 计划对比 | ✅ | ✅ | 👁 只读 | 👁 只读 | 👁 只读 |
| 客户需求 | ✅ | ✅ | ❌ | ❌ | ❌ |
| 实际提货快录 | ✅ | ✅ | ❌ | ❌ | ❌ |
| 当前库存 | ✅ | ✅ | ✅ | 👁 | ❌ |
| 未来供应 | ✅ | ✅ | 👁 | ✅ | ❌ |
| 大仓额度 | ✅ | ✅ | 👁 | 👁 | ❌ |
| 分析 (×4) | ✅ | ✅ | 👁 | 👁 | 👁 |
| 配置 | ✅ | ⚠️ 部分 | ❌ | ❌ | ❌ |
| 系统管理 | ✅ | ❌ | ❌ | ❌ | ❌ |

---

## 9. 风险与缓解

| 风险 | 影响 | 缓解 |
|---|---|---|
| Phase A 重构破坏现有功能 | 全员阻塞 | 强制 0 行为变化 + 每步跑测试 |
| 矩阵在大数据量下卡顿 | 会议体验差 | 限制每屏 ≤ 30 行 + 虚拟滚动 |
| 快照表膨胀 | DB 体积 | 默认 180 天滚动清理；标记"重要"的不清 |
| 业务方不愿放弃旧 dashboard | 推不动 | 旧 dashboard 保留 30 天，并排显示，让数据说话 |
| 三视角概念业务方不理解 | 学习成本 | 首次访问弹一次 onboarding；视角切换处放小问号 |

---

## 10. 已落定关键决策（启动前已与业务确认）

| 编号 | 决策 | 落地要点 |
|---|---|---|
| D1 | **ISO 周作为时间分组键**（周一-周日，按 Asia/Shanghai 切） | 矩阵列头主显示日期范围 `5/4-5/10`，副显示 `W19` 小字；后端聚合 SQL 统一用 `EXTRACT(ISOYEAR / WEEK FROM date AT TIME ZONE 'Asia/Shanghai')` |
| D2 | **覆盖率 ≥100% 一律显示绿色 + 真实数字** | 不在覆盖率色板里夹带压仓判断；> 150% 时 hover tooltip 提示 "已分配 > 1.5× 需求，请配合压仓预警查看"；客户卡片可显示「分配过量 N 吨」小字但**不变红** |
| D3 | **快照保留 180 天 + 「标记重要」不清** | `parameters.snapshot_retention_days = 180`；标记字段 `plan_snapshots.pinned boolean default false`；清理走 cron / 手动触发任一 |
| D4 | **不做独立投屏页** | 取消 BriefingPage / BriefingShell；常规页面（覆盖面板、矩阵）必须自身做到「会议级可读」：关键数字 ≥ 28px、对比度 WCAG AA、信息密度适中。浏览器 F11 即视为演示状态 |
| D5 | **全站固定 Asia/Shanghai 时区**，不做用户级时区设置 | 所有 date-only 字段按 Asia/Shanghai 切；timestamptz 字段 UI format 时强制 `+08:00`；ISO week 计算同样按 Asia/Shanghai |
| D6 | **客户配置「四合一」不影响 PassAuth 边界** | 仅 UI 信息架构重组，数据归属、操作日志归属、角色权限规则全部不变；参考 [stoka-rules.md](../domain/stoka-rules.md) L195-205 |

---

## 11. Definition of Done

- [ ] StokaApp.tsx 拆成 ≤ 800 行 / 文件
- [ ] 默认登录后看到「客户覆盖面板」
- [ ] 周度矩阵能在三视角切换并 drill 到原因链路
- [ ] 计划对比页能展示两份快照的差异
- [ ] 覆盖面板 + 矩阵在浏览器全屏下满足会议可读性（关键数字 ≥ 28px，对比度 WCAG AA）
- [ ] ISO 周聚合 + Asia/Shanghai 时区在所有视图中一致
- [ ] 覆盖率 >100% 显示规则按 D2 落地
- [ ] 快照保留 180 天 + pinned 字段生效
- [ ] 出库登记单条录入 ≤ 5 秒，库存 / actual_pickup / 日志三处全部更新
- [ ] 客户配置工作台一页完成单客户全部维护
- [ ] 角色权限矩阵生效
- [ ] 所有新页面遵循第 16 节 loading / empty / error 规范
- [ ] 所有新接口符合第 13 节 API 契约
- [ ] [trada-ui-design-system.md](trada-ui-design-system.md) 同步更新
- [ ] 全量测试 + lint + build 通过

---

## 12. 修订记录

| 日期 | 作者 | 变更 |
|---|---|---|
| 2026-05-05 | 初版 | 业务驱动 UX 重构方案 |
| 2026-05-05 | v2 | 落定 D1-D6 关键决策（ISO 周、覆盖率显示、快照 180 天、移除独立投屏页、Asia/Shanghai 时区、PassAuth 边界不变） |
| 2026-05-05 | v3 | 把"实际提货快录"升级为"出库登记"（一次录入两边数据都更新）；补全 API 契约 / 关键 SQL / 工具选型 / UI 状态规范四节，使 plan 可直接交付给 agent 实操 |

---

## 13. API 契约（agent 实操规范）

> 通用约定（全站一致）：
> - 错误体：`{ "message": string }` + 对应 HTTP status；HttpError 已在 [errors.ts](../../apps/stoka/server/shared/errors.ts) 提供
> - 列表响应：`{ "rows": [...] }`
> - 单条响应：`{ "row": {...} }`
> - 数量字段全部 `string`（避免 JS number 精度），UI 用 `Number()` 转
> - 日期字段 `YYYY-MM-DD`；时间戳 ISO 8601 + `+08:00`
> - 鉴权：所有接口走现有 `requireAuth` / `requireRole` 中间件
> - 空数据：返回 `{ rows: [] }`，不返回 404

### 13.1 `GET /api/coverage/board?period=this_week|next_week|this_month|custom&from=&to=`

**请求**：
- `period` 必填，枚举 4 选 1
- `period=custom` 时 `from` `to` 必填，YYYY-MM-DD

**响应**（200）：
```jsonc
{
  "asOf": "2026-05-05T14:23:00+08:00",
  "lastCalculationAt": "2026-05-05T09:00:00+08:00",
  "period": { "from": "2026-05-04", "to": "2026-05-10", "label": "本周 (W19)" },
  "rows": [
    {
      "customerId": "CUST-001",
      "customerName": "塔斯汀",
      "coveragePercent": "92.0",   // string，覆盖率数字
      "shortageQtyTon": "12.000",
      "deltaVsPreviousPeriod": {   // null 表示无可对比基线
        "coveragePercent": "+5.0",
        "shortageQtyTon": "-8.000"
      },
      "products": [
        {
          "productId": "SKU-001", "productName": "土维艺起酥油",
          "coveragePercent": "96.0", "shortageQtyTon": "0.000"
        },
        {
          "productId": "SKU-002", "productName": "紫维艺起酥油",
          "coveragePercent": "78.0", "shortageQtyTon": "12.000"
        }
      ],
      "alertCounts": { "P0": 1, "P1": 0, "P2": 0, "P3": 0 }
    }
  ]
}
```

**错误**：
- 400 `{message: "period 参数缺失"}` / `{message: "from/to 必须为 YYYY-MM-DD"}` / `{message: "to 不能早于 from"}`

### 13.2 `GET /api/coverage/matrix?lens=&from=&weeks=`

**请求**：
- `lens` 枚举：`customer_product` (默认) / `warehouse_product` / `customer_dc`
- `from` 必填，YYYY-MM-DD（被 normalize 到 ISO 周一）
- `weeks` 必填，整数 1-26

**响应**（200）：
```jsonc
{
  "lens": "customer_product",
  "weeks": [
    { "isoYear": 2026, "isoWeek": 19, "from": "2026-05-04", "to": "2026-05-10", "label": "5/4-5/10" },
    { "isoYear": 2026, "isoWeek": 20, "from": "2026-05-11", "to": "2026-05-17", "label": "5/11-5/17" }
  ],
  "rows": [
    {
      "key": "CUST-001::SKU-001",
      "label": { "primary": "塔斯汀", "secondary": "土维艺起酥油" },
      "cells": [
        {
          "isoWeek": 19,
          "requiredQtyTon": "120.000",
          "allocatedQtyTon": "115.000",
          "shortageQtyTon": "5.000",
          "coveragePercent": "95.8",
          "status": "warning",  // covered | warning | risk | critical | missing
          "tooltip": null        // 可空；> 150% 时填 "已分配 > 1.5× 需求..."
        }
      ]
    }
  ]
}
```

### 13.3 `GET /api/coverage/cell?lens=&rowKey=&isoYear=&isoWeek=`

矩阵单元格 drill。返回该 (key, week) 的完整链路：

**响应**（200）：
```jsonc
{
  "context": {
    "customerId": "CUST-001", "customerName": "塔斯汀",
    "dcId": null,                        // lens=customer_product 时为 null
    "productId": "SKU-002", "productName": "紫维艺起酥油",
    "isoWeek": 22, "weekRange": "5/25-5/31"
  },
  "effectiveDemand": {
    "totalQtyTon": "120.000",
    "sourceTier": "detailed_nearterm",
    "sourceDemandIds": ["DEM-2399"],
    "supersededHistory": [
      { "demandId": "DEM-2010", "tier": "rough_midterm", "qtyTon": "100.000" }
    ]
  },
  "allocations": [
    { "id": "ALLOC-1", "sourceType": "current_inventory", "warehouseId": "WH-001", "warehouseName": "上海仓", "qtyTon": "60.000", "availableDate": "2026-05-22" },
    { "id": "ALLOC-2", "sourceType": "shipment", "shipmentId": "SH-441", "warehouseId": "WH-006", "warehouseName": "厦门仓", "qtyTon": "30.000", "availableDate": "2026-05-22", "eta": "2026-05-22" }
  ],
  "shortage": {
    "qtyTon": "30.000",
    "reason": "调拨来不及",
    "riskLevel": "P0",
    "suggestedAction": "从备用仓青岛调拨 + 加急下一船"
  },
  "alerts": [
    { "id": "ALERT-1", "type": "shipment_delay", "riskLevel": "P0", "reason": "SH-441 ETA 由 5/22 推迟到 5/29" }
  ]
}
```

### 13.4 快照接口

`GET /api/snapshots?from=&to=&pinnedOnly=`

**响应**：
```jsonc
{
  "rows": [
    {
      "id": "SNAP-20260505-1423",
      "calculationRunId": "RUN-...",
      "createdAt": "2026-05-05T14:23:00+08:00",
      "createdBy": { "userId": "USER-JUNYU", "displayName": "王钧宇" },
      "pinned": false,
      "summary": { "customerCount": 2, "shortageQtyTon": "75.000", "p0AlertCount": 3 }
    }
  ]
}
```

`GET /api/snapshots/diff?baseline=SNAP-A&target=SNAP-B`

**响应**：
```jsonc
{
  "baseline": { "id": "SNAP-A", "createdAt": "..." },
  "target":   { "id": "SNAP-B", "createdAt": "..." },
  "improved": [
    { "customerId": "CUST-001", "productId": "SKU-001", "isoWeek": 22,
      "beforePercent": "78.0", "afterPercent": "96.0", "deltaPercent": "+18.0",
      "beforeShortage": "22.000", "afterShortage": "4.000" }
  ],
  "worsened":  [ ... 同结构 ... ],
  "newRisks":  [ ... 同结构，beforePercent=null ... ],
  "resolved":  [ ... 同结构，afterPercent=null ... ]
}
```

`POST /api/snapshots/:id/pin` / `POST /api/snapshots/:id/unpin` — 标记/取消重要

### 13.5 出库登记接口

`POST /api/outbound`

**请求**：
```jsonc
{
  "warehouseId": "WH-001",
  "productId": "SKU-001",
  "qtyTon": "12.000",
  "customerId": "CUST-001",
  "dcId": "TST-DC-001",
  "occurredOn": "2026-05-05",
  "remark": "可空"
}
```

**响应**（201）：
```jsonc
{
  "row": {
    "id": "OUT-...",
    "demandId": "DEM-...",
    "inventoryAfter": {
      "onHandQtyTon": "88.000",
      "willBreachSafety": false
    }
  }
}
```

**错误**：
- 400 `{message:"库存不足，当前 8 吨，需 12 吨"}`
- 400 `{message:"客户与 DC 不匹配"}`
- 400 `{message:"该客户当前未供应此产品"}`
- 403 `{message:"无权登记出库"}`

`POST /api/outbound/:id/undo`

**约束**：
- 24h 内 + 创建者本人或 admin
- 反向：库存数字加回 + 关联 demand 行 `status='cancelled'` + 写撤销日志

**错误**：
- 400 `{message:"已超 24 小时撤销窗口"}`
- 403 `{message:"只能撤销本人登记的出库"}`

### 13.6 现有接口需要扩展的字段

| 接口 | 增加字段 | 用途 |
|---|---|---|
| `GET /api/inventories` | `runwayDays`、`dailyConsumptionTon` | 已有但确认前端拉到 |
| `GET /api/effective-demands` | `sourceTier`、`isoYear`、`isoWeek` | Coverage Board / Matrix 聚合用 |
| `GET /api/quotas` | `coveragePercent` | 用于矩阵单元格颜色 |

---

## 14. 关键聚合 SQL 模板（避免 agent 重写计算逻辑）

> 实施约定：所有聚合 SQL 放在 `apps/stoka/server/modules/coverage/coverageQueries.ts` 单文件，
> 用模板字符串 + 参数化查询。Drizzle ORM 有局限，这里允许直接写 raw SQL。

### 14.1 ISO 周分组工具

PG 端：
```sql
extract(isoyear from (demand_date at time zone 'Asia/Shanghai'))::int as iso_year,
extract(week    from (demand_date at time zone 'Asia/Shanghai'))::int as iso_week
```

JS 端在 [`apps/stoka/server/shared/dates.ts`](../../apps/stoka/server/shared/dates.ts) 扩展（不要引 date-fns）：

```ts
// 给定 YYYY-MM-DD，返回该日期所在 ISO 周（按 Asia/Shanghai 切）
export function getIsoWeek(date: DateOnly): { isoYear: number; isoWeek: number }

// 给定 ISO 周，返回周一 / 周日的 YYYY-MM-DD
export function startOfIsoWeek(isoYear: number, isoWeek: number): DateOnly
export function endOfIsoWeek(isoYear: number, isoWeek: number): DateOnly

// 给定 from + weeks，返回 [{isoYear, isoWeek, from, to, label}]
export function buildIsoWeekWindow(from: DateOnly, weeks: number): Array<{...}>
```

实现思路（不引外部库）：用 UTC 偏移 +8h 计算"本地"日期，再用标准 ISO 周算法（周四规则）。**单元测试必须覆盖跨年场景**（2025-12-29 ~ 2026-01-04 这种）。

### 14.2 Coverage Board 单客户聚合

```sql
-- 给定 customerId 和 [from, to]，求每个产品的覆盖率
with effective as (
  select
    customer_id, dc_id, product_id,
    sum(quantity_ton) as required_qty_ton
  from effective_demand
  where customer_id = $1
    and demand_date >= $2 and demand_date <= $3
  group by customer_id, dc_id, product_id
),
allocated as (
  select
    a.customer_id, a.dc_id, a.product_id,
    sum(a.allocated_qty_ton) as allocated_qty_ton
  from allocations a
  where a.customer_id = $1
    and a.required_date >= $2 and a.required_date <= $3
  group by a.customer_id, a.dc_id, a.product_id
)
select
  e.product_id,
  p.product_name,
  e.required_qty_ton,
  coalesce(al.allocated_qty_ton, 0) as allocated_qty_ton,
  greatest(0, e.required_qty_ton - coalesce(al.allocated_qty_ton, 0)) as shortage_qty_ton,
  case when e.required_qty_ton > 0
       then round(100.0 * coalesce(al.allocated_qty_ton, 0) / e.required_qty_ton, 1)
       else null end as coverage_percent
from effective e
join products p on p.id = e.product_id
left join allocated al
  on al.customer_id = e.customer_id and al.dc_id = e.dc_id and al.product_id = e.product_id;
```

**注意**：当前 calculation engine 用 `expandEffectiveDemandRows` JS 展开，未走 SQL view（见 [stoka-three-tier-demand-plan.md](../architecture/stoka-three-tier-demand-plan.md) 验收报告"⚠️ 1"）。**Phase A 之前先决定**：
- A. 修复 view 让两条路径一致（推荐）
- B. coverage 也走 JS 展开

如选 B，本节 SQL 改成 `from demand_plans` + JS 后处理。

### 14.3 Weekly Matrix 单元格聚合

```sql
-- 给定 lens, isoYear/Week 范围
select
  case $1::text
    when 'customer_product' then customer_id || '::' || product_id
    when 'warehouse_product' then warehouse_id || '::' || product_id
    when 'customer_dc' then customer_id || '::' || dc_id
  end as row_key,
  iso_year, iso_week,
  sum(required_qty_ton) as required_qty_ton,
  sum(allocated_qty_ton) as allocated_qty_ton
from (
  -- effective_demand 投影 + 路由 join，按 lens 决定列
  ...
) cells
group by row_key, iso_year, iso_week
order by row_key, iso_year, iso_week;
```

> 完整实现见任务执行时按 14.2 同思路展开。

### 14.4 Snapshot summary builder

每次 `calculateAllocationPlan` 结束后调用：

```ts
function buildCoverageSummary(result: CalculationResult): SnapshotSummary {
  // 按 (customer, product, isoWeek) 聚合 result.allocations + result.shortages
  // 输出形如：[{customerId, productId, isoYear, isoWeek, requiredQtyTon, allocatedQtyTon, shortageQtyTon, coveragePercent}]
}
```

写入 `plan_snapshots.summary_json`。Diff 接口直接对两份 summary 按复合 key join。

### 14.5 Snapshot diff 算法

伪代码：

```ts
const baselineMap = indexBy(baseline.summary, row => `${row.customerId}::${row.productId}::${row.isoYear}-${row.isoWeek}`)
const targetMap   = indexBy(target.summary,   row => `${row.customerId}::${row.productId}::${row.isoYear}-${row.isoWeek}`)
const allKeys = union(baselineMap.keys, targetMap.keys)

for (const key of allKeys) {
  const before = baselineMap.get(key)
  const after  = targetMap.get(key)
  const deltaPct      = (after?.percent ?? 0) - (before?.percent ?? 0)
  const deltaShortage = (after?.shortage ?? 0) - (before?.shortage ?? 0)

  // 阈值：percent 变化 ≥ 5% OR shortage 变化 ≥ 5 吨 才纳入
  if (Math.abs(deltaPct) < 5 && Math.abs(deltaShortage) < 5) continue

  if (!before)               → newRisks.push(...)
  else if (!after)           → resolved.push(...)
  else if (deltaPct > 0)     → improved.push(...)
  else                       → worsened.push(...)
}
```

---

## 15. 工具选型与状态管理约定

### 15.1 不引入新依赖

- **禁止引入** react-router、date-fns、lodash、zustand、recharts
- 所有需要的能力都在现有依赖里：React 19 useState/useReducer/useContext、原生 Date、SVG
- 例外：图表确实做不出来时，先在 PR 描述里说明再讨论引入

### 15.2 路由策略

继续用现有 `useState<ViewId>` + `setActiveView`（[App.tsx](../../apps/stoka/src/App.tsx) 现状）。

URL 同步走 `window.history.replaceState`：
- 切 view → URL `/stoka/?view=coverage_board`
- 视图内重要参数（选中客户、时间窗、lens、drill cell）也写进 URL：`?view=matrix&lens=customer_product&from=2026-05-04&weeks=8&drill=CUST-001::SKU-002::2026-W22`
- 刷新页面后从 URL 还原状态

工具函数放 `src/hooks/useViewState.ts`：

```ts
export function useViewState<T>(key: string, defaultValue: T): [T, (next: T) => void]
// 内部：读写 URL query string + sessionStorage 兜底
```

### 15.3 数据获取

继续用现有 `fetch` + `postJson` / `patchJson` 模式（[StokaApp.tsx](../../apps/stoka/src/pages/StokaApp.tsx) 现状）。

新增 `src/hooks/useApi.ts`：

```ts
// 标准化 loading / error / data
export function useApi<T>(url: string | null, deps: unknown[] = []): {
  data: T | null
  loading: boolean
  error: string | null
  reload: () => Promise<void>
}
// url=null 时不发请求；deps 变化重新拉
```

### 15.4 全局状态

只有以下 3 类放 React Context：
- `AuthContext`（已有，沿用）
- `AppDataContext`（封装现有 `useAppData`，附带 SWR 风格 mutate）
- `ToastContext`（新，用于 17.4 节的 toast）

业务页面内的 selectedXxx / formState 全用 `useState`，**不要**塞进 Context。

### 15.5 表单校验

继续用 [zod](https://github.com/colinhacks/zod)（已在 deps 里）。前端表单提交前 zod 校验一次，后端再校验一次（双层）。

模式：

```ts
const outboundSchema = z.object({
  warehouseId: z.string().min(1, '请选择仓库'),
  productId: z.string().min(1, '请选择产品'),
  qtyTon: z.string().regex(/^\d+(\.\d{1,3})?$/, '数量格式不对'),
  // ...
})
```

### 15.6 ID 生成

复用 `apps/stoka/server/shared/ids.ts` 的 `createId(prefix)`。新前缀：
- `OUT-` 出库登记
- `SNAP-` 快照

---

## 16. 通用 UI 状态规范（loading / empty / error）

> 所有新页面必须遵循。组件放 `src/components/states/`。

### 16.1 Loading

- 页级：占位 skeleton 而非 spinner（spinner 显得"挂了"）
- 卡片/行级：内部用半透明 + `aria-busy="true"`
- 数据加载 < 200 ms 时不显示 loading（避免闪烁）

组件：`<Skeleton width="..." height="..." rows={...} />`

### 16.2 Empty

每个 list/table/grid **必须**实现 empty state，包含：
- 一句话说明为什么空（"本周还没有客户需求"，不是干巴巴的"暂无数据"）
- 一个 CTA 按钮（"去录入需求"，跳到对应录入页）
- icon（lucide-react，已有）

组件：

```tsx
<EmptyState
  icon={<Inbox />}
  title="本周暂无生效需求"
  description="录入近期需求或实际提货后会显示在这里"
  cta={{ label: '去录入需求', onClick: () => setView('demands') }}
/>
```

### 16.3 Error

三档：

| 严重度 | 来源 | 展示 |
|---|---|---|
| 致命（页加载失败） | API 500 / 网络断 | 整页替换为 `<ErrorState onRetry={reload} />` |
| 局部（某面板加载失败） | API 4xx | 面板内显示错误 + 重试按钮 |
| 瞬时（提交动作失败） | API 4xx | Toast 弹出 3s 自动消失，不阻塞 |

`<ErrorState message="..." onRetry={...} />` 必须显示原始错误消息（不要"出错了"占位）；重试 ≥ 3 次仍失败时引导联系管理员。

### 16.4 Toast

新组件 `<ToastContainer />`（挂在 App 根），通过 `useToast()` hook 调用：

```ts
const toast = useToast()
toast.success('已登记出库')
toast.error('库存不足')
toast.warn('提交后将低于安全库存')
```

实现：单文件 ~80 行，纯 React + CSS animation，不引第三方。

### 16.5 确认对话框

危险操作（删除、覆盖、撤销）必须 `<ConfirmDialog>`，显示：
- 操作摘要（"将覆盖 3 条粗略中期需求"）
- 影响列表（被覆盖的具体行）
- 二次输入"确认"二字才允许提交（参考现有备份恢复模式）

### 16.6 字号与对比度（D4 落地细则）

CSS 变量：

```css
:root {
  --font-display:   28px;  /* 卡片关键数字 */
  --font-h1:        24px;
  --font-h2:        18px;
  --font-body:      14px;
  --font-secondary: 12px;
}
```

所有页面都按这套；覆盖面板/矩阵的关键数字必须用 `--font-display`。
对比度走 [statusTokens.css](../../apps/stoka/src/styles/statusTokens.css)，色板已确保 WCAG AA。

---

## 17. Agent 实操总指南（必读）

> 本节给到接手 agent 的工作流，避免来回试错。

### 17.1 启动顺序

1. 通读本文档第 1-12 节（业务背景 + Phase 大纲）
2. 阅读第 13、14 节确认接口与 SQL 思路
3. 阅读第 15、16 节确认工具与组件约定
4. 决定要做的 Phase 范围（建议每次接 1 个 Phase）
5. 执行前在 PR 描述列出"我准备这样做"，被 review 后再动代码

### 17.2 每个 Phase 的标准工作流

```text
1. checkout 新分支：feature/stoka-ux-phase-X-<short-desc>
2. 读现状：
   - apps/stoka/src/pages/StokaApp.tsx 对应区域
   - apps/stoka/server/modules/<对应模块>
3. 写测试（test-driven）：在 apps/stoka/server/modules/.../<X>.test.ts 加新场景，先红
4. 改代码到测试绿
5. 跑：
   - npm --prefix apps/stoka run test:run
   - npm --prefix apps/stoka run lint
   - npm --prefix apps/stoka run build
6. 三个全过才能 commit
7. PR 描述贴：本 Phase 的验收清单逐条 ✅ + 跑过的命令 + 截图（UI Phase）
```

### 17.3 不要做的事

- 不要顺手改其他 Phase 的代码
- 不要引入新依赖（除非第 15.1 节例外条件成立）
- 不要绕过 [stoka-rules.md](../domain/stoka-rules.md) 的现有约束（PassAuth 边界、操作日志、备份白名单）
- 不要重写 calculation engine 的核心算法
- 不要删除 `demand_type` 字段（迁移期内）

### 17.4 卡住时该问的问题

按优先级降序，**问业务方**而不是自己拍脑袋：

1. **接口字段语义**：当本文档没写清楚时，列出"我理解 A 还是 B"二选一让确认
2. **业务规则边界**：比如"撤销出库 24h 是否包含周末"
3. **UI 优先级**：当一屏装不下时让业务方排序

技术决策（库选型、路由方式、状态管理）按本文档第 15 节执行，不要再问。

### 17.5 完成 Phase 后的交付

- PR 标题：`feat(stoka-ux): Phase X — <title>`
- PR 描述模板：
  ```markdown
  ## Phase
  Phase X — XXX (本文档第 7.X 节)

  ## 验收清单（来自 7.X 节）
  - [x] ...
  - [x] ...

  ## 命令
  - `npm --prefix apps/stoka run test:run`：150 + N passed
  - `npm --prefix apps/stoka run lint`：0 errors
  - `npm --prefix apps/stoka run build`：成功

  ## 截图（UI Phase 必填）
  ...

  ## 风险与遗留
  ...
  ```
- 等 review 后 merge，不要自己 merge
