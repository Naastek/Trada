# Trada Frontend Workspaces

Frontend application packages live under:

```txt
frontend/apps/platform
frontend/apps/formdesk
frontend/apps/stoka
frontend/apps/seal
frontend/apps/expenses
frontend/apps/richer
frontend/apps/calculator
frontend/apps/folio
frontend/apps/buttercheck
frontend/apps/label
```

Shared frontend UI lives under:

```txt
trada/design-system
```

Each frontend app owns its routes, business pages, browser-side API adapter, and app-specific styles. Shared business-agnostic shell, layout, table, form, state, modal, session, design-token, and motion primitives live in `trada/design-system`.

The ten application workspaces above are the active frontend set declared by `trada/foundation/shared/src/app-manifest.json`. Fapiao is retired and must not be recreated as a frontend workspace or route.

Run all frontend builds, lint checks, or tests from the repository root with:

```bash
npm run build:web:apps
npm run lint:web
npm run test:web
```

For one app, use its workspace scripts, for example:

```bash
npm --workspace ./frontend/apps/seal run test:run
```
