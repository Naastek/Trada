import { isDeepStrictEqual } from 'node:util'
import { getCatalog, isActiveRecordKind, type CatalogFields } from './catalog.js'
import { decodeExternalFields, textCell } from './feishuCodec.js'
import { FOLIO_KINDS, type ExternalField, type ExternalRecord, type FeishuKind } from './feishuClient.js'
import type { FeishuReadClient } from './feishuReadClient.js'
import { collectReadSnapshot, type FeishuReadSnapshot } from './feishuSnapshot.js'
import { assertReadModelPermit, type ReadModelStartupPermit } from './readModelPermit.js'
import { HttpError } from './httpError.js'
import type { ProjectionSummary } from './projectionService.js'
import type { Repository, SyncRecord } from './repository.js'

type Store = NonNullable<Repository['readModel']>
type Guard = Parameters<Store['reject']>[2][number]
type ProjectionAttempt = { status: 'not-configured' | 'succeeded' | 'failed'; summary?: ProjectionSummary; error?: string }
type MutableTables = Record<FeishuKind, { fields: ExternalField[]; records: ExternalRecord[] }>
const ACTOR = 'system:feishu-read'
const key = (kind: string, id: string) => `${kind}:${id}`
const emptySnapshot = (): FeishuReadSnapshot => ({ status: 'unpublished', tables: Object.fromEntries(FOLIO_KINDS.map(kind => [kind, { fields: [], records: [] }])) as unknown as MutableTables })
const message = (error: unknown) => error instanceof HttpError ? error.message : '只读采集未完成，保留上次有效资料'

