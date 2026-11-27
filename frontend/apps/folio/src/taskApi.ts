import { folioConditionalGet, folioRequest } from './api'
import { folioTasksDefaultCache } from './pageCaches'

export type FolioTaskType = 'feishu_conflict' | 'projection_exception'
export type FolioTaskStatus = 'unassigned' | 'pending' | 'resolved'
export type FolioTaskActor = { authUserId: string; displayName: string | null }
export type FolioTaskEvent = {
  id: string
  action: 'created' | 'assigned' | 'transferred' | 'resolved'
  actor: FolioTaskActor
  createdAt: string
  note?: string | null
  details?: { fromAssignee?: { id: string; displayName: string | null } | null; toAssignee?: { id: string; displayName: string | null }; choice?: 'local' | 'external' | 'folio' | 'source' }
}
export type FolioTaskComparison = {
  fieldName?: string
  localValue?: unknown
  externalValue?: unknown
  baselineValue?: unknown
  current?: unknown
  desired?: unknown
  expected?: unknown
}
export type FolioTask = {
  id: string
  type: FolioTaskType
  status: FolioTaskStatus
  kind: string
  label: string
  recordId: string | null
  recordKind: string | null
  assignee: { id: string; displayName: string | null } | null
  version: number
  createdAt: string
  updatedAt: string
  resolvedAt: string | null
  events: FolioTaskEvent[]
  readAt: string | null
  underlying: FolioTaskComparison | null
}
export type TaskCounts = { pending: number; unread: number }
export type TaskPage = { tasks: FolioTask[]; counts: TaskCounts; nextCursor?: string }
export type TaskAssignee = { id: string; displayName: string | null }

export function list(input: { status?: FolioTaskStatus; assigneeAuthUserId?: string; cursor?: string; limit?: number } = {}) {
  const search = new URLSearchParams()
  if (input.status) search.set('status', input.status)
  if (input.assigneeAuthUserId) search.set('assigneeAuthUserId', input.assigneeAuthUserId)
  if (input.cursor) search.set('cursor', input.cursor)
  if (input.limit) search.set('limit', String(input.limit))
  if (search.size === 0) {
    return folioConditionalGet<TaskPage>('/tasks', folioTasksDefaultCache)
  }
  return folioRequest<TaskPage>(`/tasks?${search}`)
}

export function assignees(taskId: string) {
  return folioRequest<{ assignees: TaskAssignee[] }>(`/tasks/${encodeURIComponent(taskId)}/assignees`)
}

function assignment(path: 'assign' | 'transfer', taskId: string, expectedVersion: number, assigneeAuthUserId: string, note?: string) {
  return folioRequest<{ task: FolioTask }>(`/tasks/${encodeURIComponent(taskId)}/${path}`, {
    method: 'POST',
    body: JSON.stringify({ expectedVersion, assigneeAuthUserId, ...(note?.trim() ? { note: note.trim() } : {}) }),
  })
}

export function assign(taskId: string, expectedVersion: number, assigneeAuthUserId: string, note?: string) {
  return assignment('assign', taskId, expectedVersion, assigneeAuthUserId, note)
}

export function transfer(taskId: string, expectedVersion: number, assigneeAuthUserId: string, note?: string) {
  return assignment('transfer', taskId, expectedVersion, assigneeAuthUserId, note)
}

export function read(taskId: string, expectedVersion: number) {
  return folioRequest<void>(`/tasks/${encodeURIComponent(taskId)}/read`, { method: 'POST', body: JSON.stringify({ expectedVersion }) })
}

export function resolve(taskId: string, expectedVersion: number, choice: 'local' | 'external' | 'folio' | 'source') {
  return folioRequest<{ task: FolioTask; result: unknown }>(`/tasks/${encodeURIComponent(taskId)}/resolve`, {
    method: 'POST',
    body: JSON.stringify({ expectedVersion, choice }),
  })
}
