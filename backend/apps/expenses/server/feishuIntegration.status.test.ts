import { rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, approvalEvent, fixture, returnedApproval } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

function seedOwnedSubmission(integration: ExpensesFeishuIntegration, instanceCode: string, feishuUserId = 'feishu-user-1') {
  const db = (integration as unknown as { db: DatabaseSync }).db
  db.prepare(`insert into expenses_feishu_submissions
    (id,batch_id,batch_updated_at,owner_auth_user_id,uuid,status,instance_code,created_at,updated_at,
      connection_id,connection_revision,feishu_user_id,app_id,tenant_key,approval_code,audit_status)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      `owned-${instanceCode}`, `batch-${instanceCode}`, `version-${instanceCode}`, actor.authUserId,
      `uuid-${instanceCode}`, 'submitted', instanceCode, '2026-07-18T00:00:00.000Z', '2026-07-18T00:00:00.000Z',
      'primary', 1, feishuUserId, 'cli_test', 'tenant-1', 'approval-1', 'complete',
    )
}

describe('Expenses Feishu integration', () => {

  it('lists one amount-first approval record only for the submission owner', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)

    await integration.submit('batch-1', actor, preview)
    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({ batchId: 'batch-1', batchTitle: '报销', status: 'pending', totalAmountCents: 12845, invoiceCount: 2 }),
    ])
    expect(integration.listInbox({ ...actor, authUserId: 'another-user' })).toEqual([])

    integration.queueEvent({ ...approvalEvent('instance-1'), event: { ...approvalEvent('instance-1').event, status: 'PENDING' } })
    integration.queueEvent({ ...approvalEvent('instance-1'), event: { ...approvalEvent('instance-1').event, status: 'APPROVED' } })

    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({ batchId: 'batch-1', status: 'approved', totalAmountCents: 12845 }),
    ])
    integration.close()
  })

  it('exposes a revision action only when the approval is strictly returned to the current applicant', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)

    api.getApprovalInstance.mockResolvedValue({ ...returnedApproval(), instance_code: 'instance-1' })
    await integration.refreshSubmittedStatuses()
    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({
        id: expect.any(String), batchId: 'batch-1', status: 'returned', serialNumber: '202609020007',
        returnReason: '请修正发票类别、金额和匹配流程', canRevise: true,
      }),
    ])

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(), instance_code: 'instance-1',
      task_list: [{ id: 'approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '主管审批' }],
    })
    await integration.refreshSubmittedStatuses()
    expect(integration.listInbox(actor)[0]).toMatchObject({ status: 'pending' })
    expect(integration.listInbox(actor)[0]).not.toHaveProperty('canRevise')
    integration.close()
  })

  it('refreshes final approval notifications for Expenses submissions when callbacks are missing', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' })

    await integration.refreshSubmittedStatuses()

    expect(integration.listInbox(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchId: 'batch-1', status: 'approved', totalAmountCents: 12845 }),
    ]))
    expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ approvalCode: 'approval-1' }), 'instance-1')
    integration.close()
  })

  it('maps rejected approvals while retaining every submitted record regardless of count', async () => {
    const { integration } = await fixture()
    const db = (integration as unknown as { db: DatabaseSync }).db
    const insert = db.prepare(`insert into expenses_feishu_submissions
      (id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,uuid,status,instance_code,audit_status,error_message,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (let index = 0; index < 4; index += 1) {
      const timestamp = `2026-07-2${index}T01:00:00.000Z`
      insert.run(`s-${index}`, `b-${index}`, timestamp, actor.authUserId, actor.username, actor.displayName, `报销 ${index}`, (index + 1) * 10_000, index + 1, `uuid-${index}`, 'submitted', `instance-${index}`, 'complete', '', timestamp, timestamp)
    }
    db.prepare(`insert into expenses_feishu_events(id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
      values(?,?,?,?, 'complete',0,'',?,?)`).run('event-3', 'instance-3', 'feishu-user-1', 'REJECTED', '2026-07-23T02:00:00.000Z', '2026-07-23T02:00:00.000Z')

    expect(integration.listInbox(actor)).toHaveLength(4)
    expect(integration.listInbox(actor)[0]).toMatchObject({ batchId: 'b-3', status: 'rejected', totalAmountCents: 40_000 })
    expect(integration.listInbox(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchId: 'b-0', canOpenDetail: true }),
    ]))
    integration.close()
  })

  it('restricts listInbox to each user own submissions including platform administrators', async () => {
    const { integration } = await fixture()
    const distinctAdmin = { ...admin, authUserId: 'admin-distinct-1', username: 'admin-distinct', displayName: '管理员' }
    const db = (integration as unknown as { db: DatabaseSync }).db
    const insert = db.prepare(`insert into expenses_feishu_submissions
      (id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,uuid,status,instance_code,audit_status,error_message,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    insert.run('own-submission', 'own-batch', '2026-07-22T01:00:00.000Z', actor.authUserId, actor.username, actor.displayName, '本人报销', 10_000, 1, 'own-uuid', 'submitted', 'own-instance', 'complete', '', '2026-07-22T01:00:00.000Z', '2026-07-22T01:00:00.000Z')
    insert.run('other-submission', 'other-batch', '2026-07-23T01:00:00.000Z', 'user-2', 'li-si', '李四', '他人报销', 20_000, 2, 'other-uuid', 'submitted', 'other-instance', 'complete', '', '2026-07-23T01:00:00.000Z', '2026-07-23T01:00:00.000Z')
    insert.run('admin-submission', 'admin-batch', '2026-07-24T01:00:00.000Z', distinctAdmin.authUserId, distinctAdmin.username, distinctAdmin.displayName, '管理员报销', 30_000, 3, 'admin-uuid', 'submitted', 'admin-instance', 'complete', '', '2026-07-24T01:00:00.000Z', '2026-07-24T01:00:00.000Z')

    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({
        batchId: 'own-batch',
        submittedBy: { displayName: '张三', username: 'user' },
        isOwn: true,
        canOpenDetail: true,
      }),
    ])
    expect(integration.listInbox(distinctAdmin)).toEqual([
      expect.objectContaining({
        batchId: 'admin-batch',
        submittedBy: { displayName: distinctAdmin.displayName, username: distinctAdmin.username },
        isOwn: true,
        canOpenDetail: true,
      }),
    ])
    integration.close()
  })

  it('keeps terminal approval status when an older callback arrives later', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    seedOwnedSubmission(integration, 'out-of-order')
    const approved = { ...approvalEvent('out-of-order'), event: { ...approvalEvent('out-of-order').event, status: 'APPROVED' } }
    integration.queueEvent(approved)

    const stale = integration.queueEvent(approvalEvent('out-of-order'))!

    expect(stale.event_status).toBe('APPROVED')
    integration.close()
  })

  it('rotates status polling beyond the first twenty pending submissions', async () => {
    let tick = 0
    const { api, integration } = await fixture(() => new Date(Date.UTC(2026, 6, 19, 0, tick++)))
    integration.saveConnection(config(), admin)
    const db = (integration as unknown as { db: DatabaseSync }).db
    for (let index = 0; index < 21; index += 1) {
      const timestamp = new Date(Date.UTC(2026, 6, 18, 0, index)).toISOString()
      seedOwnedSubmission(integration, `instance-${index}`)
      db.prepare('update expenses_feishu_submissions set created_at=?,updated_at=? where instance_code=?').run(timestamp, timestamp, `instance-${index}`)
    }
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => ({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING', instance_code: instanceCode }))

    await integration.refreshSubmittedStatuses()
    await integration.refreshSubmittedStatuses()

    expect(new Set(api.getApprovalInstance.mock.calls.map((call) => call[1])).size).toBe(21)
    integration.close()
  })

  it('stops retrying failed approval events after five attempts', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedOwnedSubmission(integration, 'always-fails')
    api.getApprovalInstance.mockRejectedValue(new Error('temporary failure'))
    const event = integration.queueEvent(approvalEvent('always-fails'))!

    for (let attempt = 0; attempt < 5; attempt += 1) await integration.processQueuedEvent(event).catch(() => undefined)

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 1 })
    expect(await integration.processQueuedEvent(event)).toBeNull()
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(5)
    integration.close()
  })

  it('retries a failed legacy event after the delay without retrying it early', async () => {
    let now = Date.parse('2026-07-19T00:00:00.000Z')
    const { api, integration } = await fixture(() => new Date(now))
    integration.saveConnection(config(), admin)
    seedOwnedSubmission(integration, 'delayed-retry')
    api.getApprovalInstance.mockRejectedValue(new Error('temporary failure'))
    const event = integration.queueEvent(approvalEvent('delayed-retry'))!
    await expect(integration.processQueuedEvent(event)).rejects.toThrow('temporary failure')
    await integration.resumeQueuedEvents()
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(1)
    now += 61_000
    await integration.resumeQueuedEvents()
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(2)
    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 1, failed: 0 })
    const redelivered = integration.queueEvent(approvalEvent('delayed-retry'))!
    expect(redelivered).toMatchObject({ status: 'pending', attempts: 2 })
    await expect(integration.processQueuedEvent(redelivered)).rejects.toThrow('temporary failure')
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(3)
    integration.close()
  })

  it('completes approval events for supported static account controls without native account synchronization', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    seedOwnedSubmission(integration, 'static-account-instance')
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING', form: JSON.stringify([
      { id: config().fields.account, name: '收款账户', type: 'radioV2', value: 'bank-option-1' },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent('static-account-instance'))!)).resolves.toBeNull()

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it.each(['textarea', 'input'] as const)('completes approval events for current %s receipt-account controls', async (accountType) => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    seedOwnedSubmission(integration, `${accountType}-account-instance`)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING', form: JSON.stringify([
      { id: config().fields.account, name: '报销款收款账户', type: accountType, value: '张三\n6222 8888\n开户行' },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent(`${accountType}-account-instance`))!)).resolves.toBeNull()

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it('keeps a historical native-account event as approval status only', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    seedOwnedSubmission(integration, 'legacy-account-instance')
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED', form: JSON.stringify([
      { id: config().fields.account, name: '收款账户', type: 'account', value: { account_id: 'historical-only' } },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent('legacy-account-instance'))!)).resolves.toBeNull()

    expect(integration.identity(actor.authUserId)).toBeNull()
    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it('requires a one-to-one mapping between Expenses categories and Feishu reimbursement types', async () => {
    const { integration } = await fixture()
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'shared-option', 交通费: 'shared-option' },
    }, admin)).toThrow('一一对应')
    expect(integration.getStatus(admin).connections).toEqual([])
    integration.close()
  })

  it('does not require the legacy AppLink definition id for OpenAPI submission', async () => {
    const { integration } = await fixture()

    expect(() => integration.saveConnection({ ...config(), approvalDefinitionId: '' }, admin)).not.toThrow()
    expect(integration.getStatus(admin).connections).toEqual([expect.objectContaining({ enabled: true })])
    integration.close()
  })

  it('allows a form connection with only the applicable legacy category mappings', async () => {
    const { integration } = await fixture()
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option' },
    }, admin)).not.toThrow()
    expect(integration.getStatus(admin).connections[0]?.categoryOptions).toEqual({ 差旅费: 'travel-option' })
    integration.close()
  })

  it('rejects a legacy stored connection whose category mapping is not one-to-one', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db
      .prepare('update expenses_feishu_connections set category_options_json = ? where id = ?')
      .run(JSON.stringify({ 差旅费: 'travel-option', 交通费: 'travel-option' }), 'primary')

    await expect(integration.verifyConnection(admin)).rejects.toThrow('一一对应')
    integration.close()
  })

  it('drops obsolete category mappings so a renamed category can reuse the Feishu option', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '差旅费' }, { name: '市内交通' }] } as never)

    expect(integration.getStatus(admin).connections[0]?.categoryOptions).toEqual({ 差旅费: 'travel-option' })
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option', 交通费: 'transport-option', 市内交通: 'transport-option' },
    }, admin)).not.toThrow()
    expect(integration.getStatus(admin).connections[0]?.categoryOptions).toEqual({ 差旅费: 'travel-option', 市内交通: 'transport-option' })
    integration.close()
  })
})
