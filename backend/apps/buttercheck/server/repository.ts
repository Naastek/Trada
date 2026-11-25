import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { createCapabilityPermissions, type CapabilityPermissions } from './capabilityPermissions.js'
import { randomInt, randomUUID } from 'node:crypto'

import { HttpError } from './httpError.js'
import type { Actor, Audit, Material, Task } from './types.js'

export interface SessionActor extends Actor { sessionId: string; requestGeneration?: number }
export interface ExtractionJob { id: string; taskId: string; fileId: string; sessionId: string; generation: number; attempts: number }
export interface NewMaterial extends Material { jobId: string }
export interface RepositoryOptions { permissionSqlitePath?: string; idleTtlMs?: number; onRemoveTask?: (taskId: string) => void; onRemoveSession?: (sessionId: string) => void; now?: () => number }
export interface Repository {
  permissions: CapabilityPermissions
  close(): void
  touch(actor: SessionActor): void
  startSession(actor: SessionActor, expectedGeneration: number): number
  currentGeneration(actor: SessionActor): number
  peekSession(actor: SessionActor): { sessionGeneration: number; tasks: Task[] }
  assertRequestGeneration(actor: SessionActor): number
  clearSession(actor: SessionActor): void
  clearSessionId(sessionId: string): void
  list(actor: SessionActor): Task[]
  get(actor: SessionActor, id: string): Task
  getSystem(job: ExtractionJob): Task | null
  create(actor: SessionActor, name: unknown): Task
  addMaterials(actor: SessionActor, id: string, revision: unknown, materials: NewMaterial[]): Task
  mutate(actor: SessionActor, id: string, revision: unknown, action: string, kind: 'content' | 'human', change: (task: Task) => void, note?: string): Task
  retry(actor: SessionActor, id: string, revision: unknown, fileId: string): Task
  claimJob(): ExtractionJob | null
  completeJob(job: ExtractionJob, material: Material, reconcile: (task: Task) => Task): void
  failJob(job: ExtractionJob, message: string, reconcile: (task: Task) => Task): void
}

interface SessionState { lastAccess: number; generation: number; taskIds: Set<string> }
interface StoredJob extends ExtractionJob { status: 'pending' | 'running' | 'failed'; createdAt: number }
const DEFAULT_IDLE_TTL_MS = 60 * 60 * 1000
const SYSTEM_ACTOR: Actor = { authUserId: 'system', username: 'system', displayName: 'ButterCheck', isPlatformAdmin: true }
let generationCursor = randomInt(1, 0x800000000000)
const newGeneration = () => {
  generationCursor += 1
  return generationCursor
}

function cleanName(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new HttpError(400, '任务名称必须为 1 到 100 个字符')
  return value.trim()
}
function expectedRevision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 1) throw new HttpError(400, '任务版本无效')
  return value
}
function audit(actor: Actor, action: string, revision: number, note?: string): Audit {
  return { id: randomUUID(), action, actorId: actor.authUserId, actorName: actor.displayName, at: new Date().toISOString(), revision, ...(note ? { note } : {}) }
}
function clone(task: Task): Task { return structuredClone(task) }
function prepareNext(task: Task, actor: Actor, action: string, kind: 'content' | 'human', note?: string): Task {
  const revision = kind === 'content' ? task.revision + 1 : task.revision
  const next = clone(task)
  next.revision = revision
  next.updatedAt = new Date().toISOString()
  if (kind === 'content') {
    delete next.completedAt
    next.status = next.materials.some((material) => material.status === 'processing') ? 'processing' : 'review'
    next.checks = next.checks.map((check) => { const invalidated = { ...check }; delete invalidated.confirmed; return invalidated })
  }
  next.audit = [...next.audit, audit(actor, action, revision, note)]
  return next
}

