/** Offline acceptance: injected synthetic SDK responses only; no env, DB or network. */
import assert from 'node:assert/strict'
import { getCatalog } from '../server/catalog.js'
import { FOLIO_KINDS, type FeishuConfig } from '../server/feishuClient.js'
import { createFeishuReadClient, createFeishuReadTransport } from '../server/feishuReadClient.js'
import { collectReadSnapshot } from '../server/feishuSnapshot.js'

const config: FeishuConfig = {
  appId: 'cli_synthetic', appSecret: 'synthetic_secret', appToken: 'synthetic_base',
  tables: Object.fromEntries(FOLIO_KINDS.map((kind) => [kind, {
    tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_code`,
    fields: Object.fromEntries(getCatalog(kind).fields.map((field, index) => [field.name, `fld_${kind}_${index}`])),
  }])) as FeishuConfig['tables'],
}
const requests: Array<{ path: string; method: string }> = []
const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { 'content-type': 'application/json' } })
const syntheticFetch: typeof fetch = async (input, init = {}) => {
  const url = new URL(String(input)); const method = init.method ?? 'GET'
  requests.push({ path: url.pathname, method })
  if (url.pathname.endsWith('/tenant_access_token/internal')) return json({ code: 0, tenant_access_token: 'synthetic_token', expire: 7200 })
  const kind = FOLIO_KINDS.find((key) => url.pathname.includes(`/tables/${config.tables[key].tableId}/`))
  assert.ok(kind, 'Only configured synthetic tables may be read')
  if (url.pathname.endsWith('/fields')) return json({ code: 0, data: { has_more: false, items: [
    ...getCatalog(kind).fields.map((field) => ({ field_id: config.tables[kind].fields[field.name], field_name: field.name, type: ({ text: 1, number: 2, select: 3, multiSelect: 4, date: 5, link: 18, attachment: 17 } as const)[field.type] })),
    { field_id: config.tables[kind].codeFieldId, field_name: '编号', type: 1005 },
  ] } })
  assert.ok(url.pathname.endsWith('/records'))
  const second = url.searchParams.get('page_token') === 'second'
  return json({ code: 0, data: { items: [{ record_id: `rec_${kind}_${second ? 2 : 1}`, fields: {} }], has_more: !second, ...(!second ? { page_token: 'second' } : {}) } })
}
const client = createFeishuReadClient(config, syntheticFetch)
const snapshot = await collectReadSnapshot(client)
assert.equal(snapshot.status, 'unpublished')
assert.equal(Object.keys(snapshot.tables).length, 5)
assert.ok(FOLIO_KINDS.every((kind) => snapshot.tables[kind].records.length === 2))
assert.equal(requests.length, 16)
assert.equal(requests[0].method, 'POST')
assert.ok(requests.slice(1).every((request) => request.method === 'GET'))
assert.ok(Object.isFrozen(client))
assert.equal('createRecord' in client, false)
assert.equal('config' in client, false)
const guarded = createFeishuReadTransport(config, syntheticFetch)
await assert.rejects(guarded('https://open.feishu.cn/open-apis/bitable/v1/apps/synthetic_base/tables/tbl_groups/records', { method: 'POST', body: '{}' }))
assert.equal(requests.length, 16, 'Rejected write must not reach the injected transport')
console.log('Folio read acceptance passed: 5 tables, 10 synthetic records, 15 GETs + 1 authentication POST; unpublished, no DB/network writes.')
