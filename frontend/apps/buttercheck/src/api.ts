import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

export type DocumentKind = 'delivery' | 'quarantine' | 'coa' | 'customs' | 'seals' | 'driver' | 'other'
export type CheckStatus = 'consistent' | 'conflict' | 'missing' | 'unlinked' | 'failed'
export type CheckField = 'bill' | 'date' | 'batch' | 'seals' | 'driverName' | 'driverPhone' | 'vehiclePlate'
export type DriverField = Extract<CheckField, 'driverName' | 'driverPhone' | 'vehiclePlate'>
export type Region = { text: string; x: number; y: number; width: number; height: number }
export type Evidence = { id: string; fileId: string; page: number; x: number; y: number; width: number; height: number; pageWidth: number; pageHeight: number; imageUrl: string; pageUrl: string }
export type Observation = { field: CheckField; raw: string; value: string; evidence: Evidence }
export type DocumentRow = { id: string; batch?: Observation; date?: Observation; bill?: Observation; seals?: Observation; driverName?: Observation; driverPhone?: Observation; vehiclePlate?: Observation }
export type Material = { id: string; name: string; digest: string; mimeType: string; kind: DocumentKind; status: 'processing' | 'ready' | 'failed'; error?: string; pages: number; rows: DocumentRow[]; observations: Observation[]; driverObservations?: Observation[]; originalUrl: string; textContent?: string; supplementalFields?: Array<{ label: string; value: string; field?: DriverField }>; supersedes?: string; ignoredReason?: string }
export type SourceValue = { label: string; fileId: string; raw: string; value: string; evidence: Evidence }
export type Check = { id: string; batchId: string; field: CheckField; label: string; status: CheckStatus; message: string; sources: SourceValue[]; confirmed?: { actorId: string; actorName: string; at: string; revision: number }; problem?: string }
export type SupplementalCheck = { id: string; field: CheckField; label: string; status: CheckStatus; message: string; sources: Array<{ fileId: string; label: string; raw: string; value: string; evidence?: Evidence }> }
export type Batch = { id: string; number: string; date: string; rowIds: string[]; candidates: Array<{ fileId: string; rowId: string; kind: DocumentKind; batch: string; date: string }> }
export type Association = { batchId: string; kind: 'coa' | 'quarantine' | 'customs'; fileId: string; rowId: string }
export type Correction = { fileId: string; rowId?: string; field: CheckField; value: string; reason: string }
export type Audit = { id: string; action: string; actorId: string; actorName: string; at: string; revision: number; note?: string }
export type Task = { id: string; name: string; ownerId: string; revision: number; createdAt: string; updatedAt: string; completedAt?: string; status: 'processing' | 'review' | 'complete'; materials: Material[]; batches: Batch[]; checks: Check[]; driverChecks?: SupplementalCheck[]; associations: Association[]; corrections: Correction[]; audit: Audit[]; blockers: string[] }
export type Actor = { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean }

export class ApiError extends Error { constructor(message: string, readonly status: number) { super(message) } }
export const BUTTERCHECK_SESSION_EXPIRED_EVENT = 'buttercheck:session-expired'
export const BUTTERCHECK_WORKSPACE_INVALID_EVENT = 'buttercheck:workspace-invalid'
export const BUTTERCHECK_TOAST_EVENT = 'buttercheck:toast'
const root = TRADA_API_BASE_PATHS.buttercheck.replace(/\/$/, '')

function notifyExpired() { window.dispatchEvent(new Event(BUTTERCHECK_SESSION_EXPIRED_EVENT)) }
function notifyWorkspaceInvalid(status: number, message: string, generation?: number) {
  if (status === 409 && Number.isInteger(generation) && generation! > 0 && (message === '当前核对页面已失效，请重新开始' || message === '当前核对页面尚未开始，请重新开始')) window.dispatchEvent(new CustomEvent(BUTTERCHECK_WORKSPACE_INVALID_EVENT, { detail: { generation } }))
}
function messageFrom(body: unknown, fallback: string) {
  return typeof body === 'object' && body !== null && 'message' in body && typeof body.message === 'string' && body.message.trim() ? body.message : fallback
}

export type SessionSnapshot = { actor: Actor; tasks: Task[]; sessionGeneration: number }
export type StartedSessionSnapshot = Omit<SessionSnapshot, 'sessionGeneration'> & { sessionGeneration: number }
function generationHeaders(generation: number) {
  if (!Number.isInteger(generation) || generation <= 0) throw new ApiError('当前核对会话已失效，请重新开始。', 409)
  return { 'X-Buttercheck-Generation': String(generation) }
}

