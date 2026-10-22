import { SharedIdentityError } from '@trada/feishu-identity'
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, extname, join } from 'node:path'

import express from 'express'
import multer from 'multer'

import { isBrowserHtmlNavigationRequest } from '@trada/shared/httpNavigation'
import { TRADA_INTERNAL_PLATFORM_PATH, tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from '@trada/backend-kit/internalToken'

import { attachActor, requireActor, type AuthOptions, type AuthenticatedRequest } from './auth.js'
import { createPdfConverter, isSupportedContractFile, type PdfConverter } from './documentConverter.js'
import { HttpError } from './httpError.js'
import { runWithPermissionDebug } from './permissionDebugContext.js'
import { roleFromPayload, normalizePermissionOverrides, type SealPermissionKey } from './permissions.js'
import { isCurrentRasterPreview, type PreviewPdfRenderer } from './previewPdf.js'
import type { PassAuthSealUser } from './passauthUsers.js'
import { saveNormalizedPdf, type PermissionAuditActor, type Repository, type SealActor } from './repository.js'
import { renderSealedPdf } from './sealPdf.js'
import { assertSealLayerGeometry } from './pdfPageGeometry.js'
import { isA4WorkingPaper, WORKING_PAPER_VERSION } from './workingPaper.js'
import type {
  FeishuApprovalFieldMapping,
  FeishuBatchFinalizeResponse,
  FeishuBatchWorkbench,
  FeishuCompanyOptionMapping,
  FeishuStampOptionMapping,
  SealAssetVersion,
  SealCaseRecord,
  SealLayer,
} from '../shared/types.js'
import { FeishuApprovalImporter } from './feishuIntegration.js'

export interface CreateAppOptions extends AuthOptions {
  internalPlatformToken?: string
  pdfConverter?: PdfConverter
  pdfRenderer?: typeof renderSealedPdf
  previewPdfRenderer?: PreviewPdfRenderer
  feishuImporter?: FeishuApprovalImporter
  allowManualCases?: boolean
  listTransferUsers?: () => Promise<PassAuthSealUser[]>
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 50 * 1024 * 1024 },
})
const PENDING_CASE_TITLE = '未填写用印标题'
const PENDING_CASE_REASON = '未填写用印事由'
const SEAL_BUSINESS_PERMISSIONS_NOTE = 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。'

function hasPendingCaseInfo(record: SealCaseRecord) {
  return record.title.trim() === PENDING_CASE_TITLE && record.sealReason.trim() === PENDING_CASE_REASON
}

function normalizedUploadFileName(value: string) {
  const trimmed = value.trim()
  if (!trimmed) {
    return 'file'
  }

  const decoded = Buffer.from(trimmed, 'latin1').toString('utf8')

  return decoded.includes('\uFFFD') ? trimmed : decoded
}

function fileFromRequest(request: express.Request) {
  const file = request.file
  if (!file) {
    throw new HttpError(400, '请上传文件')
  }

  return {
    buffer: file.buffer,
    originalName: normalizedUploadFileName(file.originalname),
    mimeType: file.mimetype,
  }
}

function imageContentType(fileName: string) {
  const extension = extname(fileName).toLowerCase()
  if (extension === '.jpg' || extension === '.jpeg') return 'image/jpeg'
  if (extension === '.webp') return 'image/webp'
  if (extension === '.gif') return 'image/gif'

  return 'image/png'
}

function archivedPdfFileName(record: SealCaseRecord) {
  const baseName = record.sourceFileName.replace(/\.[^.]+$/, '').trim() || record.title.trim() || record.id
  return `${baseName}-已盖章.pdf`
}

function layersFromPayload(payload: unknown): SealLayer[] {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new HttpError(400, '图层数据无效')
  }

  const value = (payload as { layers?: unknown }).layers
  if (!Array.isArray(value)) {
    throw new HttpError(400, '图层数据无效')
  }

  return value.map((layer) => {
    if (!layer || typeof layer !== 'object' || Array.isArray(layer)) {
      throw new HttpError(400, '图层数据无效')
    }

    const item = layer as Partial<SealLayer>
    const type = item.type
    if (type !== 'stamp' && type !== 'signature' && type !== 'date') {
      throw new HttpError(400, '图层类型无效')
    }

    const normalized: SealLayer = {
      id: String(item.id ?? ''),
      type,
      placement: item.placement,
      groupId: item.groupId,
      pageIndex: Number(item.pageIndex ?? 0),
      assetId: item.assetId,
      assetVersionId: item.assetVersionId,
      assetName: item.assetName,
      text: item.text,
      xRatio: Number(item.xRatio ?? 0),
      yRatio: Number(item.yRatio ?? 0),
      widthRatio: Number(item.widthRatio ?? 0.1),
      heightRatio: Number(item.heightRatio ?? 0.1),
      rotation: Number(item.rotation ?? 0),
      clip: item.clip,
    }
    assertSealLayerGeometry(normalized)
    return normalized
  })
}

function requireInternalToken(request: express.Request, token: string) {
  const provided = request.get(INTERNAL_PLATFORM_TOKEN_HEADER) ?? ''

  if (!hasValidInternalPlatformToken(provided, token)) {
    throw new HttpError(401, '内部接口认证失败')
  }
}

function stringParam(request: express.Request, key: string): string {
  const value = request.params[key]
  return Array.isArray(value) ? value[0] ?? '' : value ?? ''
}

