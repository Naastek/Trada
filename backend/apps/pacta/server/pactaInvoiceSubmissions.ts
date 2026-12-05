import { createHash, randomUUID } from 'node:crypto'
import path from 'node:path'
import express from 'express'
import type { Pool, QueryResultRow } from 'pg'
import {
  INVOICE_RETURN_REASON_LABELS,
  sanitizePactaInvoicePreviewPayload,
  type InvoiceReturnReasonCode,
  type PactaInvoicePreviewPayload,
  type PactaInvoicePreviewRecognitionClient,
  type PactaSubmissionKind,
  type PactaSubmissionLinkKind,
  type PactaSubmissionStatus,
} from '@trada/core-db/pacta-fulfillment'
import { nextPactaCode, saveAndUpsertFolioFile } from '@trada/core-db/folio-master'
import { requireActor, requirePermission, type AuthenticatedRequest, type PactaActor } from './auth.js'
import type { PactaFileStorage } from './fileStorage.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import { assertActorCanAccessBusinessCostFully } from './pactaUnifiedCosts.js'

const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024
const ALLOWED_INVOICE_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg'])
const VALID_SUBMISSION_KINDS = new Set<PactaSubmissionKind>(['sale_invoice', 'purchase_invoice', 'freight_invoice'])
const VALID_LINK_KINDS = new Set<PactaSubmissionLinkKind>([
  'dispatch_batch',
  'fulfillment_line',
  'vehicle_group',
  'folio_contract',
  'other_cost_item',
])

export interface PactaSubmissionLinkInput {
  linkKind: PactaSubmissionLinkKind
  targetId: string
}

/**
 * Strictly zero-amount Pacta invoice submission view.
 * NEVER includes any amount, tax, unitPrice, margin, or free-text financial note.
 */
export interface PactaInvoiceSubmissionView {
  id: string
  code: string
  submissionKind: PactaSubmissionKind
  fileName: string
  mimeType: string
  byteSize: number
  fileSha256: string
  customerGroupId: string | null
  counterpartyEntityId: string | null
  status: PactaSubmissionStatus
  submitterNote: string
  returnReasonCode: InvoiceReturnReasonCode | null
  returnReasonLabel: string | null
  /** 1B strictly zero-amount preview recognition (invoiceNumber / issueDate / sellerName / buyerName only) */
  previewRecognition: PactaInvoicePreviewPayload | null
  submittedByAuthUserId: string
  submittedByDisplayName: string | null
  reviewedAt: string | null
  createdAt: string
  updatedAt: string
  links: Array<{ linkKind: PactaSubmissionLinkKind; targetId: string }>
}

function matchesMagic(buffer: Buffer, mimeType: string): boolean {
  if (mimeType === 'application/pdf') return buffer.subarray(0, 5).equals(Buffer.from('%PDF-'))
  if (mimeType === 'image/png') {
    return buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  }
  if (mimeType === 'image/jpeg') {
    return buffer.length >= 4 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer.at(-2) === 0xff && buffer.at(-1) === 0xd9
  }
  return false
}

function extForMime(mimeType: string): string {
  if (mimeType === 'application/pdf') return '.pdf'
  if (mimeType === 'image/png') return '.png'
  return '.jpg'
}

function decodeValidatedInvoiceFile(input: { base64: unknown; mimeType: unknown; fileName: unknown }): {
  buffer: Buffer
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  fileName: string
  sha256: string
} {
  const mimeType = typeof input.mimeType === 'string' ? input.mimeType.trim().toLowerCase() : ''
  if (!ALLOWED_INVOICE_MIME.has(mimeType)) {
    throw new HttpError(400, '仅支持上传 PDF、PNG 或 JPEG 格式发票文件')
  }
  const base64 = typeof input.base64 === 'string' ? input.base64.trim() : ''
  if (!base64 || !/^[A-Za-z0-9+/]*={0,2}$/.test(base64) || base64.length % 4 !== 0) {
    throw new HttpError(400, '发票文件内容不是有效的 Base64')
  }
  const buffer = Buffer.from(base64, 'base64')
  if (buffer.length === 0 || buffer.length > MAX_INVOICE_FILE_BYTES) {
    throw new HttpError(413, '发票文件大小须在 1 字节至 10 MB 之间')
  }
  if (!matchesMagic(buffer, mimeType)) {
    throw new HttpError(400, '发票文件内容与声明的文件类型不匹配')
  }
  const rawName = typeof input.fileName === 'string' && input.fileName.trim() ? path.basename(input.fileName.trim()) : `invoice${extForMime(mimeType)}`
  const fileName = rawName.slice(0, 200)
  const sha256 = createHash('sha256').update(buffer).digest('hex')
  return {
    buffer,
    mimeType: mimeType as 'application/pdf' | 'image/png' | 'image/jpeg',
    fileName,
    sha256,
  }
}

