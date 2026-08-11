# 管理会计 backend

Richer is an independent PostgreSQL-backed Trada service. Every public business request requires a valid PassAuth `richer` grant and an active Richer profile. Platform administrators are elevated to Richer `admin`; ordinary profiles use `admin | finance | sales`, and `sales` queries are restricted to owned Trade Deals.

## Runtime

Required configuration is documented in `.env.example`. Startup fails closed unless:

- `RICHER_DATABASE_URL`, `RICHER_DATABASE_NAME`, and `RICHER_DATABASE_USER` identify the independent Richer PostgreSQL database;
- `PLATFORM_AUTH_MODE=required` and `PLATFORM_AUTH_VERIFY_URL` are configured;
- production-like database and internal-token secrets are strong;
- upload and backup roots are separate.

`server/index.ts` always injects `PostgresProfileRepository`, `PostgresRicherBusinessRepository`, `FileDocumentStorage`, and required PassAuth configuration. The in-memory implementations exist only for behavior tests.

Run new additive migrations with:

```bash
npm run db:migrate
```

## HTTP contract

All amounts, quantities, and tax rates are decimal strings. Trade Deals support `CNY`, `USD`, `HKD`, and `EUR`; reporting never adds unlike currencies and returns a mixed-currency state instead. Every Deal Terms version declares `taxBasis`, and both legs declare `priceBasis` plus a tax rate from `0` through `100` with at most two decimal places. Retryable financial creates require `Idempotency-Key`.

| Method and path | Purpose | Roles |
| --- | --- | --- |
| `GET /api/health` | Public process health | public |
| `GET /api/bootstrap` | Effective actor, role capabilities, accounting defaults | authenticated |
| `GET/POST /api/parties` | Party search/create | read all; write admin/finance |
| `PATCH /api/parties/:id` | Update Party identity, roles, contacts, or status | admin/finance |
| `GET/POST /api/own-entities` | List/create company-owned legal entities | read all; write admin/finance |
| `PATCH /api/own-entities/:id` | Update an owned entity or its status | admin/finance |
| `GET/POST /api/categories` | List/create business categories | read all; write admin/finance |
| `PATCH /api/categories/:id` | Update a category or its status | admin/finance |
| `GET/POST /api/products` | List/create categorized product master data | read all; write admin/finance |
| `PATCH /api/products/:id` | Update a product or its status | admin/finance |
| `GET/POST /api/trade-deals` | Owner-scoped Deal list/create | authenticated |
| `GET /api/trade-deals/:id` | Deal and all immutable Terms versions | visible owner/admin/finance |
| `POST /api/trade-deals/:id/terms` | Add a new Terms version | visible owner/admin/finance |
| `GET/POST /api/executions` | List/post quantity-consuming executions | visible owner/admin/finance |
| `GET/POST /api/freight-orders` | Exact quantity-based freight allocation | visible owner/admin/finance |
| `GET/POST /api/legal-contracts` | Separate purchase/sale legal contracts bound to a visible Deal | visible owner/admin/finance |
| `POST /api/legal-contracts/:id/revisions` | Append metadata revision; content changes atomically add a new main file | visible owner/admin/finance; termination admin/finance |
| `POST /api/legal-contracts/:id/activate` | Activate a draft contract after its current main file exists | admin/finance |
| `GET/POST /api/settlement-periods` | Settlement periods | read visible; write admin/finance |
| `POST /api/settlement-periods/:id/review` | Move an open or reopened period into review | admin/finance |
| `POST /api/settlement-periods/:id/confirm` | Create immutable revision and lines | admin/finance |
| `POST /api/settlement-periods/:id/reopen` | Reopen confirmed period without overwriting evidence | admin/finance |
| `POST /api/settlement-periods/:id/adjustments` | Add a correction for the next revision | admin/finance |
| `GET/POST /api/documents` | Authorized metadata/list and Base64 upload | authenticated |
| `GET /api/documents/:id/download` | Authorized file download | visible owner/admin/finance |
| `GET /api/reporting/summary` | Estimated margin and confirmed net-receivable position | owner/global scoped |
| `POST /api/reporting/rebuild` | Rebuild the derived summary projection | admin/finance |
| `GET /api/audit` | Redacted business audit | admin |

Example Deal create payload:

```json
{
  "productId": "product-id",
  "currency": "CNY",
  "ownerAuthUserId": "auth-user-id",
  "committedQuantity": "100.000",
  "executionStartDate": "2026-08-01",
  "executionEndDate": "2026-08-31",
  "terms": {
    "taxBasis": "tax_inclusive",
    "purchasePartyId": "supplier-party-id",
    "salePartyId": "customer-party-id",
    "purchaseUnitPrice": "80.000000",
    "saleUnitPrice": "100.000000",
    "purchaseTaxRate": "9",
    "saleTaxRate": "13",
    "purchasePriceBasis": "ex_works",
    "salePriceBasis": "delivered",
    "directCosts": [{ "label": "仓储费", "amount": "200.00" }]
  }
}
```

新建业务必须提交启用中的 `productId`。服务端根据产品主数据写入对应品类，拒绝客户端直接指定或伪造品类；迁移前的历史业务允许暂时没有产品关联，并继续按原品类展示。

采购税点与销售税点随条款版本不可变保存；迁移前历史条款允许为空。当前 `richer-contribution-v1` 仍按已提交的含税或未税单价计算，不根据税点静默改写利润公式；未来若引入价税拆分，必须发布新的计算策略版本并保留旧快照。

## Financial invariants

- Financial code uses `numeric` in PostgreSQL and fixed-scale `bigint` arithmetic in TypeScript, never JavaScript floating point.
- `priceBasis` is an explicit commercial classification in the current contribution-margin policy. It does not itself add or remove money: transport affects the formula only through a company-borne Freight Allocation. This avoids silently inferring an amount from a label; a later policy that prices delivery terms must introduce a new policy version.
- Creating an Execution locks its Trade Deal row before checking consumed quantity.
- Freight locks Trade Deals and then Execution rows in stable ID order. It distributes whole fen with a deterministic largest-remainder rule, so allocations sum exactly.
- Retry keys are transactionally bound to operation, actor, and a canonical request fingerprint. A reused key with a different actor or payload returns `409`.
- Profit Snapshots, Freight Allocations, Settlement Revisions, and Settlement Lines are append-only evidence.
- Confirmed periods reject direct execution, freight, and terms writes. Corrections reopen and create a later revision.
- Audit events contain actor/action/object identifiers and controlled text only; prices, costs, margins, tokens, and user reasons are not copied into audit text.
- Uploaded files are MIME/size checked, stored under random private keys with mode `0600`, and downloaded only after object-scope authorization.

## Verification

```bash
npm run test:run
npm run lint
npm run build
```

PostgreSQL migration checks are operational contract tests. A production release must also apply the migration to the isolated Richer database, run the repository smoke workflow, verify backup/restore artifacts, and prove protected routes return `401` without a PassAuth session.
