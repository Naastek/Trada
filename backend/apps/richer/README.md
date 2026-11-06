# 管理会计 backend

Richer is an independent PostgreSQL-backed Trada service. Every public business request requires a valid PassAuth `richer` grant and an active Richer profile. Platform administrators are elevated to Richer `admin`; ordinary profiles use `admin | finance | sales` plus locally persisted per-user function overrides, and `sales` queries remain restricted to owned Trade Deals regardless of overrides.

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

## Folio common-master integration

`FOLIO_SERVICE_TOKEN` is a dedicated service credential. When it is set, development defaults `FOLIO_API_BASE_URL` to `http://127.0.0.1:8797`; Docker and production must set an explicit HTTPS, host-gateway, or private-network Folio address. Shared parties, customer groups, own entities, and product SKUs automatically arrive through service-authenticated `POST /internal/folio/ensure/:resource`. Products without a real category and parties without explicit roles/group enter `/api/folio-intake`; business writes reject incomplete identities. Normal sync promotes the same ID after valid domain configuration.

The old common-master `POST`, `PATCH`, and `DELETE` routes return 409. Richer keeps only local business settings: `PATCH /api/parties/:id/business-settings` accepts roles, customer-group relation, contacts, and status; customer groups and own entities accept status; products accept category and status. Contracts, business groups, categories, relations, and historical evidence remain Richer-owned. Pending or Folio-archived sources cannot become new business candidates.

## HTTP contract

All amounts, quantities, and tax rates are decimal strings. Trade Deals support `CNY`, `USD`, `HKD`, and `EUR`; reporting never adds unlike currencies and returns a mixed-currency state instead. Every Deal Terms version declares `taxBasis`, and both legs declare `priceBasis` plus a tax rate from `0` through `100` with at most two decimal places. Retryable financial creates require `Idempotency-Key`.

