import { describe, expect, it, vi } from 'vitest'
import { getCatalog } from './catalog.js'
import { createFeishuClient, FOLIO_KINDS, type FeishuConfig } from './feishuClient.js'
import { createFeishuReadClient, createFeishuReadTransport } from './feishuReadClient.js'
import { collectReadSnapshot } from './feishuSnapshot.js'

const config = (): FeishuConfig => ({
  appId: 'cli_synthetic', appSecret: 'synthetic_secret', appToken: 'synthetic_base',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, {
    tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_code`,
    fields: Object.fromEntries(getCatalog(kind).fields.map((field, index) => [field.name, `fld_${kind}_${index}`])),
  }])) as FeishuConfig['tables'],
})
const json = (data: unknown) => new Response(JSON.stringify(data), { headers: { 'content-type': 'application/json' } })
const token = () => json({ code: 0, tenant_access_token: 'synthetic_token', expire: 7200 })
function fixture(config: FeishuConfig) {
  return vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input))
    if (url.pathname.endsWith('/tenant_access_token/internal')) return token()
    const kind = FOLIO_KINDS.find((kind) => url.pathname.includes(`/tables/${config.tables[kind].tableId}/`))!
    if (url.pathname.endsWith('/fields')) return json({ code: 0, data: { items: [
      ...getCatalog(kind).fields.map((field) => ({ field_id: config.tables[kind].fields[field.name], field_name: field.name, type: ({ text: 1, number: 2, select: 3, multiSelect: 4, date: 5, link: 18, attachment: 17 } as const)[field.type] })),
      { field_id: config.tables[kind].codeFieldId, field_name: '编号', type: 1005 },
    ], has_more: false } })
    return json({ code: 0, data: { items: [{ record_id: `rec_${kind}`, fields: {} }], has_more: false } })
  })
}

describe('Folio read capability', () => {
  it('collects an unpublished five-table snapshot using authentication POST and only source GETs', async () => {
    const settings = config(); const fetcher = fixture(settings)
    const client = createFeishuReadClient(settings, fetcher)
    const result = await collectReadSnapshot(client)
    expect(result.status).toBe('unpublished')
    expect(Object.keys(result.tables)).toEqual([...FOLIO_KINDS])
    expect(fetcher).toHaveBeenCalledTimes(11)
    expect(fetcher.mock.calls[0]?.[1]?.method).toBe('POST')
    expect(fetcher.mock.calls.slice(1).every(([, init]) => (init?.method ?? 'GET') === 'GET')).toBe(true)
    expect(fetcher.mock.calls.every(([, init]) => init?.redirect === 'error')).toBe(true)
    expect(Object.keys(client).sort()).toEqual(['getRecord', 'getRecordIfExists', 'listFields', 'listRecords', 'sourceIdentity', 'tables'])
    expect(Object.isFrozen(client)).toBe(true)
    expect(Object.isFrozen(client.tables.groups.fields)).toBe(true)
    expect(JSON.stringify(client)).not.toContain('synthetic_secret')
    expect('config' in client).toBe(false)
  })

  it('isolates table/base and credentials from later caller configuration mutation', async () => {
    const settings = config(); const original = structuredClone(settings); const fetcher = fixture(original)
    const client = createFeishuReadClient(settings, fetcher)
    settings.appToken = 'different_base'; settings.appSecret = 'different_secret'
    settings.tables.groups.tableId = 'tbl_different'; settings.tables.groups.fields = {}
    await client.listRecords('groups')
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ app_id: original.appId, app_secret: original.appSecret }))
    expect(String(fetcher.mock.calls[1]?.[0])).toContain('/apps/synthetic_base/tables/tbl_groups/records')
    expect(client.tables.groups.fields).toEqual(original.tables.groups.fields)
  })

  it('blocks real create, update, upload and subscription SDK operations before they reach transport', async () => {
    const settings = config(); const fetcher = fixture(settings)
    // Even a future accidental full-client use cannot write through the guard.
    const full = createFeishuClient(settings, createFeishuReadTransport(settings, fetcher))
    await expect(full.createRecord('groups', {}, 'synthetic-operation')).rejects.toThrow()
    await expect(full.updateRecord('groups', 'rec_group', {})).rejects.toThrow()
    await expect(full.uploadAttachment({ data: Buffer.from('%PDF-synthetic'), name: 'sample.pdf', type: 'application/pdf' })).rejects.toThrow()
    await expect(full.subscribeDeletionEvents()).rejects.toThrow()
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(String(fetcher.mock.calls[0]?.[0])).toContain('/tenant_access_token/internal')
  })

  it.each([
    ['https://other.example/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_groups/records', 'GET'],
    ['https://open.feishu.cn/open-apis/bitable/v1/apps/other_base/tables/tbl_groups/records', 'GET'],
    ['https://open.feishu.cn/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_other/records', 'GET'],
    ['https://open.feishu.cn/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_groups/records/rec_1', 'DELETE'],
    ['https://open.feishu.cn/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_groups/records?client_token=x', 'GET'],
    ['https://open.feishu.cn/open-apis/contact/v3/users/basic_batch', 'POST'],
  ])('rejects out-of-capability requests %s %s', async (url, method) => {
    const fetcher = vi.fn<typeof fetch>()
    await expect(createFeishuReadTransport(config(), fetcher)(url, { method })).rejects.toThrow('只读')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('rejects Request inheritance and GET bodies', async () => {
    const fetcher = vi.fn<typeof fetch>(); const guarded = createFeishuReadTransport(config(), fetcher)
    const url = 'https://open.feishu.cn/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_groups/records'
    await expect(guarded(new Request(url, { method: 'POST', body: '{}' }))).rejects.toThrow('只读')
    await expect(guarded(url, { body: '{}' })).rejects.toThrow('只读')
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    { items: [], has_more: true },
    { items: [], has_more: 'false' },
    { items: null, has_more: false },
  ])('rejects incomplete pagination %j', async (data) => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ code: 0, data }))
    await expect(createFeishuReadClient(config(), fetcher).listRecords('groups')).rejects.toThrow('分页')
  })

  it('rejects a repeated page token without returning partial rows', async () => {
    const page = () => json({ code: 0, data: { items: [], has_more: true, page_token: 'same' } })
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(page()).mockResolvedValueOnce(page())
    await expect(createFeishuReadClient(config(), fetcher).listRecords('groups')).rejects.toThrow('重复')
  })

  it.each([
    [{ record_id: 'same', fields: {} }, { record_id: 'same', fields: {} }],
    [{ record_id: '', fields: {} }],
    [{ record_id: 'rec_1', fields: [] }],
  ])('rejects malformed or duplicate record listings %j', async (items) => {
    const settings = config(); const base = fixture(settings)
    const fetcher: typeof fetch = (input, init) => String(input).includes('/records?')
      ? Promise.resolve(json({ code: 0, data: { items, has_more: false } })) : base(input, init)
    await expect(collectReadSnapshot(createFeishuReadClient(settings, fetcher))).rejects.toThrow('分页')
  })

  it('rejects field schema drift and does not start record reads', async () => {
    const settings = config(); const base = fixture(settings)
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      const response = await base(input, init)
      if (!String(input).includes('/fields?')) return response
      const body = await response.json(); body.data.items[0].field_name = 'changed'
      return json(body)
    })
    await expect(collectReadSnapshot(createFeishuReadClient(settings, fetcher))).rejects.toThrow('字段配置')
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('/records?'))).toBe(false)
  })

  it('rejects duplicate field IDs before collecting records', async () => {
    const settings = config(); const base = fixture(settings)
    const fetcher: typeof fetch = async (input, init) => {
      const response = await base(input, init)
      if (!String(input).includes('/fields?')) return response
      const body = await response.json(); body.data.items.push(body.data.items[0])
      return json(body)
    }
    await expect(collectReadSnapshot(createFeishuReadClient(settings, fetcher))).rejects.toThrow('字段分页')
  })

  it('rejects a later-table failure rather than publishing the already collected tables', async () => {
    const settings = config(); const base = fixture(settings)
    const fetcher: typeof fetch = (input, init) => String(input).includes('/tables/tbl_locations/records?')
      ? Promise.resolve(json({ code: 0, data: { items: [], has_more: true } })) : base(input, init)
    await expect(collectReadSnapshot(createFeishuReadClient(settings, fetcher))).rejects.toThrow('分页')
    expect(base.mock.calls.some(([input]) => String(input).includes('/tables/tbl_groups/records?'))).toBe(true)
  })

  it('does not equate an absent record with a denied read', async () => {
    const settings = config()
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(token()).mockResolvedValueOnce(json({ code: 1254043 })).mockResolvedValueOnce(json({ code: 99991663 }))
    const client = createFeishuReadClient(settings, fetcher)
    await expect(client.getRecordIfExists('groups', 'rec_missing')).resolves.toBeNull()
    await expect(client.getRecordIfExists('groups', 'rec_denied')).rejects.toThrow()
  })
})


it('binds source identity to the base and tables without exposing credentials', () => {
  const first = config(); const client = createFeishuReadClient(first)
  expect(client.sourceIdentity).toMatch(/^[a-f0-9]{64}$/)
  expect(createFeishuReadClient({ ...first, appToken: 'another_base' }).sourceIdentity).not.toBe(client.sourceIdentity)
  expect(createFeishuReadClient({ ...first, appSecret: 'rotated_secret' }).sourceIdentity).toBe(client.sourceIdentity)
})
