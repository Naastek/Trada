# Richer Unified Implementation Plan

> **文档状态：Historical implementation plan。** 本文保留 Richer 的实施历史、架构决策与交付阶段；当前经营毛利、最大现金占用、合同/对账和特殊单业务规则以 [Richer 业务规则](../domain/richer-rules.md) 为准。

Status: Phase 1 implemented; runtime and grants are enabled after authentication, persistence, UI, deployment, backup, and rollback gates were added.

## Objective

Deliver Richer (管理会计) as an independent Trada business App that turns purchase-to-sale Trade Deals, executions, freight, and reconciliation facts into explainable contribution-margin and receivable/payable views without crossing existing App data or permission boundaries.

## Fixed architecture decisions

1. Richer owns `frontend/apps/richer` and `backend/apps/richer` and is registered under technical key `richer`.
2. Richer uses `/trada/richer/`, `/trada/richer/api`, and candidate backend port `8795`. Production activation requires a fresh shared-server resource check.
3. Richer uses an independent PostgreSQL database, database identity, upload root, backup root, and runtime configuration. It does not share Stoka storage or business tables.
4. PassAuth owns identity, session validation, and the Richer App grant. Richer owns local profiles, `admin | finance | sales` roles, data scope, and audit.
5. A platform administrator is always an effective Richer administrator. A normal account needs both an enabled Richer grant and an active Richer Profile.
6. Financial amounts use PostgreSQL `numeric` and cross TypeScript interfaces as validated decimal strings. JavaScript floating-point numbers are not a financial interface.
7. The internal aggregate is a Trade Deal with one Purchase Leg and one Sale Leg. Purchase and sale Legal Contracts are related documents, not the profit aggregate itself.
8. Profit calculation is one deep, deterministic Richer module. Frontend pages and reporting queries consume stored, versioned Profit Snapshots and do not implement formulas.
9. Confirmed Settlement Revisions, Freight Allocations, and Profit Snapshots are historical evidence. Reconciliation and projection rebuilds cannot overwrite them.
10. Confirmed Settlement Periods reject direct edits. Corrections reopen the period and create a new Settlement Revision or explicit Adjustment.
11. Phase 1 does not claim a real cash balance because actual receipts and payments are out of scope. The permitted label is estimated net receivable position.
12. Richer was initially held at `runtimeEnabled=false` and `grantable=false`; activation occurs only after authentication, local RBAC, storage, business tests, App-switch presentation, deployment, and rollback gates are complete.

## Product decisions required before profit behavior is implemented

| Decision | Safe default for design | Why it blocks financial code |
| --- | --- | --- |
| Meaning of “contract” | Use Trade Deal as the internal aggregate and relate separate purchase/sale Legal Contracts | Avoids mixing internal profitability with legal documents |
| Tax basis | Every Deal Terms version must declare one accounting basis; do not infer it | Revenue, cost, margin, and reconciliation must use one explainable basis |
| Price basis | Upstream and downstream each declare delivered or ex-works | In Phase 1 it is explicit commercial classification and evidence only: only Freight Allocations with `borneBy=company` reduce contribution margin. Any future derivation from trade terms must introduce a new calculation policy version. |
| Direct-cost allocation | Select a named policy and persist the resulting allocations | Prevents warehouse, loading, or customs costs being deducted twice |
| Sales data scope | Deal Owner only | Avoids accidental access through customer, department, or company membership |
| Legal entities and currencies | One company and CNY for Phase 1 | Multi-entity and FX accounting require different ledgers and controls |
| Settlement correction | Reopen and create a new revision | Prevents silent mutation of confirmed financial evidence |

No Profit Snapshot may be presented as confirmed until the first five decisions are explicitly accepted in the product specification.

## Domain modules and interfaces

