# Pacta API (`@trada/pacta-api`)

Backend service for **Pacta（合同履约）** — the 100% end-to-end fulfillment workspace for sales and operations teams.

## Responsibilities & Boundaries

- **Contract Entry & Maintenance**: Shares the `contractEntry` contract editor with Richer and maintains contracts in Core PostgreSQL (`folio.contracts` / `pacta.*`), strictly 1:1 with `FC-xxxxxx` numbers.
- **Fulfillment & Logistics**: Persists order batches, vehicle groups, fulfillment lines, cross-contract allocations, freight/variance records, exported PDF snapshots, user preferences, and Pacta settings in Core PostgreSQL (`pacta.*`).
- **Unified Document Generation（同源制单台）**: Renders formal 《提货委托书》 and 《送货单》 PDFs via `@trada/formdesk-domain` and `@trada/logistics-pdf-renderer`, reusing Folio's `企业印章` and `个人签名` assets.
- **Strict Financial Isolation**: Reads price-free contracts, master data, and shared signing assets from Core PostgreSQL (`folio.*`) via `@trada/core-db`. **Never** reads Richer's financial tables (`public.*`) or exposes unit prices, totals, or margins.
- **Permissions**: Enforces granular capability permissions and PassAuth reporting-tree data scope (`subordinateAccountIds`) on the server; UI identity displays only `系统管理员` / `普通用户`.

See [Pacta Domain Language](CONTEXT.md) and root [CONTEXT.md](../../../CONTEXT.md) for canonical terminology.
