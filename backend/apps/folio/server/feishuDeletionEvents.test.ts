import { createTestServerRegistry } from '../../../../trada/tooling/test-fixtures/http-server.mjs'
import { afterEach as afterHttpTest } from 'vitest'
import { createCipheriv, createHash } from 'node:crypto'
import express from 'express'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'

import { FOLIO_KINDS, type FeishuConfig } from './feishuClient.js'
import { createFeishuDeletionEventRouter, getFeishuDeletionEventState, loadFeishuDeletionEventConfig, parseFeishuDeletionEvent, type VerifiedFeishuDeletion } from './feishuDeletionEvents.js'
import { HttpError } from './httpError.js'

const httpServers = createTestServerRegistry()
afterHttpTest(() => httpServers.closeAll())

const config: FeishuConfig = {
  appId: 'cli_abcdefgh', appSecret: 'synthetic-secret', appToken: 'bascatalog001',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}`, fields: {} }])) as FeishuConfig['tables'],
}
const deletionPayload = (overrides: Record<string, unknown> = {}) => ({
  schema: '2.0',
  header: { event_id: 'evt_delete_001', event_type: 'drive.file.bitable_record_changed_v1', app_id: config.appId, token: 'event-token', create_time: '1' },
  event: {
    file_type: 'bitable', file_token: config.appToken, table_id: config.tables.groups.tableId,
    operator_id: { open_id: 'ou_unknown_user' }, update_time: 1_726_000_001,
    action_list: [{ action: 'record_deleted', record_id: 'rec_deleted_001', before_value: [{ field_id: 'fld_name', field_value: '["删除前资料"]' }] }],
  },
  ...overrides,
})
function testApp(onDeletion = vi.fn<(deletion: VerifiedFeishuDeletion) => Promise<void> | void>(), encryptKey?: string) {
  const app = express()
  app.use('/api/integrations/feishu/events', createFeishuDeletionEventRouter({ config, verificationToken: 'event-token', encryptKey, onDeletion }))
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    response.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'unknown' })
  })
  return { app, onDeletion }
}
function encrypted(input: unknown, encryptKey: string) {
  const iv = Buffer.alloc(16, 3)
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(encryptKey).digest(), iv)
  return { encrypt: Buffer.concat([iv, cipher.update(JSON.stringify(input), 'utf8'), cipher.final()]).toString('base64') }
}
function signature(timestamp: string, nonce: string, encryptKey: string, body: unknown) {
  return createHash('sha256').update(`${timestamp}${nonce}${encryptKey}${JSON.stringify(body)}`).digest('hex')
}

describe('Feishu deletion event router', () => {
  it('answers url verification without writing deletion evidence', async () => {
    const { app, onDeletion } = testApp()
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').send({ type: 'url_verification', token: 'event-token', challenge: 'challenge-value' }).expect(200, { challenge: 'challenge-value' })
    expect(onDeletion).not.toHaveBeenCalled()
  })

  it('forwards only verified deleted actions with actual source evidence', async () => {
    const { app, onDeletion } = testApp()
    const payload = deletionPayload()
    payload.event.action_list = [
      { action: 'record_edited', record_id: 'rec_edited_001' },
      { action: 'record_deleted', record_id: 'rec_deleted_002', before_value: [{ field_id: 'fld_name', field_value: '["删除前资料"]' }] },
    ]
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').send(payload).expect(200, { code: 0 })
    expect(onDeletion).toHaveBeenCalledWith(expect.objectContaining({
      eventId: 'evt_delete_001', actionIndex: 1, appToken: config.appToken, tableId: config.tables.groups.tableId,
      kind: 'groups', recordId: 'rec_deleted_002', updateTime: 1_726_000_001,
      operator: { openId: 'ou_unknown_user' }, beforeValue: [{ fieldId: 'fld_name', fieldValue: '["删除前资料"]' }],
    }))
  })

  it('extracts only signed added and edited record evidence from the configured Base table', () => {
    const configured = { ...config, tables: { ...config.tables, groups: { ...config.tables.groups, fields: { 集团名称: 'fld_group_name' } } } }
    const payload = deletionPayload({ event: { ...(deletionPayload().event as object), action_list: [
      { action: 'record_added', record_id: 'rec_added_001', after_value: [{ field_id: 'fld_group_name', field_value: '["新增集团"]' }] },
      { action: 'record_edited', record_id: 'rec_edited_001', before_value: [{ field_id: 'fld_group_name', field_value: '["旧集团"]' }], after_value: [{ field_id: 'fld_group_name', field_value: '["新集团"]' }] },
      { action: 'record_unknown', record_id: 'rec_ignored_001' },
    ] } })
    const parsed = parseFeishuDeletionEvent(payload, { config: configured, verificationToken: 'event-token' })
    expect(parsed.changes).toEqual([
      expect.objectContaining({ action: 'record_added', actionIndex: 0, recordId: 'rec_added_001', operator: { openId: 'ou_unknown_user' }, afterValue: [{ fieldId: 'fld_group_name', fieldValue: '["新增集团"]' }] }),
      expect.objectContaining({ action: 'record_edited', actionIndex: 1, recordId: 'rec_edited_001', beforeValue: [{ fieldId: 'fld_group_name', fieldValue: '["旧集团"]' }], afterValue: [{ fieldId: 'fld_group_name', fieldValue: '["新集团"]' }] }),
    ])
  })

  it('rejects forged, wrong-app, wrong-Base, and wrong-table callbacks', async () => {
    const cases = [
      deletionPayload({ header: { ...(deletionPayload().header as object), token: 'forged-token' } }),
      deletionPayload({ header: { ...(deletionPayload().header as object), app_id: 'cli_otherapp' } }),
      deletionPayload({ event: { ...(deletionPayload().event as object), file_token: 'basother001' } }),
      deletionPayload({ event: { ...(deletionPayload().event as object), table_id: 'tbl_other001' } }),
    ]
    for (const payload of cases) await request(await httpServers.listen(testApp().app)).post('/api/integrations/feishu/events').send(payload).expect(401)
  })

  it('keeps replay handling with the durable receiver by forwarding the stable event ID again', async () => {
    const { app, onDeletion } = testApp()
    const payload = deletionPayload()
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').send(payload).expect(200)
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').send(payload).expect(200)
    expect(onDeletion).toHaveBeenCalledTimes(2)
    expect(onDeletion.mock.calls.map(([entry]) => entry.eventId)).toEqual(['evt_delete_001', 'evt_delete_001'])
  })

  it('keeps a signed deletion with missing or unusable optional source metadata as unknown', () => {
    const missingMetadata = parseFeishuDeletionEvent(deletionPayload({ event: { ...(deletionPayload().event as object), operator_id: {}, update_time: undefined } }), { config, verificationToken: 'event-token' }).deletions[0]
    const malformedTime = parseFeishuDeletionEvent(deletionPayload({ event: { ...(deletionPayload().event as object), update_time: 'not-a-time' } }), { config, verificationToken: 'event-token' }).deletions[0]
    expect(missingMetadata).toMatchObject({ operator: null, updateTime: null })
    expect(malformedTime?.updateTime).toBeNull()
    expect(parseFeishuDeletionEvent(deletionPayload(), { config, verificationToken: 'event-token' }).deletions[0]?.operator).toEqual({ openId: 'ou_unknown_user' })
  })

  it('uses the official Encrypt Key derivation and rejects plaintext after encryption is configured', () => {
    const encryptKey = 'event-encrypt-key'
    expect(() => parseFeishuDeletionEvent(deletionPayload(), { config, verificationToken: 'event-token', encryptKey })).toThrow('校验失败')
    expect(parseFeishuDeletionEvent(encrypted(deletionPayload(), encryptKey), { config, verificationToken: 'event-token', encryptKey }).deletions).toHaveLength(1)
  })

  it('requires the official signed timestamp and nonce for encrypted deliveries', async () => {
    const encryptKey = 'event-encrypt-key'
    const payload = encrypted(deletionPayload(), encryptKey)
    const timestamp = '1726000001'; const nonce = 'nonce-001'
    const { app } = testApp(undefined, encryptKey)
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').set({ 'x-lark-request-timestamp': timestamp, 'x-lark-request-nonce': nonce, 'x-lark-signature': signature(timestamp, nonce, encryptKey, payload) }).send(payload).expect(200, { code: 0 })
    await request(await httpServers.listen(testApp(undefined, encryptKey).app)).post('/api/integrations/feishu/events').set({ 'x-lark-request-timestamp': timestamp, 'x-lark-request-nonce': nonce, 'x-lark-signature': '0'.repeat(64) }).send(payload).expect(401, { message: '飞书事件签名校验失败' })
  })

  it('reports a disabled route until both the Feishu config and Verification Token are present', () => {
    expect(getFeishuDeletionEventState(null, null)).toEqual({ configured: false, encrypted: false, reason: 'feishu_unconfigured' })
    expect(getFeishuDeletionEventState(config, null)).toEqual({ configured: false, encrypted: false, reason: 'verification_token_missing' })
    expect(loadFeishuDeletionEventConfig({ FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN: 'event-token' })).toEqual({ verificationToken: 'event-token' })
  })

  it('requires non-placeholder token and encryption key whenever a production Feishu App is configured', () => {
    const production = { NODE_ENV: 'production', FOLIO_FEISHU_APP_ID: config.appId }
    expect(() => loadFeishuDeletionEventConfig(production)).toThrow('必须配置')
    expect(() => loadFeishuDeletionEventConfig({ ...production, FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN: 'event-token' })).toThrow('必须配置')
    expect(() => loadFeishuDeletionEventConfig({ ...production, FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN: 'placeholder-token', FOLIO_FEISHU_EVENT_ENCRYPT_KEY: 'secure-encrypt-key' })).toThrow('有效')
    expect(loadFeishuDeletionEventConfig({ ...production, FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN: 'secure-token', FOLIO_FEISHU_EVENT_ENCRYPT_KEY: 'secure-encrypt-key' })).toEqual({ verificationToken: 'secure-token', encryptKey: 'secure-encrypt-key' })
  })

  it('returns 503 from the mounted endpoint while production event configuration is absent', async () => {
    const app = express()
    app.use('/api/integrations/feishu/events', createFeishuDeletionEventRouter({ config: null, onDeletion: () => undefined }))
    app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
      void _next
      response.status(error instanceof HttpError ? error.status : 500).json({ message: error instanceof Error ? error.message : 'unknown' })
    })
    await request(await httpServers.listen(app)).post('/api/integrations/feishu/events').send({}).expect(503, { message: '飞书删除事件尚未配置' })
  })
})
