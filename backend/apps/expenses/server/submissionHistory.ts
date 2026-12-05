import { createHash, randomUUID } from 'node:crypto'
import { lstat, mkdir, readFile, rmdir, writeFile } from 'node:fs/promises'
import { basename, resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import { PDFDocument, rgb } from 'pdf-lib'
import sharp from 'sharp'
import type { ExpensesActor } from './auth.js'
import { buildExpenseWorkbook, buildFeishuExpensePdf, exportRows, isPathInside, isPdfMergeableMediaType, planExpensePdfPagination, reimbursementDate, removeStoredBatchFiles } from './expensesFields.js'
import { errorText, type FeishuApi } from './feishuApi.js'
import { buildFeishuApprovalFormPdf } from './feishuApprovalPdf.js'
import { text } from './feishuDefinitionModel.js'
import type { CredentialScope } from './feishuCredentialVersions.js'
import { returnedTaskSnapshot } from './feishuFormHelpers.js'
import type { FeishuConnection, InboxRow, SubmissionFileRow, SubmissionRow } from './feishuTypes.js'
import { HttpError } from './httpError.js'
import { applyPrintViewerPreferences, assemblePdfSegmentsLossless, buildLosslessPdfSegment, computeA4FitLayout, countPdfPagesLossless, embedSubsettedAnnotationFont, isNormalizedA4PdfBuffer, normalizeLegacyPdfBufferToA4 } from './pdfLosslessMerge.js'
import { capturePdfSourceBaseline, inMemoryPlaceholderBaselines } from './pdfMergeFinalGate.js'
import { loadPdfFontBundle, sanitizePdfText } from './pdfTextUtils.js'
import type { AuditActor, BatchAttachmentForExport, BatchItemForExport, PdfExportSettings, Repository } from './repository.js'
import { convertXlsxToPdf, validateXlsxWorkbookForPdf, XlsxConversionError } from './xlsxToPdf.js'

export const MAX_ARCHIVED_SUBMISSION_COUNT = 6

const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
const MERGED_PDF_ARCHIVE_VERSION_PREFIX = 'archived-v2-a4-'

export interface HistoryInvoiceSummary {
  id: string
  filename: string
  category: string | null
  invoiceDate: string | null
  invoiceType: string
  amountCents: number | null
  taxAmountCents: number | null
  note: string
  mediaType: string
}

export interface HistorySummaryAttachmentEntry {
  id: string
  batchItemId: string | null
  filename: string
  kind: string
  mediaType: string
  sizeBytes: number
}

export interface SubmissionArchiveSummary {
  version: 1
  invoices: HistoryInvoiceSummary[]
  attachments: HistorySummaryAttachmentEntry[]
}

export interface HistoryFileEntry {
  id: string
  category: 'approval_form' | 'artifact' | 'invoice' | 'attachment'
  role?: 'merged_pdf' | 'workbook_xlsx' | 'approval_form'
  batchItemId: string | null
  filename: string
  mediaType: string
  sizeBytes: number
  printable: boolean
  available: boolean
  alreadyInMergedPdf?: boolean
  standaloneReason?: string
  downloadPath: string
  previewPath?: string
}

export interface HistorySubmissionSummary {
  id: string
  connectionId: string
  connectionName: string
  batchId: string
  batchTitle: string
  submittedBy: { authUserId: string; displayName: string; username: string }
  isOwn: boolean
  status: 'pending' | 'returned' | 'approved' | 'rejected' | 'canceled'
  archiveStatus: 'retained' | 'pruned'
  serialNumber?: string
  returnReason?: string
  canRevise?: boolean
  totalAmountCents: number | null
  invoiceCount: number | null
  submittedAt: string
  statusUpdatedAt: string
  detailPrunedAt?: string
}

export interface HistorySubmissionDetail {
  submission: HistorySubmissionSummary
  printableFiles: HistoryFileEntry[]
  standaloneFiles: HistoryFileEntry[]
  invoiceFiles: HistoryFileEntry[]
  invoices: HistoryInvoiceSummary[]
  printWarnings: string[]
}

export interface HistoryHost {
  db: DatabaseSync
  repository: Repository
  api: FeishuApi
  storageDir: string
  pdfFontPath: string
  readPdfFile?: (path: string) => Promise<Buffer>
  now: () => Date
  submittedReader: (submission: SubmissionRow, requireOriginalWorkflow?: boolean) => { scope: CredentialScope; connection: FeishuConnection }
  verifyInstanceOwnership?: (scope: CredentialScope, instance: Record<string, unknown>) => boolean
  identity?: (authUserId: string, connectionId: string) => { feishuUserId: string } | null
}

class ApprovalOwnershipError extends HttpError {
  constructor(message = '未能核验飞书审批单的归属与实例绑定证据') {
    super(409, message)
    this.name = 'ApprovalOwnershipError'
  }
}

interface HistoryQueryRow extends InboxRow {
  archive_summary_json: string
}

export function buildArchiveSummaryFromDetail(detail: {
  items: BatchItemForExport[]
  attachments?: BatchAttachmentForExport[]
}): SubmissionArchiveSummary {
  const invoices: HistoryInvoiceSummary[] = exportRows(detail.items)
    .filter((item) => item.classification_status !== 'deleting')
    .map((item) => ({
      id: item.id,
      filename: item.original_filename,
      category: item.classification_category,
      invoiceDate: item.invoice_date ?? null,
      invoiceType: item.invoice_type,
      amountCents: item.amount_cents,
      taxAmountCents: item.tax_amount_cents,
      note: item.note ?? '',
      mediaType: item.media_type,
    }))
  const attachments: HistorySummaryAttachmentEntry[] = (detail.attachments ?? [])
    .filter((attachment) => attachment.status === 'active')
    .map((attachment) => ({
      id: attachment.id,
      batchItemId: attachment.batch_item_id ?? null,
      filename: attachment.original_filename,
      kind: attachment.kind,
      mediaType: attachment.media_type,
      sizeBytes: attachment.stored_size_bytes,
    }))
  return { version: 1, invoices, attachments }
}

function parseArchiveSummary(raw: string | undefined): SubmissionArchiveSummary | null {
  if (!raw || !raw.trim()) return null
  try {
    const parsed = JSON.parse(raw) as Partial<SubmissionArchiveSummary>
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.invoices) || !Array.isArray(parsed.attachments)) {
      return null
    }
    return { version: 1, invoices: parsed.invoices, attachments: parsed.attachments }
  } catch {
    return null
  }
}

function mapSubmissionStatus(eventStatusRaw: string | null, returnTaskId: string): HistorySubmissionSummary['status'] {
  const eventStatus = text(eventStatusRaw).toUpperCase()
  const isReturned = eventStatus === 'PENDING' && Boolean(returnTaskId)
  if (eventStatus === 'APPROVED') return 'approved'
  if (eventStatus === 'REJECTED') return 'rejected'
  if (eventStatus === 'CANCELED' || eventStatus === 'DELETED') return 'canceled'
  if (isReturned) return 'returned'
  return 'pending'
}

export class SubmissionHistoryService {
  private readonly activeReadLocks = new Map<string, number>()
  private readonly xlsxProbeCache = new Map<string, { printable: boolean; reason?: string }>()
  private pruneChain: Promise<void> = Promise.resolve()

  constructor(private readonly host: HistoryHost) {}

  private acquireReadLock(submissionId: string) {
    this.activeReadLocks.set(submissionId, (this.activeReadLocks.get(submissionId) ?? 0) + 1)
  }

  private releaseReadLock(submissionId: string) {
    const next = (this.activeReadLocks.get(submissionId) ?? 0) - 1
    if (next <= 0) this.activeReadLocks.delete(submissionId)
    else this.activeReadLocks.set(submissionId, next)
  }

  private isReadLocked(submissionId: string) {
    return (this.activeReadLocks.get(submissionId) ?? 0) > 0
  }

  private readFileImpl() {
    return this.host.readPdfFile ?? readFile
  }

  private hasRepositoryHistorySupport() {
    const repo = this.host.repository as Partial<Repository>
    return (
      typeof repo.getHistoryBatchExportDetail === 'function' &&
      typeof repo.beginSubmissionArchiveBatchPrune === 'function' &&
      typeof repo.finishSubmissionArchiveBatchPrune === 'function' &&
      typeof repo.listPruningBatchCleanupTargets === 'function'
    )
  }

