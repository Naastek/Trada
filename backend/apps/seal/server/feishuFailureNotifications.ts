import type { DatabaseSync } from 'node:sqlite'
import type { FeishuImportFailure } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type { Repository, SealActor } from './repository.js'
import type { FeishuStore, QueuedFeishuEvent } from './feishuStoreContracts.js'
import type { createSealFeishuApplicantLookup } from './sealFeishuApplicantLink.js'

interface ImportFailureRow {
  acknowledged: number; canonical_failure: number; connection_id: string
  outcome_code: string
  outcome_detail_json: string
  event_id: string
  status: QueuedFeishuEvent['status']
  failure_id: string
  instance_code: string
  applicant_feishu_user_id: string
  operator_auth_user_id: string
  trada_username: string
  feishu_user_name: string
  company_name: string
  seal_reason: string
  attempts: number
  error_message: string
  updated_at: string
}

export function createFeishuFailureNotifications(deps: {
  db: DatabaseSync
  repository: Repository
  isAdmin: (actor: SealActor) => boolean
  activeActor: (actor: SealActor) => boolean
  eligibleRecipient: (authUserId: string) => boolean
  retryCount: (eventId: string) => number
  noticeRecipient: ReturnType<typeof createSealFeishuApplicantLookup>['noticeRecipient']
  legacyOfflineNotice: ReturnType<typeof createSealFeishuApplicantLookup>['legacyOfflineNotice']
}): Pick<FeishuStore, 'listTerminalImportFailures' | 'acknowledgeImportFailure'> {
  const { db, repository, isAdmin, activeActor, eligibleRecipient, retryCount, noticeRecipient, legacyOfflineNotice } = deps
  return {
    listTerminalImportFailures(actor, options) {
      const admin = isAdmin(actor) ? 1 : 0
      const rows = db.prepare(
        `select
           coalesce(batches.id, events.id) as failure_id,
           events.id as event_id, events.connection_id, events.status, events.outcome_code, events.outcome_detail_json,
           exists (select 1 from seal_feishu_verified_event_inbox i where i.queue_event_id=events.id) as canonical_failure,
           exists (select 1 from seal_feishu_import_failure_acknowledgements ack
             where ack.batch_id = coalesce(batches.id, events.id)
               and ack.auth_user_id = ? and ack.acknowledged_at >= events.updated_at) as acknowledged,
           events.instance_code,
           coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') as applicant_feishu_user_id,
           case
             when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
               then coalesce(links.auth_user_id, '')
             else coalesce(nullif(batches.operator_auth_user_id, ''), '')
           end as operator_auth_user_id,
           coalesce(profiles.username, '') as trada_username,
           coalesce(links.feishu_user_name, '') as feishu_user_name,
           coalesce(batches.company_name, '') as company_name,
           coalesce(batches.seal_reason, '') as seal_reason,
           events.attempts,
           coalesce(nullif(events.error_message, ''), batches.error_message, '未知导入错误') as error_message,
           events.updated_at
         from seal_feishu_events events
         left join seal_feishu_approval_batches batches
           on batches.connection_id = events.connection_id
          and batches.instance_code = events.instance_code
         left join seal_feishu_identity_links links
           on links.connection_id = events.connection_id
          and links.feishu_user_id = coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '')
         left join seal_profiles profiles
           on profiles.auth_user_id = links.auth_user_id
         where (
             events.status = 'terminal'
             or (events.status = 'complete' and events.outcome_code = 'offline_only')
             or (events.status in ('pending', 'processing', 'failed') and exists (select 1 from seal_audit_logs a where a.action = 'feishu_import_retry_requested' and json_extract(a.detail_json, '$.eventId') = events.id))
             or (events.status = 'failed' and exists (select 1 from seal_feishu_verified_event_inbox i where i.queue_event_id=events.id))
             or (events.status = 'failed' and events.error_message = '合同文件仅支持 PDF、Word 文档')
           )
           and (
             ? = 1
             or case
               when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
                 then coalesce(links.auth_user_id, '')
               else coalesce(nullif(batches.operator_auth_user_id, ''), '')
             end = ?
           )
           and not exists (select 1 from seal_cases c where c.feishu_connection_id = events.connection_id and c.feishu_instance_code = events.instance_code)
           and (? = 1 or (events.status <> 'terminal' and events.outcome_code <> 'offline_only' and not (events.status = 'failed' and (events.error_message = '合同文件仅支持 PDF、Word 文档' or exists (select 1 from seal_feishu_verified_event_inbox i where i.queue_event_id=events.id)))) or not exists (
             select 1 from seal_feishu_import_failure_acknowledgements acknowledgements
             where acknowledgements.batch_id = coalesce(batches.id, events.id)
               and acknowledgements.auth_user_id = ?
               and acknowledgements.acknowledged_at >= events.updated_at
           ))
         order by events.updated_at desc`,
      ).all(actor.authUserId, admin, actor.authUserId, options?.includeAcknowledged === true ? 1 : 0, actor.authUserId) as unknown as ImportFailureRow[]
      return rows.filter(row=>admin || (row.error_message!=='飞书应用之间的审批来源证据冲突' && (noticeRecipient(row.connection_id,row.applicant_feishu_user_id,actor.authUserId) || (options?.legacyOfflineCandidates && legacyOfflineNotice(row.failure_id,actor.authUserId))))).map((row): FeishuImportFailure => ({
        id: row.failure_id,
        acknowledged: Boolean(row.acknowledged),
        instanceCode: row.instance_code,
        applicantFeishuUserId: row.applicant_feishu_user_id,
        operatorAuthUserId: row.operator_auth_user_id,
        tradaUsername: row.trada_username,
        feishuUserName: row.feishu_user_name,
        companyName: row.company_name || (row.outcome_code === 'offline_only' ? JSON.parse(row.outcome_detail_json).companyName : '') || '',
        sealReason: row.seal_reason || (row.outcome_code === 'offline_only' ? JSON.parse(row.outcome_detail_json).sealReason : '') || '',
        ...(row.outcome_code === 'offline_only' ? { outcomeCode: 'offline_only' as const, offlineStampNames: JSON.parse(row.outcome_detail_json).stampNames ?? [] } : {}),
        attempts: row.attempts,
        errorMessage: row.error_message,
        updatedAt: row.updated_at,
        status: row.status === 'pending' ? 'queued' : row.status,
        retryCount: retryCount(row.event_id),
        canRetry: activeActor(actor) && (isAdmin(actor) || repository.hasPermission(actor, 'page.drafts')) && (row.status === 'terminal' || (row.status === 'failed' && (Boolean(row.canonical_failure) || row.error_message === '合同文件仅支持 PDF、Word 文档'))) &&
          (eligibleRecipient(row.operator_auth_user_id) || (isAdmin(actor) && (Boolean(row.canonical_failure) || (!row.applicant_feishu_user_id && row.error_message === 'legacy app event after cutover; blocked')))),
      }))
    },
    acknowledgeImportFailure(failureId, actor, verifiedLegacyOffline) {
      const admin = isAdmin(actor) ? 1 : 0
      const failure = db.prepare(
        `select coalesce(batches.id, events.id) as id, events.updated_at, events.connection_id, events.error_message, coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') applicant
         from seal_feishu_events events
         left join seal_feishu_approval_batches batches
           on batches.connection_id = events.connection_id
          and batches.instance_code = events.instance_code
         left join seal_feishu_identity_links links
           on links.connection_id = events.connection_id
          and links.feishu_user_id = coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '')
         where coalesce(batches.id, events.id) = ?
           and (
             events.status = 'terminal'
             or (events.status = 'complete' and events.outcome_code = 'offline_only')
             or (events.status = 'failed' and events.error_message = '合同文件仅支持 PDF、Word 文档')
             or (events.status = 'failed' and exists (select 1 from seal_feishu_verified_event_inbox i where i.queue_event_id=events.id))
           )
           and (
             ? = 1
             or case
               when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
                 then coalesce(links.auth_user_id, '')
               else coalesce(nullif(batches.operator_auth_user_id, ''), '')
             end = ?
           )`,
      ).get(failureId, admin, actor.authUserId) as { id: string; updated_at: string; connection_id:string; applicant:string; error_message:string } | undefined
      if (!failure || (!admin && (failure.error_message==='飞书应用之间的审批来源证据冲突' || (!noticeRecipient(failure.connection_id,failure.applicant,actor.authUserId) && !(verifiedLegacyOffline && legacyOfflineNotice(failureId,actor.authUserId)))))) throw new HttpError(404, '未找到可确认的飞书审批通知')

      db.prepare(
        `insert into seal_feishu_import_failure_acknowledgements(batch_id, auth_user_id, acknowledged_at)
         values(?, ?, ?)
         on conflict(batch_id, auth_user_id) do update set acknowledged_at = excluded.acknowledged_at`,
      ).run(failureId, actor.authUserId, new Date(Math.max(Date.now(), Date.parse(failure.updated_at))).toISOString())
      return { acknowledgedFailureId: failureId }
    },
  }
}
