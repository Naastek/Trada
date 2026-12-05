# @trada/core-db

Trada Core PostgreSQL 共享数据库契约包（运行于共享容器 `richer-postgres-1`），收敛跨应用同库只读/同库事务访问边界，不导入任何 App 代码、React 或 Express 路由。

## Schema 归属与消费边界

| Schema | 权威写入方 | 受控跨应用消费方 | 核心职责与硬约束 |
| --- | --- | --- | --- |
| `folio.*` | `folio`（主档与合同主档），`pacta` / `richer` 同库合同协同 | `stoka`（只读）、`formdesk`（只读主档与签章）、`seal`（仅 `signing_assets` 只读） | 集团 `FG`、主体 `FE`、产品 `FP`、地点 `FL`、合同 `FC`（单调序列 `advanceSequenceMonotonically`）、`contract_supply_links`、附件与异步物理清理队列 `file_cleanup_jobs` |
| `pacta.*` | `pacta` | `richer`（只读履约流与待核验发票，原子回写零金额 `order_finance_status_projections`）、`stoka`（只读 `dispatch_batches` 订单投影） | 派车批次 `PD`、车次组 `PV`、合同分摊快照、交票记录与零金额状态投影 |
| `stoka.*` | `stoka` | 无（Richer/Pacta 禁触 `stoka.*`） | Stoka 业务表隔离在各自应用内维护 |
| `public.*` | `richer` | 仅受控双向互斥锁与财务锁巡检（`acquireLifecycleFinanceLocks`） | Richer 财务表（`ar_ap_*`、`executions`、`settlement_periods`、`verified_profit_declarations` 等）；**Pacta 严禁读取价格/毛利/财务表** |

## 受控子路径导出契约（`check:boundaries` 强制锁死）

生产后端禁止导入裸根桶 `@trada/core-db`，必须按最小权限导入以下受控子路径：
- `@trada/core-db/folio-read`：`folio` / `formdesk` / `pacta` / `richer` / `stoka`（主档只读字段解析与核心 schema 保障）
- `@trada/core-db/signing-assets`：`folio` / `formdesk` / `pacta` / `seal`（`seal` 唯一允许的 Core DB 入口）
- `@trada/core-db/stoka-projection`：仅 `stoka`（Pacta 履约只读投影，不暴露订单写入口）
- `@trada/core-db/folio-master`：`folio` / `pacta` / `richer`（合同主档、编辑器、回收站与供需关联）
- `@trada/core-db/pacta-fulfillment`：`folio` / `formdesk` / `pacta` / `richer`（履约派单、零价配货矩阵、零金额票款微状态投影与统一业务费用）
- `@trada/core-db/richer-finance`：仅 `richer`（Richer 财务专属迁移、履约流与锁账核销桥接）

## 关键共享内核

- `ensureCoreSchema`：幂等 schema 保障（`ALTER TABLE ... ADD COLUMN` 禁带内联 `CHECK` 以兼容 `pg-mem` 单测）。
- `contractDeletion.ts` & `orderDeletion.ts`：合同/订单 30 天回收站、5 类财务红线巡检、`acquireLifecycleFinanceLocks` 全局三级双向互斥锁与物理清理内核。

```bash
npm --workspace ./packages/trada-core-db run test:run
npm --workspace ./packages/trada-core-db run build
```
