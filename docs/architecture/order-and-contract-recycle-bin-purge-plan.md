# Trada 订单与合同回收站删除、关联解除及彻底清理设计方案

> **适用范围**：`@trada/core-db`、`Pacta`（合同履约）、`Folio`（资料）、`Richer`（管理会计）、`Stoka`（计划）、`FormDesk`（制单）  
> **前序基线**：在 [folio-contract-deletion-and-purge-plan.md](./folio-contract-deletion-and-purge-plan.md) 已落地的「Folio 合同 30 天软删除与自动物理清理」基础上，补齐 **Pacta 订单 30 天回收站**、**未入账订单与合同的关联即时解除**、以及 **订单与合同手动立即彻底删除（清空回收站）** 闭环。

---

## 1. 结论先行与现状根因

### 1.1 核心方案结论

1. **统一可删红线**：只要**尚未进入财务对账或收付款核销**，无论是误录的订单（哪怕已排车、已提货在途、已登记实收、已登记未核销整车运费或已作废）还是误建的合同（哪怕已做过条款修改、已划入合同归组或建立采销配对），有对应编辑权限的业务员均可将其删除进入 **30 天回收站**；一旦触及财务对账结算、收付款人工核销或月度已核实利润申报，服务端强制拦截删除。
2. **删订单即刻解绑合同阻断**：订单移入回收站的同一数据库事务内，同步在 Pacta、Stoka、Richer 全站隐藏该订单及其衍生核算记录，回滚合同已占用履约额度，并**立即解除对该关联合同删除的阻断**（同时修复现存「已作废订单仍残留 Richer 订单核算记录并卡死合同删除」的问题）。
3. **原合同被删/清空后的订单安全找回**：通过 `pacta.contract_allocations` 合同编号快照留存与可空外键解耦，即使原合同随后被移入回收站、满 30 天过期等待清理、或已被**手动立即清空**，回收站内的订单也不会触发外键报错；30 天内恢复该订单时，若原合同仍在 30 天可恢复期内可一键「连同合同一并恢复」，若原合同已满 30 天过期或已物理清理则统一按不可恢复处理，支持确认后解绑恢复为待归属单据重新改绑生效合同，车次、货品明细与回单附件零丢失。
4. **双层清理机制**：保留现有「满 30 天后台自动物理清理」，并在 Pacta（订单管理、合同台账）与 Folio（合同视图）的「已删除（回收站）」筛选下新增单条 **「立即彻底删除」** 与工具条 **「清空回收站」**，统一采用 `@trada/ui/surfaces` 长按危险确认（`confirmMode: 'hold'`），共用同一套事务级咨询锁、附件物理清理队列与序号防回退机制。

### 1.2 现状根因诊断（为什么目前作废了订单仍删不掉合同）

经核查代码，当前业务员想删误录合同时被卡死，主要由以下四处断层叠加导致：

1. **Pacta 无订单删除机制，且合同校验把「已作废订单」一并算作阻断**：`packages/trada-core-db/src/contractDeletion.ts` 中 `inspectFolioContractReferences` 的 `pacta_allocations` 与 `pacta_pending_unique_ref` 查询未排除任何状态，即便业务员在 Pacta 执行了 `POST /api/batches/:id/cancel` 作废批次，仍被计入阻断。
2. **数据库物理外键硬约束阻断物理清理**：`pacta.contract_allocations.folio_contract_id` 定义为 `NOT NULL REFERENCES folio.contracts(id)`（默认 `NO ACTION`），只要历史分配行存在，PostgreSQL 就禁止物理删除 `folio.contracts` 行。
3. **Richer 衍生订单核算（`public.executions`）在批次作废后永久残留**：当订单曾进入已提货（`picked_up`）状态时，Richer 的 `syncPactaFulfillmentsWithClient`（`backend/apps/richer/server/pactaFulfillment.ts`）会自动生成 `public.executions` 与 `public.profit_snapshots`；但当该批次在 Pacta 被作废时，同步流仅停止更新，**从未清理已生成的 `executions`**——导致作废单不仅继续污染 Richer 经营毛利与最大现金占用，还触发 `executions` 类别永久阻断合同删除。
4. **合同删除规则过严且 Pacta 缺少入口**：现有合同删除按「零业务痕迹」设计，改过一次条款（`current_revision > 1`）、划入过合同归组（`deal_id`）或配对过采销关系（`contract_links`）均会阻断删除，同时却**漏检了 `public.payment_reminder_settlements`（收付款提醒人工核销）与 `public.verified_profit_declarations`（月度核实利润申报）**；此外，业务员日常高频使用的 Pacta「合同台账」并无删除合同与回收站入口，必须切去 Folio 操作。

---

## 2. 财务对账与收付款核销红线界定（回答问题四）

遵循用户确认原则——**「未进入财务对账/结算的订单和合同都可删；一旦进入财务对账或收付款核销则受保护拦截删除」**——服务端在 `@trada/core-db` 收口统一的财务锁定巡检器，精准区分「硬性财务锁定（必须拦截）」与「业务过程数据（允许随单软删/解绑）」。

### 2.1 必须拦截删除的硬性财务红线（5 类表 / 状态）

| 红线编号 | 数据库表与字段判定条件 | 业务含义 | 拦截订单删除 | 拦截合同删除 |
|---|---|---|---|---|
| **F-1 对账结算期间** | 1) 订单关联的 `public.executions.id` 出现在 `public.settlement_lines` 或 `public.adjustments`；<br>2) 或订单所属采/销合同存在 `public.settlement_periods`（含 `open`、`under_review`、`confirmed`、`reopened` 任一状态），且 `execution_date` 落入 `[period_start, period_end]`；<br>3) 合同级校验：`public.settlement_periods.legal_contract_id = lc.id`（或旧归组级期间覆盖该合同执行记录）存在任一行。 | 财务已就该合同或该笔履约发起对账单核对、挂账调整或确认结算。 | **拦截** | **拦截** |
| **F-2 收付款提醒核销** | `public.payment_reminder_settlements.reminder_key` 命中以下任一键值（对应 `FinanceRemindersView.tsx` 全部核销键）：<br>• 订单执行应付/应收：`exec-pay:${executionId}`、`exec-rec:${executionId}`<br>• 订单车次整车运费：`freight:${freightOrderId}`（对应本批次 `pacta_vehicle_group_id` 或分摊行）<br>• 货损差额/特殊单：`amount-item:${amountItemId}`<br>• 合同级打款/回款：`contract:${legalContractId}` 或 `contract:${legalContractId}:days:%`<br>• 合同其他费用：`cost:${otherCostItemId}` | 财务已在「收付款提醒」中人工登记打款或回款结清。 | **拦截**（命中前 3 项） | **拦截**（命中任一项） |
| **F-3 月度已核实利润申报** | `public.verified_profit_declarations` 中同归组（`deal_id`）且申报月份（`month`）覆盖该订单 `execution_date`，或 `components` JSONB 的 `sourceIds` / `settlements` 引用了该订单/合同的快照、结算行、运费单、其他费用或附加金额。 | 财务已提交月度已核实利润锁账声明，历史月报不可篡改。 | **拦截** | **拦截** |
| **F-4 已财务确认的特殊单/附加金额** | `public.contract_amount_items` 满足 `status IN ('confirmed', 'received', 'paid')` 或 `settlement_period_id IS NOT NULL`（订单级按 `execution_id` 关联判定；合同级按 `contract_id` 判定）。 | 货损赔付、价差、违约金或解约结算金额已由财务确认或实际收付。 | **拦截** | **拦截** |
| **F-5 已登记对账单实绩的其他费用** | `public.other_cost_items`（挂靠本合同 `contract_id` 或本合同唯一采销配对 `contract_link_id`）下存在 `public.other_cost_entries.entry_type = 'actual'`（收到外部对账单后登记的带凭证实际金额）。 | 港杂、仓储、报关等外部费用已收到对账单并完成实绩入账。 | 不涉及（合同级费用） | **拦截** |

