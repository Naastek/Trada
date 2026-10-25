import { rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, approvalEvent, returnedApproval, fixture } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

function seedFourEmpty(db: DatabaseSync) {
  db.prepare(`insert into expenses_feishu_submissions
    (id,batch_id,batch_updated_at,owner_auth_user_id,uuid,status,instance_code,created_at,updated_at,
      connection_id,connection_revision,feishu_user_id,app_id,tenant_key,approval_code,audit_status)
    values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'transient-old', 'batch-transient-old', 'version-transient-old', actor.authUserId,
      'uuid-transient-old', 'submitted', 'transient-instance', '2026-10-24T00:00:00Z', '2026-10-24T00:00:00Z',
      'primary', 1, '', '', '', '', 'complete',
    )
}

describe('Expenses unpromoted legacy reader candidate', () => {
  it('reads only an exact native old-App instance and never accepts callback status or revises history', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      const legacyUrl = new URL(integration.authorizeUrl(actor, 'primary', false, false))
      expect(legacyUrl.pathname).toBe('/open-apis/authen/v1/authorize')
      expect(legacyUrl.searchParams.has('scope')).toBe(false)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '旧绑定', accountOptionId: 'bank-option-1' }, admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      seedFourEmpty(db)
      const original = db.prepare("select * from expenses_feishu_submissions where id='transient-old'").get()
      expect(integration.queueEvent(approvalEvent('transient-instance'))).toBeNull()
      expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 0 })
      api.getApprovalInstance.mockResolvedValueOnce({ ...returnedApproval(), instance_code: 'transient-instance' })
      await integration.refreshSubmittedStatuses()
      expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', appSecret: 'app-secret' }), 'transient-instance')
      expect(db.prepare("select event_status,status from expenses_feishu_events_v2 where instance_code='transient-instance'").get())
        .toEqual({ event_status: 'PENDING', status: 'complete' })
      expect(db.prepare("select * from expenses_feishu_submissions where id='transient-old'").get()).toEqual(original)
      expect(integration.listInbox(actor)[0]).toMatchObject({ status: 'pending' })
      expect(integration.listInbox(actor)[0]).not.toHaveProperty('canRevise')
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'transient-instance', approval_code: 'approval-1',
        user_id: 'feishu-user-1', status: 'APPROVED', serial_id: 'later-serial' })
      await integration.refreshSubmittedStatuses()
      expect(db.prepare("select * from expenses_feishu_submissions where id='transient-old'").get()).toEqual(original)
      expect(integration.listInbox(actor)[0]).toMatchObject({ status: 'approved' })
      api.getApprovalInstance.mockClear()
      await expect(integration.createRevision('transient-old', actor)).rejects.toThrow('仅可读取')
      expect(api.getApprovalInstance).not.toHaveBeenCalled()
      expect(api.createInstance).not.toHaveBeenCalled()
      expect(api.resubmitTask).not.toHaveBeenCalled()
      expect(db.prepare('select count(*) as n from expenses_feishu_legacy_reader_contexts').get()).toEqual({ n: 0 })
    } finally { integration.close() }
  })

  it('rejects missing or mismatched explicit native IDs and mid-read owner or App changes', async () => {
    const { integration, api } = await fixture()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '旧绑定', accountOptionId: 'bank-option-1' }, admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      seedFourEmpty(db)
      const exact = { instance_code: 'transient-instance', approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' }
      const invalid = [
        { approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' },
        { ...exact, instance_code: 'another-instance' },
        { ...exact, approval_code: '' },
        { ...exact, approval_code: 'another-approval' },
        { instance_code: 'transient-instance', approval_code: 'approval-1', open_id: 'feishu-user-1', status: 'APPROVED' },
        { ...exact, user_id: 'another-user' },
      ]
      for (const response of invalid) {
        api.getApprovalInstance.mockResolvedValueOnce(response)
        await integration.refreshSubmittedStatuses()
        expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 0 })
      }
      api.getApprovalInstance.mockImplementationOnce(async () => {
        db.prepare("update expenses_feishu_identity_links set updated_at='changed' where auth_user_id=?").run(actor.authUserId)
        return exact
      })
      await integration.refreshSubmittedStatuses()
      expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 0 })
      db.prepare("update expenses_feishu_identity_links set updated_at=(select updated_at from expenses_feishu_connections where id='primary') where auth_user_id=?").run(actor.authUserId)
      const bindingDate = db.prepare('select updated_at from expenses_feishu_identity_links where auth_user_id=?').get(actor.authUserId) as { updated_at: string }
      api.getApprovalInstance.mockImplementationOnce(async () => {
        db.prepare("update expenses_feishu_connections set app_id='cli_changed',revision=revision+1 where id='primary'").run()
        return exact
      })
      await integration.refreshSubmittedStatuses()
      expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 0 })
      db.prepare("update expenses_feishu_connections set app_id='cli_test',revision=revision-1 where id='primary'").run()
      expect(db.prepare('select updated_at from expenses_feishu_identity_links where auth_user_id=?').get(actor.authUserId)).toEqual(bindingDate)
      api.getApprovalInstance.mockResolvedValueOnce(exact)
      await integration.refreshSubmittedStatuses()
      expect(db.prepare("select event_status from expenses_feishu_events_v2 where instance_code='transient-instance'").get())
        .toEqual({ event_status: 'APPROVED' })
    } finally { logged.mockRestore(); integration.close() }
  })

  it('rolls back a known-user event if the paired submission update fails', async () => {
    const { integration, api } = await fixture()
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      integration.saveConnection(config(), admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      seedFourEmpty(db)
      db.prepare("update expenses_feishu_submissions set app_id='cli_test',tenant_key='tenant-1',approval_code='approval-1',feishu_user_id='feishu-user-1' where id='transient-old'").run()
      const original = db.prepare("select * from expenses_feishu_submissions where id='transient-old'").get()
      db.exec(`create trigger reject_submission_update before update on expenses_feishu_submissions
        begin select raise(abort, 'fixture submission write failed'); end;`)
      api.getApprovalInstance.mockResolvedValueOnce({ ...returnedApproval(), instance_code: 'transient-instance' })
      await integration.refreshSubmittedStatuses()
      expect(db.prepare('select count(*) as n from expenses_feishu_events_v2').get()).toEqual({ n: 0 })
      expect(db.prepare("select * from expenses_feishu_submissions where id='transient-old'").get()).toEqual(original)
      expect(logged).toHaveBeenCalledWith('expenses.feishu_status_refresh_failed', expect.objectContaining({ message: 'fixture submission write failed' }))
    } finally { logged.mockRestore(); integration.close() }
  })

  it('rechecks a previously queued legacy event before accepting any remote status', async () => {
    const { integration, api } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1',
        feishuUserName: '旧绑定', accountOptionId: 'bank-option-1' }, admin)
      const db = (integration as unknown as { db: DatabaseSync }).db
      seedFourEmpty(db)
      db.prepare(`insert into expenses_feishu_events_v2
        (id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
        values(?,?,?,?,?, 'pending',0,'',?,?)`).run(
          'legacy-queued', 'primary', 'transient-instance', 'feishu-user-1', '', '2026-10-24T00:00:00Z', '2026-10-24T00:00:00Z',
        )
      const event = db.prepare("select * from expenses_feishu_events_v2 where id='legacy-queued'").get() as Parameters<typeof integration.processQueuedEvent>[0]
      api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' })
      await expect(integration.processQueuedEvent(event)).rejects.toThrow('不匹配')
      expect(db.prepare("select status,event_status from expenses_feishu_events_v2 where id='legacy-queued'").get())
        .toEqual({ status: 'failed', event_status: '' })
      db.prepare("update expenses_feishu_events_v2 set status='pending' where id='legacy-queued'").run()
      db.exec(`create trigger reject_event_complete before update of status on expenses_feishu_events_v2
        when new.status='complete' begin select raise(abort, 'fixture event write failed'); end;`)
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'transient-instance', approval_code: 'approval-1',
        user_id: 'feishu-user-1', status: 'APPROVED' })
      await expect(integration.processQueuedEvent(event)).rejects.toThrow('fixture event write failed')
      expect(db.prepare("select status,event_status from expenses_feishu_events_v2 where id='legacy-queued'").get())
        .toEqual({ status: 'failed', event_status: '' })
    } finally { integration.close() }
  })
})
