# Adding a New Trada App

Use this template for any future Trada module. Keep frontend and backend as separate workspace packages from the start.

## Create Frontend App

```txt
frontend/apps/<app-name>
```

Package name:

```txt
@trada/<app-name>-web
```

Allowed dependencies:

```txt
@trada/ui
@trada/contracts
@trada/shared
react
react-dom
vite
@vitejs/*
browser-safe UI/data libraries
```

Required files:

```txt
frontend/apps/<app-name>/package.json
frontend/apps/<app-name>/src/
frontend/apps/<app-name>/index.html
frontend/apps/<app-name>/vite.config.ts
frontend/apps/<app-name>/tsconfig.json
frontend/apps/<app-name>/.env.example
```

Frontend `.env.example` may contain only public `VITE_*` values.

## Create Backend App

```txt
backend/apps/<app-name>
```

Package name:

```txt
@trada/<app-name>-api
```

Allowed dependencies:

```txt
@trada/contracts
@trada/shared
server/runtime libraries
```

Required files:

```txt
backend/apps/<app-name>/package.json
backend/apps/<app-name>/server/
backend/apps/<app-name>/tests/
backend/apps/<app-name>/tsconfig.json
backend/apps/<app-name>/.env.example
```

Backend `.env.example` should contain server-only placeholders. Do not put backend secrets in frontend env files.

## Add Contracts

Prefer root shared contracts first:

```txt
packages/contracts
```

Create an app-specific contract package only if the contract becomes too large or independently versioned. Do not put Express routes, DB code, env loading, CSS, or React UI in contracts.

## UI Rules

Use shared primitives from:

```txt
frontend/packages/ui
```

Keep app-specific business components in:

```txt
frontend/apps/<app-name>/src/components
```

Promote to `frontend/packages/ui` only when a component is business-agnostic, has stable behavior, and is needed by at least two apps.

## Backend Rules

Keep app-specific business data, permissions, repositories, migrations, backups, logs, and service logic inside:

```txt
backend/apps/<app-name>
```

Do not persist app business permissions or app business data in Platform/auth.

## Required Scripts

Frontend package scripts:

```json
{
  "dev": "vite",
  "build": "npm --prefix ../../../packages/shared run build && tsc -b && vite build",
  "lint": "eslint .",
  "test:run": "vitest run --fileParallelism=false"
}
```

Backend package scripts:

```json
{
  "dev": "tsx watch server/index.ts",
  "build": "npm --prefix ../../../packages/shared run build && tsc -p tsconfig.json",
  "start": "node dist-server/server/index.js",
  "lint": "eslint .",
  "test:run": "vitest run --fileParallelism=false"
}
```

Adjust the commands only when the new app has a documented reason.

## Root Workspace Updates

The root workspace globs already include:

```json
[
  "frontend/apps/*",
  "frontend/packages/*",
  "backend/apps/*",
  "packages/*"
]
```

Add root scripts only if the new app needs first-class aggregate commands. Keep frontend and backend app commands separate.

## Boundary Guard Updates

Update `scripts/check-boundaries.mjs` only if the new app introduces new source roots or new forbidden dependency classes not covered by existing globs/rules.

Required validation:

```bash
npm install --package-lock-only --ignore-scripts
npm run check:boundaries
npm --workspace ./frontend/apps/<app-name> run build
npm --workspace ./backend/apps/<app-name> run build
npm --workspace ./frontend/apps/<app-name> run lint --if-present
npm --workspace ./backend/apps/<app-name> run lint --if-present
npm --workspace ./frontend/apps/<app-name> run test:run --if-present
npm --workspace ./backend/apps/<app-name> run test:run --if-present
git diff --check
```

## Do Not Do

- Do not add the new app to an existing frontend SPA.
- Do not place business components in `frontend/packages/ui` by default.
- Do not place app-specific permissions, data models, backup logic, env loading, or database code in `packages/shared`.
- Do not introduce root `/api/*` compatibility routes as the default API surface.
- Do not track `.env.production` or real deployment secrets.