> [!IMPORTANT]
> 上述 F-2 与 F-3 同时补齐了现行合同软删除（`#499`）未校验 `payment_reminder_settlements` 与 `verified_profit_declarations` 的安全缺口：即使某份合同尚未建立对账期间（`settlement_periods`），只要已在「收付款提醒」被标记结清，同样受财务红线保护不可删除。

### 2.2 允许删除并自动联动的非财务锁定数据

当未触及上述 F-1 ～ F-5 红线时，以下业务过程记录**不再阻断删除**：

- **针对订单（`pacta.dispatch_batches`）**：
  - 处于 `ordered`（待排车）、`dispatched`（已派车在途）、`partially_received`（部分实收）、`received`（已实收）或 `cancelled`（已作废）任一履约阶段；
  - 已生成提货单/送货单导出记录（`pacta.dispatch_documents`）或上传了签收回单附件（`pacta.fulfillment_line_receipt_files`）；
  - 已自动同步生成 Richer 订单核算（`public.executions` + `public.profit_snapshots`）；
  - 已在 Pacta 登记但**尚未在收付款提醒核销**的本车次整车运费（`public.freight_orders` / `freight_allocations`）——删除确认弹窗明确提示「将一并移入回收站并在彻底删除时清理」；
  - 已在 Pacta 登记但仍处于 `status = 'expected'`（预计态、未财务确认且未核销）的货损差额特殊单（`public.contract_amount_items`）。
- **针对合同（`folio.contracts`）**：
  - **活跃未删且未作废的订单（`deleted_at IS NULL AND fulfillment_status <> 'cancelled'`）以及未删的前序子合同（`child.status <> 'deleted'`）仍作为前置关联提示拦截**，但明确指引业务员「先将关联的误录订单移入回收站，即可删除本合同」；
  - **已移入回收站的订单（`deleted_at IS NOT NULL`）、已作废且无财务锁定的订单（`fulfillment_status = 'cancelled'`）、已移入回收站的子合同（`child.status = 'deleted'`）均不再阻断合同删除**；
  - 合同曾修改过商业条款（`current_revision > 1` / `execution_bases` / `quote_adjustments`）、曾划入合同归组（`deal_id`）、曾建立采销配对（`contract_links`）或仅登记过预估态杂费（`other_cost_entries.entry_type = 'estimated'`），均**不再阻断合同软删除**（30 天内恢复合同时原归组、配对与预估项原样恢复；物理彻底清理时按外键拓扑自底向上安全清理）。

### 2.3 删除/作废/清理与财务写入的双向互斥协议（防并发写偏斜）

在 PostgreSQL 默认 `READ COMMITTED` 隔离级别下，若仅在删除/清理侧加批次或合同行锁并复检财务表，而财务写入（如 Richer `settleReminder` 直接按 `reminder_key` 插入 `payment_reminder_settlements`）不加同一把锁也不核验源单据存活态，则「业务员删除订单/合同」与「财务在已打开的旧页面点击核销/发起对账」可并发同时提交，造成**「单据已删除、财务已核销」**的数据矛盾。

为此，在 `@trada/core-db` 统一提供双向互斥锁辅助函数 `acquireLifecycleFinanceLocks`，强制**生命周期变更侧**（订单软删/作废/恢复/手动与定时物理清理、合同软删/恢复/手动与定时物理清理）与**全部 F-1 ～ F-5 财务写入侧**遵循严格的全局三级加锁顺序（消除 AB/BA 死锁并实现完全串行互斥）：

1. **第一级：FormDesk 导出会话锁**（仅当涉及的批次存在 `source_export_key` 时获取）：`pg_advisory_xact_lock(hashtextextended(sourceExportKey, 0))`，与 `syncFormDeskExportToPacta` 保持完全相同的锁键与先后次序。
2. **第二级：跨应用财务互斥事务咨询锁（按字典序严格升序获取）**：收集本次操作关联的全部派车批次 ID 与合同 ID，统一构造锁键集合 `finance-guard:batch:${batchId}`、`finance-guard:contract:${folioContractId}`（无 Folio 主键的历史 Richer 合同取 `finance-guard:legal-contract:${legalContractId}`），排序后逐一调用 `acquireAdvisoryXactLock`。
3. **第三级：源表行级排他锁与存活态校验（按固定表序及主键升序 `SELECT ... FOR UPDATE`）**：依次按 `folio.contracts` → `public.trade_deals` → `public.legal_contracts` → `pacta.dispatch_batches` → `public.executions` → `public.freight_orders` / `public.contract_amount_items` / `public.other_cost_items` 加锁。

**F-1 ～ F-5 财务写入侧必改清单**：
- **F-2 收付款提醒核销（`Richer settleReminder`）**：
  - 校验 `reminder_key` 必须匹配 5 类受控格式（`exec-pay:${id}`、`exec-rec:${id}`、`freight:${id}`、`amount-item:${id}`、`contract:${id}` / `contract:${id}:days:${n}`、`cost:${id}`），未知格式直接返回 `400 Bad Request`；
  - 根据解析出的目标主键反查源记录及其关联的 `pacta.dispatch_batches`、`folio.contracts` / `public.legal_contracts`（目标不存在立即返回 `409 Conflict`），按上述第二、三级规则加锁；
  - **锁内存活态复验**：强制校验源明细行存在且 `deleted_at IS NULL`、关联 Pacta 批次存在且 `deleted_at IS NULL AND fulfillment_status <> 'cancelled'`、关联合同存在且 `folio.contracts.status <> 'deleted'`。任一条件不满足立即中止并返回 `409 Conflict`（「关联订单或合同已删除/已作废，无法执行收付款核销，请刷新页面」）。
