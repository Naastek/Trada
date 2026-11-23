import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { FeishuApprovalBatch } from '../shared/types.js'
import type { FeishuStore } from './feishuStoreContracts.js'
import type { createSealFeishuApplicantLookup } from './sealFeishuApplicantLink.js'

export function createFeishuUnboundApprovalRecorder(deps: {
  db: DatabaseSync
  findBatch: (connectionId: string, instanceCode: string) => FeishuApprovalBatch | null
  findApplicantLink: ReturnType<typeof createSealFeishuApplicantLookup>['findApplicantLink']
  applicantLinkFailure: ReturnType<typeof createSealFeishuApplicantLookup>['applicantLinkFailure']
}) {
  const { db, findBatch, findApplicantLink, applicantLinkFailure } = deps
  const nowIso = () => new Date().toISOString()
  const createId = (prefix: string) => `${prefix}-${randomUUID()}`
  return function recordUnboundApprovalIfNeeded(input: Parameters<FeishuStore['recordUnboundApprovalIfNeeded']>[0]) {
      const applicantFeishuUserId = input.applicantFeishuUserId.trim()
      if (applicantFeishuUserId && findApplicantLink(input.connectionId,input.approvalCode,input.instanceCode,applicantFeishuUserId,input.legacyApplicantProof)) return false
      const errorMessage = `${applicantLinkFailure(input.connectionId, applicantFeishuUserId)}；未接收附件，仅保留审批文字记录`
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        if (applicantFeishuUserId && findApplicantLink(input.connectionId,input.approvalCode,input.instanceCode,applicantFeishuUserId,input.legacyApplicantProof)) {
          db.exec('commit')
          return false
        }
        const current = findBatch(input.connectionId, input.instanceCode)
        if (!current || current.status !== 'imported') {
          if (current) {
            db.prepare(
              `update seal_feishu_approval_batches
               set applicant_feishu_user_id = ?, operator_auth_user_id = '', company_name = ?, seal_reason = ?,
                   status = 'failed', error_message = ?, updated_at = ?
               where id = ?`,
            ).run(
              applicantFeishuUserId, input.companyName.trim(), input.sealReason.trim(),
              errorMessage, timestamp, current.id,
            )
          } else {
            db.prepare(
              `insert into seal_feishu_approval_batches(
                 id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
                 operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
               ) values(?, ?, ?, ?, ?, '', ?, ?, 'failed', ?, ?, ?)`,
            ).run(
              createId('feishu-batch'), input.connectionId, input.approvalCode, input.instanceCode,
              applicantFeishuUserId, input.companyName.trim(), input.sealReason.trim(), errorMessage,
              timestamp, timestamp,
            )
          }
        }
        db.prepare(
          `update seal_feishu_events
           set applicant_feishu_user_id = case when ? <> '' then ? else applicant_feishu_user_id end,
               updated_at = ?
           where connection_id = ? and instance_code = ?`,
        ).run(applicantFeishuUserId, applicantFeishuUserId, timestamp, input.connectionId, input.instanceCode)
        db.exec('commit')
        return errorMessage
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }
}
