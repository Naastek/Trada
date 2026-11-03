import { registerCapabilityRoutes } from './capabilityPermissions.js'
import { requiredCapabilities } from './capabilityPolicy.js'
import { createHash, randomUUID } from 'node:crypto'
import { basename } from 'node:path'

import express from 'express'
import multer from 'multer'
import { getTradaApp } from '@trada/shared/appManifest'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import type { EvidenceStore, UploadReservation } from './evidenceStore.js'
import { HttpError } from './httpError.js'
import { reconcileTask } from './reconciliation.js'
import type { NewMaterial, Repository } from './repository.js'
import type { Association, CoreCheckField, Correction, Evidence, Material, Task } from './types.js'

const appDefinition = getTradaApp('buttercheck')
const MAX_FILE_BYTES = 20 * 1024 * 1024
const MAX_REQUEST_BYTES = 48 * 1024 * 1024
const MAX_FILES = 20
const requestUploadBytes = Symbol('buttercheckRequestUploadBytes')

type UploadRequest = express.Request & { [requestUploadBytes]?: UploadReservation }

function uploadReservation(request: UploadRequest, store: EvidenceStore) {
  request[requestUploadBytes] ??= store.createUploadReservation()
  return request[requestUploadBytes]
}

function boundedMemoryStorage(maxRequestBytes: number, store: EvidenceStore): multer.StorageEngine {
  return {
    _handleFile(request, file, callback) {
      const uploadRequest = request as UploadRequest
      const reservation = uploadReservation(uploadRequest, store)
      const chunks: Buffer[] = []
      let fileBytes = 0
      let settled = false

      const fail = (error: Error) => {
        if (settled) return
        settled = true
        store.releaseUpload(reservation, fileBytes)
        chunks.length = 0
        callback(error)
      }

      file.stream.on('data', (chunk: Buffer) => {
        if (settled) return
        const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
        if (reservation.byteLength + bytes.length > maxRequestBytes) {
          fail(new HttpError(413, '单次上传总大小不能超过 48 MiB'))
          return
        }
        if (!store.reserveUpload(reservation, bytes.length)) {
          fail(new HttpError(413, '临时处理空间已满，请清除当前核对后重试'))
          return
        }
        fileBytes += bytes.length
        chunks.push(bytes)
      })
      file.stream.once('error', fail)
      file.stream.once('end', () => {
        if (settled) return
        settled = true
        callback(null, { buffer: Buffer.concat(chunks, fileBytes), size: fileBytes })
      })
    },
    _removeFile(request, file, callback) {
      const uploadRequest = request as UploadRequest
      const reservation = uploadRequest[requestUploadBytes]
      if (reservation) store.releaseUpload(reservation, file.size ?? 0)
      file.buffer = Buffer.alloc(0)
      callback(null)
    },
  }
}

export interface QueueControl { schedule(): void }
export interface CreateAppOptions extends AuthOptions { store: EvidenceStore; queue: QueueControl; maxRequestBytes?: number }

