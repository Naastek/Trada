import type { DatabaseSync } from 'node:sqlite'
import type { ExpensesActor } from './auth.js'
import { errorText } from './feishuApi.js'
import type { RevisionRow,SubmissionRow } from './feishuTypes.js'
import type { Repository } from './repository.js'

export function recoverFeishuState(db: DatabaseSync, repository: Repository, timestamp: () => string, completeSubmissionAudit: (submission: SubmissionRow, actor: ExpensesActor) => void) {
db.prepare("update expenses_feishu_submissions set status='failed', error_message='提交方式已切换为 OpenAPI，请重新提交', updated_at=? where status='awaiting_feishu'").run(timestamp())
// New preparing rows cannot have crossed the remote-create boundary. Legacy
// processing rows have no such proof and must remain conservatively locked.
const preparing = db.prepare("select batch_id,owner_auth_user_id from expenses_feishu_submissions where status='preparing'").all() as Array<{ batch_id: string; owner_auth_user_id: string }>
for (const submission of preparing) {
  repository.releaseBatchSubmissionUnknown(submission.batch_id, submission.owner_auth_user_id)
  repository.releaseBatchExport(submission.batch_id, submission.owner_auth_user_id)
}
db.prepare("update expenses_feishu_submissions set status='failed',error_message='提交准备已中断，请重新预览后提交',updated_at=? where status='preparing'").run(timestamp())
db.prepare("update expenses_feishu_submissions set status='unknown', error_message='飞书提交结果待确认，请核对回执', updated_at=? where status='processing'").run(timestamp())
db.prepare("update expenses_feishu_revisions set status='failed', error_message='服务重启时修订准备尚未完成，请重新进入退回审批', updated_at=? where status='copying'").run(timestamp())
db.prepare("update expenses_feishu_revisions set status='unknown', error_message='服务重启时飞书重提结果尚未确认，为避免重复重提已锁定修改稿', updated_at=? where status='processing'").run(timestamp())
const initialRecoveryRows = db.prepare("select * from expenses_feishu_submissions where status in ('unknown','submitted')").all() as unknown as SubmissionRow[]
for (const submission of initialRecoveryRows) {
  const actor: ExpensesActor = { authUserId: submission.owner_auth_user_id, username: submission.actor_username, displayName: submission.actor_display_name, isPlatformAdmin: false }
  try {
    if (submission.status === 'unknown') repository.markBatchSubmissionUnknown(submission.batch_id, submission.owner_auth_user_id)
    else if (submission.audit_status !== 'complete') completeSubmissionAudit(submission, actor)
  } catch (error) { console.error('expenses.feishu_submission_startup_recovery_pending', errorText(error)) }
}
const recoveryRows = db.prepare(`select r.*,s.actor_username,s.actor_display_name
  from expenses_feishu_revisions r join expenses_feishu_submissions s on s.id=r.source_submission_id
  where r.status in ('unknown','submitted')`).all() as unknown as Array<RevisionRow & { actor_username: string; actor_display_name: string }>
for (const revision of recoveryRows) {
  const actor: ExpensesActor = {
    authUserId: revision.owner_auth_user_id,
    username: revision.actor_username,
    displayName: revision.actor_display_name || revision.actor_username,
    isPlatformAdmin: false,
  }
  try {
    if (revision.status === 'submitted') {
      repository.recordBatchFeishuResubmission(
        revision.batch_id, revision.owner_auth_user_id, revision.source_submission_id,
        revision.instance_code, revision.task_id, actor, revision.connection_id,
      )
    } else repository.markBatchResubmissionUnknown(revision.batch_id, revision.owner_auth_user_id, actor)
  } catch (error) {
    console.error('expenses.feishu_revision_startup_recovery_pending', { revisionId: revision.id, message: errorText(error) })
  }
}
db.prepare("update expenses_feishu_events_v2 set status='failed', error_message='服务重启后等待安全重试', updated_at=? where status='processing'").run(timestamp())
}
