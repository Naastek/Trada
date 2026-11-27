import express from 'express'
import type {
FeishuApprovalFieldMapping,
FeishuCompanyOptionMapping,
FeishuStampOptionMapping
} from '../shared/types.js'
import { requireActor,type AuthenticatedRequest } from './auth.js'
import type { SealCoreSigningAssetStore } from './coreSigningAssets.js'
import type { CreateAppOptions } from './createApp.js'
import { HttpError } from './httpError.js'
import type { PassAuthSealUser } from './passauthUsers.js'
import { publicAsset } from './publicResponse.js'
import { type Repository,type SealActor } from './repository.js'
import { actorWithAdminRole,actorWithAnyPermission,isPlainObject,stringParam,trimmedString } from './sealFields.js'

export function registerSealIntegrationRoutes(app: express.Express, ctx: {
  repository: Repository
  options: CreateAppOptions
  isSealAdmin: (actor: SealActor) => boolean
  eligibleTransferUsers: () => Promise<(PassAuthSealUser & { isAdmin: boolean })[]>
  coreSigningAssets?: SealCoreSigningAssetStore
}) {
  const { repository, options, isSealAdmin, eligibleTransferUsers, coreSigningAssets } = ctx
  app.get('/api/bootstrap', async (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage']), canTransferCases = repository.hasPermission(actor, 'page.drafts') && repository.hasPermission(actor, 'case.update')
    let feishuImportFailuresIncomplete = false
    const canReadAssets = repository.hasPermission(actor, 'asset.read')
    const sharedOnly = Boolean((request as AuthenticatedRequest).readonlyPreview)
    const [feishuImportFailures, assetFolders, rawAssets, transferUsers] = await Promise.all([
      options.feishuImporter
        ? options.feishuImporter.listTerminalImportFailures(actor, { allowPartial: true, onPartial: () => { feishuImportFailuresIncomplete = true } })
        : Promise.resolve([]),
      canReadAssets
        ? (coreSigningAssets ? coreSigningAssets.listFolders() : Promise.resolve(repository.listAssetFolders(actor)))
        : Promise.resolve([]),
      canReadAssets
        ? (coreSigningAssets ? coreSigningAssets.listAssets(actor, { sharedOnly }) : Promise.resolve(repository.listAssets(actor, { sharedOnly })))
        : Promise.resolve([]),
      canTransferCases ? eligibleTransferUsers() : Promise.resolve([]),
    ])
    const assets = rawAssets.map(publicAsset)
    response.json({
      currentUser: actor,
      assetFolders,
      assets,
      cases: repository.hasPermission(actor, 'case.read')
        ? repository.listCases({}, actor)
        : [],
      sealUsers: canTransferCases
        ? transferUsers
            .filter((user) => isSealAdmin(actor) || !user.isAdmin)
            .map((user) => ({ authUserId: user.authUserId, displayName: user.displayName }))
        : [],
      feishuConnections: options.feishuImporter?.publicConnections() ?? [],
      feishuIdentityLinks: options.feishuImporter && !(request as AuthenticatedRequest).readonlyPreview ? options.feishuImporter.listIdentityLinks(actor) : [],
      feishuBindings: options.feishuImporter && !(request as AuthenticatedRequest).readonlyPreview ? options.feishuImporter.bindingStatuses(actor) : [],
      ...((request as AuthenticatedRequest).readonlyPreview ? { restrictedContent: ['私人签名', '个人绑定偏好'] } : {}),
      feishuImportFailures, feishuImportFailuresIncomplete,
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

  app.get('/api/feishu/import-failures', async (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.drafts', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json({ failures: await options.feishuImporter.listTerminalImportFailures(actor, { includeAcknowledged: request.query.includeAcknowledged === 'true' }) })
  })

  app.post('/api/feishu/import-failures/:batchId/retry', async (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.drafts', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    const body = isPlainObject(request.body) ? request.body : {}
    const result = await options.feishuImporter.retryImportFailure(stringParam(request, 'batchId'), trimmedString(body.expectedUpdatedAt), actor)
    response.status(result.status === 'queued' || result.status === 'processing' ? 202 : 200).json(result)
  })

  app.post('/api/feishu/import-failures/:batchId/acknowledge', async (request, response) => {
    const actor = actorWithAnyPermission(request, repository, ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage'])
    if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
    response.json(await options.feishuImporter.acknowledgeImportFailure(stringParam(request, 'batchId'), actor))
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

}
