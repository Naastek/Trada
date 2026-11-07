# FormDesk API

FormDesk API owns FormDesk server runtime, SQLite access, PDF rendering, module admin routes, bundled signing/stamp assets, and FormDesk business permission checks.

PassAuth platform administrators always receive the effective FormDesk `admin` role and full FormDesk permissions. Local profile roles and overrides remain authoritative only for ordinary accounts.

Customers use Folio counterparty entities (FE), with the counterparty purpose and customer role; upstream companies use supplier-tagged counterparty entities. Groups (FG) are not new FormDesk customer choices. Folio primary synchronization automatically receives eligible customers, suppliers, own entities, products/SKUs and locations into FormDesk, including previously missed records. No manual creation or activation is required. Stable mappings are reused; names never merge identities. Existing group bindings and historical references remain unchanged. Customer defaults, warehouse customer assignment, product settings, contracts, signing assets and customer permissions remain FormDesk business data. Automatic intake uses a service identity and grants no user permissions. See [entity selection](../../../docs/product/master-data-center/FORMDESK_ENTITY_SELECTION.md).

`POST /internal/folio/ensure/:resource` requires the independent Folio service token and accepts only `{folioRecordId,recordVersion}`. FormDesk reads the current Folio catalog, validates availability/purpose/roles/version, stages a local identity, registers it through Folio's verified readback, then activates it. A pending or ambiguous identity fails rather than reporting completion. Retries and concurrent requests reuse the same stable identity. Existing explicit association endpoints remain for legacy records whose identity needs human confirmation, not routine new-data intake.

New shared locations are stored in the additive `folio_shared_warehouses` table with an optional customer assignment, leaving legacy warehouse rows and foreign keys untouched. Unassigned locations appear to administrators; ordinary users still need their existing customer scope. Assigning a service customer is a business setting, not master-data activation. Background bootstrap refresh updates available data on focus and while visible without replacing the draft.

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

After the first format 1 write, rollback must retain a version supporting both formats. Turning the switch off stops new format 1 writes and preserves reading existing ones; an older JSON-only binary is no longer a valid rollback target. Historical conversion uses the separate explicit maintenance tool below. Physical compaction and backup content-sharing/garbage collection remain separate operations. Default-off delivery alone does not reduce production storage.

### Explicit historical evidence backfill (operator-only)

`server/maintenance/documentEvidenceBackfillCli.ts` converts existing format 0 export evidence to the same format 1 contract. It does not change the default-off setting, initialize/migrate a database, regenerate PDFs, change evidence IDs, delete records, run `VACUUM`, or contact any service. Deploy a dual-format reader before using it; retain that reader for rollback after conversion. This is a local database maintenance entry point, not an HTTP or ordinary-user feature.

Run from the repository root with a **canonical absolute path** to the actual FormDesk SQLite file (no symlinks or environment-variable fallback):

```bash
node --import tsx backend/apps/formdesk/server/maintenance/documentEvidenceBackfillCli.ts \
  --database /absolute/private-path/formdesk.sqlite
```

The default is read-only. Its JSON report contains counts, the database path/inode identity (`databaseId`), a full database-content/schema digest (`snapshotSha256`), decoded-evidence and protected-field digests, image byte statistics, and SQLite page/file statistics. It emits no evidence contents or image data. Every existing format 1 row and image asset is validated, including the complete decoded-evidence digest. Unsupported schema or damaged evidence fails closed.

Only after reviewing that report and obtaining authorization for the actual database, use its exact current values:

```bash
node --import tsx backend/apps/formdesk/server/maintenance/documentEvidenceBackfillCli.ts \
  --database /absolute/private-path/formdesk.sqlite --apply \
  --expect-database-id '<databaseId from dry-run>' \
  --expect-snapshot '<snapshotSha256 from dry-run>' \
  --expect-total '<totalEvidence from dry-run>' \
  --expect-legacy '<legacyEvidence from dry-run>' \
  --backup-directory /absolute/private-path/new-backfill-backup
```

The backup directory must not exist; its parent must already exist without a symlink alias. The tool exclusively creates a private `0700` directory and `0600` `before.sqlite`, uses SQLite's online backup API, reopens the backup, and validates integrity, foreign keys, full content digest and all decoded evidence before any source write. An existing target or symlink is rejected. Failed attempts retain their backup/evidence; use a new directory for a deliberate retry, never overwrite the retained copy.

The source is rechecked under `BEGIN IMMEDIATE` after backup. Any concurrent database change invalidates the dry-run expectations and aborts; schedule a quiet maintenance window so ordinary writes do not repeatedly invalidate the plan. Conversion is one transaction: every original object must deep-equal the normal reader's decoded result and retain its full evidence digest. Existing format 1 rows remain untouched; unrelated tables, raw draft/Folio/label JSON and frozen PDF file evidence must retain their exact stored values. Any conflict, invalid image, unexpected field change or failed round trip rolls back the entire batch. A fresh dry-run after success reports zero legacy rows; reapplying those current expectations is a no-op with another verified backup.

`storage.reusableBytes` reports free SQLite pages available for future reuse. `mainFileBytes` and `walFileBytes` report physical files; conversion does **not** promise a physically smaller database file. Checkpoint/compaction and the future-write switch require separate decisions. Do not discard the pre-backfill backup or use an old format-0-only binary for rollback.

The compiled operator entry point is `dist-server/server/maintenance/documentEvidenceBackfillCli.js` within the FormDesk backend package; invoke it with `node` and the same flags. Local regression coverage:

```bash
npm --workspace ./backend/apps/formdesk run test:prepared -- \
  server/maintenance/documentEvidenceBackfill.test.ts \
  server/documentEvidenceStorage.test.ts server/documentEvidenceCodec.test.ts
```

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

## 个人偏好与共同目录

具备 FormDesk 访问资格的用户均可读取客户、我方主体、上游主体、产品和仓库的共同目录；个人隐藏只整理本人的目录和新建选单，不修改归档状态。共同目录使用独立的 `listSharedCatalog`，合同、文书解析、签章、历史证据和写入仍走原业务权限及客户范围。仓库目录不向无相应业务范围的用户返回 FormDesk 服务客户关联。

账号页及制单台的“个人偏好”提供用户×客户的提货、送货默认抬头。未配置或明确留空均须本人手选；隐藏、归档或失效的默认不会静默替换。保存偏好不重写当前草稿、历史单据或导出证据。切换客户替换现有抬头前提示确认，同一客户的原文识别保留已编辑抬头。

启动仅新增 `user_customer_header_preferences` 表，不回填所有用户、不修改已有隐藏项。旧共享默认无法确定每人的意愿，因此保留旧值供既有业务范围兼容读取，不再作为新单的动态默认；每位用户需自行保存个人默认。旧列及兼容代码的退役条件：原业务访问判断不再依赖共享默认，并通过历史访问回归后，再另行执行删列迁移。客户关联继续保护合同及业务操作，不自动转成个人隐藏清单。发布沿用 FormDesk 的 SQLite 在线备份及既有回退流程。