/** Explicitly gated publication pipeline. Production requires independently verified startup authority. */
export function createReadModelService(repository: Repository, client: FeishuReadClient, options: {
  mode: 'isolated' | 'production'
  permit?: ReadModelStartupPermit
  sqlitePath?: string
  projection?: { runAfterChanges(): Promise<ProjectionSummary> }
}) {
  const store = repository.readModel
  if (!store) throw new Error('只读发布需要只读资料库')
  function assertAuthority() {
    if (options.mode === 'production') {
      if (!options.permit || !options.sqlitePath) throw new Error('只读生产运行缺少启动许可')
      assertReadModelPermit(options.permit, { sqlitePath: options.sqlitePath, sourceIdentity: client.sourceIdentity })
    } else if (options.mode !== 'isolated' || ['production', 'staging'].includes(process.env.NODE_ENV ?? '')) {
      throw new Error('隔离只读发布禁止在生产或预发运行')
    }
  }
  assertAuthority()
  let lastBatchId: string | null = null
  let lastProjection: ProjectionAttempt | null = null
  const sourceKey = client.sourceIdentity
  let inFlight: Promise<Awaited<ReturnType<typeof execute>>> | null = null

  async function project(): Promise<ProjectionAttempt> {
    assertAuthority()
    if (store!.storageStatus().blocked) throw new HttpError(507, store!.storageStatus().reason ?? '只读采集已暂停')
    if (!options.projection) return lastProjection = { status: 'not-configured' }
    try {
      const summary = await options.projection.runAfterChanges()
      return lastProjection = { status: summary.status === 'succeeded' ? 'succeeded' : 'failed', summary }
    } catch { return lastProjection = { status: 'failed', error: '应用投影待重试' } }
  }

  async function execute() {
    assertAuthority()
    // Reserve order BEFORE any awaits: a slower older collector may not publish
    // after a newer collector has staged, even through another repository handle.
    const batch = store!.stage(emptySnapshot(), sourceKey)
    lastBatchId = batch.id
    let guards: Guard[] = []
    try {
      const collected = await collectReadSnapshot(client)
      const tables = structuredClone(collected.tables) as MutableTables
      const existing = repository.listRecords().filter(record => isActiveRecordKind(record.kind))
        .map(record => repository.getSyncRecord(record.kind, record.id))
      if (existing.some(record => !record.externalId || ['pending', 'conflict', 'uncertain'].includes(record.syncStatus))) throw new HttpError(409, '存在未对账的本地资料，本批次未发布')
      const deleted = new Set<string>()
      for (const record of existing) {
        if (!record.externalId || !isActiveRecordKind(record.kind)) continue
        if (tables[record.kind].records.some(item => item.record_id === record.externalId)) continue
        // A successful complete list alone cannot prove deletion. SDK null is
        // restricted to Feishu's exact record-not-found code; auth failures throw.
        const readback = await client.getRecordIfExists(record.kind, record.externalId)
        if (readback === null) deleted.add(record.id)
        else {
          if (readback.record_id !== record.externalId) throw new HttpError(409, '缺失资料的读取身份不一致')
          tables[record.kind].records.push(readback)
        }
      }
      const snapshot: FeishuReadSnapshot = { status: 'unpublished', tables }
      assertAuthority()
      store!.setSnapshot(batch.id, snapshot)
      const priorByExternal = new Map(existing.filter(record => record.externalId).map(record => [key(record.kind, record.externalId!), record]))
      const raw = new Map<string, { kind: FeishuKind; record: ExternalRecord; id: string; prior?: SyncRecord }>()
      const externalIds = new Set<string>()
      for (const kind of FOLIO_KINDS) for (const record of tables[kind].records) {
        if (externalIds.has(record.record_id)) throw new HttpError(409, '采集存在重复的外部身份')
        externalIds.add(record.record_id)
        const prior = priorByExternal.get(key(kind, record.record_id))
        raw.set(key(kind, record.record_id), { kind, record, prior, id: prior?.id ?? `candidate:${kind}:${record.record_id}` })
      }
      const guardById = new Map<string, Guard>()
      const legacy = store!.legacyStatusEvidence()
      const legacyBaseline = new Map(legacy?.baseline.map(record => [record.id, record]) ?? [])
      const mappings = repository.listSourceMappings()
      const legacyEmptyStatus = (kind: FeishuKind, prior: SyncRecord | undefined): boolean => {
        if (!legacy || !prior || !prior.externalId) return false
        const baseline = legacyBaseline.get(prior.id)
        if (!baseline || baseline.kind !== kind || baseline.externalId !== prior.externalId || baseline.stateVersion !== 0) return false
        if (legacy.explicitStatusKeys.has(JSON.stringify([kind, prior.externalId]))) return false
        const state = store!.getState(prior.id)
        if ((state?.baseAvailability ?? prior.availability) !== 'available') return false
        const revisions = repository.listRecordRevisions(kind, prior.id)
        const original = revisions.find(revision => revision.version === baseline.version)
        if (!original || original.fields['资料状态'] != null || original.availability === 'archived') return false
        // Only the read-model's derived unavailable overlays may be repaired.
        // Real retirement, any explicit status decision, or identity replacement
        // permanently removes the historical-empty exception.
        if (revisions.some(revision => revision.externalId !== prior.externalId
          || revision.fields['资料状态'] != null || revision.source === 'read-model:deleted'
          || revision.availability === 'archived' && !['read-model:disabled', 'read-model:rejected'].includes(revision.source))) return false
        const cutoff = Date.parse(legacy.createdAt)
        return original.availability === 'available' || mappings.some(mapping =>
          mapping.recordId === prior.id && mapping.kind === kind && mapping.externalId === prior.externalId
          && Number.isFinite(Date.parse(mapping.createdAt)) && Date.parse(mapping.createdAt) < cutoff)
      }
      const block = (recordId: string, status: Guard['status'], reason: string) => {
        // A dependent's own confirmed deletion outranks parent unavailability.
        if (guardById.get(recordId)?.status !== 'deleted') guardById.set(recordId, { recordId, status, reason })
      }
      for (const id of deleted) block(id, 'deleted', '完整采集后逐记录确认不存在')
      for (const item of raw.values()) {
        const priorState = item.prior && store!.getState(item.prior.id)
        if (priorState?.status === 'deleted' || priorState?.baseAvailability === 'archived' || item.prior?.availability === 'archived' && !priorState) block(item.id, 'deleted', '保留归档身份，恢复须另行核对')
        else if (item.record.fields['资料状态'] !== '使用中'
          && !(item.record.fields['资料状态'] == null && legacyEmptyStatus(item.kind, item.prior))) block(item.id, 'disabled', '来源已停用或状态尚未确认')
      }
      // Required parent dependencies only. An optional group association is not
      // a business rule that automatically deactivates an entity or warehouse.
      const strongParents = (record: SyncRecord) => getCatalog(record.kind).fields.filter(field => field.type === 'link' && field.required)
        .flatMap(field => record.fields[field.name] as string[])
      for (const record of existing) if (strongParents(record).some(id => deleted.has(id) || guardById.get(id)?.status === 'deleted')) block(record.id, 'disabled', '必需的上级资料已不可用')
      const decoded = new Map<string, CatalogFields>()
      const failures: string[] = []
      for (const item of raw.values()) {
        if (guardById.get(item.id)?.status === 'deleted' || item.prior && strongParents(item.prior).some(id => deleted.has(id) || guardById.get(id)?.status === 'deleted')) continue
        try {
          const historicalGroups = new Set(getCatalog(item.kind).fields
            .filter(field => field.type === 'link' && field.target === 'groups' && !field.required)
            .flatMap(field => (item.prior?.fields[field.name] as string[] | undefined) ?? []))
          const fields = decodeExternalFields(item.kind, item.record, {
            findRecordByExternalId(kind, externalId) {
              const target = raw.get(key(kind, externalId))
              if (target) return { id: target.id } as SyncRecord
              // Preserve only this owner's established optional relationship to
              // a same-source group confirmed deleted by this batch's readback.
              // Unknown identities, new associations and required links fail closed.
              const prior = kind === 'groups' ? priorByExternal.get(key(kind, externalId)) : undefined
              return prior && deleted.has(prior.id) && historicalGroups.has(prior.id) ? prior : null
            },
          })
          if (item.prior) {
            const locked = repository.getRecord(item.kind, item.prior.id).readonlyFields
            if (locked.some(name => !isDeepStrictEqual(fields[name], item.prior!.fields[name]))) throw new HttpError(409, '已选用资料的锁定事实发生变化，请核对新规格')
          }
          decoded.set(item.id, fields)
        } catch (error) {
          if (item.prior) block(item.id, 'rejected', '来源字段无效，保留上次有效字段')
          failures.push(message(error))
        }
      }
      for (const item of raw.values()) {
        const fields = decoded.get(item.id)
        if (!fields) continue
        const required = getCatalog(item.kind).fields.filter(field => field.type === 'link' && field.required)
        if (required.some(field => (fields[field.name] as string[]).some(id => guardById.has(id)))) block(item.id, 'disabled', '必需的上级资料已不可用')
      }
      guards = [...guardById.values()].filter(guard => existing.some(record => record.id === guard.recordId))
      if (failures.length) throw new HttpError(422, '采集校验失败，本批次未发布')
      assertAuthority()
      const published = store!.publish(batch.id, context => {
        const actualIds = new Map<string, string>()
        for (const record of existing) actualIds.set(record.id, record.id)
        for (const item of raw.values()) {
          const prepared = decoded.get(item.id)
          if (!prepared) continue
          const fields = structuredClone(prepared)
          for (const field of getCatalog(item.kind).fields.filter(field => field.type === 'link')) {
            fields[field.name] = (fields[field.name] as string[]).map(id => {
              const actual = actualIds.get(id)
              if (!actual) throw new HttpError(409, '关联资料未在当前批次发布')
              return actual
            })
          }
          for (const value of Object.values(fields)) if (Array.isArray(value)) for (const entry of value) {
            if (entry && typeof entry === 'object' && 'fileToken' in entry && !repository.getAttachment(entry.fileToken)) repository.registerAttachment({ ...entry, ownerAuthUserId: ACTOR, createdAt: new Date().toISOString() })
          }
          const rawCode = textCell(item.record.fields['编号'])
          const code = typeof rawCode === 'string' && rawCode ? rawCode : null
          // Record changed legacy fields against their proven base availability,
          // not an old derived overlay. The final guard is reapplied below in the
          // same transaction, so a disabled parent never exposes an active child.
          if (item.prior && item.record.fields['资料状态'] == null
            && (!isDeepStrictEqual(item.prior.fields, fields) || item.prior.code !== code)
            && legacyEmptyStatus(item.kind, item.prior)) context.setState(item.prior.id, { status: 'available' })
          const previous = item.prior && repository.getSyncRecord(item.kind, item.prior.id)
          const saved = previous && isDeepStrictEqual(previous.fields, fields) && previous.code === code
            ? previous
            : repository.upsertSyncRecord({ kind: item.kind, externalId: item.record.record_id, ...(previous ? { id: previous.id, expectedVersion: previous.version } : {}), fields, code, baseline: fields, actorAuthUserId: ACTOR, history: { beforeFields: previous?.fields ?? {}, afterFields: fields, note: '只读采集有效版本发布；派生字段未写回飞书' } })
          actualIds.set(item.id, saved.id)
          const guard = guardById.get(item.id)
          context.setState(saved.id, guard ? { status: guard.status, reason: guard.reason } : { status: 'available' })
        }
        for (const guard of guards) if (!decoded.has(guard.recordId)) context.setState(guard.recordId, { status: guard.status, reason: guard.reason })
      })
      return { batch: published, projection: await project() }
    } catch (error) {
      // A stale batch must not overwrite a newer collector's safety decision.
      // reject checks both reserved order and the original publication baseline.
      try {
        assertAuthority()
        store!.reject(batch.id, message(error), guards)
        // Rejected data never publishes, but committed safety states must also
        // reach consumers. A superseded reject has no guards owned by this batch.
        if (guards.some(guard => store!.getState(guard.recordId)?.batchId === batch.id)) await project()
      } catch { /* original error is authoritative */ }
      throw error
    }
  }
  return {
    checkAuthority: assertAuthority,
    storageStatus: store.storageStatus,
    run() { if (!inFlight) inFlight = execute().finally(() => { inFlight = null }); return inFlight },
    retryProjection: project,
    batch: (id: string) => store.get(id),
    status: () => lastBatchId ? store.get(lastBatchId) : store.latest(),
    isRunning: () => Boolean(inFlight),
    projectionStatus: () => lastProjection,
  }
}
