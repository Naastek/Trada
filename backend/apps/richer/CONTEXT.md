# Richer Domain Language

## Customer Group

A management rollup that groups related Customer Parties for ownership, business aggregation, and reporting. A Customer Group is not a legal counterparty, has no tax identity, and never signs a Legal Contract.

## Business Portfolio

A named management grouping of Trade Deals under one Customer Group. A Business Portfolio may span Products, suppliers, and Deal Owners, but owns no Legal Contract, quantity, amount, settlement, document, or financial evidence; those facts remain on its child Trade Deals and their records.
_Avoid_: Business Category, Parent Trade Deal, Recursive Business Tree

## Party

A legal or commercial counterparty that participates in Richer business. A Party may hold one or more Party Roles. A Party with the Customer role may belong to one Customer Group and remains the actual signing, invoicing, payment, and receipt counterparty.

## Party Role

The capacity in which a Party participates in a transaction: Customer, Supplier, or Carrier. Roles do not create duplicate Parties.

## Trade Deal

The internal business folder that groups related Legal Contracts and their Back-to-Back Relationships. A new Trade Deal belongs to one Business Portfolio and therefore the same Customer Group; migration-era unclassified records may remain without a Portfolio until an authorized user classifies them. It owns an automatically generated identifier, primary/default Product, Category, Owner, and lifecycle status. The default Product starts a new contract's product list but does not limit that contract to one Product. A Trade Deal does not own quantity, price, tax, payment, delivery-price basis, execution dates, or Other Fees; those commercial facts belong to Legal Contracts.

## Legal Contract

A purchase or sale agreement signed between one Own Entity and one Party under a Trade Deal. A sale Legal Contract must select a Customer Party belonging to the Trade Deal's Customer Group. The Legal Contract explicitly associates one or more ordered Products and owns its contract-wide quantity, currency, unit price, tax basis and rate, payment terms, delivery-price basis, execution window, and Other Fees. Product association does not infer a per-product quantity or price split. It moves from Draft to Effective only after a current Main Contract document exists. Termination is explicit and Finance/Admin controlled.

## Own Entity

A group company legal entity used as the signing and invoicing title on a Legal Contract. Different Legal Contracts under the same Trade Deal may use different Own Entities.

## Legal Contract Revision

An immutable metadata snapshot for a Legal Contract, including its ordered Product associations. Information corrections, content updates, renewals, and termination append a revision with a required reason. Commercial changes require a new Main Contract document and are allowed only before the contract has Executions; after execution begins, a changed commercial agreement is represented by a new Legal Contract. A revision never rewrites Deal Terms, posted Execution profit evidence, or confirmed Settlement Revisions.

## Contract Document Version

One immutable physical-file version linked to a Legal Contract. Main Contract, Addendum, and Supporting files have independent version roots; uploading a replacement marks the prior file historical instead of deleting it. A contract content revision and its Main Contract version are committed atomically, and each contract has one authoritative current Main Contract pointer.

## Deal Terms

Read-only compatibility evidence retained for Executions created before contract attribution. New writes never create or edit Deal Terms; their calculation inputs come from the explicitly selected Legal Contract Revisions.

## Purchase Leg

The Supplier-facing Legal Contract side of a Trade Deal.

## Sale Leg

The Customer-facing Legal Contract side of a Trade Deal.

## Back-to-Back Relationship

An explicit confirmation that one Purchase Legal Contract and one Sale Legal Contract under the same Trade Deal belong to the same upstream-downstream business chain. Relationships are many-to-many; they do not merge contracts or erase either contract's independent evidence.
_Avoid_: Inferring a relationship from matching dates, treating an Execution as the relationship

## Other Fee

A non-freight fee owned by one Legal Contract revision and allocated to Executions for profit evidence. An Other Fee never belongs directly to a Trade Deal.
_Avoid_: Direct Cost in user-facing language

## Operating Gross Margin

Sales revenue minus purchase cost, company-borne Freight, Other Fees, and uncompensated Special Losses for one explicit scope and currency. It excludes labor, office, rent, and other indirect costs.
_Avoid_: Contribution Margin in user-facing copy, Book Profit, Net Profit

## Price Interval

A non-overlapping purchase or sale price fact that becomes applicable from an explicit execution-date or cumulative-quantity boundary and remains traceable to one Legal Contract version.
_Avoid_: Overwriting the current price

## Price Basis

Whether a quoted price includes delivery to the receiving party or excludes transport. A Delivered Price includes transport and does not create separate Freight; an Ex Works Price may require a separately recorded company-borne Freight event. Price Basis is independent for the upstream and downstream sides.

## Deal Owner

The Richer user accountable for a Trade Deal. A Sales user can access only Trade Deals they own unless a later, explicit scope rule grants more access.

## Closure Task

A concrete unresolved fact, evidence, review, or reconciliation step derived from a Trade Deal and its related records. A Closure Task exists only while the responsible user has permission to act and the gap remains unresolved; it is not a Trade Deal, a duplicate ledger row, or a lifecycle status.
_Avoid_: Ready Business, Workbench Business

