export type FolioSection = 'entities' | 'customerGroups' | 'parties' | 'categories' | 'products'

export type FolioStatusScope = 'all' | 'active' | 'inactive'

export type FolioSortDirection = 'asc' | 'desc'

export type FolioSortState<Field extends string = string> = {
  field: Field
  direction: FolioSortDirection
}

export type FolioSyncSummary = {
  loading: boolean
  error: string
  lastSuccessAt: Date | null
  pendingCount: number
  errorCount: number
}