- **F-1 / F-3 / F-4 / F-5 其余财务写入入口**：
  - Richer `createSettlementPeriod`、`confirmSettlement`、`addAdjustment`（锁合同与覆盖执行对应的批次，校验合同未软删、执行 `deleted_at IS NULL`）；
  - Richer `createVerifiedProfitDeclaration`（锁归组下当月纳入申报的全部合同与批次，校验均未软删/作废）；
  - Richer `createContractAmountItem` 及 Pacta `createVarianceAmountItem` / `updateVarianceAmountStatus`（当写入或流转至 `confirmed / received / paid` 或绑定对账期时，锁合同与关联执行/批次并校验存活）；
  - Richer `reconcileOtherCost` 及 `entry_type = 'actual'` 的 `createContractOtherCost` / `createOtherCost`（锁关联合同并校验 `folio.contracts.status <> 'deleted'`）。

**双向提交时序完备性验证**：
- **情形一（财务核销/对账先获锁提交 → 删除/作废/物理清理后获锁）**：财务事务验证源单据有效并写入核销/对账记录后提交释放锁；随后删除/清理事务获得同一把 `finance-guard:*` 锁，在最新已提交快照上执行 `inspectDispatchBatchFinanceLocks` / `inspectFolioContractReferences`，必然读到刚提交的 F-1 ～ F-5 记录，返回 `409 Conflict` 拦截删除（后台定时清理记为 `skippedBlocked` 跳过）。
- **情形二（删除/作废/物理清理先获锁提交 → 财务核销/对账后获锁）**：删除/清理事务在锁内确认零财务记录后提交软删（置 `deleted_at` / `status = 'deleted'`）或物理删行；随后等待锁的财务事务进入临界区重验源单据存活态，立即发现源批次/执行/合同已软删、已作废或已不存在，回滚并返回 `409 Conflict`，彻底阻断陈旧页面晚到写入。

---

## 3. 订单进 30 天回收站的跨应用联动机制（回答问题一）

### 3.1 订单删除聚合根与表结构设计

在 Pacta 数据模型中，多单拼车（`assignDispatch`）会将明细行归并到目标批次，每个车次组（`pacta.vehicle_groups`）与每条履约明细行（`pacta.fulfillment_lines`）均唯一归属一个派车批次（`pacta.dispatch_batches`，编号 `PD-xxxxxx`）。因此以 **`pacta.dispatch_batches` 作为订单回收站的唯一聚合根**。

关键设计决策：**不篡改原 `fulfillment_status` 与 `attribution_status` 枚举值**，通过 `pacta.dispatch_batches.deleted_at IS NOT NULL` 表达订单处于回收站；同时在 Richer 衍生表（`public.executions`、`public.freight_orders`、`public.contract_amount_items`）上同时记录 **`deleted_at` 与 `deleted_reason`**（枚举 `'batch_cancelled' | 'batch_recycle_bin' | 'contract_recycle_bin'`），严格区分「因批次作废而停用」与「因移入回收站而隐藏」，确保已作废订单在「删除 → 恢复」后绝不会错误复活核算记录。

```mermaid
flowchart LR
  Active["正常/已作废订单<br/>(deleted_at IS NULL)"] -->|"删除订单<br/>(互斥锁 + 校验未触及 F-1~F-4)"| Recycle["30 天回收站<br/>(deleted_at IS NOT NULL)"]
  Active -->|"触及财务对账/核销"| Blocked["409 拦截删除<br/>(展示脱敏财务阻断原因)"]
  Recycle -->|"30 天内恢复<br/>(先检来源重导冲突, 再检合同状态)"| RestoreCheck{"来源与原合同校验"}
  RestoreCheck -->|"同会话已重导新单"| SourceConflict["409 来源冲突<br/>(选保留新单 或 替换未入账新单)"]
  RestoreCheck -->|"无冲突且合同正常/已归档"| Active
  RestoreCheck -->|"合同在 30 天回收站内"| CoRestore["一并恢复合同+订单<br/>或 解绑转入待归属"]
  RestoreCheck -->|"合同已满 30 天过期或已物理清理"| Pending["解绑恢复<br/>(活跃单转待归属)"]
  Recycle -->|"满 30 天自动清理<br/>或 手动立即彻底删除"| Purged["物理删除数据库行<br/>+ 异步清理 PDF/回单附件"]
```

### 3.2 订单移入回收站时的单事务四方联动

当业务员对订单 `PD-000901` 执行删除时，后端在同一 Core PostgreSQL 事务内按 §2.3 调用 `acquireLifecycleFinanceLocks`（依次获取 `source_export_key` 会话锁、该批次与全部关联合同的 `finance-guard:*` 咨询锁、以及批次与衍生行的 `FOR UPDATE` 排他锁），在锁内重跑 F-1 ～ F-4 财务红线校验通过后，原子完成以下 4 步：

1. **Pacta 履约层即时隐藏与额度回滚**：
   - 更新 `pacta.dispatch_batches`：`deleted_at = now()`、`deleted_by_auth_user_id`、`deleted_by_display_name`、`updated_at = now()`（**原封不动保留 `source_export_key`、`fulfillment_status`、`attribution_status`**），写入 `pacta.audit_logs`（`action = 'batch.soft_deleted'`）。
   - Pacta 所有常规查询（`computeContractFulfillmentProgressBatch`、`listDispatchBatches`、`countPendingAttributions`、`listVehicleFreightWorkspace`、`listVariancesWorkspace`）统一附加 `db.deleted_at IS NULL`，合同已占用/在途/已实收箱数与吨数**即时回退释放**。
   - **FormDesk 重导出隔离**：将部分唯一索引 `uq_pacta_dispatch_batches_source_export_key` 调整为 `WHERE source_export_key IS NOT NULL AND deleted_at IS NULL`，并在 `syncFormDeskExportToPacta` 中过滤 `deleted_at IS NULL`。若业务员删掉 FormDesk 同步过来的误录单后在 FormDesk 重新导出 PDF，将生成新批次而不覆写回收站旧单；若后续再尝试恢复旧单，由 §4.2.1 来源冲突机制拦截防重算。
