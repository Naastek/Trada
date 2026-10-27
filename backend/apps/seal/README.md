# Seal API

Seal owns contract sealing, OA approval proof archives, stamp/signature assets, audit logs, search indexes, uploaded files, generated PDFs, and Seal-local profiles.

Contract sources support PDF, Word, PNG, JPG, and JPEG. Image sources are decoded and normalized to a single A4 PDF page before the existing preview, layer, and archive pipeline runs. The original image remains stored as the source file, and one Feishu attachment still creates one Seal case.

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
- `PDFTOPPM_BIN`: optional `pdftoppm` path used to rasterize pre-seal previews.
  Imported original PDFs are never returned by the preview endpoint; only the
  200 DPI rasterized preview PDF is sent to the browser. Final archive rendering
  still uses the normalized source PDF rather than this preview copy. Existing
  lower-resolution previews are rebuilt atomically on first access; unusually
  large pages are downsampled to keep the longest raster edge within 4096 pixels.
  Preview v3 preserves exact physical page sizes, including PDF `UserUnit`,
  without deriving dimensions from rounded image pixels. It retains the existing
  MediaBox frame so saved Feishu layer ratios keep their meaning.
- `PLATFORM_AUTH_MODE`: Seal has no local-login fallback and supports only
  `required`.
- `PLATFORM_AUTH_VERIFY_URL`: required whenever auth mode is set explicitly;
  local development with both auth variables omitted defaults to the local
  PassAuth API at `http://127.0.0.1:5176`. Production must set both variables
  explicitly.
- `SEAL_FEISHU_CONNECTIONS_JSON`: optional JSON array with one enterprise
  self-built app per Feishu tenant for environment-based bootstrapping. Each item defines the approval code,
  OAuth callback, structured widget IDs, company-option to Seal-folder
  mappings, and company-by-stamp-option to logical Seal-asset mappings. Production
  requires strong values and HTTPS OAuth callbacks.
- `SEAL_FEISHU_CONFIG_ENCRYPTION_KEY`: strong server-only key used to encrypt
  App Secrets and Verification Tokens saved from the Seal administration UI.
Seal administrators select approval widgets, company folders, and the
per-company stamp matrix from the left-side `飞书集成` page. Ordinary users
bind each tenant through that tenant's Feishu OAuth page. Seal persists a
per-user, per-connection `bound` / `skipped` / `pending` decision so the first
login can require an explicit choice and a newly enabled connection naturally
becomes pending for every user. Administrator-managed Feishu-to-Trada links
remain available as a repair fallback. These mappings and choices remain in
Seal SQLite and are never copied into PassAuth. Administrators explicitly create each tenant connection there,
validate the Feishu app credentials, and maintain the approval code, callback,
field mapping and user mapping. Approval widgets, company options, and stamp
options are loaded from the current Feishu approval definition and are validated
again by the backend when saving; company labels are persisted from Feishu, and
arbitrary or removed widget or option IDs are rejected. App
Secrets and Verification Tokens are
encrypted at rest and are never returned by the API; leaving an existing
secret input blank preserves its current value.
Incomplete new-connection forms are auto-saved as per-admin server drafts every
10 seconds. Draft secrets use the same encrypted-at-rest treatment and are only
returned as configured flags; validating the matching connection consumes the
saved draft.

Public stamp image settings are also Seal-local. Cropping creates a new
immutable asset version, while `defaultRotation` is applied only when a new
stamp layer is placed. Existing case layers and archived PDFs keep their
previous explicit rotation and image version.

## PDF geometry

Export maps displayed layer coordinates back into each source page, including
0/90/180/270-degree page rotation and nonzero box origins. Feishu raster previews
use MediaBox; legacy manual/raw PDF previews use the visible CropBox intersection.
The exporter preserves those distinct coordinate contracts and the source page
boxes/content. A smaller CropBox can still hide content outside the final visible
page, even though the historical Feishu MediaBox preview includes that margin.
Normal stamps, signatures and dates rotate clockwise about their layer center;
consecutive stamps rotate the full image before clipping each fixed slice.
Image fitting matches the workbench's `object-fit: contain`. Archived PDFs remain
immutable; a renderer fix does not rewrite previously generated files.

## Isolated geometry acceptance fixture

