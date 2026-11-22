import { getCatalog } from './catalog.js'
import type { FeishuConfig, FeishuKind, ExternalField } from './feishuClient.js'
import type { FeishuDeletionSnapshotField } from './feishuDeletionEvents.js'

export interface DeletionSnapshotConversion {
  /**
   * Non-Folio fields in the exact Bitable create/update representation. `null`
   * means the delete event did not carry a pre-delete field snapshot at all.
   */
  beforeFields: Record<string, unknown> | null
  /** A non-null reason requires an administrator to resolve the extra field data. */
  restoreBlockReason: string | null
}

// Feishu bitable: 19 is lookup and 20 is formula. Both are computed and cannot
// be restored by writing a historical cell value.
const READ_ONLY_TYPES = new Set([19, 20, 1001, 1002, 1003, 1004, 1005])
const BLOCKED_TYPES = new Set([11, 17, 18, 21, 22, 23])
const FIELD_TYPES = new Map<string, readonly number[]>([
  ['text', [1]], ['number', [2]], ['select', [3]], ['multiSelect', [4]], ['date', [5]], ['link', [18, 21]], ['attachment', [17]],
])
const MAX_VALUE_BYTES = 64 * 1024
const unsafeKey = (value: string) => value === '__proto__' || value === 'constructor' || value === 'prototype'

function fail(reason: string): DeletionSnapshotConversion { return { beforeFields: null, restoreBlockReason: reason } }
function fieldName(value: unknown) { return typeof value === 'string' ? value.trim() : '' }
function isPlainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function parseValue(value: string): unknown {
  if (Buffer.byteLength(value, 'utf8') > MAX_VALUE_BYTES) throw new Error('字段快照过大')
  return JSON.parse(value) as unknown
}
function asText(value: unknown) {
  if (typeof value === 'string') return value
  if (!Array.isArray(value)) throw new Error('文本值格式无效')
  return value.map((part) => {
    if (!isPlainObject(part) || part.type !== 'text' || typeof part.text !== 'string') throw new Error('富文本包含不支持的内容')
    return part.text
  }).join('')
}
function asNumber(value: unknown) { if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error('数字值格式无效'); return value }
function asSingleSelect(value: unknown) { if (typeof value !== 'string') throw new Error('单选值格式无效'); return value }
function asMultiSelect(value: unknown) { if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw new Error('多选值格式无效'); return value }
function asDate(value: unknown) { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('日期值格式无效'); return value }
function asCheckbox(value: unknown) { if (typeof value !== 'boolean') throw new Error('复选框值格式无效'); return value }
function asPhone(value: unknown) { if (typeof value !== 'string' || value.length > 256) throw new Error('电话值格式无效'); return value }
function asUrl(value: unknown) {
  if (!isPlainObject(value) || Object.keys(value).some((key) => key !== 'text' && key !== 'link') || typeof value.text !== 'string' || typeof value.link !== 'string' || !value.link || value.text.length > 2_000 || value.link.length > 4_000) throw new Error('超链接值格式无效')
  // Bitable v1 represents URL writes as { text, link }; do not coerce it to text.
  return { text: value.text, link: value.link }
}
function convert(type: number, value: unknown) {
  if (value === null) return null
  switch (type) {
    case 1: return asText(value)
    case 2: return asNumber(value)
    case 3: return asSingleSelect(value)
    case 4: return asMultiSelect(value)
    case 5: return asDate(value)
    case 7: return asCheckbox(value)
    case 13: return asPhone(value)
    case 15: return asUrl(value)
    default: throw new Error('字段类型不支持恢复')
  }
}
function expectedManagedFields(config: FeishuConfig, kind: FeishuKind) {
  const table = config.tables[kind]
  const expected = new Map<string, { name: string; types: readonly number[] }>()
  for (const field of getCatalog(kind).fields) {
    const fieldId = table.fields[field.name]
    if (!fieldId) return null
    const types = FIELD_TYPES.get(field.type)
    if (!types) return null
    expected.set(fieldId, { name: field.name, types })
  }
  expected.set(table.codeFieldId, { name: '编号', types: [1005] })
  if (Object.keys(table.fields).some((name) => !(kind === 'groups' && name === '集团类型') && !getCatalog(kind).fields.some((field) => field.name === name))) return null
  return expected
}

/**
 * Converts only verified Bitable pre-delete snapshots. Folio-owned field IDs
 * are intentionally excluded: the domain encoder owns their restore values.
 */
export function convertDeletionSnapshot(config: FeishuConfig, kind: FeishuKind, beforeValue: FeishuDeletionSnapshotField[] | null | undefined, liveFields: ExternalField[]): DeletionSnapshotConversion {
  if (!beforeValue) return { beforeFields: null, restoreBlockReason: null }
  const managed = expectedManagedFields(config, kind)
  if (!managed) return fail('Folio 字段映射配置与当前领域模型不一致，需人工核对')
  const byId = new Map<string, ExternalField>(); const names = new Set<string>()
  for (const live of liveFields) {
    const id = fieldName(live.field_id); const name = fieldName(live.field_name)
    if (!id || !name || unsafeKey(name) || byId.has(id) || names.has(name)) return fail('飞书字段映射存在重复或无效名称，需人工核对')
    byId.set(id, live); names.add(name)
  }
  for (const [id, expected] of managed) {
    const live = byId.get(id)
    if (!live || live.field_name !== expected.name || !expected.types.includes(live.type)) return fail('Folio 受管字段的名称或类型已变化，需人工核对')
  }
  const retiredGroupTypeId = kind === 'groups' ? config.tables.groups.fields['集团类型'] : undefined
  const retiredGroupType = retiredGroupTypeId ? byId.get(retiredGroupTypeId) : undefined
  if (retiredGroupTypeId && (managed.has(retiredGroupTypeId) || retiredGroupType && (retiredGroupType.field_name !== '集团类型' || retiredGroupType.type !== 3))) {
    return fail('飞书已退役字段的映射不一致，需人工核对')
  }
  const result: Record<string, unknown> = Object.create(null) as Record<string, unknown>
  for (const snapshot of beforeValue) {
    if (snapshot.fieldId === retiredGroupTypeId) continue
    const live = byId.get(snapshot.fieldId)
    if (!live) return fail('删除快照引用的飞书字段已不存在，需人工核对')
    if (managed.has(snapshot.fieldId) || READ_ONLY_TYPES.has(live.type)) continue
    if (BLOCKED_TYPES.has(live.type)) return fail(`额外字段“${live.field_name}”的类型不支持自动恢复，需人工核对`)
    try { result[live.field_name] = convert(live.type, parseValue(snapshot.fieldValue)) }
    catch { return fail(`额外字段“${live.field_name}”的删除前值无法按当前类型恢复，需人工核对`) }
  }
  return { beforeFields: result, restoreBlockReason: null }
}
