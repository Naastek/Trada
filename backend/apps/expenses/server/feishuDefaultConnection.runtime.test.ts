import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, fixture } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })
it('uses the system default after OAuth and creates only new batches in Guanghui over HTTP', async () => {
  const mock = await fixture(); mock.integration.close()
  const sqlitePath = join(mock.directory, 'runtime.sqlite')
  const repository = createRepository({ sqlitePath })
  const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'synthetic-runtime-key', mock.api)
  const db = new DatabaseSync(sqlitePath)
  try {
    const categoryOptions = Object.fromEntries(repository.effectiveRules().categories.map((category, index) => [category.name, `category-${index}`]))
    integration.saveConnection({ ...config(), categoryOptions }, admin)
    integration.saveConnection({ ...config(), categoryOptions, id: 'guanghui', name: '广荟食品', appId: 'cli_synthetic_guanghui', appSecret: 'synthetic-secret', tenantKey: 'tenant-synthetic-guanghui', approvalCode: 'approval-synthetic-guanghui' }, admin)
    db.prepare('insert into expenses_settings values(?,?,?,?)').run('feishu_default_connection', JSON.stringify('guanghui'), 'now', 'expenses-system')
    const oldBatch = repository.createBatch('原有示例批次', actor, { connectionId: 'primary', approvalCode: config().approvalCode })
    async function bind(connectionId: string) {
      const state = new URL(integration.authorizeUrl(actor, connectionId)).searchParams.get('state')
      mock.api.exchangeOauthCode.mockResolvedValueOnce('synthetic-access')
      mock.api.getUserInfo.mockResolvedValueOnce({ user_id: `synthetic-${connectionId}`, name: '示例用户', tenant_key: connectionId === 'guanghui' ? 'tenant-synthetic-guanghui' : config().tenantKey })
      await integration.completeBinding('synthetic-code', state, actor)
    }
    await bind('primary')
    expect(integration.listTargets(actor).defaultConnectionId).toBe('')
    expect(db.prepare('select count(*) as count from expenses_feishu_user_defaults').get()?.count).toBe(0)
    await bind('guanghui')
    const http = request(await testServers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir: join(mock.directory, 'uploads') })))
    const targets = await http.get('/api/feishu/targets').expect(200)
    expect(targets.body.defaultConnectionId).toBe('guanghui')
    const unselected = await http.post('/api/batches').send({ title: '待选流程', useDefaultFeishuTarget: false }).expect(201)
    expect(unselected.body.batch).toMatchObject({ feishu_target_connection_id: '', feishu_target_approval_code: '' })
    await http.delete(`/api/batches/${unselected.body.batch.id}`).expect(200)
    const created = await http.post('/api/batches').send({ title: '广荟示例批次' }).expect(201)
    expect(created.body.batch.feishu_target_connection_id).toBe('guanghui')
    expect(created.body.batch.feishu_target_approval_code).toBe('approval-synthetic-guanghui')
    expect(repository.getBatch(oldBatch.id, actor.authUserId)?.feishu_target_connection_id).toBe('primary')
    expect(repository.getBatch(oldBatch.id, actor.authUserId)?.feishu_target_approval_code).toBe(config().approvalCode)
    integration.setDefaultConnection('primary', actor)
    const manual = await http.post('/api/batches').send({ title: '手动切换示例批次' }).expect(201)
    expect(manual.body.batch.feishu_target_connection_id).toBe('primary')
    expect(mock.api.createInstance).not.toHaveBeenCalled()
  } finally { await testServers.closeAll(); db.close(); integration.close(); repository.close() }
})
