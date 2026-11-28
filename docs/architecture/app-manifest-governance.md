# App Manifest and Architecture Governance

## Decision

`trada/foundation/shared/src/app-manifest.json` is the single source of truth for each Trada application's technical key, frontend/backend ownership, source roots, public/API path, local port, PassAuth grantability, and lifecycle metadata. Running `npm run generate:app-manifest` generates the shared runtime manifest and `@trada/contracts/passauth` module-key DTO from this JSON; `@trada/shared/appManifest` validates and exposes the generated data.

| Aspect | Rule |
| --- | --- |
| Shared invariants | Every registered App owns one frontend and one backend workspace; technical keys and ports are unique; retiring Apps name an active successor. |
| Not shared | Business records, business permissions, Feishu Apps/secrets/tokens, uploads, database access, backup policies, and business workflows remain in their owning App. |
| Lifecycle | `active` and `retiring` are metadata; route, visibility, runtime availability, and grantability changes happen via explicit manifest updates. |

## Current lifecycle notes

- `expenses` is active and owns invoice-rule and reimbursement workflows.
- `calculator` is active with an isolated SQLite database (`runtimeEnabled=true`, `grantable=true`).
- `buttercheck` is active and session-local only, with no database or persistent archive (`runtimeEnabled=true`, `grantable=true`).
- Retired Apps are not reintroduced into the manifest.

## Required workflow

When creating, moving, or retiring an App:

1. Register its frontend and backend workspaces in `app-manifest.json` in the same change. Keep new Apps `runtimeEnabled=false` and `grantable=false` until ready for activation.
2. Declare precise source roots and update both workspace `package.json` files in the same change.
3. Run `npm run generate:app-manifest` after changing the JSON to refresh generated TypeScript, copied JSON, contracts DTO, and emitted declarations.
4. Run `npm run check:architecture` to verify manifest consistency, directory/package boundaries, and backend-kit isolation (rejecting App packages and frontend runtimes inside `trada/foundation/backend-kit`).
5. Treat runtime, App-switch, Nginx, systemd, and deploy activation as a separate reviewed change.
6. Before activation and on every release, verify maintenance, deployment/daily backups, retention validation, and recovery coverage for every runtime App and new persistent resource (see [backup maintenance](../runbooks/backup-maintenance.md)).

`runtimeEnabled=true` controls whether an App appears in the shared App switch and the login `next` allowlist. Switch labels and links come from the manifest; human-facing descriptions and ordering remain in the explicit UI adapter.

## Extension policy

Use `trada/foundation/shared` only when at least two real consumers share the same stable, business-agnostic interface. Any boundary exception must document its reason, owner, and expiry.
