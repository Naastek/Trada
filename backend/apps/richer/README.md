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
| `GET/POST /api/products` | List/create categorized product master data; server generates the immutable product code | read all; write admin/finance |
| `PATCH /api/products/:id` | Update a product or its status without changing its code | admin/finance |
| `GET/POST /api/trade-deals` | Owner-scoped Deal list/create; creation requires an active customer | authenticated |
| `GET /api/trade-deals/:id` | Deal header and read-only legacy Terms evidence, when present | visible owner/admin/finance |
| `PATCH /api/trade-deals/:id` | Safely edit an active Deal header; customer/code are immutable, product is editable only before financial evidence, and only admin/finance can reassign owner | visible owner; owner reassignment admin/finance |
| `DELETE /api/trade-deals/:id` | Delete an active empty Deal; rejects legacy terms, contracts, executions, settlements, or directly linked files and preserves a deletion audit event | visible owner/admin/finance |
| `GET/POST /api/executions` | List/post quantity-consuming executions | visible owner/admin/finance |
| `GET/POST /api/freight-orders` | Exact quantity-based freight allocation | visible owner/admin/finance |
| `GET/POST /api/legal-contracts` | Separate purchase/sale legal contracts bound to a visible Deal | visible owner/admin/finance |
| `POST /api/contract-recognitions` | Extract a review-only draft from a contract/addendum, quotation, or order; PDF pages and images go directly to Qwen vision; never creates or activates a contract | visible owner/admin/finance |
| `POST /api/legal-contracts/:id/revisions` | Append a complete commercial revision; content changes atomically add a quotation/addendum or a new main file | visible owner/admin/finance; termination admin/finance |
| `POST /api/legal-contracts/:id/activate` | Activate a draft only after its main file and complete commercial terms exist | admin/finance |
| `GET/POST /api/settlement-periods` | Settlement periods | read visible; write admin/finance |
| `POST /api/settlement-periods/:id/review` | Move an open or reopened period into review | admin/finance |
| `POST /api/settlement-periods/:id/confirm` | Create immutable revision and lines | admin/finance |
| `POST /api/settlement-periods/:id/reopen` | Reopen confirmed period without overwriting evidence | admin/finance |
| `POST /api/settlement-periods/:id/adjustments` | Add a correction for the next revision | admin/finance |
| `GET/POST /api/documents` | Authorized metadata/list and Base64 upload | authenticated |
| `GET /api/documents/:id/download` | Authorized file download | visible owner/admin/finance |
| `GET /api/reporting/summary` | Current execution operating margin, per-business peak cash occupation, full-cycle effective-contract projection, portfolio health, margin trend, confirmed net-receivable position, and coverage-qualified aggregate peak cash occupation; supports `customerPartyId`, `productId`, and execution-month `month=YYYY-MM` filters | owner/global scoped |
| `POST /api/reporting/rebuild` | Rebuild the derived summary projection | admin/finance |
| `GET /api/audit` | Redacted business audit | admin |

Example Deal create payload (the code is generated by the server):

```json
{
  "productId": "product-id",
  "customerGroupId": "customer-group-id",
  "ownerAuthUserId": "auth-user-id"
}
```

新建业务必须提交启用中的 `productId` 和 `customerGroupId`。服务端根据产品主数据写入对应品类，并根据上海创建日期、客户集团名称首字母和该前缀下的流水生成不可变业务编码；拒绝客户端直接指定或伪造品类、集团或编码。迁移前的历史业务允许暂时没有产品或客户集团关联，并继续按原记录展示。数量、币种、单价、税率、账期、价格基准、履行区间和直接费用均不属于业务创建参数。

进行中的业务可以编辑，但客户集团一经绑定即不可更换，确保业务编码与管理归总维度永久一致；品名只可在没有合同、执行或结算证据时修改，负责人仅由管理员/财务调整。迁移前未绑定客户集团的历史业务，仅允许管理员/财务一次性补绑与既有销售条款及销售合同往来单位归属一致的集团，原业务编码保持不变。补绑前拒绝新增销售条款、销售合同或销售合同修订。销售合同及其任何商业修订的 `partyId` 必须是业务客户集团下的启用客户往来单位；采购合同保留多供应商能力。