| Method and path | Purpose | Roles |
| --- | --- | --- |
| `GET /api/health` | Public process health | public |
| `GET /api/bootstrap` | Effective actor, role capabilities, accounting defaults | authenticated |
| `GET/POST /api/parties` | Party search/create; ordinary users may create one-role Parties for contract entry | read all; single-role create authenticated; multi-role create admin/finance |
| `PATCH /api/parties/:id` | Update Party identity, roles, contacts, or status | admin/finance |
| `GET/POST /api/customer-groups` | List/create customer groups used for business aggregation | authenticated |
| `PATCH /api/customer-groups/:id` | Update a customer group or its status | admin/finance |
| `GET/POST /api/business-portfolios` | List management-only business groups and create one under an active customer group | authenticated with Deal maintenance permission |
| `DELETE /api/business-portfolios/:id` | Delete an empty business group under a row lock; any active or closed Deal blocks deletion; records a deletion audit | admin/finance with Deal maintenance permission |
| `GET /api/customer-titles` | List only id, name, customerPartyId and status for legacy-title cleanup; no tax identifiers | master-data maintenance permission |
| `DELETE /api/customer-titles/:id` | Delete an unused legacy title under a row lock; current and historical contract references block deletion | master-data maintenance permission |
| `PATCH /api/business-portfolios/:id` | Rename or archive a business group without changing child Deal lifecycle or evidence | admin/finance with Deal maintenance permission |
| `GET/POST /api/own-entities` | List/create company-owned legal entities | read all; write admin/finance |
| `PATCH /api/own-entities/:id` | Update an owned entity or its status | admin/finance |
| `GET/POST /api/categories` | List/create business categories | read all; write admin/finance |
| `PATCH /api/categories/:id` | Update a category or its status | admin/finance |
| `GET/POST /api/products` | List/create categorized product master data; server generates the immutable product code | authenticated |
| `PATCH /api/products/:id` | Update a product or its status without changing its code | admin/finance |
| `DELETE /api/{parties,customer-groups,own-entities,categories,products}/:id` | Permanently delete unused master data; rejects any record referenced by business, contracts, settlement, or files and preserves a deletion audit event | admin/finance |
| `GET/POST /api/trade-deals` | Owner-scoped Deal list/create; reads include derived current contract-direction and confirmed-link readiness, while creation requires an active Business Portfolio | authenticated |
| `GET /api/trade-deals/:id` | Deal header, derived current contract/link readiness, and read-only legacy Terms evidence, when present | visible owner/admin/finance |
| `PATCH /api/trade-deals/:id` | Safely edit an active Deal header; customer/code are immutable, product is editable only before financial evidence, and only admin/finance can reassign owner | visible owner; owner reassignment admin/finance |
| `DELETE /api/trade-deals/:id` | Delete an active empty Deal; rejects legacy terms, contracts, executions, settlements, or directly linked files and preserves a deletion audit event | visible owner/admin/finance |
| `GET/POST /api/executions` | List/post quantity-consuming executions | visible owner/admin/finance |
| `GET/POST /api/freight-orders` | Exact quantity-based freight allocation | visible owner/admin/finance |
| `GET/POST /api/legal-contracts` | Separate purchase/sale legal contracts bound to a visible Deal | visible owner/admin/finance |
| `PATCH /api/legal-contracts/:id` | Edit the current draft in place; completed contracts are rejected | visible owner/admin/finance |
| `POST /api/contract-recognitions` | Extract a review-only draft from a contract/addendum, quotation, or order; PDF pages and images go directly to Qwen vision; never creates or activates a contract | visible owner/admin/finance |
| `POST /api/legal-contracts/:id/revisions` | Append a complete commercial revision; content changes atomically add a quotation/addendum or a new main file | visible owner/admin/finance; termination admin/finance |
| `POST /api/legal-contracts/:id/activate` | Complete a draft after required evidence exists, or restore an archived contract | admin/finance |
| `POST /api/legal-contracts/:id/deactivate` | Archive an effective contract while preserving all historical evidence | admin/finance |
| `DELETE /api/legal-contracts/:id` | Delete only an owner-visible draft without order, reconciliation, or link evidence | visible owner/admin/finance |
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
  "businessPortfolioId": "business-portfolio-id",
  "ownerAuthUserId": "auth-user-id"
}
```

新建业务必须提交启用中的 `productId` 和 `businessPortfolioId`。服务端从业务组确定客户集团，根据产品主数据写入对应品类，并根据上海创建日期、客户集团名称首字母和该前缀下的流水生成不可变业务编码；拒绝客户端直接指定或伪造品类、集团或编码。业务组是管理聚合层，不持有合同、金额、订单、对账或利润证据。迁移前缺少客户集团的历史业务可以暂时保持未归类并继续按原记录展示；已具备客户集团和品类的历史业务按这两个维度获得可复核的初始业务组，不合并或改写任何业务证据。数量、币种、单价、税率、账期、价格基准、履行区间和其他费用均不属于业务或业务组创建参数。

产品主数据不维护计量单位。创建或更新产品时提交 `unit` 会被拒绝；数量单位必须写在具体合同和执行依据上，服务端不会从产品资料推断或回填。

进行中的业务可以编辑，但客户集团一经绑定即不可更换，确保业务编码与管理归总维度永久一致；业务只可移动到同一客户集团的启用业务组且留下审计。品名只可在没有合同、执行或结算证据时修改，负责人仅由管理员/财务调整。迁移前未绑定客户集团的历史业务，仅允许管理员/财务通过业务组一次性补绑与既有销售条款及销售合同往来单位归属一致的集团，原业务编码保持不变。补绑前拒绝新增销售条款、销售合同或销售合同修订。销售合同及其任何商业修订的 `partyId` 必须是业务客户集团下的启用客户往来单位；采购合同保留多供应商能力。

误建业务仅在仍为进行中且完全没有历史条款、合同、订单、对账或直接关联文件时允许删除。销售只能删除本人负责的空业务，管理员和财务可删除其全局可见范围内的空业务；删除后保留不含敏感值的 `trade_deal.deleted` 审计事件。

同一业务可以分别关联多份采购合同和多份销售合同；每份合同通过 `legal_contract_products` 显式关联至少一个、最多 50 个有序产品，`legal_contract_revision_products` 冻结每次修订的产品集合。省略 `productIds` 的旧客户端默认沿用业务主产品；迁移只把业务主产品明确存在的历史合同及修订回填为该产品，一旦发现合同所属业务仍未绑定产品就中止并要求先人工补齐，不得猜测。产品列表不产生单品数量或价格分摊，数量、价格、税率和账期仍是整份合同口径。合同正文保留 `complete | framework` 结构和法律身份；录入状态、按上海日期/法律事件推导的日期状态、按执行依据推导的可执行状态互相独立。框架合同可以完成正式录入但没有执行依据。采购和销售合同分别绑定 `ownEntityId` 与 `partyId`，销售合同的 `partyId` 必须是业务客户集团下的实际签约往来单位。录入草稿通过 `PATCH /legal-contracts/:id` 原位更正当前草稿修订；完成录入后必须通过 `/revisions` 追加留痕。进行中业务下的草稿、正式或已归档合同都可经二次确认后永久删除，但服务端必须在存在订单、对账、其他成本、法律事件或合同金额等财务证据时拒绝删除；空的背靠背关系随合同一并解除。终止/解约合同与已归档业务下的合同不得删除。管理员或财务可通过归档/恢复接口暂停或恢复后续执行，归档是需要完整保留合同、修订、附件、订单和对账历史时的默认路径。

业务读取中的 `contractClosureStatus` 是基于当前可见合同的录入/法律/执行状态与显式背靠背关系即时推导的只读快照。它分别返回采销方向的合同总数、当前可用数和状态，并区分尚无合同、已有记录但当前不可用、当前可用，以及缺少合同方向、未关联、已关联但当前不可执行、至少一组当前可执行；`confirmedLinkCount` 与 `executableLinkCount` 只计数显式关系。“已有记录但当前不可用”不猜测原因是草稿、历史、缺少执行依据、无当前价格或数量耗尽，具体原因仍以下钻合同的生命周期状态为准。该快照不持久化完成标记，也不宣称合同数量、产品或履行期间已经完全覆盖。

实际商业条款落在 `execution_bases` 和不重叠、首尾日均包含的 `price_intervals`。报价单、补充协议、合同正文或确认订单可形成执行依据；新价格从明确日期生效并自动截断旧区间。订单冻结两侧合同修订、执行依据和价格区间 ID，禁止回溯价格静默重算既有订单。终止/解约落在带最后可执行日和证据的 `contract_legal_events`，截止日次日起拒绝新订单。补偿、违约金、价差、折让/退款等落在 `contract_amount_items`，独立影响经营毛利、应收应付、对账和现金时间线，不回写单价或原合同总额。

`other_cost_items` 与 `other_cost_entries` 是背靠背关系级的其他成本账本，不属于合同或执行依据。`POST /contract-links/:id/other-costs` 追加预估或有凭证的实际成本；`POST /other-costs/:id/reconcile` 追加实际金额和等额冲抵预估的流水，保留完整历史。`GET /other-costs` 按权限和可选业务/关系过滤。其他成本进入经营毛利和全周期预计；无月份筛选时使用当前有效额，按月报告只计算该月发生的预估、实际和冲抵流水。已存在成本流水的合同关系不得解除，实际成本和对账必须关联存放在销售合同资料链下的费用凭证。

产品编号由服务端按 `PRD-000001` 格式顺序生成。创建和更新接口拒绝客户端提交 `code`，产品创建后编号保持不变；历史产品的既有编号不回写、不重排。

客户集团、单一角色往来单位和产品创建是三个角色的默认权限，可由平台管理员在账号中心针对普通账号禁用；普通账号提交多角色往来单位仍要求基础资料维护权限。基础资料编辑、业务与合同维护、订单、运费、附件、结算和报表重建均按“角色默认 + 用户允许/禁用覆盖”由 Richer 服务端逐接口校验。Deal Owner 全局范围、负责人分配、审计、权限管理和 API 设置仍是角色固定边界，不接受用户覆盖。

采购税点与销售税点随条款版本不可变保存；迁移前历史条款允许为空。当前 `richer-contribution-v1` 仍按已提交的含税或未税单价计算，不根据税点静默改写利润公式；未来若引入价税拆分，必须发布新的计算策略版本并保留旧快照。

## Financial invariants

- Financial code uses `numeric` in PostgreSQL and fixed-scale `bigint` arithmetic in TypeScript, never JavaScript floating point.
- `priceBasis` is an explicit commercial classification in the current contribution-margin policy. A delivered price includes transport and must not create a separate freight gap; an ex-works price affects the formula only through an explicitly recorded company-borne Freight Allocation. No freight amount is inferred from the label alone.
- Creating an Execution locks its Trade Deal and selected contracts before checking consumed quantity. New Executions explicitly select one effective, main-document-complete purchase contract and one matching sale contract, freeze both revision IDs, and use only those contract facts for profit evidence. One contract cannot be reused across different execution pairs; legacy Deal Terms remain read-only evidence only.
- Freight locks Trade Deals and then Execution rows in stable ID order. It distributes whole fen with a deterministic largest-remainder rule, so allocations sum exactly.
- Retry keys are transactionally bound to operation, actor, and a canonical request fingerprint. A reused key with a different actor or payload returns `409`.
- Profit Snapshots, Freight Allocations, Settlement Revisions, and Settlement Lines are append-only evidence.
- Portfolio health and margin trend are derived only from visible immutable Profit Snapshots. The peak-cash projection keeps CNY isolated, uses each direction's confirmed Settlement Period end date or otherwise the Execution date plus frozen payment terms, nets same-day events in `Asia/Shanghai`, and returns its observation period, peak components, excluded components, and warnings instead of guessing missing freight, direct-cost, compensation, or non-CNY dates. Until structured Special Loss cash events exist, coverage remains explicitly partial.
- Reporting exposes the same current-execution cash projection per business row. Full-cycle projections aggregate effective purchase and sale contracts by business, currency, and quantity unit. When every contract is delivered-price, they state that no separate freight arises; only ex-works or missing delivery terms create a freight warning. Without expected execution dates or a dated batch plan, full-cycle peak cash occupation is `execution_plan_required` rather than a guessed amount.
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

Production Docker consumers use `FOLIO_API_BASE_URL=http://host.docker.internal/trada/folio`. Nginx restricts `/trada/folio/internal/consumers/` to loopback and the Docker private network, and Folio additionally validates each application's dedicated service token. Public requests are denied.

