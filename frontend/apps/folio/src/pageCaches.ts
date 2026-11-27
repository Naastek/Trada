import { createSessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import type { HistoryChange } from './api'
import type { FolioTask, TaskCounts } from './taskApi'

const TTL_MS = 10 * 60 * 1000

export const folioHistoryDefaultCache = createSessionSwrCache<{
  changes: HistoryChange[]
  nextCursor?: string
}>({
  key: 'folio.history.default.v1',
  ttlMs: TTL_MS,
})

export const folioTasksDefaultCache = createSessionSwrCache<{
  tasks: FolioTask[]
  counts: TaskCounts
  nextCursor?: string
}>({
  key: 'folio.tasks.default.v1',
  ttlMs: TTL_MS,
})
