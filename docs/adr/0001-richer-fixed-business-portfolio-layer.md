---
status: accepted
---

# Richer uses one fixed Business Portfolio layer

Richer organizes operations as `Customer Group -> Business Portfolio -> Trade Deal -> evidence`, with Business Portfolio as one fixed management-only layer rather than an arbitrary recursive tree or a product category. This keeps navigation and aggregation manageable while preserving Trade Deal as the authorization, accounting, contract, order, settlement, document, and audit boundary; a Portfolio may span products, suppliers, and owners, but never owns financial evidence.

Existing Deals are initially classified by Customer Group and Category so same-customer, same-category work becomes visible together without merging or rewriting any Deal or evidence. The classification is current management metadata, not historical financial evidence: authorized users may split or move Deals only within the same Customer Group, every move is audited, and reports recompute from the currently visible child evidence rather than persisting Portfolio totals.
