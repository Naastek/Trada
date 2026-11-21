import { describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { createFeishuClient, FeishuError, FOLIO_KINDS, loadFeishuConfig, type FeishuConfig } from './feishuClient.js'

const config: FeishuConfig = {
  appId: 'cli_synthetic', appSecret: 'synthetic_secret', appToken: 'synthetic_base',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_code`, fields: {} }])) as FeishuConfig['tables'],
}
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } })
const token = () => json({ code: 0, tenant_access_token: 'synthetic_token', expire: 7200 })

describe('Feishu client response safety', () => {
  it('refuses missing and placeholder production credentials before opening configuration', () => {
    expect(() => loadFeishuConfig({ NODE_ENV: 'production' })).toThrow('生产环境')
    expect(() => loadFeishuConfig({ NODE_ENV: 'production', FOLIO_FEISHU_CONFIG_PATH: '/missing/private/config.json', FOLIO_FEISHU_APP_ID: 'cli_abcdefghijkl', FOLIO_FEISHU_APP_SECRET: 'change-me-change-me-change-me' })).toThrow('生产环境')
    expect(loadFeishuConfig({ NODE_ENV: 'test' })).toBeNull()
  })
  it('loads the active catalog and ignores obsolete table bindings', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-feishu-config-'))
    try {
      const path = join(directory, 'config.json')
      writeFileSync(path, JSON.stringify({ appToken: 'bascatalog001', tables: { ...config.tables, memberships: {} }, backupContacts: {} }))
      const loaded = loadFeishuConfig({ NODE_ENV: 'test', FOLIO_FEISHU_CONFIG_PATH: path, FOLIO_FEISHU_APP_ID: 'cli_synthetic', FOLIO_FEISHU_APP_SECRET: 'synthetic_secret' })
      expect(Object.keys(loaded!.tables)).toEqual([...FOLIO_KINDS])
      expect(loaded).not.toHaveProperty('backupContacts')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('validates the source and destination number ranges for an entity reassignment', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-feishu-number-'))
    try {
      const path = join(directory, 'config.json')
      const env = { FOLIO_FEISHU_CONFIG_PATH: path, FOLIO_FEISHU_APP_ID: config.appId, FOLIO_FEISHU_APP_SECRET: config.appSecret }
      const write = (previous: string, current: string) => writeFileSync(path, JSON.stringify({
        appToken: config.appToken, tables: { ...config.tables, entities: {
          ...config.tables.entities, autoNumber: { fieldId: 'fld_entity_number', approvedChanges: { [previous]: current } },
        } },
      }))
      write('FOL-E-000001', 'FE-000016')
      expect(loadFeishuConfig(env, 'primary')?.tables.entities.autoNumber?.approvedChanges).toEqual({ 'FOL-E-000001': 'FE-000016' })
      write('FOL-E-000001', 'FG-000016')
      expect(() => loadFeishuConfig(env, 'primary')).toThrow('换号配置无效')
      write('FOL-G-000001', 'FE-000016')
      expect(() => loadFeishuConfig(env, 'primary')).toThrow('换号配置无效')
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
  it('rejects a broken later page rather than returning a partial snapshot', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 0, data: { items: [{ record_id: 'rec_first', fields: {} }], has_more: true, page_token: 'next' } }))
      .mockResolvedValueOnce(json({ code: 0, data: { items: [], has_more: true } }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.listRecords('groups')).rejects.toThrow('分页')
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('accepts the observed zero-record Feishu response when listing backup rows', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(token())
      .mockImplementation(async () => json({ code: 0, data: { items: null, total: 0, has_more: false } }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.listRecords('groups')).resolves.toEqual([])
  })

  it.each([{ items: null, total: 1, has_more: false }, { items: null, total: 0, has_more: true }, { total: 0, has_more: false }])('still rejects incomplete empty-looking pagination: %j', async data => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockImplementation(async () => json({ code: 0, data }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.listRecords('groups')).rejects.toThrow('分页')
  })

  it('classifies a successful create with missing record ID as uncertain', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 0, data: { record: { fields: {} } } }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.createRecord('groups', { 集团名称: '合成集团' }, 'fixed-operation-id')).rejects.toMatchObject({ uncertain: true } satisfies Partial<FeishuError>)
  })

  it('classifies an unreadable successful create response as uncertain', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.createRecord('groups', { 集团名称: '合成集团' }, 'fixed-operation-id')).rejects.toMatchObject({ uncertain: true } satisfies Partial<FeishuError>)
  })

  it('classifies a successful create with malformed data as uncertain', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 0, data: null }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.createRecord('groups', { 集团名称: '合成集团' }, 'fixed-operation-id')).rejects.toMatchObject({ uncertain: true } satisfies Partial<FeishuError>)
  })

  it('classifies a successful create with malformed envelope as uncertain', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json([]))
    const client = createFeishuClient(config, fetcher)
    await expect(client.createRecord('groups', { 集团名称: '合成集团' }, 'fixed-operation-id')).rejects.toMatchObject({ uncertain: true } satisfies Partial<FeishuError>)
  })

  it('treats only Feishu RecordNotFound as an absent record', async () => {
    const missingFetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 1254043, msg: 'record not found' }, 404))
    await expect(createFeishuClient(config, missingFetcher).getRecordIfExists('groups', 'rec_missing')).resolves.toBeNull()

    const forbiddenFetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 99991663, msg: 'forbidden' }, 403))
    await expect(createFeishuClient(config, forbiddenFetcher).getRecordIfExists('groups', 'rec_forbidden')).rejects.toMatchObject({ code: 99991663 } satisfies Partial<FeishuError>)
  })

  it('uses tenant identity to resolve event operators and manages the configured Base subscription', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(token())
      .mockResolvedValueOnce(json({ code: 0, data: { users: [{ user_id: 'ou_synthetic', name: '测试用户' }] } }))
      .mockResolvedValueOnce(json({ code: 0, data: {} }))
      .mockResolvedValueOnce(json({ code: 0, data: { is_subscribe: true } }))
    const client = createFeishuClient(config, fetcher)
    await expect(client.resolveUserName({ openId: 'ou_synthetic', userId: 'u_synthetic', unionId: 'on_synthetic' })).resolves.toEqual({ openId: 'ou_synthetic', userId: 'u_synthetic', unionId: 'on_synthetic', name: '测试用户' })
    await expect(client.subscribeDeletionEvents()).resolves.toBeUndefined()
    await expect(client.getDeletionEventSubscriptionStatus()).resolves.toEqual({ subscribed: true })
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(expect.arrayContaining([
      expect.stringContaining('/contact/v3/users/basic_batch?user_id_type=open_id'),
      expect.stringContaining('/drive/v1/files/synthetic_base/subscribe?file_type=bitable'),
      expect.stringContaining('/drive/v1/files/synthetic_base/get_subscribe?file_type=bitable'),
    ]))
    expect(fetcher.mock.calls[1]?.[1]).toMatchObject({ method: 'POST', body: JSON.stringify({ user_ids: ['ou_synthetic'] }) })
  })
})
