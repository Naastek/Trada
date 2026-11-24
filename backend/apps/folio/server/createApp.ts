import { registerCapabilityRoutes } from './capabilityPermissions.js'
import { requiredCapabilities } from './capabilityPolicy.js'
import express from 'express'
import { createHash, timingSafeEqual } from 'node:crypto'
import { getTradaApp } from '@trada/shared/appManifest'

import { attachActor, requireActor, requireEditor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { CATALOGS, catalogGroupingFields, unifiedCatalogs, isActiveRecordKind, isRecordKind, normalizeFields, type AttachmentValue } from './catalog.js'
import { HttpError } from './httpError.js'
import type { ProjectionStatus, ResolveProjectionConflictInput, ResolveProjectionConflictResult } from './projectionService.js'
import type { FolioTaskStatus, Repository } from './repository.js'
type DeliveryJob = { recordId: string; kind: string; version: number; target: string; state: string; error: string | null; finishedAt: string | null }
import { createDeletionNoticeRoutes } from './deletionNoticeRoutes.js'

const appDefinition = getTradaApp('folio')
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024
const ALLOWED_ATTACHMENT_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png', 'image/webp'])

export interface FolioSyncService {
  getStatus(): unknown
  run(actorAuthUserId: string): Promise<unknown>
  resolveUncertain?(recordId: string, version: number, externalId: string, actorAuthUserId: string): Promise<unknown>
  uploadAttachment?(input: { data: Buffer; name: string; type: string; actorAuthUserId: string }): Promise<AttachmentValue>
  downloadAttachment?(fileToken: string): Promise<{ data: Uint8Array; type: string; name: string }>
  restoreDeletion?(id: string, version: number, actor: { authUserId: string; displayName: string }): Promise<unknown>
  resolveUncertainDeletionRestore?(id: string, version: number, externalId: string, actor: { authUserId: string; displayName: string }): Promise<unknown>
}
export interface FolioProjectionService { run?(): Promise<unknown>; status(): ProjectionStatus; getManagedFields(sourceSystem: string, sourceTable: string, sourceRecordId: string): string[]; resolveConflict(input: ResolveProjectionConflictInput): Promise<ResolveProjectionConflictResult> }
export interface FolioAccountDirectoryEntry { id: string; displayName: string; isPlatformAdmin?: boolean }
export interface ChangeInboxRecovery { failures(): unknown; retry(eventId: string, actionIndex: number, actorAuthUserId: string): { retried: boolean } }

export interface FolioReadModelService { mode?: 'isolated' | 'production'; getStatus(): unknown; run(): Promise<unknown>; retryProjection(): Promise<unknown> }
export interface CreateAppOptions extends AuthOptions { assertRuntime?: () => void; maintenancePaused?: boolean; changeInbox?: ChangeInboxRecovery; readModel?: FolioReadModelService; sync?: FolioSyncService; projection?: FolioProjectionService; consumerRouter?: express.Router; versionRouter?: express.Router; feishuEventRouter?: express.Router; labelToken?: string; taskAssignees?: () => Promise<FolioAccountDirectoryEntry[]>; actorDirectory?: () => Promise<FolioAccountDirectoryEntry[]> }
function version(value: unknown, label = '版本号') { if (!Number.isInteger(value) || Number(value) < 1) throw new HttpError(400, `${label}无效`); return Number(value) }
function kind(value: string) { if (!isRecordKind(value)) throw new HttpError(404, '资料类别不存在'); return value }
function fieldsForCreate(recordKind: ReturnType<typeof kind>, value: unknown, unifiedProducts?: boolean) { const raw: Record<string, unknown> | unknown = typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : value; if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) { const fields = raw as Record<string, unknown>; if (fields['资料状态'] == null) fields['资料状态'] = '正常' } return normalizeFields(recordKind, raw, unifiedProducts) }
function requiredText(value: unknown, label: string) { if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label}为必填项`); return value.trim() }
function optionalNote(value: unknown) { if (value === undefined || value === null || value === '') return undefined; if (typeof value !== 'string' || value.trim().length > 500) throw new HttpError(400, '备注无效'); return value.trim() || undefined }
function requireProjectionAdmin(request: AuthenticatedRequest) { const actor = requireEditor(request); if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可处理来源投影冲突'); return actor }

type SyncStatus = {
  configured: boolean
  running: boolean
  counts: Record<string, number>
  conflicts: unknown[]
  lastRun?: { status: string; finishedAt: string | null } | null
  projection?: ProjectionStatus
  primary?: { deliveries: DeliveryJob[]; backupConfigured: boolean }
}

function syncStatusFor(actor: ReturnType<typeof requireActor>, value: unknown) {
  if (actor.isPlatformAdmin) return value
  const status = value as SyncStatus
  const lastRun = status.lastRun ? { status: status.lastRun.status, finishedAt: status.lastRun.finishedAt } : null
  const projection = status.projection
  return {
    configured: status.configured,
    running: status.running,
    counts: { ...status.counts, conflict: status.counts?.conflict ?? status.conflicts?.length ?? 0 },
    lastRun,
    conflicts: [],
    ...(projection ? { projection: {
      configured: projection.configured, running: projection.running,
      lastRun: projection.lastRun ? { status: projection.lastRun.status, finishedAt: projection.lastRun.finishedAt } : null,
      conflicts: [], conflictCount: projection.conflicts.length,
    } } : {}),
    ...(status.primary ? { primary: { backupConfigured: status.primary.backupConfigured,
      deliveries: status.primary.deliveries.map(job => ({
        recordId: job.recordId, kind: job.kind, version: job.version, target: job.target,
        state: job.state, error: job.state === 'failed' ? '发送未完成，请重试' : null, finishedAt: job.finishedAt,
      })),
    } } : {}),
  }
}

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  if (Boolean(repository.readModel) !== Boolean(options.readModel)) throw new Error('隔离读取资料库与 HTTP 模式必须一致')
  if (options.readModel && (options.sync || options.feishuEventRouter || options.changeInbox)) throw new Error('只读预览禁止接入旧同步或飞书事件写入器')
  const { unifiedProducts } = repository
  function editableKind(value: string) {
    if (!isActiveRecordKind(value) || unifiedProducts && value === 'skus') throw new HttpError(404, '资料类别不存在')
    return value
  }
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() }); app.disable('x-powered-by')
  app.get('/api/health', (_request, response) => response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled, ...(options.maintenancePaused ? { maintenancePaused: true } : {}) }))
  if (options.assertRuntime) app.use((_request, _response, next) => { try { options.assertRuntime!(); next() } catch { next(new HttpError(503, '资料中心维护中，请稍后重试')) } })
  if (options.maintenancePaused) app.use((request, response, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) { next(); return }
    response.status(503).json({ message: '资料中心维护中，请稍后重试' })
  })
  app.get('/internal/label/catalog', (request, response, next) => {
    try {
      const provided = request.get('x-folio-service-token')
      const expected = options.labelToken
      const a = Buffer.from(provided ?? ''); const b = Buffer.from(expected ?? '')
      if (!a.length || !b.length || a.length !== b.length || !timingSafeEqual(a, b)) throw new HttpError(401, 'Folio 服务认证失败')
      const entities = repository.listRecords().filter((record) => record.kind === 'entities' && record.availability === 'available' && record.fields['资料状态'] === '正常' && typeof record.fields['全名'] === 'string' && record.fields['全名'].trim()).map((record) => ({ id: record.id, version: record.version, code: record.code, name: String(record.fields['全名']), usage: Array.isArray(record.fields['主体用途']) ? record.fields['主体用途'] : [] }))
      const available = new Map(entities.map((entity) => [entity.id, entity.version]))
      const contacts = repository.listContacts().flatMap((contact) => {
        const entityVersion = available.get(contact.entityId)
        if (contact.status !== '正常' || entityVersion === undefined) return []
        const base = { version: contact.version, name: contact.name, entityId: contact.entityId, entityVersion }
        const roles = (contact.rolePhones ?? []).map(({ role, phone }) => ({
          ...base, role, phone,
          id: createHash('sha256').update(JSON.stringify([contact.id, role])).digest('hex'),
        }))
        return contact.phone ? [{ ...base, id: contact.id, phone: contact.phone }, ...roles] : roles
      })
      response.json({ entities, contacts })
    } catch (error) { next(error) }
  })
  if (options.consumerRouter) app.use('/internal/consumers', options.consumerRouter)
  if (options.versionRouter) app.use('/internal/consumers', options.versionRouter)
  if (options.feishuEventRouter) app.use('/api/integrations/feishu/events', options.feishuEventRouter)
  if (repository.primary) app.use('/api', (request, _response, next) => {
    if (request.method === 'POST' && (request.path.startsWith('/sync/') && request.path !== '/sync/run' || request.path === '/projection/conflicts/resolve' && request.body?.choice === 'source')) { next(new HttpError(409, 'Folio 为正式资料来源，不接受外部反向覆盖')); return }
    next()
  })
  app.use('/api', express.json({ limit: '256kb' }))
  registerCapabilityRoutes(app, repository.permissions, options.internalToken)
  if (options.readModel) app.use('/api', async (request, _response, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) { next(); return }
    const path = request.path.replace(/\/+$/, '')
    const allowed = request.method === 'POST' && (path === '/read-model/run' || path === '/read-model/projection/retry' || path === '/contacts' || /^\/tasks\/[^/]+\/(assign|transfer|read)$/.test(path) || /^\/deletion-notices\/[^/]+\/read$/.test(path))
      || request.method === 'PUT' && /^\/contacts\/[^/]+$/.test(path)
    if (allowed) { next(); return }
    try { await attachActor(request as AuthenticatedRequest, options); requireActor(request as AuthenticatedRequest); throw new HttpError(409, '共同资料为只读，请在来源中维护') } catch (error) { next(error) }
  })
  app.use('/api', createDeletionNoticeRoutes({
    authorizeFolioRead: (actor) => repository.permissions.assert(actor, 'records.view'),
    list: (authUserId, appKey) => repository.listDeletionNotices(authUserId, appKey),
    read: (id, authUserId, appKey) => repository.ackDeletionNotice(id, authUserId, appKey),
    canRestore: !options.readModel && !repository.primary,
    restore: options.sync?.restoreDeletion,
    bindRestore: options.sync?.resolveUncertainDeletionRestore,
  }, options))
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })
  app.get('/api/capabilities', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json({ permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys })
  })
  app.use('/api', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      for (const key of requiredCapabilities(request)) repository.permissions.assert(actor, key)
      next()
    } catch (error) { next(error) }
  })

  const propagateChanges = async () => {
    try {
      const result = await options.projection?.run?.() as { status: string; errors: number; conflicts: number } | undefined
      return result
        ? { status: result.status, errors: result.errors, conflicts: result.conflicts }
        : { status: 'unconfigured', errors: 0, conflicts: 0 }
    }
    catch { return { status: 'failed', errors: 1, conflicts: 0 } }
  }
  const reconcileTasks = () => { if (options.projection) repository.reconcileProjectionTasks(options.projection.status().conflicts) }
  const readActorDirectory = async (): Promise<Map<string, string> | null> => {
    if (!options.actorDirectory) return null
    try {
      const entries = await options.actorDirectory()
      return new Map(entries.filter((entry) => entry.id.trim() && entry.displayName.trim()).map((entry) => [entry.id, entry.displayName]))
    } catch { return null }
  }
  const hydrateHistoryActors = async <T extends { actor: { authUserId?: string; displayName: string | null; displayNameSource?: 'directory' } }>(changes: T[], names?: Map<string, string> | null) => {
    const unresolvedIds = [...new Set(changes.flatMap((change) => change.actor.displayName || !change.actor.authUserId || change.actor.authUserId.startsWith('system:') ? [] : [change.actor.authUserId]))]
    if (!unresolvedIds.length || !options.actorDirectory) return changes
    const resolvedNames = names === undefined ? await readActorDirectory() : names
    if (!resolvedNames) return changes
    return changes.map((change) => {
      const name = change.actor.displayName || (change.actor.authUserId ? resolvedNames.get(change.actor.authUserId) : undefined)
      return !name || change.actor.displayName ? change : { ...change, actor: { ...change.actor, displayName: name, displayNameSource: 'directory' as const } }
    })
  }
  const viewTaskFor = (request: AuthenticatedRequest, id: string) => { const actor = requireActor(request); reconcileTasks(); const task = repository.getTask(id, actor.authUserId); if (task.type === 'projection_exception' && !actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可查看来源投影异常'); return { actor, task } }
  const taskFor = (request: AuthenticatedRequest, id: string) => { const viewed = viewTaskFor(request, id); if (!viewed.actor.canEdit) throw new HttpError(403, '当前账号仅可查看资料'); return viewed }
  const taskStatus = (value: unknown): FolioTaskStatus | undefined => { if (value === undefined) return undefined; if (value === 'unassigned' || value === 'pending' || value === 'resolved') return value; throw new HttpError(400, '事项状态无效') }
  const assignee = async (request: AuthenticatedRequest, id: string) => { const { actor, task } = viewTaskFor(request, id); if (!options.taskAssignees) throw new HttpError(503, '处理人目录尚未配置'); const accountId = requiredText(request.body?.assigneeAuthUserId, '处理人'); const candidates = await options.taskAssignees(); const selected = candidates.find((item) => item.id === accountId); if (!selected || task.type === 'projection_exception' && !selected.isPlatformAdmin) throw new HttpError(400, '处理人当前不具备处理权限'); return { actor, selected } }
  app.get('/api/catalog-grouping/:kind', (request, response) => {
    const fields = catalogGroupingFields(request.params.kind, unifiedProducts)
    const field = repository.getCatalogGrouping(request.params.kind)
    response.set('Cache-Control', 'no-store').json({ field: fields.includes(field) ? field : '' })
  })
  app.put('/api/catalog-grouping/:kind', (request, response) => {
    requireEditor(request as AuthenticatedRequest)
    const fields = catalogGroupingFields(request.params.kind, unifiedProducts)
    const field: unknown = request.body?.field
    if (typeof field !== 'string' || (field !== '' && !fields.includes(field))) throw new HttpError(400, '分组字段无效')
    repository.setCatalogGrouping(request.params.kind, field)
    response.json({ field })
  })
  app.get('/api/bootstrap', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); response.json({ ...(repository.primary ? { masterDataMode: 'primary', autoNumberKinds: repository.primary.autoNumberKinds } : {}), ...(options.readModel ? { masterDataMode: options.readModel.mode === 'production' ? 'read-model' : 'read-model-preview' } : {}), actor: { authUserId: actor.authUserId, displayName: actor.displayName, isPlatformAdmin: actor.isPlatformAdmin, canEdit: actor.canEdit, permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys }, catalogs: unifiedProducts ? unifiedCatalogs : CATALOGS, records: repository.permissions.allows(actor, 'records.view') ? repository.listRecords() : [], sync: repository.permissions.allows(actor, 'records.view') ? syncStatusFor(actor, options.readModel?.getStatus() ?? options.sync?.getStatus() ?? { configured: false, running: false, conflicts: [], counts: {} }) : { configured: false, running: false, conflicts: [], counts: {} } }) })
  app.get('/api/requests/:key', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!repository.primary) throw new HttpError(404, '保存结果不存在'); const result = repository.primary.readRequest(actor.authUserId, String(request.params.key)); if (result && typeof result === 'object' && 'entityId' in result) repository.permissions.assert(actor, 'contacts.view'); response.json({ result }) } catch (error) { next(error) } })
  app.get('/api/contacts', (request, response) => { requireActor(request as AuthenticatedRequest)
    const { entityId } = request.query
    if (entityId !== undefined && (typeof entityId !== 'string' || !entityId.trim())) throw new HttpError(400, '所属主体无效')
    response.json({ contacts: repository.listContacts(entityId) }) })
  app.get('/api/contacts/:id/revisions', (request, response, next) => { try { requireActor(request as AuthenticatedRequest); response.json({ revisions: repository.listContactRevisions(String(request.params.id)) }) } catch (error) { next(error) } })
  app.post('/api/contacts', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const input = request.body ?? {}; const create = () => repository.createContact({ entityId: input.entityId, name: input.name, phone: input.phone, rolePhones: input.rolePhones, status: input.status ?? '正常', actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }); const contact = repository.primary ? repository.primary.execute(actor.authUserId, request.get('x-folio-request-id'), { contacts: input }, create) : create(); response.status(201).json({ contact }) } catch (error) { next(error) } })
  app.put('/api/contacts/:id', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const input = request.body ?? {}; const contact = repository.updateContact(String(request.params.id), version(input.version), { entityId: input.entityId, name: input.name, phone: input.phone, rolePhones: input.rolePhones, status: input.status, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName, confirmDeactivate: input.confirmDeactivate === true }); response.json({ contact }) } catch (error) { next(error) } })
  app.get('/api/records/:kind/:id/impact', (request, response) => { requireActor(request as AuthenticatedRequest); const recordKind = kind(String(request.params.kind)); const id = String(request.params.id); const contacts = recordKind === 'entities' && repository.permissions.allows(requireActor(request as AuthenticatedRequest), 'contacts.view') ? repository.listContactReferences(id).map((item) => ({ id: item.id, kind: 'contacts', code: null, label: item.name })) : []; response.json({ references: [...repository.listReferences(id), ...contacts], sourceMappings: repository.listSourceMappings().filter((mapping) => mapping.recordId === id) }) })
  app.get('/api/records/:kind/:id', (request, response) => { requireActor(request as AuthenticatedRequest); const recordKind = kind(String(request.params.kind)); response.json({ record: repository.getRecord(recordKind, String(request.params.id)) }) })
  app.get('/api/records/:kind/:id/history', async (request, response, next) => { try { requireActor(request as AuthenticatedRequest); const recordKind = kind(String(request.params.kind)); response.json({ revisions: repository.listRecordRevisions(recordKind, String(request.params.id)), changes: await hydrateHistoryActors(repository.listRecordChanges(recordKind, String(request.params.id))) }) } catch (error) { next(error) } })
  app.get('/api/history', async (request, response, next) => { try { requireActor(request as AuthenticatedRequest); const query = request.query; const text = (value: unknown) => typeof value === 'string' ? value : undefined; const source = text(query.source); const actor = text(query.actor); if (source !== undefined && !['folio', 'feishu', 'application', 'system'].includes(source)) throw new HttpError(400, '来源无效'); const directory = actor?.trim() ? await readActorDirectory() : undefined; const normalizedActor = actor?.trim().toLocaleLowerCase('zh-CN'); const actorAuthUserIds = directory && normalizedActor ? [...directory.entries()].flatMap(([id, displayName]) => displayName.toLocaleLowerCase('zh-CN').includes(normalizedActor) ? [id] : []) : undefined; const page = repository.listHistory({ kind: text(query.kind) === undefined ? undefined : kind(text(query.kind)!), recordId: text(query.recordId), actor, actorAuthUserIds, source: source as 'folio' | 'feishu' | 'application' | 'system' | undefined, from: text(query.from), to: text(query.to), q: text(query.q), cursor: text(query.cursor), limit: text(query.limit) === undefined ? undefined : Number(text(query.limit)) }); response.json({ ...page, changes: await hydrateHistoryActors(page.changes, directory) }) } catch (error) { next(error) } })
  app.get('/api/tasks', (request, response, next) => { try { const actor = requireActor(request as AuthenticatedRequest); reconcileTasks(); const assigneeAuthUserId = typeof request.query.assigneeAuthUserId === 'string' ? request.query.assigneeAuthUserId : typeof request.query.assignee === 'string' ? request.query.assignee : undefined; response.json(repository.listTasks({ authUserId: actor.authUserId, includeProjection: actor.isPlatformAdmin, status: taskStatus(request.query.status), assigneeAuthUserId, cursor: typeof request.query.cursor === 'string' ? request.query.cursor : undefined, limit: request.query.limit === undefined ? undefined : Number(request.query.limit) })) } catch (error) { next(error) } })
  app.get('/api/tasks/counts', (request, response, next) => { try { const actor = requireActor(request as AuthenticatedRequest); reconcileTasks(); response.json({ counts: repository.listTasks({ authUserId: actor.authUserId, includeProjection: actor.isPlatformAdmin }).counts }) } catch (error) { next(error) } })
  app.get('/api/tasks/:id/assignees', async (request, response, next) => { try { const { task } = viewTaskFor(request as AuthenticatedRequest, String(request.params.id)); if (!options.taskAssignees) throw new HttpError(503, '处理人目录尚未配置'); const accounts = await options.taskAssignees(); response.json({ assignees: accounts.filter((account) => task.type !== 'projection_exception' || account.isPlatformAdmin).map(({ id, displayName }) => ({ id, displayName })) }) } catch (error) { next(error) } })
  app.post('/api/tasks/:id/assign', async (request, response, next) => { try { const { actor, selected } = await assignee(request as AuthenticatedRequest, String(request.params.id)); response.json({ task: repository.assignTask({ id: String(request.params.id), expectedVersion: version(request.body?.expectedVersion), assignee: { id: selected.id, displayName: selected.displayName }, actor, note: optionalNote(request.body?.note) }) }) } catch (error) { next(error) } })
  app.post('/api/tasks/:id/transfer', async (request, response, next) => { try { const { actor, selected } = await assignee(request as AuthenticatedRequest, String(request.params.id)); response.json({ task: repository.transferTask({ id: String(request.params.id), expectedVersion: version(request.body?.expectedVersion), assignee: { id: selected.id, displayName: selected.displayName }, actor, note: optionalNote(request.body?.note) }) }) } catch (error) { next(error) } })
  app.post('/api/tasks/:id/read', (request, response, next) => { try { const { actor } = viewTaskFor(request as AuthenticatedRequest, String(request.params.id)); repository.markTaskRead(String(request.params.id), actor.authUserId, version(request.body?.expectedVersion, '事项版本')); response.status(204).end() } catch (error) { next(error) } })
  app.post('/api/tasks/:id/resolve', async (request, response, next) => { try { const { actor, task } = taskFor(request as AuthenticatedRequest, String(request.params.id)); if (task.version !== version(request.body?.expectedVersion)) throw new HttpError(409, '待处理事项已变化，请刷新后重试'); const underlying = task.underlying; if (repository.primary && (task.type === 'feishu_conflict' || request.body?.choice === 'source')) throw new HttpError(409, '请在 Folio 编辑正式资料'); if (task.type === 'feishu_conflict') { const choice = request.body?.choice; if (choice !== 'local' && choice !== 'external') throw new HttpError(400, '处理方式无效'); const conflictId = requiredText(underlying.conflictId, '冲突定位'); const conflictVersion = version(underlying.conflictVersion, '冲突版本'); const conflict = repository.resolveSyncConflict(conflictId, { expectedVersion: conflictVersion, choice, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }); response.json({ task: repository.getTask(task.id, actor.authUserId), result: { conflict } }); return } if (!actor.isPlatformAdmin || !options.projection) throw new HttpError(403, '仅平台管理员可处理来源投影冲突'); const choice = request.body?.choice; if (repository.primary && choice === 'source') throw new HttpError(409, '请在 Folio 编辑正式资料'); if (choice !== 'folio' && choice !== 'source') throw new HttpError(400, '处理方式无效'); const result = await options.projection.resolveConflict({ sourceSystem: requiredText(underlying.sourceSystem, '来源应用') as ResolveProjectionConflictInput['sourceSystem'], sourceTable: requiredText(underlying.sourceTable, '来源表'), sourceRecordId: requiredText(underlying.sourceRecordId, '来源记录'), fieldName: requiredText(underlying.fieldName, '来源字段'), version: version(underlying.version, '冲突版本'), baselineVersion: version(underlying.baselineVersion, '基线版本'), recordVersion: version(underlying.recordVersion, '资料版本'), choice, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }); repository.resolveProjectionTask({ sourceSystem: requiredText(underlying.sourceSystem, '来源应用'), sourceTable: requiredText(underlying.sourceTable, '来源表'), sourceRecordId: requiredText(underlying.sourceRecordId, '来源记录'), fieldName: requiredText(underlying.fieldName, '来源字段'), choice, actor }); response.json({ task: repository.getTask(task.id, actor.authUserId), result }) } catch (error) { next(error) } })
  app.post('/api/records/:kind', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const recordKind = editableKind(String(request.params.kind)); const create = () => repository.createRecord({ kind: recordKind, fields: fieldsForCreate(recordKind, request.body?.fields, unifiedProducts), actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }); const record = repository.primary ? repository.primary.execute(actor.authUserId, request.get('x-folio-request-id'), { kind: recordKind, fields: request.body?.fields }, create) : create(); response.status(201).json({ record }) } catch (error) { next(error) } })
  app.post('/api/records/:kind/:id/assign-code', (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可补齐资料编号')
      const record = repository.assignCode(editableKind(String(request.params.kind)), String(request.params.id), version(request.body?.version), actor.authUserId)
      response.json({ record })
    } catch (error) { next(error) }
  })
  app.put('/api/records/:kind/:id', async (request, response, next) => {
    try {
      const actor = requireEditor(request as AuthenticatedRequest)
      const recordKind = editableKind(String(request.params.kind))
      const id = String(request.params.id)
      const expectedVersion = version(request.body?.version)
      const fields = normalizeFields(recordKind, request.body?.fields, unifiedProducts, true)
      if (fields['资料状态'] === null) {
        const current = repository.getRecord(recordKind, id)
        if (current.availability === 'archived') fields['资料状态'] = '归档'
        else if (recordKind !== 'skus') fields['资料状态'] = '正常'
      }
      const record = repository.updateRecord({ kind: recordKind, id, fields, expectedVersion, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName, confirmDeactivate: request.body?.confirmDeactivate === true })
      const projection = await propagateChanges()
      response.json({ record, projection })
    } catch (error) { next(error) }
  })
  app.get('/api/source', (request, response, next) => { try { requireActor(request as AuthenticatedRequest); const appKey = typeof request.query.app === 'string' ? request.query.app.trim() : ''; const table = typeof request.query.table === 'string' ? request.query.table.trim() : ''; const sourceId = typeof request.query.id === 'string' ? request.query.id.trim() : ''; const requestedKind = typeof request.query.kind === 'string' ? kind(request.query.kind) : undefined; const sourceKind = unifiedProducts && table === 'products' && requestedKind === 'skus' ? 'products' : requestedKind; if (!appKey || !table || !sourceId) throw new HttpError(400, 'app、table、id 均为必填项'); const record = repository.findRecordBySource(appKey, table, sourceId, sourceKind); if (!record) throw new HttpError(404, '来源尚未映射到共同资料'); response.json({ record, managedFields: options.projection?.getManagedFields(appKey, table, sourceId) ?? [] }) } catch (error) { next(error) } })
  const recoveryFor = (request: AuthenticatedRequest) => {
    const actor = requireEditor(request)
    if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可处理资料变更事件')
    if (!options.changeInbox) throw new HttpError(503, '资料变更事件处理尚未配置')
    return { actor, inbox: options.changeInbox }
  }
  app.get('/api/sync/change-events', (request, response, next) => {
    try { response.json({ failures: recoveryFor(request as AuthenticatedRequest).inbox.failures() }) } catch (error) { next(error) }
  })
  app.post('/api/sync/change-events/:eventId/retry', (request, response, next) => {
    try {
      const { actor, inbox } = recoveryFor(request as AuthenticatedRequest)
      const actionIndex = request.body?.actionIndex
      if (!Number.isSafeInteger(actionIndex) || actionIndex < 0) throw new HttpError(400, '事件动作序号无效')
      response.json(inbox.retry(String(request.params.eventId), actionIndex, actor.authUserId))
    } catch (error) { next(error) }
  })

  app.get('/api/sync', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); response.json(syncStatusFor(actor, options.readModel?.getStatus() ?? options.sync?.getStatus() ?? { configured: false, running: false, conflicts: repository.listSyncConflicts(), counts: {} })) })
  app.post('/api/read-model/run', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!options.readModel) throw new HttpError(503, '只读采集尚未启用'); response.json(syncStatusFor(actor, await options.readModel.run())) } catch (error) { next(error) } })
  app.post('/api/read-model/projection/retry', async (request, response, next) => { try { requireProjectionAdmin(request as AuthenticatedRequest); if (!options.readModel) throw new HttpError(503, '只读采集尚未启用'); response.json(await options.readModel.retryProjection()) } catch (error) { next(error) } })
  app.get('/api/projection', (request, response, next) => { try { requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); response.json(options.projection.status()) } catch (error) { next(error) } })
  app.get('/api/projection/conflicts', (request, response, next) => { try { requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); response.json({ conflicts: options.projection.status().conflicts }) } catch (error) { next(error) } })
  app.post('/api/projection/conflicts/resolve', async (request, response, next) => { try { const actor = requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); const payload = request.body ?? {}; const choice = payload.choice; if (repository.primary && choice === 'source') throw new HttpError(409, '请在 Folio 编辑正式资料'); if (choice !== 'folio' && choice !== 'source') throw new HttpError(400, '处理方式必须为保留 Folio 或采用来源'); const sourceSystem = requiredText(payload.sourceSystem, '来源应用') as ResolveProjectionConflictInput['sourceSystem']; const sourceTable = requiredText(payload.sourceTable, '来源表'); const sourceRecordId = requiredText(payload.sourceRecordId, '来源记录'); const fieldName = requiredText(payload.fieldName, '来源字段'); const result = await options.projection.resolveConflict({ sourceSystem, sourceTable, sourceRecordId, fieldName, version: version(payload.version, '冲突版本'), baselineVersion: version(payload.baselineVersion, '基线版本'), recordVersion: version(payload.recordVersion, '资料版本'), choice, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }); repository.resolveProjectionTask({ sourceSystem, sourceTable, sourceRecordId, fieldName, choice, actor }); response.json({ result }) } catch (error) { next(error) } })
  app.post('/api/sync/run', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!options.sync) throw new HttpError(503, '飞书同步尚未配置'); response.json(syncStatusFor(actor, await options.sync.run(actor.authUserId))) } catch (error) { next(error) } })
  app.post('/api/sync/missing/:id/archive', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const record = repository.archiveMissingRecord({ id: String(request.params.id), expectedVersion: version(request.body?.version), actorAuthUserId: actor.authUserId }); const projection = await propagateChanges(); response.json({ record, projection }) } catch (error) { next(error) } })
  app.post('/api/sync/uncertain/:id/resolve', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const externalId = typeof request.body?.externalId === 'string' ? request.body.externalId.trim() : ''; if (!externalId) throw new HttpError(400, 'externalId 为必填项'); if (!options.sync?.resolveUncertain) throw new HttpError(503, '飞书同步尚未配置'); response.json(await options.sync.resolveUncertain(String(request.params.id), version(request.body?.version), externalId, actor.authUserId)) } catch (error) { next(error) } })
  app.post('/api/sync/conflicts/:id/resolve', (request, response, next) => { try { const actor = requireProjectionAdmin(request as AuthenticatedRequest); const choice = request.body?.choice; if (choice !== 'local' && choice !== 'external') throw new HttpError(400, 'choice 必须为 local 或 external'); response.json({ conflict: repository.resolveSyncConflict(String(request.params.id), { expectedVersion: version(request.body?.version), choice, actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName }) }) } catch (error) { next(error) } })
  app.post('/api/attachments', express.raw({ type: '*/*', limit: `${MAX_ATTACHMENT_BYTES}b` }), async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!options.sync?.uploadAttachment) throw new HttpError(503, '附件存储尚未配置'); const encoded = request.header('x-file-name'); if (!encoded) throw new HttpError(400, '缺少 x-file-name'); let name = ''; try { name = decodeURIComponent(encoded).trim() } catch { throw new HttpError(400, 'x-file-name 无效') } if (!name || name.length > 255 || /[\\/\0]/.test(name)) throw new HttpError(400, '附件名称无效'); const type = (request.header('content-type') ?? '').split(';')[0].trim().toLowerCase(); if (!ALLOWED_ATTACHMENT_TYPES.has(type)) throw new HttpError(400, '不支持的附件类型'); if (!Buffer.isBuffer(request.body) || request.body.length === 0 || request.body.length > MAX_ATTACHMENT_BYTES) throw new HttpError(400, '附件大小无效'); const attachment = await options.sync.uploadAttachment({ data: request.body, name, type, actorAuthUserId: actor.authUserId }); repository.registerAttachment({ ...attachment, ownerAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }); response.status(201).json({ attachment }) } catch (error) { next(error) } })
  app.get('/api/attachments/:fileToken', async (request, response, next) => { try { const actor = requireActor(request as AuthenticatedRequest); const stored = repository.getAttachment(String(request.params.fileToken)); if (!stored || !repository.canReadAttachment(actor.authUserId, stored.fileToken)) throw new HttpError(404, '附件不存在'); if (!options.sync?.downloadAttachment) throw new HttpError(503, '附件存储尚未配置'); const downloaded = await options.sync.downloadAttachment(stored.fileToken); response.type(downloaded.type); response.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloaded.name)}`); response.send(Buffer.from(downloaded.data)) } catch (error) { next(error) } })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => { void _next; const status = error instanceof HttpError ? error.status : 500; if (status === 500) console.error('folio.request_failed', error instanceof Error ? error.name : 'unknown'); response.status(status).json({ message: error instanceof Error && status < 500 ? error.message : 'Folio 服务暂时不可用' }) })
  return app
}