function toIso(value: Date | string | null | undefined): string {
  if (!value) return new Date().toISOString()
  return value instanceof Date ? value.toISOString() : String(value)
}

export class PactaInvoiceSubmissionStore {
  constructor(
    private readonly pool: Pool,
    private readonly pactaStore: PactaStore,
    private readonly fileStorage: PactaFileStorage,
    private readonly options: {
      storageDir?: string
      folioStorageDir?: string
      invoicePreviewClient?: PactaInvoicePreviewRecognitionClient
    } = {},
  ) {}

  /**
   * P0-1: Validates EVERY linked target object individually: must exist, be non-deleted,
   * and lie within the current actor's Pacta data scope.
   */
  private async validateLinksIndividually(
    actor: PactaActor,
    rawLinks: unknown,
  ): Promise<{
    links: PactaSubmissionLinkInput[]
    derivedCustomerGroupId: string | null
    derivedCounterpartyEntityId: string | null
  }> {
    if (!Array.isArray(rawLinks) || rawLinks.length === 0) {
      throw new HttpError(400, '提交发票必须至少关联一个订单批次、履约明细行、车次或合同')
    }
    if (rawLinks.length > 50) {
      throw new HttpError(400, '单次发票投递最多关联 50 个对象')
    }

    const dedup = new Map<string, PactaSubmissionLinkInput>()
    let derivedCustomerGroupId: string | null = null
    let derivedCounterpartyEntityId: string | null = null

    for (const item of rawLinks) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw new HttpError(400, '关联对象格式无效')
      }
      const rec = item as Record<string, unknown>
      const linkKind = typeof rec.linkKind === 'string' ? rec.linkKind.trim() : ''
      const targetId = typeof rec.targetId === 'string' ? rec.targetId.trim() : ''
      if (!VALID_LINK_KINDS.has(linkKind as PactaSubmissionLinkKind) || !targetId) {
        throw new HttpError(400, '关联对象的 linkKind 或 targetId 无效')
      }
      const typedKind = linkKind as PactaSubmissionLinkKind
      const key = `${typedKind}:${targetId}`
      if (dedup.has(key)) continue