2. **Stoka 计划与港口库存仓扣减即时剔除**：
   - `@trada/core-db` 的 `listStokaCustomerOrdersProjection` 与 `listContractFulfillmentSummaries` 过滤 `db.deleted_at IS NULL` 且 `fc.status <> 'deleted'`。订单移入回收站后，Stoka 客户提货计划达成率与港口库存仓实物扣减立即剔除该单。
   - `backend/apps/stoka/server/modules/actualPickup/pactaOrderReader.ts` 的 `isPactaOrderSourceActive` 保持基于表存在性与审计痕迹判定（而非仅判断活跃行数），防止测试或极端空库场景下误回退至旧 `legacy_actual_pickups` 表。
3. **Richer 订单核算与关联过程项按原因同事务软删隐藏**：
   - 为 `public.executions`、`public.freight_orders`、`public.contract_amount_items` 增加增量列 `deleted_at timestamptz` 与 `deleted_reason text`。
   - 订单移入回收站时，同事务**仅针对当前 `deleted_at IS NULL` 的关联行**（`executions`、`pacta_vehicle_group_id` 关联未核销 `freight_orders`、`status = 'expected'` 预计态 `contract_amount_items`）置 `deleted_at = now(), deleted_reason = 'batch_recycle_bin'`；若该批次在入回收站前早已作废，其衍生行原有的 `deleted_reason = 'batch_cancelled'` 保持不变、绝不覆盖。
   - Richer 读取层（`loadExecutions`、`loadFreight`、`loadContracts`）过滤 `deleted_at IS NULL`；`listRicherFulfillmentFeed` 过滤 `db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled'`。Richer 的经营毛利、最大现金占用、收付款提醒、全盘台账立即剔除该笔订单。
   - **顺带修复批次作废（`cancel`）历史缺陷**：`POST /api/batches/:id/cancel` 同步接入 §2.3 `acquireLifecycleFinanceLocks` 与 F-1 ～ F-4 财务红线校验（已入账禁止作废），作废成功时对关联 `deleted_at IS NULL` 的 `executions`、未核销 `freight_orders`、预计态 `contract_amount_items` 统一置 `deleted_at = now(), deleted_reason = 'batch_cancelled'`，彻底消除作废单残留核算记录的隐患。
4. **合同删除关联阻断即时解除**：
   - `inspectFolioContractReferences` 中，`pacta_allocations` 与 `pacta_pending_unique_ref` 均附加 `AND db.deleted_at IS NULL AND db.fulfillment_status <> 'cancelled'`，`executions` 附加 `AND e.deleted_at IS NULL`。
   - 订单刚移入回收站，业务员紧接着删除原合同即可**零阻断直接通过**。

---

## 4. 原合同被删或彻底清理后的订单恢复方案（回答问题二）

### 4.1 为什么必须做外键解耦与合同快照

设想真实高频操作路径：
1. $T_0$：业务员将误录订单 `PD-000901` 移入回收站（解除合同阻断）；
2. $T_1$：业务员将关联合同 `FC-000201` 移入回收站，并点击 **「立即彻底删除」**（或 `FC-000201` 满 30 天被物理清理），此时 `PD-000901` 仍在 30 天订单回收站内；
3. $T_2$：业务员发现 `PD-000901` 其实发过货、只是绑错了合同，希望从订单回收站找回 `PD-000901` 改绑到正确合同 `FC-000205`。

若保持现行 `pacta.contract_allocations.folio_contract_id NOT NULL REFERENCES folio.contracts(id)`，第 2 步物理删除合同就会触发 PostgreSQL 外键冲突崩溃。因此做如下增量表改造：

- `pacta.contract_allocations` 新增快照列：`contract_code_snapshot text`、`contract_title_snapshot text`（**在创建/更新合同分配时即刻写入快照**，迁移时从 `folio.contracts` 全量回填存量数据，确保无论后台物理清理是否已执行，快照编号与名称始终可读）。
- 将 `pacta.contract_allocations.folio_contract_id` 改为**允许为空（`DROP NOT NULL`）**，外键升级为 **`ON DELETE SET NULL`**，并加联合 `CHECK` 约束：`folio_contract_id IS NOT NULL OR contract_code_snapshot IS NOT NULL`。
- 当合同 `FC-000201` 执行物理彻底清理（`purgeDeletedContractById`，先获取 §2.3 `finance-guard:contract:${contractId}` 及关联批次锁）时：
  1. 先把所有仍指向该合同的回收站/已作废订单分配行核对补齐 `contract_code_snapshot` 与 `contract_title_snapshot`，并将 `folio_contract_id` 置为 `NULL`；
  2. 先物理清理挂在该合同 `legal_contracts` 下且已处于 `deleted_at IS NOT NULL` 的衍生 `profit_snapshots`、`freight_allocations`、预计态 `contract_amount_items` 与 `executions`（若未来活跃订单改绑新合同恢复，Richer 同步流会基于新合同重新生成核算记录）；
  3. 再安全物理删除 `public.legal_contracts` 与 `folio.contracts` 主行。

### 4.2 订单恢复校验与完备状态机

当业务员在 30 天窗口内（`deleted_at > now() - interval '30 days'`）请求恢复订单 `POST /api/batches/:id/restore` 时，后端在同一事务内按 §2.3 获取 `source_export_key` 会话锁（若有）、批次及关联合同 `finance-guard:*` 锁与 `FOR UPDATE` 行锁，依次执行**来源重导冲突校验**、**已作废订单核算隔离守卫**与**关联合同三态完备判定**：

#### 4.2.1 前置校验：FormDesk 同一会话重导出冲突（保留来源追溯、禁止双单并存）

`source_export_key` 是关联 FormDesk 制单会话的不可变来源标识，**任何软删与恢复路径均严禁清空或篡改 `source_export_key`**，并由部分唯一索引 `uq_pacta_dispatch_batches_source_export_key ON (source_export_key) WHERE source_export_key IS NOT NULL AND deleted_at IS NULL` 在数据库层保证同一会话至多只有一笔活跃批次。

