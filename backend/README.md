# Trada Backend Workspaces

Backend API packages live under:

```txt
backend/apps/platform
backend/apps/formdesk
backend/apps/stoka
```

Each backend app owns its runtime service, persistence access, operation logs, backups, and business permission checks. Shared contracts and pure helpers remain in root `packages/`.