function param(request: express.Request, key: string): string {
  const value = request.params[key]
  return Array.isArray(value) ? value[0] ?? '' : value ?? ''
}
function objectBody(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, '请求内容格式无效')
  return value as Record<string, unknown>
}
function revision(value: unknown): number {
  const parsed = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value
  if (typeof parsed !== 'number' || !Number.isInteger(parsed) || parsed < 1) throw new HttpError(400, '任务版本无效')
  return parsed
}
function requiredString(value: unknown, label: string, max = 500): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw new HttpError(400, `${label}必须为 1 到 ${max} 个字符`)
  return value.trim()
}
function optionalString(value: unknown): string | undefined { return typeof value === 'string' && value.trim() ? value.trim() : undefined }
function normalizedUploadName(value: string): string {
  const trimmed = basename(value.trim() || 'file')
  const decoded = Buffer.from(trimmed, 'latin1').toString('utf8')
  return (decoded.includes('\uFFFD') ? trimmed : decoded).slice(0, 240)
}
function detectedMime(data: Buffer): Material['mimeType'] | null {
  if (data.length >= 5 && data.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf'
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png'
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'image/jpeg'
  if (!data.length || data.includes(0)) return null
  try {
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data)
    const characters = [...text]
    const printable = characters.filter((character) => character === '\n' || character === '\r' || character === '\t' || character >= ' ').length
    if (printable / Math.max(1, characters.length) >= 0.95) return 'text/plain'
  } catch { return null }
  return null
}
function validatedFiles(request: express.Request): { name: string; mimeType: string; buffer: Buffer }[] {
  const files = Array.isArray(request.files) ? request.files : []
  if (!files.length) throw new HttpError(400, '请上传文件')
  if (files.reduce((sum, file) => sum + file.size, 0) > MAX_REQUEST_BYTES) throw new HttpError(413, '单次上传总大小不能超过 48 MiB')
  return files.map((file) => {
    const mimeType = detectedMime(file.buffer)
    const name = normalizedUploadName(file.originalname)
    if (mimeType === 'text/plain' && file.buffer.toString('utf8').length > 80000) throw new HttpError(400, '文字信息过长，请控制在 80000 字以内')
    if (!mimeType) throw new HttpError(400, `文件 ${name} 不是支持的 PDF、JPEG、PNG 或 UTF-8 文本`)
    const declared = file.mimetype.toLowerCase()
    const aliases = mimeType === 'image/jpeg' ? ['image/jpeg', 'image/jpg'] : [mimeType]
    if (declared && declared !== 'application/octet-stream' && !aliases.includes(declared)) throw new HttpError(400, `文件 ${name} 的内容与格式不一致`)
    return { name, mimeType, buffer: file.buffer }
  })
}
function placeholder(taskId: string, file: { name: string; mimeType: string; buffer: Buffer }, supersedes?: string): NewMaterial {
  const id = randomUUID()
  return { id, jobId: randomUUID(), name: file.name, digest: createHash('sha256').update(file.buffer).digest('hex'), mimeType: file.mimeType, kind: 'other', status: 'processing', pages: 0, rows: [], observations: [], originalUrl: `/api/tasks/${taskId}/files/${id}/original`, ...(supersedes ? { supersedes } : {}) }
}
function material(task: Task, fileId: string): Material {
  const found = task.materials.find((item) => item.id === fileId)
  if (!found) throw new HttpError(404, '材料不存在')
  return found
}
function checkEvidence(task: Task, fileId: string, evidenceId: string): Evidence {
  for (const item of task.materials.filter((candidate) => candidate.id === fileId)) {
    const observations = [...item.observations, ...(item.driverObservations ?? []), ...item.rows.flatMap((row) => [row.bill, row.date, row.batch, row.seals].filter((value): value is NonNullable<typeof value> => Boolean(value)))]
    const found = observations.find((observation) => observation.evidence.id === evidenceId)
    if (found) return found.evidence
  }
  throw new HttpError(404, '证据截图不存在')
}
function correctionField(value: unknown): CoreCheckField {
  if (value !== 'bill' && value !== 'date' && value !== 'batch' && value !== 'seals') throw new HttpError(400, '纠正字段无效')
  return value
}
function associationKind(value: unknown): Association['kind'] {
  if (value !== 'coa' && value !== 'quarantine' && value !== 'customs') throw new HttpError(400, '资料关联类型无效')
  return value
}
function asyncRoute(handler: (request: express.Request, response: express.Response) => Promise<void>) {
  return (request: express.Request, response: express.Response, next: express.NextFunction) => { void handler(request, response).catch(next) }
}
function publicActor(actor: ReturnType<typeof requireActor>) {
  return { authUserId: actor.authUserId, username: actor.username, displayName: actor.displayName, isPlatformAdmin: actor.isPlatformAdmin }
}
function requestGeneration(request: express.Request): number {
  const header = request.get('x-buttercheck-generation')?.trim() ?? ''
  if (!/^[1-9]\d*$/.test(header)) throw new HttpError(409, '当前核对页面尚未开始，请重新开始')
  const value = Number(header)
  if (!Number.isSafeInteger(value)) throw new HttpError(409, '当前核对页面版本无效，请重新开始')
  return value
}
export function createApp(repository: Repository, options: CreateAppOptions) {
  if (options.authOverride && process.env.NODE_ENV !== 'test') throw new Error('authOverride 仅可用于 NODE_ENV=test')
  const app = express()
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  const upload = multer({ storage: boundedMemoryStorage(options.maxRequestBytes ?? MAX_REQUEST_BYTES, options.store), limits: { fileSize: MAX_FILE_BYTES, files: MAX_FILES, fields: 10 } })
  app.disable('x-powered-by')
  app.disable('etag')
  app.use('/api', (_request, response, next) => { response.set('Cache-Control', 'private, no-store'); next() })
  app.use(express.json({ limit: '256kb' }))
  registerCapabilityRoutes(app, repository.permissions, options.internalToken)
  app.get('/api/health', (_request, response) => response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled }))
  app.use('/api', async (request, _response, next) => {
    const authenticated = request as AuthenticatedRequest
    try { await attachActor(authenticated, options); next() }
    catch (error) {
      if (error instanceof HttpError && (error.status === 401 || error.status === 403) && authenticated.sessionId &&
        !request.headers.cookie?.includes('passauth_readonly_preview=')) repository.clearSessionId(authenticated.sessionId)
      next(error)
    }
  })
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
  app.use('/api', (request, _response, next) => {
    try {
      if (request.path === '/bootstrap' || request.path === '/session/start') { next(); return }
      const actor = requireActor(request as AuthenticatedRequest)
      actor.requestGeneration = requestGeneration(request)
      repository.assertRequestGeneration(actor)
      next()
    } catch (error) { next(error) }
  })

  app.get('/api/bootstrap', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const snapshot = repository.peekSession(actor)
    response.json({ actor: { ...publicActor(actor), permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys }, tasks: repository.permissions.allows(actor, 'tasks.view') ? snapshot.tasks : [], sessionGeneration: snapshot.sessionGeneration })
  })
  app.post('/api/session/start', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const body = objectBody(request.body)
    const expectedGeneration = body.expectedGeneration
    if (typeof expectedGeneration !== 'number' || !Number.isInteger(expectedGeneration) || expectedGeneration < 0) throw new HttpError(400, '开始核对请求无效')
    const sessionGeneration = repository.startSession(actor, expectedGeneration)
    response.json({ actor: { ...publicActor(actor), permissionKeys: repository.permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys }, tasks: [], sessionGeneration })
  })
  app.delete('/api/session', (request, response) => { repository.clearSession(requireActor(request as AuthenticatedRequest)); response.status(204).end() })
  app.get('/api/tasks', (request, response) => response.json({ tasks: repository.list(requireActor(request as AuthenticatedRequest)) }))
  app.post('/api/tasks', (request, response, next) => {
    try {
      const task = repository.create(requireActor(request as AuthenticatedRequest), objectBody(request.body).name)
      options.store.activateTask(task.id)
      response.status(201).json({ task })
    } catch (error) { next(error) }
  })
  app.get('/api/tasks/:id', (request, response) => response.json({ task: repository.get(requireActor(request as AuthenticatedRequest), param(request, 'id')) }))

  app.post('/api/tasks/:id/files', (request, response, next) => {
    let released = false
    const release = () => {
      if (released) return
      released = true
      const uploadRequest = request as UploadRequest
      const reservation = uploadRequest[requestUploadBytes]
      if (reservation) options.store.closeUpload(reservation)
    }
    response.once('finish', release)
    response.once('close', release)
    next()
  }, upload.array('files', MAX_FILES), asyncRoute(async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const taskId = param(request, 'id')
    const current = repository.get(actor, taskId)
    const expectedRevision = revision(request.body?.revision)
    const files = validatedFiles(request)
    const supersedes = optionalString(request.body?.supersedes)
    if (supersedes && files.length !== 1) throw new HttpError(400, '更正版关系每次只能上传一个文件')
    if (supersedes && !current.materials.some((item) => item.id === supersedes)) throw new HttpError(400, '被替代的材料不存在')
    if (supersedes && current.materials.some((item) => item.supersedes === supersedes)) throw new HttpError(409, '该材料已有更正版')
    const additions = files.map((file) => ({ file, material: placeholder(taskId, file, supersedes) }))
    try {
      for (const addition of additions) options.store.put(taskId, addition.material.id, 'original', addition.file.buffer)
      const task = repository.addMaterials(actor, taskId, expectedRevision, additions.map((item) => item.material))
      options.queue.schedule()
      response.status(202).json({ task })
    } catch (error) {
      for (const item of additions) options.store.deleteFile(taskId, item.material.id)
      throw error
    }
  }))

  app.post('/api/tasks/:id/retry', (request, response, next) => {
    try {
      const body = objectBody(request.body)
      const task = repository.retry(requireActor(request as AuthenticatedRequest), param(request, 'id'), revision(body.revision), requiredString(body.fileId, '材料 ID', 100))
      options.queue.schedule()
      response.json({ task })
    } catch (error) { next(error) }
  })
  app.post('/api/tasks/:id/confirm', asyncRoute(async (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    const body = objectBody(request.body)
    const taskId = param(request, 'id')
    const current = repository.get(actor, taskId)
    const expected = revision(body.revision)
    if (current.revision !== expected) throw new HttpError(409, '任务已被更新，请刷新后重试')
    const checkId = requiredString(body.checkId, '核对项 ID', 200)
    const check = current.checks.find((item) => item.id === checkId)
    if (!check) throw new HttpError(404, '核对项不存在')
    if (check.status !== 'consistent') throw new HttpError(409, '仅内容一致且证据完整的核对项可以确认')
    if (!check.sources.length) throw new HttpError(409, '核对项缺少原件证据')
    if (!check.sources.every((source) => options.store.has(taskId, source.fileId, `evidence-${source.evidence.id}.png`))) throw new HttpError(409, '证据截图缺失，请重试材料识别')
    const task = repository.mutate(actor, taskId, expected, 'check.confirmed', 'human', (next) => {
      const target = next.checks.find((item) => item.id === checkId)
      if (!target || target.status !== 'consistent') throw new HttpError(409, '核对项已变化，请刷新后重试')
      target.confirmed = { actorId: actor.authUserId, actorName: actor.displayName, at: new Date().toISOString(), revision: next.revision }
      delete target.problem
    }, checkId)
    response.json({ task })
  }))
  app.post('/api/tasks/:id/problem', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const body = objectBody(request.body); const checkId = requiredString(body.checkId, '核对项 ID', 200); const note = requiredString(body.note, '问题说明')
      const task = repository.mutate(actor, param(request, 'id'), revision(body.revision), 'check.problem', 'human', (next) => {
        const target = next.checks.find((item) => item.id === checkId); if (!target) throw new HttpError(404, '核对项不存在')
        target.problem = note; delete target.confirmed; delete next.completedAt; next.status = 'review'
      }, checkId)
      response.json({ task })
    } catch (error) { next(error) }
  })
  app.post('/api/tasks/:id/associate', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const body = objectBody(request.body); const batchId = requiredString(body.batchId, '批次 ID', 200); const kind = associationKind(body.kind); const fileId = requiredString(body.fileId, '材料 ID', 100); const rowId = requiredString(body.rowId, '材料行 ID', 100)
      const task = repository.mutate(actor, param(request, 'id'), revision(body.revision), 'association.changed', 'content', (next) => {
        const batch = next.batches.find((candidate) => candidate.id === batchId)
        if (!batch) throw new HttpError(404, '批次不存在')
        const source = material(next, fileId)
        if (source.kind !== kind || !batch.candidates.some((candidate) => candidate.fileId === fileId && candidate.rowId === rowId && candidate.kind === kind)) throw new HttpError(400, '所选资料与关联类型不匹配')
        next.associations = next.associations.filter((item) => !(item.batchId === batchId && item.kind === kind)); next.associations.push({ batchId, kind, fileId, rowId }); Object.assign(next, reconcileTask(next))
      }, `${batchId}:${kind}`)
      response.json({ task })
    } catch (error) { next(error) }
  })
  app.post('/api/tasks/:id/correct', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const body = objectBody(request.body); const rowId = optionalString(body.rowId)
      const correction: Correction = { fileId: requiredString(body.fileId, '材料 ID', 100), ...(rowId ? { rowId } : {}), field: correctionField(body.field), value: requiredString(body.value, '纠正值', 300), reason: requiredString(body.reason, '纠正原因') }
      const task = repository.mutate(actor, param(request, 'id'), revision(body.revision), 'observation.corrected', 'content', (next) => {
        const source = material(next, correction.fileId)
        const observation = correction.rowId ? source.rows.find((row) => row.id === correction.rowId)?.[correction.field] : source.observations.find((item) => item.field === correction.field)
        if (!observation) throw new HttpError(404, '待纠正的识别字段不存在')
        next.corrections.push(correction); Object.assign(next, reconcileTask(next))
      }, correction.reason)
      response.json({ task })
    } catch (error) { next(error) }
  })
  app.post('/api/tasks/:id/ignore', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest); const body = objectBody(request.body); const fileId = requiredString(body.fileId, '材料 ID', 100); const reason = requiredString(body.reason, '忽略原因')
      const task = repository.mutate(actor, param(request, 'id'), revision(body.revision), 'material.ignored', 'content', (next) => { material(next, fileId).ignoredReason = reason; Object.assign(next, reconcileTask(next)) }, reason)
      response.json({ task })
    } catch (error) { next(error) }
  })
  app.post('/api/tasks/:id/complete', asyncRoute(async (request, response) => {
      const actor = requireActor(request as AuthenticatedRequest); const body = objectBody(request.body); const taskId = param(request, 'id'); const expected = revision(body.revision)
      const current = repository.get(actor, taskId)
      if (current.revision !== expected) throw new HttpError(409, '任务已被更新，请刷新后重试')
      if (!current.checks.every((check) => check.sources.every((source) => options.store.has(taskId, source.fileId, `evidence-${source.evidence.id}.png`)))) throw new HttpError(409, '证据截图缺失，请重试材料识别')
      const task = repository.mutate(actor, taskId, expected, 'task.completed', 'human', (next) => {
        const active = next.materials.filter((item) => !item.ignoredReason && !next.materials.some((candidate) => candidate.supersedes === item.id))
        if (active.some((item) => item.status !== 'ready')) throw new HttpError(409, '仍有材料未处理完成')
        if (next.blockers.length) throw new HttpError(409, `仍有待处理事项：${next.blockers[0]}`)
        if (!next.batches.length || next.checks.length !== next.batches.length * 4) throw new HttpError(409, '核心核对项尚未齐全')
        if ((next.driverChecks ?? []).some((check) => check.status !== 'consistent')) throw new HttpError(409, '司机信息存在不一致或缺少证据')
        if (next.checks.some((check) => check.status !== 'consistent')) throw new HttpError(409, '仍有不一致或缺少证据的核对项')
        if (next.checks.some((check) => check.problem)) throw new HttpError(409, '仍有人工标记的问题')
        if (next.checks.some((check) => check.confirmed?.revision !== next.revision)) throw new HttpError(409, '请逐项确认当前版本的全部核对结果')
        next.completedAt = new Date().toISOString(); next.status = 'complete'
      })
      response.json({ task })
  }))

  app.get('/api/tasks/:id/files/:fileId/original', asyncRoute(async (request, response) => {
    const task = repository.get(requireActor(request as AuthenticatedRequest), param(request, 'id')); const source = material(task, param(request, 'fileId')); const data = options.store.get(task.id, source.id, 'original')
    if (!data) throw new HttpError(404, '原件不存在或会话已结束')
    response.set('Content-Type', source.mimeType).set('Cache-Control', 'private, no-store').set('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(source.name)}`).send(data)
  }))
  app.get('/api/tasks/:id/files/:fileId/pages/:page.png', asyncRoute(async (request, response) => {
    const task = repository.get(requireActor(request as AuthenticatedRequest), param(request, 'id')); const source = material(task, param(request, 'fileId')); const page = Number(param(request, 'page'))
    if (!Number.isInteger(page) || page < 1 || page > source.pages) throw new HttpError(404, '原件页面不存在')
    const data = options.store.get(task.id, source.id, `page-${page}.png`); if (!data) throw new HttpError(404, '原件页面不存在或会话已结束')
    response.type('png').set('Cache-Control', 'private, no-store').send(data)
  }))
  app.get('/api/tasks/:id/files/:fileId/evidence/:evidenceId.png', asyncRoute(async (request, response) => {
    const task = repository.get(requireActor(request as AuthenticatedRequest), param(request, 'id')); const source = material(task, param(request, 'fileId')); const evidence = checkEvidence(task, source.id, param(request, 'evidenceId'))
    if (evidence.fileId !== source.id) throw new HttpError(404, '证据截图不存在')
    const data = options.store.get(task.id, source.id, `evidence-${evidence.id}.png`); if (!data) throw new HttpError(404, '证据截图不存在或会话已结束')
    response.type('png').set('Cache-Control', 'private, no-store').send(data)
  }))

  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    void _next
    if (error instanceof multer.MulterError) { const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400; response.status(status).json({ message: error.code === 'LIMIT_FILE_SIZE' ? '单个文件不能超过 20 MiB' : '上传内容超过限制或格式无效' }); return }
    const entityError = error && typeof error === 'object' && 'type' in error ? String((error as { type?: unknown }).type) : ''
    if (entityError === 'entity.parse.failed' || entityError === 'entity.too.large') { response.status(entityError === 'entity.too.large' ? 413 : 400).json({ message: entityError === 'entity.too.large' ? '请求内容过大' : '请求内容格式无效' }); return }
    const status = error instanceof HttpError ? error.status : 500
    if (status >= 500) console.error('buttercheck.request_failed', error)
    response.status(status).json({ message: error instanceof Error && status < 500 ? error.message : '为了黄油！服务暂时不可用' })
  })
  return app
}
