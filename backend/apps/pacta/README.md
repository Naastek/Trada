# Pacta API (`@trada/pacta-api`)

Backend service for **Pacta（合同履约）**.

- Reads price-free contracts, master data, and shared signing assets from Core PostgreSQL (`folio.*`) via `@trada/core-db`.
- Persists order batches, vehicle groups, fulfillment lines, cross-contract allocations, exported PDF snapshots, user preferences, and Pacta settings in Core PostgreSQL (`pacta.*`).
- Renders formal 《提货委托书》 and 《送货单》 PDFs via `@trada/formdesk-domain` and `@trada/logistics-pdf-renderer`.
- Never reads Richer's financial tables (`public.*`) or exposes unit prices, totals, or margins.
