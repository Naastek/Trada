# Richer Domain Language

Richer（管理会计）is the management-accounting, read-only analytical, and settlement/reconciliation workspace for executives and finance. Sales representatives perform 100% of contract entry, order fulfillment, logistics dispatch, document printing, and freight recording in **Pacta（合同履约）** (sharing the `contractEntry` contract editor and Core PostgreSQL). Richer focuses on Operating Gross Margin, Estimated Peak Cash Occupation, payment/receipt reminders, and financial settlement reconciliation.

## Core Entities & Boundaries

**Counterparty Group（往来集团）**:
A management rollup (`FG-xxxxxx` in Folio) that groups related Counterparty Entities for ownership, business aggregation, and reporting. It is not a legal counterparty, has no tax identity, and never signs a Legal Contract.
_Avoid_: Customer Group (use `往来集团` in unified UI copy)

**Party / Entity（主体）**:
A legal or commercial counterparty (`FE-xxxxxx` in Folio) that may hold one or more Counterparty Roles (`往来角色`: Customer, Supplier, Carrier). Roles do not create duplicate Entities.

**Own Entity（我方主体）**:
A group company legal entity used as the signing and invoicing title on a Legal Contract. Different Legal Contracts under the same Trade Deal may use different Own Entities.
_Avoid_: 我方签约主体

**Trade Deal（业务项目）**:
The single-layer internal business folder (`trade_deals`) under one Counterparty Group that aggregates related Legal Contracts, fulfillment executions, and financial evidence. Historical `business_portfolios` remain read-only compatibility data.
_Avoid_: Recursive Business Tree, Dual-layer Business Group for new flows

**Legal Contract（合同）**:
A purchase or sale agreement strictly 1:1 with `folio.contracts` (`FC-xxxxxx`), authored via the shared `contractEntry` component (primarily from Pacta for sales teams) and read by Richer for financial projection and reconciliation. One contract may associate multiple ordered Products and Price Intervals via `contract_lines`.

**Back-to-Back Relationship（背靠背关系）**:
An explicit confirmation that one Purchase Leg and one Sale Leg under the same Trade Deal belong to the same upstream-downstream business chain. Relationships are many-to-many and never erase either contract's independent evidence.
_Avoid_: Inferring a relationship from matching dates

## Financial & Analytical Language

**Operating Gross Margin（经营毛利）**:
Sales confirmed revenue minus purchase cost, company-borne Freight, Other Fees, and uncompensated Special Losses for one explicit scope and currency. Excludes labor, office, rent, and other indirect costs. Different currencies are never summed without an approved FX policy.
_Avoid_: Contribution Margin in user-facing copy, Book Profit, Net Profit, Contract Profit (on a single leg)

**Estimated Peak Cash Occupation（预计最大现金占用）**:
The largest absolute negative cumulative position (per currency) produced by dated expected purchase payments and sales receipts for the visible reporting scope. Same-day events are netted at `Asia/Shanghai` day end; undated items are disclosed as coverage gaps rather than silently scheduled.
_Avoid_: Bank Balance, Complete Cash-Flow Statement, Net Receivable Position

**Cash Event（现金事件）**:
One expected, confirmed, or actual dated inflow or outflow attributable to a Trade Deal and its evidence, also driving payment/receipt reminders (`收付款提醒`).

**Other Fee（其他成本）**:
An append-only ledger of non-freight or project-level costs (freight, storage, handling, inspection, etc.) tracked with estimated, actual, and offset entries without overwriting prior estimates.
_Avoid_: Direct Cost in user-facing language

**Special Loss Case（特殊损失单）**:
A traceable shortage, damage, customer deduction, or responsible-party compensation case linked to an Execution or Settlement Period. Customer deductions and compensation are separate facts and must not be double-counted.
_Avoid_: Generic Adjustment for transport damage or compensation

**Settlement Period & Revision（结算期间与修订）**:
A contract-, party-, direction-, and deal-specific reconciliation interval (`open`, `under review`, `confirmed`, `reopened`). Confirmed periods lock historical evidence; corrections create a new immutable Settlement Revision or explicit Adjustment.

**Profit Snapshot（利润快照）**:
An explainable, immutable calculation result freezing contract revisions, price intervals, executions, freight allocations, other fees, and policy version.

**System Identity & Granular Permissions（两档身份与细分权限）**:
Richer enforces granular capability permissions and organizational reporting-tree data scope (`subordinateAccountIds`) on the backend, managed centrally via PassAuth role templates. UI identity shows only `系统管理员` or `普通用户` (legacy in-app role dropdowns are retired).
_Avoid_: In-app role selector dropdowns, Sales-owned contract/freight entry workspace inside Richer
