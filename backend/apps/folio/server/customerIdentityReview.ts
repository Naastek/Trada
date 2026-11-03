import type { DatabaseSync } from 'node:sqlite'
import type { Request, Response, NextFunction } from 'express'
import { isDeepStrictEqual } from 'node:util'
import type { Repository } from './repository.js'
import type { ProjectionConfig } from './projectionService.js'
import { HttpError } from './httpError.js'

export interface CustomerIdentityReview {
  sourceRecordId: string
  legacyGroupId: string
  folioRecordId: string
  recordVersion: number
  actorAuthUserId: string
  fields: { name: string; shortName: string }
}

export function ensureCustomerIdentityReviews(db: DatabaseSync) {
  db.exec(`create table if not exists folio_customer_identity_reviews (
    source_record_id text primary key, legacy_group_id text not null, entity_id text not null unique,
    entity_version integer not null, actor_auth_user_id text not null,
    previous_baseline_json text not null, previous_conflicts_json text not null, created_at text not null
  )`)
}

export function validateCustomerIdentityReview(repository: Repository, input: CustomerIdentityReview) {
  const target = repository.getRecord('entities', input.folioRecordId)
  const purposes: unknown = target.fields['主体用途']; const roles: unknown = target.fields['往来角色']
  if (target.version !== input.recordVersion || target.availability !== 'available' || target.fields['资料状态'] === '停用' || !Array.isArray(purposes) || !purposes.includes('往来主体') || !Array.isArray(roles) || !roles.includes('客户')) throw new HttpError(409, '公司资料已变化，请重新核对')
  if (target.fields['全名'] !== input.fields.name || (target.fields['简称'] ?? '') !== input.fields.shortName) throw new HttpError(409, '公司名称已变化，请重新核对')
  repository.getRecord('groups', input.legacyGroupId)
  return target
}

/** One local transaction changes future source identity and baseline; immutable revisions remain intact. */
export function completeCustomerIdentityReview(db: DatabaseSync, repository: Repository, input: CustomerIdentityReview, retireConflict: (field: string) => void) {
  db.exec('begin immediate')
  try {
    validateCustomerIdentityReview(repository, input)
    const previous = db.prepare('select * from folio_customer_identity_reviews where source_record_id=?').get(input.sourceRecordId)
    if (previous) {
      if (previous.legacy_group_id !== input.legacyGroupId || previous.entity_id !== input.folioRecordId) throw new HttpError(409, '此客户已核对为其他主体')
      db.exec('commit'); return
    }
    const mappings = db.prepare("select * from folio_source_mappings where source_system='formdesk' and source_table='customers' and source_record_id=?").all(input.sourceRecordId)
    if (mappings.length !== 1 || mappings[0].kind !== 'groups' || mappings[0].record_id !== input.legacyGroupId) throw new HttpError(409, '原集团关联已变化，请重新核对')
    if (db.prepare("select 1 from folio_source_mappings where source_system='formdesk' and source_table='customers' and record_id=? and source_record_id<>?").get(input.folioRecordId, input.sourceRecordId)) throw new HttpError(409, '所选公司已被其他客户使用')
    const baseline = db.prepare("select * from folio_projection_baselines where source_system='formdesk' and source_table='customers' and source_record_id=?").get(input.sourceRecordId)
    if (!baseline) throw new HttpError(409, '原集团资料尚未完成登记')
    const bindings = JSON.parse(String(baseline.bindings_json)) as Record<string, { recordId: string; fieldName: string }>
    if (!Object.keys(bindings).length || Object.entries(bindings).some(([name, binding]) => !['name', 'shortName'].includes(name) || binding.recordId !== input.legacyGroupId || binding.fieldName !== (name === 'name' ? '集团名称' : '简称'))) throw new HttpError(409, '原集团字段关联不一致')
    const conflicts = db.prepare("select * from folio_projection_conflicts where source_system='formdesk' and source_table='customers' and source_record_id=?").all(input.sourceRecordId)
    if (conflicts.some(row => !['name', 'shortName'].includes(String(row.field_name)))) throw new HttpError(409, '客户资料存在不支持的字段冲突')
    const timestamp = new Date().toISOString()
    db.prepare('insert into folio_customer_identity_reviews values(?,?,?,?,?,?,?,?)').run(input.sourceRecordId, input.legacyGroupId, input.folioRecordId, input.recordVersion, input.actorAuthUserId, JSON.stringify(baseline), JSON.stringify(conflicts), timestamp)
    for (const conflict of conflicts) retireConflict(String(conflict.field_name))
    db.prepare("update folio_source_mappings set kind='entities',record_id=?,external_id=? where source_system='formdesk' and source_table='customers' and source_record_id=? and kind='groups' and record_id=?").run(input.folioRecordId, repository.getSyncRecord('entities', input.folioRecordId).externalId, input.sourceRecordId, input.legacyGroupId)
    const fieldBindings = { name: { recordId: input.folioRecordId, fieldName: '全名' }, shortName: { recordId: input.folioRecordId, fieldName: '简称' } }
    db.prepare("update folio_projection_baselines set fields_json=?,bindings_json=?,version=version+1,updated_at=? where source_system='formdesk' and source_table='customers' and source_record_id=?").run(JSON.stringify(input.fields), JSON.stringify(fieldBindings), timestamp, input.sourceRecordId)
    db.exec('commit')
  } catch (error) { db.exec('rollback'); throw error }
}