## List assembly

Trade-deal lists retain all historical terms, cost order, frozen Folio references and actor visibility. Terms, legs, costs and contract closure inputs are grouped once per response; this does not change SQL, pagination, reporting scope or the public DTO. Deterministic row-work regression coverage is in `dealListPerformance.test.ts` and `contractClosureStatus.test.ts`; `postgresIntegration.test.ts` additionally covers ordered historical terms and owner-scoped HTTP lists against an explicitly named `richer_test` database.

### Historical manual pending binding recovery

A retry reuses the original source ID and must preserve the creator, common fields, field bindings, record links and local business settings. It may advance versions for exactly the same Folio IDs, after checking the current catalog and obtaining a new matching registration receipt. Missing/corrupt fingerprints, version rollback or changed fields/settings return 409; another creator returns 403. Activation compares the original pending fingerprint, so a late concurrent request cannot overwrite an already changed binding. An active replay returns the existing source rather than creating another identity.

## Folio 自动接入

共同资料在 Folio 新增、编辑，普通同步自动加入本应用或待配置目录，不再需要人工首次选用/激活。待配置资料明确显示缺失项，补齐前不能用于业务。本地业务配置、权限及历史引用保留；旧资料身份对账仍走显式关联。页面可见时每 30 秒及重新聚焦刷新共同资料，保留未保存草稿并显示真实错误。类型、HTTP、存储与权限边界见 [自动消费者契约](../../../docs/product/master-data-center/FOLIO_AUTOMATIC_CONSUMERS.md)。
