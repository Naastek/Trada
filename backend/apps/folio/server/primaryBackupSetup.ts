import { getCatalog } from './catalog.js'
import { createFeishuClient, FeishuError, FOLIO_KINDS, type ExternalField, type FeishuConfig, type FeishuFieldInput } from './feishuClient.js'

const metadata: FeishuFieldInput[] = [
  { field_name: 'Folio ID', type: 1 }, { field_name: 'Folio编号', type: 1 },
  { field_name: 'Folio版本', type: 2 }, { field_name: 'Folio状态', type: 1 },
]
const entityRoles: FeishuFieldInput = { field_name: '往来角色', type: 4, property: { options: [{ name: '客户' }, { name: '供应商' }] } }
const additions = (kind: string) => {
  if (kind === 'locations') return [{ field_name: '仓库编号', type: 1 }, { field_name: 'Folio状态', type: 1 }]
  return kind === 'entities' ? [...metadata, entityRoles] : metadata
}
const catalogTypes: Record<string, number[]> = { text: [1], number: [2], select: [3], multiSelect: [4], link: [18, 21], attachment: [17], date: [5] }

function assertUniqueFields(fields: ExternalField[]) {
  if (fields.some(field => !field.field_id || !field.field_name) || new Set(fields.map(field => field.field_id)).size !== fields.length || new Set(fields.map(field => field.field_name)).size !== fields.length) throw new FeishuError('飞书备份字段身份重复或不完整，请核对')
}

function assertCompatible(fields: ExternalField[], definitions: FeishuFieldInput[], allowMissing: boolean) {
  assertUniqueFields(fields)
  for (const definition of definitions) {
    const actual = fields.find(field => field.field_name === definition.field_name)
    if (!actual && allowMissing) continue
    if (!actual || actual.type !== definition.type || definition.property?.table_id && actual.property?.table_id !== definition.property.table_id) throw new FeishuError(`飞书备份字段“${definition.field_name}”类型或关联目标不一致，请核对`)
    if (definition.property?.options?.some(option => !actual.property?.options?.some(existing => existing.name === option.name))) throw new FeishuError(`飞书备份字段“${definition.field_name}”选项不完整，请核对`)
  }
}

/** Explicit cutover setup only: adds missing backup schema, never changes business
 * rows or existing field definitions. Caller persists the returned private config
 * before starting the backup worker. Reruns read remote state before creating. */
export async function preparePrimaryBackupSchema(input: FeishuConfig, fetcher: typeof fetch = fetch) {
  const config = structuredClone(input)
  const client = createFeishuClient(config, fetcher)
  const snapshots = new Map<string, ExternalField[]>()
  const createdFields: Array<{ tableId: string; fieldId: string; name: string }> = []
  const tables = await client.listTables()
  if (tables.some(table => !table.table_id || !table.name) || new Set(tables.map(table => table.table_id)).size !== tables.length) throw new FeishuError('飞书备份表清单不完整，请核对')
  // Read and validate every existing destination before any schema mutation.
  for (const kind of FOLIO_KINDS) {
    const tableId = config.tables[kind].tableId
    if (!tables.some(table => table.table_id === tableId)) throw new FeishuError('飞书资料表不存在，请核对配置')
    const fields = await client.listTableFields(tableId)
    assertCompatible(fields, additions(kind), true)
    for (const definition of getCatalog(kind).fields) {
      const field = fields.find(item => item.field_name === definition.name)
      if (!field && ((kind === 'entities' && definition.name === '往来角色') || (kind === 'locations' && definition.name === '所在地区'))) continue
      if (!field || !catalogTypes[definition.type].includes(field.type) || definition.type === 'link' && field.property?.table_id !== config.tables[definition.target as keyof FeishuConfig['tables']]?.tableId) throw new FeishuError(`飞书资料字段“${definition.name}”与现有目录不一致，请先核对`)
    }
    snapshots.set(tableId, fields)
  }
  async function ensureFields(tableId: string, definitions: FeishuFieldInput[]) {
    for (const definition of definitions) if (!snapshots.get(tableId)!.some(field => field.field_name === definition.field_name)) {
      const created = await client.createTableField(tableId, definition)
      createdFields.push({ tableId, fieldId: created.field_id, name: definition.field_name })
    }
    const fields = await client.listTableFields(tableId)
    assertCompatible(fields, definitions, false)
    return fields
  }
  for (const kind of FOLIO_KINDS) {
    const fields = await ensureFields(config.tables[kind].tableId, additions(kind))
    for (const definition of additions(kind)) config.tables[kind].fields[definition.field_name] = fields.find(field => field.field_name === definition.field_name)!.field_id
  }
  return { configuration: { tables: config.tables }, createdFields }
}
