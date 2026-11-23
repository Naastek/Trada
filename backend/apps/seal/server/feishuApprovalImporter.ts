import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { FeishuApprovalBatch, SealCaseRecord } from '../shared/types.js'
import { HttpError } from './httpError.js'
import { stampRequirements } from './stampRequirements.js'
import { saveNormalizedPdf, type Repository, type SealActor, type StoredFileInput } from './repository.js'
import { WORKING_PAPER_VERSION } from './workingPaper.js'
import type { FeishuStore } from './feishuStoreContracts.js'
import type { createSealFeishuApplicantLookup } from './sealFeishuApplicantLink.js'

export function createFeishuApprovalImporter(deps: {
  db: DatabaseSync
  repository: Repository
  findBatch: (connectionId: string, instanceCode: string) => FeishuApprovalBatch | null
  findApplicantLink: ReturnType<typeof createSealFeishuApplicantLookup>['findApplicantLink']
  applicantLinkFailure: ReturnType<typeof createSealFeishuApplicantLookup>['applicantLinkFailure']
  canReceiveFeishuCases: (authUserId: string) => boolean
  eligibleRecipient: (authUserId: string) => boolean
  recordAudit: (caseId: string, actor: SealActor, action: string, detail: Record<string, unknown>) => void
}) {
  const { db, repository, findBatch, findApplicantLink, applicantLinkFailure, canReceiveFeishuCases, eligibleRecipient, recordAudit } = deps
  const nowIso = () => new Date().toISOString()
  const createId = (prefix: string) => `${prefix}-${randomUUID()}`
  const safeFileName = (value: string) => value.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'file'
  return async function importApproval(input: Parameters<FeishuStore['importApproval']>[0]) {
      await Promise.all([input.validateLegacyRecipient?.(), input.validateSharedRecipient?.()])
      const existingBatch = findBatch(input.connectionId, input.instanceCode)
      if (existingBatch?.status === 'imported') {
        const rows = db.prepare('select id from seal_cases where feishu_batch_id = ? order by created_at').all(existingBatch.id) as Array<{ id: string }>
        const cases: SealCaseRecord[] = []
        for (const row of rows) {
          const record = repository.getCase(row.id)
          if (record) cases.push(record)
        }
        return { batch: existingBatch, cases }
      }
      const link = findApplicantLink(input.connectionId,input.approvalCode,input.instanceCode,input.applicantFeishuUserId,input.legacyApplicantProof)
      if (!link) throw new HttpError(409, applicantLinkFailure(input.connectionId,input.applicantFeishuUserId))
      const profile = repository.getProfileByAuthUserId(link.authUserId)
      if (!profile || profile.status !== 'active') throw new HttpError(409, '飞书申请人对应的 Seal 用户已停用')
      if (!canReceiveFeishuCases(profile.authUserId)) {
        throw new HttpError(409, '飞书申请人对应的 Seal 用户已缺少接收或执行用印任务所需的权限')
      }
      if (input.attachments.length === 0) throw new HttpError(400, '飞书审批没有可导入的附件')
      const allowedAssetIds = Array.from(new Set(input.allowedStampAssetIds.map((id) => id.trim()).filter(Boolean)))
      if (allowedAssetIds.length === 0) throw new HttpError(400, '飞书审批没有映射到可用印章')
      if (input.stampApprovalProof && stampRequirements({ feishuStampApproval: input.stampApprovalProof }, allowedAssetIds).stampRequirementStatus !== 'verified') throw new HttpError(409, '无法核验审批用章映射，请检查所选印章配置')
      const companyFolderId = input.companyFolderId.trim()
      if (!companyFolderId) throw new HttpError(400, '飞书审批公司主体尚未映射到 Seal 印章文件夹')
      const validateImport = () => {
        input.validateCurrentSource?.()
        if (findApplicantLink(input.connectionId,input.approvalCode,input.instanceCode,input.applicantFeishuUserId,input.legacyApplicantProof)?.authUserId !== profile.authUserId || !eligibleRecipient(profile.authUserId)) throw new HttpError(409, '飞书申请人的绑定或用印权限已变更，请重试')
        for (const assetId of allowedAssetIds) {
          const row = db.prepare(
            `select 1 from seal_asset_versions
             where asset_id = ? and kind = 'stamp' and enabled = 1 and folder_id = ?
               and rowid = (select max(v.rowid) from seal_asset_versions v where v.asset_id = seal_asset_versions.asset_id) limit 1`,
          ).get(assetId, companyFolderId)
          if (!row) throw new HttpError(409, `流程指定的印章不属于对应公司文件夹、已停用或不存在: ${assetId}`)
        }
      }
      validateImport()

      let batchId = existingBatch?.id ?? createId('feishu-batch')
      db.exec('begin immediate')
      try {
        const current = findBatch(input.connectionId, input.instanceCode)
        if (current?.status === 'imported') {
          db.exec('commit')
          const rows = db.prepare('select id from seal_cases where feishu_batch_id = ? order by created_at').all(current.id) as Array<{ id: string }>
          const cases: SealCaseRecord[] = []
          for (const row of rows) {
            const record = repository.getCase(row.id)
            if (record) cases.push(record)
          }
          return { batch: current, cases }
        }
        const processingIsFresh = current?.status === 'processing' && Date.now() - new Date(current.updatedAt).getTime() < 5 * 60_000
        if (processingIsFresh) {
          db.exec('commit')
          return { batch: current, cases: [] }
        }
        const timestamp = nowIso()
        if (current) {
          batchId = current.id
          db.prepare(
            `update seal_feishu_approval_batches
             set operator_auth_user_id = ?, status = 'processing', error_message = '', updated_at = ?
             where id = ?`,
          ).run(profile.authUserId, timestamp, current.id)
        } else {
          db.prepare(
            `insert into seal_feishu_approval_batches(
               id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
               operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
             ) values(?, ?, ?, ?, ?, ?, ?, ?, 'processing', '', ?, ?)`,
          ).run(
            batchId, input.connectionId, input.approvalCode, input.instanceCode, input.applicantFeishuUserId,
            profile.authUserId, input.companyName.trim(), input.sealReason.trim(), timestamp, timestamp,
          )
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      const prepared: Array<{ caseId: string; file: StoredFileInput; originalPath: string; normalizedPath: string; previewPath: string; pageCount: number }> = []
      let databaseCommitted = false
      try {
        for (const file of input.attachments) {
          if (!file.originalName.trim()) throw new HttpError(400, '飞书附件名称不能为空')
          const caseId = createId('seal-case')
          const originalPath = repository.storagePath('source', `${caseId}-${safeFileName(file.originalName)}`)
          await mkdir(dirname(originalPath), { recursive: true })
          await writeFile(originalPath, file.buffer)
          const pending = { caseId, file, originalPath, normalizedPath: '', previewPath: '', pageCount: 0 }
          prepared.push(pending)
          const pdfBytes = await input.pdfConverter(file.buffer, file.originalName, file.mimeType)
          const normalized = await saveNormalizedPdf({
            repository,
            caseId,
            pdfBytes,
          })
          pending.normalizedPath = normalized.path
          pending.pageCount = normalized.pageCount
          pending.previewPath = repository.storagePath('preview', `${caseId}.pdf`)
          await mkdir(dirname(pending.previewPath), { recursive: true })
          await writeFile(pending.previewPath, await input.previewPdfRenderer(await readFile(normalized.path)))
        }
        await Promise.all([input.validateLegacyRecipient?.(), input.validateSharedRecipient?.()])
        const timestamp = nowIso()
        db.exec('begin immediate')
        try {
          validateImport()
          const insert = db.prepare(
            `insert into seal_cases(
               id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name,
               source_file_path, source_file_name, normalized_pdf_path, preview_pdf_path, page_count, oa_external_ref,
               source, company_name, company_folder_id, feishu_connection_id, feishu_instance_code, feishu_batch_id,
               allowed_stamp_asset_ids_json, summary_json, created_at, updated_at
             ) values(?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'feishu', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          for (const [attachmentOffset, item] of prepared.entries()) {
            insert.run(
              item.caseId, input.title.trim() || item.file.originalName, input.sealReason.trim(),
              profile.authUserId, profile.username, profile.displayName, item.originalPath, safeFileName(item.file.originalName),
              item.normalizedPath, item.previewPath, item.pageCount, input.instanceCode, input.companyName.trim(), companyFolderId,
              input.connectionId, input.instanceCode, batchId, JSON.stringify(allowedAssetIds), JSON.stringify({
                ...(input.stampApprovalProof ? { feishuStampApproval: input.stampApprovalProof } : {}),
                offlineStampOptionIds: input.offlineStampOptionIds ?? [],
                workingPaperVersion: WORKING_PAPER_VERSION,
              }), timestamp, timestamp,
            )
            db.prepare(
              `insert into seal_cases_fts(case_id, title, seal_reason, operator, source_file_name, asset_names, content)
               values(?, ?, ?, ?, ?, '', '')`,
            ).run(
              item.caseId,
              input.title.trim() || item.file.originalName,
              input.sealReason.trim(),
              `${profile.username} ${profile.displayName}`,
              safeFileName(item.file.originalName),
            )
            db.prepare(
              `insert into seal_feishu_batch_items(batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at, archived_at)
               values(?, ?, ?, 'pending', 0, '', '')`,
            ).run(batchId, item.caseId, attachmentOffset + 1)
            recordAudit(item.caseId, profile, 'feishu_case_imported', {
              connectionId: input.connectionId, instanceCode: input.instanceCode,
              companyName: input.companyName, allowedStampAssetIds: allowedAssetIds,
              ...(input.stampApprovalProof ? { feishuStampApproval: input.stampApprovalProof } : {}),
              offlineStampOptionIds: input.offlineStampOptionIds ?? [],
              assignment: input.legacyApplicantProof ? 'verified_legacy_identity_link' : 'identity_link',
              applicantFeishuUserId: input.applicantFeishuUserId,
              ...(input.legacyApplicantProof ? { legacyCredentialVersionId: input.legacyApplicantProof.credentialVersionId } : {}),
            })
          }
          db.prepare(
            `update seal_feishu_approval_batches
             set status = 'imported', error_message = '', updated_at = ?
             where id = ?`,
          ).run(timestamp, batchId)
          db.exec('commit')
          databaseCommitted = true
        } catch (error) {
          db.exec('rollback')
          throw error
        }
        const cases: SealCaseRecord[] = []
        for (const item of prepared) {
          const record = repository.getCase(item.caseId)
          if (!record) throw new Error('飞书用印任务写入后无法读取')
          cases.push(record)
        }
        return { batch: findBatch(input.connectionId, input.instanceCode)!, cases }
      } catch (error) {
        if (databaseCommitted) throw error
        for (const item of prepared) {
          await rm(item.originalPath, { force: true })
          if (item.normalizedPath) await rm(item.normalizedPath, { force: true })
          if (item.previewPath) await rm(item.previewPath, { force: true })
        }
        db.prepare(
          `update seal_feishu_approval_batches
           set status = 'failed', error_message = ?, updated_at = ?
           where id = ?`,
        ).run(error instanceof Error ? error.message.slice(0, 500) : '未知导入错误', nowIso(), batchId)
        throw error
      }
    }
}
