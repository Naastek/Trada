import { getCatalog, type CatalogField } from './catalog.js'
import { FeishuError, FOLIO_KINDS, type ExternalField, type ExternalRecord, type FeishuKind, type FeishuTableConfig } from './feishuClient.js'
import type { FeishuReadClient } from './feishuReadClient.js'

/** Existing sync schema checks, shared without changing their acceptance rules. */
export function validateFeishuTableSchema(kind: FeishuKind, table: FeishuTableConfig, fields: ExternalField[]) {
  for (const field of getCatalog(kind).fields) {
    const configuredId = table.fields[field.name]
    const live = fields.find((item) => item.field_id === configuredId)
    // Old read-model snapshots may predate optional entity relationship tags.
    // Primary backups validate the new field independently and never omit it.
    if (kind === 'entities' && field.name === '往来角色' && !configuredId && !fields.some(item => item.field_name === field.name)) continue
    const types: Record<CatalogField['type'], number[]> = { text: [1], number: [2], select: [3], multiSelect: [4], date: [5], link: [18, 21], attachment: [17] }
    if (!live || live.field_name !== field.name || !types[field.type].includes(live.type)) throw new FeishuError(`${getCatalog(kind).label}的字段配置已变化，请核对后重试`)
  }
  const numbered = fields.find((item) => item.field_id === table.codeFieldId)
  if (!numbered || numbered.type !== 1005 || numbered.field_name !== '编号') throw new FeishuError('飞书自动编号字段配置已变化')
}

export interface FeishuReadSnapshot {
  readonly status: 'unpublished'
  readonly tables: Readonly<Record<FeishuKind, { readonly fields: readonly ExternalField[]; readonly records: readonly ExternalRecord[] }>>
}

/**
 * Collect complete listings in memory; no repository, reconciliation or projection.
 * This is a transport/schema snapshot, not an atomic point-in-time view or a
 * validated Folio-domain import. Missing records are never deletion evidence.
 */
export async function collectReadSnapshot(client: FeishuReadClient): Promise<FeishuReadSnapshot> {
  const tables = {} as Record<FeishuKind, { fields: ExternalField[]; records: ExternalRecord[] }>
  for (const kind of FOLIO_KINDS) {
    const fields = await client.listFields(kind)
    if (fields.some((field) => !field || typeof field.field_id !== 'string' || !field.field_id.trim()) || new Set(fields.map((field) => field.field_id)).size !== fields.length) {
      throw new FeishuError('飞书字段分页存在重复或缺失')
    }
    validateFeishuTableSchema(kind, client.tables[kind], fields)
    const records = await client.listRecords(kind)
    if (records.some((record) => !record || typeof record.record_id !== 'string' || !record.record_id.trim() || !record.fields || typeof record.fields !== 'object' || Array.isArray(record.fields)) || new Set(records.map((record) => record.record_id)).size !== records.length) {
      throw new FeishuError('飞书记录分页存在重复或缺失')
    }
    tables[kind] = { fields, records }
  }
  return { status: 'unpublished', tables }
}
