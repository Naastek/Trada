import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, fixture } = createFeishuIntegrationFixture()
const token = 'synthetic-internal-token-for-route-test'
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Expenses internal canonical promotion routes', () => {
  it('requires the internal token and promotes credentials with a system audit without changing business configuration', async () => {
    const { integration, api, repository, directory } = await fixture()
    try {
      integration.saveConnection(config(), admin)
      const server = await testServers.listen(createApp(repository, {
        authOverride: actor, feishuIntegration: integration, internalPlatformToken: token,
        storageDir: join(directory, 'uploads'),
      }))
      const http = request(server)
      await http.get('/internal/feishu/promotion-plan/primary').expect(401)
      await http.post('/internal/feishu/promote/primary').send({}).expect(401)
      const plan = await http.get('/internal/feishu/promotion-plan/primary')
        .set('x-trada-internal-token', token).expect(200)
      expect(plan.body).toMatchObject({ connectionId: 'primary', current: { appId: 'cli_test', tenantKey: 'tenant-1', revision: 1 }, blocked: false })
      expect(plan.body.workflowHash).toMatch(/^[a-f0-9]{64}$/u)
      expect(JSON.stringify(plan.body)).not.toContain('app-secret')
      const body = {
        operationId: 'cutover-expenses-20261025', expectedRevision: 1, tenantName: '示例企业有限公司',
        canonicalProbeInstanceCode: 'probe-1', canonicalProbeUserId: 'feishu-user-1',
        canonical: { appId: 'cli_canonical', appSecret: 'canonical-secret', verificationToken: 'new-verification-token', tenantKey: 'tenant-1' },
      }
      await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token)
        .send({ ...body, fields: { amount: 'malicious' } }).expect(400)
      await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token)
        .send({ ...body, canonical: { ...body.canonical, verificationToken: '' } }).expect(400)
      const db = (integration as unknown as { db: DatabaseSync }).db
      const oldWorkflow = db.prepare('select name,approval_name,approval_code,submit_mode,fields_json,category_options_json from expenses_feishu_connections where id=?').get('primary')
      const oldConnection = db.prepare('select * from expenses_feishu_connections where id=?').get('primary')
      api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'probe-1', user_id: 'wrong-user', tenant_key: 'tenant-1', approval_code: 'approval-1' })
      await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token).send(body).expect(409)
      expect(db.prepare('select app_id,revision from expenses_feishu_connections where id=?').get('primary'))
        .toEqual({ app_id: 'cli_test', revision: 1 })
      expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
      for (const approvalCode of ['', 'approval-other']) {
        api.getApprovalInstance.mockResolvedValueOnce({ instance_code: 'probe-1', user_id: 'feishu-user-1',
          tenant_key: 'tenant-1', approval_code: approvalCode })
        await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token).send(body).expect(409)
        expect(db.prepare('select * from expenses_feishu_connections where id=?').get('primary')).toEqual(oldConnection)
        expect(db.prepare('select count(*) as n from expenses_feishu_credential_versions').get()).toEqual({ n: 0 })
        expect(db.prepare("select count(*) as n from expenses_audit_logs where action='feishu_canonical_promoted'").get()).toEqual({ n: 0 })
        expect(db.prepare('select count(*) as n from expenses_feishu_canonical_metadata').get()).toEqual({ n: 0 })
        expect(db.prepare('select count(*) as n from expenses_feishu_legacy_reader_contexts').get()).toEqual({ n: 0 })
        expect(db.prepare('select name,approval_name,approval_code,submit_mode,fields_json,category_options_json from expenses_feishu_connections where id=?').get('primary')).toEqual(oldWorkflow)
      }
      api.getApprovalInstance.mockResolvedValue({ instance_code: 'probe-1', user_id: 'feishu-user-1', tenant_key: 'tenant-1', approval_code: 'approval-1' })
      const result = await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token)
        .send(body).expect(200)
      expect(result.body).toMatchObject({ changed: true, revision: 2, connection: { appId: 'cli_canonical', approvalCode: 'approval-1', name: '总部飞书' } })
      expect(JSON.stringify(result.body)).not.toContain('canonical-secret')
      expect(api.getApprovalDefinition).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_canonical', approvalCode: 'approval-1', fields: expect.objectContaining(config().fields) }))
      expect(db.prepare("select actor_auth_user_id,action,category_name from expenses_audit_logs where action='feishu_canonical_promoted'").get())
        .toEqual({ actor_auth_user_id: 'system:feishu-canonical-migration', action: 'feishu_canonical_promoted', category_name: 'primary' })
      expect(db.prepare('select name,approval_name,approval_code,submit_mode,fields_json,category_options_json from expenses_feishu_connections where id=?').get('primary')).toEqual(oldWorkflow)
      await http.post('/internal/feishu/promote/primary').set('x-trada-internal-token', token).send(body).expect(409)
    } finally { integration.close() }
  })
})
