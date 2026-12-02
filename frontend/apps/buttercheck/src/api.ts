import { createBrowserTransport } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import {
  refreshPassAuthSession as sharedRefreshPassAuthSession,
  revokePassAuthSession as sharedRevokePassAuthSession,
} from '../../../integrations/passAuthSession'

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

export type SessionSnapshot = { actor: Actor; tasks: Task[]; sessionGeneration: number }
export type StartedSessionSnapshot = Omit<SessionSnapshot, 'sessionGeneration'> & { sessionGeneration: number }
function generationHeaders(generation: number) {
  if (!Number.isInteger(generation) || generation <= 0) throw new ApiError('当前核对会话已失效，请重新开始。', 409)
  return { 'X-Buttercheck-Generation': String(generation) }
}

const transport = createBrowserTransport({
  apiBasePath: root,
  pathMode: 'relative',
  jsonContentType: 'always',
  ignoreErrorBodyOn5xx: true,
  defaultErrorMessage: '操作未完成，请重试。',
  shouldNotifySessionExpired: (path, response) => response.status === 401 && path !== '/session',
  onSessionExpired: notifyExpired,
  onErrorResponse: ({ response, message }) => new ApiError(message, response.status),
})

async function request<T>(path: string, init: RequestInit = {}, generation?: number) {
  try {
    return await transport.requestJson<T>(path, {
      ...init,
      headers: { ...(generation === undefined ? {} : generationHeaders(generation)), ...init.headers },
    })
  } catch (error) {
    if (error instanceof ApiError) notifyWorkspaceInvalid(error.status, error.message, generation)
    throw error
  }
}

const MAX_PROTECTED_BLOB_CACHE_ENTRIES = 60
const protectedBlobCache = new Map<string, Blob>()

function protectedBlobCacheKey(path: string, generation: number) {
  return `${generation}:${resolveResourceUrl(path)}`
}

export function readCachedProtectedBlob(path: string, generation: number): Blob | null {
  try {
    return protectedBlobCache.get(protectedBlobCacheKey(path, generation)) ?? null
  } catch {
    return null
  }
}

export function clearProtectedBlobCache(): void {
  protectedBlobCache.clear()
}

export async function protectedBlob(path: string, generation: number) {
  const url = resolveResourceUrl(path)
  const key = `${generation}:${url}`
  const cached = protectedBlobCache.get(key)
  if (cached) return cached
  try {
    const blob = await transport.requestBlob(url, { headers: generationHeaders(generation) }, '证据加载失败，请重试。')
    if (protectedBlobCache.size >= MAX_PROTECTED_BLOB_CACHE_ENTRIES) {
      const oldest = protectedBlobCache.keys().next().value
      if (oldest !== undefined) protectedBlobCache.delete(oldest)
    }
    protectedBlobCache.set(key, blob)
    return blob
  } catch (error) {
    if (error instanceof ApiError) notifyWorkspaceInvalid(error.status, error.message, generation)
    throw error
  }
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
    try {
      await transport.requestRaw('/session', {
        method: 'DELETE',
        keepalive,
        headers: generationHeaders(generation),
      }, '清除当前核对失败，请重试退出。')
    } catch (error) {
      if (error instanceof ApiError) notifyWorkspaceInvalid(error.status, error.message, generation)
      throw error
    }
  },
  refreshPassAuthSession: (signal: AbortSignal) => sharedRefreshPassAuthSession({
    signal,
    onExpired: notifyExpired,
    throwOnError: true,
    errorMessage: '会话检查失败，请重试。',
    createError: (message, status) => new ApiError(message, status),
  }),
  logout: () => sharedRevokePassAuthSession({
    fallbackMessage: '退出登录失败，请重试。',
    createError: (message, status) => new ApiError(message, status),
  }),
}

function mutate(id: string, action: string, body: object, generation: number) {
  return request<{ task: Task }>(`/tasks/${encodeURIComponent(id)}/${action}`, { method: 'POST', body: JSON.stringify(body) }, generation)
}
