# @trada/backend-kit

`@trada/backend-kit` contains only backend transport invariants that have passed
the Trada shared-module admission test. It is not a generic Express framework.

| Seam | Active adapters | Shared invariant | App-owned responsibilities | Decision |
| --- | --- | --- | --- | --- |
| PassAuth module-access request | Expenses, Seal | required mode, session/debug cookie forwarding, verifier error normalization | actor creation, profile/status checks, roles, permissions, audit/log policy | shared |
| Internal platform token | Platform, FormDesk, Stoka, Seal, Expenses | non-empty `x-trada-internal-token`, constant-time equality | route namespace, error type/message, middleware order, authorization and data access | shared |
| Feishu integration | none | no stable invariant beyond superficial HTTP/crypto mechanics | App credentials, approval flows, mappings, event handling, storage, audit | rejected |
| Express App Shell | none | none | every App's route order, error handling, auth, uploads and recovery behavior | rejected |

Before adding a new export, record all of the following in the change review:

1. At least two active, long-lived adapters (retired or archived Apps do not count).
2. A shared invariant that survives deleting one adapter.
3. The specific business/actor/data responsibilities that remain local.
4. A deletion test: removing the package would force duplicated protocol code, not
   merely remove a convenience wrapper.
5. Lifecycle confirmation that the adapters will evolve together.

If any answer is missing, keep the implementation in its owning App.
