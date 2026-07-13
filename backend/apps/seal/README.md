# Seal API

Seal owns contract sealing, OA approval proof archives, stamp/signature assets, audit logs, search indexes, uploaded files, generated PDFs, and Seal-local profiles.

## Local Run

```bash
npm --workspace ./backend/apps/seal run dev
```

- Default API: http://127.0.0.1:8792
- Frontend workspace: `frontend/apps/seal`

## Configuration

Use `.env.example` as a placeholder-only template:

- `PORT`: backend port, default `8792`
- `SQLITE_PATH`: SQLite path relative to this backend package unless absolute
- `SEAL_STORAGE_DIR`: local file archive directory
- `SEAL_SEED_DEMO_ASSETS`: defaults to `false` and accepts only the exact tokens `true` or `false`. Enabling it requires an explicit `NODE_ENV=development` or `NODE_ENV=test`; production, staging, missing environments, whitespace, and malformed values fail closed. Disabled startup never recreates a deliberately emptied stamp library.
- `LIBREOFFICE_BIN`: optional `soffice` path for Word-to-PDF conversion
- `PLATFORM_AUTH_MODE`: Seal has no local-login fallback and supports only
  `required`.
- `PLATFORM_AUTH_VERIFY_URL`: required whenever auth mode is set explicitly;
  local development with both auth variables omitted defaults to the local
  PassAuth API at `http://127.0.0.1:5176`. Production must set both variables
  explicitly.

Do not commit production env values, uploaded contracts, approval screenshots, archive PDFs, or local SQLite data.

## Validation

```bash
npm --workspace ./backend/apps/seal run test:run
npm --workspace ./backend/apps/seal run lint
npm --workspace ./backend/apps/seal run build
```
