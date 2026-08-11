# Richer Domain Language

## Party

A legal or commercial counterparty that participates in Richer business. A Party may hold one or more Party Roles.

## Party Role

The capacity in which a Party participates in a transaction: Customer, Supplier, or Carrier. Roles do not create duplicate Parties.

## Trade Deal

The internal purchase-to-sale business that Richer evaluates as one commercial loop. A Trade Deal fixes the Category, Owner, quantity commitment, execution window, and the relationship between one Purchase Leg and one Sale Leg.

## Legal Contract

A document signed with one Party. A Trade Deal may reference separate purchase and sale Legal Contracts; a Legal Contract is not itself the Richer profit aggregate. It moves from Draft to Effective only after a current Main Contract document exists. Termination is explicit and Finance/Admin controlled.

## Legal Contract Revision

An immutable metadata snapshot for a Legal Contract. Information corrections, content updates, renewals, and termination append a revision with a required reason. A revision never rewrites Deal Terms, posted Execution profit evidence, or confirmed Settlement Revisions.

## Contract Document Version

One immutable physical-file version linked to a Legal Contract. Main Contract, Addendum, and Supporting files have independent version roots; uploading a replacement marks the prior file historical instead of deleting it. A contract content revision and its Main Contract version are committed atomically, and each contract has one authoritative current Main Contract pointer.

## Deal Terms

The versioned commercial facts used to evaluate Executions, including the Purchase Leg and Sale Leg prices, tax bases, freight bases, payment terms, and settlement cadence. A posted Execution always refers to the Deal Terms that governed it and is not silently recalculated from later changes.

## Purchase Leg

The Supplier-facing side of a Trade Deal, including its Party, price, Price Basis, tax basis, payment terms, and settlement cadence.

## Sale Leg

The Customer-facing side of a Trade Deal, including its Party, price, Price Basis, tax basis, payment terms, and settlement cadence.

## Price Basis

Whether a quoted price includes delivery to the receiving party or excludes transport. Price Basis is independent for the upstream and downstream sides.

## Deal Owner

The Richer user accountable for a Trade Deal. A Sales user can access only Trade Deals they own unless a later, explicit scope rule grants more access.

## Execution

One actual pickup or delivery performed under a Trade Deal, with an execution date and quantity. An Execution consumes part of the Trade Deal quantity commitment.

## Freight Order

One amount charged by a Carrier for transport that Richer must account for. A Freight Order may be assigned directly to one Execution or allocated across several Executions.

## Freight Allocation

The immutable amount and allocation basis assigned from a Freight Order to an Execution. Allocations must sum exactly to the Freight Order amount.

## Settlement Period

A Legal-Contract-, Party-, direction-, and Trade-Deal-specific interval that groups Executions for reconciliation. One upstream or downstream contract may own many Settlement Periods and statement-document backups. Receivable and payable periods are separate. Legacy periods without a contract link remain readable. A Settlement Period can be open, under review, confirmed, or reopened for revision.

## Settlement Revision

An immutable version of the reconciled facts for a Settlement Period. Correcting a confirmed settlement creates a new Settlement Revision and preserves earlier revisions.

## Estimated Amount

An amount calculated from current Deal Terms, Executions, Freight Allocations, and allocated Direct Costs before reconciliation is confirmed.

## Confirmed Amount

An amount accepted through a Settlement Revision. It is historical financial evidence and cannot be overwritten by rebuilding a dashboard projection.

## Profit Snapshot

The explainable result of applying one calculation-policy version to explicit Deal Terms, Executions, Freight Allocations, Direct Costs, and settlement state. A snapshot identifies its inputs and policy version.

## Locked Period

A confirmed Settlement Period whose Executions and financial facts reject direct mutation. Corrections use a new Settlement Revision or an explicit Adjustment.

## Adjustment

A traceable correction that changes a later Settlement Revision without rewriting the original business fact.

## Richer Profile

The app-local association between a PassAuth `authUserId` and a Richer role. Richer Profiles belong to Richer; PassAuth grants only determine whether the account may enter the App.

## Richer Role

One of Administrator, Finance, or Sales. Roles determine Richer operations and data scope, and are enforced by the Richer backend.
