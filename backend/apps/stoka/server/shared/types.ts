import type { Pool, QueryResult, QueryResultRow } from 'pg'
import type { PermissionDebugContext, ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'

export type Role =
  | 'admin'
  | 'planner'
  | 'sales_assistant'
  | 'key_account'
  | 'upstream_china'
  | 'upstream_singapore'
  | 'dashboard_viewer'

export type PoolLike = Pick<Pool, 'query'>

export type Queryable = {
  query<T extends QueryResultRow = QueryResultRow>(
    text: string,
    values?: unknown[],
  ): Promise<QueryResult<T>>
}

export type TransactionClient = Queryable & { release: (error?: unknown) => void }

export type TransactionCapable = Queryable & {
  connect: () => Promise<TransactionClient>
}

export type CurrentUser = {
  id: string
  username: string
  displayName: string
  role: Role
  roleLabel?: string
  isPlatformAdmin?: boolean
  permissionDebug?: PermissionDebugContext
  readonlyPreview?: ReadOnlyPreviewContext
}

export type PlatformAuthRequestContext = {
  accountId: string
  sessionFingerprint: string
}

export type AppContext = {
  pool: Queryable
  sessionStore?: unknown
}
