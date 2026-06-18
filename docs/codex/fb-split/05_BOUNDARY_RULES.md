# Trada Split Boundary Rules

This document defines enforceable rules after the frontend/backend physical split.

---

## Directory Classification

```txt
frontend/apps/*          frontend application code
frontend/packages/ui     shared frontend UI package
backend/apps/*           backend API/server/runtime code
packages/contracts       pure DTO/schema/API contracts
packages/shared          pure cross-app utilities/types
docs                     documentation
scripts                  repo tooling
```

---

## Frontend Apps

Allowed imports:

```txt
@trada/ui
@trada/contracts
@trada/shared
relative imports within same frontend app
browser-safe libraries
```

Forbidden imports:

```txt
backend/*
../../backend/*
server/*
db/*
repository/*
.env*
Node-only runtime modules unless tooling-only
express
pg
drizzle
bcrypt
multer
node-cron
fs/path/crypto as runtime browser code
```

Allowed package dependencies:

```txt
react
react-dom
vite
@vitejs/*
@trada/ui
@trada/contracts
@trada/shared
browser-safe UI/data libraries
```

Forbidden runtime dependencies:

```txt
express
pg
drizzle-orm if only used server-side
bcrypt
multer
node-cron
server-only SDKs
```

---

## Backend Apps

Allowed imports:

```txt
@trada/contracts
@trada/shared
relative imports within same backend app
server/runtime libraries
```

Forbidden imports:

```txt
frontend/*
@trada/ui
React
React DOM
Vite-only modules
CSS files
frontend page/components
```

Forbidden package dependencies:

```txt
react
react-dom
vite
@vitejs/*
@trada/ui
frontend-only component libraries
```

---

## `frontend/packages/ui`

Allowed:

```txt
React
CSS
tokens
theme
motion
generic UI primitives
optional pure helpers from @trada/shared
```

Forbidden:

```txt
imports from frontend/apps/*
imports from backend/apps/*
business-specific Stoka/FormDesk/Platform logic
database/env/server code
API clients
```

---

## `packages/contracts`

Allowed:

```txt
TypeScript types
DTOs
Zod schemas or equivalent pure validation schemas
enum/constants for API contracts
```

Forbidden:

```txt
React
Express app/router
DB connection
server env loading
CSS
frontend app imports
backend app imports
```

---

## `packages/shared`

Allowed:

```txt
pure utility functions
cross-app pure types
safe constants
```

Forbidden:

```txt
React
Express
DB connection
server env loading
CSS
app-specific business persistence
```

---

## Boundary Guard Requirements

`scripts/check-boundaries.mjs` must run strict by default through:

```bash
npm run check:boundaries
```

which should execute:

```bash
node scripts/check-boundaries.mjs --strict
```

The guard must scan all tracked source files except generated/vendor folders.

Do not globally ignore every directory named `coverage`.
Generated coverage folders can be ignored:

```txt
/coverage/
frontend/apps/*/coverage/
frontend/packages/*/coverage/
backend/apps/*/coverage/
packages/*/coverage/
```

Business source directories named `coverage` must be scanned, for example:

```txt
backend/apps/stoka/server/modules/coverage/
```

---

## Package Manifest Checks

The boundary script should also check `package.json` dependencies.

If a frontend package contains backend-only dependencies, report violation.

If a backend package contains frontend-only dependencies, report violation.

If `frontend/packages/ui` imports app/backend code, report violation.

If `packages/contracts` or `packages/shared` import framework/runtime code, report violation.