当待恢复旧单 `PD-000901` 带有 `source_export_key`，且当前已存在另一笔同 `source_export_key` 的活跃批次 `PD-000908`（`deleted_at IS NULL`，即删除期间同会话重新导出生成的新单）时：
- 默认恢复请求直接返回 `409 Conflict`（`conflictKind: 'duplicate_source_export'`，携带活跃新单 `{ activeBatchId, activeBatchCode, fulfillmentStatus, exportRevision, financeLocked }`），绝不静默清空来源键放行，防止同一笔履约在 Pacta 合同额度与 Stoka 提货统计中被双倍计入。
- 前端弹出恢复冲突决策弹窗，由业务员明确二选一保留唯一有效履约：
  1. **保留当前生效新单 `PD-000908`（推荐）**：放弃恢复旧单 `PD-000901`（弹窗提供「打开查看新单 `PD-000908`」与「长按立即彻底删除旧单 `PD-000901`」快捷入口），后续 FormDesk 同会话再次重导继续唯一命中 `PD-000908`。
  2. **以回收站旧单 `PD-000901` 替换新单 `PD-000908`**（传参 `conflictResolution: 'replace_active_duplicate'`，适用于旧单已录有人工实收回单或跨合同拆分、新单系误重导场景）：
     - **财务红线守卫**：服务端在同一 `source_export_key` 锁及新旧双批次 `finance-guard:*` 锁下，首先校验活跃新单 `PD-000908` **未触及 F-1 ～ F-4 财务红线**；若新单已进入财务对账或收付款核销，拒绝替换并返回 `409 Conflict`（强制保留已入账新单）。
     - **单事务原子置换**：先将活跃新单 `PD-000908` 移入 30 天回收站（置 `deleted_at = now()` 并按 `deleted_reason = 'batch_recycle_bin'` 隐藏其衍生项，原样保留其 `source_export_key` 供审计追溯），再恢复旧单 `PD-000901`（清空其 `deleted_at`，其 `source_export_key` 原样保留，后续 FormDesk 同会话重导将唯一命中已恢复的 `PD-000901`）。

#### 4.2.2 恢复范围限定：原已作废（`cancelled`）订单的核算隔离不变式

恢复操作的职责严格限定为**仅撤销本次移入回收站（`deleted_reason = 'batch_recycle_bin'`）所造成的隐藏**，绝不改变或回退批次原有的业务作废状态：

- **若订单移入回收站前已处于 `fulfillment_status = 'cancelled'`（「作废 → 删除 → 恢复」路径）**：
  - 恢复后仅清空 `pacta.dispatch_batches` 自身的回收站标记（`deleted_at = NULL` 等），订单回到正常台账但仍保持 **`fulfillment_status = 'cancelled'`（已作废）**；
  - 其关联的 `public.executions`、`public.freight_orders`、预计态 `public.contract_amount_items` 因 `deleted_reason = 'batch_cancelled'`（且恢复 SQL 强制附带 `WHERE deleted_reason = 'batch_recycle_bin' AND $batchFulfillmentStatus <> 'cancelled'` 双重守卫），**`deleted_at` 保持非空继续隐藏，绝不恢复可见**；
  - 因此恢复后的已作废订单：**不恢复** Richer 订单核算（不影响经营毛利与最大现金占用）、**不计入** Pacta 履约额度与 Stoka 提货统计、且**继续不阻断**关联合同删除。
- **仅当订单移入回收站前为非作废状态（`fulfillment_status <> 'cancelled'`）**：在关联合同有效的前提下，才将 `deleted_reason = 'batch_recycle_bin'`（且所属合同非回收站态）的 `executions`、未核销 `freight_orders`、预计态 `contract_amount_items` 清空 `deleted_at = NULL, deleted_reason = NULL`。

#### 4.2.3 关联合同三态完备判定（覆盖「合同满 30 天已过期但尚未物理清理」窗口）

以数据库当前事务时间戳 `now()` 的**逻辑到期界限**（而非后台物理清理是否已跑完）对 `pacta.contract_allocations` 关联的全部合同做互斥且完备的三态划分，确保每小时定时清理任务执行前、执行后用户可选的恢复方式与结果 **100% 一致**：

| 恢复时原关联合同完备状态判定 | 后端判定结果 | 前端交互与恢复后状态 |
|---|---|---|
| **情形 A：全部关联合同有效可挂载**<br>（全部 `ca.folio_contract_id IS NOT NULL` 且 `fc.status IN ('active', 'archived')`） | 默认请求直接通过（`200 OK`） | • 清空批次 `deleted_at`；按 §4.2.2 规则，仅当 `fulfillment_status <> 'cancelled'` 时还原 `deleted_reason = 'batch_recycle_bin'` 的衍生核算/运费/预计态特殊单并重新扣减合同履约额度（定量合同超发按常规预警展示，不阻断恢复）；已作废批次保持衍生项隐藏。 |
| **情形 B：无情形 C 不可恢复合同，且存在合同处于 30 天可恢复回收站内**<br>（`ca.folio_contract_id IS NOT NULL` 且 `fc.status = 'deleted' AND fc.deleted_at > now() - interval '30 days'`） | 默认请求返回 `409 Conflict`（携带 `missingContracts: [{ id, code, title, state: 'in_recycle_bin', canRestore }]`） | 前端弹出恢复方式选择框，提供两个明确按钮：<br>1. **「连同关联合同一并恢复」**（推荐，`mode: 'restore_with_contracts'`，需操作人具备对应合同编辑权限，单事务原子恢复合同与订单）；<br>2. **「解绑原合同并恢复」**（`mode: 'restore_as_pending_attribution'`：活跃订单移除失效分配行、清理旧合同衍生 `executions` 并置为 `pending_attribution` 待重新归属；若原订单为 `cancelled`，则将分配行 `folio_contract_id` 置空保留快照并以已作废留痕态恢复，不混入待归属队列）。 |
| **情形 C：存在关联合同已不可恢复（已满 30 天截止期尚未物理清理，或已被物理彻底清理）**<br>（满足 `ca.folio_contract_id IS NULL`，**或** `fc.status = 'deleted' AND fc.deleted_at <= now() - interval '30 days'`） | 默认请求返回 `409 Conflict`（统一标记 `state: 'purged_or_expired'`，编号与名称取 `COALESCE(ca.contract_code_snapshot, fc.code)`，**绝不开放 `restore_with_contracts`**） | **清理先后无关性保证**：即使先作废订单并删合同、几天后再删订单，导致合同满 30 天而订单仍在 30 天内且后台每小时清理尚未跑完，服务端与物理清理完成后返回完全相同的 `purged_or_expired` 提示与动作：<br>• 用户确认 `mode: 'restore_as_pending_attribution'` 后，活跃订单移除不可恢复合同的分配行并清理旧衍生 `executions`，回到「订单管理（待归属）」保留全部车次、箱数/吨数、PDF 与签收回单供改绑新合同（已作废单则置空 `folio_contract_id` 保留编号快照留痕恢复）；<br>• 若单笔跨合同订单同时含情形 B（未过期）与情形 C（已过期/已清理）两份合同，情形 C 合同强制解绑，情形 B 合同仍允许用户选择一并恢复或一并解绑。 |

