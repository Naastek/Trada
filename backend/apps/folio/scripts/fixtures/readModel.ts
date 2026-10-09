/** Synthetic-only fixture: no environment files, real credentials, or network. */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { getCatalog } from '../../server/catalog.js'
import { FOLIO_KINDS, type ExternalField, type ExternalRecord, type FeishuConfig, type FeishuKind } from '../../server/feishuClient.js'
import { createFeishuReadClient } from '../../server/feishuReadClient.js'
import { createRepository } from '../../server/repository.js'

export function createReadModelFixture() {
  const environment = process.env.NODE_ENV ?? 'development'
  if (!['test', 'development'].includes(environment)) throw new Error('Synthetic read-model fixture requires test or development')
  const config: FeishuConfig = {
    appId: 'cli_read_model_qa', appSecret: 'synthetic_not_a_secret', appToken: 'synthetic_read_model',
    tables: Object.fromEntries(FOLIO_KINDS.map(kind => [kind, {
      tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_code`,
      fields: Object.fromEntries(getCatalog(kind).fields.map((field, index) => [field.name, `fld_${kind}_${index}`])),
    }])) as FeishuConfig['tables'],
  }
  const source: Record<FeishuKind, ExternalRecord[]> = {
    groups: [{ record_id: 'rec_group', fields: { 编号: 'QA-G01', 集团名称: 'QA 集团', 集团类型: '集团', 往来角色: ['客户'], 资料状态: '使用中' } }],
    entities: [{ record_id: 'rec_entity', fields: { 编号: 'QA-E01', 全名: 'QA 主体', 主体用途: ['往来主体'], 所属集团: ['rec_group'], 资料状态: '使用中' } }],
    products: [{ record_id: 'rec_product', fields: { 编号: 'QA-P01', 产品名称: 'QA 产品', 品牌: 'QA', 资料状态: '使用中' } }],
    skus: [{ record_id: 'rec_sku', fields: { 编号: 'QA-S01', 所属产品: ['rec_product'], 每包装净含量: 500, 计量单位: 'g', 包装单位: '袋', 资料状态: '使用中' } }],
    locations: [{ record_id: 'rec_location', fields: { 编号: 'QA-L01', 仓库名称: 'QA 仓库', 所属集团: ['rec_group'], 资料状态: '使用中' } }],
  }
  const fields = Object.fromEntries(FOLIO_KINDS.map(kind => [kind, [
    ...getCatalog(kind).fields.map(field => ({ field_id: config.tables[kind].fields[field.name]!, field_name: field.name, type: ({ text: 1, number: 2, select: 3, multiSelect: 4, date: 5, link: 18, attachment: 17 } as const)[field.type] })),
    { field_id: config.tables[kind].codeFieldId, field_name: '编号', type: 1005 },
  ]])) as Record<FeishuKind, ExternalField[]>
  const requests: Array<{ path: string; method: string }> = []
  const faults: { kind?: FeishuKind; status?: number } = {}
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input)); const method = init.method ?? 'GET'
    assert.equal(url.origin, 'https://open.feishu.cn')
    requests.push({ path: url.pathname, method })
    if (url.pathname === '/open-apis/auth/v3/tenant_access_token/internal') {
      assert.equal(method, 'POST')
      return json({ code: 0, tenant_access_token: 'synthetic_read_model_token', expire: 7200 })
    }
    assert.equal(method, 'GET', 'Synthetic Feishu business transport must remain read-only')
    const kind = FOLIO_KINDS.find(key => url.pathname.includes(`/tables/${config.tables[key].tableId}/`))
    assert.ok(kind, 'Only configured synthetic tables may be read')
    if (faults.kind === kind) return json({ code: 99991663, msg: 'synthetic collection failure' }, faults.status ?? 503)
    if (url.pathname.endsWith('/fields')) return json({ code: 0, data: { has_more: false, items: fields[kind] } })
    if (url.pathname.endsWith('/records')) return json({ code: 0, data: { has_more: false, items: source[kind] } })
    const id = decodeURIComponent(url.pathname.split('/').at(-1)!)
    const record = source[kind].find(row => row.record_id === id)
    return record ? json({ code: 0, data: { record } }) : json({ code: 1254043, msg: 'RecordNotFound' })
  }
  const directory = mkdtempSync(join(tmpdir(), 'trada-read-model-qa-'))
  const path = join(directory, 'folio.sqlite')
  try {
    const repository = createRepository(path, { readModel: 'isolated' })
    const client = createFeishuReadClient(config, fetcher)
    let closed = false
    return { config, fetcher, source, fields, faults, requests, client, repository, path, directory, close() {
      if (closed) return
      closed = true
      try { repository.close() } finally { rmSync(directory, { recursive: true, force: true }) }
    } }
  } catch (error) { rmSync(directory, { recursive: true, force: true }); throw error }
}
export type ReadModelFixture = ReturnType<typeof createReadModelFixture>

/** Minimal consumer adapter with compare-and-swap and failure injection. */
export function createSyntheticProjectionConsumer(baseUrl = 'http://127.0.0.1:19999') {
  const config = { formdesk: { baseUrl, token: 'synthetic_read_model_consumer' } }
  const state = { fields: { name: 'QA 集团', shortName: '业务简称不受管' } as Record<string, string | null>, availability: 'available', failRead: false, failWrite: false, loseNextReceipt: false, raceNextWrite: null as string | null }
  const requests: Array<{ method: string; path: string; body: Record<string, unknown> | null }> = []
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input)); const method = init.method ?? 'GET'
    assert.equal(url.origin, new URL(baseUrl).origin, 'Only the synthetic consumer is allowed')
    assert.ok(url.pathname === '/internal/folio/projections/customers/qa-customer' || url.pathname === '/internal/folio/projections/customers/qa-customer/availability')
    assert.equal(new Headers(init.headers).get('x-folio-service-token'), config.formdesk.token)
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : null
    requests.push({ method, path: url.pathname, body })
    const receipt = () => ({ app: 'formdesk', collection: 'customers', sourceId: 'qa-customer', fields: { ...state.fields } })
    if (method === 'GET') return state.failRead ? json({ message: 'synthetic read failure' }, 503) : json(receipt())
    assert.equal(method, 'PUT')
    if (state.failWrite) return json({ message: 'synthetic write failure' }, 503)
    if (url.pathname.endsWith('/availability')) {
      assert.ok(body?.availability === 'archived' || body?.availability === 'available')
      state.availability = body.availability
      return json({ app: 'formdesk', collection: 'customers', sourceId: 'qa-customer', availability: state.availability })
    }
    if (state.raceNextWrite !== null) { state.fields.name = state.raceNextWrite; state.raceNextWrite = null }
    const expected = body?.expected as Record<string, unknown>
    const next = body?.fields as Record<string, string | null>
    if (Object.entries(expected).some(([key, value]) => state.fields[key] !== value)) return json({ message: 'synthetic CAS mismatch' }, 409)
    Object.assign(state.fields, next)
    if (state.loseNextReceipt) { state.loseNextReceipt = false; throw new Error('synthetic lost receipt after commit') }
    return json(receipt())
  }
  return { config, state, requests, fetcher }
}
