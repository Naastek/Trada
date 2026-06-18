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
- `LIBREOFFICE_BIN`: optional `soffice` path for Word-to-PDF conversion

Do not commit production env values, uploaded contracts, approval screenshots, archive PDFs, or local SQLite data.

## Validation

```bash
npm --workspace ./backend/apps/seal run test:run
npm --workspace ./backend/apps/seal run lint
npm --workspace ./backend/apps/seal run build
```
