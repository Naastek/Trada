import { isDeepStrictEqual } from 'node:util'
import { getCatalog, isActiveRecordKind, normalizeFields, type ActiveRecordKind, type AttachmentValue, type CatalogFields, type CatalogField, type RecordKind } from './catalog.js'
import { reconcileFields } from './domain/fieldReconciliation.js'
import { FeishuError, FOLIO_KINDS, type ExternalRecord, type FeishuClient } from './feishuClient.js'
import type { Repository, SyncRecord, SyncRun, SyncConflict, FolioRecord, SourceMapping } from './repository.js'
import { HttpError } from './httpError.js'
import type { ProjectionStatus, ProjectionSummary } from './projectionService.js'

const SYSTEM_ACTOR = 'system:feishu'
const same = (left: unknown, right: unknown) => isDeepStrictEqual(JSON.parse(JSON.stringify(left)), JSON.parse(JSON.stringify(right)))
const object = (value: unknown): Record<string, unknown> => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}

function textCell(value: unknown): unknown {
  if (Array.isArray(value)) {
    if (value.every((part) => typeof object(part).text === 'string')) return value.map((part) => object(part).text).join('')
    throw new FeishuError('飞书文本字段格式已变化')
  }
  return value
}
function skuComputedCell(record: ExternalRecord, name: string): unknown {
  let raw = record.fields[name] === undefined ? null : textCell(record.fields[name])
  if (name === '每包装净重' && typeof raw === 'string' && /^\d+(?:\.\d+)?$/.test(raw)) raw = Number(raw)
  return raw
}
function verifySkuComputedCells(record: ExternalRecord, fields: CatalogFields) {
  for (const name of ['规格名称', '每包装净重', '净重单位']) {
    if (!same(skuComputedCell(record, name), fields[name])) throw new FeishuError('飞书规格字段写回结果待核对', true)
  }
}

function externalLinks(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new FeishuError('飞书关联字段格式已变化')
  const ids: string[] = []
  for (const part of value) {
    if (typeof part === 'string') ids.push(part)
    else if (Array.isArray(object(part).record_ids)) {
      for (const id of object(part).record_ids as unknown[]) { if (typeof id !== 'string') throw new FeishuError('飞书关联编号无效'); ids.push(id) }
    } else if (typeof object(part).id === 'string') ids.push(object(part).id as string)
    else if (!Object.hasOwn(object(part), 'record_ids') && object(part).type === 'text' && Array.isArray(object(part).text_arr) && (object(part).text_arr as unknown[]).length === 0) continue
    else throw new FeishuError('飞书关联字段缺少记录编号')
  }
  return [...new Set(ids)].sort()
}

export function decodeExternalFields(kind: RecordKind, record: ExternalRecord, repository: Repository): CatalogFields {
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
  return normalizeFields(kind, fields)
}

function encodeValue(field: CatalogField, value: CatalogFields[string], repository: Repository): unknown {
  if (field.type === 'link') return (value as string[]).map((id) => {
    const target = repository.getSyncRecord(field.target!, id)
    if (!target.externalId) throw new FeishuError('请等待关联资料完成同步')
    return target.externalId
  })
  if (field.type === 'attachment') return (value as AttachmentValue[]).map((attachment) => ({ file_token: attachment.fileToken }))
  if (field.type === 'date' && value !== null) return Date.parse(`${value}T00:00:00+08:00`)
  return value
}
function encodeFields(kind: RecordKind, fields: CatalogFields, repository: Repository, only?: Set<string>) {
  const result: Record<string, unknown> = {}
  for (const field of getCatalog(kind).fields) if (!only || only.has(field.name)) result[field.name] = encodeValue(field, fields[field.name], repository)
  return result
}
function code(record: ExternalRecord): string | null {
  const value = textCell(record.fields['编号']); return typeof value === 'string' && value ? value : null
}

