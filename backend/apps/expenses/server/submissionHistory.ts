import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, rmdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import ExcelJS from 'exceljs'
import { PDFDocument, rgb } from 'pdf-lib'
import sharp from 'sharp'
import type { ExpensesActor } from './auth.js'
import { buildExpenseWorkbook, buildFeishuExpensePdf, exportRows, isPathInside, isPdfMergeableMediaType, planExpensePdfPagination, reimbursementDate, removeStoredBatchFiles } from './expensesFields.js'
import { errorText, type FeishuApi } from './feishuApi.js'
import { buildFeishuApprovalFormPdf } from './feishuApprovalPdf.js'
import { text } from './feishuDefinitionModel.js'
import type { CredentialScope } from './feishuCredentialVersions.js'
import type { FeishuConnection, InboxRow, SubmissionFileRow, SubmissionRow } from './feishuTypes.js'
import { HttpError } from './httpError.js'
import { assemblePdfSegmentsLossless, buildLosslessPdfSegment, embedSubsettedAnnotationFont } from './pdfLosslessMerge.js'
import { capturePdfSourceBaseline } from './pdfMergeFinalGate.js'
import { loadPdfFontBundle, sanitizePdfText } from './pdfTextUtils.js'
import type { AuditActor, BatchAttachmentForExport, BatchItemForExport, PdfExportSettings, Repository } from './repository.js'
import { convertXlsxToPdf, XlsxConversionError } from './xlsxToPdf.js'

export const MAX_ARCHIVED_SUBMISSION_COUNT = 6

const XLSX_MEDIA_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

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
  totalAmountCents: number
  invoiceCount: number
  submittedAt: string
  statusUpdatedAt: string
  detailPrunedAt?: string
}

