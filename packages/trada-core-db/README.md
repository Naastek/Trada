# @trada/core-db

Trada Core PostgreSQL 共享数据库契约包（运行于共享容器 `richer-postgres-1`），收敛跨应用同库只读/同库事务访问边界，不导入任何 App 代码、React 或 Express 路由。

## Schema 归属与消费边界

| Schema | 权威写入方 | 受控跨应用消费方 | 核心职责与硬约束 |
| --- | --- | --- | --- |
| `folio.*` | `folio`（主档与合同主档），`pacta` / `richer` 同库合同协同 | `stoka`（只读）、`formdesk`（只读主档与签章）、`seal`（仅 `signing_assets` 只读） | 集团 `FG`、主体 `FE`、产品 `FP`、地点 `FL`、合同 `FC`（单调序列 `advanceSequenceMonotonically`）、`contract_supply_links`、附件与异步物理清理队列 `file_cleanup_jobs` |
| `pacta.*` | `pacta` | `richer`（只读履约流与待核验发票，原子回写零金额 `order_finance_status_projections`）、`stoka`（只读 `dispatch_batches` 订单投影） | 派车批次 `PD`、车次组 `PV`、合同分摊快照、交票记录与零金额状态投影 |
| `stoka.*` | `stoka` | 无（Richer/Pacta 禁触 `stoka.*`） | Stoka 业务表隔离在各自应用内维护 |
| `public.*` | `richer` | 仅受控双向互斥锁与财务锁巡检（`acquireLifecycleFinanceLocks`） | Richer 财务表（`ar_ap_*`、`executions`、`settlement_periods`、`verified_profit_declarations` 等）；**Pacta 严禁读取价格/毛利/财务表** |

## 关键共享内核

- `ensureCoreSchema`：幂等 schema 保障（`ALTER TABLE ... ADD COLUMN` 禁带内联 `CHECK` 以兼容 `pg-mem` 单测）。
- `contractDeletion.ts` & `orderDeletion.ts`：合同/订单 30 天回收站、5 类财务红线巡检、`acquireLifecycleFinanceLocks` 全局三级双向互斥锁与物理清理内核。

```bash
npm --workspace ./packages/trada-core-db run test:run
npm --workspace ./packages/trada-core-db run build
```