| Module | External interface responsibility | Important hidden implementation |
| --- | --- | --- |
| Access | Resolve a PassAuth request to an effective Richer actor | Grant validation, profile lookup, platform-admin elevation, role and owner scope |
| Parties | Maintain Parties and their Customer, Supplier, or Carrier roles | Deduplication, search, contact validation, role-specific attributes |
| Trade Deals | Create and read valid purchase-to-sale frameworks | two-leg completeness, quantity limits, terms versioning, owner checks, status transitions |
| Executions | Record work performed under a Trade Deal | row locking, remaining-quantity checks, period assignment, lock rejection |
| Freight | Assign one Freight Order across Executions | exact decimal allocation, remainder handling, immutable allocation snapshots |
| Settlements | Estimate, reconcile, confirm, reopen, and revise one period | transaction locks, revision numbering, line snapshots, adjustment rules |
| Profit | Produce an explainable Profit Snapshot from explicit inputs | decimal arithmetic, explicit freight-bearing rules, allocation rules, policy versioning; price basis remains evidence metadata in Phase 1 |
| Documents | Store and authorize business documents | MIME/size checks, hashes, object ownership, download authorization, contract main-file version heads |
| Reporting | Query rebuildable projections and drill-down evidence | incremental projection refresh, deterministic rebuild, ranking and aging buckets |
| Audit | Record who performed which action on which object and why | redaction; monetary values and secrets are excluded from log text |

## Initial data model

- `richer_profiles`
- `parties`, `party_roles`, `party_contacts`
- `categories`
- `trade_deals`, `deal_terms_versions`, `deal_leg_terms`, `legal_contracts`, `legal_contract_revisions`, `direct_costs`
- `executions`
- `freight_orders`, `freight_allocations`
- `settlement_periods`, `settlement_revisions`, `settlement_lines`, `adjustments`
- `profit_snapshots`, `reporting_projections`
- `documents`, `document_links`, `contract_document_heads`
- `audit_events`

Every financial write uses backend validation and a database transaction. Trade Deal quantity checks and settlement confirmation lock the relevant rows. Idempotency keys protect retryable create/confirm operations.

## Frontend information architecture

1. Overview (after confirmed reporting exists)
2. Trade Deals (the UI may retain “合同管理” until product wording is confirmed)
3. Executions
4. Reconciliation
5. Freight analysis
6. Parties and documents
7. Access and audit

“My work” is a saved Trade-Deal/Execution filter, not a second data model or duplicate page. The first user workflow is:

```text
Richer access check
  -> create Party roles
  -> create Trade Deal with Purchase and Sale Legs
  -> record Execution
  -> view an API-produced estimated Profit Snapshot
```

Richer uses the shared `AppShell`, `Page`, `Panel`, `Modal`, `ToastProvider`, states, `SelectField`, `FileInput`, table viewport, and `ScrollArea`. It does not copy Stoka-private table modules or create local versions of shared controls.

## Role journeys and ownership

### Sales (`sales`)

```text
My workbench
  -> create an owned Trade Deal and versioned terms
  -> attach purchase/sale contracts and documents
  -> record Executions
  -> allocate one Freight Order across one or more owned Executions
  -> inspect owner-scoped estimated Profit evidence
  -> observe read-only settlement progress and hand off to Finance
```

Sales never receives settlement write actions or global reporting. “My work” remains the backend-enforced Deal Owner scope, not a second copy of business data.

### Finance (`finance`)

```text
Settlement workbench
  -> maintain Parties and create a Deal for a selected Sales owner
  -> inspect global execution, freight, contract, and document evidence
  -> create receivable/payable Settlement Periods
  -> submit an open or reopened period for review
  -> confirm every in-period Execution into an immutable revision
  -> reopen, adjust, review again, and create a new revision when correcting
  -> rebuild and inspect global estimated reporting
```

### Administrator (`admin`)

Administrators have the Finance journey plus global governance and audit. Richer shows who performed each action and the affected object without logging financial values. Identity, grant, Richer role, and profile status management remain in PassAuth Account Center; Richer links to that owner instead of duplicating account administration.

### Current coverage decisions

