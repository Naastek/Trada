# Trada Split Report Templates

Use these templates during FB0-FB12.

---

# 1. Migration Report Template

File:

```txt
docs/architecture/frontend-backend-split/migration-report.md
```

Template:

```md
# Trada Frontend / Backend Split Migration Report

## Current Phase

FBx — phase name

## Summary

- What changed:
- Why:
- Scope:
- Not changed intentionally:

## Files Moved

| Source | Target | Method | Notes |
|---|---|---|---|

## Files Modified

| File | Reason | Risk |
|---|---|---|

## Package Changes

| Package | Old Name | New Name | Notes |
|---|---|---|---|

## Dependency Changes

| Package | Added | Removed | Reason |
|---|---|---|---|

## Validation Run

| Command | Result | Notes |
|---|---|---|

## Risks

| Risk | Severity | Mitigation |
|---|---:|---|

## Blockers

- None / list blockers

## Continue to Next Phase?

Yes / No

Reason:
```

---

# 2. Blocker Report Template

Create when a phase cannot safely continue:

```txt
docs/architecture/frontend-backend-split/blockers/FBx-blocker.md
```

Template:

```md
# FBx Blocker

## Phase

FBx — phase name

## What failed

## Command / Evidence

```bash
command here
```

Output summary:

```txt
output summary here
```

## Suspected Cause

- Code migration issue / environment issue / unknown

## Risk if Continuing

## Recommended Fix

## Can User Decide?

Yes / No

## Exact Question for User

```

---

# 3. Validation Report Template

File:

```txt
docs/architecture/frontend-backend-split/validation-report.md
```

Template:

```md
# Validation Report

## Environment

- Node:
- npm:
- OS:
- Clean install performed: yes/no

## Commands

| Command | Result | Notes |
|---|---|---|

## Failed Commands

| Command | Failure Type | Blocking? | Next Action |
|---|---|---:|---|

## Boundary Guard

- Strict mode: pass/fail
- Negative test performed: yes/no
- Notes:

## Build

- Web apps:
- API apps:
- UI package:
- Shared packages:

## Test

- Full test status:
- Focused test status:
- Hanging tests:
- Investigation file:

## Final Validation Status

PASS / FAIL / PASS WITH DOCUMENTED ENVIRONMENT RISK
```

---

# 4. Final Report Template

File:

```txt
docs/architecture/frontend-backend-split/final-report.md
```

Template:

```md
# Trada Frontend / Backend Split Final Report

## Final Status

COMPLETE / NOT COMPLETE

## Final Directory Tree

```txt
frontend/
backend/
packages/
```

## Workspace Packages

| Package | Path | Type |
|---|---|---|

## Dependency Boundary Summary

## Runtime Model

## Deployment Notes

## Old Path Cleanup

- Old tracked frontend source under apps/*: yes/no
- Old tracked backend source under apps/*: yes/no
- Tracked .env.production: yes/no

## Validation Results

| Command | Result | Notes |
|---|---|---|

## Known Risks

| Risk | Severity | Owner | Next Action |
|---|---:|---|---|

## Not Done Intentionally

## Next Recommended Phase
```

---

# 5. Future App Template

File:

```txt
docs/architecture/frontend-backend-split/future-app-template.md
```

Template:

```md
# Adding a New Trada App

## Create frontend app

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
React/Vite/browser libraries
```

## Create backend app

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

## Add contracts

Prefer root shared contracts first:

```txt
packages/contracts
```

Create app-specific contract package only if the contract becomes too large or independently versioned.

## UI rules

Use:

```txt
frontend/packages/ui
```

for shared primitives.

Keep app-specific business components in:

```txt
frontend/apps/<app-name>/src/components
```

until reused by at least two apps.

## Required scripts

Frontend:

```json
{
  "dev": "...",
  "build": "...",
  "lint": "...",
  "test:run": "..."
}
```

Backend:

```json
{
  "dev": "...",
  "build": "...",
  "start": "...",
  "lint": "...",
  "test:run": "..."
}
```

## Required validation

```bash
npm run check:boundaries
npm --workspace ./frontend/apps/<app-name> run build
npm --workspace ./backend/apps/<app-name> run build
```
```
