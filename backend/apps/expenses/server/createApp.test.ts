import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, resolveDefaultPdfFontPath, validateFeishuMappingTarget } from './createApp.js'
import { HttpError } from './httpError.js'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('accepts authenticated Feishu event challenges before PassAuth middleware', async () => {
    const integration = {
      verifyEvent: vi.fn((body: unknown) => body as Record<string, unknown>),
      queueEvent: vi.fn(),
      processQueuedEvent: vi.fn(),
      refreshSubmittedStatuses: vi.fn(),
      listInbox: vi.fn(() => [{ id: 'submission-1', batchId: 'batch-1', status: 'pending' }]),
    }
    const eventApp = createApp(repository, { storageDir: join(directory, 'uploads'), feishuIntegration: integration as never, authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false } })

    const server = await testServers.listen(eventApp)
    await request(server).post('/api/integrations/feishu/events').send({ token: 'valid', challenge: 'challenge-value' }).expect(404)
    await request(server).post('/api/integrations/feishu/events/guanghui').send({ token: 'valid', challenge: 'challenge-value' }).expect(200, { challenge: 'challenge-value' })
    expect(integration.queueEvent).not.toHaveBeenCalled()

    const queued = { id: 'event-1' }
    integration.queueEvent.mockReturnValueOnce(queued)
    await request(server).post('/api/integrations/feishu/events/guanghui').send({ token: 'valid', event: { instance_code: 'instance-1' } }).expect(200, { code: 0 })
    expect(integration.queueEvent).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(integration.processQueuedEvent).toHaveBeenCalledWith(queued))

    await request(await testServers.listen(eventApp)).get('/api/feishu/inbox').expect(200, { approvals: [{ id: 'submission-1', batchId: 'batch-1', status: 'pending' }] })
    expect(integration.listInbox).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'unused' }))
  })


  it('routes receipt reconciliation through the authenticated actor without a new submit payload', async () => {
    const reconcileSubmission = vi.fn(async () => ({ status: 'unknown', duplicate: true }))
    const receiptApp = createApp(repository, { storageDir: join(directory, 'uploads'), feishuIntegration: { reconcileSubmission } as never, authOverride: { authUserId: 'owner', username: 'owner', displayName: 'Owner', isPlatformAdmin: false } })
    await request(await testServers.listen(receiptApp)).post('/api/batches/pending/feishu/reconcile').send({ authUserId: 'foreign' }).expect(200, { status: 'unknown', duplicate: true })
    expect(reconcileSubmission).toHaveBeenCalledWith('pending', expect.objectContaining({ authUserId: 'owner' }))
  })

  it('creates an editable revision only through the authenticated approval route', async () => {
    const createRevision = vi.fn(async () => ({ batchId: 'revision-batch-1' }))
    const revisionApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { createRevision } as never,
      authOverride: { authUserId: 'user-1', username: 'user', displayName: '张三', isPlatformAdmin: false },
    })

    await request(await testServers.listen(revisionApp)).post('/api/feishu/approvals/submission-1/revision').expect(200, { batchId: 'revision-batch-1' })
    expect(createRevision).toHaveBeenCalledWith('submission-1', expect.objectContaining({ authUserId: 'user-1' }))
  })

  it('forwards an explicit Feishu event connection to verification and queueing', async () => {
    const queued = { id: 'north-event-1' }
    const integration = {
      verifyEvent: vi.fn((body: unknown) => body as Record<string, unknown>),
      queueEvent: vi.fn(() => queued),
      processQueuedEvent: vi.fn(),
    }
    const eventApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: integration as never,
      authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false },
    })
    const payload = { token: 'north-token', event: { instance_code: 'north-instance-1' } }

    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events/north').send(payload).expect(200, { code: 0 })

    expect(integration.verifyEvent).toHaveBeenCalledWith(payload, 'north')
    expect(integration.queueEvent).toHaveBeenCalledWith(payload, 'north')
    await vi.waitFor(() => expect(integration.processQueuedEvent).toHaveBeenCalledWith(queued))
  })

  it('rejects a token for another Feishu connection instead of falling back to primary', async () => {
    const integration = {
      verifyEvent: vi.fn((body: unknown, connectionId: string) => {
        const token = typeof body === 'object' && body && 'token' in body ? body.token : undefined
        const expectedToken = connectionId === 'north' ? 'north-token' : 'primary-token'
        if (token !== expectedToken) throw new HttpError(401, '飞书事件校验失败')
        return body as Record<string, unknown>
      }),
      queueEvent: vi.fn(),
      processQueuedEvent: vi.fn(),
    }
    const eventApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: integration as never,
      authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false },
    })
    const payload = { token: 'primary-token', event: { instance_code: 'wrong-connection-instance' } }

    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events/north').send(payload).expect(401, { message: '飞书事件校验失败' })

    expect(integration.verifyEvent).toHaveBeenCalledWith(payload, 'north')
    expect(integration.queueEvent).not.toHaveBeenCalled()
  })

  it('does not automatically remove submitted approval details when the inbox is opened', async () => {
    const actor = { authUserId: 'retention-user', username: 'retention-user', displayName: 'Retention user', isPlatformAdmin: false }
    const oldBatch = repository.createBatch('待清理的旧审批', actor)
    repository.beginBatchExport(oldBatch.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(oldBatch.id, actor.authUserId, 'old-instance', actor)
    const removeStoredBatchFiles = vi.fn()
    const integration = {
      refreshSubmittedStatuses: vi.fn(),
      listInbox: vi.fn(() => []),
    }
    const retentionApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      removeStoredBatchFiles,
      feishuIntegration: integration as never,
      authOverride: actor,
    })

    await request(await testServers.listen(retentionApp)).get('/api/feishu/inbox').expect(200, { approvals: [] })

    expect(repository.getBatch(oldBatch.id, actor.authUserId)).toBeDefined()
    expect(removeStoredBatchFiles).not.toHaveBeenCalled()
  })

  it('keeps every draft recoverable when bulk workbench file cleanup fails', async () => {
    const actor = { authUserId: 'bulk-user', username: 'bulk-user', displayName: 'Bulk user', isPlatformAdmin: false }
    const first = repository.createBatch('草稿一', actor)
    const second = repository.createBatch('草稿二', actor)
    const removeStoredBatchFiles = vi.fn().mockRejectedValueOnce(new Error('storage unavailable')).mockResolvedValueOnce(undefined)
    const bulkApp = createApp(repository, { storageDir: join(directory, 'uploads'), removeStoredBatchFiles, authOverride: actor })

    await request(await testServers.listen(bulkApp)).delete('/api/batches').expect(500)
    expect(repository.getBatch(first.id, actor.authUserId)?.status).toBe('deleting')
    expect(repository.getBatch(second.id, actor.authUserId)?.status).toBe('deleting')

    const response = await request(await testServers.listen(bulkApp)).delete('/api/batches').expect(200)
    expect(response.body.deleted).toHaveLength(2)
    expect(new Set(response.body.deleted)).toEqual(new Set([first.id, second.id]))
    expect(repository.getBatch(first.id, actor.authUserId)).toBeUndefined()
    expect(repository.getBatch(second.id, actor.authUserId)).toBeUndefined()
  })

  it('validates and forwards a Feishu OpenAPI submission', async () => {
    const submit = vi.fn().mockResolvedValue({ status: 'submitted', instanceCode: 'instance-1', duplicate: false, localAuditPending: false })
    vi.spyOn(repository, 'getBatchExportDetail').mockReturnValue({ batch: {} as never, items: [{ id: 'item-1', kind: 'invoice', paired_item_id: null } as never], attachments: [], exceptions: [] })
    const submitApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { submit } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      now: () => new Date('2026-07-24T08:30:00.000Z'),
    })

    const pdfExportSettingsRevision = createHash('sha256').update(JSON.stringify(repository.getPdfExportSettings())).digest('hex')
    const definitionFingerprint = 'a'.repeat(64)
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, definitionFingerprint, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', reimbursementPurpose: '  用于客户拜访  ', companyOptionId: 'company-1', pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: ['item-1'], connectSelections: { connect1: 'instance-approved' }, workflowValues: { businessType: 'daily-expense' } }).expect(200, { status: 'submitted', instanceCode: 'instance-1', duplicate: false, localAuditPending: false })
    expect(submit).toHaveBeenCalledWith('batch-1', expect.objectContaining({ authUserId: 'a-1' }), {
      batchUpdatedAt: 'v1',
      connectionId: 'primary',
      connectionRevision: 2,
      definitionFingerprint,
      feishuUserId: 'feishu-1',
      accountOptionId: '',
      accountBindingKey: 'account-v1',
      reimbursementPurpose: '用于客户拜访',
      companyOptionId: 'company-1',
      exportDate: '2026-07-24',
      pdfExportSettings: repository.getPdfExportSettings(),
      connectSelections: { connect1: 'instance-approved' },
      workflowValues: { businessType: 'daily-expense' },
    })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', reimbursementPurpose: '用'.repeat(501), pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: ['item-1'] }).expect(400, { message: '报销用途说明不能超过 500 字' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: [] }).expect(400, { message: '提交前必须逐张目视复核当前批次的全部发票' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision: 'stale', exportDate: '2026-07-24' }).expect(409, { message: 'PDF 信息栏设置已变化，请重新预览后提交' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision, exportDate: '2026-07-23' }).expect(409, { message: '报销导出日期已变化，请重新预览后提交' })
  })

  it('adds the effective PDF corner settings to the submission review preview', async () => {
    const preview = vi.fn().mockResolvedValue({ batchId: 'batch-1', batchUpdatedAt: 'v1', connectFields: [] })
    const previewApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { preview } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      now: () => new Date('2026-07-24T08:30:00.000Z'),
    })

    const response = await request(await testServers.listen(previewApp)).get('/api/batches/batch-1/feishu/preview?connectionId=primary').expect(200)

    expect(response.body).toMatchObject({
      batchId: 'batch-1',
      exportDate: '2026-07-24',
      pdfExportSettingsRevision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      pdfExportSettings: {
        separator: '/',
        fields: ['sequence', 'filename', 'category', 'amount'],
      },
    })
    expect(preview).toHaveBeenCalledWith('batch-1', expect.objectContaining({ authUserId: 'a-1' }), 'primary')
  })

  it('returns a clear retirement response for the former native-account sync endpoint', async () => {
    const syncApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(syncApp)).post('/api/feishu/identity/native-account/sync').send({ connectionId: 'primary', serialId: '202607200008' }).expect(410, { message: '飞书原生收款账户同步已退役。请把审批控件改为“报销款收款账户”多行文本，并在报销工作台维护收款账户。' })
  })

  it('reads and updates only the current actor receipt account setting', async () => {
    const receiptAccountSetting = vi.fn().mockReturnValue({ value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' })
    const updateReceiptAccountSetting = vi.fn().mockReturnValue({ value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' })
    const settingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { receiptAccountSetting, updateReceiptAccountSetting } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(settingApp)).get('/api/feishu/receipt-account').expect(200, { setting: { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' } })
    const value = '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行'
    await request(await testServers.listen(settingApp)).patch('/api/feishu/receipt-account').send({ value }).expect(200)

    expect(receiptAccountSetting).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }))
    expect(updateReceiptAccountSetting).toHaveBeenCalledWith(value, expect.objectContaining({ authUserId: 'a-1' }))
  })

  it('reads and updates only the current actor workflow defaults setting', async () => {
    const workflowDefaultsSetting = vi.fn().mockResolvedValue({
      connectionId: 'guanghui',
      connectionName: '广荟食品',
      approvalName: '费用报销',
      workflowFields: [],
      companyOptionId: '',
      workflowValues: { 'guanghui-company': 'guanghui-food' },
      updatedAt: '2026-07-24T08:00:00.000Z',
    })
    const updateWorkflowDefaultsSetting = vi.fn().mockReturnValue({
      connectionId: 'guanghui',
      connectionName: '广荟食品',
      companyOptionId: '',
      workflowValues: { 'guanghui-company': 'guanghui-food', 'guanghui-business-type': 'daily' },
      updatedAt: '2026-07-24T08:01:00.000Z',
    })
    const settingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { workflowDefaultsSetting, updateWorkflowDefaultsSetting } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(settingApp)).get('/api/feishu/workflow-defaults?connectionId=guanghui').expect(200)
    await request(await testServers.listen(settingApp))
      .patch('/api/feishu/workflow-defaults')
      .send({ connectionId: 'guanghui', companyOptionId: '', workflowValues: { 'guanghui-company': 'guanghui-food', 'guanghui-business-type': 'daily' } })
      .expect(200)

    expect(workflowDefaultsSetting).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }), 'guanghui')
    expect(updateWorkflowDefaultsSetting).toHaveBeenCalledWith(
      { connectionId: 'guanghui', companyOptionId: '', workflowValues: { 'guanghui-company': 'guanghui-food', 'guanghui-business-type': 'daily' } },
      expect.objectContaining({ authUserId: 'a-1' }),
    )
  })

  it('reports setup readiness while keeping draft batch APIs available before Feishu binding', async () => {
    const setupStatus = vi.fn().mockReturnValue({ ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' })
    const assertUserSetupReady = vi.fn(() => { throw new HttpError(409, '请先绑定飞书账号后再使用报销工作台') })
    const setupApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { setupStatus, assertUserSetupReady, defaultBatchTarget: () => undefined } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(setupApp)).get('/api/feishu/setup-status').expect(200, { ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' })
    await request(await testServers.listen(setupApp)).get('/api/batches').expect(200, { batches: [] })
    await request(await testServers.listen(setupApp)).post('/api/batches').send({ title: '待绑定草稿' }).expect(201)
    expect(setupStatus).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }))
    expect(assertUserSetupReady).not.toHaveBeenCalled()
  })

  it('validates an administrator-selected Feishu mapping target against PassAuth access', async () => {
    const accounts = [
      { id: 'enabled-user', status: 'active', isPlatformAdmin: false, grants: [{ moduleKey: 'expenses', enabled: true }] },
      { id: 'closed-user', status: 'active', isPlatformAdmin: false, grants: [{ moduleKey: 'expenses', enabled: false }] },
      { id: 'disabled-user', status: 'disabled', isPlatformAdmin: true, grants: [] },
    ]
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accounts }), { status: 200 })) as unknown as typeof fetch

    await expect(validateFeishuMappingTarget('enabled-user', { platformAuthBaseUrl: 'http://passauth.test', cookieHeader: 'passauth_session=test', fetchImpl })).resolves.toBeUndefined()
    await expect(validateFeishuMappingTarget('closed-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('尚未开通 Expenses')
    await expect(validateFeishuMappingTarget('disabled-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('有效的 Trada 用户')
    await expect(validateFeishuMappingTarget('missing-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('有效的 Trada 用户')
    expect(fetchImpl).toHaveBeenCalledWith(new URL('http://passauth.test/api/passauth/accounts'), expect.objectContaining({ headers: expect.objectContaining({ cookie: 'passauth_session=test' }) }))
  })

  it('resolves an existing default PDF annotation font path', () => {
    const fontPath = resolveDefaultPdfFontPath()
    expect(fontPath.endsWith('server/assets/NotoSansCJKsc-Regular.otf')).toBe(true)
    expect(existsSync(fontPath)).toBe(true)
  })
})