- Deal-owner assignment, purchase/sale payment days, multiple direct-cost lines, multi-Execution freight allocation, owner-scoped Sales analysis, settlement review status, line-level settlement evidence, and readable audit are required workflow coverage.
- Party editing/deactivation and Contract lifecycle are implemented: Party roles are multi-select and guarded by references; contracts use Draft/Effective/Terminated states, immutable metadata revisions, and versioned Main Contract files. A content revision and its new Main Contract version commit in one database transaction, while `contract_document_heads` is the authoritative single current-file pointer. Deal close transitions, cash receipts/payments, and true overdue aging remain future decisions; estimated due dates must not be presented as actual outstanding cash aging.
- Reporting labels must keep estimated Profit Snapshots separate from confirmed Settlement Revisions. Neither is described as actual cash balance.

## Agreed public test seams

Tests observe behavior only through these interfaces:

1. `calculateProfitSnapshot(input) -> ProfitSnapshot` for deterministic financial examples.
2. Richer HTTP interfaces for authentication, authorization, validation, transactions, locks, and IDOR protection.
3. User-visible workflows for field feedback, loading/error/permission states, navigation, and drill-down.

Database migration and backup verification are operational contract tests, not a second route around the Richer business interfaces.

## Delivery phases

### Phase 1: Disabled architecture baseline

- Generate Richer workspaces through the guarded scaffold.
- Register the disabled App and root build/lint/test commands.
- Record the domain language and this implementation plan.
- Verify Richer build, lint, tests, manifest generation, architecture, and boundaries.

Exit: no App-switch visibility, grant, Nginx route, production service, or business data mutation exists.

### Phase 2: Identity and persistence foundation

- Add required PassAuth request authentication with module key `richer`.
- Add Richer Profiles and the three-role model.
- Add independent PostgreSQL schema, migrations, non-destructive seed rules, runtime guards, and backup protocol.
- Add internal-token-protected idempotent profile provisioning.

Exit: authentication and role-matrix tests pass while the App remains disabled.

### Phase 3: First vertical business slice

- Implement Parties, Trade Deals, versioned two-leg terms, Executions, and estimated Profit Snapshots.
- Enforce owner scope and platform-admin elevation in the backend.
- Deliver the matching compact frontend workflow and persistent error states.

Exit: one worked example can be created and explained end to end; no dashboard-only shortcut exists.

### Phase 4: Freight and settlement evidence

- Implement Freight Orders and exact allocation snapshots.
- Generate Settlement Periods and immutable Settlement Revisions and Lines.
- Add lock, reopen, adjustment, and reconciliation workflows.

Exit: confirmed results are reproducible, corrections preserve history, and locked facts reject direct writes.

### Phase 5: Documents and reporting

- Add authorized file storage and recoverable backups.
- Add rebuildable projections, global and owner-scoped views, aging buckets, freight analysis, and drill-down.
- Label estimated and confirmed figures distinctly.

Exit: every displayed aggregate drills down to owned business evidence.

### Phase 6: Activation and production release

- Complete Platform provisioning and account-center adapters.
- Set `grantable=true` only after profile reconciliation works.
- Add App-switch presentation and safe-next behavior, then set `runtimeEnabled=true`.
- Add Nginx, service/container, deployment, backup, rollback, and HTTPS smoke checks after reviewing shared-server ownership.
- Commit or deploy only with explicit user authorization.

Exit: source SHA, service health, public route, protected API behavior, valid-role access, assets, backups, and rollback are independently verified.

## Verification for each implementation slice

```bash
npm --workspace ./backend/apps/richer run test:run
npm --workspace ./frontend/apps/richer run test:run
npm --workspace ./backend/apps/richer run lint
npm --workspace ./frontend/apps/richer run lint
npm --workspace ./backend/apps/richer run build
npm --workspace ./frontend/apps/richer run build
npm run verify:architecture
npm run check:boundaries
```

Cross-App or shared UI changes additionally require the relevant six-App regression guards. Activation and production changes require their dedicated ops suites and live verification; a successful scaffold is not activation evidence.
