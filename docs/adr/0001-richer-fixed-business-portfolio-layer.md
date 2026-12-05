---
status: superseded
---

> **已替代（Superseded）**：Richer 已收敛为单层业务项目 / 合同归组（`trade_deals`），并落地三层合同嵌套与 `folio.contract_supply_links` 采销 M2M 跨归组解耦及 `warehouse_pool_cost_ledgers`（MWAC）。历史 `business_portfolios` 仅作只读兼容保留，新流程以 [Richer 业务规则](../domain/richer-rules.md) 为准。

# Richer uses one fixed Business Portfolio layer

Richer organizes operations as `Customer Group -> Business Portfolio -> Trade Deal -> evidence`, with Business Portfolio as one fixed management-only layer rather than an arbitrary recursive tree or a product category. This keeps navigation and aggregation manageable while preserving Trade Deal as the authorization, accounting, contract, order, settlement, document, and audit boundary; a Portfolio may span products, suppliers, and owners, but never owns financial evidence.

Existing Deals are initially classified by Customer Group and Category so same-customer, same-category work becomes visible together without merging or rewriting any Deal or evidence. The classification is current management metadata, not historical financial evidence: authorized users may split or move Deals only within the same Customer Group, every move is audited, and reports recompute from the currently visible child evidence rather than persisting Portfolio totals.
