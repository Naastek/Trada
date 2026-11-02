import { expect, it } from 'vitest'
import { getCatalog } from './catalog.js'
import { FOLIO_KINDS, type ExternalField, type FeishuConfig, type FeishuFieldInput } from './feishuClient.js'
import { preparePrimaryBackupSchema, PRIMARY_CONTACTS_BACKUP_TABLE } from './primaryBackupSetup.js'

function fixture() {
  const config: FeishuConfig = { appId: 'cli_synthetic', appSecret: 'synthetic-only-secret', appToken: 'synthetic_base', tables: Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { tableId: `tbl_${kind}`, codeFieldId: `fld_${kind}_original`, fields: {} }])) as FeishuConfig['tables'] }
  const tables = FOLIO_KINDS.map(kind => ({ table_id: `tbl_${kind}`, name: kind as string }))
  const definitions = new Map<string, ExternalField[]>()
  const types: Record<string, number> = { text: 1, number: 2, select: 3, multiSelect: 4, link: 18, attachment: 17, date: 5 }
  let nextField = 0
  const field = (input: FeishuFieldInput): ExternalField => ({ ...structuredClone(input), field_id: `fld_generated_${++nextField}` })
  for (const kind of FOLIO_KINDS) definitions.set(`tbl_${kind}`, getCatalog(kind).fields.map(item => field({ field_name: item.name, type: types[item.type], ...(item.type === 'link' ? { property: { table_id: `tbl_${item.target}`, multiple: !item.single } } : item.options ? { property: { options: item.options.map(name => ({ name })) } } : {}) })))
  const mutations: Array<{ path: string; body: Record<string, unknown> }> = []
  let loseCreate = false
  let occupied = false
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
      if (path.endsWith('/records')) {
        expect(url.searchParams.get('page_size')).toBe('1')
        return json({ items: occupied ? [{ record_id: 'rec_existing', fields: {} }] : [], has_more: false })
      }
      throw new Error(`Unexpected read: ${path}`)
    }
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    mutations.push({ path, body })
    if (path.endsWith('/tables')) {
      const table = body.table as { name: string; fields: FeishuFieldInput[] }
      const id = 'tbl_contacts_backup'
      tables.push({ table_id: id, name: table.name })
      definitions.set(id, table.fields.map(field))
      if (loseCreate) { loseCreate = false; throw new Error('lost table receipt') }
      return json({ table_id: id })
    }
    if (path.endsWith('/fields')) {
      const created = field(body as unknown as FeishuFieldInput)
      definitions.get(tableId!)!.push(created)
      return json({ field: created })
    }
    throw new Error(`Unexpected mutation: ${path}`)
  }
  return { config, tables, definitions, mutations, fetcher, loseNextCreate: () => { loseCreate = true }, occupyContactTable: () => { occupied = true } }
}

it('adds backup metadata and a linked contacts table, reads back exact IDs, and reruns without mutating existing fields or rows', async () => {
  const mock = fixture()
  const original = structuredClone(mock.config)
  const result = await preparePrimaryBackupSchema(mock.config, mock.fetcher)
  expect(result.createdContactTable).toBe(true)
  expect(result.configuration).not.toHaveProperty('appSecret')
  expect(result.createdFields).toHaveLength(27)
  expect(result.configuration.backupContacts).toMatchObject({ tableId: 'tbl_contacts_backup', fields: { 'Folio ID': expect.any(String), Folio编号: expect.any(String), Folio版本: expect.any(String), Folio状态: expect.any(String), 所属主体: expect.any(String), 姓名: expect.any(String), 联系电话: expect.any(String), 资料状态: expect.any(String) } })
  expect(mock.config).toEqual(original)
  for (const kind of FOLIO_KINDS) {
    expect(result.configuration.tables[kind].codeFieldId).toBe(original.tables[kind].codeFieldId)
    expect(result.configuration.tables[kind].fields.Folio版本).toEqual(expect.any(String))
  }
  expect(mock.definitions.get('tbl_contacts_backup')?.find(item => item.field_name === '所属主体')).toMatchObject({ type: 18, property: { table_id: 'tbl_entities', multiple: false } })
  expect(mock.definitions.get('tbl_contacts_backup')?.find(item => item.field_name === '资料状态')).toMatchObject({ type: 3, property: { options: [{ name: '使用中' }, { name: '停用' }] } })
  const count = mock.mutations.length
  const again = await preparePrimaryBackupSchema({ ...mock.config, ...result.configuration }, mock.fetcher)
  expect(again.configuration).toEqual(result.configuration)
  expect(again.createdFields).toEqual([])
  expect(again.createdContactTable).toBe(false)
  expect(mock.mutations).toHaveLength(count)
  expect(mock.mutations.every(write => !write.path.endsWith('/records'))).toBe(true)
})

it('rejects a conflicting existing metadata field before changing any destination', async () => {
  const mock = fixture()
  mock.definitions.get('tbl_locations')!.push({ field_id: 'fld_bad_version', field_name: 'Folio版本', type: 1 })
  await expect(preparePrimaryBackupSchema(mock.config, mock.fetcher)).rejects.toThrow('类型或关联目标不一致')
  expect(mock.mutations).toHaveLength(0)
})

it('recovers a lost table-create receipt by the unique empty dedicated table and rejects an incorrect entity link', async () => {
  const mock = fixture()
  mock.loseNextCreate()
  await expect(preparePrimaryBackupSchema(mock.config, mock.fetcher)).rejects.toMatchObject({ uncertain: true })
  const result = await preparePrimaryBackupSchema(mock.config, mock.fetcher)
  expect(result.createdContactTable).toBe(false)
  expect(mock.tables.filter(table => table.name === PRIMARY_CONTACTS_BACKUP_TABLE)).toHaveLength(1)
  const before = mock.mutations.length
  mock.definitions.get('tbl_contacts_backup')!.find(item => item.field_name === '所属主体')!.property!.table_id = 'tbl_wrong_entity'
  await expect(preparePrimaryBackupSchema({ ...mock.config, ...result.configuration }, mock.fetcher)).rejects.toThrow('类型或关联目标不一致')
  expect(mock.mutations).toHaveLength(before)
})

it('does not adopt an unconfigured contact table that already contains records', async () => {
  const mock = fixture()
  mock.tables.push({ table_id: 'tbl_contacts_existing', name: PRIMARY_CONTACTS_BACKUP_TABLE })
  mock.occupyContactTable()
  await expect(preparePrimaryBackupSchema(mock.config, mock.fetcher)).rejects.toThrow('已有记录')
  expect(mock.mutations).toHaveLength(0)
})

it('adds the missing entity relationship tags field with both options and leaves business rows untouched', async () => {
  const mock = fixture()
  mock.definitions.set('tbl_entities', mock.definitions.get('tbl_entities')!.filter(field => field.field_name !== '往来角色'))
  const result = await preparePrimaryBackupSchema(mock.config, mock.fetcher)
  expect(mock.definitions.get('tbl_entities')!.find(field => field.field_name === '往来角色')).toMatchObject({ type: 4, property: { options: [{ name: '客户' }, { name: '供应商' }] } })
  expect(result.configuration.tables.entities.fields['往来角色']).toEqual(expect.any(String))
  expect(result.createdFields).toHaveLength(28)
  expect(mock.mutations.every(write => !write.path.endsWith('/records'))).toBe(true)
})