误建业务仅在仍为进行中且完全没有历史条款、合同、订单、对账或直接关联文件时允许删除。销售只能删除本人负责的空业务，管理员和财务可删除其全局可见范围内的空业务；删除后保留不含敏感值的 `trade_deal.deleted` 审计事件。

同一业务可以分别关联多份采购合同和多份销售合同。采购和销售合同分别绑定 `ownEntityId`（集团内签约/开票抬头）与 `partyId`（合同相对往来单位），并各自保存 `currency`、`quantity`、`quantityUnit`、`pricingMode`、`unitPrice` 或 `totalAmount`、`taxBasis`、`taxRate`、`priceBasis`、`paymentDays`、`executionStartDate`、`executionEndDate` 和 `directCosts`。只有合同总价时不反写或伪造合同单价，执行利润证据按合同数量比例使用总价。每份合同独立维护主件、补充协议、修订、生效和对账证据。框架合同草稿可先只保存签约双方和合同编号；商业条款未补齐时服务端拒绝启用。销售合同的 `partyId` 就是实际签约、开票与收付款的客户往来单位；`customerTitleId` 仅保留用于读取历史合同，新建和修订不再写入。报价单或补充协议追加完整商业快照且不替换原合同主件；旧业务条款只作为历史执行兼容证据，不再由用户直接维护。

产品编号由服务端按 `PRD-000001` 格式顺序生成。创建和更新接口拒绝客户端提交 `code`，产品创建后编号保持不变；历史产品的既有编号不回写、不重排。

采购税点与销售税点随条款版本不可变保存；迁移前历史条款允许为空。当前 `richer-contribution-v1` 仍按已提交的含税或未税单价计算，不根据税点静默改写利润公式；未来若引入价税拆分，必须发布新的计算策略版本并保留旧快照。

## Financial invariants

- Financial code uses `numeric` in PostgreSQL and fixed-scale `bigint` arithmetic in TypeScript, never JavaScript floating point.
- `priceBasis` is an explicit commercial classification in the current contribution-margin policy. It does not itself add or remove money: transport affects the formula only through a company-borne Freight Allocation. This avoids silently inferring an amount from a label; a later policy that prices delivery terms must introduce a new policy version.
- Creating an Execution locks its Trade Deal and selected contracts before checking consumed quantity. New Executions explicitly select one effective, main-document-complete purchase contract and one matching sale contract, freeze both revision IDs, and use only those contract facts for profit evidence. One contract cannot be reused across different execution pairs; legacy Deal Terms remain read-only evidence only.
- Freight locks Trade Deals and then Execution rows in stable ID order. It distributes whole fen with a deterministic largest-remainder rule, so allocations sum exactly.
- Retry keys are transactionally bound to operation, actor, and a canonical request fingerprint. A reused key with a different actor or payload returns `409`.
- Profit Snapshots, Freight Allocations, Settlement Revisions, and Settlement Lines are append-only evidence.
- Portfolio health and margin trend are derived only from visible immutable Profit Snapshots. The peak-cash projection keeps CNY isolated, uses each direction's confirmed Settlement Period end date or otherwise the Execution date plus frozen payment terms, nets same-day events in `Asia/Shanghai`, and returns its observation period, peak components, excluded components, and warnings instead of guessing missing freight, direct-cost, compensation, or non-CNY dates. Until structured Special Loss cash events exist, coverage remains explicitly partial.
- Reporting exposes the same current-execution cash projection per business row. Full-cycle projections aggregate effective purchase and sale contracts by business, currency, and quantity unit. They disclose missing/mismatched contracts and exclude unplanned freight; without a dated batch execution plan, full-cycle peak cash occupation is `execution_plan_required` rather than a guessed amount.
- Confirmed periods reject direct execution, freight, and terms writes. Corrections reopen and create a later revision.
- Audit events contain actor/action/object identifiers and controlled text only; prices, costs, margins, tokens, and user reasons are not copied into audit text.
- Uploaded files are MIME/size checked, stored under random private keys with mode `0600`, and downloaded only after object-scope authorization.

