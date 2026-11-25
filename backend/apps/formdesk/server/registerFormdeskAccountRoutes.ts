import express from 'express'
import { receivingRelations } from './receivingRelations.js'
import { canonicalizeBootstrapForCore, overlayCoreMasterData, type CoreQueryable, type FolioConsumerCatalog } from './coreFolioReader.js'
import { listCoreFormDeskSigningPresets } from './coreSigningAssets.js'
import { createAuthBridgeToken } from './authBridge.js'
import { createBootstrapEtag } from './bootstrapCache.js'
import { buildBootstrap,effectiveUser,isPlainObject,requirePermissions,requireUser,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerFormdeskAccountRoutes(app: express.Express, ctx: {
  repository: Repository
  authBridgeSecret: string
  corePool?: CoreQueryable
  loadReceivingCatalog?: () => Promise<FolioConsumerCatalog>
}) {
  const { repository, authBridgeSecret } = ctx
  app.get('/api/auth/switch-token', (request, response) => {
    const target = request.query.target

    if (target !== 'stoka') {
      throw new HttpError(400, '无效目标系统')
    }

    const user = requireUser(request as AuthenticatedRequest)
    response.json({ token: createAuthBridgeToken({ target, username: user.username }, authBridgeSecret) })
  })

  app.get('/api/me', (request, response) => {
    const user = effectiveUser(request as AuthenticatedRequest)

    response.json({ user: { id: user.id, username: user.username, name: user.name, role: user.role } })
  })

  app.get('/api/bootstrap', async (request, response, next) => {
    const authRequest = request as AuthenticatedRequest
    const authenticatedUser = requireUser(authRequest)
    const currentUser = effectiveUser(authRequest)
    const etag = createBootstrapEtag({
      userId: authRequest.previewUser ? `${authenticatedUser.id}:${currentUser.id}:preview` : authenticatedUser.id,
      roleLabel: currentUser.roleLabel ?? '',
      lockedPermissions: authRequest.previewUser ? false : authRequest.platformAccess?.isPlatformAdmin === true,
      dataVersion: repository.getDataVersion(),
    })

    response.setHeader('ETag', etag)
    if (authRequest.previewUser || authRequest.readonlyPreview) {
      response.setHeader('Cache-Control', 'private, no-store')
    }

    if (!ctx.corePool && !ctx.loadReceivingCatalog && !authRequest.previewUser && !authRequest.readonlyPreview && request.headers['if-none-match'] === etag) {
      response.status(304).send()
      return
    }

    if (ctx.corePool) {
      response.removeHeader('ETag')
      response.setHeader('Cache-Control', 'private, no-store')
      try {
        const baseBootstrap = buildBootstrap(repository, authRequest, { skipLocalMasterData: true })
        const catalog = ctx.loadReceivingCatalog ? await ctx.loadReceivingCatalog() : undefined
        const emptyMasterData = {
          customers: [],
          serviceCompanies: [],
          upstreamCompanies: [],
          products: [],
          contracts: [],
          warehouses: [],
        }
        const coreMasterData = await overlayCoreMasterData(ctx.corePool, emptyMasterData, {
          repository,
          user: currentUser,
          catalog,
        })
        const hiddenHeaders = repository.listUserMasterDataPreferenceHiddenKeys(currentUser.id).serviceCompanies
        const hiddenServiceCompanyIds = coreMasterData.serviceCompanies
          .filter((company) => hiddenHeaders.includes(`local:${company.id}`) || hiddenHeaders.includes(`folio:${company.id}`))
          .map((company) => company.id)
        const visibleServiceCompanyIds = new Set(coreMasterData.serviceCompanies.map((company) => company.id))
        const signingPresets = baseBootstrap.signingPresets.length > 0 || repository.hasUserPermission(currentUser.id, 'formdesk.signingPresets.read', {
          locked: authRequest.previewUser ? false : authRequest.platformAccess?.isPlatformAdmin === true,
        })
          ? await listCoreFormDeskSigningPresets(ctx.corePool, currentUser, {
              authUserId: authRequest.previewUser ? undefined : authRequest.platformAccess?.accountId,
              sharedOnly: Boolean(authRequest.readonlyPreview),
              visibleServiceCompanyIds,
              fallbackPresets: baseBootstrap.signingPresets,
            })
          : []
        const overlaidBootstrap = {
          ...baseBootstrap,
          hiddenServiceCompanyIds,
          masterData: coreMasterData,
          signingPresets,
        }
        const bootstrap = catalog
          ? canonicalizeBootstrapForCore(overlaidBootstrap, catalog)
          : overlaidBootstrap
        if (catalog) {
          response.json({ ...bootstrap, receivingRelations: receivingRelations(bootstrap, catalog) })
        } else {
          response.json(bootstrap)
        }
      } catch (error) {
        next(error instanceof HttpError ? error : new HttpError(503, 'Folio 核心资料库暂不可用，请稍后重试。'))
      }
      return
    }

    const baseBootstrap = buildBootstrap(repository, authRequest)
    if (ctx.loadReceivingCatalog) {
      response.removeHeader('ETag')
      response.setHeader('Cache-Control', 'private, no-store')
      try {
        const catalog = await ctx.loadReceivingCatalog()
        response.json({ ...baseBootstrap, receivingRelations: receivingRelations(baseBootstrap, catalog) })
      } catch {
        response.json({ ...baseBootstrap, receivingRelations: [], receivingRelationsError: '收货资料关系加载失败，请稍后重试。' })
      }
    } else response.json(baseBootstrap)
  })

  app.put('/api/account/signature', (request, response) => {
    const authRequest = request as AuthenticatedRequest
    const user = requirePermissions(repository, authRequest, ['formdesk.page.accounts', 'formdesk.account.signature.write'], {
      mutable: true,
    })

    const payload = isPlainObject(request.body) ? request.body : {}
    const signatureImage = payload.signatureImage

    if (typeof signatureImage !== 'string') {
      throw new HttpError(400, '签名图片无效')
    }

    const localUser = repository.getUserByUsername(user.username)
    if (!localUser) {
      throw new HttpError(404, 'FormDesk 本地账号不存在')
    }

    const updatedUser = repository.updateUser(localUser.id, {
      username: localUser.username,
      role: localUser.role,
      name: localUser.name,
      phone: localUser.phone,
      signatureImage: signatureImage.trim(),
      customerIds: localUser.customerIds ?? [],
    })

    authRequest.currentUser = updatedUser
    response.json(buildBootstrap(repository, authRequest))
  })

}
