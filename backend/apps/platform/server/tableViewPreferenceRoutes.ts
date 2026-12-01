import type express from 'express'
import type { AuthenticatedRequest } from './createAppTypes.js'
import type { PlatformRepository } from './db/repository.js'
import { isValidTableId, validateTableViewPayload } from './db/tableViewPreference.js'

export class TableViewPreferenceHttpError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message)
  }
}

/** The expected identity is a precondition; only the authenticated cookie selects the account. */
function requireExpectedAccount(request: AuthenticatedRequest, accountId: string) {
  const expected = request.headers['x-trada-expected-account']
  const headerCount = request.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === 'x-trada-expected-account',
  ).length
  if (headerCount !== 1 || typeof expected !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(expected)) {
    throw new TableViewPreferenceHttpError(400, '预期账号标识无效')
  }
  if (expected !== accountId) {
    throw new TableViewPreferenceHttpError(401, '登录身份已变化，请重新登录', 'SESSION_IDENTITY_CHANGED')
  }
}

function requireExpectedRevision(request: AuthenticatedRequest): number {
  const expected = request.headers['x-trada-table-view-revision']
  const headerCount = request.rawHeaders.filter(
    (value, index) => index % 2 === 0 && value.toLowerCase() === 'x-trada-table-view-revision',
  ).length
  if (headerCount !== 1 || typeof expected !== 'string' || !/^(0|[1-9][0-9]*)$/.test(expected)) {
    throw new TableViewPreferenceHttpError(400, '表格视图版本无效')
  }
  const revision = Number(expected)
  if (!Number.isSafeInteger(revision)) {
    throw new TableViewPreferenceHttpError(400, '表格视图版本无效')
  }
  return revision
}

function requireValidTableIdParam(rawTableId: unknown): string {
  if (!isValidTableId(rawTableId)) {
    throw new TableViewPreferenceHttpError(400, '表格标识无效', 'TABLE_VIEW_INVALID_TABLE_ID')
  }
  return rawTableId
}

function rejectReadonlyPreview(request: AuthenticatedRequest) {
  if (request.readonlyPreview) {
    throw new TableViewPreferenceHttpError(403, '只读模拟中不能访问或修改个人表格视图', 'READONLY_PREVIEW_FORBIDDEN')
  }
}

/** Register after the existing authentication, Origin, password and preview guards. */
export function registerTableViewPreferenceRoutes(
  app: express.Express,
  repository: PlatformRepository,
  requireAccount: (request: AuthenticatedRequest) => NonNullable<AuthenticatedRequest['currentAccount']>,
) {
  app.get('/api/auth/preferences/table-views', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const authRequest = request as AuthenticatedRequest
    rejectReadonlyPreview(authRequest)
    const account = requireAccount(authRequest)
    requireExpectedAccount(authRequest, account.id)
    response.json({ items: repository.listTableViewPreferences(account.id) })
  })

  app.get('/api/auth/preferences/table-views/:tableId', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const authRequest = request as AuthenticatedRequest
    rejectReadonlyPreview(authRequest)
    const account = requireAccount(authRequest)
    requireExpectedAccount(authRequest, account.id)
    const tableId = requireValidTableIdParam(request.params.tableId)
    response.json(repository.getTableViewPreference(account.id, tableId))
  })

  app.put('/api/auth/preferences/table-views/:tableId', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const authRequest = request as AuthenticatedRequest
    rejectReadonlyPreview(authRequest)
    const account = requireAccount(authRequest)
    requireExpectedAccount(authRequest, account.id)
    const tableId = requireValidTableIdParam(request.params.tableId)
    const expectedRevision = requireExpectedRevision(authRequest)
    const validated = validateTableViewPayload(request.body)
    if (!validated.ok) {
      throw new TableViewPreferenceHttpError(
        validated.code === 'TABLE_VIEW_PAYLOAD_TOO_LARGE' ? 413 : 400,
        validated.message,
        validated.code,
      )
    }

    const result = repository.setTableViewPreference(
      account.id,
      tableId,
      validated.schemaVersion,
      validated.stateJson,
      expectedRevision,
    )
    if (!result.ok) {
      if (result.reason === 'conflict') {
        throw new TableViewPreferenceHttpError(409, '表格视图已变化，请重新读取后再试', 'TABLE_VIEW_REVISION_CONFLICT')
      }
      if (result.reason === 'table_limit_exceeded') {
        throw new TableViewPreferenceHttpError(400, '已保存的表格视图数量达到上限', 'TABLE_VIEW_TABLE_LIMIT_EXCEEDED')
      }
      throw new TableViewPreferenceHttpError(401, '账号状态不可用，请重新登录')
    }
    response.json(result.snapshot)
  })

  app.delete('/api/auth/preferences/table-views/:tableId', (request, response) => {
    response.set('Cache-Control', 'no-store')
    const authRequest = request as AuthenticatedRequest
    rejectReadonlyPreview(authRequest)
    const account = requireAccount(authRequest)
    requireExpectedAccount(authRequest, account.id)
    const tableId = requireValidTableIdParam(request.params.tableId)
    const expectedRevision = requireExpectedRevision(authRequest)

    const result = repository.deleteTableViewPreference(account.id, tableId, expectedRevision)
    if (!result.ok) {
      if (result.reason === 'conflict') {
        throw new TableViewPreferenceHttpError(409, '表格视图已变化，请重新读取后再试', 'TABLE_VIEW_REVISION_CONFLICT')
      }
      throw new TableViewPreferenceHttpError(401, '账号状态不可用，请重新登录')
    }
    response.json(result.snapshot)
  })
}
