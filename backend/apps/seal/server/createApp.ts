import { SharedIdentityError } from '@trada/feishu-identity'
import type { Queryable } from '@trada/core-db/signing-assets'
import { getTradaApp } from '@trada/shared/appManifest'
import { tradaAuthRecoveryPath } from '@trada/shared/runtimeTopology'
import express from 'express'
import { randomUUID } from 'node:crypto'
import { readFile,rename,rm,writeFile } from 'node:fs/promises'
import type {
SealCaseRecord
} from '../shared/types.js'
import { attachActor,requireActor,type AuthenticatedRequest,type AuthOptions } from './auth.js'
import { SealCoreSigningAssetStore } from './coreSigningAssets.js'
import { createPdfConverter,type PdfConverter } from './documentConverter.js'
import { FeishuApprovalImporter } from './feishuIntegration.js'
import { HttpError } from './httpError.js'
import type { PassAuthSealUser } from './passauthUsers.js'
import { runWithPermissionDebug } from './permissionDebugContext.js'
import { isCurrentRasterPreview,type PreviewPdfRenderer } from './previewPdf.js'
import { registerSealAssetRoutes } from './registerSealAssetRoutes.js'
import { registerSealCaseRoutes } from './registerSealCaseRoutes.js'
import { registerSealFinalizeRoutes } from './registerSealFinalizeRoutes.js'
import { registerSealIntegrationRoutes } from './registerSealIntegrationRoutes.js'
import { registerSealInternalRoutes } from './registerSealInternalRoutes.js'
import { type Repository,type SealActor } from './repository.js'
import { registerSealFeishuEventRoutes } from './sealFeishuEventRoutes.js'
import { registerSealFeishuIdentityRoutes } from './sealFeishuIdentityRoutes.js'
import { frameworkRequestError,requireInternalToken,shouldRecoverBrowserAuthNavigation,stringParam } from './sealFields.js'
import { renderSealedPdf } from './sealPdf.js'


export interface CreateAppOptions extends AuthOptions {
  corePool?: Queryable
  internalPlatformToken?: string
  pdfConverter?: PdfConverter
  pdfRenderer?: typeof renderSealedPdf
  previewPdfRenderer?: PreviewPdfRenderer
  feishuImporter?: FeishuApprovalImporter
  allowManualCases?: boolean
  listTransferUsers?: () => Promise<PassAuthSealUser[]>
}


export function createApp(repository: Repository, options: CreateAppOptions = {}) {
  const app = express()
  app.disable('x-powered-by')
  const appDefinition = getTradaApp('seal')
  app.get('/api/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key, runtimeEnabled: appDefinition.runtimeEnabled })
  })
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
    return actor.isPlatformAdmin === true || repository.hasPermission(actor, 'case.read_all')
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
      const effectivePermissions = repository.getPermissionState(user.authUserId, {
        isPlatformAdmin: user.isPlatformAdmin,
      }).effectivePermissions
      eligible.set(user.authUserId, {
        authUserId: user.authUserId,
        displayName: user.displayName.trim() || profile.displayName,
        isPlatformAdmin: user.isPlatformAdmin,
        isAdmin: user.isPlatformAdmin || effectivePermissions.includes('case.read_all'),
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

  registerSealFeishuEventRoutes(app,{importer:options.feishuImporter,requireInternalToken:(request)=>requireInternalToken(request,internalToken),stringParam})

  registerSealInternalRoutes(app, { repository, options, internalToken })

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
  registerSealFeishuIdentityRoutes(app,repository,options.feishuImporter)

  const coreSigningAssets = options.corePool ? new SealCoreSigningAssetStore(options.corePool, repository) : undefined

  registerSealIntegrationRoutes(app, { repository, options, isSealAdmin, eligibleTransferUsers, coreSigningAssets })

  registerSealCaseRoutes(app, { repository, options, pdfConverter, isSealAdmin, eligibleTransferUsers, refreshFeishuPreview, requireManualUploads })

  registerSealFinalizeRoutes(app, { repository, options, pdfRenderer, coreSigningAssets })

  registerSealAssetRoutes(app, { repository, coreSigningAssets })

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