function expectedLayersRevisionFromPayload(payload: unknown) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new HttpError(400, '图层版本无效')
  const value = (payload as { expectedLayersRevision?: unknown }).expectedLayersRevision
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw new HttpError(400, '图层版本无效')
  return value
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function trimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : ''
}

function permissionAuditActor(payload: Record<string, unknown>): PermissionAuditActor {
  const authUserId = trimmedString(payload.actorAuthUserId)
  if (!authUserId) {
    throw new HttpError(400, 'actorAuthUserId 必须是非空字符串')
  }

  const username = trimmedString(payload.actorUsername)
  const displayName = trimmedString(payload.actorDisplayName)

  return {
    authUserId,
    ...(username ? { username } : {}),
    ...(displayName ? { displayName } : {}),
  }
}

function profileStatusFromPayload(value: unknown): 'active' | 'inactive' {
  if (value !== 'active' && value !== 'inactive') {
    throw new HttpError(400, 'Seal profile 状态必须是 active 或 inactive')
  }

  return value
}

function actorWithPermission(request: express.Request, repository: Repository, key: SealPermissionKey) {
  const actor = requireActor(request as AuthenticatedRequest)
  repository.requirePermission(actor, key)

  return actor
}

function actorWithAnyPermission(request: express.Request, repository: Repository, keys: SealPermissionKey[]) {
  const actor = requireActor(request as AuthenticatedRequest)
  repository.requireAnyPermission(actor, keys)

  return actor
}

function actorWithAdminRole(request: express.Request, repository: Repository) {
  const actor = requireActor(request as AuthenticatedRequest)
  if (actor.isPlatformAdmin !== true && repository.getProfileByAuthUserId(actor.authUserId)?.role !== 'admin') {
    throw new HttpError(403, '仅 Seal 管理员可操作此功能')
  }

  return actor
}

function targetIsPlatformAdmin(request: express.Request) {
  return request.query.targetIsPlatformAdmin === 'true'
}

function assetImageEtag(asset: SealAssetVersion) {
  return `"seal-asset-${asset.id}-${asset.imageHash}"`
}

function requestHasMatchingEtag(request: express.Request, etag: string) {
  const ifNoneMatch = request.get('if-none-match')
  if (!ifNoneMatch) {
    return false
  }

  return ifNoneMatch
    .split(',')
    .map((value) => value.trim())
    .some((value) => value === '*' || value === etag)
}

function shouldRecoverBrowserAuthNavigation(request: express.Request, status: number) {
  return (status === 401 || status === 403) && isBrowserHtmlNavigationRequest({
    method: request.method,
    accept: request.get('accept'),
    secFetchDest: request.get('sec-fetch-dest'),
    requestedWith: request.get('x-requested-with'),
  })
}

function frameworkRequestError(error: unknown): { status: 400 | 413; message: string } | null {
  if (error instanceof multer.MulterError) {
    return error.code === 'LIMIT_FILE_SIZE'
      ? { status: 413, message: '上传文件过大' }
      : { status: 400, message: '上传内容无效' }
  }
  if (typeof error !== 'object' || error === null || !('type' in error)) return null
  const type = error.type
  if (type === 'entity.parse.failed') return { status: 400, message: '请求内容格式无效' }
  if (type === 'entity.too.large') return { status: 413, message: '请求内容过大' }
  return null
}

function publicAsset(asset: SealAssetVersion) {
  return {
    id: asset.id,
    assetId: asset.assetId,
    kind: asset.kind,
    name: asset.name,
    folderId: asset.folderId,
    ownerAuthUserId: asset.ownerAuthUserId,
    imageHash: asset.imageHash,
    widthPx: asset.widthPx,
    heightPx: asset.heightPx,
    defaultRotation: asset.defaultRotation,
    canRestoreCrop: asset.canRestoreCrop,
    enabled: asset.enabled,
    createdAt: asset.createdAt,
  }
}

function publicFeishuBatch(batch: FeishuBatchWorkbench): FeishuBatchWorkbench {
  return {
    ...batch,
    attachments: batch.attachments.map((attachment) => ({
      ...attachment,
      case: {
        ...attachment.case,
        sourceFilePath: '',
        normalizedPdfPath: '',
        previewPdfPath: '',
        archivedPdfPath: '',
      },
    })),
  }
}

function publicFeishuBatchFinalizeResponse(result: FeishuBatchFinalizeResponse): FeishuBatchFinalizeResponse {
  return { ...result, batch: publicFeishuBatch(result.batch) }
}

