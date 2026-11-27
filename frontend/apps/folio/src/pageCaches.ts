import { folioHistoryDefaultCache } from '../../../integrations/folioCatalog/api'
import { createSessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import type { FolioTask, TaskCounts } from './taskApi'

export { folioHistoryDefaultCache }

export const folioTasksDefaultCache = createSessionSwrCache<{
  tasks: FolioTask[]
  counts: TaskCounts
  nextCursor?: string
}>({
  key: 'folio.tasks.default.v2',
})