export function customerIdentityReviewHandler(repository: Repository, complete: (input: CustomerIdentityReview) => void, config: ProjectionConfig | null, fetcher: typeof fetch) {
  return async (request: Request, response: Response, next: NextFunction) => {
    try {
      const body = request.body as CustomerIdentityReview
      if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['sourceRecordId', 'legacyGroupId', 'folioRecordId', 'recordVersion', 'actorAuthUserId', 'fields'].includes(key))) throw new HttpError(400, '主体核对请求无效')
      for (const key of ['sourceRecordId', 'legacyGroupId', 'folioRecordId', 'actorAuthUserId'] as const) if (typeof body[key] !== 'string' || !body[key].trim() || body[key].length > 200) throw new HttpError(400, '主体核对标识无效')
      if (!Number.isSafeInteger(body.recordVersion) || !body.fields || Object.keys(body.fields).sort().join(',') !== 'name,shortName' || typeof body.fields.name !== 'string' || typeof body.fields.shortName !== 'string') throw new HttpError(400, '主体核对字段无效')
      validateCustomerIdentityReview(repository, body)
      const target = config!.formdesk!
      const readback = await fetcher(`${target.baseUrl}/internal/folio/projections/customers/${encodeURIComponent(body.sourceRecordId)}`, { headers: { 'x-folio-service-token': target.token }, redirect: 'error', signal: AbortSignal.timeout(15000) })
      if (!readback.ok) throw new HttpError(409, '无法核对客户保存状态，请重试')
      const source = await readback.json() as { app?: string; collection?: string; sourceId?: string; fields?: unknown; registeredBinding?: { status?: string; folioRecordId?: string; legacyGroupId?: string; fieldRecords?: unknown } }
      const binding = source.registeredBinding
      if (source.app !== 'formdesk' || source.collection !== 'customers' || source.sourceId !== body.sourceRecordId || !isDeepStrictEqual(source.fields, body.fields) || !binding || !['pending', 'active'].includes(binding.status ?? '') || binding.folioRecordId !== body.folioRecordId || binding.legacyGroupId !== body.legacyGroupId || !isDeepStrictEqual(binding.fieldRecords, { name: body.folioRecordId, shortName: body.folioRecordId })) throw new HttpError(409, '客户核对内容已变化，请刷新后重试')
      complete(body)
      response.json({ registered: true, sourceRecordId: body.sourceRecordId, folioRecordId: body.folioRecordId, legacyGroupId: body.legacyGroupId })
    } catch (error) { next(error) }
  }
}
