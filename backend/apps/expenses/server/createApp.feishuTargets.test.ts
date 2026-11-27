import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { actor, admin, config, fixture, directories } = createFeishuIntegrationFixture()
const servers = createTestServerRegistry()
let directory = ''
let repository: Repository | undefined
let integration: ExpensesFeishuIntegration | undefined

afterEach(async () => {
  await servers.closeAll()
  integration?.close(); integration = undefined
  repository?.close(); repository = undefined
  if (directory) await rm(directory, { recursive: true, force: true }); directory = ''
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })))
})

describe('Expenses workflow targeting API', () => {
  it('lets an unbound user prepare a batch, then requires an explicit target and identity for preview', async () => {
    const mock = await fixture()
    mock.integration.close()
    directory = await mkdtemp(join(tmpdir(), 'expenses-target-api-'))
    const sqlitePath = join(directory, 'expenses.sqlite')
    repository = createRepository({ sqlitePath })
    integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api)
    integration.saveConnection({ ...config(), categoryOptions: Object.fromEntries(repository.effectiveRules().categories.map((category, index) => [category.name, `option-${index}`])) }, admin)
    const api = request(await servers.listen(createApp(repository, {
      authOverride: actor, feishuIntegration: integration, storageDir: join(directory, 'uploads'), ocrPage: async () => '',
    })))

    const targets = await api.get('/api/feishu/targets').expect(200)
    expect(targets.body.targets).toEqual([expect.objectContaining({ connectionId: 'primary', tenantKey: 'tenant-1', bound: false, selfBindAllowed: true })])
    expect(JSON.stringify(targets.body)).not.toContain('app-secret')
    const created = await api.post('/api/batches').send({ title: '待选择组织' }).expect(201)
    const batchId = created.body.batch.id as string
    expect(created.body.batch).toMatchObject({ feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-1' })
    await api.post(`/api/batches/${batchId}/items`).attach('files', await readFile(mock.sourcePath), 'invoice.pdf').expect(201)
    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toHaveLength(1)
    await api.get(`/api/batches/${batchId}/feishu/preview`).query({ connectionId: 'primary' }).expect(409, { message: '请先绑定飞书账号' })
    await api.patch(`/api/batches/${batchId}/feishu/target`).send({ connectionId: '', expectedUpdatedAt: 'stale-version' }).expect(409)
    const cleared = await api.patch(`/api/batches/${batchId}/feishu/target`).send({ connectionId: '', expectedUpdatedAt: detail.body.batch.updated_at }).expect(200)
    expect(cleared.body.batch).toMatchObject({ feishu_target_connection_id: '', feishu_target_approval_code: '' })
    await api.get(`/api/batches/${batchId}/feishu/preview`).query({ connectionId: 'primary' }).expect(409, { message: '请先为该报销批次选择所属组织和审批流程' })
    await api.get(`/api/batches/${batchId}/feishu/expense-types`).expect(409, { message: '请先选择报销流程' })
    await api.patch(`/api/batches/${batchId}/feishu/target`).send({ connectionId: 'primary', expectedUpdatedAt: created.body.batch.updated_at }).expect(409)
    const selected = await api.patch(`/api/batches/${batchId}/feishu/target`).send({ connectionId: 'primary', expectedUpdatedAt: cleared.body.batch.updated_at }).expect(200)
    expect(selected.body.batch).toMatchObject({ feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-1' })
    const afterClear = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(afterClear.body.items).toEqual(detail.body.items)
  })

  it('returns a signed popup result without exposing OAuth tokens and retains full-page callback', async () => {
    const mock = await fixture()
    mock.integration.close()
    directory = await mkdtemp(join(tmpdir(), 'expenses-target-api-'))
    const sqlitePath = join(directory, 'expenses.sqlite')
    repository = createRepository({ sqlitePath })
    integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api)
    integration.saveConnection({ ...config(), categoryOptions: Object.fromEntries(repository.effectiveRules().categories.map((category, index) => [category.name, `option-${index}`])) }, admin)
    mock.api.exchangeOauthCode.mockResolvedValue('server-only-token')
    mock.api.getUserInfo.mockResolvedValue({ user_id: 'feishu-user-1', name: '本人', tenant_key: 'tenant-1' })
    const api = request(await servers.listen(createApp(repository, { authOverride: actor, feishuIntegration: integration, storageDir: join(directory, 'uploads') })))
    const authorization = await api.get('/api/feishu/oauth/authorize').query({ connectionId: 'primary', popup: '1' }).expect(302)
    const state = new URL(authorization.headers.location as string).searchParams.get('state')
    const callback = await api.get('/api/feishu/oauth/callback').query({ code: 'oauth-code', state }).expect(200)
    expect(callback.headers['content-security-policy']).toContain("script-src 'self'")
    expect(callback.text).toContain('data-connection-id="primary" data-status="connected"')
    expect(callback.text).toContain('<script src="./popup-result.js" defer></script>')
    expect(callback.text).not.toContain('<script nonce=')
    const script = await api.get('/api/feishu/oauth/popup-result.js').expect(200)
    expect(script.headers['content-type']).toContain('application/javascript')
    expect(script.text).toContain("type: 'trada:feishu-oauth-popup'")
    expect(script.text).toContain('location.origin')
    expect(callback.text).not.toContain('server-only-token')
    const failureAuthorization = await api.get('/api/feishu/oauth/authorize').query({ connectionId: 'primary', popup: '1' }).expect(302)
    const failureState = new URL(failureAuthorization.headers.location as string).searchParams.get('state')
    mock.api.exchangeOauthCode.mockRejectedValueOnce(new Error('synthetic OAuth failure'))
    const failure = await api.get('/api/feishu/oauth/callback').query({ code: 'invalid-code', state: failureState }).expect(200)
    expect(failure.text).toContain('data-status="error"')
    expect(failure.text).not.toContain('synthetic OAuth failure')
    const normal = await api.get('/api/feishu/oauth/authorize').query({ connectionId: 'primary' }).expect(302)
    const normalState = new URL(normal.headers.location as string).searchParams.get('state')
    await api.get('/api/feishu/oauth/callback').query({ code: 'oauth-code', state: normalState }).expect(302)
  })
})