---

## 5. 手动立即清空入口、权限、防误删与队列兼容（回答问题三）

### 5.1 前端入口布局（订单 + 合同双端闭环）

遵循 `@trada/ui` 统一壳层与表格规范，不新建独立一级菜单，全部内聚在现有页面状态筛选中：

1. **Pacta「订单管理」（`OrdersPage.tsx`）——订单删除、回收站与手动清空主入口**：
   - **数据源升级**：当前 `OrdersPage.tsx` 仅通过 `api.listContracts({ status: 'active' })` 展开 `contract.orders`，既看不到无合同归属订单，也无法承载已解绑合同的回收站订单。方案新增批次级接口 `GET /api/batches`（支持 `lifecycle=active|deleted`），正常视图完整展示已归属与待归属订单，切换至 **「回收站（已删除）」** 时展示 30 天内已删订单列表（显示批次号 `PD-xxxxxx`、原履约阶段、原关联合同快照、删除人、删除时间、距自动清理剩余天数）。
   - **操作入口**：
     - 正常视图行尾/右键菜单：有编辑权限时提供「作废批次」（保留现有语义，仅取消执行但留痕）与危险态 **「删除订单」**（移入 30 天回收站并解除合同阻断）。
     - 回收站视图行尾/右键菜单：提供 **「恢复订单」** 与危险态 **「立即彻底删除」**；工具条右侧在有可清空记录时展示危险次级按钮 **「清空回收站」**。
2. **Pacta「合同台账」与合同详情页签（`ContractsOrdersPage.tsx` / `ContractDetailTabPanel.tsx`）——补齐业务员就地删合同闭环**：
   - 合同台账状态筛选器在现有「全部 / 生效中 / 已归档」基础上新增 **「已删除（回收站）」**。
   - 正常/已归档合同行右键菜单与详情页签底部新增 **「删除合同」**（若仍关联活跃订单，阻断弹窗直接列出 `PD-xxxxxx` 并提供「跳转订单管理处理」快捷动作，无需跨应用切去 Folio）。
   - 已删除合同行与只读详情页提供 **「恢复合同」**、单条 **「立即彻底删除」**，以及工具条 **「清空回收站」**。
3. **Folio「合同」视图与共享 `ContractEditorModal`（`frontend/apps/folio/src/App.tsx` + `frontend/integrations/contractEntry/ContractEditorModal.tsx`）**：
   - 在现有「资料状态 → 已删除」筛选视图中，除已有的「恢复合同」外，行尾/右键菜单与 `ContractEditorModal`（通过新增可选回调 `onRequestPurge`）补齐单条 **「立即彻底删除」**，并在已删除筛选工具条右侧提供 **「清空回收站」**。

### 5.2 操作权限与价格隔离红线

| 操作动作 | Pacta 所需权限与数据范围 | Folio 所需权限与数据范围 |
|---|---|---|
| **删除订单 / 恢复订单 / 立即彻底删除订单 / 清空订单回收站** | 具备 `pacta.fulfillment.write`（非 `readonlyPreview`），且订单所属 `customer_group_id` 落在操作人授权往来集团范围内（未限制集团者为全量；无集团待归属单要求具备编辑权限且在授权范围内）。 | 不涉及（订单归口 Pacta）。 |
| **删除合同 / 恢复合同 / 立即彻底删除合同 / 清空合同回收站** | 具备 `pacta.contracts.write` 且同时具备 Folio 合同写入对等能力（与 Pacta 新建/编辑合同权限一致，非 `readonlyPreview`），且合同 `customer_group_id` 落在授权往来集团范围内。 | 具备 Folio `records.edit`（非只读模式、非 `readonlyPreview`），且受往来集团范围约束。 |

> [!WARNING]
> **范围与脱敏硬约束**：
> 1. **批量「清空回收站」仅清理当前操作人权限与往来集团范围内可见的已删除记录**，绝不越权清空其他业务组回收站中的单据，并在确认弹窗中精确展示本次将清理的笔数（单次上限建议 100 条，超出分批执行）。
> 2. **Pacta / Folio 财务绝对隔离（Fail-Closed）**：当删除因触及财务红线（F-1 ～ F-5）被 `409 Conflict` 拦截时，返回给 Pacta 与 Folio 的 `blockers` 结构**严禁包含任何合同单价、总金额、结算金额、运费/杂费金额或经营毛利**，仅返回业务定性描述（如「已在管理会计进入对账结算期间（1 项）」或「已在管理会计完成收付款核销（1 笔）」）；跨模块编号（`TD-xxxxxx` 等）继续沿用 `redactContractDeleteBlockersForActor` 按调用方下游真实权限做 Fail-Closed 脱敏。

### 5.3 防误删确认交互设计

不新增自定义弹窗组件，全量复用 `@trada/ui/surfaces` 现成的 `useConfirmDialog` 与阻断详情 `Modal`：

1. **第一层（移入 30 天回收站）**：普通点击确认弹窗（若订单带有未核销整车运费或预计态特殊单，在弹窗正文显式提示关联项将一并移入回收站），强调「30 天内可找回，同时立即解除对关联合同删除的阻断」。
2. **第二层（单条「立即彻底删除」与批量「清空回收站」）**：采用仓库标准高危防误触模式 **`confirmMode: 'hold'` + `confirmVariant: 'danger'`**（与现行「按住永久删除空归组」「按住作废批次」交互完全一致，需长按读条完成才触发请求）：
   - 单条确认文案点明单号与不可逆后果：「确定立即彻底删除订单 `PD-000901` 吗？删除后将立即从数据库与服务器附件目录物理抹除，**无法通过回收站恢复**（仅保留在历史数据库备份中）。」按钮文案为 **「按住彻底删除」**。
   - 批量清空文案点明具体条数与前 3 个编号示例：「确定立即清空当前回收站内的 **6 笔**已删除订单（含 `PD-000901` 等）吗？清空后不可恢复。」按钮文案为 **「按住清空 6 笔」**。

### 5.4 与 30 天自动清理、文件清理队列及序号防回退的兼容

