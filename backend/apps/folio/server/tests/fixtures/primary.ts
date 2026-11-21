import { randomUUID } from 'node:crypto'
import { catalogFor, normalizeFields } from '../../catalog.js'
import { FEISHU_AUTO_NUMBER_PREFIXES, FOLIO_KINDS, type AutoNumberKind, type FeishuConfig, type ExternalRecord } from '../../feishuClient.js'

/** Synthetic Feishu HTTP, shared by offline acceptance and transport regressions. */
export function primaryBackupFixture(unifiedProducts = false, productFormulas = false) {
  const tables = Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { tableId: `tbl_${kind}`, codeFieldId: 'fld_code', fields: Object.fromEntries(catalogFor(kind, unifiedProducts).fields.map((field, index) => [field.name, `fld_${String(index).padStart(3, '0')}`])) }])) as FeishuConfig['tables']
  const config: FeishuConfig = { appId: 'cli_synthetic', appSecret: 'synthetic-only-no-real-secret', appToken: 'synthetic_base', tables }
  const records = new Map<string, ExternalRecord[]>(FOLIO_KINDS.map(kind => [kind, []]))
  const operations: string[] = []
  let omitListing = false
  let fail = false
  let loseCreateResponse = false
  const numberOnlyKinds = new Set<string>()
  const unifiedStatusKinds = new Set<string>()
  let warehouseCodeColumns = ['Folio编号']
  let warehouseNameColumn = '仓库名称'
  let entityNameColumn = '全名'
  let productFullNameColumn = '关联名称'
  const native = new Map<string, { name: string; next: number; prefix: string }>()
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
      const definitions = catalogFor(kind, unifiedProducts).fields
      const types: Record<string, number> = { text: 1, number: 2, select: 3, multiSelect: 4, link: 18, attachment: 17, date: 5 }
      let fields = definitions.map((field, index) => ({ field_id: `fld_${String(index).padStart(3, '0')}`, field_name: field.name, type: types[field.type] }))
      if (kind === 'products' && productFormulas) {
        fields.find(field => field.field_name === '产品全名')!.field_name = productFullNameColumn
        fields.find(field => field.field_name === '规格名称')!.field_name = '原规格描述'
        fields.find(field => field.field_name === '计量单位')!.field_name = '净含量单位'
        fields = fields.filter(field => !['每包装净重', '净重单位'].includes(field.field_name))
        for (const field of fields) if (['原规格描述', productFullNameColumn].includes(field.field_name)) field.type = 20
      }
      if (kind === 'locations') fields.find(field => field.field_name === '仓库名称')!.field_name = warehouseNameColumn
      if (kind === 'entities') fields.find(field => field.field_name === '全名')!.field_name = entityNameColumn
      const codeColumns = kind === 'locations' ? warehouseCodeColumns : ['Folio编号']
      const identityColumns = kind === 'locations' || numberOnlyKinds.has(kind) ? [] : ['Folio ID', 'Folio版本']
      if (unifiedStatusKinds.has(kind)) fields = fields.map(field => field.field_name === '资料状态'
        ? { ...field, property: { options: [{ name: '使用中' }, { name: '停用' }] } } : field)
      const counter = native.get(kind)
      if (counter) fields.push({ field_id: 'fld_native', field_name: counter.name, type: 1005 })
      const metadata = [...identityColumns, ...codeColumns, ...(kind === 'locations' || unifiedStatusKinds.has(kind) ? [] : ['Folio状态'])]
        .filter(name => name !== counter?.name)
      return reply({ items: [...fields, ...metadata.map((name, index) => ({ field_id: `fld_meta${index}`, field_name: name, type: name === 'Folio版本' ? 2 : 1 }))], has_more: false })
    }
    if (method === 'GET' && id && !rows.some(row => row.record_id === id)) return new Response(JSON.stringify({ code: 1254043 }), { status: 400 })
    if (method === 'GET') return id ? reply({ record: rows.find(row => row.record_id === id) }) : reply({ items: omitListing ? [] : rows, has_more: false })
    const fields = JSON.parse(String(init.body)).fields as Record<string, unknown>
    if (unifiedStatusKinds.has(kind) && Object.hasOwn(fields, 'Folio状态')) {
      return new Response(JSON.stringify({ code: 1254044 }), { status: 400 })
    }
    if (numberOnlyKinds.has(kind) && ['Folio ID', 'Folio版本'].some(name => Object.hasOwn(fields, name))) {
      return new Response(JSON.stringify({ code: 1254044 }), { status: 400 })
    }
    if (kind === 'locations' && ['Folio编号', '仓库编号', '地点编号'].some(name => Object.hasOwn(fields, name) && !warehouseCodeColumns.includes(name))) {
      return new Response(JSON.stringify({ code: 1254044 }), { status: 400 })
    }
    const record = method === 'PUT' ? rows.find(row => row.record_id === id)! : { record_id: `rec_${randomUUID()}`, fields: {} }
    const counter = native.get(kind)
    if (counter) {
      if (Object.hasOwn(fields, counter.name) || Object.hasOwn(fields, 'Folio编号') || Object.hasOwn(fields, '地点编号')) {
        return new Response(JSON.stringify({ code: 1254060 }), { status: 400 })
      }
      if (method === 'POST') record.fields[counter.name] = `${counter.prefix}-${String(counter.next++).padStart(6, '0')}`
    }
    if (kind === 'products' && productFormulas) {
      if (['产品全名', '关联名称', '规格名称', '原规格描述', '合同资料', '计量单位', '每包装净重', '净重单位'].some(name => Object.hasOwn(fields, name))) return new Response(JSON.stringify({ code: 1254060 }), { status: 400 })
      const calculated = normalizeFields('products', Object.fromEntries(catalogFor('products', true).fields.filter(field => !field.derived).map(field => [field.name, fields[field.name === '计量单位' ? '净含量单位' : field.name]])), true)
      record.fields['原规格描述'] = { type: 1, value: [{ text: calculated['规格名称'] }] }
      record.fields[productFullNameColumn] = { type: 1, value: [{ text: calculated['产品全名'] }] }
    }
    record.fields = { ...record.fields, ...fields }
    if (method === 'POST') rows.push(record)
    onWrite?.(); onWrite = undefined
    if (method === 'POST' && loseCreateResponse) { loseCreateResponse = false; throw new Error('synthetic lost receipt') }
    return reply({ record })
  }
  function useAutoNumbers(kind: AutoNumberKind, next: number, approvedChanges: Record<string, string> = {}) {
    const name = { groups: '集团自动编号', entities: '主体自动编号', products: '产品自动编号', locations: '地点自动编号' }[kind]
    native.set(kind, { name, next, prefix: FEISHU_AUTO_NUMBER_PREFIXES[kind] })
    config.tables[kind].autoNumber = { fieldId: 'fld_native', approvedChanges }
    return name
  }
  function renameNativeNumber(kind: AutoNumberKind, name: string) {
    const counter = native.get(kind)!
    for (const row of records.get(kind)!) {
      row.fields[name] = row.fields[counter.name]
      delete row.fields[counter.name]
    }
    counter.name = name
  }
  return { config, records, operations, fetcher, useAutoNumbers, renameNativeNumber, useNumberOnly(kind: string) { numberOnlyKinds.add(kind) }, useUnifiedStatus(kind: string) { unifiedStatusKinds.add(kind) }, setWarehouseCodeColumns(columns: string[]) { warehouseCodeColumns = columns }, setWarehouseNameColumn(name: string) { warehouseNameColumn = name }, setEntityNameColumn(name: string) { entityNameColumn = name }, setProductFullNameColumn(name: string) { productFullNameColumn = name }, omitListings(value: boolean) { omitListing = value }, offline(value: boolean) { fail = value }, loseNextCreate() { loseCreateResponse = true }, duringNextWrite(action: () => void) { onWrite = action } }
}
