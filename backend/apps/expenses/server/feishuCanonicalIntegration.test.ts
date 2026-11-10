import request from 'supertest'
import { createApp } from './createApp.js'
import { join } from 'node:path'
import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, fixture, seedDraftRevision } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

function insertSubmission(db: DatabaseSync, input: { id: string; appId: string; approvalCode: string; tenantKey: string; instanceCode: string; status?: string; feishuUserId?: string }) {
  db.prepare(`insert into expenses_feishu_submissions
    (id,batch_id,batch_updated_at,owner_auth_user_id,uuid,status,instance_code,created_at,updated_at,
      connection_id,connection_revision,feishu_user_id,app_id,tenant_key,approval_code,audit_status)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      input.id, `batch-${input.id}`, `version-${input.id}`, actor.authUserId, `uuid-${input.id}`,
      input.status ?? 'submitted', input.instanceCode, '2026-10-24T00:00:00Z', '2026-10-24T00:00:00Z',
      'primary', 1, input.feishuUserId ?? 'feishu-user-1', input.appId, input.tenantKey, input.approvalCode, 'complete',
    )
}

async function promote(integration: ExpensesFeishuIntegration, api: Awaited<ReturnType<typeof fixture>>['api']) {
  api.getApprovalInstance.mockImplementation(async (connection, code) => ({
    instance_code: code, approval_code: 'approval-1', user_id: 'feishu-user-1',
    tenant_key: 'tenant-1', status: 'PENDING', app_id: connection.appId,
  }))
  return integration.promoteCanonicalConnection({
    connection: { ...config(), appId: 'cli_canonical', appSecret: 'canonical-secret' },
    expectedRevision: 1, tenantName: '示例企业有限公司',
    canonicalProbeInstanceCode: 'canonical-probe', canonicalProbeUserId: 'feishu-user-1',
  }, admin)
}

describe('Expenses canonical App cutover and verified event ownership', () => {
  it('offers verification for an old administrator mapping without granting submission or changing it', async () => {
    const { integration, api, repository, directory } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', accountOptionId: 'bank-option-1' }, admin)
      await promote(integration, api)
      const db = (integration as unknown as { db: DatabaseSync }).db
      const before = db.prepare('select * from expenses_feishu_identity_links').get()
      const bridge = { resolve: vi.fn(async () => [{ connectionId: 'primary', identity: null }]), record: vi.fn() }
      const http = request(await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, identityBridge: bridge, storageDir: join(directory, 'uploads') })))
      const targets = await http.get('/api/feishu/targets').expect(200)
      expect(targets.body.targets[0]).toMatchObject({ bound: false, selfBindAllowed: false, verifyOwnIdentityAllowed: true, identityReason: 'legacy_verification_required' })
      expect(integration.listTargets(actor).targets[0]).toMatchObject({ verifyOwnIdentityAllowed: false, identityReason: 'admin_managed' })
      const select = vi.spyOn(repository, 'setBatchFeishuTarget')
      select.mockImplementation(() => { throw new Error('draft selection reached') })
      expect(() => integration.selectBatchTarget('draft', 'primary', '', actor, true)).toThrow('draft selection reached')
      expect(() => integration.selectBatchTarget('draft', 'primary', '', actor)).toThrow('当前用户无法使用')
      expect(integration.setupStatus(actor).ready).toBe(false)
      expect(db.prepare('select * from expenses_feishu_identity_links').get()).toEqual(before)
      expect(api.createInstance).not.toHaveBeenCalled()
      expect(api.exchangeOauthCode).not.toHaveBeenCalled()
    } finally { integration.close() }
  })

  it('preserves an empty old approval snapshot, reads with proved old App and blocks it from new work until fresh proof', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '原绑定', accountOptionId: 'bank-option-1' }, admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      insertSubmission(db, { id: 'old-submission', appId: 'cli_test', tenantKey: 'tenant-1', approvalCode: '', instanceCode: 'old-instance' })
      const oldBinding = db.prepare('select * from expenses_feishu_identity_links').get()
      const oldSubmission = db.prepare("select * from expenses_feishu_submissions where id='old-submission'").get()
      expect(integration.setupStatus(actor).ready).toBe(true)

      await promote(integration, api)
      expect(db.prepare('select * from expenses_feishu_identity_links').get()).toEqual(oldBinding)
      expect(db.prepare("select * from expenses_feishu_submissions where id='old-submission'").get()).toEqual(oldSubmission)
      const reader = db.prepare("select proof_provenance_json,connection_snapshot_json from expenses_feishu_legacy_reader_contexts where submission_id='old-submission'").get() as {
        proof_provenance_json: string; connection_snapshot_json: string
      }
      expect(JSON.parse(reader.proof_provenance_json)).toMatchObject({ provenance: 'old-app-get-instance', oldAppId: 'cli_test', observedInstanceCode: 'old-instance' })
      expect(JSON.parse(reader.connection_snapshot_json)).toMatchObject({ app_id: 'cli_test', approval_code: 'approval-1' })
      expect(integration.setupStatus(actor).ready).toBe(false)
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({ feishuUserId: 'feishu-user-1', adminManaged: true, accountOptionId: 'bank-option-1' })
      expect(integration.selfBindingCapability(actor.authUserId, 'primary', true)).toMatchObject({ selfBindAllowed: false, verifyOwnIdentityAllowed: true })
      await expect(integration.preview('batch-1', actor)).rejects.toThrow('请先绑定飞书账号')

      api.getApprovalInstance.mockClear()
      await integration.refreshSubmittedStatuses()
      expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', appSecret: 'app-secret', approvalCode: 'approval-1' }), 'old-instance')
      expect(db.prepare("select approval_code from expenses_feishu_submissions where id='old-submission'").get()).toEqual({ approval_code: '' })
    } finally { integration.close() }
  })

  it('proves a four-empty old submission from the old App and owner binding for historical reads only', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '旧绑定', accountOptionId: 'bank-option-1' }, admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      insertSubmission(db, { id: 'four-empty-old', appId: '', tenantKey: '', approvalCode: '',
        feishuUserId: '', instanceCode: 'four-empty-instance' })
      const original = db.prepare("select * from expenses_feishu_submissions where id='four-empty-old'").get()
      await promote(integration, api)
      expect(db.prepare("select * from expenses_feishu_submissions where id='four-empty-old'").get()).toEqual(original)
      const context = db.prepare("select feishu_user_id,proof_provenance_json from expenses_feishu_legacy_reader_contexts where submission_id='four-empty-old'").get() as {
        feishu_user_id: string; proof_provenance_json: string
      }
      expect(context.feishu_user_id).toBe('feishu-user-1')
      expect(JSON.parse(context.proof_provenance_json)).toMatchObject({
        provenance: 'old-app-get-instance-and-owner-binding', sourceOwnerAuthUserId: actor.authUserId,
        bindingFeishuUserId: 'feishu-user-1', observedApplicantUserId: 'feishu-user-1',
        observedInstanceCode: 'four-empty-instance', observedApprovalCode: 'approval-1',
        originalSnapshot: { appId: '', tenantKey: '', approvalCode: '', feishuUserId: '' },
      })
      api.getApprovalInstance.mockClear()
      await integration.refreshSubmittedStatuses()
      expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', appSecret: 'app-secret' }), 'four-empty-instance')
      expect(db.prepare('select app_id,tenant_key,approval_code,feishu_user_id from expenses_feishu_submissions where id=?').get('four-empty-old'))
        .toEqual({ app_id: '', tenant_key: '', approval_code: '', feishu_user_id: '' })
      api.getApprovalInstance.mockClear()
      await integration.refreshSubmittedStatuses()
      expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', appSecret: 'app-secret' }), 'four-empty-instance')
      expect(db.prepare('select app_id,tenant_key,approval_code,feishu_user_id from expenses_feishu_submissions where id=?').get('four-empty-old'))
        .toEqual({ app_id: '', tenant_key: '', approval_code: '', feishu_user_id: '' })
      api.getApprovalInstance.mockClear()
      await expect(integration.createRevision('four-empty-old', actor)).rejects.toThrow('仅可读取')
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
      expect(api.resubmitTask).not.toHaveBeenCalled()
      expect(api.uploadFile).not.toHaveBeenCalled()
      expect(() => db.prepare("update expenses_feishu_legacy_reader_contexts set feishu_user_id='other' where submission_id='four-empty-old'").run()).toThrow('immutable')
      expect(() => db.prepare("delete from expenses_feishu_legacy_reader_contexts where submission_id='four-empty-old'").run()).toThrow('immutable')
    } finally { integration.close() }
  })

  it('keeps a preexisting revision of a four-empty source locked before remote reads or writes', async () => {
    const { integration, api, repository } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '旧绑定', accountOptionId: 'bank-option-1' }, admin)
      const { db } = seedDraftRevision(integration, repository)
      db.prepare("update expenses_feishu_submissions set feishu_user_id='' where id='source-submission-1'").run()
      await promote(integration, api)
      api.getApprovalInstance.mockClear()
      await expect(integration.preview('batch-1', actor, 'primary')).rejects.toThrow('仅可读取')
      await expect(integration.reconcileSubmission('batch-1', actor)).rejects.toThrow('仅可读取')
      await expect(integration.submit('batch-1', actor, { connectionId: 'primary' } as Parameters<typeof integration.submit>[2])).rejects.toThrow('仅可读取')
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
      expect(api.createInstance).not.toHaveBeenCalled()
      expect(api.resubmitTask).not.toHaveBeenCalled()
      expect(api.uploadFile).not.toHaveBeenCalled()
    } finally { integration.close() }
  })

  it('records only a fresh exact admin-managed OAuth proof and keeps the business link untouched', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '管理员设置', accountOptionId: 'bank-option-1' }, admin)
      await promote(integration, api)
      const db = (integration as unknown as { db: DatabaseSync }).db
      const before = db.prepare('select * from expenses_feishu_identity_links').get()
      const verifyUrl = new URL(integration.authorizeUrl(actor, 'primary', false, true))
      expect(verifyUrl.pathname).toBe('/open-apis/authen/v1/authorize')
      expect(verifyUrl.searchParams.get('scope')).toBe('contact:user.employee_id:readonly')
      const state = verifyUrl.searchParams.get('state')
      expect(state).toBeTruthy()
      api.exchangeOauthCode.mockResolvedValue('synthetic-access')
      api.getUserInfo.mockResolvedValue({ user_id: 'feishu-user-1', tenant_key: 'tenant-1', name: '本人' })
      const sharedIdentity = { authUserId: actor.authUserId, tenantKey: 'tenant-1', userId: 'feishu-user-1',
        displayName: '本人', status: 'active' as const, version: 1 }
      const bridge = { record: vi.fn(async () => sharedIdentity), resolve: vi.fn(async () => [{ connectionId: 'primary', identity: sharedIdentity }]) }
      await integration.completeBinding('code', state, actor, { bridge, cookie: 'synthetic-cookie' })
      expect(bridge.record).toHaveBeenCalledWith('synthetic-cookie', expect.objectContaining({
        module: 'expenses', appId: 'cli_canonical', tenantKey: 'tenant-1', idType: 'user_id',
        userId: 'feishu-user-1', name: '示例企业有限公司',
      }))
      expect(db.prepare('select * from expenses_feishu_identity_links').get()).toEqual(before)
      expect(integration.setupStatus(actor).ready).toBe(true)
      expect(integration.selfBindingCapability(actor.authUserId, 'primary', true)).toMatchObject({ selfBindAllowed: false, verifyOwnIdentityAllowed: true })
    } finally { integration.close() }
  })

  it('requests explicit user identity scope for canonical self binding', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await promote(integration, api)
      const bindUrl = new URL(integration.authorizeUrl(actor, 'primary', false, true))
      expect(bindUrl.pathname).toBe('/open-apis/authen/v1/authorize')
      expect(bindUrl.searchParams.get('scope')).toBe('contact:user.employee_id:readonly')
      expect(bindUrl.searchParams.get('state')).toBeTruthy()
    } finally { integration.close() }
  })

  it('rejects a conflicting admin-managed OAuth user before any shared proof or business write', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '管理员设置', accountOptionId: 'bank-option-1' }, admin)
      await promote(integration, api)
      const db = (integration as unknown as { db: DatabaseSync }).db
      const before = db.prepare('select * from expenses_feishu_identity_links').get()
      const state = new URL(integration.authorizeUrl(actor, 'primary', false, true)).searchParams.get('state')
      api.exchangeOauthCode.mockResolvedValue('synthetic-access')
      api.getUserInfo.mockResolvedValue({ user_id: 'another-user', tenant_key: 'tenant-1', name: '冲突' })
      const bridge = { record: vi.fn(), resolve: vi.fn() }
      await expect(integration.completeBinding('code', state, actor, { bridge, cookie: 'synthetic-cookie' })).rejects.toThrow('不一致')
      expect(bridge.record).not.toHaveBeenCalled()
      expect(db.prepare('select * from expenses_feishu_identity_links').get()).toEqual(before)
      expect(integration.setupStatus(actor).ready).toBe(false)
    } finally { integration.close() }
  })

  it('durably ACKs only canonical owned events and reuses the inbox after restart', async () => {
    const { integration, api, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await promote(integration, api)
    const db = (integration as unknown as { db: DatabaseSync }).db
    insertSubmission(db, { id: 'canonical-submission', appId: 'cli_canonical', tenantKey: 'tenant-1', approvalCode: 'approval-1', instanceCode: 'canonical-instance' })
    const target = integration.canonicalEventTargets().targets[0]!
    expect(target).toMatchObject({ connectionId: 'primary', appId: 'cli_canonical', tenantKey: 'tenant-1', approvalCode: 'approval-1', mode: 'receive' })
    const eventId = 'event-canonical-1', orgAlias = 'example'
    const idempotencyKey = createHash('sha256').update(`${orgAlias}\0${target.appId}\0${eventId}`).digest('hex')
    const envelope = {
      schemaVersion: 1, orgAlias, business: 'expenses', appId: target.appId, tenantKey: target.tenantKey,
      connectionId: 'primary', configRevision: target.configRevision, eventVersion: '2.0',
      eventId, eventType: 'approval_instance', approvalCode: target.approvalCode,
      instanceCode: 'canonical-instance', idempotencyKey,
      event: { approval_code: 'approval-1', instance_code: 'canonical-instance', user_id: 'feishu-user-1', status: 'PENDING' },
    }
    api.getApprovalInstance.mockClear()
    const first = integration.queueVerifiedEvent(envelope, 'primary')
    expect(first).toMatchObject({ durable: true, eventId, idempotencyKey, configRevision: target.configRevision })
    expect(api.getApprovalInstance).not.toHaveBeenCalled()
    expect(integration.queueVerifiedEvent(envelope, 'primary').queued.id).toBe(first.queued.id)
    expect(db.prepare('select count(*) as n from expenses_feishu_verified_event_inbox').get()).toEqual({ n: 1 })
    expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 1 })
    expect(() => integration.queueVerifiedEvent({ ...envelope, configRevision: 'stale' }, 'primary')).toThrow('配置已变化')
    expect(() => integration.queueVerifiedEvent({ ...envelope, eventId: 'different' }, 'primary')).toThrow('幂等')
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    try {
      expect(restarted.queueVerifiedEvent(envelope, 'primary').queued.id).toBe(first.queued.id)
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
      expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select count(*) as n from expenses_feishu_verified_event_inbox').get()).toEqual({ n: 1 })
    } finally { restarted.close() }
  })
  it('keeps failed events stopped across new callbacks and scheduled maintenance', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await promote(integration, api)
      const db = (integration as unknown as { db: DatabaseSync }).db
      insertSubmission(db, { id: 'failed-submission', appId: 'cli_canonical', tenantKey: 'tenant-1', approvalCode: 'approval-1', instanceCode: 'failed-instance' })
      const target = integration.canonicalEventTargets().targets[0]!
      const event = (eventId: string, status: string) => ({
        schemaVersion: 1, orgAlias: 'example', business: 'expenses', appId: target.appId, tenantKey: target.tenantKey,
        connectionId: 'primary', configRevision: target.configRevision, eventVersion: '2.0', eventId,
        eventType: 'approval_instance', approvalCode: target.approvalCode, instanceCode: 'failed-instance',
        idempotencyKey: createHash('sha256').update(`example\0${target.appId}\0${eventId}`).digest('hex'),
        event: { approval_code: 'approval-1', instance_code: 'failed-instance', user_id: 'feishu-user-1', status },
      })
      const first = integration.queueVerifiedEvent(event('failed-event-1', 'PENDING'), 'primary')
      api.getApprovalInstance.mockRejectedValueOnce(new Error('provider unavailable'))
      await expect(integration.processQueuedEvent(first.queued)).rejects.toThrow('provider unavailable')
      const row = () => db.prepare("select status,attempts,error_message,event_status,updated_at from expenses_feishu_events_v2 where instance_code='failed-instance'").get()
      const failed = row()
      expect(failed).toMatchObject({ status: 'failed', attempts: 1, event_status: 'PENDING' })
      expect(() => integration.queueEvent({
        header: { token: 'verification-token', app_id: 'cli_canonical', tenant_key: 'tenant-1', event_type: 'approval_instance' },
        event: { approval_code: 'approval-1', instance_code: 'failed-instance', user_id: 'feishu-user-1', status: 'APPROVED' },
      })).toThrow('统一验证入口')
      integration.queueVerifiedEvent(event('failed-event-1', 'PENDING'), 'primary')
      const fresh = integration.queueVerifiedEvent(event('failed-event-2', 'APPROVED'), 'primary')
      expect(row()).toEqual(failed)
      api.getApprovalInstance.mockClear()
      await integration.processQueuedEvent(fresh.queued)
      await integration.resumeQueuedEvents()
      await integration.refreshSubmittedStatuses()
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
      expect(row()).toEqual(failed)
    } finally { integration.close() }
  })

  it('rechecks a new event after a completed nonterminal event and preserves a completed terminal event', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await promote(integration, api)
      const db = (integration as unknown as { db: DatabaseSync }).db
      insertSubmission(db, { id: 'transition-submission', appId: 'cli_canonical', tenantKey: 'tenant-1', approvalCode: 'approval-1', instanceCode: 'transition-instance' })
      const target = integration.canonicalEventTargets().targets[0]!
      const event = (eventId: string, status: string) => ({
        schemaVersion: 1, orgAlias: 'example', business: 'expenses', appId: target.appId, tenantKey: target.tenantKey,
        connectionId: 'primary', configRevision: target.configRevision, eventVersion: '2.0', eventId,
        eventType: 'approval_instance', approvalCode: target.approvalCode, instanceCode: 'transition-instance',
        idempotencyKey: createHash('sha256').update(`example\0${target.appId}\0${eventId}`).digest('hex'),
        event: { approval_code: 'approval-1', instance_code: 'transition-instance', user_id: 'feishu-user-1', status },
      })
      const pending = integration.queueVerifiedEvent(event('transition-1', 'PENDING'), 'primary')
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'transition-instance', approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING' })
      await integration.processQueuedEvent(pending.queued)
      const approved = integration.queueVerifiedEvent(event('transition-2', 'APPROVED'), 'primary')
      expect(db.prepare("select status,event_status from expenses_feishu_events_v2 where instance_code='transition-instance'").get()).toEqual({ status: 'pending', event_status: 'APPROVED' })
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'transition-instance', approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING' })
      await integration.processQueuedEvent(approved.queued)
      expect(db.prepare("select status,event_status from expenses_feishu_events_v2 where instance_code='transition-instance'").get())
        .toEqual({ status: 'complete', event_status: 'PENDING' })
      const confirmed = integration.queueVerifiedEvent(event('transition-3', 'APPROVED'), 'primary')
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'transition-instance', approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' })
      await integration.processQueuedEvent(confirmed.queued)
      const terminal = db.prepare("select status,event_status,attempts,updated_at from expenses_feishu_events_v2 where instance_code='transition-instance'").get()
      expect(terminal).toMatchObject({ status: 'complete', event_status: 'APPROVED' })
      const stale = integration.queueVerifiedEvent(event('transition-4', 'PENDING'), 'primary')
      expect(db.prepare("select status,event_status,attempts,updated_at from expenses_feishu_events_v2 where instance_code='transition-instance'").get()).toEqual(terminal)
      api.getApprovalInstance.mockClear()
      await integration.processQueuedEvent(stale.queued)
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
    } finally { integration.close() }
  })

})
