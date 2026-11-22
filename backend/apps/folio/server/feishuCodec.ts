import { getCatalog, normalizeFields, type CatalogFields, type RecordKind } from './catalog.js'
import { FeishuError, type ExternalRecord } from './feishuClient.js'
import type { Repository } from './repository.js'

const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

export function textCell(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.every((part) => typeof object(part).text === 'string')) return value.map((part) => object(part).text).join('')
    throw new FeishuError('飞书文本字段格式已变化')
  }
  return value
}
export function externalLinks(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new FeishuError('飞书关联字段格式已变化')
  const ids: string[] = []
  for (const part of value) {
    const cell = object(part)
    if (typeof part === 'string') ids.push(part)
    else if (Array.isArray(object(part).record_ids)) {
      for (const id of object(part).record_ids as unknown[]) { if (typeof id !== 'string') throw new FeishuError('飞书关联编号无效'); ids.push(id) }
    } else if (typeof object(part).id === 'string') ids.push(object(part).id as string)
    // Native empty links can include explicit null IDs and text. Only accept
    // this exact empty shape; missing IDs alongside display text remain unsafe.
    else if (cell.record_ids === null && cell.text === null && cell.type === 'text' && Array.isArray(cell.text_arr) && cell.text_arr.length === 0
      && typeof cell.table_id === 'string' && cell.table_id.trim().length > 0
      && Object.keys(cell).every((key) => ['record_ids', 'table_id', 'text', 'text_arr', 'type'].includes(key))) continue
    else if (!Object.hasOwn(object(part), 'record_ids') && object(part).type === 'text' && Array.isArray(object(part).text_arr) && (object(part).text_arr as unknown[]).length === 0) continue
    else throw new FeishuError('飞书关联字段缺少记录编号')
  }
  return [...new Set(ids)].sort()
}

export function decodeExternalFields(kind: RecordKind, record: ExternalRecord, repository: Pick<Repository, 'findRecordByExternalId'>): CatalogFields {
  const fields: Record<string, unknown> = {}
  for (const definition of getCatalog(kind).fields) {
    const value = record.fields[definition.name]
    if (definition.type === 'link') {
      fields[definition.name] = externalLinks(value).map((id) => {
        const target = repository.findRecordByExternalId(definition.target!, id)
        if (!target) throw new FeishuError('关联资料尚未同步，请先核对关联记录')
        return target.id
      }).sort()
    } else if (definition.type === 'attachment') {
      if (value !== undefined && value !== null && !Array.isArray(value)) throw new FeishuError('飞书附件字段格式已变化')
      fields[definition.name] = ((value ?? []) as unknown[]).map((item) => {
        const attachment = object(item)
        if (typeof attachment.file_token !== 'string' || typeof attachment.name !== 'string') throw new FeishuError('飞书附件信息不完整')
        return { fileToken: attachment.file_token, name: attachment.name, ...(typeof attachment.size === 'number' ? { size: attachment.size } : {}), ...(typeof attachment.type === 'string' ? { type: attachment.type } : {}) }
      }).sort((a, b) => a.fileToken.localeCompare(b.fileToken))
    } else if (definition.type === 'multiSelect') {
      if (value !== undefined && value !== null && !Array.isArray(value)) throw new FeishuError('飞书多选字段格式已变化')
      fields[definition.name] = [...(value ?? []) as string[]].sort()
    } else if (definition.type === 'number') {
      // Native Bitable responses may serialize a decimal cell as a string.
      if (value === undefined || value === null) fields[definition.name] = null
      else if (typeof value === 'number') fields[definition.name] = value
      else if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value)) fields[definition.name] = Number(value)
      else throw new FeishuError('飞书数值字段格式已变化')
    } else if (definition.type === 'date') {
      if (value === undefined || value === null) fields[definition.name] = null
      else if (typeof value === 'number' && Number.isFinite(value)) fields[definition.name] = new Date(value + 8 * 3600_000).toISOString().slice(0, 10)
      else throw new FeishuError('飞书日期字段格式已变化')
    } else fields[definition.name] = value === undefined ? null : textCell(value)
  }
  const normalized = normalizeFields(kind, fields, undefined, true)
  // Retain the absent-field shape of old entity snapshots; reading or replaying
  // history must not invent an empty tag field and create a new record version.
  if (kind === 'entities' && !Object.hasOwn(record.fields, '往来角色')) delete normalized['往来角色']
  return normalized
}