export interface UncertainCandidate { externalId: string; code: string | null; fields: CatalogFields }
function syncErrorMessage(error: unknown, fallback: string): string { return error instanceof FeishuError || error instanceof HttpError ? error.message : fallback }
export interface MissingRecord { record: FolioRecord; references: Array<{ id: string; kind: RecordKind; code: string | null; label: string }>; sourceMappings: SourceMapping[] }
export interface SyncServiceStatus { configured: boolean; running: boolean; lastRun: SyncRun | null; conflicts: SyncConflict[]; counts: Record<string, number>; projection?: ProjectionStatus; uncertainRecords: Array<{ record: FolioRecord; candidates: UncertainCandidate[] }>; missingRecords: MissingRecord[] }
export function createSyncService(repository: Repository, client: FeishuClient | null, projection?: { run(): Promise<ProjectionSummary>; status(): ProjectionStatus }) {
  let inFlight: Promise<SyncServiceStatus> | null = null
  const candidates = new Map<RecordKind, UncertainCandidate[]>()
  const counts = () => {
    const result: Record<string, number> = {}
    for (const record of repository.listRecords()) result[record.syncStatus] = (result[record.syncStatus] ?? 0) + 1
    return result
  }
  function status(): SyncServiceStatus {
    const sourceMappings = repository.listSourceMappings()
    return {
      configured: Boolean(client), running: Boolean(inFlight), lastRun: repository.listSyncRuns()[0] ?? null, conflicts: repository.listSyncConflicts(), counts: counts(), ...(projection ? { projection: projection.status() } : {}),
      uncertainRecords: repository.listRecords().filter((record) => record.syncStatus === 'uncertain').map((record) => ({ record, candidates: candidates.get(record.kind) ?? [] })),
      missingRecords: repository.listRecords().filter((record) => record.syncStatus === 'missing' && record.availability === 'available').map((record) => ({ record, references: repository.listReferences(record.id), sourceMappings: sourceMappings.filter((mapping) => mapping.recordId === record.id) })),
    }
  }
  function registerAttachments(fields: CatalogFields) {
    for (const value of Object.values(fields)) if (Array.isArray(value)) for (const entry of value) {
      if (entry && typeof entry === 'object' && 'fileToken' in entry && !repository.getAttachment(entry.fileToken)) repository.registerAttachment({ ...entry, ownerAuthUserId: SYSTEM_ACTOR, createdAt: new Date().toISOString() })
    }
  }
  async function reconcileRecord(kind: ActiveRecordKind, external: ExternalRecord) {
    if (!client) return
    const remote = decodeExternalFields(kind, external, repository)
    registerAttachments(remote)
    let local = repository.findRecordByExternalId(kind, external.record_id)
    if (!local) { repository.upsertSyncRecord({ kind, externalId: external.record_id, code: code(external), fields: remote, baseline: remote, actorAuthUserId: SYSTEM_ACTOR }); return }
    const localId = local.id
    if (repository.listSyncConflicts().some((conflict) => conflict.recordId === localId)) return
    const baseline = repository.getSyncBaseline(local.id)
    if (!baseline) throw new FeishuError('同步基线缺失，请先核对来源映射')
    if (kind === 'skus') {
      const packaging = ['每包装净含量', '计量单位', '包装单位', '每包装净重', '净重单位']
      const localChanged = packaging.some((name) => !same(local!.fields[name], baseline.fields[name]))
      const remoteChanged = packaging.some((name) => !same(remote[name], baseline.fields[name]))
      if (localChanged && remoteChanged && packaging.some((name) => !same(local!.fields[name], remote[name]))) {
        // Amounts and their units are one fact: never combine concurrent halves.
        for (const name of packaging) {
          local = repository.getSyncRecord(kind, local.id)
          repository.createSyncConflict({ recordId: local.id, fieldName: name, localValue: local.fields[name], externalValue: remote[name], baselineValue: baseline.fields[name], expectedRecordVersion: local.version })
        }
        return
      }
    }
    const allowedFields = getCatalog(kind).fields.filter((field) => !field.derived).map((field) => field.name)
    const maintained = (fields: CatalogFields) => Object.fromEntries(allowedFields.map((name) => [name, fields[name]]))
    const merged = reconcileFields({ base: maintained(baseline.fields), center: maintained(local.fields), external: maintained(remote), allowedFields, validateCandidate(candidate) { normalizeFields(kind, { ...candidate }); return true } })
    if (merged.status !== 'ready') {
      for (const decision of merged.decisions.filter((item) => item.outcome === 'conflict')) {
        local = repository.getSyncRecord(kind, local.id)
        repository.createSyncConflict({ recordId: local.id, fieldName: decision.field, localValue: decision.center.present ? decision.center.value : null, externalValue: decision.external.present ? decision.external.value : null, baselineValue: decision.base.present ? decision.base.value : null, expectedRecordVersion: local.version })
      }
      return
    }
    const candidate = normalizeFields(kind, { ...merged.candidate })
    const changed = new Set(getCatalog(kind).fields.filter((field) => !same(candidate[field.name], remote[field.name])).map((field) => field.name))
    if (kind === 'skus') {
      // Derived display and mass defaults must be written back even when remote
      // normalization has already computed the same logical value.
      for (const name of ['规格名称', '每包装净重', '净重单位']) {
        const raw = skuComputedCell(external, name)
        if (!same(candidate[name], raw)) changed.add(name)
      }
    }
    if (changed.size) {
      // The remote API has no record compare-and-swap. Re-read immediately before a minimal field patch.
      const latest = decodeExternalFields(kind, await client.getRecord(kind, external.record_id), repository)
      if (!same(latest, remote)) throw new FeishuError('飞书记录刚刚发生变化，已暂停本次写回')
      if (repository.getSyncRecord(kind, local.id).version !== local.version) throw new FeishuError('资料已被修改，下次同步将重新核对')
      await client.updateRecord(kind, external.record_id, encodeFields(kind, candidate, repository, changed))
      const rawReadback = await client.getRecord(kind, external.record_id)
      const readback = decodeExternalFields(kind, rawReadback, repository)
      if (kind === 'skus') verifySkuComputedCells(rawReadback, candidate)
      if (!same(candidate, readback)) throw new FeishuError('飞书写回结果与预期不同，已保留基线等待核对', true)
    }
    if (!same(local.fields, candidate) || local.code !== code(external)) repository.upsertSyncRecord({ kind, id: local.id, externalId: external.record_id, code: code(external), fields: candidate, baseline: candidate, expectedVersion: local.version, actorAuthUserId: SYSTEM_ACTOR })
    else {
      const current = repository.getSyncRecord(kind, local.id)
      if (current.version !== local.version) throw new FeishuError('资料已被修改，下次同步将重新核对')
      if (!same(baseline.fields, candidate)) repository.putSyncBaseline({ recordId: local.id, externalId: external.record_id, fields: candidate, expectedVersion: baseline.version })
      repository.markSyncStatus(local.id, { status: 'synced', expectedVersion: local.version })
    }
  }
  async function createExternal(local: SyncRecord) {
    if (!client || local.syncStatus === 'uncertain') return
    if (!isActiveRecordKind(local.kind)) throw new FeishuError('历史关系不再写入飞书')
    const encoded = encodeFields(local.kind, local.fields, repository)
    const pending = repository.markSyncStatus(local.id, { status: 'uncertain', error: '正在确认飞书新增结果', expectedVersion: local.version })
    let created = false
    try {
      const external = await client.createRecord(local.kind, encoded, local.id)
      created = true
      const readback = await client.getRecord(local.kind, external.record_id)
      const fields = decodeExternalFields(local.kind, readback, repository)
      if (local.kind === 'skus') verifySkuComputedCells(readback, local.fields)
      if (!same(fields, local.fields)) throw new FeishuError('新增记录读回不一致，请核对飞书记录', true)
      repository.upsertSyncRecord({ id: local.id, kind: local.kind, externalId: external.record_id, code: code(readback), fields: local.fields, baseline: local.fields, expectedVersion: pending.version, actorAuthUserId: SYSTEM_ACTOR })
    } catch (error) {
      if (!created && !(error instanceof FeishuError && error.uncertain)) repository.markSyncStatus(local.id, { status: 'error', error: syncErrorMessage(error, '飞书新增失败，请重试'), expectedVersion: pending.version })
      throw error
    }
  }
  async function execute(actorAuthUserId: string) {
    if (!client) throw new FeishuError('飞书尚未配置')
    const job = repository.beginSyncRun(actorAuthUserId)
    try {
      const snapshots = new Map<RecordKind, ExternalRecord[]>()
      // A partial page/schema failure must never turn unseen records into deletions.
      for (const kind of FOLIO_KINDS) {
        const fields = await client.listFields(kind)
        for (const field of getCatalog(kind).fields) {
          const configuredId = client.config.tables[kind].fields[field.name]
          const live = fields.find((item) => item.field_id === configuredId)
          const types: Record<CatalogField['type'], number[]> = { text: [1], number: [2], select: [3], multiSelect: [4], date: [5], link: [18, 21], attachment: [17] }
          if (!live || live.field_name !== field.name || !types[field.type].includes(live.type)) throw new FeishuError(`${getCatalog(kind).label}的字段配置已变化，请核对后重试`)
        }
        const numbered = fields.find((item) => item.field_id === client.config.tables[kind].codeFieldId)
        if (!numbered || numbered.type !== 1005 || numbered.field_name !== '编号') throw new FeishuError('飞书自动编号字段配置已变化')
        const records = await client.listRecords(kind)
        if (records.some((record) => !record.record_id || !record.fields) || new Set(records.map((record) => record.record_id)).size !== records.length) throw new FeishuError('飞书记录分页存在重复或缺失')
        snapshots.set(kind, records)
      }
      const failures: string[] = []
      for (const kind of FOLIO_KINDS) {
        const hasUncertain = repository.listRecords().some((record) => record.kind === kind && record.syncStatus === 'uncertain')
        candidates.set(kind, [])
        for (const record of snapshots.get(kind)!) {
          const before = repository.findRecordByExternalId(kind, record.record_id)
          if (!before && hasUncertain) {
            try { candidates.get(kind)!.push({ externalId: record.record_id, code: code(record), fields: decodeExternalFields(kind, record, repository) }) } catch { failures.push('待核对的新增记录存在无效字段') }
            continue
          }
          try { await reconcileRecord(kind, record) }
          catch (error) {
            const local = repository.findRecordByExternalId(kind, record.record_id)
            const message = syncErrorMessage(error, '资料同步失败，请重试')
            if (local && local.syncStatus !== 'conflict' && local.version === before?.version) repository.markSyncStatus(local.id, { status: 'error', error: message, expectedVersion: local.version })
            failures.push(`${getCatalog(kind).label}：${message}`)
          }
        }
        const externalIds = new Set(snapshots.get(kind)!.map((record) => record.record_id))
        for (const record of repository.listRecords().filter((item) => item.kind === kind)) {
          const local = repository.getSyncRecord(kind, record.id)
          if (local.externalId && !externalIds.has(local.externalId)) repository.markSyncStatus(local.id, { status: 'missing', error: '飞书来源已缺失，资料与引用继续保留' })
          else if (!local.externalId) {
            try { await createExternal(local) } catch (error) { failures.push(syncErrorMessage(error, '飞书新增失败，请重试')) }
          }
        }
      }
      if (projection) {
        const result = await projection.run()
        if (result.status === 'failed') failures.push('应用资料更新存在失败或冲突，请核对同步状态')
      }
      if (failures.length) throw new FeishuError([...new Set(failures)].slice(0, 5).join('；'))
      repository.finishSyncRun(job.id, { status: 'succeeded' })
    } catch (error) {
      repository.finishSyncRun(job.id, { status: 'failed', error: syncErrorMessage(error, '同步失败，请重试') })
    }
    return status()
  }
  return {
    status,
    async resolveUncertain(recordId: string, version: number, externalId: string, actorAuthUserId: string) {
      if (!client) throw new HttpError(503, '飞书尚未配置')
      if (inFlight) throw new HttpError(409, '同步正在运行，请完成后再核对')
      const record = repository.listRecords().find((item) => item.id === recordId)
      if (!record || !isActiveRecordKind(record.kind) || record.syncStatus !== 'uncertain' || record.version !== version) throw new HttpError(409, '待核对资料已变化，请刷新')
      const selected = candidates.get(record.kind)?.find((candidate) => candidate.externalId === externalId)
      if (!selected) throw new HttpError(409, '请先同步并选择待核对的飞书记录')
      if (repository.findRecordByExternalId(record.kind, externalId)) throw new HttpError(409, '所选飞书记录已关联其他资料')
      const external = await client.getRecord(record.kind, externalId)
      const fields = decodeExternalFields(record.kind, external, repository)
      if (!same(fields, selected.fields)) throw new HttpError(409, '所选飞书记录已变化，请重新同步后核对')
      registerAttachments(fields)
      repository.upsertSyncRecord({ id: record.id, kind: record.kind, externalId, code: code(external), fields, baseline: fields, expectedVersion: version, actorAuthUserId })
      candidates.set(record.kind, (candidates.get(record.kind) ?? []).filter((candidate) => candidate.externalId !== externalId))
      return status()
    },
    run(actorAuthUserId: string) {
      if (!inFlight) inFlight = execute(actorAuthUserId).finally(() => { inFlight = null })
      return inFlight.then(() => status())
    },
    start(intervalMs = 60_000) {
      if (!client) return () => {}
      const timer = setInterval(() => { void this.run(SYSTEM_ACTOR).catch(() => {}) }, Math.max(15_000, intervalMs)); timer.unref()
      return async () => { clearInterval(timer); await inFlight }
    },
    async uploadAttachment(input: { data: Buffer; name: string; type: string }) { if (!client) throw new FeishuError('飞书尚未配置，暂不能上传附件'); return client.uploadAttachment(input) },
    async downloadAttachment(fileToken: string) { if (!client) throw new FeishuError('飞书尚未配置，暂不能下载附件'); return client.downloadAttachment(fileToken) },
  }
}