From this package, run `NODE_ENV=development npx tsx server/scripts/pdfGeometryDemo.ts`.
The test-only API binds `127.0.0.1:18892`, uses a synthetic operator without login,
and stores only fake data in the repository's `.codex-local/seal-pdf-geometry-demo/`.
It never loads production credentials or contacts Feishu. Point a local Seal
frontend at it with `SEAL_DEV_SERVER_URL=http://127.0.0.1:18892`.
The inbox includes a mixed-page PDF with asymmetric stamp markers for checking
rotation, shape, linked resizing and archive output. Restarting preserves edits.
Stop the fixture before running the same command with `--reset` to remove its
isolated data. Start it again to recreate the examples.

## Feishu approval flow

1. Configure one connection for each Feishu tenant. The same Seal backend can
   receive all tenant callbacks at
   `/api/integrations/feishu/:connectionId/events`.
2. Do not configure an event encryption key for this HTTP callback. Seal
   validates the Feishu Verification Token. Startup preserves the existing
   Feishu subscriptions without modifying the provider configuration.
3. Add the exact OAuth callback URL from the connection to the Feishu app's
   security settings. A Seal user opens the stamp library and binds each
   tenant separately.
4. The approval form must contain structured controls for one company subject,
   one or more stamp types, the reason, and attachments. Use stable widget IDs
   and option IDs rather than display text.
   Use `stampMappings` for the company × stamp matrix so the same Feishu stamp
   option can resolve to different physical Seal assets for different companies.
5. When an `APPROVED` event arrives, Seal fetches the instance, maps the
   applicant through the tenant-specific identity link, and only then downloads
   attachments and creates one idempotent batch with one case per attachment.
   If the applicant is not bound, Seal does not download attachments or create
   an inbox case. It stores only the approval text and a failure notification
   keyed by the Feishu user ID. If that ID is bound later, the corresponding
   Trada user sees the historical text notification. Binding alone never imports
   old attachments; the user or an administrator must explicitly request retry.
6. Imported cases cannot replace attachments or change application data. The
   server accepts only stamp assets allowed by the flow and belonging to the
   mapped company folder. Normal repeated stamps and consecutive stamp groups
   are supported. Batch workbench state is exposed only to actors who can access
   every attachment. Saving changed layers reopens that item; completion records
   the exact layer revision. Only an all-completed batch can be claimed and
   published atomically, with one independently downloadable final PDF per
   attachment. The legacy single-case finalizer rejects every Feishu batch case.

Retryable import errors are attempted at most 10 times. The tenth failure is
persisted as terminal and is removed from the retry queue. The currently bound
user sees the failure in their inbox, while Seal administrators see terminal
failures across users. Failure ownership is resolved from the current Feishu-ID
binding, so an unbound notification follows that ID when it is bound later.
Each viewer acknowledges the alert independently. Hidden failures remain available
through the explicit failure-history view; revealing history does not queue imports.
`GET /api/feishu/import-failures?includeAcknowledged=true` includes those notices
within the same current-identity owner or administrator boundary.
`POST /api/feishu/import-failures/:id/retry` requires the notice's
`{ expectedUpdatedAt }`. An atomic claim records the previous error, attempts,
identity and batch snapshot in the audit log before opening a new bounded
10-attempt cycle. Stale requests return current state. A `202` queued/processing
response is not an import-success response. Retry reloads the current connection,
source APPROVED status, original approval definition/applicant, binding and stamp
mapping; changes during preparation abort publication. Existing imported, closed
or archived tasks cannot be duplicated or reopened by retry.

Imported task stamp choices remain restricted to the persisted approval allowlist
and company folder. Saving, completing and publishing an archive revalidate the
selected current, enabled asset versions; superseded or forged version IDs fail.
Historical tasks with a valid saved allowlist remain usable, while an empty or
unprovable company/allowlist fails closed. There is no company-wide fallback and
no requirement based solely on a company-wide asset list. For approvals whose
source stamp control is verified as multiselect, each attachment must contain
all selected electronic stamps before completion or archive. Repeating one stamp
does not satisfy a different selected stamp. Offline options do not participate,
and partially stamped attachments can still be saved.

