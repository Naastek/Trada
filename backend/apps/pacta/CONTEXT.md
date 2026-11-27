# Pacta Domain Language

Pacta（合同履约）is the primary fulfillment workspace where sales and operations teams complete 100% of daily contract entry, order scheduling, dispatch, logistics document generation, and freight/variance recording—strictly isolated from Richer's financial pricing and margin tables.

## Language

**Contract Entry（合同录入）**:
Creating and maintaining contracts via the shared `contractEntry` module (shared with Richer, anchored to `folio.contracts` `FC-xxxxxx`). Sales users perform contract authoring in Pacta rather than Richer.
_Avoid_: 录入新合同（use `新建合同`）, sending sales users to Richer for contract authoring

**Fulfillment Order / Dispatch Batch（履约订单与发运批次）**:
A scheduled pickup or delivery batch under one or more contracts, organized by vehicle groups and fulfillment lines, consuming remaining contract quantities without exposing unit prices or margins.

**Unified Document Workbench（同源制单台）**:
Pacta's built-in logistics document generator sharing `@trada/formdesk-domain` and `@trada/logistics-pdf-renderer` with FormDesk to produce 《提货委托书》 (one per dispatch) and 《送货单》 (one per vehicle), using Folio's `企业印章` and `个人签名`.

**Pending Warehouse（待定仓库）**:
A temporary placeholder state when a fulfillment order has not yet been assigned to a specific Inventory Warehouse.
_Avoid_: 未定大仓、待定大仓

**Pending Attribution（待归属）**:
Incoming or unlinked fulfillment records awaiting explicit contract or deal attribution by an authorized user.

**Costs & Variances（运费与异常登记）**:
Operational recording of carrier freight, delivery shortages, or fulfillment variances within Pacta, feeding downstream financial reconciliation in Richer without exposing Richer's margin calculations inside Pacta.

**Signing Assets（印章与签名）**:
Shared `企业印章` and `个人签名` managed centrally in Folio and consumed in Pacta's document generation.
_Avoid_: 签章（as menu title）, 个人电子签名
