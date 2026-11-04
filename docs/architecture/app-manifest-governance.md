# App Manifest and Architecture Governance

## Decision

`trada/foundation/shared/src/app-manifest.json` is the single source of truth for a Trada application's technical key, frontend/backend ownership, source roots, public/API path, local port, PassAuth grantability and lifecycle metadata. Generation produces the shared runtime manifest and the `@trada/contracts/passauth` module-key DTO from that JSON, so runtime keys and wire-contract unions cannot drift into second hand-maintained lists; `@trada/shared/appManifest` validates and exposes the generated data.

| Decision test | Result |
| --- | --- |
| Long-lived adapters | Frontend and backend package ownership, source roots, routing and module-grant keys already vary for every App and are read by build, runtime and verification tooling. |
| Shared invariants | Every registered App owns exactly one frontend and backend workspace; technical keys and ports are unique; retiring Apps name an active successor. |
| Not shared | Business records, business permissions, Feishu Apps/secrets/tokens, uploads, database access, backup policies and business workflows remain in their owning App. |
| Deletion test | Without the manifest, paths, ports and grant keys return to independent hard-coded lists in topology, access checks and scanners. |
| Lifecycle | `active` and `retiring` are metadata. They do not alter routes, visibility, runtime availability or grantability unless a separately approved cutover changes those fields. |

## Current lifecycle

- `expenses` is active and owns current invoice-rule and reimbursement workflows.
- `calculator` is an active, profileless App that owns its saved profitability calculations in an isolated SQLite database; the current manifest declares `runtimeEnabled=true` and `grantable=true`.
- `buttercheck` is an active, profileless delivery-checking App; `runtimeEnabled=true` and `grantable=true`. Uploaded evidence and results are session-local memory only, with no database or archive.
- Fapiao was retired on 2026-07-25 and is no longer a manifest entry, workspace, technical key, grantable App or runtime route.
- A retired App may remain in historical records or fail-closed checkpoint validation, but it must not be reintroduced into the manifest to make archived data executable.

## Required agent workflow

Before creating, moving or retiring an App, an agent must:

1. For a new App, run `npm run scaffold:app -- ...` in dry-run mode, review the plan, and only then repeat it with `--write`. Do not hand-create an unregistered workspace.
2. Update the manifest and both workspace package manifests in the same change. The scaffold performs this as one verified operation and leaves new Apps `runtimeEnabled=false` and `grantable=false`.
3. Declare source roots precisely; do not use a broad root merely to quiet a scanner.
4. Run `npm run generate:app-manifest` after changing the JSON. This deterministic command refreshes the shared generated TypeScript/copied JSON, the contracts module-key DTO, and the emitted JavaScript/declarations consumed by both packages. The scaffold invokes it automatically.
5. Run `npm run verify:architecture` after generation and before handing off an architecture-sensitive change. Root `npm test` and `npm run build` execute this gate automatically; they intentionally fail on stale artifacts instead of silently rewriting source state.
6. Treat an unregistered App directory, missing manifest workspace, cross-App frontend/backend import, or shared-package test failure as a blocking failure.
7. Keep new cross-App seams limited to generic invariants. A similar protocol, vendor name or encryption primitive is not enough evidence to combine App business modules.
8. Treat runtime/App-switch/Nginx/systemd/deploy activation as a separate reviewed change. A successful scaffold or health response is not activation approval.
9. Before activation and on every release, verify maintenance, deployment and daily backups, retention validation, and recovery coverage for every runtime App and every new persistent resource. Follow [backup maintenance](../../docs/runbooks/backup-maintenance.md). Disabled scaffolds are exempt from runtime adapters; ephemeral Apps require an explicit declaration. The release coverage gate rejects missing adapters or host tool drift.

The automated gate dynamically discovers App roots from the manifest, rejects unregistered or missing directories, verifies declared package names and source roots, checks source and package boundaries, and compares tracked shared artifacts plus the generated PassAuth contract source with manifest-derived expectations. Its explicit backend-shared role scans `trada/foundation/backend-kit/src` and runtime, optional, peer, and development dependencies, rejecting every manifest-registered App package as well as frontend runtimes such as React, `@trada/ui`, Vite, and CSS. This prevents an App-owned permission, workflow, or Feishu implementation—or frontend code—from entering shared backend infrastructure unnoticed. It also compiles clean temporary shared and Contracts emits to prove the generated sources and consumers remain valid. Ignored `trada/foundation/contracts/dist` output belongs to the normal Contracts build and is not a prerequisite for fresh-checkout verification. The gate deliberately does not infer or alter operational lifecycle behavior.

`runtimeEnabled=true` is the only manifest flag that makes an App discoverable in the shared App switch and accepted by the login `next` allowlist. The switch label and link come from the manifest; human-facing description and ordering remain an explicit, exhaustive UI adapter so a newly enabled App cannot appear with guessed copy or accidental ordering. A scaffolded App stays absent because its default is `runtimeEnabled=false`.

## Extension policy

Use `trada/foundation/shared` only when at least two real consumers need the same stable, business-agnostic interface. A future App must add a manifest entry before it is included in root verification. Any exception must document its reason, owner and expiry; an anonymous permanent allowlist is not allowed.