  private queryRows(whereSql: string, params: Array<string | number>): HistoryQueryRow[] {
    return this.host.db.prepare(`
      select s.id,
        coalesce(nullif(r.batch_id,''),s.batch_id) as batch_id,
        s.owner_auth_user_id,s.actor_username,s.actor_display_name,
        coalesce(nullif(r.batch_title,''),s.batch_title) as batch_title,
        case when r.id is not null then r.total_amount_cents else s.total_amount_cents end as total_amount_cents,
        case when r.id is not null then r.invoice_count else s.invoice_count end as invoice_count,
        s.connection_id,s.connection_name,s.feishu_user_id,s.serial_number,s.return_task_id,s.return_reason,
        s.detail_pruned_at,coalesce(s.archive_summary_json,'') as archive_summary_json,
        coalesce(nullif(r.submitted_at,''),s.updated_at) as submitted_at,
        e.event_status,e.updated_at as event_updated_at
      from expenses_feishu_submissions s
      left join expenses_feishu_revisions r on r.id=(
        select latest.id from expenses_feishu_revisions latest
        where latest.source_submission_id=s.id and latest.status='submitted'
        order by latest.submitted_at desc,latest.updated_at desc,latest.id desc limit 1
      )
      left join (
        select connection_id,instance_code,event_status,updated_at from expenses_feishu_events_v2
        union all
        select 'primary' as connection_id,legacy.instance_code,legacy.event_status,legacy.updated_at
        from expenses_feishu_events legacy
        where not exists (
          select 1 from expenses_feishu_events_v2 current
          where current.connection_id='primary' and current.instance_code=legacy.instance_code
        )
      ) e on e.connection_id=s.connection_id and e.instance_code=s.instance_code
      where s.status='submitted' and s.instance_code<>'' ${whereSql}
      order by coalesce(nullif(r.submitted_at,''),s.updated_at) desc, s.created_at desc, s.id desc
    `).all(...params) as unknown as HistoryQueryRow[]
  }

  private resolveCurrentIdentity(authUserId: string, connectionId: string): { feishuUserId: string } | null {
    if (this.host.identity) return this.host.identity(authUserId, connectionId)
    const row = this.host.db
      .prepare('select feishu_user_id from expenses_feishu_identity_links where connection_id = ? and auth_user_id = ?')
      .get(connectionId, authUserId) as { feishu_user_id: string } | undefined
    return row ? { feishuUserId: row.feishu_user_id } : null
  }

  private toSummary(row: HistoryQueryRow, actor: ExpensesActor): HistorySubmissionSummary {
    const batchStillPresent =
      !row.detail_pruned_at &&
      Boolean(
        this.host.db
          .prepare("select 1 from expenses_batches where id = ? and status <> 'pruning' limit 1")
          .get(row.batch_id),
      )
    const archiveStatus: 'retained' | 'pruned' = !row.detail_pruned_at && batchStillPresent ? 'retained' : 'pruned'
    const status = mapSubmissionStatus(row.event_status, row.return_task_id)
    const isOwn = row.owner_auth_user_id === actor.authUserId
    const currentIdentity = isOwn && status === 'returned' ? this.resolveCurrentIdentity(actor.authUserId, row.connection_id) : null
    const summaryData = parseArchiveSummary(row.archive_summary_json)
    const needsBatchFallback = (row.invoice_count === 0 || row.total_amount_cents === 0 || !row.batch_title)
      && batchStillPresent
      && typeof (this.host.repository as Partial<Repository>).getHistoryBatchExportDetail === 'function'
    const fallbackDetail = needsBatchFallback
      ? this.host.repository.getHistoryBatchExportDetail(row.batch_id)
      : undefined
    const recoveredInvoices = summaryData?.invoices.length
      ? summaryData.invoices
      : fallbackDetail
        ? buildArchiveSummaryFromDetail(fallbackDetail).invoices
        : null

    let invoiceCount: number | null
    let totalAmountCents: number | null
    if (row.invoice_count > 0) {
      invoiceCount = row.invoice_count
      if (row.total_amount_cents > 0) {
        totalAmountCents = row.total_amount_cents
      } else if (recoveredInvoices && recoveredInvoices.length > 0 && recoveredInvoices.every((inv) => inv.amountCents !== null && Number.isFinite(inv.amountCents))) {
        totalAmountCents = recoveredInvoices.reduce((sum, inv) => sum + inv.amountCents!, 0)
      } else {
        totalAmountCents = null
      }
    } else if (recoveredInvoices && recoveredInvoices.length > 0) {
      invoiceCount = recoveredInvoices.length
      if (row.total_amount_cents > 0) {
        totalAmountCents = row.total_amount_cents
      } else if (recoveredInvoices.every((inv) => inv.amountCents !== null && Number.isFinite(inv.amountCents))) {
        totalAmountCents = recoveredInvoices.reduce((sum, inv) => sum + inv.amountCents!, 0)
      } else {
        totalAmountCents = null
      }
    } else {
      invoiceCount = null
      totalAmountCents = null
    }

    return {
      id: row.id,
      connectionId: row.connection_id,
      connectionName: row.connection_name,
      batchId: row.batch_id,
      batchTitle: row.batch_title || fallbackDetail?.batch.title || '报销申请',
      submittedBy: {
        authUserId: row.owner_auth_user_id,
        displayName: row.actor_display_name || row.actor_username || '未知用户',
        username: row.actor_username,
      },
      isOwn,
      status,
      archiveStatus,
      ...(row.serial_number ? { serialNumber: row.serial_number } : {}),
      ...(status === 'returned' && row.return_reason ? { returnReason: row.return_reason } : {}),
      ...(status === 'returned'
        ? { canRevise: isOwn && archiveStatus === 'retained' && currentIdentity?.feishuUserId === row.feishu_user_id }
        : {}),
      totalAmountCents,
      invoiceCount,
      submittedAt: row.submitted_at,
      statusUpdatedAt: row.event_updated_at || row.submitted_at,
      ...(row.detail_pruned_at ? { detailPrunedAt: row.detail_pruned_at } : {}),
    }
  }

  private requireAccessibleRow(submissionId: string, actor: ExpensesActor): { row: HistoryQueryRow; rawSubmission: SubmissionRow } {
    const row = this.queryRows('and s.id = ?', [submissionId])[0]
    if (!row || row.owner_auth_user_id !== actor.authUserId) {
      throw new HttpError(404, '未找到该报销记录')
    }
    const rawSubmission = this.host.db
      .prepare('select * from expenses_feishu_submissions where id = ?')
      .get(submissionId) as unknown as SubmissionRow | undefined
    if (!rawSubmission) throw new HttpError(404, '未找到该报销记录')
    return { row, rawSubmission }
  }

  private async storeArchiveBuffer(input: {
    submissionId: string
    batchId: string
    ownerAuthUserId: string
    role: 'merged_pdf' | 'workbook_xlsx'
    originalFilename: string
    mediaType: string
    buffer: Buffer
  }): Promise<SubmissionFileRow> {
    const batchDir = resolve(this.host.storageDir, input.batchId)
    const rootDir = resolve(this.host.storageDir)
    if (!isPathInside(rootDir, batchDir)) {
      throw new HttpError(409, '归档路径无效')
    }
    await mkdir(batchDir, { recursive: true })
    const id = randomUUID()
    const filePrefix = input.role === 'merged_pdf' ? MERGED_PDF_ARCHIVE_VERSION_PREFIX : 'archived-'
    const storedPath = resolve(batchDir, `${filePrefix}${id}-${input.originalFilename}`)
    if (!isPathInside(rootDir, storedPath)) {
      throw new HttpError(409, '归档文件路径超出安全目录')
    }
    await writeFile(storedPath, input.buffer, { mode: 0o600 })
    const sha256 = createHash('sha256').update(input.buffer).digest('hex')
    const createdAt = this.host.now().toISOString()

    const existing = this.host.db
      .prepare('select stored_path from expenses_submission_files where batch_id = ? and role = ?')
      .get(input.batchId, input.role) as { stored_path: string } | undefined

    this.host.db.prepare(`
      insert into expenses_submission_files(
        id, submission_id, batch_id, owner_auth_user_id, role, original_filename,
        stored_path, stored_size_bytes, media_type, content_sha256, created_at
      ) values (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      on conflict(batch_id, role) do update set
        id = excluded.id,
        submission_id = excluded.submission_id,
        original_filename = excluded.original_filename,
        stored_path = excluded.stored_path,
        stored_size_bytes = excluded.stored_size_bytes,
        media_type = excluded.media_type,
        content_sha256 = excluded.content_sha256,
        created_at = excluded.created_at
    `).run(
      id,
      input.submissionId,
      input.batchId,
      input.ownerAuthUserId,
      input.role,
      input.originalFilename,
      storedPath,
      input.buffer.byteLength,
      input.mediaType,
      sha256,
      createdAt,
    )

    if (existing?.stored_path && existing.stored_path !== storedPath) {
      await removeStoredBatchFiles([existing.stored_path], this.host.storageDir).catch(() => undefined)
    }

    return {
      id,
      submission_id: input.submissionId,
      batch_id: input.batchId,
      owner_auth_user_id: input.ownerAuthUserId,
      role: input.role,
      original_filename: input.originalFilename,
      stored_path: storedPath,
      stored_size_bytes: input.buffer.byteLength,
      media_type: input.mediaType,
      content_sha256: sha256,
      created_at: createdAt,
    }
  }

