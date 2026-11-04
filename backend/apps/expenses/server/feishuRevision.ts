import { randomUUID } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile,lstat,mkdir,realpath,rm } from 'node:fs/promises'
import { isAbsolute,relative,resolve } from 'node:path'
import type { DatabaseSync } from 'node:sqlite'
import type { ExpensesActor } from './auth.js'
import type { FeishuApi } from './feishuApi.js'
import { errorText } from './feishuApi.js'
import { text } from './feishuDefinitionModel.js'
import { returnedTaskSnapshot } from './feishuFormHelpers.js'
import type { submittedReader } from './feishuHistoricalReader.js'
import type { FeishuConnection,FeishuIdentityLink,RevisionRow,SubmissionRow } from './feishuTypes.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

interface RevisionHost {
  db: DatabaseSync
  repository: Repository
  api: FeishuApi
  revisionDirectory(batchId: string): Promise<{ storageRoot: string; directory: string }>
  assertRevisionSourceFile(storageRoot: string, sourcePath: string): Promise<string>
  failRevisionPreparation(revision: RevisionRow, actor: ExpensesActor, error: unknown, createdDirectory?: string): Promise<void>
  timestamp(): string
  writeAudit(actor: ExpensesActor, action: string, summary: string): void
  submittedReader(submission: SubmissionRow): ReturnType<typeof submittedReader>
  connection(id: string, required: boolean): FeishuConnection | null
  identity(userId: string, connectionId: string): FeishuIdentityLink | null
}

export async function revisionDirectory(batchId: string, storageDir?: string) {
    const storageRoot = resolve(storageDir ?? resolve(process.cwd(), 'data/uploads'))
    await mkdir(storageRoot, { recursive: true })
    const realRoot = await realpath(storageRoot)
    const directory = resolve(realRoot, batchId)
    const relativePath = relative(realRoot, directory)
    if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new HttpError(409, '退回修订存储目录无效')
    return { storageRoot: realRoot, directory }
  }

export async function assertRevisionSourceFile(storageRoot: string, sourcePath: string) {
    const info = await lstat(sourcePath).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(409, '原报销附件已缺失，无法创建可编辑修订')
    const realSource = await realpath(sourcePath)
    const relativePath = relative(storageRoot, realSource)
    if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new HttpError(409, '原报销附件不在当前存储目录，无法安全创建修订')
    return realSource
  }

export async function failRevisionPreparation(host: Pick<RevisionHost, 'repository' | 'db' | 'timestamp' | 'writeAudit'>, revision: RevisionRow, actor: ExpensesActor, error: unknown, createdDirectory?: string) {
    let removeCreatedDirectory = false
    try {
      const batch = host.repository.getBatch(revision.batch_id, actor.authUserId)
      if (!batch) removeCreatedDirectory = true
      else if (batch.status === 'copying') {
        host.repository.abortBatchRevision(revision.batch_id, actor)
        removeCreatedDirectory = true
      }
    } catch { /* Keep the directory when batch cleanup cannot prove it is safe. */ }
    if (createdDirectory && removeCreatedDirectory) await rm(createdDirectory, { recursive: true, force: true }).catch(() => undefined)
    host.db.exec('begin immediate')
    try {
      host.db.prepare("update expenses_feishu_revisions set status='failed',error_message=?,updated_at=? where id=?").run(errorText(error), host.timestamp(), revision.id)
      host.writeAudit(actor, 'feishu_revision_failed', `退回审批修订准备失败：${revision.id}`)
      host.db.exec('commit')
    } catch (auditError) {
      host.db.exec('rollback')
      console.error('expenses.feishu_revision_failure_audit_failed', errorText(auditError))
    }
  }