export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  app.use((request, response, next) => { if (request.headers.cookie?.includes('passauth_readonly_preview=')) response.setHeader('Cache-Control', 'no-store'); next() })
  const pdfConverter = options.pdfConverter ?? createPdfConverter()
  const pdfRenderer = options.pdfRenderer ?? renderSealedPdf
  const internalToken = options.internalPlatformToken ?? 'dev-internal-token'
  const listTransferUsers = options.listTransferUsers ?? (
    options.authOverride
      ? async () => repository.listProfiles()
          .filter((profile) => profile.status === 'active')
          .map((profile) => ({
            authUserId: profile.authUserId,
            displayName: profile.displayName,
            isPlatformAdmin: false,
          }))
      : undefined
  )
  const previewRefreshes = new Map<string, Promise<Buffer>>()

  function isSealAdmin(actor: SealActor) {
    return actor.isPlatformAdmin === true || repository.getProfileByAuthUserId(actor.authUserId)?.role === 'admin'
  }

  async function eligibleTransferUsers() {
    if (!listTransferUsers) {
      throw new HttpError(503, 'Seal 转交用户列表未配置')
    }
    const localProfiles = new Map(repository.listProfiles().map((profile) => [profile.authUserId, profile]))
    const users = await listTransferUsers()
    const eligible = new Map<string, PassAuthSealUser & { isAdmin: boolean }>()
    for (const user of users) {
      const profile = localProfiles.get(user.authUserId)
      if (!profile || profile.status !== 'active') continue
      eligible.set(user.authUserId, {
        authUserId: user.authUserId,
        displayName: user.displayName.trim() || profile.displayName,
        isPlatformAdmin: user.isPlatformAdmin,
        isAdmin: user.isPlatformAdmin || profile.role === 'admin',
      })
    }
    return Array.from(eligible.values())
  }

  async function refreshFeishuPreview(record: SealCaseRecord) {
    if (record.status === 'closed' || record.status === 'archived') return null
    if (!options.previewPdfRenderer || record.source !== 'feishu' || !record.normalizedPdfPath || !record.previewPdfPath) return null
    const refreshKey = JSON.stringify([record.id, record.normalizedPdfPath, record.previewPdfPath])
    const inFlight = previewRefreshes.get(refreshKey)
    if (inFlight) return inFlight

    const refresh = (async () => {
      const currentPreview = await readFile(record.previewPdfPath).catch(() => null)
      if (currentPreview && await isCurrentRasterPreview(currentPreview)) return currentPreview

      const pendingPath = `${record.previewPdfPath}.pending-${randomUUID()}`
      try {
        const sourcePdf = await readFile(record.normalizedPdfPath)
        const upgradedPreview = await options.previewPdfRenderer!(sourcePdf)
        await writeFile(pendingPath, upgradedPreview)
        await rename(pendingPath, record.previewPdfPath)
        return upgradedPreview
      } catch (error) {
        await rm(pendingPath, { force: true }).catch(() => undefined)
        if (!currentPreview) throw error
        console.warn('Seal 飞书预览升级失败，暂时返回现有预览', {
          caseId: record.id,
          message: error instanceof Error ? error.message : '未知错误',
        })
        return currentPreview
      }
    })().finally(() => {
      previewRefreshes.delete(refreshKey)
    })
    previewRefreshes.set(refreshKey, refresh)
    return refresh
  }

  const requireManualUploads: express.RequestHandler = (_request, _response, next) => {
    if (options.allowManualCases === false) {
      next(new HttpError(403, 'Seal 已停用自定义上传'))
      return
    }
    next()
  }

  app.use(express.json({ limit: '4mb' }))

  app.post('/api/integrations/feishu/:connectionId/events', (request, response) => {
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    const connection = options.feishuImporter.connection(stringParam(request, 'connectionId'))
    const payload = options.feishuImporter.verifyEvent(connection, request.body)
    const challenge = trimmedString(payload.challenge)
    if (challenge) {
      response.json({ challenge })
      return
    }
    const queued = options.feishuImporter.queueEvent(connection.id, request.body)
    response.json({ code: 0 })
    if (!queued) return
    void options.feishuImporter.processQueuedEvent(queued).catch((error: unknown) => {
      console.error('Seal 飞书审批导入失败', {
        connectionId: connection.id,
        message: error instanceof Error ? error.message : '未知错误',
      })
    })
  })

  app.get('/api/integrations/feishu/:connectionId/oauth/callback', async (request, response, next) => {
    try {
      if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
      const code = typeof request.query.code === 'string' ? request.query.code : ''
      const state = typeof request.query.state === 'string' ? request.query.state : ''
      if (!code || !state) throw new HttpError(400, '飞书授权回调缺少 code 或 state')
      await attachActor(request as AuthenticatedRequest, repository, options)
      const actor = requireActor(request as AuthenticatedRequest)
      await options.feishuImporter.completeBinding(stringParam(request, 'connectionId'), code, state, actor, request.headers.cookie??'')
      response.redirect(options.feishuImporter.sharedIdentityEnabled()?'/trada/passauth/?view=account&feishuSettings=1':`/trada/seal/?feishuBound=${encodeURIComponent(stringParam(request, 'connectionId'))}`)
    } catch (error) {
      next(error)
    }
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => {
    requireInternalToken(request, internalToken)
    repository.checkHealth()
    response.json({ ok: true })
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/profile`, (request, response) => {
    requireInternalToken(request, internalToken)
    const profile = repository.getProfileByAuthUserId(stringParam(request, 'authUserId'))
    if (!profile) {
      throw new HttpError(404, 'Seal profile 不存在')
    }
    response.json({ profile })
  })

  app.put(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/profile`, (request, response) => {
    requireInternalToken(request, internalToken)
    response.json({
      profile: repository.provisionPlatformUserProfile(stringParam(request, 'authUserId'), request.body),
    })
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/permissions`, (request, response) => {
    requireInternalToken(request, internalToken)
    response.json(repository.getPermissionState(stringParam(request, 'authUserId'), {
      isPlatformAdmin: targetIsPlatformAdmin(request),
    }))
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/business-permissions`, (request, response) => {
    requireInternalToken(request, internalToken)
    response.json({
      ...repository.getPermissionState(stringParam(request, 'authUserId'), {
        isPlatformAdmin: targetIsPlatformAdmin(request),
      }),
      note: SEAL_BUSINESS_PERMISSIONS_NOTE,
    })
  })

  app.put(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/role`, (request, response) => {
    requireInternalToken(request, internalToken)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(repository.setSealRole(stringParam(request, 'authUserId'), {
      actor: permissionAuditActor(payload),
      role: roleFromPayload(payload.role),
      isPlatformAdmin: payload.targetIsPlatformAdmin === true,
    }))
  })

  app.put(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/status`, (request, response) => {
    requireInternalToken(request, internalToken)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(repository.setProfileStatus(stringParam(request, 'authUserId'), {
      actor: permissionAuditActor(payload),
      status: profileStatusFromPayload(payload.status),
      isPlatformAdmin: payload.targetIsPlatformAdmin === true,
    }))
  })

  app.put(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/permission-overrides`, (request, response) => {
    requireInternalToken(request, internalToken)
    const payload = isPlainObject(request.body) ? request.body : {}
    response.json(repository.setPermissionOverrides(stringParam(request, 'authUserId'), {
      actor: permissionAuditActor(payload),
      overrides: normalizePermissionOverrides(payload.overrides),
      isPlatformAdmin: payload.targetIsPlatformAdmin === true,
    }))
  })

  app.use('/api', async (request, _response, next) => {
    try {
      const authenticated = request as AuthenticatedRequest
      await attachActor(authenticated, repository, options)
      if (authenticated.permissionDebug) {
        runWithPermissionDebug(authenticated.permissionDebug, next)
        return
      }
      next()
    } catch (error) {
      next(error)
    }
  })

  app.use('/api',async(request,_response,next)=>{
    if (!options.feishuImporter || (request as AuthenticatedRequest).readonlyPreview || !(request.path==='/bootstrap' || request.path==='/identity-connections' || request.path.startsWith('/feishu/'))) {next();return}
    try {await options.feishuImporter.synchronizeSharedIdentity(requireActor(request as AuthenticatedRequest),request.headers.cookie??'');next()}
    catch(error){next(error instanceof SharedIdentityError?new HttpError(error.status,error.message):error)}
  })
  app.get('/api/identity-connections',(request,response)=>{
    const actor=requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能管理飞书身份')
    const profile=repository.getProfileByAuthUserId(actor.authUserId)
    const required=['page.workbench','page.drafts','case.read','case.layers.manage','case.finalize','case.download_pdf','asset.read','asset.stamp.use'] as const
    const effective=new Set(repository.getPermissionState(actor.authUserId).effectivePermissions)
    const eligible=profile?.status==='active'&&required.every(permission=>effective.has(permission))
    response.set('Cache-Control','no-store').json({enabled:options.feishuImporter?.sharedIdentityEnabled()??false,connections:(options.feishuImporter?.sharedIdentityConnections()??[]).map(connection=>({
      ...connection,
      selfBindAllowed:connection.enabled&&eligible,
      ...(!connection.enabled?{reason:'unavailable'}:!eligible?{reason:'missing_permissions'}:{}),
    }))})
  })
  app.get('/api/identity-connections/:connectionId/authorize',(request,response)=>{
    const actor=requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能绑定飞书身份')
    if (!options.feishuImporter) throw new HttpError(503,'飞书连接未配置')
    response.redirect(options.feishuImporter.authorizeUrl(stringParam(request,'connectionId'),actor))
  })

  app.get('/api/bootstrap', async (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage'])
    const canTransferCases = repository.hasPermission(actor, 'page.drafts') && repository.hasPermission(actor, 'case.update')
    response.json({
      currentUser: actor,
      assetFolders: repository.hasPermission(actor, 'asset.read') ? repository.listAssetFolders(actor) : [],
      assets: repository.hasPermission(actor, 'asset.read') ? repository.listAssets(actor, { sharedOnly: Boolean((request as AuthenticatedRequest).readonlyPreview) }).map(publicAsset) : [],
      cases: repository.hasPermission(actor, 'case.read')
        ? repository.listCases({}, actor)
        : [],
      sealUsers: canTransferCases
        ? (await eligibleTransferUsers())
            .filter((user) => isSealAdmin(actor) || !user.isAdmin)
            .map((user) => ({ authUserId: user.authUserId, displayName: user.displayName }))
        : [],
      feishuConnections: options.feishuImporter?.publicConnections() ?? [],
      feishuIdentityLinks: options.feishuImporter && !(request as AuthenticatedRequest).readonlyPreview ? options.feishuImporter.listIdentityLinks(actor) : [],
      feishuBindings: options.feishuImporter && !(request as AuthenticatedRequest).readonlyPreview ? options.feishuImporter.bindingStatuses(actor) : [],
      ...((request as AuthenticatedRequest).readonlyPreview ? { restrictedContent: ['私人签名', '个人绑定偏好'] } : {}),
      feishuImportFailures: options.feishuImporter ? options.feishuImporter.listTerminalImportFailures(actor) : [],
      manualCaseCreationEnabled: options.allowManualCases !== false,
    })
  })

  app.get('/api/feishu/connections/:connectionId/bind', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json({ authorizeUrl: options.feishuImporter.authorizeUrl(stringParam(request, 'connectionId'), actor) })
  })

  app.post('/api/feishu/connections/:connectionId/skip-binding', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json({
      binding: options.feishuImporter.skipIdentityBinding(stringParam(request, 'connectionId'), actor),
    })
  })

  app.get('/api/feishu/import-failures', (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.drafts', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json({ failures: options.feishuImporter.listTerminalImportFailures(actor, { includeAcknowledged: request.query.includeAcknowledged === 'true' }) })
  })

  app.post('/api/feishu/import-failures/:batchId/retry', (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.drafts', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    const body = isPlainObject(request.body) ? request.body : {}
    const result = options.feishuImporter.retryImportFailure(stringParam(request, 'batchId'), trimmedString(body.expectedUpdatedAt), actor)
    response.status(result.status === 'queued' || result.status === 'processing' ? 202 : 200).json(result)
  })

  app.post('/api/feishu/import-failures/:batchId/acknowledge', (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json(options.feishuImporter.acknowledgeImportFailure(stringParam(request, 'batchId'), actor))
  })

  app.put('/api/feishu/identity-links', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    repository.requirePermission(actor, 'page.feishu.manage')
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    const body = isPlainObject(request.body) ? request.body : {}
    response.json({
      link: options.feishuImporter.upsertIdentityLink({
        connectionId: trimmedString(body.connectionId),
        feishuUserId: trimmedString(body.feishuUserId),
        feishuUserName: trimmedString(body.feishuUserName),
        authUserId: trimmedString(body.authUserId),
      }, actor),
    })
  })

  app.delete('/api/feishu/identity-links/:id', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    repository.requirePermission(actor, 'page.feishu.manage')
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json(options.feishuImporter.deleteIdentityLink(stringParam(request, 'id'), actor))
  })

  app.get('/api/feishu/admin/configuration', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    repository.requirePermission(actor, 'page.feishu.manage')
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json({
      connections: options.feishuImporter.adminConnections(),
      connectionDraft: options.feishuImporter.adminConnectionDraft(actor),
      identityLinks: options.feishuImporter.listIdentityLinks(actor),
      profiles: repository.listProfiles().map((profile) => ({
        ...profile,
        feishuCaseEligible: options.feishuImporter!.canReceiveApproval(profile.authUserId),
      })),
    })
  })

  app.put('/api/feishu/admin/connection-draft', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    repository.requirePermission(actor, 'page.feishu.manage')
    if (!options.feishuImporter) throw new HttpError(503, '飞书集成服务未启用')
    const body = isPlainObject(request.body) ? request.body : {}
    response.json({
      draft: options.feishuImporter.saveConnectionDraft({
        id: trimmedString(body.id),
        name: trimmedString(body.name),
        appId: trimmedString(body.appId),
        appSecret: trimmedString(body.appSecret),
        verificationToken: trimmedString(body.verificationToken),
        tenantKey: trimmedString(body.tenantKey),
        approvalCode: trimmedString(body.approvalCode),
        oauthRedirectUrl: trimmedString(body.oauthRedirectUrl),
        enabled: body.enabled !== false,
      }, actor),
    })
  })

  app.put('/api/feishu/admin/connections/:connectionId', async (request, response, next) => {
    try {
      const actor = actorWithAdminRole(request, repository)
      repository.requirePermission(actor, 'page.feishu.manage')
      if (!options.feishuImporter) throw new HttpError(503, '飞书集成服务未启用')
      const body = isPlainObject(request.body) ? request.body : {}
      response.json({
        connection: await options.feishuImporter.updateConnection({
          id: stringParam(request, 'connectionId'),
          expectedUpdatedAt: trimmedString(body.expectedUpdatedAt),
          name: trimmedString(body.name),
          appId: trimmedString(body.appId),
          appSecret: trimmedString(body.appSecret),
          verificationToken: trimmedString(body.verificationToken),
          tenantKey: trimmedString(body.tenantKey),
          approvalCode: trimmedString(body.approvalCode),
          oauthRedirectUrl: trimmedString(body.oauthRedirectUrl),
          enabled: body.enabled !== false,
        }, actor),
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/feishu/admin/connections/:connectionId/approval-options', async (request, response, next) => {
    try {
      const actor = actorWithAdminRole(request, repository)
      repository.requirePermission(actor, 'page.feishu.manage')
      if (!options.feishuImporter) throw new HttpError(503, '飞书集成服务未启用')
      response.json({ controls: await options.feishuImporter.approvalDefinitionOptions(stringParam(request, 'connectionId')) })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/feishu/admin/connections/:connectionId/mapping', async (request, response, next) => {
    try {
      const actor = actorWithAdminRole(request, repository)
      repository.requirePermission(actor, 'page.feishu.manage')
      if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
      const body = isPlainObject(request.body) ? request.body : {}
      response.json({
        connection: await options.feishuImporter.updateConnectionMapping(stringParam(request, 'connectionId'), {
          expectedUpdatedAt: trimmedString(body.expectedUpdatedAt),
          fields: (isPlainObject(body.fields) ? body.fields : {}) as unknown as FeishuApprovalFieldMapping,
          companyOptions: (isPlainObject(body.companyOptions) ? body.companyOptions : {}) as Record<string, FeishuCompanyOptionMapping>,
          stampMappings: (isPlainObject(body.stampMappings) ? body.stampMappings : {}) as Record<string, Record<string, FeishuStampOptionMapping>>,
          ignoredStampOptionIds: Array.isArray(body.ignoredStampOptionIds) ? body.ignoredStampOptionIds.filter((id): id is string => typeof id === 'string') : [],
        }, actor),
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/cases', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.read')
    const query = typeof request.query.query === 'string' ? request.query.query : ''
    if (query.trim()) {
      repository.requirePermission(actor, 'case.search')
    }
    response.json({
      cases: repository.listCases(
        {
          query,
          status: typeof request.query.status === 'string' ? request.query.status : '',
        },
        actor,
      ),
    })
  })

  app.post('/api/cases', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.create')
    if (options.allowManualCases === false) {
      throw new HttpError(403, 'Seal 只接受飞书审批通过后自动推送的用印任务')
    }
    response.status(201).json({ case: repository.createCase(request.body, actor) })
  })

  app.patch('/api/cases/:id', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.update')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
    if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
      throw new HttpError(409, '只能从收件箱开始待办用印任务')
    }
    response.json({ case: repository.updateCaseInfo(stringParam(request, 'id'), request.body, actor) })
  })

  app.post('/api/cases/:id/verify-stamp-requirements', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.update')
      if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
      response.json(await options.feishuImporter.verifyStampRequirements(stringParam(request, 'id'), actor))
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/cases/:id/assignee', async (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.update')
    repository.requirePermission(actor, 'page.drafts')
    const body = isPlainObject(request.body) ? request.body : {}
    const targetAuthUserId = trimmedString(body.authUserId)
    if (!targetAuthUserId) {
      throw new HttpError(400, '请选择要转交的 Seal 用户')
    }
    const target = (await eligibleTransferUsers()).find((user) => user.authUserId === targetAuthUserId)
    if (!target) {
      throw new HttpError(409, '目标用户未开通或已停用 Seal')
    }
    if (target.isAdmin && !isSealAdmin(actor)) {
      throw new HttpError(403, '普通用户不能将待办转交给 Seal 管理员')
    }
    response.json({
      case: repository.transferInboxCase(
        stringParam(request, 'id'),
        targetAuthUserId,
        actor,
      ),
    })
  })

  app.post('/api/cases/:id/close', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    response.json(repository.closeInboxCase(stringParam(request, 'id'), actor, trimmedString(request.body?.reason)))
  })

  app.post('/api/cases/:id/dismiss', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    response.json(repository.dismissInboxCase(stringParam(request, 'id'), actor))
  })

  app.delete('/api/cases/:id', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'delete')
    if (options.allowManualCases === false && record.source !== 'feishu') {
      throw new HttpError(409, '历史用印记录已转入归档，不能再从工作台修改或删除')
    }
    response.json(repository.deleteCase(stringParam(request, 'id'), actor))
  })

  app.post('/api/cases/:id/approval-proof', requireManualUploads, upload.single('file'), (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.approval_proof.manage')
    response.json({ case: repository.setApprovalProof(stringParam(request, 'id'), fileFromRequest(request), actor) })
  })

  app.get('/api/cases/:id/approval-proof', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.read')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'download')
      if (!record?.approvalProofPath) {
        throw new HttpError(404, 'OA 审批截图不存在')
      }
      response.setHeader('content-type', imageContentType(record.approvalProofFileName || record.approvalProofPath))
      response.send(await readFile(record.approvalProofPath))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/cases/:id/approval-proof', (request, response) => {
    if (options.allowManualCases === false) throw new HttpError(403, 'Seal 已停用自定义上传')
    const actor = actorWithPermission(request, repository, 'case.approval_proof.manage')
    response.json({ case: repository.clearApprovalProof(stringParam(request, 'id'), actor) })
  })

  app.post('/api/pdf-preview', requireManualUploads, upload.single('file'), async (request, response, next) => {
    try {
      actorWithPermission(request, repository, 'case.source_file.manage')
      const file = fileFromRequest(request)

      if (!isSupportedContractFile(file.originalName, file.mimeType)) {
        throw new HttpError(400, '合同文件仅支持 PDF、Word 或 PNG/JPEG 图片')
      }

      const pdfBytes = await pdfConverter(file.buffer, file.originalName, file.mimeType)
      response.setHeader('content-type', 'application/pdf')
      response.send(pdfBytes)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/cases/:id/source-file', requireManualUploads, upload.single('file'), async (request, response, next) => {
    let pendingNormalizedPath = ''
    try {
      const actor = actorWithPermission(request, repository, 'case.source_file.manage')
      const file = fileFromRequest(request)
      const caseId = stringParam(request, 'id')
      const record = repository.requireCaseForActor(caseId, actor, 'edit')
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档后不能修改')
      }
      if (!isSupportedContractFile(file.originalName, file.mimeType)) {
        throw new HttpError(400, '合同文件仅支持 PDF、Word 或 PNG/JPEG 图片')
      }

      const pdfBytes = await pdfConverter(file.buffer, file.originalName, file.mimeType)
      const { pageCount, path } = await saveNormalizedPdf({
        repository,
        caseId,
        pdfBytes,
      })
      pendingNormalizedPath = path

      response.json({ case: repository.setSourceFile(caseId, file, path, pageCount, actor, true, record.layersRevision, record.normalizedPdfPath) })
      pendingNormalizedPath = ''
    } catch (error) {
      if (pendingNormalizedPath) {
        await rm(pendingNormalizedPath, { force: true }).catch(() => undefined)
      }
      next(error)
    }
  })

  app.delete('/api/cases/:id/source-file', (request, response) => {
    if (options.allowManualCases === false) throw new HttpError(403, 'Seal 已停用自定义上传')
    const actor = actorWithPermission(request, repository, 'case.source_file.manage')
    response.json({ case: repository.clearSourceFile(stringParam(request, 'id'), actor) })
  })

  app.get('/api/cases/:id/pdf', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.read')
      const caseId = stringParam(request, 'id')
      const record = repository.requireCaseForActor(caseId, actor, 'download')
      const refreshedPreview = (request as AuthenticatedRequest).readonlyPreview ? null : await refreshFeishuPreview(record)
      const pdfBytes = refreshedPreview ?? await repository.casePdfBytes(caseId, actor)
      response.setHeader('content-type', 'application/pdf')
      response.setHeader('content-disposition', 'inline')
      response.setHeader('cache-control', 'private, no-store')
      response.send(pdfBytes)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/cases/:id/workspace', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.layers.manage')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
      if (options.allowManualCases === false && record.source !== 'feishu') throw new HttpError(409, '只能从收件箱开始待办用印任务')
      response.json({ case: await repository.prepareA4WorkingPaper(record.id, actor, options.previewPdfRenderer) })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/cases/:id/layers', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.layers.manage')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
    if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
      throw new HttpError(409, '只能从收件箱开始待办用印任务')
    }
    const revision = request.body?.expectedLayersRevision
    if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) throw new HttpError(400, '图层版本无效')
    response.json({ case: repository.setLayers(stringParam(request, 'id'), layersFromPayload(request.body), actor, revision) })
  })

  app.get('/api/feishu/batches/:batchId', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.read')
    response.json({ batch: publicFeishuBatch(repository.getFeishuBatchWorkbench(stringParam(request, 'batchId'), actor, 'read')) })
  })

  app.put('/api/feishu/batches/:batchId/items/:caseId/completion', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.finalize')
    response.json({ batch: publicFeishuBatch(repository.completeFeishuBatchItem(
      stringParam(request, 'batchId'),
      stringParam(request, 'caseId'),
      expectedLayersRevisionFromPayload(request.body),
      actor,
    )) })
  })

  app.post('/api/feishu/batches/:batchId/finalize', async (request, response, next) => {
    const batchId = stringParam(request, 'batchId')
    let attemptId = ''
    let pendingDirectory = ''
    try {
      const actor = actorWithPermission(request, repository, 'case.finalize')
      const claimed = repository.claimFeishuBatchForFinalization(batchId, actor)
      if (!claimed.attemptId) {
        const batch = repository.getFeishuBatchWorkbench(batchId, actor, 'download')
        response.json({
          batch: publicFeishuBatch(batch),
          files: batch.attachments.map((item) => ({
            caseId: item.case.id,
            attachmentIndex: item.attachmentIndex,
            fileName: archivedPdfFileName(item.case),
          })),
        })
        return
      }
      attemptId = claimed.attemptId
      pendingDirectory = repository.storagePath('archive', '.pending', batchId, attemptId)
      await mkdir(pendingDirectory, { recursive: true })
      const pendingFiles: Array<{ caseId: string; attachmentIndex: number; path: string }> = []
      for (const item of claimed.cases) {
        if (item.record.status === 'archived') continue
        const pdfBytes = await readFile(item.record.normalizedPdfPath)
        if (!await isA4WorkingPaper(pdfBytes)) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
        const validatedLayers = repository.requireLayerAssetsForActor(item.record.layers, actor, item.record.id)
        const sealed = await pdfRenderer({ pdfBytes, layers: validatedLayers.layers, assetVersions: validatedLayers.assetVersions, coordinateBox: 'media' })
        const path = join(pendingDirectory, `${item.record.id}.pdf`)
        await writeFile(path, sealed)
        pendingFiles.push({ caseId: item.record.id, attachmentIndex: item.attachmentIndex, path })
      }
      response.json(publicFeishuBatchFinalizeResponse(repository.finalizeFeishuBatch(batchId, attemptId, pendingFiles, actor)))
    } catch (error) {
      if (attemptId) {
        try {
          repository.releaseFeishuBatchFinalization(batchId, attemptId)
        } catch (cleanupError) {
          next(cleanupError)
          return
        }
      }
      next(error)
    }
  })

  app.post('/api/cases/:id/finalize', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.finalize')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'finalize')
      if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
        throw new HttpError(409, '只能从收件箱开始待办用印任务')
      }
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档后不能修改')
      }
      if (record.source === 'feishu' && record.feishuBatchId) throw new HttpError(409, '飞书审批任务必须通过批次工作台归档')
      if (hasPendingCaseInfo(record)) {
        throw new HttpError(400, '请先填写用印标题与事由')
      }
      if (record.source === 'manual' && !record.approvalProofPath) {
        throw new HttpError(400, '请先上传 OA 审批截图')
      }
      if (!record.normalizedPdfPath) {
        throw new HttpError(400, '请先上传合同文件')
      }
      if (record.summaryJson.workingPaperVersion !== WORKING_PAPER_VERSION) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
      if (record.layers.length === 0) {
        throw new HttpError(400, '请先放置至少一个印章、签名或日期')
      }

      const pdfBytes = await readFile(record.normalizedPdfPath)
      if (!await isA4WorkingPaper(pdfBytes)) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
      const validatedLayers = repository.requireLayerAssetsForActor(record.layers, actor, record.id)
      const sealed = await pdfRenderer({
        pdfBytes,
        layers: validatedLayers.layers,
        assetVersions: validatedLayers.assetVersions,
        coordinateBox: record.source === 'feishu' ? 'media' : 'crop',
      })
      const archivedPath = repository.storagePath('archive', `${record.id}-${randomUUID()}.pdf`)
      try {
        await mkdir(dirname(archivedPath), { recursive: true })
        await writeFile(archivedPath, sealed, { flag: 'wx' })
        response.json({ case: repository.finalizeCase(record.id, archivedPath, actor, record.layersRevision, record.normalizedPdfPath) })
      } catch (error) {
        await rm(archivedPath, { force: true })
        throw error
      }
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/cases/:id/sealed-pdf', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.download_pdf')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'download')
      if (!record?.archivedPdfPath) {
        throw new HttpError(404, '归档 PDF 不存在')
      }
      response.setHeader('content-type', 'application/pdf')
      response.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(archivedPdfFileName(record))}`)
      response.setHeader('cache-control', 'private, no-store')
      response.send(await readFile(record.archivedPdfPath))
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/assets', (request, response) => {
    const actor = actorWithPermission(request, repository, 'asset.read')
    response.json({ assets: repository.listAssets(actor, { sharedOnly: Boolean((request as AuthenticatedRequest).readonlyPreview) }).map(publicAsset) })
  })

  app.get('/api/asset-folders', (request, response) => {
    const actor = actorWithPermission(request, repository, 'asset.read')
    response.json({ folders: repository.listAssetFolders(actor) })
  })

  app.post('/api/asset-folders', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    const body = request.body as { name?: unknown }
    response.status(201).json({ folder: repository.createAssetFolder({ name: typeof body.name === 'string' ? body.name : '' }, actor) })
  })

  app.patch('/api/asset-folders/:id', (request, response) => {
    const actor = actorWithAdminRole(request, repository)
    const body = request.body as { name?: unknown }
    response.json({
      folder: repository.updateAssetFolder(stringParam(request, 'id'), { name: typeof body.name === 'string' ? body.name : '' }, actor),
    })
  })

  app.post('/api/assets', upload.single('file'), async (request, response, next) => {
    try {
      const kind = request.body.kind === 'signature' ? 'signature' : 'stamp'
      const actor = kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const name = typeof request.body.name === 'string' ? request.body.name : ''
      const folderId = typeof request.body.folderId === 'string' ? request.body.folderId : ''
      const defaultRotation = request.body.defaultRotation === undefined || request.body.defaultRotation === ''
        ? undefined
        : Number(request.body.defaultRotation)
      const asset = await repository.createAsset({ ...fileFromRequest(request), defaultRotation, folderId, kind, name }, actor)
      response.status(201).json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/replacement', upload.single('file'), async (request, response, next) => {
    try {
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const asset = await repository.replaceAssetImage(stringParam(request, 'id'), fileFromRequest(request), actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/assets/:id/image', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'asset.read')
      const asset = repository.getAssetImageForActor(stringParam(request, 'id'), actor)
      if ((request as AuthenticatedRequest).readonlyPreview && asset.kind !== 'stamp') throw new HttpError(403, '私人签名不可在模拟中查看')
      const etag = assetImageEtag(asset)
      response.setHeader('content-type', 'image/png')
      response.setHeader('etag', etag)
      response.setHeader('cache-control', (request as AuthenticatedRequest).readonlyPreview ? 'private, no-store' : 'private, max-age=0, must-revalidate')
      if (!(request as AuthenticatedRequest).readonlyPreview && requestHasMatchingEtag(request, etag)) {
        response.status(304).end()
        return
      }
      response.send(await readFile(asset.imagePath))
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/image-settings', async (request, response, next) => {
    try {
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const body = isPlainObject(request.body) ? request.body : {}
      if (body.crop !== undefined && !isPlainObject(body.crop)) {
        throw new HttpError(400, '裁剪范围无效')
      }
      const crop = isPlainObject(body.crop)
        ? {
            heightRatio: body.crop.heightRatio as number,
            widthRatio: body.crop.widthRatio as number,
            xRatio: body.crop.xRatio as number,
            yRatio: body.crop.yRatio as number,
          }
        : undefined
      const asset = await repository.updateAssetImageSettings(
        stringParam(request, 'id'),
        { crop, defaultRotation: body.defaultRotation as number | undefined },
        actor,
      )
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/assets/:id/image-settings/restore-crop', async (request, response, next) => {
    try {
      const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
      const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
      const asset = await repository.restoreAssetCrop(stringParam(request, 'id'), actor)
      response.json({ asset: publicAsset(asset) })
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/audit-logs', (request, response) => {
    actorWithPermission(request, repository, 'audit.read')
    response.json({ auditLogs: repository.listAuditLogs() })
  })

  app.patch('/api/assets/:id', (request, response) => {
    const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
    const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
    const body = request.body as { enabled?: unknown; folderId?: unknown; name?: unknown }
    response.json({
      asset: publicAsset(
        repository.updateAsset(
          stringParam(request, 'id'),
          {
            enabled: typeof body.enabled === 'boolean' ? body.enabled : undefined,
            folderId: typeof body.folderId === 'string' ? body.folderId : undefined,
            name: typeof body.name === 'string' ? body.name : undefined,
          },
          actor,
        ),
      ),
    })
  })

  app.delete('/api/assets/:id', (request, response) => {
    const existing = repository.listAssetVersions([stringParam(request, 'id')])[0]
    const actor = existing?.kind === 'stamp' ? actorWithAdminRole(request, repository) : requireActor(request as AuthenticatedRequest)
    response.json(repository.deleteAsset(stringParam(request, 'id'), actor))
  })

  app.use('/api', (_request, response) => {
    response.status(404).json({ message: '接口不存在' })
  })

  app.use((error: unknown, request: express.Request, response: express.Response, next: express.NextFunction) => {
    void next
    const frameworkError = frameworkRequestError(error)
    const status = error instanceof HttpError ? error.status : frameworkError?.status ?? 500
    if (shouldRecoverBrowserAuthNavigation(request, status)) {
      response.redirect(tradaAuthRecoveryPath('seal', status))
      return
    }
    response.status(status).json({
      message: error instanceof HttpError
        ? error.message
        : frameworkError?.message ?? 'Seal 服务暂时不可用，请稍后重试。',
    })
  })

  return app
}