export interface HistorySubmitterOption {
  authUserId: string
  displayName: string
  username: string
  count: number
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
    const summaryData = parseArchiveSummary(row.archive_summary_json)
    const fallbackCount = summaryData?.invoices.length ?? 0
    return {
      id: row.id,
      connectionId: row.connection_id,
      connectionName: row.connection_name,
      batchId: row.batch_id,
      batchTitle: row.batch_title || '报销申请',
      submittedBy: {
        authUserId: row.owner_auth_user_id,
        displayName: row.actor_display_name || row.actor_username || '未知用户',
        username: row.actor_username,
      },
      isOwn: row.owner_auth_user_id === actor.authUserId,
      status,
      archiveStatus,
      ...(row.serial_number ? { serialNumber: row.serial_number } : {}),
      ...(status === 'returned' && row.return_reason ? { returnReason: row.return_reason } : {}),
      totalAmountCents: row.total_amount_cents,
      invoiceCount: row.invoice_count || fallbackCount,
      submittedAt: row.submitted_at,
      statusUpdatedAt: row.event_updated_at || row.submitted_at,
      ...(row.detail_pruned_at ? { detailPrunedAt: row.detail_pruned_at } : {}),
    }
  }

  private requireAccessibleRow(submissionId: string, actor: ExpensesActor): { row: HistoryQueryRow; rawSubmission: SubmissionRow } {
    const row = this.queryRows('and s.id = ?', [submissionId])[0]
    if (!row || (!actor.isPlatformAdmin && row.owner_auth_user_id !== actor.authUserId)) {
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
    const storedPath = resolve(batchDir, `archived-${id}-${input.originalFilename}`)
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
        const archiveSummary = JSON.stringify(buildArchiveSummaryFromDetail(detail))
        this.host.db
          .prepare('update expenses_feishu_submissions set archive_summary_json = ? where id = ? and owner_auth_user_id = ?')
          .run(archiveSummary, input.submissionId, input.ownerAuthUserId)
      }

      const readPdfFile = this.readFileImpl()
      let mergedPdf = input.mergedPdfBuffer
      let workbookXlsx = input.workbookXlsxBuffer

      if ((!mergedPdf || !workbookXlsx) && detail) {
        const pdfPlan = await planExpensePdfPagination(detail, readPdfFile)
        if (!workbookXlsx) {
          workbookXlsx = await buildExpenseWorkbook(detail, { pdfPlan })
        }
        if (!mergedPdf) {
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

      const candidates = rows.slice(MAX_ARCHIVED_SUBMISSION_COUNT)
      for (const row of candidates) {
        if (row.detail_pruned_at) continue
        const status = mapSubmissionStatus(row.event_status, row.return_task_id)
        if (status === 'returned') continue
        const activeRevision = this.host.db
          .prepare("select 1 from expenses_feishu_revisions where source_submission_id = ? and status in ('copying','draft','processing','unknown') limit 1")
          .get(row.id)
        if (activeRevision) continue
        if (this.isReadLocked(row.id)) continue

        if (!row.archive_summary_json.trim()) {
          const detail = this.host.repository.getHistoryBatchExportDetail(row.batch_id)
          if (detail) {
            const summaryJson = JSON.stringify(buildArchiveSummaryFromDetail(detail))
            this.host.db
              .prepare('update expenses_feishu_submissions set archive_summary_json = ? where id = ? and owner_auth_user_id = ?')
              .run(summaryJson, row.id, ownerAuthUserId)
          }
        }

        const rawSub = this.host.db
          .prepare('select batch_id from expenses_feishu_submissions where id = ?')
          .get(row.id) as { batch_id: string } | undefined
        const revisionBatches = (
          this.host.db
            .prepare("select batch_id from expenses_feishu_revisions where source_submission_id = ? and status = 'submitted'")
            .all(row.id) as Array<{ batch_id: string }>
        ).map((r) => r.batch_id)
        const batchIds = [...new Set([row.batch_id, rawSub?.batch_id ?? '', ...revisionBatches].filter(Boolean))]

        await this.removeBatchIdsSafely({
          batchIds,
          ownerAuthUserId,
          submissionId: row.id,
          prunedAt: this.host.now().toISOString(),
          actor: actor ?? null,
          summary: `超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，已归档清理物理附件：${row.id}`,
        })
      }
    }

    const next = this.pruneChain.then(run, run)
    this.pruneChain = next.catch(() => undefined)
    await next
  }

  listHistorySubmissions(actor: ExpensesActor, filterOwnerAuthUserId?: string): {
    submissions: HistorySubmissionSummary[]
    submitters?: HistorySubmitterOption[]
  } {
    const allRows = actor.isPlatformAdmin
      ? this.queryRows('', [])
      : this.queryRows('and s.owner_auth_user_id = ?', [actor.authUserId])

    const allSummaries = allRows.map((row) => this.toSummary(row, actor))
    const normalizedFilter = text(filterOwnerAuthUserId)
    const filtered = actor.isPlatformAdmin && normalizedFilter
      ? allSummaries.filter((entry) => entry.submittedBy.authUserId === normalizedFilter)
      : allSummaries

    if (!actor.isPlatformAdmin) {
      return { submissions: filtered }
    }

    const submitterMap = new Map<string, HistorySubmitterOption>()
    for (const entry of allSummaries) {
      const existing = submitterMap.get(entry.submittedBy.authUserId)
      if (existing) {
        existing.count += 1
      } else {
        submitterMap.set(entry.submittedBy.authUserId, {
          authUserId: entry.submittedBy.authUserId,
          displayName: entry.submittedBy.displayName,
          username: entry.submittedBy.username,
          count: 1,
        })
      }
    }

    return {
      submissions: filtered,
      submitters: [...submitterMap.values()].sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-CN')),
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
      const workbook = new ExcelJS.Workbook()
      // @ts-expect-error ExcelJS load accepts Node Buffer at runtime
      await workbook.xlsx.load(buffer)
      const hasSheetWithData = workbook.worksheets.some((sheet) => {
        if (sheet.state === 'hidden' || sheet.state === 'veryHidden') return false
        let found = false
        sheet.eachRow({ includeEmpty: false }, (row) => {
          if (found) return
          row.eachCell({ includeEmpty: false }, (cell) => {
            if (cell.value !== null && cell.value !== undefined && String(cell.value).trim() !== '') {
              found = true
            }
          })
        })
        return found
      })
      const result = hasSheetWithData
        ? { printable: true }
        : { printable: false, reason: `表格文件为空，无法转换为打印 PDF，请单独下载查看（${filename}）` }
      this.xlsxProbeCache.set(cacheKey, result)
      return result
    } catch {
      const result = {
        printable: false,
        reason: '表格文件已加密或损坏，无法自动转换为打印 PDF，请单独下载查看',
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

    const userIdsToResolve = new Set<string>()
    const applicantUserId = text(instance.user_id) || rawSubmission.feishu_user_id
    if (applicantUserId) userIdsToResolve.add(applicantUserId)

    const collectList = (value: unknown) => {
      if (!Array.isArray(value)) return
      for (const item of value) {
        if (item && typeof item === 'object') {
          const uid = text((item as Record<string, unknown>).user_id)
          if (uid) userIdsToResolve.add(uid)
        }
      }
    }
    collectList(instance.timeline)
    collectList(instance.task_list)

    const remoteNames = new Map<string, string>()
    let applicantDeptId = text(instance.department_id)
    let permissionDenied = false

    if (typeof this.host.api.getContactUser === 'function') {
      await Promise.all([...userIdsToResolve].map(async (uid) => {
        const needsUserLookup = !localNames.has(uid) || (uid === applicantUserId && !text(instance.department_name) && !applicantDeptId)
        if (!needsUserLookup) return
        const lookup = await this.host.api.getContactUser!(connection, uid)
        if (lookup.permissionDenied) permissionDenied = true
        if (lookup.data?.name) remoteNames.set(uid, lookup.data.name)
        if (uid === applicantUserId && !applicantDeptId && lookup.data?.departmentIds.length) {
          applicantDeptId = lookup.data.departmentIds[0]!
        }
      }))
    }

    let departmentDisplay = text(instance.department_name)
    if (!departmentDisplay && applicantDeptId && typeof this.host.api.getContactDepartment === 'function') {
      const deptLookup = await this.host.api.getContactDepartment(connection, applicantDeptId)
      if (deptLookup.permissionDenied) permissionDenied = true
      if (deptLookup.data?.name) departmentDisplay = deptLookup.data.name
    }

    if (permissionDenied) {
      warnings.push('飞书应用暂未授权读取通讯录姓名或部门，部分审批节点以用户 ID 显示；管理员可在飞书开放平台开通通讯录只读权限后自动补全，不影响正常打印。')
    }

    const resolveUserName = (userId: string, openId?: string) => {
      if (userId) {
        const name = localNames.get(userId) || remoteNames.get(userId)
        if (name) return name
        if (userId === applicantUserId) {
          return rawSubmission.actor_display_name || rawSubmission.actor_username || `飞书用户 (${userId})`
        }
        return `飞书用户 (${userId})`
      }
      return openId ? `飞书用户 (${openId})` : '审批人'
    }

    const applicantDisplayName =
      localNames.get(applicantUserId) ||
      remoteNames.get(applicantUserId) ||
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

      // Best-effort lightweight probe for Feishu approval & contact permissions without blocking local archive view.
      try {
        const { scope, connection } = this.host.submittedReader(rawSubmission)
        const instance = await this.host.api.getApprovalInstance(connection, rawSubmission.instance_code)
        if (!text(instance.approval_code) || text(instance.approval_code) === scope.approvalCode) {
          const identityCtx = await this.resolveApprovalIdentityContext(connection, rawSubmission, instance)
          printWarnings.push(...identityCtx.warnings)
        }
      } catch {
        printWarnings.push('当前暂时无法实时连接飞书读取审批流详情，点击打印飞书审批单时将重试拉取。')
      }

      const approvalFormEntry: HistoryFileEntry = {
        id: 'approval_form',
        category: 'approval_form',
        role: 'approval_form',
        batchItemId: null,
        filename: '费用报销审批单.pdf',
        mediaType: 'application/pdf',
        sizeBytes: 0,
        printable: true,
        available: true,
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
          printableFiles: [approvalFormEntry],
          standaloneFiles,
          invoiceFiles,
          invoices,
          printWarnings: [
            ...printWarnings,
            `该报销单已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限，本地物理附件已清理，仍可在线打印飞书《费用报销审批单》。`,
          ],
        }
      }

      const batchDetail = this.hasRepositoryHistorySupport()
        ? this.host.repository.getHistoryBatchExportDetail(row.batch_id)
        : undefined
      if (!batchDetail) {
        return {
          submission: { ...summary, archiveStatus: 'pruned' },
          printableFiles: [approvalFormEntry],
          standaloneFiles: [],
          invoiceFiles: [],
          invoices: archiveSummary?.invoices ?? [],
          printWarnings: [...printWarnings, '原始报销批次文件不可用，当前仅支持在线打印飞书《费用报销审批单》。'],
        }
      }

      const storedFiles = this.host.db
        .prepare('select * from expenses_submission_files where batch_id = ?')
        .all(row.batch_id) as unknown as SubmissionFileRow[]
      const mergedPdfRow = storedFiles.find((file) => file.role === 'merged_pdf')
      const workbookRow = storedFiles.find((file) => file.role === 'workbook_xlsx')

      const invoices = buildArchiveSummaryFromDetail(batchDetail).invoices
      const printableFiles: HistoryFileEntry[] = [approvalFormEntry]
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
  }): Promise<{ buffer: Buffer; filename: string; mediaType: string }> {
    const existing = this.host.db
      .prepare('select * from expenses_submission_files where batch_id = ? and role = ?')
      .get(input.batchId, input.role) as unknown as SubmissionFileRow | undefined

    if (existing) {
      const rootDir = resolve(this.host.storageDir)
      if (!isPathInside(rootDir, resolve(existing.stored_path))) {
        throw new HttpError(409, '归档文件路径无效')
      }
      const buffer = await this.readFileImpl()(existing.stored_path)
      return { buffer, filename: existing.original_filename, mediaType: existing.media_type }
    }

    const detail = this.hasRepositoryHistorySupport()
      ? this.host.repository.getHistoryBatchExportDetail(input.batchId)
      : undefined
    if (!detail) {
      throw new HttpError(404, '未找到该报销单的归档文件')
    }

    const readPdfFile = this.readFileImpl()
    const pdfPlan = await planExpensePdfPagination(detail, readPdfFile)
    const buffer = input.role === 'workbook_xlsx'
      ? await buildExpenseWorkbook(detail, { pdfPlan })
      : await buildFeishuExpensePdf(detail, {
          exportDate: reimbursementDate(this.host.now()),
          pdfExportSettings: this.host.repository.getPdfExportSettings(),
          pdfFontPath: this.host.pdfFontPath,
          readPdfFile,
        })
    const filename = input.role === 'workbook_xlsx' ? '报销明细.xlsx' : '报销附件.pdf'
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
      const { scope, connection } = this.host.submittedReader(rawSubmission)
      let instance: Record<string, unknown>
      try {
        instance = await this.host.api.getApprovalInstance(connection, rawSubmission.instance_code)
      } catch (error) {
        throw new HttpError(502, `读取飞书审批单失败，请稍后重试：${errorText(error)}`)
      }
      const remoteApprovalCode = text(instance.approval_code)
      if (remoteApprovalCode && remoteApprovalCode !== scope.approvalCode) {
        throw new HttpError(409, '飞书返回的审批流程定义与历史记录不匹配')
      }
      const remoteApplicantId = text(instance.user_id || instance.open_id)
      if (remoteApplicantId && scope.feishuUserId && remoteApplicantId !== scope.feishuUserId) {
        throw new HttpError(409, '飞书返回的审批发起人与历史记录不匹配')
      }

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
  ): Promise<Buffer> {
    const buffer = await this.readFileImpl()(attachment.stored_path)
    const { fontBytes, hasGlyph } = await loadPdfFontBundle(this.host.pdfFontPath, this.host.readPdfFile)
    const safeName = sanitizePdfText(attachment.original_filename, hasGlyph).trim() || attachment.original_filename

    if (attachment.media_type === 'application/pdf') {
      const baselines = await capturePdfSourceBaseline(buffer, {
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
      })
      return segment.segmentBytes
    }

    // Image attachment -> A4 portrait/landscape proportional embed
    const normalized = await sharp(buffer, { limitInputPixels: 40_000_000 })
      .rotate()
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 88, mozjpeg: true })
      .toBuffer()
    const segmentDoc = await PDFDocument.create()
    const image = await segmentDoc.embedJpg(normalized)
    const isLandscape = image.width > image.height * 1.15
    const pageWidth = isLandscape ? 841.89 : 595.28
    const pageHeight = isLandscape ? 595.28 : 841.89
    const footerHeight = 32
    const maxDrawWidth = pageWidth - 40
    const maxDrawHeight = pageHeight - footerHeight - 30
    const scale = Math.min(maxDrawWidth / image.width, maxDrawHeight / image.height)
    const drawWidth = image.width * scale
    const drawHeight = image.height * scale
    const label = `整单附件 · ${safeName} (${index + 1}/${totalCount})`
    const font = await embedSubsettedAnnotationFont(segmentDoc, fontBytes, [label])
    const page = segmentDoc.addPage([pageWidth, pageHeight])
    page.drawImage(image, {
      x: (pageWidth - drawWidth) / 2,
      y: footerHeight + (maxDrawHeight - drawHeight) / 2 + 12,
      width: drawWidth,
      height: drawHeight,
    })
    page.drawText(label, { x: 20, y: 12, size: 8.5, font, color: rgb(0.28, 0.31, 0.35) })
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

      // ① 飞书《费用报销审批单》PDF（勾选时必须严格拉取成功）
      if (options.includeApprovalForm) {
        const approvalResult = await this.buildApprovalFormPdf(submissionId, actor)
        segments.push(approvalResult.buffer)
        warnings.push(...approvalResult.warnings)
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

          // ③ 归档《报销附件.pdf》（已含全部原始发票与单张 PDF/图片发票附件）
          const mergedArtifact = await this.ensureSubmissionArtifactBuffer({
            submissionId,
            batchId: row.batch_id,
            ownerAuthUserId: row.owner_auth_user_id,
            role: 'merged_pdf',
            readonlyPreview: options.readonlyPreview,
          })
          segments.push(mergedArtifact.buffer)

          // ④ 其他整单级 PDF/图片/表格附件 + 单张发票下未进入《报销附件.pdf》的 .xlsx 表格附件
          const activeAttachments = detail.attachments.filter((att) => att.status === 'active')
          const batchLevelMergeable = activeAttachments.filter(
            (att) => !att.batch_item_id && isPdfMergeableMediaType(att.media_type),
          )
          for (let i = 0; i < batchLevelMergeable.length; i += 1) {
            segments.push(
              await this.buildBatchLevelAttachmentSegment(batchLevelMergeable[i]!, i, batchLevelMergeable.length),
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
        }
      } else {
        warnings.push(`该报销单物理附件已超出最近 ${MAX_ARCHIVED_SUBMISSION_COUNT} 笔保留上限清理，本次仅打印飞书《费用报销审批单》。`)
      }

      if (!segments.length) {
        throw new HttpError(409, '该报销单当前没有可打印的 PDF 内容')
      }

      const finalBuffer = await assemblePdfSegmentsLossless(segments)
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