  private async removeBatchIdsSafely(input: {
    batchIds: string[]
    ownerAuthUserId: string
    submissionId?: string
    prunedAt?: string
    actor?: AuditActor | null
    summary?: string
  }) {
    if (!this.hasRepositoryHistorySupport()) return
    const marked = this.host.repository.beginSubmissionArchiveBatchPrune(input.batchIds, input.ownerAuthUserId)
    if (!marked.batchIds.length && !input.submissionId) return
    if (marked.storedPaths.length) {
      await removeStoredBatchFiles(marked.storedPaths, this.host.storageDir)
    }
    for (const batchId of marked.batchIds) {
      const dir = resolve(this.host.storageDir, batchId)
      if (isPathInside(resolve(this.host.storageDir), dir)) {
        await rmdir(dir).catch(() => undefined)
      }
    }
    this.host.repository.finishSubmissionArchiveBatchPrune({
      batchIds: marked.batchIds,
      ownerAuthUserId: input.ownerAuthUserId,
      submissionId: input.submissionId,
      prunedAt: input.prunedAt,
      actor: input.actor,
      summary: input.summary,
    })
  }

  async recoverInterruptedPrunes() {
    if (!this.hasRepositoryHistorySupport()) return
    const targets = this.host.repository.listPruningBatchCleanupTargets()
    for (const target of targets) {
      try {
        if (target.storedPaths.length) {
          await removeStoredBatchFiles(target.storedPaths, this.host.storageDir)
        }
        const dir = resolve(this.host.storageDir, target.batchId)
        if (isPathInside(resolve(this.host.storageDir), dir)) {
          await rmdir(dir).catch(() => undefined)
        }
        this.host.repository.finishSubmissionArchiveBatchPrune({
          batchIds: [target.batchId],
          ownerAuthUserId: target.ownerAuthUserId,
        })
      } catch (error) {
        console.error('expenses.archive_prune_recovery_failed', target.batchId, errorText(error))
      }
    }
  }

  private async hasExistingArchiveFile(batchId: string, role: 'merged_pdf' | 'workbook_xlsx'): Promise<boolean> {
    const existing = this.host.db
      .prepare('select stored_path from expenses_submission_files where batch_id = ? and role = ?')
      .get(batchId, role) as { stored_path: string } | undefined
    if (!existing?.stored_path) return false
    if (!isPathInside(resolve(this.host.storageDir), resolve(existing.stored_path))) return false
    const info = await lstat(existing.stored_path).catch(() => undefined)
    return Boolean(info?.isFile())
  }

  async persistSubmissionArchiveArtifacts(input: {
    submissionId: string
    batchId: string
    ownerAuthUserId: string
    actor?: AuditActor
    mergedPdfBuffer?: Buffer
    workbookXlsxBuffer?: Buffer
    detail?: { items: BatchItemForExport[]; attachments?: BatchAttachmentForExport[] }
    exportDate?: string
    pdfExportSettings?: PdfExportSettings
    supersededBatchIds?: string[]
  }) {
    try {
      const detail = input.detail ?? (this.hasRepositoryHistorySupport() ? this.host.repository.getHistoryBatchExportDetail(input.batchId) : undefined)
      if (detail) {
        const hasFreshBuffers = Boolean(input.mergedPdfBuffer || input.workbookXlsxBuffer)
        const existingSummary = this.host.db
          .prepare("select coalesce(archive_summary_json, '') as archive_summary_json from expenses_feishu_submissions where id = ? and owner_auth_user_id = ?")
          .get(input.submissionId, input.ownerAuthUserId) as { archive_summary_json: string } | undefined
        if (hasFreshBuffers || !existingSummary?.archive_summary_json.trim()) {
          const archiveSummary = JSON.stringify(buildArchiveSummaryFromDetail(detail))
          this.host.db
            .prepare('update expenses_feishu_submissions set archive_summary_json = ? where id = ? and owner_auth_user_id = ?')
            .run(archiveSummary, input.submissionId, input.ownerAuthUserId)
        }
      }

      const readPdfFile = this.readFileImpl()
      const needMergedPdf = !input.mergedPdfBuffer && !(await this.hasExistingArchiveFile(input.batchId, 'merged_pdf'))
      const needWorkbookXlsx = !input.workbookXlsxBuffer && !(await this.hasExistingArchiveFile(input.batchId, 'workbook_xlsx'))
      let mergedPdf = input.mergedPdfBuffer
      let workbookXlsx = input.workbookXlsxBuffer

      if ((needMergedPdf || needWorkbookXlsx) && detail) {
        const pdfPlan = await planExpensePdfPagination(detail, readPdfFile)
        if (!workbookXlsx && needWorkbookXlsx) {
          workbookXlsx = await buildExpenseWorkbook(detail, { pdfPlan })
        }
        if (!mergedPdf && needMergedPdf) {
          mergedPdf = await buildFeishuExpensePdf(detail, {
            exportDate: input.exportDate ?? reimbursementDate(this.host.now()),
            pdfExportSettings: input.pdfExportSettings ?? this.host.repository.getPdfExportSettings(),
            pdfFontPath: this.host.pdfFontPath,
            readPdfFile,
          })
        }
      }

      if (mergedPdf) {
        await this.storeArchiveBuffer({
          submissionId: input.submissionId,
          batchId: input.batchId,
          ownerAuthUserId: input.ownerAuthUserId,
          role: 'merged_pdf',
          originalFilename: '报销附件.pdf',
          mediaType: 'application/pdf',
          buffer: mergedPdf,
        })
      }
      if (workbookXlsx) {
        await this.storeArchiveBuffer({
          submissionId: input.submissionId,
          batchId: input.batchId,
          ownerAuthUserId: input.ownerAuthUserId,
          role: 'workbook_xlsx',
          originalFilename: '报销明细.xlsx',
          mediaType: XLSX_MEDIA_TYPE,
          buffer: workbookXlsx,
        })
      }

      if (input.supersededBatchIds?.length && !this.isReadLocked(input.submissionId)) {
        const activeRevisionBatches = new Set(
          (
            this.host.db
              .prepare("select batch_id from expenses_feishu_revisions where source_submission_id = ? and status in ('copying','draft','processing','unknown')")
              .all(input.submissionId) as Array<{ batch_id: string }>
          ).map((row) => row.batch_id),
        )
        const candidates = input.supersededBatchIds.filter(
          (id) => Boolean(id) && id !== input.batchId && !activeRevisionBatches.has(id),
        )
        if (candidates.length) {
          await this.removeBatchIdsSafely({
            batchIds: candidates,
            ownerAuthUserId: input.ownerAuthUserId,
            actor: input.actor ?? null,
          })
        }
      }

      await this.pruneOverflowArchivesForUser(input.ownerAuthUserId, input.actor)
    } catch (error) {
      console.error('expenses.submission_archive_persist_failed', errorText(error))
    }
  }