async function request<T>(path: string, init: RequestInit = {}, generation?: number) {
  const isForm = init.body instanceof FormData
  const response = await fetch(`${root}${path}`, {
    ...init,
    credentials: 'include',
    headers: { ...(isForm ? {} : { 'content-type': 'application/json' }), accept: 'application/json', ...(generation === undefined ? {} : generationHeaders(generation)), ...init.headers },
  })
  if (!response.ok) {
    if (response.status === 401) notifyExpired()
    const body = response.status < 500 ? await response.json().catch(() => null) : null
    const message = messageFrom(body, '操作未完成，请重试。')
    notifyWorkspaceInvalid(response.status, message, generation)
    throw new ApiError(message, response.status)
  }
  return response.status === 204 ? undefined as T : response.json() as Promise<T>
}

export async function protectedBlob(path: string, generation: number) {
  const response = await fetch(resolveResourceUrl(path), { credentials: 'include', headers: generationHeaders(generation) })
  if (!response.ok) {
    if (response.status === 401) notifyExpired()
    const body = response.status < 500 ? await response.json().catch(() => null) : null
    const message = messageFrom(body, '证据加载失败，请重试。')
    notifyWorkspaceInvalid(response.status, message, generation)
    throw new ApiError(message, response.status)
  }
  return response.blob()
}

export function resolveResourceUrl(path: string) {
  if (/^(?:https?:)?\/\//.test(path)) throw new ApiError('证据地址无效。', 400)
  if (path.startsWith('/api/')) return `${root}${path.slice(4)}`
  if (path.startsWith('/')) return `${root}${path}`
  return `${root}/${path.replace(/^\//, '')}`
}

export const buttercheckApi = {
  startSession: (expectedGeneration: number) => request<StartedSessionSnapshot>('/session/start', { method: 'POST', body: JSON.stringify({ expectedGeneration }) }),
  bootstrap: () => request<SessionSnapshot>('/bootstrap'),
  task: (id: string, generation: number) => request<{ task: Task }>(`/tasks/${encodeURIComponent(id)}`, {}, generation),
  create: (name: string, generation: number) => request<{ task: Task }>('/tasks', { method: 'POST', body: JSON.stringify({ name }) }, generation),
  upload: (id: string, revision: number, files: File[], generation: number, supersedes?: string) => {
    const form = new FormData()
    files.forEach((file) => form.append('files', file))
    form.set('revision', String(revision))
    if (supersedes) form.set('supersedes', supersedes)
    return request<{ task: Task }>(`/tasks/${encodeURIComponent(id)}/files`, { method: 'POST', body: form }, generation)
  },
  retry: (id: string, revision: number, fileId: string, generation: number) => mutate(id, 'retry', { revision, fileId }, generation),
  confirm: (id: string, revision: number, checkId: string, generation: number) => mutate(id, 'confirm', { revision, checkId }, generation),
  problem: (id: string, revision: number, checkId: string, note: string, generation: number) => mutate(id, 'problem', { revision, checkId, note }, generation),
  associate: (id: string, revision: number, batchId: string, kind: DocumentKind, fileId: string, rowId: string, generation: number) => mutate(id, 'associate', { revision, batchId, kind, fileId, rowId }, generation),
  correct: (id: string, revision: number, fileId: string, rowId: string | undefined, field: CheckField, value: string, reason: string, generation: number) => mutate(id, 'correct', { revision, fileId, rowId, field, value, reason }, generation),
  ignore: (id: string, revision: number, fileId: string, reason: string, generation: number) => mutate(id, 'ignore', { revision, fileId, reason }, generation),
  complete: (id: string, revision: number, generation: number) => mutate(id, 'complete', { revision }, generation),
  async clearSession(generation: number, { keepalive = false }: { keepalive?: boolean } = {}) {
    const response = await fetch(`${root}/session`, { method: 'DELETE', credentials: 'include', keepalive, headers: { accept: 'application/json', ...generationHeaders(generation) } })
    if (!response.ok) {
      const body = response.status < 500 ? await response.json().catch(() => null) : null
      const message = messageFrom(body, '清除当前核对失败，请重试退出。')
      notifyWorkspaceInvalid(response.status, message, generation)
      throw new ApiError(message, response.status)
    }
  },
  async refreshPassAuthSession(signal: AbortSignal) {
    const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/me`, { credentials: 'include', headers: { accept: 'application/json' }, signal })
    if (response.status === 401) { notifyExpired(); return }
    if (!response.ok) throw new ApiError('会话检查失败，请重试。', response.status)
    if (!(await response.json() as { account?: unknown }).account) notifyExpired()
  },
  async logout() {
    const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, { method: 'POST', credentials: 'include' })
    if (!response.ok) throw new ApiError('退出登录失败，请重试。', response.status)
  },
}

function mutate(id: string, action: string, body: object, generation: number) {
  return request<{ task: Task }>(`/tasks/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) }, generation)
}
