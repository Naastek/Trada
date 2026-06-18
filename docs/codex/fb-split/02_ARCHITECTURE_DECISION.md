# Trada Frontend / Backend Split — Architecture Decision

## BLUF

Use **frontend-centralized + app-separated packages**.

Recommended structure:

```txt
frontend/
  apps/
    platform/
    formdesk/
    stoka/
  packages/
    ui/

backend/
  apps/
    platform/
    formdesk/
    stoka/

packages/
  contracts/
  shared/
```

Do **not** create one giant frontend SPA. Each app remains an independently buildable package.

---

## Why App Packages Should Stay Separate

| Option | Decision | Reason |
|---|---:|---|
| One giant `frontend/src/apps/*` SPA | No | Dependency bloat, routing coupling, testing coupling, hard to add apps cleanly |
| Completely separate repos | No | Too much operational overhead at current scale |
| `frontend/apps/*` + `frontend/packages/ui` | Yes | Clean workspace, independent apps, shared UI, easy future app creation |

---

## Sharing Model

### Shared globally in `frontend/packages/ui`

Only business-agnostic UI primitives and layout primitives:

```txt
tokens
theme
motion
Button
IconButton
Field
SelectField
DateInput
Panel
Modal
Page
Stack
PageActions
RowActions
TableActions
AppSwitchMenu
ThemeChoiceGroup
EmptyState
ErrorState
LoadingState
```

### Stay in app packages

Business-specific components stay local:

```txt
frontend/apps/stoka/src/components/
  ShipmentMilestoneBar
  CoverageBadge
  InventoryRiskCell
  MatrixTable
  ImportFlow

frontend/apps/formdesk/src/components/
  DocumentPreview
  DraftWorkbench
  PDFPreview
  Signature / Stamp components

frontend/apps/platform/src/components/
  account / auth / module-management-specific components
```

Promote a component to `frontend/packages/ui` only when:

1. it is used by at least two apps,
2. it has no business rules,
3. it can be documented with stable props and states,
4. it does not import app code.

---

## Package Names

Target package names:

```txt
@trada/platform-web
@trada/formdesk-web
@trada/stoka-web

@trada/platform-api
@trada/formdesk-api
@trada/stoka-api

@trada/ui
@trada/contracts
@trada/shared
```

Package names can be adjusted only if current tooling requires it, but the web/api suffix distinction must remain clear.

---

## Dependency Direction

```txt
frontend/apps/* -> frontend/packages/ui
frontend/apps/* -> packages/contracts
frontend/apps/* -> packages/shared

backend/apps/* -> packages/contracts
backend/apps/* -> packages/shared

frontend/packages/ui -> React + CSS + optional pure shared utilities
packages/contracts -> pure schemas / DTOs / types
packages/shared -> pure cross-app logic
```

Forbidden:

```txt
frontend -> backend
frontend -> server/db/env/repository
backend -> frontend
backend -> @trada/ui
backend -> React / Vite / CSS modules
packages/ui -> frontend/apps/* or backend/apps/*
packages/shared -> React / Express / DB / env
packages/contracts -> React / Express / DB / env
```

---

## Runtime Model

Frontend and backend are separate deployable surfaces.

Development can use either:

1. `VITE_API_BASE_URL`, or
2. Vite dev proxy.

Do not leak server secrets into frontend env. Frontend env variables must use `VITE_` prefix and contain only public client-side configuration.

Backend may temporarily serve static frontend assets if the existing deployment relies on it, but that path must be explicit and configurable, for example:

```txt
FRONTEND_DIST_PATH=/absolute/path/to/frontend/apps/stoka/dist
```

No backend code should hardcode old paths like:

```txt
apps/stoka/dist
```

without a documented compatibility reason.

---

## What This Migration Must Not Do

- No UI redesign.
- No Design System implementation.
- No Claude Design export.
- No API behavior changes.
- No database schema changes.
- No auth/session behavior changes.
- No XLSX import/export behavior rewrites.
- No deletion of local data/env/private/generated files.