  async pruneOverflowArchivesForUser(ownerAuthUserId: string, actor?: AuditActor) {
    const run = async () => {
      await this.recoverInterruptedPrunes()
      if (!this.hasRepositoryHistorySupport()) return
      const rows = this.queryRows('and s.owner_auth_user_id = ?', [ownerAuthUserId])
      if (rows.length <= MAX_ARCHIVED_SUBMISSION_COUNT) return

      const candidateIds = rows.slice(MAX_ARCHIVED_SUBMISSION_COUNT).map((row) => row.id)
      for (const candidateId of candidateIds) {
        // Re-read latest database state before evaluating every candidate so concurrent
        // callbacks or revisions during earlier async cleanups are never overwritten.
        const freshRow = this.queryRows('and s.owner_auth_user_id = ? and s.id = ?', [ownerAuthUserId, candidateId])[0]
        if (!freshRow || freshRow.detail_pruned_at) continue
        if (mapSubmissionStatus(freshRow.event_status, freshRow.return_task_id) === 'returned') continue
        const hasActiveRevision = () =>
          Boolean(
            this.host.db
              .prepare("select 1 from expenses_feishu_revisions where source_submission_id = ? and status in ('copying','draft','processing','unknown') limit 1")
              .get(freshRow.id),
          )
        if (hasActiveRevision() || this.isReadLocked(freshRow.id)) continue

        const rawSub = this.host.db
          .prepare('select * from expenses_feishu_submissions where id = ? and owner_auth_user_id = ?')
          .get(freshRow.id, ownerAuthUserId) as unknown as SubmissionRow | undefined
        if (!rawSub) continue

        const localEventUpper = text(freshRow.event_status).toUpperCase()
        const isTerminal = localEventUpper === 'APPROVED' || localEventUpper === 'REJECTED' || localEventUpper === 'CANCELED' || localEventUpper === 'DELETED'
        if (!isTerminal) {
          // Verify latest live Feishu status for pending records so a returned approval whose
          // callback has not synced locally yet is never deleted; defer if Feishu cannot confirm.
          try {
            const { scope, connection, instance } = await this.readVerifiedApprovalInstance(rawSub)
            const remoteStatus = text(instance.status).toUpperCase()
            if (!remoteStatus) continue
            const returned = scope.feishuUserId && !scope.readerOnly
              ? returnedTaskSnapshot(instance, scope.feishuUserId)
              : null
            const syncAt = this.host.now().toISOString()
            if (returned?.taskId) {
              this.host.db.exec('begin immediate')
              try {
                this.host.db.prepare(`insert into expenses_feishu_events_v2(id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
                  values(?,?,?,?,?, 'complete',0,'',?,?) on conflict(connection_id,instance_code) do update set
                  event_status=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.event_status else excluded.event_status end,
                  updated_at=excluded.updated_at`
                ).run(randomUUID(), connection.id, rawSub.instance_code, scope.feishuUserId ?? '', remoteStatus, syncAt, syncAt)
                this.host.db.prepare("update expenses_feishu_submissions set return_task_id=?,return_reason=?,serial_number=case when ?<>'' then ? else serial_number end where id=? and owner_auth_user_id=?")
                  .run(returned.taskId, returned.returnReason, returned.serialNumber, returned.serialNumber, rawSub.id, ownerAuthUserId)
                this.host.db.exec('commit')
              } catch (syncError) {
                this.host.db.exec('rollback')
                throw syncError
              }
              continue
            }
          } catch {
            // Defer pruning when Feishu status or ownership cannot be confirmed safely.
            continue
          }
        }

        // Re-check revisions, return flag, and read locks right after the async Feishu lookup.
        const postCheckSub = this.host.db
          .prepare('select batch_id, return_task_id, detail_pruned_at from expenses_feishu_submissions where id = ? and owner_auth_user_id = ?')
          .get(freshRow.id, ownerAuthUserId) as { batch_id: string; return_task_id: string; detail_pruned_at: string } | undefined
        if (!postCheckSub || postCheckSub.detail_pruned_at || postCheckSub.return_task_id) continue
        if (hasActiveRevision() || this.isReadLocked(freshRow.id)) continue

        if (!freshRow.archive_summary_json.trim()) {
          const detail = this.host.repository.getHistoryBatchExportDetail(freshRow.batch_id)
          if (detail) {
            const summaryJson = JSON.stringify(buildArchiveSummaryFromDetail(detail))
            this.host.db
              .prepare('update expenses_feishu_submissions set archive_summary_json = ? where id = ? and owner_auth_user_id = ?')
              .run(summaryJson, freshRow.id, ownerAuthUserId)
          }
        }

        const revisionBatches = (
          this.host.db
            .prepare("select batch_id from expenses_feishu_revisions where source_submission_id = ? and status = 'submitted'")
            .all(freshRow.id) as Array<{ batch_id: string }>
        ).map((r) => r.batch_id)
        const batchIds = [...new Set([freshRow.batch_id, postCheckSub.batch_id, ...revisionBatches].filter(Boolean))]

        await this.removeBatchIdsSafely({
          batchIds,
          ownerAuthUserId,
          submissionId: freshRow.id,
          prunedAt: this.host.now().toISOString(),
          actor: actor ?? null,
          summary: `超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，已归档清理物理附件：${freshRow.id}`,
        })
      }
    }

    const next = this.pruneChain.then(run, run)
    this.pruneChain = next.catch(() => undefined)
    await next
  }

  listHistorySubmissions(actor: ExpensesActor): {
    submissions: HistorySubmissionSummary[]
  } {
    const ownRows = this.queryRows('and s.owner_auth_user_id = ?', [actor.authUserId])
    return {
      submissions: ownRows.map((row) => this.toSummary(row, actor)),
    }
  }

  private async probeXlsxAttachmentPrintable(
    storedPath: string,
    sha256: string,
    filename: string,
  ): Promise<{ printable: boolean; reason?: string }> {
    const cacheKey = `${sha256 || storedPath}`
    const cached = this.xlsxProbeCache.get(cacheKey)
    if (cached) return cached
    try {
      const buffer = await this.readFileImpl()(storedPath)
      await validateXlsxWorkbookForPdf({
        buffer,
        filename,
        pdfFontPath: this.host.pdfFontPath,
        readPdfFile: this.host.readPdfFile,
      })
      const result = { printable: true }
      this.xlsxProbeCache.set(cacheKey, result)
      return result
    } catch (error) {
      const result = {
        printable: false,
        reason: error instanceof XlsxConversionError
          ? error.message
          : '表格文件已加密或损坏，无法自动转换为打印 PDF，请单独下载查看',
      }
      this.xlsxProbeCache.set(cacheKey, result)
      return result
    }
  }

