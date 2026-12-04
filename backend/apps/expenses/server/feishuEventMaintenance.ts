import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { resolveInstanceOwner, type CredentialCodec, type CredentialScope } from './feishuCredentialVersions.js'
import { text } from './feishuDefinitionModel.js'
import { HttpError } from './httpError.js'
import type { FeishuConnection } from './feishuIntegration.js'

interface EventRow { id: string; connection_id: string; instance_code: string; applicant_feishu_user_id: string; event_status: string; status: string; attempts: number; error_message: string; created_at: string; updated_at: string }
interface SubmissionRow { id: string; connection_id: string; instance_code: string; status: string; owner_auth_user_id: string; feishu_user_id: string }
interface EventMaintenanceHost {
  db: DatabaseSync
  codec: CredentialCodec
  timestamp(): string
  now(): Date
  connectionForScope(scope: CredentialScope): FeishuConnection
  submittedReader(submission: SubmissionRow): { scope: CredentialScope; connection: FeishuConnection }
  getApprovalInstance(connection: FeishuConnection, instanceCode: string): Promise<Record<string, unknown>>
  returnedTaskSnapshot(instance: Record<string, unknown>, expectedUserId: string): { serialNumber: string; taskId: string; returnReason: string } | null
}
function errorText(error: unknown) { return error instanceof Error ? error.message.slice(0, 500) : '飞书请求失败' }
export function transientReader(scope: CredentialScope) { return scope.source === 'legacy-pre-cutover-current-reader' && scope.readerOnly === true }
export function verifiedNativeOwner(scope: CredentialScope, instance: Record<string, unknown>, host: EventMaintenanceHost): boolean {
  if (!transientReader(scope)) {
    return Boolean(scope.approvalCode && scope.feishuUserId) &&
      text(instance.approval_code) === scope.approvalCode &&
      text(instance.user_id || instance.open_id) === scope.feishuUserId &&
      (!text(instance.instance_code) || !scope.instanceCode || text(instance.instance_code) === scope.instanceCode)
  }
  if (instance.instance_code !== scope.instanceCode || instance.approval_code !== scope.approvalCode ||
      typeof instance.user_id !== 'string' || instance.user_id !== scope.feishuUserId ||
      (typeof instance.app_id === 'string' && instance.app_id && instance.app_id !== scope.appId) ||
      (typeof instance.tenant_key === 'string' && scope.tenantKey && instance.tenant_key && instance.tenant_key !== scope.tenantKey)) return false
  try {
    const current = resolveInstanceOwner(host.db, host.codec, scope.connectionId, scope.instanceCode!)
    return transientReader(current) && Boolean(scope.readerInvariantFingerprint) &&
      current.readerInvariantFingerprint === scope.readerInvariantFingerprint
  } catch { return false }
}
const legacyRetryEligible = `not exists(select 1 from expenses_feishu_verified_event_inbox i
  where i.queue_event_id=expenses_feishu_events_v2.id)
  and not exists(select 1 from expenses_feishu_canonical_metadata m
    join expenses_feishu_submissions s on s.connection_id=m.connection_id
      and s.instance_code=expenses_feishu_events_v2.instance_code
    where m.connection_id=expenses_feishu_events_v2.connection_id and m.app_id=s.app_id)`

export async function processQueuedEvent(event: EventRow, host: EventMaintenanceHost) {
    const claimed = host.db.prepare(`update expenses_feishu_events_v2 set status='processing',attempts=attempts+1,updated_at=?
      where id=? and connection_id=? and attempts<5 and (status='pending' or (status='failed' and ${legacyRetryEligible}))`
    ).run(host.timestamp(), event.id, event.connection_id)
    if (claimed.changes !== 1) return null
    try {
      const scope = resolveInstanceOwner(host.db, host.codec, event.connection_id, event.instance_code)
      const connection = host.connectionForScope(scope)
      const instance = await host.getApprovalInstance(connection, event.instance_code)
      const verifiedStatus = text(instance.status).toUpperCase()
      if (!verifiedStatus) throw new HttpError(409, '飞书审批状态未返回，不能确认事件结果')
      const timestamp = host.timestamp()
      host.db.exec('begin immediate')
      try {
        if (!verifiedNativeOwner(scope, instance, host)) throw new HttpError(409, '飞书审批实例、定义或申请人不匹配')
        host.db.prepare("update expenses_feishu_events_v2 set status='complete',event_status=?,error_message='',updated_at=? where id=? and connection_id=?")
          .run(verifiedStatus, timestamp, event.id, event.connection_id)
        host.db.exec('commit')
      } catch (error) { host.db.exec('rollback'); throw error }
      return null
    } catch (error) {
      host.db.prepare("update expenses_feishu_events_v2 set status=case when attempts >= 5 then 'dead_letter' else 'failed' end,error_message=?,updated_at=? where id=? and connection_id=?").run(errorText(error), host.timestamp(), event.id, event.connection_id)
      throw error
    }
  }
