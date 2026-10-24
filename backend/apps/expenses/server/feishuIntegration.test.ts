import { readFileSync } from 'node:fs'
import { rm, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeishuCreateRejected, ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createRepository } from './repository.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, nativeAccountDefinition, connectDefinition, travelInstance, approvalEvent, fixture, returnedApproval, seedDraftRevision } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses Feishu integration', () => {
  it('lists an unbound workflow without exposing secrets and requires binding before preview', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区', appId: 'cli_north', appSecret: 'north-secret', approvalCode: 'approval-north' }, admin)
    const targets = integration.listTargets(actor)
    expect(targets.targets).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionId: 'primary', approvalCode: 'approval-1', tenantKey: 'tenant-1', bound: false, selfBindAllowed: true }),
      expect.objectContaining({ connectionId: 'north', approvalCode: 'approval-north', bound: false, selfBindAllowed: true }),
    ]))
    expect(JSON.stringify(targets)).not.toContain('app-secret')
    expect(JSON.stringify(targets)).not.toContain('north-secret')
    expect(integration.defaultBatchTarget(actor)).toBeUndefined()
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('请先绑定飞书账号')
    const state = new URL(integration.authorizeUrl(actor, 'north', true)).searchParams.get('state')
    expect(integration.oauthStateContext(state, actor)).toEqual({ connectionId: 'north', popup: true })
    expect(() => integration.oauthStateContext(`${state}invalid`, actor)).toThrow('状态校验失败')
    integration.close()
  })

  it.each(['network', 'local-receipt-write'])('preserves initial submission locks across a real repository restart after %s failure', async (failure) => {
    const mock = await fixture()
    mock.integration.close()
    const sqlitePath = join(mock.directory, 'durable.sqlite')
    let repository = createRepository({ sqlitePath })
    vi.spyOn(repository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const batch = repository.createBatch('持久提交', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'durable-item', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: mock.sourcePath,
      storedSizeBytes: 100, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'durable-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed', amountCents: 1234, amountVerificationStatus: 'manual',
    }], actor)
    let integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api, { pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf') })
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    integration.selectBatchTarget(batch.id, 'primary', repository.getBatch(batch.id, actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview(batch.id, actor)
    const db = (integration as unknown as { db: DatabaseSync }).db
    if (failure === 'network') mock.api.createInstance.mockRejectedValueOnce(new Error('network disconnected'))
    else db.exec("create trigger receipt_write_failure before update of status on expenses_feishu_submissions when new.status='submitted' begin select raise(abort,'receipt disk failure'); end")
    await expect(integration.submit(batch.id, actor, preview)).rejects.toMatchObject({ status: 504 })
    const before = db.prepare('select uuid,batch_updated_at from expenses_feishu_submissions').get()
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    if (failure === 'local-receipt-write') db.exec('drop trigger receipt_write_failure')
    integration.close(); repository.close()
    repository = createRepository({ sqlitePath })
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    expect(() => repository.updateBatchItem(batch.id, 'durable-item', { amount: 99 }, actor)).toThrow('核对回执')
    expect(() => repository.beginBatchItemDeletion(batch.id, 'durable-item', actor)).toThrow('核对回执')
    expect(() => repository.beginBatchAttachmentDeletion(batch.id, 'attachment', actor)).toThrow('核对回执')
    expect(() => repository.beginBatchDeletion(batch.id, actor)).toThrow()
    expect(() => repository.beginWorkbenchDeletion(actor)).toThrow()
    expect(() => repository.beginBatchExport(batch.id, actor.authUserId)).toThrow('核对回执')
    repository.releaseBatchExport(batch.id, actor.authUserId)
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api)
    await expect(integration.submit(batch.id, actor, { ...preview, batchUpdatedAt: 'changed', connectionId: 'north' })).rejects.toThrow('核对回执')
    mock.api.recoverInstance.mockResolvedValueOnce('')
    await expect(integration.reconcileSubmission(batch.id, actor)).resolves.toMatchObject({ status: 'unknown' })
    mock.api.recoverInstance.mockResolvedValueOnce('durable-receipt')
    await expect(integration.reconcileSubmission(batch.id, actor)).resolves.toMatchObject({ status: 'submitted', localAuditPending: false })
    await integration.reconcileSubmission(batch.id, actor)
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submitted')
    expect(repository.listAudit().filter((entry) => entry.action === 'batch_feishu_submitted')).toHaveLength(1)
    expect((integration as unknown as { db: DatabaseSync }).db.prepare('select uuid,batch_updated_at from expenses_feishu_submissions').get()).toEqual(before)
    expect(mock.api.createInstance).toHaveBeenCalledTimes(1)
    integration.close(); repository.close()
  })

  it('recovers an interrupted processing row conservatively and refuses a changed tenant/app', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.createInstance.mockRejectedValueOnce(new Error('network'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare("update expenses_feishu_submissions set status='processing'").run()
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'unknown' })
    expect(repository.markBatchSubmissionUnknown).toHaveBeenCalled()
    restarted.saveConnection({ ...config(), appId: 'other-app', tenantKey: 'other-tenant' }, admin)
    await expect(restarted.reconcileSubmission('batch-1', actor)).rejects.toThrow('连接身份已变化')
    expect(api.recoverInstance).not.toHaveBeenCalled()
    restarted.close()
  })

  it('releases a crashed pre-create preparation while retaining its UUID', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.uploadFile.mockRejectedValueOnce(new Error('pre-create upload interruption'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare("update expenses_feishu_submissions set status='preparing'").run()
    const uuid = db.prepare('select uuid from expenses_feishu_submissions').get()
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'failed' })
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select uuid from expenses_feishu_submissions').get()).toEqual(uuid)
    expect(repository.releaseBatchSubmissionUnknown).toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    restarted.close()
  })

  it.each(['upload', 'rejection'])('allows retry only after a definite %s failure', async (failure) => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    if (failure === 'upload') api.uploadFile.mockRejectedValueOnce(new Error('upload failed'))
    else api.createInstance.mockRejectedValueOnce(new FeishuCreateRejected(409, 'rejected input'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    expect((integration as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'failed' })
    expect(repository.releaseBatchExport).toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it('offers unrestricted optional connect candidates with metadata only for current-user approved approvals', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const definition = connectDefinition()
    const details = definition.form.find((widget) => widget.id === 'details')!
    const widget = details.children!.find((entry) => entry.id === 'travel-connect')!
    Object.assign(widget, { required: false, option: { definitionIds: [], notLimitScope: true } })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      ...['first', 'second'].map((id) => ({ approval: { approval_id: id, code: 'travel-approval' }, instance: { code: id, user_id: 'feishu-user-1', status: 'APPROVED' } })),
      { approval: { approval_id: 'other' }, instance: { code: 'foreign', user_id: 'other-user', status: 'APPROVED' } },
      { approval: { approval_id: 'first' }, instance: { code: 'pending', user_id: 'feishu-user-1', status: 'PENDING' } },
    ] as never)
    api.getApprovalInstance.mockResolvedValue(travelInstance('客户拜访'))
    const preview = await integration.preview('batch-1', actor)
    expect(preview.connectFields[0]).toMatchObject({ required: false, options: [expect.objectContaining({ instanceCode: 'first', travelReason: '客户拜访' }), expect.objectContaining({ instanceCode: 'second', travelReason: '客户拜访' })] })
    expect(api.getApprovalInstance.mock.calls.map((call) => call[1])).toEqual(['first', 'second'])
    const transport = details.children!.find((entry) => entry.id === 'transport-connect')!
    transport.required = false
    const current = await integration.preview('batch-1', actor)
    for (const invalid of [{ ...travelInstance('客户拜访'), user_id: 'other' }, { ...travelInstance('客户拜访'), status: 'PENDING' }, { ...travelInstance('客户拜访'), approval_code: 'other-flow' }]) {
      api.getApprovalInstance.mockResolvedValue(invalid)
      await expect(integration.submit('batch-1', actor, { ...current, connectSelections: { 'travel-connect:travel-option': 'first' } })).rejects.toMatchObject({ status: 409 })
    }
    expect(api.createInstance).not.toHaveBeenCalled()
    api.getApprovalInstance.mockResolvedValue(travelInstance('客户拜访'))
    await expect(integration.submit('batch-1', actor, { ...current, connectSelections: { 'travel-connect:travel-option': 'second' } })).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it.each([false, undefined])('keeps empty explicit definition scope closed when notLimitScope is %s and optional selection blank is allowed', async (notLimitScope) => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const definition = connectDefinition()
    const details = definition.form.find((widget) => widget.id === 'details')!
    for (const widget of details.children!.filter((entry) => entry.type === 'connect')) Object.assign(widget, { required: false, option: { definitionIds: [], notLimitScope } })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([{ approval: { approval_id: 'unlisted', code: 'other-flow' }, instance: { code: 'other', user_id: 'feishu-user-1', status: 'APPROVED' } }] as never)
    const preview = await integration.preview('batch-1', actor)
    expect(preview.connectFields.every((field) => field.options.length === 0)).toBe(true)
    await expect(integration.submit('batch-1', actor, { ...preview })).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it('durably locks ambiguous initial creation and reconciles the original uuid without another create', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.createInstance.mockRejectedValueOnce(new TypeError('socket disconnected'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    expect(db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'unknown' })
    expect(repository.releaseBatchExport).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, { ...preview, batchUpdatedAt: 'another-version' })).rejects.toThrow('核对回执')
    api.recoverInstance.mockResolvedValueOnce('')
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'unknown' })
    await expect(integration.reconcileSubmission('batch-1', { ...admin, authUserId: 'other' })).rejects.toMatchObject({ status: 404 })
    const row = db.prepare('select uuid from expenses_feishu_submissions').get() as { uuid: string }
    integration.saveConnection({ ...config(), approvalCode: 'changed-flow' }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'changed-user', feishuUserName: '新绑定', accountOptionId: 'bank-option-1' }, admin)
    api.recoverInstance.mockResolvedValueOnce('receipt-1')
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'receipt-1' })
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.recoverInstance).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'primary', approvalCode: 'approval-1' }), expect.objectContaining({ uuid: row.uuid, userId: 'feishu-user-1' }))
    expect(api.createInstance).toHaveBeenCalledTimes(1)
    integration.close()
  })

  it.each(['primary', 'guanghui'])('allows a new transition submission through explicitly selected %s while both connections stay enabled', async (selectedConnectionId) => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), name: '上海实创' }, admin)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', approvalCode: 'guanghui-approval' }, admin)
    for (const id of ['primary', 'guanghui']) {
      await integration.upsertIdentityLink({ connectionId: id, authUserId: actor.authUserId, feishuUserId: `${id}-applicant`, feishuUserName: id, accountOptionId: 'bank-option-1' }, admin)
    }
    integration.setDefaultConnection('primary', actor)
    expect(integration.setupStatus(actor).eligibleConnections).toEqual([
      expect.objectContaining({ id: 'primary', name: '上海实创' }),
      expect.objectContaining({ id: 'guanghui', name: '广荟食品' }),
    ])
    const otherConnectionId = selectedConnectionId === 'primary' ? 'guanghui' : 'primary'
    integration.selectBatchTarget('batch-1', otherConnectionId, repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const previousPreview = await integration.preview('batch-1', actor, otherConnectionId)
    integration.selectBatchTarget('batch-1', selectedConnectionId, repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.submit('batch-1', actor, { ...previousPreview, connectionId: selectedConnectionId })).rejects.toThrow('报销批次已变化')
    const selectedPreview = await integration.preview('batch-1', actor, selectedConnectionId)
    expect(selectedPreview).toMatchObject({ connectionId: selectedConnectionId, connectionName: selectedConnectionId === 'primary' ? '上海实创' : '广荟食品', feishuUserId: `${selectedConnectionId}-applicant` })
    await expect(integration.submit('batch-1', actor, selectedPreview)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: selectedConnectionId, enabled: true, approvalCode: selectedConnectionId === 'primary' ? 'approval-1' : 'guanghui-approval' }), expect.objectContaining({ userId: `${selectedConnectionId}-applicant` }))
    expect(integration.getStatus(actor)).toMatchObject({ defaultConnectionId: 'primary', connections: [expect.objectContaining({ enabled: true }), expect.objectContaining({ enabled: true })] })
    integration.close()
  })

  it('keeps a returned transition approval on its original connection even when Guanghui is enabled and selected as default', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), name: '上海实创' }, admin)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', approvalCode: 'guanghui-approval' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedDraftRevision(integration, repository)
    integration.setDefaultConnection('guanghui', actor)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('批次所选流程不一致')
    const originalPreview = await integration.preview('batch-1', actor, 'primary')
    await expect(integration.submit('batch-1', actor, { ...originalPreview, connectionId: 'guanghui' })).rejects.toThrow('批次所选流程不一致')
    expect(api.createInstance).not.toHaveBeenCalled()
    expect(api.resubmitTask).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, originalPreview)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'instance-returned' })
    expect(api.resubmitTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'primary', approvalCode: 'approval-1' }), expect.objectContaining({ instanceCode: 'instance-returned', taskId: 'returned-task-1', userId: 'feishu-user-1' }))
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('keeps connections, identities, defaults, and safe status separate per Feishu app', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    integration.setDefaultConnection('primary', actor)

    const status = integration.getStatus(admin)
    expect(status.connections).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'primary', name: '总部飞书', approvalName: '费用报销', hasAppSecret: true }),
      expect.objectContaining({ id: 'north', name: '北区飞书', hasAppSecret: true }),
    ]))
    expect(status.connections.some((connection) => connection && ('appSecret' in connection || 'verificationToken' in connection))).toBe(false)
    expect(integration.getStatus(actor).connections).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'primary', name: '总部飞书', approvalName: '费用报销' }),
      expect.objectContaining({ id: 'north', name: '北区飞书', approvalName: '费用报销' }),
    ]))
    expect(status.identities).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionId: 'primary', feishuUserId: 'primary-user' }),
      expect.objectContaining({ connectionId: 'north', feishuUserId: 'north-user' }),
    ]))
    expect(status.defaultConnectionId).toBe('primary')
    expect(integration.setDefaultConnection('north', actor)).toEqual({ defaultConnectionId: 'north' })
    expect(integration.getStatus(actor).defaultConnectionId).toBe('north')

    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', enabled: false }, admin)
    expect(() => integration.setDefaultConnection('north', actor)).toThrow('只能把已启用且已绑定身份的飞书连接设为默认')
    integration.close()
  })

  it('keeps the company field mapping isolated to the Feishu connection that read it', async () => {
    const { api, integration, repository } = await fixture()
    const shanghaiDefinition = nativeAccountDefinition()
    const shanghaiAccount = shanghaiDefinition.form.find((widget) => widget.id === config().fields.account)!
    shanghaiAccount.type = 'radioV2'
    shanghaiAccount.option = [{ value: 'bank-option-1', text: '工资卡' }]
    const northDefinition = structuredClone(shanghaiDefinition)
    northDefinition.form = northDefinition.form.filter((widget) => widget.id !== 'company')
    api.getApprovalDefinition.mockImplementation(async (connection) => connection.id === 'north' ? northDefinition : shanghaiDefinition)
    integration.saveConnection({ ...config(), name: '上海实创', fields: { ...config().fields, company: 'company' } }, admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'shanghai-user', feishuUserName: '上海用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.preview('batch-1', actor, 'primary')).resolves.toMatchObject({ connectionName: '上海实创', companyField: { widgetId: 'company' } })
    integration.selectBatchTarget('batch-1', 'north', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    await expect(integration.preview('batch-1', actor, 'north')).resolves.toMatchObject({ connectionName: '北区飞书', companyField: undefined })
    integration.close()
  })

  it('allows the workbench without changing a missing default when several bound organizations are eligible', async () => {
    const { integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    integration.saveConnection({ ...config(), id: 'south', name: '南区飞书', appId: 'cli_south', appSecret: 'south-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'south', authUserId: actor.authUserId, feishuUserId: 'south-user', feishuUserName: '南区用户', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: '',
      defaultConnectionResolution: 'selection_required',
      eligibleConnections: [
        { id: 'north', name: '北区飞书', submitMode: 'review' },
        { id: 'south', name: '南区飞书', submitMode: 'review' },
      ],
    })
    expect(integration.setupStatus(actor)).toMatchObject({ ready: true, defaultConnectionId: '', defaultConnectionResolution: 'selection_required' })
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true, defaultConnectionId: '' })
    expect(integration.getStatus(actor).defaultConnectionId).toBe('')
    integration.close()
  })

  it('automatically assigns the only eligible non-primary connection as the user default', async () => {
    const { integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: 'north',
      defaultConnectionResolution: 'auto_assigned',
      eligibleConnections: [{ id: 'north', name: '北区飞书', submitMode: 'review' }],
    })
    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: 'north',
      defaultConnectionResolution: 'saved',
    })
    integration.close()
  })

  it('keeps an unusable saved default unresolved even when exactly one eligible connection remains', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    integration.setDefaultConnection('north', actor)

    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', enabled: false }, admin)
    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: '',
      defaultConnectionResolution: 'selection_required',
      eligibleConnections: [{ id: 'primary', name: '总部飞书', submitMode: 'review' }],
    })
    expect(integration.setupStatus(actor)).toMatchObject({
      defaultConnectionId: '',
      defaultConnectionResolution: 'selection_required',
      connectionConfigured: false,
      identityConfigured: false,
      eligibleConnections: [{ id: 'primary', name: '总部飞书', submitMode: 'review' }],
    })
    const db = (integration as unknown as { db: DatabaseSync }).db
    expect(db.prepare('select connection_id from expenses_feishu_user_defaults where auth_user_id=?').get(actor.authUserId)).toEqual({ connection_id: 'north' })
    integration.close()
  })

  it('scopes callback events by connection even when Feishu instance codes collide', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', verificationToken: 'north-token' }, admin)
    const primaryEvent = approvalEvent('same-instance')
    const northEvent = {
      header: { token: 'north-token', app_id: 'cli_north', tenant_key: 'tenant-1', event_type: 'approval_instance' },
      event: { approval_code: 'approval-1', instance_code: 'same-instance', user_id: 'north-user', status: 'PENDING' },
    }

    expect(integration.queueEvent(primaryEvent, 'primary')).toMatchObject({ connection_id: 'primary', instance_code: 'same-instance' })
    expect(integration.queueEvent(northEvent, 'north')).toMatchObject({ connection_id: 'north', instance_code: 'same-instance' })
    const rows = (integration as unknown as { db: { prepare(sql: string): { all(): Array<{ connection_id: string; instance_code: string }> } } }).db
      .prepare('select connection_id,instance_code from expenses_feishu_events_v2 order by connection_id').all()
    expect(rows).toEqual([
      { connection_id: 'north', instance_code: 'same-instance' },
      { connection_id: 'primary', instance_code: 'same-instance' },
    ])
    integration.close()
  })

  it('migrates legacy primary drafts and events once without resurrecting consumed history', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.close()
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare("delete from expenses_feishu_integration_migrations where key in ('connection-drafts-v2','events-v2')").run()
    legacy.prepare(`insert into expenses_feishu_connection_drafts(
      auth_user_id,name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,
      oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      admin.authUserId, '旧草稿', 'legacy-app', '', '', '', 'legacy-approval', '',
      'https://example.com/callback', 1, 'review', JSON.stringify(config().fields), JSON.stringify(config().categoryOptions), '2026-07-19T00:00:00.000Z',
    )
    legacy.prepare(`insert into expenses_feishu_events(
      id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?)`).run('legacy-event', 'legacy-instance', 'legacy-user', 'PENDING', 'complete', 0, '', '2026-07-19T00:00:00.000Z', '2026-07-19T00:00:00.000Z')
    legacy.close()

    const migrated = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    const migratedDb = (migrated as unknown as { db: { prepare(sql: string): { get(): { count: number }; run(): void } } }).db
    expect(migratedDb.prepare('select count(*) as count from expenses_feishu_connection_drafts_v2').get().count).toBe(1)
    expect(migratedDb.prepare('select count(*) as count from expenses_feishu_events_v2').get().count).toBe(1)
    migratedDb.prepare('delete from expenses_feishu_connection_drafts_v2').run()
    migratedDb.prepare('delete from expenses_feishu_events_v2').run()
    migrated.close()

    const reopened = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    const reopenedDb = (reopened as unknown as { db: { prepare(sql: string): { get(): { count: number } } } }).db
    expect(reopenedDb.prepare('select count(*) as count from expenses_feishu_connection_drafts_v2').get().count).toBe(0)
    expect(reopenedDb.prepare('select count(*) as count from expenses_feishu_events_v2').get().count).toBe(0)
    reopened.close()
  })

  it('pins a failed batch submission to its first connection before another remote call', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    integration.selectBatchTarget('batch-1', 'north', repository.getBatch('batch-1', actor.authUserId)!.updated_at, actor)
    const preview = await integration.preview('batch-1', actor, 'north')
    api.uploadFile.mockRejectedValueOnce(new Error('upload failed'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('upload failed')

    api.getApprovalDefinition.mockClear()
    await expect(integration.submit('batch-1', actor, { ...preview, connectionId: 'primary' })).rejects.toThrow('已锁定到另一飞书连接')
    expect(api.getApprovalDefinition).not.toHaveBeenCalled()
    integration.close()
  })

  it('lists and uploads every raw itinerary alongside the generated workbook and PDF', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const itineraryPath = join(directories.at(-1)!, '出租车票行程单.png')
    await writeFile(itineraryPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const baseDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const detail = {
      ...baseDetail,
      attachments: [{
        id: 'itinerary-1', batch_id: 'batch-1', kind: 'itinerary' as const, original_filename: '出租车票行程单.png',
        stored_path: itineraryPath, stored_size_bytes: 4, media_type: 'image/png' as const, content_sha256: 'trip-hash',
        status: 'active' as const, created_at: '2026-07-19T00:00:00.000Z', updated_at: '2026-07-19T00:00:00.000Z',
      }],
    }
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(detail)
    vi.mocked(repository.beginBatchExport).mockReturnValue({ ...detail, batch: { ...detail.batch, status: 'exporting' } })

    const preview = await integration.preview('batch-1', actor, 'primary')
    expect(preview.itineraryAttachments).toEqual([expect.objectContaining({
      id: 'itinerary-1', original_filename: '出租车票行程单.png', media_type: 'image/png', stored_size_bytes: 4,
    })])
    expect(preview.attachments).toEqual(['报销明细.xlsx', '报销附件.pdf', '出租车票行程单.png'])
    await integration.submit('batch-1', actor, preview)
    expect(api.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'primary' }), '出租车票行程单.png', expect.any(Buffer), 'image/png')
    const form = api.createInstance.mock.calls[0]![1].form as Array<{ id: string; value: unknown }>
    expect(form.find((field) => field.id === config().fields.attachments)?.value).toEqual([
      '报销明细.xlsx-code', '报销附件.pdf-code', '出租车票行程单.png-code',
    ])
    integration.close()
  })

  it('converts legacy AppLink handoffs into retryable OpenAPI submissions on startup', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_submissions(id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,uuid,status,instance_code,audit_status,error_message,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('legacy-handoff', 'batch-1', '2026-07-19T01:00:00.000Z', actor.authUserId, actor.username, actor.displayName, 'legacy-uuid', 'awaiting_feishu', '', 'pending', '', '2026-07-19T01:00:00.000Z', '2026-07-19T01:00:00.000Z')
    integration.close()

    const reopened = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, { now: () => new Date('2026-07-19T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf') })
    const migrated = (reopened as unknown as { db: { prepare(sql: string): { get(...args: unknown[]): { status: string; error_message: string } } } }).db.prepare('select status,error_message from expenses_feishu_submissions where id=?').get('legacy-handoff')
    expect(migrated).toEqual({ status: 'failed', error_message: '提交方式已切换为 OpenAPI，请重新提交' })
    const preview = await reopened.preview('batch-1', actor)
    await expect(reopened.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'instance-1' })
    reopened.close()
  })

  it('keeps encrypted connection drafts per administrator and consumes them on formal save', async () => {
    const { integration } = await fixture()
    const draft = integration.saveConnectionDraft({ ...config(), name: '未提交连接', appSecret: 'draft-app-secret' }, admin)

    expect(draft).toMatchObject({ name: '未提交连接', approvalName: '费用报销', appSecretConfigured: true })
    expect(draft).not.toHaveProperty('appSecret')
    expect(integration.getStatus(admin).connectionDrafts).toEqual([expect.objectContaining({ name: '未提交连接', appSecretConfigured: true })])
    expect(integration.getStatus({ ...admin, authUserId: 'another-admin' }).connectionDrafts).toEqual([])
    expect(() => integration.saveConnectionDraft(config(), actor)).toThrow('仅平台管理员')
    expect(() => integration.saveConnectionDraft(null, admin)).toThrow('草稿格式无效')
    expect(() => integration.saveConnectionDraft({ ...config(), fields: null }, admin)).toThrow('草稿格式无效')
    expect(() => integration.saveConnectionDraft({ ...config(), categoryOptions: [] }, admin)).toThrow('草稿格式无效')
    expect(readFileSync(join(directories[0]!, 'expenses.sqlite')).includes(Buffer.from('draft-app-secret'))).toBe(false)
    expect(readFileSync(join(directories[0]!, 'expenses.sqlite')).includes(Buffer.from('verification-token'))).toBe(false)

    integration.saveConnection({ ...config(), name: '正式连接', appSecret: '' }, admin)
    expect(integration.getStatus(admin).connections).toEqual(expect.arrayContaining([expect.objectContaining({ name: '正式连接', hasAppSecret: true })]))
    expect(integration.getStatus(admin).connectionDrafts).toEqual([])
    integration.close()
  })

  it('deletes only the current administrator connection draft', async () => {
    const { integration } = await fixture()
    const anotherAdmin = { ...admin, authUserId: 'another-admin' }
    integration.saveConnectionDraft({ ...config(), id: 'south', name: '华南飞书' }, admin)
    integration.saveConnectionDraft({ ...config(), id: 'south', name: '另一管理员草稿' }, anotherAdmin)

    expect(integration.deleteConnectionDraft('south', admin)).toEqual({ deleted: 'south' })
    expect(integration.getStatus(admin).connectionDrafts).toEqual([])
    expect(integration.getStatus(anotherAdmin).connectionDrafts).toEqual([
      expect.objectContaining({ id: 'south', name: '另一管理员草稿' }),
    ])
    expect(() => integration.deleteConnectionDraft('south', admin)).toThrow('不存在或已删除')
    expect(() => integration.deleteConnectionDraft('south', actor)).toThrow('仅平台管理员')
    integration.close()
  })

  it('lets only platform administrators manage the Trada-to-Feishu identity list', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)

    expect(() => integration.listIdentityLinks(actor)).toThrow('仅平台管理员')
    await expect(integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-2',
      feishuUserName: '李四',
      accountOptionId: 'bank-option-1',
    }, actor)).rejects.toThrow('仅平台管理员')

    const saved = await integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-2',
      feishuUserName: '李四',
      accountOptionId: 'bank-option-1',
    }, admin)

    expect(saved).toMatchObject({ authUserId: 'trada-user-2', feishuUserId: 'feishu-user-2', feishuUserName: '李四', accountOptionId: 'bank-option-1' })
    expect(integration.listIdentityLinks(admin)).toEqual([saved])
    integration.close()
  })

  it('keeps the Trada-to-Feishu identity mapping one-to-one', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: 'trada-user-1', feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-1',
      feishuUserName: '张三',
      accountOptionId: 'bank-option-1',
    }, admin)).rejects.toThrow('已匹配其他 Trada 用户')
    expect(integration.listIdentityLinks(admin)).toHaveLength(1)
    integration.close()
  })

  it('does not let self-service OAuth overwrite an administrator-managed identity', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    expect(integration.selfBindingCapability(actor.authUserId, 'primary')).toEqual({selfBindAllowed:true})
    const authorizeUrl = new URL(integration.authorizeUrl(actor))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'admin-selected-user', feishuUserName: '管理员指定身份', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.selfBindingCapability(actor.authUserId, 'primary')).toEqual({selfBindAllowed:false,reason:'admin_managed'})
    expect(integration.selfBindingCapability('another-user', 'primary')).toEqual({selfBindAllowed:true})
    expect(() => integration.authorizeUrl(actor)).toThrow('由管理员配置')
    await expect(integration.completeBinding('oauth-code', authorizeUrl.searchParams.get('state'), actor)).rejects.toThrow('由管理员配置')
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
    expect(integration.identity(actor.authUserId)).toMatchObject({ feishuUserId: 'admin-selected-user', adminManaged: true })
    expect(() => integration.updateAccountOption('bank-option-1', actor)).toThrow('由管理员配置')
    integration.close()
  })

  it('rechecks the administrator lock after the OAuth exchange completes', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    const authorizeUrl = new URL(integration.authorizeUrl(actor))
    api.exchangeOauthCode.mockImplementationOnce(async () => {
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'admin-selected-user', feishuUserName: '管理员指定身份', accountOptionId: 'bank-option-1' }, admin)
      return 'user-access-token'
    })
    api.getUserInfo.mockResolvedValueOnce({ user_id: 'oauth-user', name: 'OAuth 用户', tenant_key: 'tenant-1' })

    await expect(integration.completeBinding('oauth-code', authorizeUrl.searchParams.get('state'), actor)).rejects.toThrow('由管理员配置')
    expect(integration.identity(actor.authUserId)).toMatchObject({ feishuUserId: 'admin-selected-user', adminManaged: true })
    integration.close()
  })
})