  private async resolveApprovalIdentityContext(
    connection: FeishuConnection,
    rawSubmission: SubmissionRow,
    instance: Record<string, unknown>,
  ): Promise<{
    applicantDisplayName: string
    departmentDisplay: string
    resolveUserName: (userId: string, openId?: string) => string
    warnings: string[]
  }> {
    const warnings: string[] = []
    const localNames = new Map<string, string>()

    const sameTenantLinks = this.host.db.prepare(`
      select l.feishu_user_id, l.feishu_user_name
      from expenses_feishu_identity_links l
      join expenses_feishu_connections c on c.id = l.connection_id
      where l.connection_id = ? or (c.tenant_key <> '' and c.tenant_key = ?)
    `).all(connection.id, connection.tenantKey ?? '') as Array<{ feishu_user_id: string; feishu_user_name: string }>
    for (const link of sameTenantLinks) {
      if (link.feishu_user_id && link.feishu_user_name && !localNames.has(link.feishu_user_id)) {
        localNames.set(link.feishu_user_id, link.feishu_user_name)
      }
    }

    const sameTenantSubmitters = this.host.db.prepare(`
      select feishu_user_id, actor_display_name
      from expenses_feishu_submissions
      where feishu_user_id <> '' and actor_display_name <> ''
        and (connection_id = ? or (tenant_key <> '' and tenant_key = ?))
      order by created_at desc
    `).all(connection.id, connection.tenantKey ?? '') as Array<{ feishu_user_id: string; actor_display_name: string }>
    for (const sub of sameTenantSubmitters) {
      if (sub.feishu_user_id && sub.actor_display_name && !localNames.has(sub.feishu_user_id)) {
        localNames.set(sub.feishu_user_id, sub.actor_display_name)
      }
    }

    const peopleToResolve = new Map<string, { userId: string; openId: string }>()
    const registerPerson = (userId: string, openId: string, inlineName?: string) => {
      const uid = text(userId)
      const oid = text(openId)
      const name = text(inlineName)
      if (name) {
        if (uid && !localNames.has(uid)) localNames.set(uid, name)
        if (oid && !localNames.has(oid)) localNames.set(oid, name)
      }
      const key = uid || oid
      if (!key) return
      const existing = peopleToResolve.get(key)
      if (existing) {
        if (!existing.userId && uid) existing.userId = uid
        if (!existing.openId && oid) existing.openId = oid
      } else {
        peopleToResolve.set(key, { userId: uid, openId: oid })
      }
    }

    const applicantUserId = text(instance.user_id) || rawSubmission.feishu_user_id
    const applicantOpenId = text(instance.open_id)
    registerPerson(applicantUserId, applicantOpenId, text(instance.user_name))

    const collectList = (value: unknown) => {
      if (!Array.isArray(value)) return
      for (const item of value) {
        if (item && typeof item === 'object') {
          const rec = item as Record<string, unknown>
          registerPerson(
            text(rec.user_id),
            text(rec.open_id),
            text(rec.user_name) || text(rec.operator_name) || text(rec.approver_name),
          )
        }
      }
    }
    collectList(instance.timeline)
    collectList(instance.task_list)

    const remoteNames = new Map<string, string>()
    const missingScopes = new Set<string>()
    let applicantDeptId = text(instance.department_id)
    let permissionDenied = false

    if (typeof this.host.api.getContactUser === 'function') {
      await Promise.all([...peopleToResolve.values()].map(async (person) => {
        const hasLocal = Boolean((person.userId && localNames.has(person.userId)) || (person.openId && localNames.has(person.openId)))
        const isApplicant = Boolean(
          (person.userId && person.userId === applicantUserId)
          || (person.openId && applicantOpenId && person.openId === applicantOpenId),
        )
        const needsUserLookup = !hasLocal || (isApplicant && !text(instance.department_name) && !applicantDeptId)
        if (!needsUserLookup) return

        const lookupBy = async (id: string, userIdType: 'user_id' | 'open_id') => {
          const lookup = await this.host.api.getContactUser!(connection, id, { userIdType })
          if (lookup.permissionDenied) permissionDenied = true
          for (const scope of lookup.missingScopes ?? []) missingScopes.add(scope)
          return lookup
        }

        let lookup = person.userId ? await lookupBy(person.userId, 'user_id') : null
        if ((!lookup || (!lookup.data?.name && !lookup.permissionDenied)) && person.openId) {
          const openLookup = await lookupBy(person.openId, 'open_id')
          if (openLookup.data?.name || (!lookup?.data && openLookup.data)) lookup = openLookup
        }
        if (lookup?.data?.name) {
          if (person.userId) remoteNames.set(person.userId, lookup.data.name)
          if (person.openId) remoteNames.set(person.openId, lookup.data.name)
        }
        if (isApplicant && !applicantDeptId && lookup?.data?.departmentIds.length) {
          applicantDeptId = lookup.data.departmentIds[0]!
        }
      }))
    }

    let departmentDisplay = text(instance.department_name)
    if (!departmentDisplay && applicantDeptId && typeof this.host.api.getContactDepartment === 'function') {
      const deptLookup = await this.host.api.getContactDepartment(connection, applicantDeptId)
      if (deptLookup.permissionDenied) permissionDenied = true
      for (const scope of deptLookup.missingScopes ?? []) missingScopes.add(scope)
      if (deptLookup.data?.name) departmentDisplay = deptLookup.data.name
    }

    if (permissionDenied) {
      const recommendedScope = missingScopes.has('contact:contact.base:readonly')
        ? 'contact:contact.base:readonly'
        : [...missingScopes][0]
      const scopeHint = recommendedScope
        ? `（飞书开放平台应用需开通权限：${recommendedScope}）`
        : ''
      warnings.push(`飞书应用暂未授权读取通讯录姓名或部门${scopeHint}，部分审批节点以用户 ID 显示；管理员可在飞书开放平台开通通讯录只读权限后自动补全，不影响正常打印。`)
    }

    const resolveUserName = (userId: string, openId?: string) => {
      const uid = text(userId)
      const oid = text(openId)
      const name =
        (uid ? localNames.get(uid) || remoteNames.get(uid) : '') ||
        (oid ? localNames.get(oid) || remoteNames.get(oid) : '')
      if (name) return name
      if (uid && uid === applicantUserId) {
        return rawSubmission.actor_display_name || rawSubmission.actor_username || `飞书用户 (${uid})`
      }
      if (uid) return `飞书用户 (${uid})`
      return oid ? `飞书用户 (${oid})` : '审批人'
    }

    const applicantDisplayName =
      localNames.get(applicantUserId) ||
      remoteNames.get(applicantUserId) ||
      (applicantOpenId ? localNames.get(applicantOpenId) || remoteNames.get(applicantOpenId) : '') ||
      rawSubmission.actor_display_name ||
      rawSubmission.actor_username ||
      (applicantUserId ? `飞书用户 (${applicantUserId})` : '未知申请人')

    return {
      applicantDisplayName,
      departmentDisplay: departmentDisplay || '—',
      resolveUserName,
      warnings,
    }
  }

  private buildFileDownloadUrl(submissionId: string, category: 'artifact' | 'invoice' | 'attachment', fileId: string) {
    return `/api/history/submissions/${encodeURIComponent(submissionId)}/files/${category}/${encodeURIComponent(fileId)}`
  }

  private assertApprovalOwnership(
    scope: CredentialScope,
    rawSubmission: SubmissionRow,
    instance: Record<string, unknown>,
  ) {
    const verified = this.host.verifyInstanceOwnership
      ? this.host.verifyInstanceOwnership(scope, instance)
      : (
          Boolean(scope.approvalCode && scope.feishuUserId) &&
          text(instance.approval_code) === scope.approvalCode &&
          text(instance.user_id || instance.open_id) === scope.feishuUserId &&
          (!text(instance.instance_code) || text(instance.instance_code) === rawSubmission.instance_code)
        )
    if (!verified) {
      throw new ApprovalOwnershipError('飞书返回的审批实例、流程定义或发起人归属与历史记录不匹配，暂不输出审批单正文')
    }
  }

  private async readVerifiedApprovalInstance(rawSubmission: SubmissionRow): Promise<{
    scope: CredentialScope
    connection: FeishuConnection
    instance: Record<string, unknown>
  }> {
    let scope: CredentialScope
    let connection: FeishuConnection
    try {
      const resolved = this.host.submittedReader(rawSubmission)
      scope = resolved.scope
      connection = resolved.connection
    } catch (error) {
      throw new ApprovalOwnershipError(error instanceof Error ? error.message : '原飞书审批读取范围与绑定证据缺失')
    }
    let instance: Record<string, unknown>
    try {
      instance = await this.host.api.getApprovalInstance(connection, rawSubmission.instance_code)
    } catch (error) {
      throw new HttpError(502, `读取飞书审批单失败，请稍后重试：${errorText(error)}`)
    }
    this.assertApprovalOwnership(scope, rawSubmission, instance)
    return { scope, connection, instance }
  }

