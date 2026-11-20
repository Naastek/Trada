import { expect, it } from 'vitest'
import { getCatalog } from './catalog.js'
import { FOLIO_KINDS, type ExternalField, type FeishuConfig, type FeishuFieldInput } from './feishuClient.js'
import { preparePrimaryBackupSchema } from './primaryBackupSetup.js'

function fixture() {
  const config: FeishuConfig = { appId: 'cli_synthetic', appSecret: 'synthetic-only-secret', appToken: 'synthetic_base', tables: Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_original`, fields: {} }])) as FeishuConfig['tables'] }
  const tables = FOLIO_KINDS.map(kind => ({ table_id: `tbl_${kind}`, name: kind as string }))
  const definitions = new Map<string, ExternalField[]>()
  const types: Record<string, number> = { text: 1, number: 2, select: 3, multiSelect: 4, link: 18, attachment: 17, date: 5 }
  let nextField = 0
  const field = (input: FeishuFieldInput): ExternalField => ({ ...structuredClone(input), field_id: `fld_generated_${++nextField}` })
  for (const kind of FOLIO_KINDS) definitions.set(`tbl_${kind}`, getCatalog(kind).fields.map(item => field({ field_name: item.name, type: types[item.type], ...(item.type === 'link' ? { property: { table_id: `tbl_${item.target}`, multiple: !item.single } } : item.options ? { property: { options: item.options.map(name => ({ name })) } } : {}) })))
  const mutations: Array<{ path: string; body: Record<string, unknown> }> = []
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input)); const path = url.pathname
    const json = (data: unknown) => Response.json({ code: 0, data })
    if (path.endsWith('/tenant_access_token/internal')) return Response.json({ code: 0, tenant_access_token: 'synthetic-token', expire: 7200 })
    expect(url.origin).toBe('https://open.feishu.cn')
    const tableId = path.match(/\/tables\/(tbl[^/]+)/)?.[1]
    if (!init?.method || init.method === 'GET') {
      if (path.endsWith('/tables')) {
        expect(url.searchParams.get('page_size')).toBe('100')
        return json({ items: tables, has_more: false })
      }
      if (path.endsWith('/fields')) return json({ items: definitions.get(tableId!), has_more: false })
      throw new Error(`Unexpected read: ${path}`)
    }
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    mutations.push({ path, body })
    if (path.endsWith('/fields')) {
      const created = field(body as unknown as FeishuFieldInput)
      definitions.get(tableId!)!.push(created)
      return json({ field: created })
    }
    throw new Error(`Unexpected mutation: ${path}`)
  }
  return { config, tables, definitions, mutations, fetcher }
}

it('adds backup metadata to existing catalog tables, reads back exact IDs, and reruns without mutating existing fields or rows', async () => {
  const mock = fixture()
  const original = structuredClone(mock.config)
  const result = await preparePrimaryBackupSchema(mock.config, mock.fetcher)
  expect(result.configuration).not.toHaveProperty('appSecret')
  expect(result.createdFields).toHaveLength(18)
  expect(mock.config).toEqual(original)
  for (const kind of FOLIO_KINDS) {
    expect(result.configuration.tables[kind].codeFieldId).toBe(original.tables[kind].codeFieldId)
    if (kind === 'locations') {
      expect(result.configuration.tables[kind].fields['仓库编号']).toEqual(expect.any(String))
      expect(result.configuration.tables[kind].fields).not.toHaveProperty('Folio ID')
      expect(result.configuration.tables[kind].fields).not.toHaveProperty('Folio版本')
    } else expect(result.configuration.tables[kind].fields.Folio版本).toEqual(expect.any(String))
  }
  const count = mock.mutations.length
  const again = await preparePrimaryBackupSchema({ ...mock.config, ...result.configuration }, mock.fetcher)
  expect(again.configuration).toEqual(result.configuration)
  expect(again.createdFields).toEqual([])
  expect(mock.mutations).toHaveLength(count)
  expect(mock.mutations.every(write => write.path.endsWith('/fields'))).toBe(true)
})

it('rejects a conflicting existing metadata field before changing any destination', async () => {
  const mock = fixture()
  mock.definitions.get('tbl_locations')!.push({ field_id: 'fld_bad_version', field_name: '仓库编号', type: 2 })
  await expect(preparePrimaryBackupSchema(mock.config, mock.fetcher)).rejects.toThrow('类型或关联目标不一致')
  expect(mock.mutations).toHaveLength(0)
})

it('adds the missing entity relationship tags field with both options and leaves business rows untouched', async () => {
  const mock = fixture()
  mock.definitions.set('tbl_entities', mock.definitions.get('tbl_entities')!.filter(field => field.field_name !== '往来角色'))
  const result = await preparePrimaryBackupSchema(mock.config, mock.fetcher)
  expect(mock.definitions.get('tbl_entities')!.find(field => field.field_name === '往来角色')).toMatchObject({ type: 4, property: { options: [{ name: '客户' }, { name: '供应商' }] } })
  expect(result.configuration.tables.entities.fields['往来角色']).toEqual(expect.any(String))
  expect(result.createdFields).toHaveLength(19)
  expect(mock.mutations.every(write => write.path.endsWith('/fields'))).toBe(true)
})
