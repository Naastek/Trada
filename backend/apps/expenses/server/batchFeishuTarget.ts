import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { HttpError } from './httpError.js'
import type { AuditActor, Batch } from './repositoryTypes.js'

export function migrateBatchFeishuTargets(db: DatabaseSync, ensureColumn: (db: DatabaseSync, table: string, column: string, definition: string) => boolean) {
  ensureColumn(db, 'expenses_batches', 'feishu_target_connection_id', "feishu_target_connection_id text not null default ''")
  ensureColumn(db, 'expenses_batches', 'feishu_target_approval_code', "feishu_target_approval_code text not null default ''")
  // Returned drafts have an original process in the revision ledger. Other
  // historical drafts stay unselected; a startup must not guess their target.
  if (db.prepare("select 1 from sqlite_master where type='table' and name='expenses_feishu_revisions'").get()) {
    db.exec(`update expenses_batches set
      feishu_target_connection_id=(select r.connection_id from expenses_feishu_revisions r where r.batch_id=expenses_batches.id limit 1),
      feishu_target_approval_code=(select r.approval_code from expenses_feishu_revisions r where r.batch_id=expenses_batches.id limit 1)
      where feishu_target_connection_id='' and feishu_target_approval_code=''
        and exists(select 1 from expenses_feishu_revisions r where r.batch_id=expenses_batches.id)`)
  }
}

interface MutableTargetBatch {
  updated_at: string
  revision_source_submission_id: string
  revision_connection_id: string
  feishu_target_connection_id: string
  feishu_target_approval_code: string
}

export function setBatchFeishuTarget(db: DatabaseSync, batchId: string, target: { connectionId: string; approvalCode: string }, expectedUpdatedAt: string, actor: AuditActor, callbacks: {
  requireMutableBatch: (batchId: string, ownerAuthUserId: string) => MutableTargetBatch
  touchBatch: (batchId: string) => void
  writeAudit: (actor: AuditActor, action: string, categoryName: string | null, summary: string) => unknown
  readBatch: () => Batch
}): Batch {
  if (!expectedUpdatedAt) throw new HttpError(400, '缺少批次版本，请刷新后重试')
  db.exec('begin immediate')
  try {
    const batch = callbacks.requireMutableBatch(batchId, actor.authUserId)
    if (batch.revision_source_submission_id && (batch.revision_connection_id !== target.connectionId || batch.feishu_target_approval_code !== target.approvalCode)) throw new HttpError(409, '退回修订必须沿原飞书审批流程重提')
    if (batch.updated_at !== expectedUpdatedAt) throw new HttpError(409, '报销批次已变化，请刷新后重试')
    if (batch.feishu_target_connection_id !== target.connectionId || batch.feishu_target_approval_code !== target.approvalCode) {
      db.prepare('update expenses_batches set feishu_target_connection_id=?,feishu_target_approval_code=? where id=? and owner_auth_user_id=?').run(target.connectionId, target.approvalCode, batchId, actor.authUserId)
      const groups = callbacks.readBatch().invoiceApprovalGroups ?? []
      if (groups.length) db.prepare('update expenses_batches set invoice_approval_groups_json=? where id=?').run(JSON.stringify(groups.map((group) => ({ ...group, bindings: {} }))), batchId)
      callbacks.touchBatch(batchId)
      if (target.connectionId) callbacks.writeAudit(actor, 'batch_feishu_target_selected', null, `选择报销批次审批流程：${batchId} / ${target.connectionId}`)
      else callbacks.writeAudit(actor, 'batch_feishu_target_cleared', null, `清空报销批次审批流程：${batchId}`)
    }
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
  return callbacks.readBatch()
}

export function createTargetedBatch(db: DatabaseSync, title: string, actor: AuditActor, target: { connectionId: string; approvalCode: string } | undefined, maxBatches: number, pdfCornerConfig: Batch['pdf_corner_config'], callbacks: {
  writeAudit: (actor: AuditActor, action: string, categoryName: string | null, summary: string) => unknown
}): Batch {
  const createdAt = new Date().toISOString()
  const batch: Batch = { id: randomUUID(), owner_auth_user_id: actor.authUserId, title, status: 'draft', pdf_corner_config: { ...pdfCornerConfig }, feishu_target_connection_id: target?.connectionId ?? '', feishu_target_approval_code: target?.approvalCode ?? '', created_at: createdAt, updated_at: createdAt }
  db.exec('begin immediate')
  try {
    const count = (db.prepare("select count(*) as count from expenses_batches where owner_auth_user_id = ? and status not in ('submitted', 'pruning')").get(actor.authUserId) as { count: number }).count
    if (count >= maxBatches) throw new HttpError(409, `每个账号最多保留 ${maxBatches} 个报销批次。请在报销工作台顶部的批次标签页中关闭旧批次后再试。`)
    db.prepare('insert into expenses_batches (id, owner_auth_user_id, title, status, feishu_target_connection_id, feishu_target_approval_code, created_at, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run(batch.id, batch.owner_auth_user_id, batch.title, batch.status, batch.feishu_target_connection_id, batch.feishu_target_approval_code, batch.created_at, batch.updated_at)
    callbacks.writeAudit(actor, 'batch_created', null, `创建报销批次：${batch.id}`)
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
  return batch
}
