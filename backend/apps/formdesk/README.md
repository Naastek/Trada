# FormDesk API

FormDesk API owns FormDesk server runtime, SQLite access, PDF rendering, module admin routes, bundled signing/stamp assets, and FormDesk business permission checks.

PassAuth platform administrators always receive the effective FormDesk `admin` role and full FormDesk permissions. Local profile roles and overrides remain authoritative only for ordinary accounts.

Customers, subjects, upstream companies, products and warehouses are Folio-managed common records. FormDesk creates them through a local modal that writes Folio records, then registers the consumer binding and preserves the local source ID for existing business references. Customer default subjects, product alias/unit/contract requirement, warehouse customer assignment, contracts, signing assets and customer permissions remain FormDesk business data. Product visibility assignments are retired: product favourites are stored per FormDesk user and never restrict another user's selectable products.

Personal display preferences are stored per FormDesk user for customers, subjects, upstream companies, products, contracts and warehouses. Hidden local or Folio identities affect only selection and presentation; they never grant record access. Existing product favourites remain independent.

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

### Multi-vehicle acceptance artifacts

The reproducible acceptance generator covers two 5-vehicle groups, two 4-vehicle groups, two
3-vehicle groups, two 2-vehicle groups, and two single-vehicle regression groups. Every vehicle
uses distinct synthetic loading quantities, delivery quantities, driver details, vehicle details,
destination, and receiving warehouse. It creates one pickup PDF plus one delivery PDF per vehicle,
then verifies the text in every generated PDF with `pdftotext`.

Install Poppler first if `pdftotext` is not already available (`brew install poppler` on macOS,
or `sudo apt-get install poppler-utils` on Ubuntu/Debian). The generator checks this prerequisite
before creating the output directory.

```bash
npm --workspace ./backend/apps/formdesk run acceptance:multi-vehicle -- \
  --output /absolute/path/to/a-new-output-directory
```

The output directory must not already exist. Generated PDFs and manifests are acceptance artifacts;
do not commit them to the repository.
