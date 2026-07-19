# FormDesk API

FormDesk API owns FormDesk server runtime, SQLite access, PDF rendering, module admin routes, bundled signing/stamp assets, and FormDesk business permission checks.

PassAuth platform administrators always receive the effective FormDesk `admin` role and full FormDesk permissions. Local profile roles and overrides remain authoritative only for ordinary accounts.

## Local Run

```bash
npm --workspace ./backend/apps/formdesk run dev
```

- Default API: http://127.0.0.1:8791
- Frontend workspace: `frontend/apps/formdesk`

## Configuration

Use `.env.example` as a placeholder-only template:

- `PORT`: backend port, default `8791`
- `SQLITE_PATH`: SQLite path relative to this backend package unless absolute
- `CHROME_BIN`: optional Chrome/Chromium path for PDF export

Do not commit real production env values or local SQLite data.

## Validation

```bash
npm --workspace ./backend/apps/formdesk run test:run
npm --workspace ./backend/apps/formdesk run lint
npm --workspace ./backend/apps/formdesk run build
```