export async function resumeQueuedEvents(host: EventMaintenanceHost) {
    const retryBefore = new Date(host.now().getTime() - 60_000).toISOString()
    const events = host.db.prepare(`select * from expenses_feishu_events_v2
      where exists (select 1 from expenses_feishu_connections c where c.id=expenses_feishu_events_v2.connection_id)
        and (status='pending' or (status='failed' and attempts<5 and updated_at<=? and ${legacyRetryEligible}))
      order by updated_at asc limit 20`).all(retryBefore) as unknown as EventRow[]
    for (const event of events) await processQueuedEvent(event, host).catch(() => undefined)
  }
export interface RefreshSubmittedStatusesResult {
  ok: boolean
  status: 'ok' | 'partial' | 'failed'
  checkedCount: number
  updatedCount: number
  failedCount: number
  unconfirmedCount: number
  message?: string
}

export async function refreshSubmittedStatuses(
  host: EventMaintenanceHost,
  options: { ownerAuthUserId?: string } = {},
): Promise<RefreshSubmittedStatusesResult> {
    const ownerAuthUserId = text(options.ownerAuthUserId)
    const ownerWhere = ownerAuthUserId ? 'and s.owner_auth_user_id = ?' : ''
    const statusExclusion = ownerAuthUserId
      ? "and coalesce(e.status,'') not in ('dead_letter','processing')"
      : "and coalesce(e.status,'') not in ('failed','dead_letter','processing')"
    const limit = ownerAuthUserId ? 50 : 20
    const submissions = host.db.prepare(`select s.* from expenses_feishu_submissions s
      join expenses_feishu_connections c on c.id=s.connection_id
      left join expenses_feishu_events_v2 e on e.connection_id=s.connection_id and e.instance_code=s.instance_code
      where s.status='submitted' and s.instance_code<>''
        ${ownerWhere}
        ${statusExclusion}
        and upper(coalesce(e.event_status,'')) not in ('APPROVED','REJECTED','CANCELED','DELETED')
      order by case when e.instance_code is null then 0 else 1 end, e.updated_at asc, s.updated_at asc limit ${limit}`).all(
        ...(ownerAuthUserId ? [ownerAuthUserId] : []),
      ) as unknown as SubmissionRow[]
    let updatedCount = 0
    let failedCount = 0
    let unconfirmedCount = 0
    for (const submission of submissions) {
      try {
        // Disabled connections reject new work but retain credentials for
        // reconciling submissions that were already created through them.
        const { scope, connection } = host.submittedReader(submission)
        const instance = await host.getApprovalInstance(connection, submission.instance_code)
        const eventStatus = text(instance.status).toUpperCase()
        if (!eventStatus) {
          unconfirmedCount += 1
          continue
        }
        const timestamp = host.timestamp()
        let confirmed = false
        host.db.exec('begin immediate')
        try {
          if (!verifiedNativeOwner(scope, instance, host)) {
            if (transientReader(scope)) throw new HttpError(409, '飞书审批实例、定义或申请人不匹配')
            host.db.exec('commit')
            unconfirmedCount += 1
            continue
          }
          confirmed = true
          const applicantFeishuUserId = scope.feishuUserId!
          host.db.prepare(`insert into expenses_feishu_events_v2(id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
            values(?,?,?,?,?, 'complete',0,'',?,?) on conflict(connection_id,instance_code) do update set
            applicant_feishu_user_id=case when excluded.applicant_feishu_user_id<>'' then excluded.applicant_feishu_user_id else expenses_feishu_events_v2.applicant_feishu_user_id end,
            event_status=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.event_status else excluded.event_status end,
            updated_at=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.updated_at else excluded.updated_at end`
          ).run(randomUUID(), connection.id, submission.instance_code, applicantFeishuUserId, eventStatus, timestamp, timestamp)
          if (!transientReader(scope)) {
            const returned = host.returnedTaskSnapshot(instance, applicantFeishuUserId)
            host.db.prepare(`update expenses_feishu_submissions set
              serial_number=case when ?<>'' then ? else serial_number end,
              return_task_id=?,return_reason=? where id=?`
            ).run(
              returned?.serialNumber ?? text(instance.serial_id || instance.serial_number), returned?.serialNumber ?? text(instance.serial_id || instance.serial_number),
              returned?.taskId ?? '', returned?.returnReason ?? '', submission.id,
            )
          }
          host.db.exec('commit')
          if (confirmed) updatedCount += 1
        } catch (error) { host.db.exec('rollback'); throw error }
      } catch (error) {
        failedCount += 1
        console.error('expenses.feishu_status_refresh_failed', { connectionId: submission.connection_id, instanceCode: submission.instance_code, message: errorText(error) })
      }
    }
    const incompleteCount = failedCount + unconfirmedCount
    if (incompleteCount === 0) {
      return {
        ok: true,
        status: 'ok',
        checkedCount: submissions.length,
        updatedCount,
        failedCount,
        unconfirmedCount,
      }
    }
    const status: 'partial' | 'failed' = updatedCount > 0 ? 'partial' : 'failed'
    const message = status === 'failed'
      ? '读取飞书审批状态失败，当前展示的仍是上次同步结果，请稍后重试。'
      : `有 ${incompleteCount} 笔飞书审批状态未能实时确认，当前展示的仍是上次同步结果，请稍后重试。`
    return {
      ok: false,
      status,
      checkedCount: submissions.length,
      updatedCount,
      failedCount,
      unconfirmedCount,
      message,
    }
  }
