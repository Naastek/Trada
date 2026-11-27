import { TRADA_INTERNAL_PLATFORM_PATH } from '@trada/shared/runtimeTopology'
import express from 'express'
import { attachActor,requireActor,type AuthenticatedRequest } from './auth.js'
import type { CreateAppOptions } from './createApp.js'
import { sendFeishuPopupResult,serveFeishuPopupScript } from './feishuPopupResponse.js'
import { FEISHU_SHARED_USER_ID_REQUIRED,HttpError } from './httpError.js'
import {
  computeSealOverridesForEffectiveKeys,
  defaultPermissionsForRole,
  normalizePermissionOverrides,
  permissionKeyFromPayload,
  roleFromPayload,
  SEAL_PERMISSION_CATALOG,
} from './permissions.js'
import { type Repository } from './repository.js'
import { isPlainObject,permissionAuditActor,profileStatusFromPayload,requireInternalToken,SEAL_BUSINESS_PERMISSIONS_NOTE,stringParam,targetIsPlatformAdmin } from './sealFields.js'

export function registerSealInternalRoutes(app: express.Express, ctx: {
  repository: Repository
  options: CreateAppOptions
  internalToken: string
}) {
  const { repository, options, internalToken } = ctx
  app.get('/api/identity-popup.js', serveFeishuPopupScript)
  app.get('/api/integrations/feishu/:connectionId/oauth/callback', async (request, response, next) => {
    // Inspect signed popup intent only after authentication; ordinary navigation keeps the legacy redirect.
    const connectionId = stringParam(request, 'connectionId'), state = typeof request.query.state === 'string' ? request.query.state : ''; let popup = false
    try {
      if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
      await attachActor(request as AuthenticatedRequest, repository, options); const actor = requireActor(request as AuthenticatedRequest)
      popup = options.feishuImporter.isPopupBindingState(connectionId, state)
      const code = typeof request.query.code === 'string' ? request.query.code : ''; if (!code || !state) throw new HttpError(400, '飞书授权回调缺少 code 或 state')
      await options.feishuImporter.completeBinding(connectionId, code, state, actor, request.headers.cookie??'')
      if (popup) sendFeishuPopupResult(response, connectionId, 'connected'); else response.redirect(options.feishuImporter.sharedIdentityEnabled()?'/trada/passauth/?view=account&feishuSettings=1':`/trada/seal/?feishuBound=${encodeURIComponent(connectionId)}`)
    } catch (error) { if (popup) sendFeishuPopupResult(response, connectionId, 'error', error instanceof HttpError && error.code === FEISHU_SHARED_USER_ID_REQUIRED ? FEISHU_SHARED_USER_ID_REQUIRED : undefined); else next(error) }
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/health`, (request, response) => {
    requireInternalToken(request, internalToken)
    repository.checkHealth()
    response.json({ ok: true })
  })

  app.get(`${TRADA_INTERNAL_PLATFORM_PATH}/permission-catalog`, (request, response) => {
    requireInternalToken(request, internalToken)
    response.json({
      moduleKey: 'seal',
      catalog: SEAL_PERMISSION_CATALOG,
      defaultPermissionKeys: defaultPermissionsForRole('operator'),
    })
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

  app.put(`${TRADA_INTERNAL_PLATFORM_PATH}/users/:authUserId/permissions`, (request, response) => {
    requireInternalToken(request, internalToken)
    const authUserId = stringParam(request, 'authUserId')
    const payload = isPlainObject(request.body) ? request.body : {}
    if (!Array.isArray(payload.permissionKeys)) {
      throw new HttpError(400, 'permissionKeys 必须是权限键数组')
    }
    const desiredKeys = [...new Set(payload.permissionKeys.map((item) => permissionKeyFromPayload(item)))]
    const profile = repository.getProfileByAuthUserId(authUserId)
    if (!profile) {
      throw new HttpError(404, 'Seal profile 不存在')
    }
    const overrides = computeSealOverridesForEffectiveKeys(profile.role, desiredKeys)
    response.json(repository.setPermissionOverrides(authUserId, {
      actor: permissionAuditActor(payload),
      overrides,
      isPlatformAdmin: payload.targetIsPlatformAdmin === true,
    }))
  })

}