  async getHistorySubmissionDetail(
    submissionId: string,
    actor: ExpensesActor,
    options: { readonlyPreview?: boolean } = {},
  ): Promise<HistorySubmissionDetail> {
    this.acquireReadLock(submissionId)
    try {
      const { row, rawSubmission } = this.requireAccessibleRow(submissionId, actor)
      const summary = this.toSummary(row, actor)
      const archiveSummary = parseArchiveSummary(row.archive_summary_json)
      const printWarnings: string[] = []
      let approvalFormAllowed = true

      // Best-effort lightweight probe for Feishu approval & contact permissions without blocking local archive view.
      try {
        const { connection, instance } = await this.readVerifiedApprovalInstance(rawSubmission)
        const identityCtx = await this.resolveApprovalIdentityContext(connection, rawSubmission, instance)
        printWarnings.push(...identityCtx.warnings)
      } catch (error) {
        if (error instanceof ApprovalOwnershipError) {
          approvalFormAllowed = false
          printWarnings.push('未能核验飞书审批单的归属与实例绑定证据，本次已跳过审批单正文，仅保留本地归档附件查看与打印。')
        } else {
          printWarnings.push('当前暂时无法实时连接飞书读取审批流详情，点击打印飞书审批单时将重试拉取。')
        }
      }

      const approvalFormEntry: HistoryFileEntry = {
        id: 'approval_form',
        category: 'approval_form',
        role: 'approval_form',
        batchItemId: null,
        filename: '费用报销审批单.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 0,
        printable: approvalFormAllowed,
        available: approvalFormAllowed,
        downloadPath: `/api/history/submissions/${encodeURIComponent(submissionId)}/approval-form.pdf`,
        previewPath: `/api/history/submissions/${encodeURIComponent(submissionId)}/approval-form.pdf`,
      }

      if (summary.archiveStatus === 'pruned') {
        const invoices = archiveSummary?.invoices ?? []
        const standaloneFiles: HistoryFileEntry[] = (archiveSummary?.attachments ?? []).map((att) => ({
          id: att.id,
          category: 'attachment',
          batchItemId: att.batchItemId,
          filename: att.filename,
          mediaType: att.mediaType,
          sizeBytes: att.sizeBytes,
          printable: false,
          available: false,
          standaloneReason: `已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔归档保留上限，物理附件已自动清理`,
          downloadPath: this.buildFileDownloadUrl(submissionId, 'attachment', att.id),
        }))
        const invoiceFiles: HistoryFileEntry[] = invoices.map((inv) => ({
          id: inv.id,
          category: 'invoice',
          batchItemId: inv.id,
          filename: inv.filename,
          mediaType: inv.mediaType,
          sizeBytes: 0,
          printable: false,
          available: false,
          standaloneReason: `已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔归档保留上限，物理附件已自动清理`,
          downloadPath: this.buildFileDownloadUrl(submissionId, 'invoice', inv.id),
        }))
        return {
          submission: summary,
          printableFiles: approvalFormAllowed ? [approvalFormEntry] : [],
          standaloneFiles,
          invoiceFiles,
          invoices,
          printWarnings: [
            ...printWarnings,
            approvalFormAllowed
              ? `该报销单已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，本地物理附件已清理，仍可在线打印飞书《费用报销审批单》。`
              : `该报销单已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，本地物理附件已清理。`,
          ],
        }
      }

      const batchDetail = this.hasRepositoryHistorySupport()
        ? this.host.repository.getHistoryBatchExportDetail(row.batch_id)
        : undefined
      if (!batchDetail) {
        return {
          submission: { ...summary, archiveStatus: 'pruned' },
          printableFiles: approvalFormAllowed ? [approvalFormEntry] : [],
          standaloneFiles: [],
          invoiceFiles: [],
          invoices: archiveSummary?.invoices ?? [],
          printWarnings: [
            ...printWarnings,
            approvalFormAllowed
              ? '原始报销批次文件不可用，当前仅支持在线打印飞书《费用报销审批单》。'
              : '原始报销批次文件不可用，且未能核验飞书审批单归属。',
          ],
        }
      }

      const storedFiles = this.host.db
        .prepare('select * from expenses_submission_files where batch_id = ?')
        .all(row.batch_id) as unknown as SubmissionFileRow[]
      const mergedPdfRow = storedFiles.find((file) => file.role === 'merged_pdf')
      const workbookRow = storedFiles.find((file) => file.role === 'workbook_xlsx')

      const invoices = buildArchiveSummaryFromDetail(batchDetail).invoices
      const printableFiles: HistoryFileEntry[] = approvalFormAllowed ? [approvalFormEntry] : []
      const standaloneFiles: HistoryFileEntry[] = []

      // ② 《报销明细.xlsx》
      let workbookPrintable = true
      let workbookReason: string | undefined
      if (workbookRow) {
        const probe = await this.probeXlsxAttachmentPrintable(workbookRow.stored_path, workbookRow.content_sha256, workbookRow.original_filename)
        workbookPrintable = probe.printable
        workbookReason = probe.reason
      }
      const workbookEntry: HistoryFileEntry = {
        id: 'workbook_xlsx',
        category: 'artifact',
        role: 'workbook_xlsx',
        batchItemId: null,
        filename: workbookRow?.original_filename ?? '报销明细.xlsx',
        mediaType: XLSX_MEDIA_TYPE,
        sizeBytes: workbookRow?.stored_size_bytes ?? 0,
        printable: workbookPrintable,
        available: true,
        ...(workbookReason ? { standaloneReason: workbookReason } : {}),
        downloadPath: `${this.buildFileDownloadUrl(submissionId, 'artifact', 'workbook_xlsx')}?download=1`,
      }
      if (workbookPrintable) printableFiles.push(workbookEntry)
      else standaloneFiles.push(workbookEntry)

      // ③ 《报销附件.pdf》
      printableFiles.push({
        id: 'merged_pdf',
        category: 'artifact',
        role: 'merged_pdf',
        batchItemId: null,
        filename: mergedPdfRow?.original_filename ?? '报销附件.pdf',
        mediaType: 'application/pdf',
        sizeBytes: mergedPdfRow?.stored_size_bytes ?? 0,
        printable: true,
        available: true,
        downloadPath: `${this.buildFileDownloadUrl(submissionId, 'artifact', 'merged_pdf')}?download=1`,
        previewPath: this.buildFileDownloadUrl(submissionId, 'artifact', 'merged_pdf'),
      })

      // ④ Batch-level and non-PDF-merged invoice attachments
      const activeAttachments = batchDetail.attachments.filter((att) => att.status === 'active')
      for (const att of activeAttachments) {
        const isBatchLevel = !att.batch_item_id
        const isNativeMergeable = isPdfMergeableMediaType(att.media_type)
        if (!isBatchLevel && isNativeMergeable) {
          // Already merged inside 《报销附件.pdf》; skip duplicating in printableFiles.
          continue
        }

        if (isBatchLevel && isNativeMergeable) {
          printableFiles.push({
            id: att.id,
            category: 'attachment',
            batchItemId: null,
            filename: att.original_filename,
            mediaType: att.media_type,
            sizeBytes: att.stored_size_bytes,
            printable: true,
            available: true,
            downloadPath: `${this.buildFileDownloadUrl(submissionId, 'attachment', att.id)}?download=1`,
            previewPath: this.buildFileDownloadUrl(submissionId, 'attachment', att.id),
          })
          continue
        }

        if (att.media_type === XLSX_MEDIA_TYPE) {
          const probe = await this.probeXlsxAttachmentPrintable(att.stored_path, att.content_sha256, att.original_filename)
          if (probe.printable) {
            printableFiles.push({
              id: att.id,
              category: 'attachment',
              batchItemId: att.batch_item_id,
              filename: att.original_filename,
              mediaType: att.media_type,
              sizeBytes: att.stored_size_bytes,
              printable: true,
              available: true,
              downloadPath: `${this.buildFileDownloadUrl(submissionId, 'attachment', att.id)}?download=1`,
            })
            continue
          }
          standaloneFiles.push({
            id: att.id,
            category: 'attachment',
            batchItemId: att.batch_item_id,
            filename: att.original_filename,
            mediaType: att.media_type,
            sizeBytes: att.stored_size_bytes,
            printable: false,
            available: true,
            standaloneReason: probe.reason,
            downloadPath: `${this.buildFileDownloadUrl(submissionId, 'attachment', att.id)}?download=1`,
          })
          continue
        }

        standaloneFiles.push({
          id: att.id,
          category: 'attachment',
          batchItemId: att.batch_item_id,
          filename: att.original_filename,
          mediaType: att.media_type,
          sizeBytes: att.stored_size_bytes,
          printable: false,
          available: true,
          standaloneReason: '当前文件格式（如 Word / 旧版表格 / CSV / 压缩包）不支持自动转入 PDF 合并打印，请单独下载查看',
          downloadPath: `${this.buildFileDownloadUrl(submissionId, 'attachment', att.id)}?download=1`,
        })
      }

      const invoiceFiles: HistoryFileEntry[] = exportRows(batchDetail.items)
        .filter((item) => item.classification_status !== 'deleting')
        .map((item) => ({
          id: item.id,
          category: 'invoice',
          batchItemId: item.id,
          filename: item.original_filename,
          mediaType: item.media_type,
          sizeBytes: item.stored_size_bytes,
          printable: false,
          available: true,
          alreadyInMergedPdf: true,
          downloadPath: `${this.buildFileDownloadUrl(submissionId, 'invoice', item.id)}?download=1`,
          previewPath: this.buildFileDownloadUrl(submissionId, 'invoice', item.id),
        }))

      // Ensure readonlyPreview does not carry out any persistence side effect.
      void options.readonlyPreview

      return {
        submission: summary,
        printableFiles,
        standaloneFiles,
        invoiceFiles,
        invoices,
        printWarnings,
      }
    } finally {
      this.releaseReadLock(submissionId)
    }
  }

