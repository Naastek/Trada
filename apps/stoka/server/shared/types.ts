import type { Pool, QueryResult, QueryResultRow } from 'pg'

export type Role =
  | 'admin'
  | 'planner'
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

export type TransactionClient = Queryable & { release: () => void }

export type TransactionCapable = Queryable & {
  connect: () => Promise<TransactionClient>
}

export type CurrentUser = {
  id: string
  username: string
  displayName: string
  role: Role
}

export type AppContext = {
  pool: Queryable
  sessionStore?: unknown
}