```mermaid
sequenceDiagram
  participant User as "业务员 (手动立即清空)"
  participant Worker as "每小时定时任务 (满 30 天自动清理)"
  participant PG as "Core PostgreSQL (事务咨询锁 + 行锁)"
  participant Queue as "folio.file_cleanup_jobs (异步文件清理队列)"

  par 手动立即清理 vs 后台自动清理 vs 财务写入并发互不冲突
    User->>PG: purgeDeletedEntityById(id, bypassRetention=true)
    PG->>PG: acquireLifecycleFinanceLocks (finance-guard:* + SELECT FOR UPDATE)
    PG->>PG: 复检零财务阻断 -> 物理删除主从行 -> 零引用附件入队
    PG->>Queue: UPSERT file_cleanup_jobs (含存储类型标识)
  and
    Worker->>PG: purgeExpiredEntities(limit=50) 扫描 deleted_at <= now()-30d
    PG->>PG: 同一组 finance-guard:* 咨询锁串行等待，若已被手动清理则跳过 (skippedChanged)
  end
  Queue-->>User: Folio / Pacta / Richer 各自 worker 幂等物理 unlink 本地磁盘文件
```

1. **同一清理内核与统一财务互斥锁（零并发竞态）**：
   - 将现有合同自动清理提炼为单条内核 `purgeDeletedContractById(pool, contractId, { bypassRetentionWindow: boolean, actor })`：手动立即删除传 `bypassRetentionWindow: true`（仅要求 `status = 'deleted'`），后台定时清理传 `bypassRetentionWindow: false`（要求 `status = 'deleted' AND deleted_at <= now() - interval '30 days'`），两者与 §2.3 财务写入共用**完全相同的 `acquireLifecycleFinanceLocks`（`finance-guard:contract:${contractId}` 咨询锁 + `FOR UPDATE` 行锁）**。
   - 订单清理同理提供 `purgeDeletedDispatchBatchById(pool, batchId, { bypassRetentionWindow: boolean, actor })` 与批量入口 `purgeExpiredPactaDispatchBatches(pool)`（挂载在 Pacta 服务启动后 90s 首轮 + 每 1 小时定时执行，与 Folio 节奏一致），共用 `source_export_key` 会话锁（若有）与 `finance-guard:batch:${batchId}` 咨询锁。
2. **跨应用物理附件清理队列扩展**：
   - 订单物理彻底删除时涉及两类磁盘文件：
     1. **实收签收回单附件**（`pacta.fulfillment_line_receipt_files.file_id` → `folio.files`）：直接复用现有 `acquireFileStorageLocks` 与五源存活引用计数（`folio.contract_files`、`pacta.fulfillment_line_receipt_files`、`folio.contract_drafts`、`public.documents`、`public.input_draft_attachments`），零引用时删除 `folio.files` 并入队 `folio.file_cleanup_jobs`。
     2. **Pacta 导出的提货单/送货单 PDF**（`pacta.dispatch_documents.storage_key`，形如 `exports/${exportId}-${side}.pdf`，存放在 `PACTA_STORAGE_DIR/exports/`）：在 `folio.file_cleanup_jobs` 新增增量列 `artifact_kind text NOT NULL DEFAULT 'folio_shared'`（取值 `'folio_shared' | 'pacta_export_pdf'`）。当 `artifact_kind = 'pacta_export_pdf'` 时，预置 `folio_cleaned = true, richer_cleaned = true`，由 Pacta 自身的清理 worker 校验无其他 `pacta.dispatch_documents` 引用该 `storage_key` 后安全 `unlink` 磁盘 PDF（严格校验路径位于 `PACTA_STORAGE_DIR/exports/` 目录内，防路径穿越）。
3. **Pacta 单号序列防回退加固（`PD-xxxxxx` / `PV-xxxxxx`）**：
   - 核查发现 `packages/trada-core-db/src/sequences.ts` 的 `syncPactaSequencesToMax` 与 `nextPactaCode` 目前直接执行 `setval(seq, maxVal, true)`，尚未接入 `#499` 为 `folio_seq_*` 引入的 `advanceSequenceMonotonically` 单调推进保护。若当前最大批次 `PD-000905` 被彻底删除，下次服务重启校准序号会回退重用 `PD-000905`。
   - **必须同步加固**：让 `syncPactaSequencesToMax` 与 `nextPactaCode` 复用 `acquireAdvisoryXactLock(client, 'pacta:seq:' + sequenceName)` 与 `advanceSequenceMonotonically`，确保无论手动清空还是 30 天到期清理，`PD-xxxxxx` 与 `PV-xxxxxx` 永远单调递增、绝不撞号。

---

## 6. 数据库迁移、跨模块改动矩阵与任务拆分（回答问题五）

### 6.1 Core PostgreSQL 纯增量表结构迁移清单

全部遵循 `AGENTS.md`「迁移默认只增不删、幂等兼容 PostgreSQL 16+ 与 `pg-mem`」硬约束，收敛在 `@trada/core-db` 启动 schema 保障与 Richer Drizzle 增量迁移中：

| Schema.表名 | 增量变更内容 | 作用 |
|---|---|---|
| `pacta.dispatch_batches` | 新增 `deleted_at timestamptz`、`deleted_by_auth_user_id text`、`deleted_by_display_name text`；新增部分索引 `idx_pacta_dispatch_batches_deleted_at ON (deleted_at) WHERE deleted_at IS NOT NULL`；重建 `uq_pacta_dispatch_batches_source_export_key` 附加 `AND deleted_at IS NULL`。 | 订单 30 天回收站状态、审计元数据及 FormDesk 重导出隔离。 |
| `pacta.contract_allocations` | 新增 `contract_code_snapshot text`、`contract_title_snapshot text`（回填存量编号/名称）；`folio_contract_id` 执行 `DROP NOT NULL`；外键 `pacta_contract_allocations_folio_contract_id_fkey` 改为 `ON DELETE SET NULL`；新增 `CHECK (folio_contract_id IS NOT NULL OR contract_code_snapshot IS NOT NULL)`。 | 解除物理外键死锁，支撑原合同彻底删除后回收站订单仍可安全查看与恢复至待归属。 |
| `folio.file_cleanup_jobs` | 新增 `artifact_kind text NOT NULL DEFAULT 'folio_shared'`。 | 兼容共享主档附件与 Pacta 独立 `exports/*.pdf` 单据的异步磁盘物理清理。 |
| `public.executions` | 新增 `deleted_at timestamptz`、`deleted_reason text`（取值 `'batch_cancelled' \| 'batch_recycle_bin' \| 'contract_recycle_bin'`，配联合 `CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL))`）及部分索引 `idx_executions_active`。 | 区分「因批次作废停用」与「因移入回收站隐藏」，确保已作废订单在删除恢复后绝不误复活核算记录。 |
| `public.freight_orders` | 新增 `deleted_at timestamptz`、`deleted_reason text`（同上联合 `CHECK` 约束）。 | 按原因随订单软删/作废同步隐藏未核销车次整车运费，仅对 `batch_recycle_bin` 非作废单恢复还原。 |
| `public.contract_amount_items` | 新增 `deleted_at timestamptz`、`deleted_reason text`（同上联合 `CHECK` 约束）。 | 按原因随订单/合同软删或作废同步隐藏未财务确认的 `expected` 预计态特殊单。 |