  private async ensureSubmissionArtifactBuffer(input: {
    submissionId: string
    batchId: string
    ownerAuthUserId: string
    role: 'merged_pdf' | 'workbook_xlsx'
    readonlyPreview?: boolean
    submittedAt?: string
  }): Promise<{ buffer: Buffer; filename: string; mediaType: string }> {
    const existing = this.host.db
      .prepare('select * from expenses_submission_files where batch_id = ? and role = ?')
      .get(input.batchId, input.role) as unknown as SubmissionFileRow | undefined

    let legacyExistingBuffer: Buffer | null = null
    if (existing) {
      const rootDir = resolve(this.host.storageDir)
      if (!isPathInside(rootDir, resolve(existing.stored_path))) {
        throw new HttpError(409, '归档文件路径无效')
      }
      const buffer = await this.readFileImpl()(existing.stored_path)
      if (input.role !== 'merged_pdf') {
        return { buffer, filename: existing.original_filename, mediaType: existing.media_type }
      }
      const hasCurrentLayoutVersion = basename(existing.stored_path).startsWith(MERGED_PDF_ARCHIVE_VERSION_PREFIX)
      if (hasCurrentLayoutVersion && await isNormalizedA4PdfBuffer(buffer)) {
        return { buffer, filename: existing.original_filename, mediaType: existing.media_type }
      }
      legacyExistingBuffer = buffer
    }

    const detail = this.hasRepositoryHistorySupport()
      ? this.host.repository.getHistoryBatchExportDetail(input.batchId)
      : undefined
    if (!detail) {
      if (legacyExistingBuffer && input.role === 'merged_pdf') {
        const normalized = await normalizeLegacyPdfBufferToA4(legacyExistingBuffer, {
          inMemoryOnly: Boolean(input.readonlyPreview),
        })
        return {
          buffer: normalized,
          filename: existing?.original_filename || '报销附件.pdf',
          mediaType: 'application/pdf',
        }
      }
      throw new HttpError(404, '未找到该报销单的归档文件')
    }

    const readPdfFile = this.readFileImpl()
    const mergeEngine = { inMemoryOnly: Boolean(input.readonlyPreview) }
    const exportDate = input.submittedAt && !Number.isNaN(Date.parse(input.submittedAt))
      ? reimbursementDate(new Date(input.submittedAt))
      : reimbursementDate(this.host.now())
    let buffer: Buffer
    try {
      const pdfPlan = await planExpensePdfPagination(detail, readPdfFile, { inMemoryOnly: mergeEngine.inMemoryOnly })
      buffer = input.role === 'workbook_xlsx'
        ? await buildExpenseWorkbook(detail, { pdfPlan })
        : await buildFeishuExpensePdf(detail, {
            exportDate,
            pdfExportSettings: this.host.repository.getPdfExportSettings(),
            pdfFontPath: this.host.pdfFontPath,
            readPdfFile,
            mergeEngine,
          })
    } catch (error) {
      if (legacyExistingBuffer && input.role === 'merged_pdf') {
        const normalized = await normalizeLegacyPdfBufferToA4(legacyExistingBuffer, {
          inMemoryOnly: Boolean(input.readonlyPreview),
        })
        return {
          buffer: normalized,
          filename: existing?.original_filename || '报销附件.pdf',
          mediaType: 'application/pdf',
        }
      }
      throw error
    }
    const filename = existing?.original_filename || (input.role === 'workbook_xlsx' ? '报销明细.xlsx' : '报销附件.pdf')
    const mediaType = input.role === 'workbook_xlsx' ? XLSX_MEDIA_TYPE : 'application/pdf'

    if (!input.readonlyPreview) {
      await this.storeArchiveBuffer({
        submissionId: input.submissionId,
        batchId: input.batchId,
        ownerAuthUserId: input.ownerAuthUserId,
        role: input.role,
        originalFilename: filename,
        mediaType,
        buffer,
      }).catch(() => undefined)
    }

    return { buffer, filename, mediaType }
  }

  async buildApprovalFormPdf(
    submissionId: string,
    actor: ExpensesActor,
  ): Promise<{ buffer: Buffer; filename: string; warnings: string[] }> {
    this.acquireReadLock(submissionId)
    try {
      const { row, rawSubmission } = this.requireAccessibleRow(submissionId, actor)
      const { connection, instance } = await this.readVerifiedApprovalInstance(rawSubmission)

      const identityCtx = await this.resolveApprovalIdentityContext(connection, rawSubmission, instance)
      const buffer = await buildFeishuApprovalFormPdf({
        instance,
        applicantDisplayName: identityCtx.applicantDisplayName,
        departmentDisplay: identityCtx.departmentDisplay,
        printerDisplayName: actor.displayName || actor.username || 'Trada 用户',
        printedAt: this.host.now(),
        resolveUserName: identityCtx.resolveUserName,
        pdfFontPath: this.host.pdfFontPath,
        readPdfFile: this.host.readPdfFile,
      })

      const serial = text(instance.serial_number) || row.serial_number || rawSubmission.instance_code
      return {
        buffer,
        filename: `费用报销审批单-${serial}.pdf`,
        warnings: identityCtx.warnings,
      }
    } finally {
      this.releaseReadLock(submissionId)
    }
  }