export function createRevisionWorker(host: RevisionHost) {
  return {
    ...host,
  async createRevision(sourceSubmissionId: string, actor: ExpensesActor): Promise<{ batchId: string }> {
    const submission = this.db.prepare("select * from expenses_feishu_submissions where id = ? and owner_auth_user_id = ? and status = 'submitted' and instance_code <> ''").get(sourceSubmissionId, actor.authUserId) as unknown as SubmissionRow | undefined
    if (!submission) throw new HttpError(404, '未找到本人可修改的飞书审批')
    const { scope, connection } = this.submittedReader(submission); if (scope.readerOnly) throw new HttpError(409, '该历史审批仅可读取，不能凭补录的读取证明创建修改稿')
    if (!this.connection(submission.connection_id, false)?.enabled) throw new HttpError(409, '原飞书连接已停用，不能重新提交')
    const identity = this.identity(actor.authUserId, connection.id)
    if (!identity || identity.feishuUserId !== scope.feishuUserId) throw new HttpError(409, '请先恢复原飞书连接下的本人身份绑定')
    const instance = await this.api.getApprovalInstance(connection, submission.instance_code)
    if (text(instance.approval_code) && text(instance.approval_code) !== scope.approvalCode) throw new HttpError(409, '原审批流程与当前连接不匹配')
    const returned = returnedTaskSnapshot(instance, scope.feishuUserId!)
    if (!returned?.taskId) throw new HttpError(409, '该审批没有退回到本人发起节点，不能创建修改稿')

    let revision = this.db.prepare('select * from expenses_feishu_revisions where source_submission_id = ? and task_id = ?').get(submission.id, returned.taskId) as unknown as RevisionRow | undefined
    if (revision?.owner_auth_user_id !== undefined && revision.owner_auth_user_id !== actor.authUserId) throw new HttpError(403, '不能修改其他人的退回审批')
    if (revision?.status === 'processing' || revision?.status === 'unknown' || revision?.status === 'submitted') throw new HttpError(409, '该退回审批已经重提或正在确认结果')
    const existingBatch = revision ? this.repository.getBatch(revision.batch_id, actor.authUserId) : undefined
    if (existingBatch?.status === 'draft') {
      if (revision!.status !== 'draft') this.db.prepare("update expenses_feishu_revisions set status='draft',error_message='',updated_at=? where id=?").run(this.timestamp(), revision!.id)
      return { batchId: revision!.batch_id }
    }
    if (revision?.status === 'copying') throw new HttpError(409, '该退回审批修订正在准备，请勿重复操作')

    let preparationStarted = false
    let createdDirectory: string | undefined
    try {
      if (revision) {
        if (existingBatch?.status === 'copying') this.repository.abortBatchRevision(revision.batch_id, actor)
        const retryBatchId = randomUUID()
        this.db.exec('begin immediate')
        try {
          this.db.prepare("update expenses_feishu_revisions set batch_id=?,status='copying',error_message='',serial_number=?,return_reason=?,updated_at=? where id=?").run(retryBatchId, returned.serialNumber, returned.returnReason, this.timestamp(), revision.id)
          this.writeAudit(actor, 'feishu_revision_retried', `重新准备退回审批修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) { this.db.exec('rollback'); throw error }
        preparationStarted = true
        revision = this.db.prepare('select * from expenses_feishu_revisions where id = ?').get(revision.id) as unknown as RevisionRow
      } else {
        const timestamp = this.timestamp()
        revision = {
          id: randomUUID(), source_submission_id: submission.id, source_batch_id: '', batch_id: randomUUID(), owner_auth_user_id: actor.authUserId,
          connection_id: connection.id, approval_code: connection.approvalCode, instance_code: submission.instance_code,
          task_id: returned.taskId, feishu_user_id: identity.feishuUserId, serial_number: returned.serialNumber,
          return_reason: returned.returnReason, batch_updated_at: '', form_sha256: '', batch_title: '', total_amount_cents: 0, invoice_count: 0,
          submitted_at: '', status: 'copying', error_message: '', created_at: timestamp, updated_at: timestamp,
        }
        this.db.exec('begin immediate')
        try {
          this.db.prepare(`insert into expenses_feishu_revisions(
            id,source_submission_id,source_batch_id,batch_id,owner_auth_user_id,connection_id,approval_code,instance_code,task_id,
            feishu_user_id,serial_number,return_reason,batch_updated_at,form_sha256,batch_title,total_amount_cents,invoice_count,submitted_at,
            status,error_message,created_at,updated_at
          ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            revision.id, revision.source_submission_id, '', revision.batch_id, revision.owner_auth_user_id,
            revision.connection_id, revision.approval_code, revision.instance_code, revision.task_id,
            revision.feishu_user_id, revision.serial_number, revision.return_reason, '', '', '', 0, 0, '', revision.status, '', timestamp, timestamp,
          )
          this.writeAudit(actor, 'feishu_revision_reserved', `登记退回审批修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) {
          this.db.exec('rollback')
          const existing = this.db.prepare('select * from expenses_feishu_revisions where source_submission_id = ? and task_id = ?').get(submission.id, returned.taskId) as unknown as RevisionRow | undefined
          if (existing) return this.createRevision(sourceSubmissionId, actor)
          throw error
        }
        preparationStarted = true
      }

      const activeRevision = revision!
      const previousRevision = this.db.prepare("select batch_id from expenses_feishu_revisions where source_submission_id = ? and status = 'submitted' and id <> ? order by updated_at desc, id desc limit 1").get(submission.id, activeRevision.id) as { batch_id: string } | undefined
      const sourceBatchId = previousRevision?.batch_id || submission.batch_id
      this.db.prepare('update expenses_feishu_revisions set source_batch_id=? where id=?').run(sourceBatchId, activeRevision.id)
      activeRevision.source_batch_id = sourceBatchId
      const paths = await this.revisionDirectory(activeRevision.batch_id)
      await mkdir(paths.directory, { recursive: false })
      createdDirectory = paths.directory
      const prepared = this.repository.prepareBatchRevision(sourceBatchId, activeRevision.batch_id, paths.directory, {
        sourceSubmissionId: submission.id,
        connectionId: connection.id,
        approvalCode: connection.approvalCode,
        serialNumber: returned.serialNumber,
        returnReason: returned.returnReason,
      }, actor)
      for (const copy of prepared.copies) {
        const sourcePath = await this.assertRevisionSourceFile(paths.storageRoot, copy.sourcePath)
        await copyFile(sourcePath, copy.destinationPath, fsConstants.COPYFILE_EXCL)
      }
      const batch = this.repository.finalizeBatchRevision(activeRevision.batch_id, actor)
      createdDirectory = undefined
      this.db.exec('begin immediate')
      try {
        this.db.prepare("update expenses_feishu_revisions set status='draft',batch_updated_at=?,error_message='',updated_at=? where id=?").run(batch.updated_at, this.timestamp(), activeRevision.id)
        this.writeAudit(actor, 'feishu_revision_created', `完成退回审批修订：${activeRevision.id}`)
        this.db.exec('commit')
      } catch (error) { this.db.exec('rollback'); throw error }
      return { batchId: activeRevision.batch_id }
    } catch (error) {
      if (preparationStarted && revision) await this.failRevisionPreparation(revision, actor, error, createdDirectory)
      throw error
    }
  }

  }
}