export function createRepository(options: RepositoryOptions = {}): Repository {
  if (process.env.NODE_ENV !== 'test' && !options.permissionSqlitePath) throw new Error('Buttercheck requires a durable permission database path')
  const permissionDb = openTradaSqlite(options.permissionSqlitePath ?? ':memory:')
  const permissionTables = permissionDb.prepare("select name from sqlite_master where type='table' and name not like 'sqlite_%'").all().map(row => row.name)
  if ((['production', 'staging'].includes(process.env.NODE_ENV ?? '') && permissionTables.length !== 2) || permissionTables.some(name => !['buttercheck_capability_overrides', 'buttercheck_capability_audit'].includes(String(name))) || (permissionTables.length !== 0 && permissionTables.length !== 2)) {
    permissionDb.close(); throw new Error('Buttercheck permission database identity mismatch')
  }
  const permissions = createCapabilityPermissions(permissionDb)
  const tasks = new Map<string, Task>()
  const taskSessions = new Map<string, string>()
  const sessions = new Map<string, SessionState>()
  const jobs = new Map<string, StoredJob>()
  const idleTtlMs = Math.min(options.idleTtlMs ?? DEFAULT_IDLE_TTL_MS, DEFAULT_IDLE_TTL_MS)
  const now = options.now ?? Date.now

  function removeSession(sessionId: string) {
    const state = sessions.get(sessionId)
    if (!state) return
    if (state) for (const taskId of state.taskIds) {
      tasks.delete(taskId)
      taskSessions.delete(taskId)
      options.onRemoveTask?.(taskId)
    }
    for (const [jobId, job] of jobs) if (job.sessionId === sessionId) jobs.delete(jobId)
    sessions.delete(sessionId)
    options.onRemoveSession?.(sessionId)
  }
  function pruneExpired() {
    const cutoff = now() - idleTtlMs
    for (const [sessionId, state] of sessions) if (state.lastAccess <= cutoff) removeSession(sessionId)
  }
  function session(actor: SessionActor, refresh = true): SessionState {
    pruneExpired()
    let state = sessions.get(actor.sessionId)
    if (actor.requestGeneration !== undefined) {
      if (!state || state.generation !== actor.requestGeneration) throw new HttpError(409, '当前核对页面已失效，请重新开始')
      if (refresh) state.lastAccess = now()
      return state
    }
    if (!state) {
      state = { lastAccess: now(), generation: newGeneration(), taskIds: new Set() }
      sessions.set(actor.sessionId, state)
    } else if (refresh) state.lastAccess = now()
    return state
  }
  function owned(actor: SessionActor, id: string): Task {
    session(actor)
    const task = tasks.get(id)
    if (!task || taskSessions.get(id) !== actor.sessionId) throw new HttpError(404, '核对任务不存在或会话已结束')
    return task
  }
  function update(actor: SessionActor, id: string, revision: unknown, action: string, kind: 'content' | 'human', change: (task: Task) => void, note?: string): Task {
    const current = owned(actor, id)
    if (current.revision !== expectedRevision(revision)) throw new HttpError(409, '任务已被更新，请刷新后重试')
    const next = prepareNext(current, actor, action, kind, note)
    change(next)
    tasks.set(id, next)
    return clone(next)
  }
  function activeJob(job: ExtractionJob): StoredJob | null {
    pruneExpired()
    const stored = jobs.get(job.id)
    const state = sessions.get(job.sessionId)
    return stored && state && stored.status === 'running' && stored.generation === state.generation && stored.generation === job.generation && tasks.has(job.taskId) ? stored : null
  }
  const expiryTimer = setInterval(pruneExpired, Math.min(60_000, Math.max(1_000, Math.floor(idleTtlMs / 4))))
  expiryTimer.unref()

  return {
    permissions,
    close() { clearInterval(expiryTimer); for (const sessionId of [...sessions.keys()]) removeSession(sessionId); permissionDb.close() },
    touch(actor) { session(actor) },
    startSession(actor, expectedGeneration) {
      pruneExpired()
      if (!Number.isInteger(expectedGeneration) || expectedGeneration < 0) throw new HttpError(400, '开始核对请求无效')
      const current = sessions.get(actor.sessionId)?.generation ?? 0
      if (current !== expectedGeneration) throw new HttpError(409, '当前核对页面已失效，请重新开始')
      removeSession(actor.sessionId)
      let generation = newGeneration()
      while (generation === current) generation = newGeneration()
      sessions.set(actor.sessionId, { lastAccess: now(), generation, taskIds: new Set() })
      return generation
    },
    currentGeneration(actor) { return session(actor).generation },
    peekSession(actor) {
      pruneExpired()
      const state = sessions.get(actor.sessionId)
      if (!state) return { sessionGeneration: 0, tasks: [] }
      const visible = [...state.taskIds].map((id) => tasks.get(id)).filter((task): task is Task => Boolean(task)).map(clone).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id))
      return { sessionGeneration: state.generation, tasks: visible }
    },
    assertRequestGeneration(actor) {
      if (actor.requestGeneration === undefined) throw new HttpError(409, '当前核对页面尚未开始，请重新开始')
      return session(actor).generation
    },
    clearSession(actor) { if (actor.requestGeneration !== undefined) session(actor); removeSession(actor.sessionId) },
    clearSessionId(sessionId) { if (sessionId && sessions.has(sessionId)) removeSession(sessionId) },
    list(actor) { const state = session(actor); return [...state.taskIds].map((id) => tasks.get(id)).filter((task): task is Task => Boolean(task)).map(clone).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id)) },
    get(actor, id) { return clone(owned(actor, id)) },
    getSystem(job) { const stored = activeJob(job); return stored ? clone(tasks.get(stored.taskId)!) : null },
    create(actor, name) {
      const state = session(actor); const timestamp = new Date().toISOString(); const id = randomUUID()
      const task: Task = { id, name: cleanName(name), ownerId: actor.authUserId, revision: 1, createdAt: timestamp, updatedAt: timestamp, status: 'review', materials: [], batches: [], checks: [], associations: [], corrections: [], audit: [audit(actor, 'task.created', 1)], blockers: ['尚未上传材料'] }
      tasks.set(id, task); taskSessions.set(id, actor.sessionId); state.taskIds.add(id)
      return clone(task)
    },
    addMaterials(actor, id, revision, materials) {
      if (!materials.length) throw new HttpError(400, '请上传文件')
      const state = session(actor); const current = owned(actor, id)
      if (current.revision !== expectedRevision(revision)) throw new HttpError(409, '任务已被更新，请刷新后重试')
      const next = prepareNext(current, actor, 'materials.uploaded', 'content', `上传 ${materials.length} 个文件`)
      next.materials.push(...materials.map((entry) => { const stored = { ...entry } as Partial<NewMaterial>; delete stored.jobId; return stored as Material }))
      next.status = 'processing'; next.blockers = ['材料处理中']; tasks.set(id, next)
      const createdAt = now()
      for (const material of materials) jobs.set(material.jobId, { id: material.jobId, taskId: id, fileId: material.id, sessionId: actor.sessionId, generation: state.generation, attempts: 0, status: 'pending', createdAt })
      return clone(next)
    },
    mutate: update,
    retry(actor, id, revision, fileId) {
      const state = session(actor); const current = owned(actor, id)
      if (current.revision !== expectedRevision(revision)) throw new HttpError(409, '任务已被更新，请刷新后重试')
      const source = current.materials.find((item) => item.id === fileId)
      if (!source) throw new HttpError(404, '材料不存在')
      if (source.status !== 'failed') throw new HttpError(409, '仅处理失败的材料可以重试')
      const stored = [...jobs.values()].find((job) => job.taskId === id && job.fileId === fileId)
      if (!stored) throw new HttpError(409, '材料处理任务不存在')
      const next = prepareNext(current, actor, 'material.retry', 'content', source.name); const target = next.materials.find((item) => item.id === fileId)!
      target.status = 'processing'; delete target.error; next.status = 'processing'; next.blockers = ['材料处理中']; tasks.set(id, next)
      stored.status = 'pending'; stored.generation = state.generation
      return clone(next)
    },
    claimJob() {
      pruneExpired()
      const job = [...jobs.values()].filter((candidate) => candidate.status === 'pending').sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id))[0]
      if (!job) return null
      const state = sessions.get(job.sessionId)
      if (!state || state.generation !== job.generation || !tasks.has(job.taskId)) { jobs.delete(job.id); return this.claimJob() }
      job.status = 'running'; job.attempts += 1
      return { id: job.id, taskId: job.taskId, fileId: job.fileId, sessionId: job.sessionId, generation: job.generation, attempts: job.attempts }
    },
    completeJob(job, material, reconcile) {
      const stored = activeJob(job); if (!stored) return
      const current = tasks.get(job.taskId)!; const next = prepareNext(current, SYSTEM_ACTOR, 'material.processed', 'content'); const index = next.materials.findIndex((item) => item.id === job.fileId)
      if (index < 0) { jobs.delete(job.id); return }
      next.materials[index] = material; const result = reconcile(next); result.status = result.materials.some((item) => item.status === 'processing') ? 'processing' : 'review'; tasks.set(job.taskId, result); jobs.delete(job.id)
    },
    failJob(job, message, reconcile) {
      const stored = activeJob(job); if (!stored) return
      const current = tasks.get(job.taskId)!; const next = prepareNext(current, SYSTEM_ACTOR, 'material.failed', 'content'); const source = next.materials.find((item) => item.id === job.fileId)
      if (!source) { jobs.delete(job.id); return }
      source.status = 'failed'; source.error = message; const result = reconcile(next); result.status = result.materials.some((item) => item.status === 'processing') ? 'processing' : 'review'; tasks.set(job.taskId, result); stored.status = 'failed'
    },
  }
}
