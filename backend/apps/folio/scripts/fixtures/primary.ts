import { randomUUID } from 'node:crypto'
import { getCatalog } from '../../server/catalog.js'
import { FOLIO_KINDS, type FeishuConfig, type ExternalRecord } from '../../server/feishuClient.js'

/** Synthetic Feishu HTTP, shared by offline acceptance and transport regressions. */
export function primaryBackupFixture() {
  const tables = Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { tableId: `tbl_${kind}`, codeFieldId: 'fld_code', fields: Object.fromEntries(getCatalog(kind).fields.map((field, index) => [field.name, `fld_${index}`])) }])) as FeishuConfig['tables']
  const config: FeishuConfig = { appId: 'cli_synthetic', appSecret: 'synthetic-only-no-real-secret', appToken: 'synthetic_base', tables, backupContacts: { tableId: 'tbl_contacts', codeFieldId: 'fld_code', fields: {} } }
  const records = new Map<string, ExternalRecord[]>([...FOLIO_KINDS, 'contacts'].map(kind => [kind, []]))
  const operations: string[] = []
  let omitListing = false
  let fail = false
  let loseCreateResponse = false
  let onWrite: (() => void) | undefined
  const reply = (data: unknown) => new Response(JSON.stringify({ code: 0, data }), { status: 200, headers: { 'content-type': 'application/json' } })
  const fetcher: typeof fetch = async (input, init = {}) => {
    const url = new URL(String(input))
    const method = init.method ?? 'GET'
    operations.push(`${method} ${url.pathname}`)
    if (fail) throw new Error('synthetic network offline')
    if (url.pathname.endsWith('tenant_access_token/internal')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'synthetic-token', expire: 7200 }))
    if (url.pathname.endsWith('medias/upload_all')) return reply({ file_token: `remote_${randomUUID()}` })
    const match = url.pathname.match(/\/tables\/tbl_(\w+)\/(fields|records)(?:\/([^/]+))?$/)
    if (!match) throw new Error('Unexpected synthetic endpoint')
    const [, kind, resource, id] = match
    const rows = records.get(kind)!
    if (resource === 'fields') {
      const definitions = kind === 'contacts' ? [{ name: '所属主体', type: 'link' }, { name: '姓名', type: 'text' }, { name: '联系电话', type: 'text' }, { name: '资料状态', type: 'select' }] : getCatalog(kind).fields
      const types: Record<string, number> = { text: 1, number: 2, select: 3, multiSelect: 4, link: 18, attachment: 17, date: 5 }
      return reply({ items: [...definitions.map((field, index) => ({ field_id: `fld_${index}`, field_name: field.name, type: types[field.type] })), ...['Folio ID', 'Folio编号', 'Folio版本', 'Folio状态'].map((name, index) => ({ field_id: `fld_meta${index}`, field_name: name, type: name === 'Folio版本' ? 2 : 1 }))], has_more: false })
    }
    if (method === 'GET' && id && !rows.some(row => row.record_id === id)) return new Response(JSON.stringify({ code: 1254043 }), { status: 400 })
    if (method === 'GET') return id ? reply({ record: rows.find(row => row.record_id === id) }) : reply({ items: omitListing ? [] : rows, has_more: false })
    const fields = JSON.parse(String(init.body)).fields as Record<string, unknown>
    const record = method === 'PUT' ? rows.find(row => row.record_id === id)! : { record_id: `rec_${randomUUID()}`, fields: {} }
    record.fields = { ...record.fields, ...fields }
    if (method === 'POST') rows.push(record)
    onWrite?.(); onWrite = undefined
    if (method === 'POST' && loseCreateResponse) { loseCreateResponse = false; throw new Error('synthetic lost receipt') }
    return reply({ record })
  }
  return { config, records, operations, fetcher, omitListings(value: boolean) { omitListing = value }, offline(value: boolean) { fail = value }, loseNextCreate() { loseCreateResponse = true }, duringNextWrite(action: () => void) { onWrite = action } }
}