## Qwen contract recognition

Richer administrators configure Qwen from the app's independent “系统设置” page and choose one of the supported contract-recognition models there. The browser only receives configured/enabled status and never receives the key. Richer encrypts the settings file with AES-256-GCM using the server-only `RICHER_API_SETTINGS_ENCRYPTION_KEY`; production must provide this stable strong secret explicitly. The page tests the selected model through Qwen's official OpenAI-compatible chat endpoint before saving. Every successful configuration update writes an audit event without copying the key or other secret values. An existing version-1 encrypted DeepSeek setting is deliberately treated as unconfigured until an administrator saves a new Qwen key.

`QWEN_API_KEY` remains an optional server-side fallback for first boot. Do not expose it through Vite variables, browser storage, committed env files, logs, or API responses. Optional fallback settings are `QWEN_BASE_URL` (restricted to `https://dashscope.aliyuncs.com/compatible-mode/v1`), `QWEN_MODEL` (default `qwen3.8-max`), and `QWEN_TIMEOUT_MS` (default `45000`). The settings API returns the current Richer-compatible Qwen catalog: every listed model accepts images through Chat Completions and supports structured output; aliases and available snapshots are selectable. Real-time/audio-only, OCR-only, and models without structured output are excluded because they cannot satisfy the contract result schema. If neither the encrypted system setting nor environment fallback contains a key, Richer continues to run and advertises `recognizeContracts: false`; the recognition route returns `503`.

Richer does not run local OCR. PNG and JPEG inputs are orientation-normalized and size-bounded, then sent directly to Qwen as Base64 image inputs. PDFs are bounded to 50 pages and rendered to page images on the Richer server, then every page is sent directly to the selected Qwen model in order. Long PDFs render in five-page batches at a bounded resolution and JPEG quality. Richer enforces a 28 MiB rendered-image budget, Qwen's documented 10 MiB limit for each Base64 data URI, and a 40 MiB internal JSON request budget before making the provider call. Page rendering does not extract embedded text and does not invoke Tesseract. The upload remains limited to 10 MB; invalid and over-page-limit files are rejected before calling Qwen.

The endpoint accepts exactly one source: pasted text, or a Base64-encoded PDF/PNG/JPEG file. Recognition itself is review-only. In the contract intake UI, the selected upload is reused for recognition and then archived under the explicitly selected file type when the draft is saved; no second upload is required.

```json
{
  "dealId": "visible-deal-id",
  "direction": "purchase",
  "contractText": "合同原文"
}
```

```json
{
  "dealId": "visible-deal-id",
  "direction": "purchase",
  "fileName": "purchase-contract.pdf",
  "mimeType": "application/pdf",
  "base64": "JVBERi0..."
}
```

The request identifies the upload type (`contract`, `addendum`, `quotation`, or `order`) and the business direction from the uploader's perspective. Formal contracts and addenda are explicit choices and are never inferred from the filename. Order recognition may suggest fields for the current draft, while the archived order remains supporting execution evidence rather than a replacement for a formal contract or price revision. Richer supplies active own-entity names to the model, corrects reversed parties when a known own entity is found in the counterparty slot, and deterministically matches the other party as the direction's customer or supplier. It returns visual-input provenance plus structured fields with short source evidence and confidence. Model output is never trusted as an ID, never writes business data, and never activates a Legal Contract; every suggestion remains editable before application.

## Verification

```bash
npm run test:run
npm run lint
npm run build
```

PostgreSQL migration checks are operational contract tests. A production release must also apply the migration to the isolated Richer database, run the repository smoke workflow, verify backup/restore artifacts, and prove protected routes return `401` without a PassAuth session.