## Contract Closure Status

A current readiness snapshot for a Trade Deal's Purchase and Sale Legal Contracts and their confirmed Back-to-Back Relationships. It distinguishes missing, recorded but not currently usable, and currently usable contract directions, then identifies whether at least one confirmed relationship is currently executable. Recorded but not currently usable does not infer whether the cause is Draft state, legal history, missing Execution Basis or current Price Interval, or exhausted quantity. It is not a persisted completion flag and does not prove complete quantity, Product, or execution-period coverage.
_Avoid_: Contract Completion, Full Coverage

## Execution

One actual pickup or delivery performed under a Trade Deal, with an execution date and quantity. A new Execution selects one confirmed Back-to-Back Relationship, freezes both contracts' current revision identifiers, and consumes that relationship's quantity without preventing either contract from participating in other relationships.

## Freight Order

One amount charged by a Carrier for transport that Richer must account for. A Freight Order may be assigned directly to one Execution or allocated across several Executions.

## Freight Allocation

The immutable amount and allocation basis assigned from a Freight Order to an Execution. Allocations must sum exactly to the Freight Order amount.

## Settlement Period

A Legal-Contract-, Party-, direction-, and Trade-Deal-specific interval that groups Executions for reconciliation. One upstream or downstream contract may own many Settlement Periods and statement-document backups. Receivable and payable periods are separate. Legacy periods without a contract link remain readable. A Settlement Period can be open, under review, confirmed, or reopened for revision.

## Settlement Revision

An immutable version of the reconciled facts for a Settlement Period. Correcting a confirmed settlement creates a new Settlement Revision and preserves earlier revisions.

## Estimated Amount

An amount calculated from frozen Legal Contract Revisions, Executions, Freight Allocations, and allocated Other Fees before reconciliation is confirmed. Legacy Deal Terms may remain as read-only evidence for historical Executions.

## Confirmed Amount

An amount accepted through a Settlement Revision. It is historical financial evidence and cannot be overwritten by rebuilding a dashboard projection.

## Profit Snapshot

The explainable result of applying one calculation-policy version to frozen Legal Contract Revisions or legacy Deal Terms, an Execution, Freight Allocations, Other Fees, and settlement state. A snapshot identifies its inputs and policy version.

## Business Health

An owner-scoped or global reporting classification derived from immutable Profit Snapshots. A business is Loss when its operating gross margin is negative, Thin when its operating gross margin rate is below the current explicit threshold, and Healthy otherwise. The classification is a decision aid, not a replacement for its amount, rate, and evidence.

## Operating Summary

A derived Trade-Deal-level view of current progress or full-cycle projections. It aggregates management results by concrete Trade Deal and does not replace or duplicate source records. Contract, order, and reconciliation record lookup remains in the Global Ledger.
_Avoid_: Operating Ledger, General Ledger

## Global Ledger

A cross-Trade-Deal source-record lookup for Legal Contracts, Executions, and Settlement Periods. It supports record-level search and audit; it does not provide the Trade-Deal-level management rollup owned by the Operating Summary.
_Avoid_: Operating Summary

## Contract Attention Filter

The user-facing `需补合同` filter for active Trade Deals, derived from Contract Closure Status reason codes. It includes a missing Purchase Leg, a missing Sale Leg, or no currently executable confirmed Back-to-Back Relationship, and must state the specific reason on each Trade Deal. Closed or otherwise non-actionable Trade Deals never enter this filter.
_Avoid_: Closure Gap, To-do

## Estimated Peak Cash Occupation

The largest absolute negative cumulative CNY position produced by dated expected purchase payments and sales receipts for the visible reporting scope. Same-day events are netted at `Asia/Shanghai` day end; its observation period and contributing Cash Events are part of the result. Missing freight, Other Fee, compensation, or payment timing is excluded and disclosed, so the result is not a bank balance or a complete cash-flow statement.

## Cash Event

One expected, confirmed, or actual dated inflow or outflow attributable to a Trade Deal and its evidence. An undated amount is a coverage gap, not a Cash Event that may be silently scheduled.

## Special Loss Case

A traceable shortage, damage, customer deduction, or responsible-party compensation case linked to an Execution or Settlement Period. Customer deductions and compensation are separate facts and must not be counted twice in Operating Gross Margin or cash projections.
_Avoid_: Generic Adjustment for transport damage or compensation

## Locked Period

A confirmed Settlement Period whose Executions and financial facts reject direct mutation. Corrections use a new Settlement Revision or an explicit Adjustment.

## Adjustment

A traceable correction that changes a later Settlement Revision without rewriting the original business fact.

## Richer Profile

The app-local association between a PassAuth `authUserId` and a Richer role. Richer Profiles belong to Richer; PassAuth grants only determine whether the account may enter the App.

## Richer Role

One of Administrator, Finance, or Sales. Roles determine Richer operations and data scope, and are enforced by the Richer backend.