  private async buildBatchLevelAttachmentSegment(
    attachment: BatchAttachmentForExport,
    index: number,
    totalCount: number,
    options: { inMemoryOnly?: boolean } = {},
  ): Promise<Buffer> {
    const buffer = await this.readFileImpl()(attachment.stored_path)
    const { fontBytes, hasGlyph } = await loadPdfFontBundle(this.host.pdfFontPath, this.host.readPdfFile)
    const safeName = sanitizePdfText(attachment.original_filename, hasGlyph).trim() || attachment.original_filename

    if (attachment.media_type === 'application/pdf') {
      const baselines = options.inMemoryOnly
        ? inMemoryPlaceholderBaselines(
            await countPdfPagesLossless(buffer, attachment.original_filename, { inMemoryOnly: true }),
          )
        : await capturePdfSourceBaseline(buffer, {
            invoiceIndex: index,
            filename: attachment.original_filename,
            kind: 'attachment',
          })
      const segment = await buildLosslessPdfSegment({
        sourceData: buffer,
        annotationFontBytes: fontBytes,
        invoiceIndex: index,
        filename: attachment.original_filename,
        kind: 'attachment',
        title: '整单附件',
        startPageNumber: 1,
        totalPages: baselines.length,
        baselines,
        layoutForWidth: () => ({ height: 34, lines: [`整单附件 · ${safeName}`] }),
        drawFooterBand: (page, font, height, lines, opts) => {
          page.drawRectangle({ x: 0, y: 0, width: opts.pageWidth, height, color: rgb(0.96, 0.965, 0.97) })
          page.drawLine({ start: { x: 0, y: height }, end: { x: opts.pageWidth, y: height }, thickness: 0.5, color: rgb(0.84, 0.86, 0.88) })
          page.drawText(`${opts.title} · ${lines[0] ?? ''} (${index + 1}/${totalCount})`, {
            x: 16,
            y: 12,
            size: 8.5,
            font,
            color: rgb(0.2, 0.23, 0.27),
          })
        },
      }, { inMemoryOnly: options.inMemoryOnly })
      return segment.segmentBytes
    }

    // Image attachment -> standard A4 portrait/landscape proportional maximize & center
    const normalized = await sharp(buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer()
    const segmentDoc = await PDFDocument.create()
    const image = await segmentDoc.embedJpg(normalized)
    const label = `整单附件 · ${safeName} (${index + 1}/${totalCount})`
    const a4 = computeA4FitLayout(image.width, image.height, () => ({ height: 34, lines: [label] }))
    const font = await embedSubsettedAnnotationFont(segmentDoc, fontBytes, [label])
    const page = segmentDoc.addPage([a4.pageWidthPt, a4.pageHeightPt])
    page.drawImage(image, {
      x: a4.drawXPt,
      y: a4.drawYPt,
      width: a4.drawWidthPt,
      height: a4.drawHeightPt,
    })
    page.drawRectangle({ x: 0, y: 0, width: a4.pageWidthPt, height: a4.infoHeightPt, color: rgb(0.96, 0.965, 0.97) })
    page.drawLine({ start: { x: 0, y: a4.infoHeightPt }, end: { x: a4.pageWidthPt, y: a4.infoHeightPt }, thickness: 0.5, color: rgb(0.84, 0.86, 0.88) })
    page.drawText(label, { x: 16, y: 12, size: 8.5, font, color: rgb(0.28, 0.31, 0.35) })
    return Buffer.from(await segmentDoc.save({ updateFieldAppearances: false }))
  }

  async buildMergedPrintPdf(
    submissionId: string,
    actor: ExpensesActor,
    options: { includeApprovalForm: boolean; readonlyPreview?: boolean },
  ): Promise<{ buffer: Buffer; filename: string; warnings: string[] }> {
    this.acquireReadLock(submissionId)
    try {
      const { row } = this.requireAccessibleRow(submissionId, actor)
      const summary = this.toSummary(row, actor)
      const warnings: string[] = []
      const segments: Buffer[] = []

      if (summary.archiveStatus === 'pruned' && !options.includeApprovalForm) {
        throw new HttpError(409, '该报销单物理附件已按最近 6 笔策略归档清理，当前仅支持打印飞书《费用报销审批单》。')
      }

      // ① 飞书《费用报销审批单》PDF（归属证据缺失时不输出审批正文，保留本地附件打印并温和提示）
      if (options.includeApprovalForm) {
        try {
          const approvalResult = await this.buildApprovalFormPdf(submissionId, actor)
          segments.push(approvalResult.buffer)
          warnings.push(...approvalResult.warnings)
        } catch (error) {
          if (error instanceof ApprovalOwnershipError && summary.archiveStatus === 'retained') {
            warnings.push('未能核验飞书审批单的归属与实例绑定证据，本次已跳过审批单正文，仅保留本地归档附件打印。')
          } else {
            throw error
          }
        }
      }

      if (summary.archiveStatus === 'retained') {
        const detail = this.hasRepositoryHistorySupport()
          ? this.host.repository.getHistoryBatchExportDetail(row.batch_id)
          : undefined
        if (!detail) {
          if (!options.includeApprovalForm) {
            throw new HttpError(404, '未找到该报销单的物理附件')
          }
          warnings.push('本地报销批次文件不可用，本次仅打印飞书《费用报销审批单》。')
        } else {
          // ② 《报销明细》表格 PDF（自动横竖匹配 + 一页宽）
          try {
            const workbookArtifact = await this.ensureSubmissionArtifactBuffer({
              submissionId,
              batchId: row.batch_id,
              ownerAuthUserId: row.owner_auth_user_id,
              role: 'workbook_xlsx',
              readonlyPreview: options.readonlyPreview,
            })
            const convertedWorkbook = await convertXlsxToPdf({
              buffer: workbookArtifact.buffer,
              filename: workbookArtifact.filename,
              pdfFontPath: this.host.pdfFontPath,
              readPdfFile: this.host.readPdfFile,
            })
            segments.push(convertedWorkbook.pdfBuffer)
          } catch (error) {
            warnings.push(
              error instanceof XlsxConversionError
                ? error.message
                : `《报销明细.xlsx》转印 PDF 失败，请单独下载查看：${errorText(error)}`,
            )
          }

          // ③ 归档《报销附件.pdf》（已含全部原始发票与单张 PDF/图片发票附件；旧版非标准 A4 归档自动重建）
          const mergedArtifact = await this.ensureSubmissionArtifactBuffer({
            submissionId,
            batchId: row.batch_id,
            ownerAuthUserId: row.owner_auth_user_id,
            role: 'merged_pdf',
            readonlyPreview: options.readonlyPreview,
            submittedAt: row.submitted_at,
          })
          segments.push(mergedArtifact.buffer)

          // ④ 其他整单级 PDF/图片/表格附件 + 单张发票下未进入《报销附件.pdf》的 .xlsx 表格附件
          const activeAttachments = detail.attachments.filter((att) => att.status === 'active')
          const batchLevelMergeable = activeAttachments.filter(
            (att) => !att.batch_item_id && isPdfMergeableMediaType(att.media_type),
          )
          for (let i = 0; i < batchLevelMergeable.length; i += 1) {
            segments.push(
              await this.buildBatchLevelAttachmentSegment(batchLevelMergeable[i]!, i, batchLevelMergeable.length, {
                inMemoryOnly: options.readonlyPreview,
              }),
            )
          }

          const xlsxAttachments = activeAttachments.filter((att) => att.media_type === XLSX_MEDIA_TYPE)
          for (const att of xlsxAttachments) {
            try {
              const buffer = await this.readFileImpl()(att.stored_path)
              const converted = await convertXlsxToPdf({
                buffer,
                filename: att.original_filename,
                pdfFontPath: this.host.pdfFontPath,
                readPdfFile: this.host.readPdfFile,
              })
              segments.push(converted.pdfBuffer)
            } catch (error) {
              warnings.push(
                error instanceof XlsxConversionError
                  ? error.message
                  : `表格附件 ${att.original_filename} 无法转换为 PDF，已跳过合并，请单独下载`,
              )
            }
          }

          const unsupportedAttachments = activeAttachments.filter(
            (att) => !isPdfMergeableMediaType(att.media_type) && att.media_type !== XLSX_MEDIA_TYPE,
          )
          for (const att of unsupportedAttachments) {
            warnings.push(`附件 ${att.original_filename}（当前格式不支持自动合并转 PDF）已跳过合并，请单独下载`)
          }
        }
      } else {
        warnings.push(`该报销单物理附件已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限清理，本次仅打印飞书《费用报销审批单》。`)
      }

      if (!segments.length) {
        throw new HttpError(409, '该报销单当前没有可打印的 PDF 内容')
      }

      const assembledBuffer = await assemblePdfSegmentsLossless(segments, {
        inMemoryOnly: Boolean(options.readonlyPreview),
      })
      const finalBuffer = await applyPrintViewerPreferences(assembledBuffer, {
        inMemoryOnly: Boolean(options.readonlyPreview),
      })
      const label = summary.serialNumber || summary.batchTitle || submissionId
      return {
        buffer: finalBuffer,
        filename: `报销合并打印-${label}.pdf`,
        warnings: [...new Set(warnings)],
      }
    } finally {
      this.releaseReadLock(submissionId)
    }
  }

  async getDownloadableFile(input: {
    submissionId: string
    category: 'artifact' | 'invoice' | 'attachment'
    fileId: string
    actor: ExpensesActor
    readonlyPreview?: boolean
  }): Promise<{ buffer: Buffer; filename: string; mediaType: string; isNativeInline: boolean }> {
    this.acquireReadLock(input.submissionId)
    try {
      const { row } = this.requireAccessibleRow(input.submissionId, input.actor)
      const summary = this.toSummary(row, input.actor)
      if (summary.archiveStatus === 'pruned') {
        throw new HttpError(409, `该报销单已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，物理附件已归档清理`)
      }
      const detail = this.hasRepositoryHistorySupport()
        ? this.host.repository.getHistoryBatchExportDetail(row.batch_id)
        : undefined
      if (!detail || detail.batch.owner_auth_user_id !== row.owner_auth_user_id) {
        throw new HttpError(404, '未找到该报销单的归档文件')
      }

      if (input.category === 'artifact') {
        if (input.fileId !== 'merged_pdf' && input.fileId !== 'workbook_xlsx') {
          throw new HttpError(404, '未找到该归档文件')
        }
        const artifact = await this.ensureSubmissionArtifactBuffer({
          submissionId: input.submissionId,
          batchId: row.batch_id,
          ownerAuthUserId: row.owner_auth_user_id,
          role: input.fileId,
          readonlyPreview: input.readonlyPreview,
          submittedAt: row.submitted_at,
        })
        return {
          ...artifact,
          isNativeInline: input.fileId === 'merged_pdf',
        }
      }

      const rootDir = resolve(this.host.storageDir)
      if (input.category === 'invoice') {
        const item = detail.items.find((entry) => entry.id === input.fileId && entry.classification_status !== 'deleting')
        if (!item) throw new HttpError(404, '未找到该发票文件')
        if (!isPathInside(rootDir, resolve(item.stored_path))) {
          throw new HttpError(409, '发票文件路径无效')
        }
        return {
          buffer: await this.readFileImpl()(item.stored_path),
          filename: item.original_filename,
          mediaType: item.media_type,
          isNativeInline: isPdfMergeableMediaType(item.media_type),
        }
      }

      if (input.category === 'attachment') {
        const attachment = detail.attachments.find((entry) => entry.id === input.fileId && entry.status === 'active')
        if (!attachment) throw new HttpError(404, '未找到该附件文件')
        if (!isPathInside(rootDir, resolve(attachment.stored_path))) {
          throw new HttpError(409, '附件文件路径无效')
        }
        return {
          buffer: await this.readFileImpl()(attachment.stored_path),
          filename: attachment.original_filename,
          mediaType: attachment.media_type,
          isNativeInline: isPdfMergeableMediaType(attachment.media_type),
        }
      }

      throw new HttpError(404, '未找到该文件')
    } finally {
      this.releaseReadLock(input.submissionId)
    }
  }
}