The import stores a small approval-control and selected-option mapping proof in
the task summary. Task responses expose `requiredStampAssetIds` and
`stampRequirementStatus`. A single electronic stamp retains its existing behavior;
an older task with multiple allowed assets but no proof is `needs_review`.
The assigned user or a Seal administrator may explicitly call
`POST /api/cases/:id/verify-stamp-requirements` to read the current approved source
and definition and verify the original identity, company and exact existing stamp
set. Only proof and audit records are written for active attachments. No attachment
is downloaded, no task is reimported or reassigned, and no layers, files or archived
attachments are changed. Source or mapping differences leave the task unchanged.
Manual workflows retain their own permissions; historical archived PDFs are unchanged.

Inbox entry remains the existing flow: an approved Feishu event is matched to the
applicant's current binding, company and electronic stamp mappings, then each
attachment becomes one task item. Unbound or failed events retain their failure
notice; after correcting the binding/mapping, the user explicitly retries that
notice (including through the hidden-failure history view). Merely binding or
viewing history does not import a task.

The production entry point disables manual case creation. Only the current
user's unarchived and unclosed Feishu tasks appear in 收件箱 and may enter the workbench.
The assigned user or an active Seal administrator may close a whole inbox task,
including every attachment in its batch, by providing a reason. Closing removes the
task from 收件箱 while preserving original files, normalized/preview PDFs, placed
layers, attachment names, approval details, ownership and audit history. The reason,
closing time and actor are retained in the case summary. A batch whose every
attachment is completed at the current layer revision can instead be moved out of
收件箱 with the fixed reason `已完成，移出收件箱`.

`POST /api/cases/:id/close` accepts `{ reason }`; `POST /api/cases/:id/dismiss`
removes only a completed task. Both return `{ case, cases }`, where `cases` contains
all affected attachments in their original order. They require `case.delete_draft`
and `page.drafts`, plus ownership of every attachment or an active administrator.
All status, summary, index and audit writes occur in one SQLite transaction.
No file removal or historical rewrite occurs. Finalizing batches and mixed batches
containing an archived or closed attachment reject both operations. Closed tasks
cannot be edited, completed or archived.

Multi-attachment transfer also moves every active attachment in one transaction;
mixed historical batches containing archived or closed items reject transfer
rather than splitting access to the batch. Feishu inbox tasks cannot be permanently
deleted; manual drafts retain their separate delete behavior. Case responses expose
`feishuAttachmentIndex` and `feishuCompletionStatus` for imported batch items,
with completion derived from the current layer revision rather than stale flags.
`feishuBatchAttachmentCount` and `feishuBatchHasSplitOwners` describe the whole
batch without exposing another owner's files or identity when only part of the
batch is visible. Closed and archived PDF preview reads return the preserved
preview bytes without regenerating or editing the historical document.
Archived cases and other users' tasks remain protected.
Existing manual records and completed records remain read-only in 操作日志;
they are not migrated or deleted. Each operator can list and download only their
own archived records there, while Seal administrators retain global read access.
Public stamp-library maintenance and Feishu administration are restricted to the effective Seal `admin` role; PassAuth
platform administrators always receive that role. All other users use `operator`;
historical `viewer` values are read as `operator` without rewriting stored data.
Granting an individual page or management permission does not bypass the role boundary.
PassAuth can also activate or deactivate an ordinary Seal-local profile through the internal
status endpoint. Seal stores and audits that status change locally; platform administrators
remain effectively active and cannot be deactivated through this endpoint. This override does
not rewrite the stored Seal status, so removing platform-administrator access restores the local restriction.

Do not commit production env values, uploaded contracts, approval screenshots, archive PDFs, or local SQLite data.

## Validation

```bash
npm --workspace ./backend/apps/seal run test:run
npm --workspace ./backend/apps/seal run lint
npm --workspace ./backend/apps/seal run build
```

### Offline approval notices

Newly processed approvals containing only verified offline stamp options retain
`complete` queue status and create no Seal task or downloaded attachment. Their
structured `offline_only` outcome is committed atomically with the skip audit and
appears as a normal approval notice with the verified stamp names and offline
handling instructions. Existing completed events are not backfilled or requeued.
The notice uses the existing connection-scoped applicant binding and per-viewer
acknowledgement boundary; duplicate callbacks do not re-open acknowledged notices.
An unbound applicant is visible only to Seal administrators until bound. No grant
is created to deliver a notice. The Seal inbox refreshes notices on focus and once
per minute while visible, and shows a shared navigation count. This is an in-app
notification, not a Feishu DM or browser system notification. Read-only preview
cannot acknowledge or retry notices. An approval's human-facing serial number is
not inferred from its instance identifier.
