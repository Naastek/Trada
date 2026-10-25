# Feishu event ingress

PassAuth hosts this integration on its existing listener. The package verifies encrypted Feishu callbacks and forwards verified approval instance events to Seal or Expenses over fixed manifest loopback origins. It does not store business routes, owners, credentials for business API calls, or event inbox state.

## Activation

`loadFeishuIngressFromEnvironment()` returns `null` when `TRADA_FEISHU_INGRESS_CONFIG_PATH` is absent. When the path is set, any invalid file or missing/weak `TRADA_INTERNAL_TOKEN` fails startup. The path must be normalized and absolute, with no symlink components. Its direct parent must not be group/world writable; the file must be regular, owned by the service user, mode `0600`, and at most 64 KiB.

The private JSON schema is `{ "schemaVersion": 1, "organizations": [{ "orgAlias": "...", "appId": "cli_...", "tenantKey": "...", "verificationToken": "...", "encryptKey": "..." }] }`. It accepts no approval code, connection ID, or business routing fields. Obtain the provider values from the matching organization's Feishu app and keep the file outside the repository. Both event values must be nonempty, non-placeholder, at most 512 UTF-8 bytes, and unique across organizations. Both are authentication factors, so each also requires at least 16 Unicode characters. Encrypt Key additionally authenticates signatures and derives the AES key. A 26-character provider value is accepted. This length check does not prove entropy; review the actual console value without exposing it before activation. Trada's separate internal token retains its 32-byte minimum. A configured path is read at process startup; rotation requires a controlled restart.

## Business contract

For each verified `approval_instance` event, the gateway calls `GET /internal/feishu/event-targets` on both Seal and Expenses with `x-trada-internal-token`. Each returns `{ "schemaVersion": 1, "targets": [{ "connectionId": "...", "appId": "...", "tenantKey": "...", "approvalCode": "...", "mode": "receive", "configRevision": "..." }] }`. Only the active canonical receiving version of a logical connection should be listed. Archived legacy versions stay on their existing public callbacks. The gateway selects exactly one matching `(appId, tenantKey, approvalCode)` target with `mode: "receive"`; zero or multiple matches return 422.

The gateway posts to `POST /internal/feishu/verified-events/:connectionId` with the internal token and this JSON envelope:

```ts
{
  schemaVersion: 1, orgAlias: string, business: 'seal' | 'expenses',
  appId: string, tenantKey: string, connectionId: string, configRevision: string,
  eventVersion: '1.0' | '2.0', eventId: string, eventType: 'approval_instance',
  approvalCode: string, instanceCode: string, idempotencyKey: string,
  event: Record<string, unknown>
}
```

`event` is the decrypted and verified provider event object, not the original wrapper. `idempotencyKey` is hex SHA-256 of `orgAlias + NUL + appId + NUL + eventId`. The receiver must recheck the current connection, canonical app and tenant, approval code, and `configRevision`; resolve `instanceCode` ownership against its durable records; and persist the event idempotently before answering HTTP 200 JSON `{ "durable": true, "eventId": "...", "idempotencyKey": "...", "configRevision": "..." }`. A stale revision should return non-200 (for example 409 `STALE_CONFIG_REVISION`); the gateway then returns 503, clears discovery, and lets Feishu retry. The in-memory ACK cache never replaces a durable inbox or cross-app instance ownership fence.

The ingress applies one 2500 ms deadline to discovery and the durable receipt together, leaving response margin within Feishu's three-second callback window. Receivers should commit a small inbox record and local ownership fence before ACK; slower provider reads and business processing run asynchronously from that durable record.

PassAuth mounts the raw router before `express.json`, at the local path `/api/passauth/integrations/feishu/events/:org`. The public path is `/trada/passauth/api/passauth/integrations/feishu/events/:org`: the checked-in Nginx `location /trada/passauth/api/passauth/` rewrites that prefix to `http://127.0.0.1:5176/api/passauth/`. This reuses the existing proxy location. URL challenges are answered after decryption and token validation without business discovery. Ordinary events require signed raw bytes, matching app and tenant, and a durable receiver ACK. On shutdown the host calls `stopAccepting()` before closing its listener.

This package does not create subscriptions, replay events, update OAuth, or retire legacy callbacks. The deployed public proxy and Feishu console state must be verified separately before activating a callback.
