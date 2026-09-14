import express from 'express'
import { getTradaApp } from '@trada/shared/appManifest'

import { attachActor, requireActor, requireEditor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { CATALOGS, isActiveRecordKind, isRecordKind, normalizeFields, type AttachmentValue } from './catalog.js'
import { HttpError } from './httpError.js'
import type { ProjectionStatus, ResolveProjectionConflictInput, ResolveProjectionConflictResult } from './projectionService.js'
import type { Repository } from './repository.js'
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
export interface CreateAppOptions extends AuthOptions { sync?: FolioSyncService; projection?: FolioProjectionService; consumerRouter?: express.Router; feishuEventRouter?: express.Router }
function version(value: unknown, label = '版本号') { if (!Number.isInteger(value) || Number(value) < 1) throw new HttpError(400, `${label}无效`); return Number(value) }
function kind(value: string) { if (!isRecordKind(value)) throw new HttpError(404, '资料类别不存在'); return value }
function editableKind(value: string) { if (!isActiveRecordKind(value)) throw new HttpError(404, '资料类别不存在'); return value }
function fieldsForCreate(recordKind: ReturnType<typeof kind>, value: unknown) { const raw: Record<string, unknown> | unknown = typeof value === 'object' && value !== null && !Array.isArray(value) ? { ...(value as Record<string, unknown>) } : value; if (typeof raw === 'object' && raw !== null && !Array.isArray(raw)) { const fields = raw as Record<string, unknown>; if (fields['资料状态'] == null) fields['资料状态'] = '使用中' } return normalizeFields(recordKind, raw) }
function requiredText(value: unknown, label: string) { if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${label}为必填项`); return value.trim() }
function requireProjectionAdmin(request: AuthenticatedRequest) { const actor = requireEditor(request); if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可处理来源投影冲突'); return actor }

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express(); app.disable('x-powered-by')
  app.get('/api/health', (_request, response) => response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled }))
  if (options.consumerRouter) app.use('/internal/consumers', options.consumerRouter)
  if (options.feishuEventRouter) app.use('/api/integrations/feishu/events', options.feishuEventRouter)
  app.use('/api', express.json({ limit: '256kb' }))
  app.use('/api', createDeletionNoticeRoutes({
    list: (authUserId, appKey) => repository.listDeletionNotices(authUserId, appKey),
    read: (id, authUserId, appKey) => repository.ackDeletionNotice(id, authUserId, appKey),
    restore: options.sync?.restoreDeletion,
    bindRestore: options.sync?.resolveUncertainDeletionRestore,
  }, options))
  app.use('/api', async (request, _response, next) => { try { await attachActor(request as AuthenticatedRequest, options); next() } catch (error) { next(error) } })
  const propagateChanges = async () => {
    try { return await options.projection?.run?.() ?? { status: 'unconfigured', errors: 0, conflicts: 0 } }
    catch { return { status: 'failed', errors: 1, conflicts: 0 } }
  }
  app.get('/api/bootstrap', (request, response) => { const actor = requireActor(request as AuthenticatedRequest); response.json({ actor: { authUserId: actor.authUserId, displayName: actor.displayName, isPlatformAdmin: actor.isPlatformAdmin, canEdit: actor.canEdit }, catalogs: CATALOGS, records: repository.listRecords(), sync: options.sync?.getStatus() ?? { configured: false, running: false, conflicts: [], counts: {} } }) })
  app.get('/api/records/:kind/:id/impact', (request, response) => { requireActor(request as AuthenticatedRequest); kind(String(request.params.kind)); const id = String(request.params.id); response.json({ references: repository.listReferences(id), sourceMappings: repository.listSourceMappings().filter((mapping) => mapping.recordId === id) }) })
  app.get('/api/records/:kind/:id', (request, response) => { requireActor(request as AuthenticatedRequest); const recordKind = kind(String(request.params.kind)); response.json({ record: repository.getRecord(recordKind, String(request.params.id)) }) })
  app.get('/api/records/:kind/:id/history', (request, response) => { requireActor(request as AuthenticatedRequest); const recordKind = kind(String(request.params.kind)); response.json({ revisions: repository.listRecordRevisions(recordKind, String(request.params.id)) }) })
  app.post('/api/records/:kind', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const recordKind = editableKind(String(request.params.kind)); response.status(201).json({ record: repository.createRecord({ kind: recordKind, fields: fieldsForCreate(recordKind, request.body?.fields), actorAuthUserId: actor.authUserId }) }) } catch (error) { next(error) } })
  app.put('/api/records/:kind/:id', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const recordKind = editableKind(String(request.params.kind)); const record = repository.updateRecord({ kind: recordKind, id: String(request.params.id), fields: normalizeFields(recordKind, request.body?.fields), expectedVersion: version(request.body?.version), actorAuthUserId: actor.authUserId, confirmDeactivate: request.body?.confirmDeactivate === true }); const projection = await propagateChanges(); response.json({ record, projection }) } catch (error) { next(error) } })
  app.get('/api/source', (request, response, next) => { try { requireActor(request as AuthenticatedRequest); const appKey = typeof request.query.app === 'string' ? request.query.app.trim() : ''; const table = typeof request.query.table === 'string' ? request.query.table.trim() : ''; const sourceId = typeof request.query.id === 'string' ? request.query.id.trim() : ''; const sourceKind = typeof request.query.kind === 'string' ? kind(request.query.kind) : undefined; if (!appKey || !table || !sourceId) throw new HttpError(400, 'app、table、id 均为必填项'); const record = repository.findRecordBySource(appKey, table, sourceId, sourceKind); if (!record) throw new HttpError(404, '来源尚未映射到共同资料'); response.json({ record, managedFields: options.projection?.getManagedFields(appKey, table, sourceId) ?? [] }) } catch (error) { next(error) } })
  app.get('/api/sync', (request, response) => { requireActor(request as AuthenticatedRequest); response.json(options.sync?.getStatus() ?? { configured: false, running: false, conflicts: repository.listSyncConflicts(), counts: {} }) })
  app.get('/api/projection', (request, response, next) => { try { requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); response.json(options.projection.status()) } catch (error) { next(error) } })
  app.get('/api/projection/conflicts', (request, response, next) => { try { requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); response.json({ conflicts: options.projection.status().conflicts }) } catch (error) { next(error) } })
  app.post('/api/projection/conflicts/resolve', async (request, response, next) => { try { const actor = requireProjectionAdmin(request as AuthenticatedRequest); if (!options.projection) throw new HttpError(503, '来源投影尚未配置'); const payload = request.body ?? {}; const choice = payload.choice; if (choice !== 'folio' && choice !== 'source') throw new HttpError(400, '处理方式必须为保留 Folio 或采用来源'); const result = await options.projection.resolveConflict({ sourceSystem: requiredText(payload.sourceSystem, '来源应用') as ResolveProjectionConflictInput['sourceSystem'], sourceTable: requiredText(payload.sourceTable, '来源表'), sourceRecordId: requiredText(payload.sourceRecordId, '来源记录'), fieldName: requiredText(payload.fieldName, '来源字段'), version: version(payload.version, '冲突版本'), baselineVersion: version(payload.baselineVersion, '基线版本'), recordVersion: version(payload.recordVersion, '资料版本'), choice, actorAuthUserId: actor.authUserId }); response.json({ result }) } catch (error) { next(error) } })
  app.post('/api/sync/run', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!options.sync) throw new HttpError(503, '飞书同步尚未配置'); response.json(await options.sync.run(actor.authUserId)) } catch (error) { next(error) } })
  app.post('/api/sync/missing/:id/archive', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const record = repository.archiveMissingRecord({ id: String(request.params.id), expectedVersion: version(request.body?.version), actorAuthUserId: actor.authUserId }); const projection = await propagateChanges(); response.json({ record, projection }) } catch (error) { next(error) } })
  app.post('/api/sync/uncertain/:id/resolve', async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const externalId = typeof request.body?.externalId === 'string' ? request.body.externalId.trim() : ''; if (!externalId) throw new HttpError(400, 'externalId 为必填项'); if (!options.sync?.resolveUncertain) throw new HttpError(503, '飞书同步尚未配置'); response.json(await options.sync.resolveUncertain(String(request.params.id), version(request.body?.version), externalId, actor.authUserId)) } catch (error) { next(error) } })
  app.post('/api/sync/conflicts/:id/resolve', (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); const choice = request.body?.choice; if (choice !== 'local' && choice !== 'external') throw new HttpError(400, 'choice 必须为 local 或 external'); response.json({ conflict: repository.resolveSyncConflict(String(request.params.id), { expectedVersion: version(request.body?.version), choice, actorAuthUserId: actor.authUserId }) }) } catch (error) { next(error) } })
  app.post('/api/attachments', express.raw({ type: '*/*', limit: `${MAX_ATTACHMENT_BYTES}b` }), async (request, response, next) => { try { const actor = requireEditor(request as AuthenticatedRequest); if (!options.sync?.uploadAttachment) throw new HttpError(503, '附件存储尚未配置'); const encoded = request.header('x-file-name'); if (!encoded) throw new HttpError(400, '缺少 x-file-name'); let name = ''; try { name = decodeURIComponent(encoded).trim() } catch { throw new HttpError(400, 'x-file-name 无效') } if (!name || name.length > 255 || /[\\/\0]/.test(name)) throw new HttpError(400, '附件名称无效'); const type = (request.header('content-type') ?? '').split(';')[0].trim().toLowerCase(); if (!ALLOWED_ATTACHMENT_TYPES.has(type)) throw new HttpError(400, '不支持的附件类型'); if (!Buffer.isBuffer(request.body) || request.body.length === 0 || request.body.length > MAX_ATTACHMENT_BYTES) throw new HttpError(400, '附件大小无效'); const attachment = await options.sync.uploadAttachment({ data: request.body, name, type, actorAuthUserId: actor.authUserId }); repository.registerAttachment({ ...attachment, ownerAuthUserId: actor.authUserId, createdAt: new Date().toISOString() }); response.status(201).json({ attachment }) } catch (error) { next(error) } })
  app.get('/api/attachments/:fileToken', async (request, response, next) => { try { const actor = requireActor(request as AuthenticatedRequest); const stored = repository.getAttachment(String(request.params.fileToken)); if (!stored || !repository.canReadAttachment(actor.authUserId, stored.fileToken)) throw new HttpError(404, '附件不存在'); if (!options.sync?.downloadAttachment) throw new HttpError(503, '附件存储尚未配置'); const downloaded = await options.sync.downloadAttachment(stored.fileToken); response.type(downloaded.type); response.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(downloaded.name)}`); response.send(Buffer.from(downloaded.data)) } catch (error) { next(error) } })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => { void _next; const status = error instanceof HttpError ? error.status : 500; if (status === 500) console.error('folio.request_failed', error instanceof Error ? error.name : 'unknown'); response.status(status).json({ message: error instanceof Error && status < 500 ? error.message : 'Folio 服务暂时不可用' }) })
  return app
}
