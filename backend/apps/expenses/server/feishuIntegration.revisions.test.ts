import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { HttpError } from './httpError.js'
import { createRepository } from './repository.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, fixture, returnedApproval, seedDraftRevision } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses Feishu integration', () => {

  it('prepends the submitted purpose to the exact reimbursement summary and submits one idempotent approval instance', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const preview = await integration.preview('batch-1', actor)
    expect(preview.summary).toBe('报销人：张三\n报销总金额：¥128.45\n票据构成：共 2 张（普票 2 张）\n\n分类明细：\n差旅费：¥123.45，共 1 张发票\n交通费：¥5.00，共 1 张发票')
    const expected = { ...preview, reimbursementPurpose: '用于客户项目现场沟通产生的差旅费用' }
    const first = await integration.submit('batch-1', actor, expected)
    const second = await integration.submit('batch-1', actor, expected)
    expect(first).toMatchObject({ instanceCode: 'instance-1', duplicate: false })
    expect(second).toMatchObject({ instanceCode: 'instance-1', duplicate: true })
    expect(api.createInstance).toHaveBeenCalledTimes(1)
    expect(api.createInstance.mock.calls[0]?.[1].userId).toBe('feishu-user-1')
    expect(api.createInstance.mock.calls[0]?.[1].form).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'reason', type: 'textarea', value: `报销用途：用于客户项目现场沟通产生的差旅费用\n\n${preview.summary}` }),
      expect.objectContaining({ id: 'account', value: 'bank-option-1' }),
      expect.objectContaining({ id: 'attachments', value: ['报销明细.xlsx-code', '报销附件.pdf-code'] }),
    ]))
    expect(api.createInstance.mock.calls[0]?.[1].form).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'details', value: expect.arrayContaining([
        expect.arrayContaining([expect.objectContaining({ id: 'content', value: '差旅费' })]),
        expect.arrayContaining([expect.objectContaining({ id: 'content', value: '交通费' })]),
      ]) }),
    ]))
    integration.close()
  })

  it('resubmits an editable returned batch on the original Feishu task without creating another instance', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { revisionDetail } = seedDraftRevision(integration, repository)
    revisionDetail.items[0] = { ...revisionDetail.items[0]!, classification_category: '交通费', amount_cents: 7777 }
    api.getApprovalInstance.mockResolvedValue(returnedApproval())

    const preview = await integration.preview('batch-1', actor)
    const result = await integration.submit('batch-1', actor, { ...preview, reimbursementPurpose: '修正后的客户拜访费用' })

    expect(result).toMatchObject({ instanceCode: 'instance-returned', status: 'submitted', duplicate: false })
    expect(api.createInstance).not.toHaveBeenCalled()
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(api.resubmitTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'primary' }), expect.objectContaining({
      approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1',
    }))
    const form = api.resubmitTask.mock.calls[0]![1].form as Array<{ id: string; value: unknown }>
    expect(form).toContainEqual(expect.objectContaining({ id: 'reason', value: expect.stringContaining('修正后的客户拜访费用') }))
    expect(form.find((field) => field.id === 'details')?.value).toEqual([
      expect.arrayContaining([
        expect.objectContaining({ id: 'type', value: 'transport-option' }),
        expect.objectContaining({ id: 'amount', value: 82.77 }),
      ]),
    ])
    expect(repository.recordBatchFeishuResubmission).toHaveBeenCalledWith(
      'batch-1', actor.authUserId, 'source-submission-1', 'instance-returned', 'returned-task-1', actor, 'primary',
    )
    integration.close()
  })

  it('blocks returned-approval writes after shared identity revocation or an unverified restart', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
      feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedDraftRevision(integration, repository)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    const active = { authUserId: actor.authUserId, tenantKey: 'tenant-1', userId: 'feishu-user-1',
      displayName: '张三', status: 'active' as const, version: 1 }
    const bridge = (identity: typeof active | null) => ({
      resolve: vi.fn(async () => [{ connectionId: 'primary', identity }]), record: vi.fn(),
    })
    await integration.synchronizeSharedIdentity(actor, 'synthetic-cookie', bridge(active))
    const before = await integration.preview('batch-1', actor)
    await integration.synchronizeSharedIdentity(actor, 'synthetic-cookie', bridge(null))
    expect(integration.identity(actor.authUserId)).toBeNull()
    api.getApprovalInstance.mockClear()
    await expect(integration.createRevision('source-submission-1', actor)).rejects.toThrow('恢复原飞书连接')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('绑定飞书账号')
    await expect(integration.submit('batch-1', actor, before)).rejects.toThrow()
    expect(api.resubmitTask).not.toHaveBeenCalled()
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    try {
      expect(restarted.identity(actor.authUserId)).toBeNull()
      await expect(restarted.createRevision('source-submission-1', actor)).rejects.toThrow('恢复原飞书连接')
      await expect(restarted.preview('batch-1', actor)).rejects.toThrow('绑定飞书账号')
      await expect(restarted.submit('batch-1', actor, before)).rejects.toThrow()
      expect(api.resubmitTask).not.toHaveBeenCalled()
    } finally { restarted.close() }
  })

  it('requires the original owner and one pending applicant start task before reusing a revision', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedDraftRevision(integration, repository)

    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    await expect(integration.createRevision('source-submission-1', actor)).resolves.toEqual({ batchId: 'batch-1' })
    await expect(integration.createRevision('source-submission-1', { ...actor, authUserId: 'other-user' })).rejects.toThrow('未找到本人可修改')

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(),
      task_list: [
        { id: 'returned-task-1', status: 'PENDING', user_id: 'feishu-user-1', node_name: '发起人' },
        { id: 'returned-task-2', status: 'PENDING', user_id: 'feishu-user-1', node_name: '发起人' },
      ],
    })
    await expect(integration.createRevision('source-submission-1', actor)).rejects.toThrow('没有退回到本人发起节点')

    api.getApprovalInstance.mockResolvedValue({ ...returnedApproval(), status: 'REJECTED' })
    await expect(integration.createRevision('source-submission-1', actor)).rejects.toThrow('没有退回到本人发起节点')
    integration.close()
  })

  it('marks a directory-setup failure as retryable and preserves the original files for the next revision attempt', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-directory-failure-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([120, 120]).drawRectangle({ x: 15, y: 20, width: 90, height: 80 })
    const sourceBytes = await sourceDocument.save()
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, sourceBytes)
    const sqlitePath = join(directory, 'expenses.sqlite')
    const actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-1', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: sourceBytes.length, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    const actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(actualIntegration as unknown as { db: DatabaseSync }).db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-directory-failure', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-directory-failure-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    vi.spyOn(actualIntegration as unknown as { revisionDirectory(batchId: string): Promise<unknown> }, 'revisionDirectory')
      .mockRejectedValueOnce(new Error('injected revision directory failure'))

    await expect(actualIntegration.createRevision('source-submission-directory-failure', actor)).rejects.toThrow('injected revision directory failure')
    const db = (actualIntegration as unknown as { db: DatabaseSync }).db
    const failedRevision = db.prepare('select batch_id,status from expenses_feishu_revisions where source_submission_id=?').get('source-submission-directory-failure') as { batch_id: string; status: string }
    expect(failedRevision.status).toBe('failed')
    expect(actualRepository.getBatch(failedRevision.batch_id, actor.authUserId)).toBeUndefined()
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))

    const retry = await actualIntegration.createRevision('source-submission-directory-failure', actor)
    expect(retry.batchId).not.toBe(failedRevision.batch_id)
    expect(actualRepository.getBatch(retry.batchId, actor.authUserId)?.status).toBe('draft')
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))
    actualIntegration.close()
    actualRepository.close()
  })

  it('keeps copied files when finalization committed the draft before its lookup failed', async () => {
    const storageDir = join(mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-finalize-failure-')), 'uploads')
    directories.push(resolve(storageDir, '..'))
    const { api, directory, integration, repository, sourcePath } = await fixture(undefined, { storageDir })
    const sourceBytes = readFileSync(sourcePath)
    await mkdir(storageDir, { recursive: true })
    const safeSourcePath = join(storageDir, 'source.pdf')
    await writeFile(safeSourcePath, sourceBytes)
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-finalize-failure', 'source-batch-finalize-failure', '2026-09-02T00:00:00.000Z', actor.authUserId, actor.username, actor.displayName,
      '原始报销', 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-finalize-failure-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const revisionRepository = repository as unknown as {
      prepareBatchRevision: ReturnType<typeof vi.fn>
      finalizeBatchRevision: ReturnType<typeof vi.fn>
    }
    let copiedPath = ''
    let finalizedBatchId = ''
    vi.mocked(repository.getBatch).mockImplementation((batchId, ownerAuthUserId) => batchId === finalizedBatchId && ownerAuthUserId === actor.authUserId
      ? {
          id: batchId, owner_auth_user_id: actor.authUserId, title: '修订稿', status: 'draft',
          pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' },
          created_at: '2026-09-02T00:00:00.000Z', updated_at: '2026-09-02T00:00:01.000Z',
        }
      : undefined)
    revisionRepository.prepareBatchRevision = vi.fn((_sourceBatchId: string, batchId: string, destinationDirectory: string) => {
      copiedPath = join(destinationDirectory, 'copied-invoice.pdf')
      return { batchId, copies: [{ sourcePath: safeSourcePath, destinationPath: copiedPath }] }
    })
    revisionRepository.finalizeBatchRevision = vi.fn((batchId: string) => {
      finalizedBatchId = batchId
      throw new Error('injected finalization lookup failure')
    })
    api.getApprovalInstance.mockResolvedValue(returnedApproval())

    await expect(integration.createRevision('source-submission-finalize-failure', actor)).rejects.toThrow('injected finalization lookup failure')
    const failedRevision = db.prepare('select batch_id,status from expenses_feishu_revisions where source_submission_id=?').get('source-submission-finalize-failure') as { batch_id: string; status: string }
    expect(failedRevision.status).toBe('failed')
    expect(readFileSync(copiedPath)).toEqual(sourceBytes)

    await expect(integration.createRevision('source-submission-finalize-failure', actor)).resolves.toEqual({ batchId: failedRevision.batch_id })
    expect(readFileSync(copiedPath)).toEqual(sourceBytes)
    expect(directory).toBeTruthy()
    integration.close()
  })

  it('retries a restart-interrupted revision with a new directory without deleting the stale directory', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-restart-copying-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([120, 120]).drawRectangle({ x: 15, y: 20, width: 90, height: 80 })
    const sourceBytes = await sourceDocument.save()
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, sourceBytes)
    const sqlitePath = join(directory, 'expenses.sqlite')
    const actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-restart', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: sourceBytes.length, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-restart-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    let actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const db = (actualIntegration as unknown as { db: DatabaseSync }).db
    db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-restart-copying', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-restart-copying-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const staleBatchId = 'stale-revision-batch'
    const staleDirectory = join(storageDir, staleBatchId)
    await mkdir(staleDirectory, { recursive: true })
    await writeFile(join(staleDirectory, 'unmanaged-marker.txt'), 'preserve until an explicit cleanup flow owns it')
    actualRepository.prepareBatchRevision(sourceBatch.id, staleBatchId, staleDirectory, {
      sourceSubmissionId: 'source-submission-restart-copying', connectionId: 'primary', approvalCode: 'approval-1', serialNumber: '202609020007', returnReason: '请修正费用信息',
    }, actor)
    db.prepare(`insert into expenses_feishu_revisions(
      id,source_submission_id,source_batch_id,batch_id,owner_auth_user_id,connection_id,approval_code,instance_code,task_id,
      feishu_user_id,serial_number,return_reason,batch_updated_at,form_sha256,batch_title,total_amount_cents,invoice_count,submitted_at,
      status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'restart-copying-revision', 'source-submission-restart-copying', sourceBatch.id, staleBatchId, actor.authUserId, 'primary', 'approval-1',
      'instance-returned', 'returned-task-1', 'feishu-user-1', '202609020007', '请修正费用信息', '', '', '', 0, 0, '',
      'copying', '', '2026-09-02T01:00:00.000Z', '2026-09-02T01:00:00.000Z',
    )
    actualIntegration.close()

    actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:01:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    expect((actualIntegration as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_revisions where id=?').get('restart-copying-revision')).toEqual({ status: 'failed' })
    expect(actualRepository.getBatch(staleBatchId, actor.authUserId)?.status).toBe('copying')

    const retry = await actualIntegration.createRevision('source-submission-restart-copying', actor)
    expect(retry.batchId).not.toBe(staleBatchId)
    expect(actualRepository.getBatch(retry.batchId, actor.authUserId)?.status).toBe('draft')
    expect(actualRepository.getBatch(staleBatchId, actor.authUserId)).toBeUndefined()
    expect(existsSync(join(staleDirectory, 'unmanaged-marker.txt'))).toBe(true)
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))
    actualIntegration.close()
    actualRepository.close()
  })

  it('locks an ambiguous resubmit and reconciles it only when the remote form is exactly the sent revision', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { db } = seedDraftRevision(integration, repository)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    api.resubmitTask.mockRejectedValueOnce(new TypeError('socket disconnected after request write'))
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('socket disconnected')
    expect(repository.markBatchResubmissionUnknown).toHaveBeenCalledWith('batch-1', actor.authUserId, actor)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'unknown' })
    const sentForm = api.resubmitTask.mock.calls[0]![1].form

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(JSON.stringify([{ id: 'reason', type: 'textarea', value: '另一份表单' }])),
      task_list: [{ id: 'next-approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '部门审批' }],
    })
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书当前表单与本次修改稿不一致')
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'unknown' })

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(JSON.stringify(sentForm)),
      task_list: [{ id: 'next-approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '部门审批' }],
    })
    api.getApprovalDefinition.mockRejectedValue(new Error('definition unavailable'))
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ instanceCode: 'instance-returned', duplicate: true })
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'submitted' })
    integration.close()
  })

  it('releases a returned revision for retry only after a structured Feishu rejection', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { db } = seedDraftRevision(integration, repository)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    api.resubmitTask.mockRejectedValueOnce(new HttpError(409, '飞书拒绝：审批任务状态不允许重新提交'))
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('审批任务状态不允许')
    expect(repository.releaseBatchExport).toHaveBeenCalledWith('batch-1', actor.authUserId)
    expect(repository.markBatchResubmissionUnknown).not.toHaveBeenCalled()
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'failed' })

    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.resubmitTask).toHaveBeenCalledTimes(2)
    integration.close()
  })

  it('keeps a remotely accepted revision immutable across restart and completes its local archive recovery', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-restart-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([120, 120]).drawRectangle({ x: 15, y: 20, width: 90, height: 80 })
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, await sourceDocument.save())
    const sqlitePath = join(directory, 'expenses.sqlite')
    let actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-1', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: 100, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    let actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(actualIntegration as unknown as { db: DatabaseSync }).db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-restart', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-restart-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const { batchId: revisionBatchId } = await actualIntegration.createRevision('source-submission-restart', actor)
    const preview = await actualIntegration.preview(revisionBatchId, actor)
    vi.spyOn(actualRepository, 'recordBatchFeishuResubmission').mockImplementationOnce(() => { throw new Error('simulated sqlite busy after remote acceptance') })

    await expect(actualIntegration.submit(revisionBatchId, actor, preview)).resolves.toMatchObject({
      instanceCode: 'instance-returned', status: 'submitted', localAuditPending: true,
    })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('exporting')
    actualIntegration.close()
    actualRepository.close()

    actualRepository = createRepository({ sqlitePath })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('exporting')
    expect(() => actualRepository.updateBatchItem(revisionBatchId, 'source-item-1', { amount: 99 }, actor)).toThrow('正在导出')
    expect(() => actualRepository.beginBatchDeletion(revisionBatchId, actor)).toThrow('正在处理或等待重提确认')

    actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:01:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('submitted')
    expect(() => actualRepository.updateBatchItem(revisionBatchId, 'missing', { amount: 99 }, actor)).toThrow('审批已提交')
    expect(() => actualRepository.beginBatchDeletion(revisionBatchId, actor)).toThrow('必须保留原始批次')
    actualIntegration.close()
    actualRepository.close()
  })

  it('uploads a size-optimized PDF when the reimbursement contains a large scanned image', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const width = 2800
    const height = 3600
    const pixels = Buffer.alloc(width * height * 3)
    for (let offset = 0; offset < pixels.length; offset += 3) {
      const pixel = offset / 3
      const x = pixel % width
      const y = Math.floor(pixel / width)
      pixels[offset] = (x * 17 + y * 13) % 256
      pixels[offset + 1] = (x * 7 + y * 29) % 256
      pixels[offset + 2] = (x * 31 + y * 5) % 256
    }
    const sourcePath = join(directories.at(-1)!, 'large-scan.jpg')
    await writeFile(sourcePath, await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 96 }).toBuffer())
    const baseDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const detail = { ...baseDetail, items: [{ ...baseDetail.items[0]!, original_filename: '高清扫描发票.jpg', stored_path: sourcePath, media_type: 'image/jpeg' as const }] }
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(detail)
    vi.mocked(repository.beginBatchExport).mockReturnValue(detail)

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    const pdfUpload = api.uploadFile.mock.calls.find(([, name]) => name === '报销附件.pdf')

    expect(pdfUpload?.[2].byteLength).toBeLessThan(18 * 1024 * 1024)
    integration.close()
  })

  it('rejects a concurrent second submission while the first request owns the batch snapshot', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    let finish!: (value: string) => void
    api.createInstance.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve }))
    const preview = await integration.preview('batch-1', actor)
    const first = integration.submit('batch-1', actor, preview)
    await vi.waitFor(() => expect(api.createInstance).toHaveBeenCalledTimes(1))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('核对回执')
    finish('instance-1')
    await expect(first).resolves.toMatchObject({ instanceCode: 'instance-1' })
    integration.close()
  })

  it('keeps the Feishu success receipt even when releasing the local batch lock fails', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    vi.mocked(repository.releaseBatchExport).mockImplementationOnce(() => { throw new Error('sqlite busy') })
    const preview = await integration.preview('batch-1', actor)
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', status: 'submitted' })
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', duplicate: true })
    expect(repository.releaseBatchExport).toHaveBeenCalledTimes(2)
    integration.close()
  })

  it('persists a retryable audit-pending receipt instead of releasing the batch when local audit fails', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    vi.mocked(repository.recordBatchFeishuSubmission).mockImplementationOnce(() => { throw new Error('sqlite busy') })
    const preview = await integration.preview('batch-1', actor)
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', localAuditPending: true })
    expect(repository.markBatchSubmitted).toHaveBeenCalledWith('batch-1', actor.authUserId)
    expect(repository.releaseBatchExport).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ duplicate: true, localAuditPending: false })
    expect(repository.recordBatchFeishuSubmission).toHaveBeenCalledTimes(2)
    expect(repository.releaseBatchExport).toHaveBeenCalledTimes(1)
    integration.close()
  })

  it('rejects a confirmation created before the Feishu mapping changes', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const preview = await integration.preview('batch-1', actor)
    integration.saveConnection({ ...config(), name: '费用报销（新配置）' }, admin)
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书审批配置已变化')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('rejects a confirmation after the administrator changes the approval identity', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-2', feishuUserName: '李四', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书审批身份或收款账户已变化')
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })
})
