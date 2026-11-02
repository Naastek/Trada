# FormDesk API

FormDesk API owns FormDesk server runtime, SQLite access, PDF rendering, module admin routes, bundled signing/stamp assets, and FormDesk business permission checks.

PassAuth platform administrators always receive the effective FormDesk `admin` role and full FormDesk permissions. Local profile roles and overrides remain authoritative only for ordinary accounts.

Customers use Folio counterparty entities (FE), with the counterparty purpose and customer role; upstream companies use supplier-tagged counterparty entities. Groups (FG) are not new FormDesk customer choices. Common records are created and edited in Folio, then explicitly selected in FormDesk while retaining local source IDs. Existing group bindings remain visible for identity review; they are not automatically rebound. Customer defaults, warehouse customer assignment, product settings, contracts, signing assets and customer permissions remain FormDesk business data. Historical frozen export evidence remains readable. See [entity selection](../../../docs/product/master-data-center/FORMDESK_ENTITY_SELECTION.md).

Personal display preferences are stored per FormDesk user for customers, subjects, upstream companies, products, contracts and warehouses. Hidden local or Folio identities affect only selection and presentation; they never grant record access. Existing product favourites remain independent.

Administrators with `formdesk.customerAssignments.manage` can list eligible users and their preference options through `GET /api/master-data-preferences/users` and `GET /api/master-data-preferences/users/:id`. `PUT /api/master-data-preferences/batch` validates every target's accessible records and applies preference changes and audit entries in one transaction.

`X-FormDesk-Preview-User` enables a read-only FormDesk view for an eligible target user while preserving the authenticated administrator and session. Each request revalidates permission and target eligibility. Writes are rejected; the document-resolution calculation is the sole POST exception. Folio catalog access uses the real administrator's verified authorization and applies the target's FormDesk filtering rules. Preview responses are not cached.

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
- `FORMDESK_EVIDENCE_DEDUPLICATION_ENABLED`: explicitly `true`/`1` to deduplicate images in newly created PDF export evidence. Defaults to `false`; `false`/`0` disables new-format writes. Other nonempty values fail startup.

Do not commit real production env values or local SQLite data.

### Export evidence storage and rollback

Startup adds version fields and image asset/reference tables to the existing FormDesk SQLite database. This is an additive schema change even when the new-write switch is off. It does not rewrite old JSON, regenerate PDFs, migrate historical images, run `VACUUM`, or delete evidence/assets. Existing rows remain format 0; both formats are readable regardless of the switch.

Format 1 stores exact image data URLs once per digest in this same database. Only image-bearing rendering fields (`signatureLayers` and `resolved`) are encoded; draft and Folio access metadata remain available for authorization. Every read, including a competing export's idempotent retry, checks the actor, request fingerprint and current Folio access before loading rendering data or images. New evidence rechecks access after asynchronous rendering, then commits assets, evidence and links in one transaction. Malformed references, unsupported formats, missing images and integrity mismatches reject the export. There is no public image-by-digest endpoint.

The API response, export identity, frozen Folio revisions, filenames, and raw PDF byte-length/SHA evidence retain their existing meaning. Image deduplication does not normalize PDF metadata or relax raw-byte conflicts. A later re-render with different PDF bytes still conflicts even if it looks identical.

Continue using the existing online SQLite backup operation: it includes evidence, assets, references and PDF file evidence in one consistent snapshot. Do not copy a live SQLite main file alone or move the image table into a separate store. Restore checks must cover both storage formats, their assets/references, `integrity_check`, `foreign_key_check`, and preserved raw PDF file records.

After the first format 1 write, rollback must retain a version supporting both formats. Turning the switch off stops new format 1 writes and preserves reading existing ones; an older JSON-only binary is no longer a valid rollback target. Historical conversion, physical compaction and backup content-sharing/garbage collection are separate operations and are not implemented by this switch. Default-off delivery alone does not reduce production storage.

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
