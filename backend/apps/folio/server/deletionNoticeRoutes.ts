import express from 'express'
import { authorizePassAuthPreviewRequest, parseRequestCookies } from '@trada/backend-kit/passauthRequest'
import { createPlatformModuleAccessVerifier, normalizePlatformModuleAccessError, permissionDebugCookieName } from '@trada/shared/moduleAccess'
import type { AuthOptions, FolioActor } from './auth.js'
import { HttpError } from './httpError.js'

export const DELETION_NOTICE_APPS = ['folio', 'formdesk', 'stoka', 'richer'] as const
export type DeletionNoticeApp = typeof DELETION_NOTICE_APPS[number]
export interface DeletionNoticeActions {
  authorizeFolioRead?(actor: FolioActor): void
  canRestore?: boolean
  list(authUserId: string, app: DeletionNoticeApp): unknown[]
  read(id: string, authUserId: string, app: DeletionNoticeApp): unknown
  restore?(id: string, version: number, actor: Pick<FolioActor, 'authUserId' | 'displayName'>): Promise<unknown>
  bindRestore?(id: string, version: number, externalId: string, actor: Pick<FolioActor, 'authUserId' | 'displayName'>): Promise<unknown>
}

function noticeApp(value: unknown): DeletionNoticeApp {
  if (typeof value !== 'string' || !DELETION_NOTICE_APPS.some(app => app === value)) throw new HttpError(400, '通知所属应用无效')
  return value as DeletionNoticeApp
}

// This grant permits only the minimal notification receipt. It never grants
// access to Folio's catalog, attachments, editing, or source projection APIs.
async function authenticate(request: express.Request, app: DeletionNoticeApp, options: AuthOptions): Promise<FolioActor> {
  if (options.authOverride) return options.authOverride
  if (options.platformAuthMode && options.platformAuthMode !== 'required') throw new HttpError(503, '资料通知需要 PassAuth 认证')
  const cookieName = options.platformSessionCookieName ?? 'passauth_session'
  const cookies = parseRequestCookies(request.headers.cookie)
  if (cookies.passauth_readonly_preview) throw new HttpError(403, '个人资料通知不可在模拟中查看')
  const sessionToken = cookies[cookieName]
  if (!sessionToken) throw new HttpError(401, '请先登录 PassAuth')
  const verify = options.verifyPlatformAccess ?? (options.platformAuthVerifyUrl ? createPlatformModuleAccessVerifier({ endpointBaseUrl: options.platformAuthVerifyUrl, sessionCookieName: cookieName }) : null)
  if (!verify) throw new HttpError(503, 'PassAuth 模块访问校验未配置')
  try {
    const access = await verify({ moduleKey: app, sessionToken, debugToken: cookies[permissionDebugCookieName(app)] })
    authorizePassAuthPreviewRequest({ access, moduleKey: app, method: request.method,
      expectedPreviewId: request.get('x-trada-preview-id') ?? (typeof request.query.readonlyPreview === 'string' ? request.query.readonlyPreview : undefined),
      hasPreviewToken: Boolean(cookies.passauth_readonly_preview), createHttpError: (status, message) => new HttpError(status, message) })
    if (access.moduleKey !== app) throw new HttpError(403, '无权查看该应用的资料通知')
    return { authUserId: access.accountId, username: access.username, displayName: access.displayName?.trim() || access.username, isPlatformAdmin: access.isPlatformAdmin === true, canEdit: false }
  } catch (error) {
    if (error instanceof HttpError) throw error
    const normalized = normalizePlatformModuleAccessError(error)
    throw new HttpError(normalized.status, normalized.message)
  }
}

export function createDeletionNoticeRoutes(actions: DeletionNoticeActions, options: AuthOptions) {
  const router = express.Router()
  router.get('/deletion-notices', async (request, response, next) => {
    try {
      const app = noticeApp(request.query.app)
      const actor = await authenticate(request, app, options)
      if (app === 'folio') actions.authorizeFolioRead?.(actor)
      response.json({ notices: actions.list(actor.authUserId, app), canRestore: actor.isPlatformAdmin && actions.canRestore !== false })
    } catch (error) { next(error) }
  })
  router.post('/deletion-notices/:id/read', async (request, response, next) => {
    try {
      const app = noticeApp(request.query.app)
      const actor = await authenticate(request, app, options)
      if (app === 'folio') actions.authorizeFolioRead?.(actor)
      response.json({ notice: actions.read(String(request.params.id), actor.authUserId, app) })
    } catch (error) { next(error) }
  })
  router.post('/deletions/:id/restore', async (request, response, next) => {
    try {
      const actor = await authenticate(request, 'folio', options)
      if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可恢复资料')
      const version: unknown = request.body?.version
      if (!Number.isSafeInteger(version) || Number(version) < 1) throw new HttpError(400, '资料恢复版本无效')
      if (!actions.restore) throw new HttpError(503, '资料恢复尚未配置')
      response.json({ result: await actions.restore(String(request.params.id), Number(version), { authUserId: actor.authUserId, displayName: actor.displayName }) })
    } catch (error) { next(error) }
  })
  router.post('/deletions/:id/restore-binding', async (request, response, next) => {
    try {
      const actor = await authenticate(request, 'folio', options)
      if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可核对恢复记录')
      const version: unknown = request.body?.version
      const externalId: unknown = request.body?.externalId
      if (!Number.isSafeInteger(version) || Number(version) < 1) throw new HttpError(400, '资料恢复版本无效')
      if (typeof externalId !== 'string' || !/^rec[a-zA-Z0-9]{3,100}$/.test(externalId)) throw new HttpError(400, '飞书记录 ID 无效')
      if (request.body?.confirmed !== true) throw new HttpError(400, '请先在飞书核对这是本次恢复新增的记录')
      if (!actions.bindRestore) throw new HttpError(503, '恢复记录核对尚未配置')
      response.json({ result: await actions.bindRestore(String(request.params.id), Number(version), externalId, { authUserId: actor.authUserId, displayName: actor.displayName }) })
    } catch (error) { next(error) }
  })
  return router
}
