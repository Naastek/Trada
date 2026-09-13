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
  it('loads the active catalog without requiring a historical membership table binding', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-feishu-config-'))
    try {
      const path = join(directory, 'config.json')
      writeFileSync(path, JSON.stringify({ appToken: 'bascatalog001', tables: config.tables }))
      const loaded = loadFeishuConfig({ NODE_ENV: 'test', FOLIO_FEISHU_CONFIG_PATH: path, FOLIO_FEISHU_APP_ID: 'cli_synthetic', FOLIO_FEISHU_APP_SECRET: 'synthetic_secret' })
      expect(Object.keys(loaded!.tables)).toEqual([...FOLIO_KINDS])
      expect(Object.keys(loaded!.tables)).not.toContain('memberships')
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
})