### 6.2 跨应用前后端改动文件矩阵

| 模块 | 涉及核心文件 | 主要改动内容 |
|---|---|---|
| **`@trada/core-db`** | `src/schema.ts`<br>`src/sequences.ts`<br>`src/pacta.ts`<br>`src/contractDeletion.ts`<br>`src/orderDeletion.ts`（新增）<br>`src/index.ts` | • 增量 DDL、Pacta 序号单调防回退加固；<br>• 实现统一双向互斥锁 `acquireLifecycleFinanceLocks` 与财务红线巡检器（F-1 ～ F-5）；<br>• 实现订单软删、FormDesk 重导冲突决策、已作废单核算隔离守卫、合同逻辑过期完备三态恢复及自动/手动物理清理 `orderDeletion.ts`；<br>• 升级 `contractDeletion.ts`（放行非财务锁定项、支持单条/批量手动立即清理、分配时即刻写合同快照解耦与衍生软删记录清理）；<br>• `pacta.ts` 履约进度、Stoka 投影、Richer 供数流、FormDesk 同步流过滤 `deleted_at IS NULL`。 |
| **Richer 后端** | `backend/apps/richer/server/db/schema.ts` + 新增 Drizzle 迁移<br>`server/postgresBusinessRepository.ts`<br>`server/postgresSettlementsDocuments.ts`<br>`server/postgresReports.ts`<br>`server/postgresRepositoryHelpers.ts`<br>`server/pactaFulfillment.ts`<br>`server/postgresContracts.ts` | • **`settleReminder` 及全部 F-1 ～ F-5 财务写入路径接入 `acquireLifecycleFinanceLocks` 与锁内源单据存活态校验**（源订单已软删/已作废或源合同已软删时直接返回 `409 Conflict`）；<br>• `executions` / `freight_orders` / `contract_amount_items` 读取过滤 `deleted_at IS NULL`；<br>• `syncPactaFulfillmentsWithClient` 感知已软删/已作废批次并按 `deleted_reason` 收敛未锁定 `executions`；<br>• Richer 旧合同删除入口对齐统一财务红线口径。 |
| **Pacta 前后端** | `backend/apps/pacta/server/pactaStore.ts`<br>`server/pactaBusinessStore.ts`<br>`server/createApp.ts`<br>`frontend/apps/pacta/src/api.ts` & `types.ts`<br>`src/components/OrdersPage.tsx`<br>`src/components/ContractsOrdersPage.tsx`<br>`src/components/ContractDetailTabPanel.tsx` | • 后端新增订单 `delete-check`、`DELETE /api/batches/:id`、`POST /api/batches/:id/restore`（含重导冲突替换与三态合同恢复参数）、`POST /api/batches/:id/purge`、`POST /api/batches/recycle-bin/purge`、`GET /api/batches?lifecycle=active\|deleted`；`createVarianceAmountItem` / `updateVarianceAmountStatus` 确认态写入接入同一财务互斥锁；新增合同删除/恢复/立即清理代理路由及每小时过期订单清理任务；<br>• 前端「订单管理」支持无归属单与回收站视图切换、删除、重导冲突与三态恢复引导弹窗、长按立即彻底删除与清空回收站；<br>• 前端「合同台账」与详情页签补齐合同删除、回收站筛选、恢复与立即彻底删除。 |
| **Folio 前后端与共享弹窗** | `backend/apps/folio/server/createCoreApp.ts`<br>`frontend/apps/folio/src/api.ts` & `App.tsx`<br>`frontend/integrations/contractEntry/ContractEditorModal.tsx` | • Folio 后端新增 `POST /api/contracts/:id/purge`（单条立即彻底删除）与 `POST /api/contracts/recycle-bin/purge`（按操作人权限范围批量清空）；<br>• Folio「合同 → 资料状态 → 已删除」列表及 `ContractEditorModal` 补齐长按「立即彻底删除」与工具条「清空回收站」。 |
| **Stoka 后端与领域文档** | `backend/apps/stoka/server/modules/actualPickup/pactaOrderReader.ts`<br>`docs/domain/folio-rules.md`<br>`docs/domain/pacta-rules.md`<br>`docs/domain/richer-rules.md` | • Stoka 校验空活跃批次不误回退 `legacy_actual_pickups`，补充删除/恢复订单后计划达成率与港口库存仓扣减联动回归测试；<br>• 同步更新三份领域规则文档至最新真实口径。 |

### 6.3 推荐实施任务拆分（有序 + 并行落地）

按团队开发与复核分工规范，建议在用户拍板本方案后拆分为 **2 个开发实现任务 + 1 次独立质量复核**：

1. **阶段一（底座先行，单任务串行）：Core DB 与 Richer 回收站内核、双向财务互斥锁及序号/附件队列改造**
   - **范围**：`@trada/core-db`、`backend/apps/richer`、`backend/apps/stoka` 回归校验。
   - **交付标准**：完成全部纯增量迁移、`acquireLifecycleFinanceLocks` 双向互斥锁（覆盖删除/清理与 `settleReminder` 等 F-1 ～ F-5 双向先后提交并发测试）、订单软删与三态完备恢复（覆盖「FormDesk 重导后恢复冲突与替换」「作废 → 删除 → 恢复保持核算隐藏」「合同满 30 天未物理清理窗口内恢复行为一致性」）、合同清理规则放宽与快照解耦、`PD/PV` 序号防回退、`exports/*.pdf` 与回单附件异步清理。
2. **阶段二（应用层收口，可在阶段一合并后推进，Pacta 与 Folio 前后端可并行开发）**：
   - **子项 2A（Pacta 订单与合同回收站前后端）**：交付 Pacta 批次列表接口、订单与合同回收站视图、三分支恢复引导弹窗、长按立即彻底删除与清空回收站，严守零价格泄露测试。
   - **子项 2B（Folio 合同手动立即清空前后端与领域文档同步）**：交付 Folio 单条/批量立即清理接口、`ContractEditorModal` 扩展与三份领域规则文档更新，本地双端联调走通完整验收链路。
3. **阶段三（上线前独立复核）**：因涉及数据库表结构迁移、跨应用级联物理删除与财务锁账边界，实现完成后交由 **Verifier-Astra** 对照本方案逐项复核边界条件、并发锁与权限脱敏后再合并上线。