      if (typedKind === 'dispatch_batch') {
        const batch = await this.pactaStore.getDispatchBatch(actor, targetId)
        if (!derivedCustomerGroupId && batch.customerGroupId) derivedCustomerGroupId = batch.customerGroupId
        if (!derivedCounterpartyEntityId && batch.customerEntityId) derivedCounterpartyEntityId = batch.customerEntityId
      } else if (typedKind === 'fulfillment_line') {
        const lineRow = (
          await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
            `SELECT fl.dispatch_batch_id
             FROM pacta.fulfillment_lines fl
             JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
             WHERE fl.id = $1 AND db.deleted_at IS NULL`,
            [targetId],
          )
        ).rows[0]
        if (!lineRow) throw new HttpError(404, `关联履约明细行 ${targetId} 不存在或已删除`)
        const batch = await this.pactaStore.getDispatchBatch(actor, lineRow.dispatch_batch_id)
        if (!derivedCustomerGroupId && batch.customerGroupId) derivedCustomerGroupId = batch.customerGroupId
        if (!derivedCounterpartyEntityId && batch.customerEntityId) derivedCounterpartyEntityId = batch.customerEntityId
      } else if (typedKind === 'vehicle_group') {
        const vgRow = (
          await this.pool.query<QueryResultRow & { dispatch_batch_id: string }>(
            `SELECT vg.dispatch_batch_id
             FROM pacta.vehicle_groups vg
             JOIN pacta.dispatch_batches db ON db.id = vg.dispatch_batch_id
             WHERE vg.id = $1 AND db.deleted_at IS NULL`,
            [targetId],
          )
        ).rows[0]
        if (!vgRow) throw new HttpError(404, `关联车次 ${targetId} 不存在或已删除`)
        const batch = await this.pactaStore.getDispatchBatch(actor, vgRow.dispatch_batch_id)
        if (!derivedCustomerGroupId && batch.customerGroupId) derivedCustomerGroupId = batch.customerGroupId
      } else if (typedKind === 'folio_contract') {
        const contractRow = (
          await this.pool.query<QueryResultRow & { id: string; customer_group_id: string | null; status: string }>(
            `SELECT id, customer_group_id, status FROM folio.contracts WHERE id = $1 AND status <> 'deleted'`,
            [targetId],
          )
        ).rows[0]
        if (!contractRow) throw new HttpError(404, `关联合同 ${targetId} 不存在或已删除`)
        // Check actor customer group scope for non-global Pacta actors
        if (
          !actor.isPlatformAdmin &&
          !(actor.permissionKeys ?? []).includes('pacta.customer_scope.all') &&
          contractRow.customer_group_id &&
          !actor.customerGroupIds.includes(contractRow.customer_group_id)
        ) {
          throw new HttpError(403, `无权关联客户集团范围外的合同 ${targetId}`)
        }
        if (!derivedCustomerGroupId && contractRow.customer_group_id) {
          derivedCustomerGroupId = contractRow.customer_group_id
        }
      } else if (typedKind === 'other_cost_item') {
        // Hard Constraint #6: Validate EVERY linked order/contract/deal of the business cost item
        const { derivedCustomerGroupId: costGroupId } = await assertActorCanAccessBusinessCostFully(
          this.pool,
          actor,
          targetId,
          '为该业务费用提交发票',
        )
        if (!derivedCustomerGroupId && costGroupId) {
          derivedCustomerGroupId = costGroupId
        }
      }

      dedup.set(key, { linkKind: typedKind, targetId })
    }

    return {
      links: [...dedup.values()],
      derivedCustomerGroupId,
      derivedCounterpartyEntityId,
    }
  }

  private async saveIsolatedInvoiceFile(
    actor: PactaActor,
    file: { buffer: Buffer; mimeType: string; fileName: string; sha256: string },
  ): Promise<{ folioFileId: string; storageKey: string }> {
    const storageKey = `ar_ap_inv_${randomUUID()}${extForMime(file.mimeType)}`
    if (this.options.storageDir) {
      const rec = await saveAndUpsertFolioFile(this.pool, {
        fileName: file.fileName,
        mimeType: file.mimeType,
        byteSize: file.buffer.length,
        sha256: file.sha256,
        storageKey,
        ownerAuthUserId: actor.authUserId,
        assetPurpose: 'ar_ap_invoice',
        storageDir: this.options.storageDir,
        mirrorStorageDirs: this.options.folioStorageDir ? [this.options.folioStorageDir] : [],
        bytes: file.buffer,
      })
      return { folioFileId: rec.id, storageKey: rec.storageKey }
    }

    this.fileStorage.saveFileBytes(storageKey, file.buffer)
    const id = randomUUID()
    await this.pool.query(
      `INSERT INTO folio.files (id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id, asset_purpose)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'ar_ap_invoice')`,
      [id, file.fileName, file.mimeType, file.buffer.length, file.sha256, storageKey, actor.authUserId],
    )
    return { folioFileId: id, storageKey }
  }

  private formatSubmission(
    row: QueryResultRow,
    links: Array<{ linkKind: PactaSubmissionLinkKind; targetId: string }>,
  ): PactaInvoiceSubmissionView {
    const reasonCode = row.return_reason_code ? (String(row.return_reason_code) as InvoiceReturnReasonCode) : null
    return {
      id: String(row.id),
      code: String(row.code),
      submissionKind: row.submission_kind as PactaSubmissionKind,
      fileName: String(row.file_name),
      mimeType: String(row.mime_type),
      byteSize: Number(row.byte_size),
      fileSha256: String(row.file_sha256),
      customerGroupId: row.customer_group_id ? String(row.customer_group_id) : null,
      counterpartyEntityId: row.counterparty_entity_id ? String(row.counterparty_entity_id) : null,
      status: row.status as PactaSubmissionStatus,
      submitterNote: String(row.submitter_note ?? ''),
      returnReasonCode: reasonCode,
      returnReasonLabel: reasonCode ? (INVOICE_RETURN_REASON_LABELS[reasonCode] ?? null) : null,
      // Double sanitize on read to guarantee 1B zero-amount invariant even for stored JSON
      previewRecognition: row.preview_recognition ? sanitizePactaInvoicePreviewPayload(row.preview_recognition) : null,
      submittedByAuthUserId: String(row.submitted_by_auth_user_id),
      submittedByDisplayName: row.submitted_by_display_name ? String(row.submitted_by_display_name) : null,
      reviewedAt: row.reviewed_at ? toIso(row.reviewed_at) : null,
      createdAt: toIso(row.created_at),
      updatedAt: toIso(row.updated_at),
      links,
    }
  }

  /**
   * 1B: Semi-assisted preview recognition returning ONLY non-financial identity fields
   * (invoiceNumber, invoiceCode, invoiceKind, issueDate, sellerName, buyerName).
   */
  async previewRecognizeInvoice(input: { base64: unknown; mimeType: unknown; fileName: unknown }): Promise<{
    preview: PactaInvoicePreviewPayload | null
    fileSha256: string
    duplicateWarning: string | null
    fallbackToManual: boolean
    warning: string | null
  }> {
    const file = decodeValidatedInvoiceFile(input)
    const dup = await this.pool.query<QueryResultRow & { code: string }>(
      `SELECT code FROM pacta.invoice_submissions WHERE file_sha256 = $1 AND is_active_submission = true LIMIT 1`,
      [file.sha256],
    )
    const duplicateWarning = dup.rowCount ? `该发票文件已存在活跃投递记录（${dup.rows[0]!.code}），请勿重复提交` : null

    if (!this.options.invoicePreviewClient) {
      return {
        preview: null,
        fileSha256: file.sha256,
        duplicateWarning,
        fallbackToManual: true,
        warning: '发票识别服务未配置，可直接核对原件后提交',
      }
    }

    try {
      const rawPreview = await this.options.invoicePreviewClient.recognizePreview({
        base64: file.buffer.toString('base64'),
        fileName: file.fileName,
        mimeType: file.mimeType,
      })
      // Enforce second allowlist pass on Pacta side
      const sanitized = sanitizePactaInvoicePreviewPayload(rawPreview)
      return {
        preview: sanitized,
        fileSha256: file.sha256,
        duplicateWarning,
        fallbackToManual: false,
        warning: null,
      }
    } catch (err) {
      return {
        preview: null,
        fileSha256: file.sha256,
        duplicateWarning,
        fallbackToManual: true,
        warning: err instanceof Error ? err.message : '发票识别暂不可用，可直接核对原件后提交',
      }
    }
  }

  /**
   * P0-1: Strictly lists ONLY submissions created by `actor.authUserId` (never shows subordinates' or peers' invoice originals!).
   */
  async listOwnSubmissions(actor: PactaActor): Promise<PactaInvoiceSubmissionView[]> {
    const rows = (
      await this.pool.query<QueryResultRow>(
        `SELECT s.*, f.file_name, f.mime_type, f.byte_size
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         WHERE s.submitted_by_auth_user_id = $1
         ORDER BY s.created_at DESC`,
        [actor.authUserId],
      )
    ).rows

    if (rows.length === 0) return []
    const ids = rows.map((r) => String(r.id))
    const ph = ids.map((_, i) => `$${i + 1}`).join(', ')
    const linkRows = (
      await this.pool.query<QueryResultRow>(
        `SELECT submission_id, link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id IN (${ph})`,
        ids,
      )
    ).rows
    const linksBySub = new Map<string, Array<{ linkKind: PactaSubmissionLinkKind; targetId: string }>>()
    for (const l of linkRows) {
      const list = linksBySub.get(String(l.submission_id)) ?? []
      list.push({ linkKind: l.link_kind as PactaSubmissionLinkKind, targetId: String(l.target_id) })
      linksBySub.set(String(l.submission_id), list)
    }

    return rows.map((r) => this.formatSubmission(r, linksBySub.get(String(r.id)) ?? []))
  }

  async getOwnSubmission(actor: PactaActor, submissionId: string): Promise<PactaInvoiceSubmissionView> {
    const row = (
      await this.pool.query<QueryResultRow>(
        `SELECT s.*, f.file_name, f.mime_type, f.byte_size
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         WHERE s.id = $1`,
        [submissionId],
      )
    ).rows[0]
    if (!row) throw new HttpError(404, '发票投递单不存在')
    // P0-1: Strict submitter-only access (even managers cannot view subordinates' invoice originals!)
    if (String(row.submitted_by_auth_user_id) !== actor.authUserId) {
      throw new HttpError(403, '仅发票提交人本人可查看或下载该发票原件')
    }
    const linkRows = (
      await this.pool.query<QueryResultRow>(
        `SELECT link_kind, target_id FROM pacta.invoice_submission_links WHERE submission_id = $1`,
        [submissionId],
      )
    ).rows
    return this.formatSubmission(
      row,
      linkRows.map((l) => ({ linkKind: l.link_kind as PactaSubmissionLinkKind, targetId: String(l.target_id) })),
    )
  }

  async downloadOwnSubmissionFile(actor: PactaActor, submissionId: string): Promise<{
    data: Uint8Array
    mimeType: string
    fileName: string
  }> {
    const row = (
      await this.pool.query<QueryResultRow>(
        `SELECT s.submitted_by_auth_user_id, f.file_name, f.mime_type, f.storage_key
         FROM pacta.invoice_submissions s
         JOIN folio.files f ON f.id = s.folio_file_id
         WHERE s.id = $1`,
        [submissionId],
      )
    ).rows[0]
    if (!row) throw new HttpError(404, '发票投递单不存在')
    // P0-1: Strict submitter-only file download
    if (String(row.submitted_by_auth_user_id) !== actor.authUserId) {
      throw new HttpError(403, '仅发票提交人本人可预览或下载该发票原件')
    }
    const data = this.fileStorage.readFileBytes(String(row.storage_key), '发票原件文件不存在')
    return {
      data,
      mimeType: String(row.mime_type),
      fileName: String(row.file_name),
    }
  }

  async createSubmission(
    actor: PactaActor,
    body: {
      submissionKind?: unknown
      base64?: unknown
      mimeType?: unknown
      fileName?: unknown
      links?: unknown
      submitterNote?: unknown
      previewRecognition?: unknown
      runPreviewRecognize?: unknown
    },
  ): Promise<PactaInvoiceSubmissionView> {
    const submissionKind = typeof body.submissionKind === 'string' ? body.submissionKind.trim() : ''
    if (!VALID_SUBMISSION_KINDS.has(submissionKind as PactaSubmissionKind)) {
      throw new HttpError(400, 'submissionKind 必须是 sale_invoice、purchase_invoice 或 freight_invoice')
    }

    const file = decodeValidatedInvoiceFile({
      base64: body.base64,
      mimeType: body.mimeType,
      fileName: body.fileName,
    })

    // P0-1: Individually validate all linked target objects against actor's scope
    const { links, derivedCustomerGroupId, derivedCounterpartyEntityId } = await this.validateLinksIndividually(
      actor,
      body.links,
    )

    // Active SHA-256 deduplication check
    const dup = await this.pool.query<QueryResultRow & { code: string }>(
      `SELECT code FROM pacta.invoice_submissions WHERE file_sha256 = $1 AND is_active_submission = true LIMIT 1`,
      [file.sha256],
    )
    if (dup.rowCount) {
      throw new HttpError(409, `该发票文件已提交且处于活跃状态（${dup.rows[0]!.code}），请勿重复提交`)
    }

    let previewPayload: PactaInvoicePreviewPayload | null = null
    if (body.previewRecognition && typeof body.previewRecognition === 'object') {
      previewPayload = sanitizePactaInvoicePreviewPayload(body.previewRecognition)
    } else if (body.runPreviewRecognize === true && this.options.invoicePreviewClient) {
      try {
        const raw = await this.options.invoicePreviewClient.recognizePreview({
          base64: file.buffer.toString('base64'),
          fileName: file.fileName,
          mimeType: file.mimeType,
        })
        previewPayload = sanitizePactaInvoicePreviewPayload(raw)
      } catch {
        previewPayload = null
      }
    }

    const { folioFileId } = await this.saveIsolatedInvoiceFile(actor, file)
    const id = randomUUID()
    const code = await nextPactaCode(this.pool, 'invoiceSubmissions')
    const submitterNote = typeof body.submitterNote === 'string' ? body.submitterNote.trim().slice(0, 500) : ''

    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      const dupInTx = await client.query(
        `SELECT code FROM pacta.invoice_submissions WHERE file_sha256 = $1 AND is_active_submission = true LIMIT 1`,
        [file.sha256],
      )
      if (dupInTx.rowCount) {
        throw new HttpError(409, `该发票文件已提交且处于活跃状态（${dupInTx.rows[0]!.code}），请勿重复提交`)
      }

      await client.query(
        `INSERT INTO pacta.invoice_submissions (
           id, code, submission_kind, folio_file_id, file_sha256,
           customer_group_id, counterparty_entity_id, status, is_active_submission,
           submitter_note, preview_recognition, submitted_by_auth_user_id, submitted_by_display_name
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,'pending_verification',true,$8,$9::jsonb,$10,$11)`,
        [
          id,
          code,
          submissionKind,
          folioFileId,
          file.sha256,
          derivedCustomerGroupId,
          derivedCounterpartyEntityId,
          submitterNote,
          previewPayload ? JSON.stringify(previewPayload) : null,
          actor.authUserId,
          actor.displayName,
        ],
      )

      for (const link of links) {
        await client.query(
          `INSERT INTO pacta.invoice_submission_links (id, submission_id, link_kind, target_id)
           VALUES ($1,$2,$3,$4)`,
          [randomUUID(), id, link.linkKind, link.targetId],
        )
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    return this.getOwnSubmission(actor, id)
  }

  async withdrawOwnSubmission(actor: PactaActor, submissionId: string): Promise<PactaInvoiceSubmissionView> {
    const existing = (
      await this.pool.query<QueryResultRow>(
        `SELECT id, status, submitted_by_auth_user_id FROM pacta.invoice_submissions WHERE id = $1`,
        [submissionId],
      )
    ).rows[0]
    if (!existing) throw new HttpError(404, '发票投递单不存在')
    // P0-1: Strict submitter-only withdraw
    if (String(existing.submitted_by_auth_user_id) !== actor.authUserId) {
      throw new HttpError(403, '仅发票提交人本人可撤回该投递单')
    }
    if (existing.status !== 'pending_verification') {
      throw new HttpError(409, '仅待财务核验状态的投递单允许撤回')
    }

    await this.pool.query(
      `UPDATE pacta.invoice_submissions
       SET status = 'withdrawn', is_active_submission = false, updated_at = now()
       WHERE id = $1 AND status = 'pending_verification'`,
      [submissionId],
    )
    return this.getOwnSubmission(actor, submissionId)
  }

  async resubmitOwnSubmission(
    actor: PactaActor,
    submissionId: string,
    body: {
      base64?: unknown
      mimeType?: unknown
      fileName?: unknown
      links?: unknown
      submitterNote?: unknown
      previewRecognition?: unknown
    },
  ): Promise<PactaInvoiceSubmissionView> {
    const existing = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM pacta.invoice_submissions WHERE id = $1`,
        [submissionId],
      )
    ).rows[0]
    if (!existing) throw new HttpError(404, '发票投递单不存在')
    // P0-1: Strict submitter-only resubmit
    if (String(existing.submitted_by_auth_user_id) !== actor.authUserId) {
      throw new HttpError(403, '仅发票提交人本人可重新提交该投递单')
    }
    if (existing.status !== 'returned' && existing.status !== 'withdrawn') {
      throw new HttpError(409, '仅已退回或已撤回的投递单可重新提交')
    }

    let nextFolioFileId = String(existing.folio_file_id)
    let nextSha256 = String(existing.file_sha256)
    if (typeof body.base64 === 'string' && body.base64.trim()) {
      const file = decodeValidatedInvoiceFile({
        base64: body.base64,
        mimeType: body.mimeType,
        fileName: body.fileName,
      })
      const saved = await this.saveIsolatedInvoiceFile(actor, file)
      nextFolioFileId = saved.folioFileId
      nextSha256 = file.sha256
    }

    const dup = await this.pool.query<QueryResultRow & { code: string }>(
      `SELECT code FROM pacta.invoice_submissions WHERE file_sha256 = $1 AND is_active_submission = true AND id <> $2 LIMIT 1`,
      [nextSha256, submissionId],
    )
    if (dup.rowCount) {
      throw new HttpError(409, `该发票文件已存在活跃投递记录（${dup.rows[0]!.code}），请勿重复提交`)
    }

    const validatedLinks = body.links !== undefined ? await this.validateLinksIndividually(actor, body.links) : null
    const previewPayload =
      body.previewRecognition !== undefined
        ? body.previewRecognition
          ? sanitizePactaInvoicePreviewPayload(body.previewRecognition)
          : null
        : existing.preview_recognition
          ? sanitizePactaInvoicePreviewPayload(existing.preview_recognition)
          : null
    const nextNote =
      typeof body.submitterNote === 'string' ? body.submitterNote.trim().slice(0, 500) : String(existing.submitter_note ?? '')

    const client = await this.pool.connect()
    try {
      await client.query('BEGIN')
      await client.query(
        `UPDATE pacta.invoice_submissions
         SET folio_file_id = $2,
             file_sha256 = $3,
             customer_group_id = COALESCE($4, customer_group_id),
             counterparty_entity_id = COALESCE($5, counterparty_entity_id),
             status = 'pending_verification',
             is_active_submission = true,
             return_reason_code = NULL,
             submitter_note = $6,
             preview_recognition = $7::jsonb,
             reviewed_by_auth_user_id = NULL,
             reviewed_at = NULL,
             updated_at = now()
         WHERE id = $1`,
        [
          submissionId,
          nextFolioFileId,
          nextSha256,
          validatedLinks?.derivedCustomerGroupId ?? null,
          validatedLinks?.derivedCounterpartyEntityId ?? null,
          nextNote,
          previewPayload ? JSON.stringify(previewPayload) : null,
        ],
      )
      if (validatedLinks) {
        await client.query(`DELETE FROM pacta.invoice_submission_links WHERE submission_id = $1`, [submissionId])
        for (const link of validatedLinks.links) {
          await client.query(
            `INSERT INTO pacta.invoice_submission_links (id, submission_id, link_kind, target_id)
             VALUES ($1,$2,$3,$4)`,
            [randomUUID(), submissionId, link.linkKind, link.targetId],
          )
        }
      }
      await client.query('COMMIT')
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      client.release()
    }

    return this.getOwnSubmission(actor, submissionId)
  }
}

export function registerPactaInvoiceSubmissionRoutes(
  app: express.Express,
  submissionStore: PactaInvoiceSubmissionStore,
  isReadonlyPreview: (request: express.Request) => boolean,
) {
  const assertWritable = (request: express.Request) => {
    if (isReadonlyPreview(request)) {
      throw new HttpError(403, '只读模拟期间禁止发票上传、识别、提交、撤回或重提')
    }
  }

  app.get('/api/invoice-submissions', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const submissions = await submissionStore.listOwnSubmissions(actor)
      response.json({ submissions })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/invoice-submissions/preview-recognize', async (request, response, next) => {
    try {
      assertWritable(request)
      requirePermission(request as AuthenticatedRequest, 'pacta.invoices.submit', '没有发票上传与提交核验权限')
      const result = await submissionStore.previewRecognizeInvoice(request.body ?? {})
      response.json(result)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/invoice-submissions', async (request, response, next) => {
    try {
      assertWritable(request)
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.invoices.submit',
        '没有发票上传与提交核验权限',
      )
      const submission = await submissionStore.createSubmission(actor, request.body ?? {})
      response.status(201).json({ submission })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/invoice-submissions/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const submission = await submissionStore.getOwnSubmission(actor, String(request.params.id))
      response.json({ submission })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/invoice-submissions/:id/file', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const file = await submissionStore.downloadOwnSubmissionFile(actor, String(request.params.id))
      response.type(file.mimeType)
      response.setHeader('content-disposition', `inline; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
      response.send(Buffer.from(file.data))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/invoice-submissions/:id/withdraw', async (request, response, next) => {
    try {
      assertWritable(request)
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.invoices.submit',
        '没有发票提交与撤回权限',
      )
      const submission = await submissionStore.withdrawOwnSubmission(actor, String(request.params.id))
      response.json({ submission })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/invoice-submissions/:id/resubmit', async (request, response, next) => {
    try {
      assertWritable(request)
      const actor = requirePermission(
        request as AuthenticatedRequest,
        'pacta.invoices.submit',
        '没有发票提交与重提权限',
      )
      const submission = await submissionStore.resubmitOwnSubmission(actor, String(request.params.id), request.body ?? {})
      response.json({ submission })
    } catch (error) {
      next(error)
    }
  })
}
