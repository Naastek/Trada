import express from 'express'
import { createAuthBridgeToken } from './authBridge.js'
import { createBootstrapEtag } from './bootstrapCache.js'
import { buildBootstrap,effectiveUser,isPlainObject,requirePermissions,requireUser,type AuthenticatedRequest } from './formdeskFields.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerFormdeskAccountRoutes(app: express.Express, ctx: {
  repository: Repository
  authBridgeSecret: string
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

  app.get('/api/bootstrap', (request, response) => {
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

    if (!authRequest.previewUser && !authRequest.readonlyPreview && request.headers['if-none-match'] === etag) {
      response.status(304).send()
      return
    }

    response.json(buildBootstrap(repository, authRequest))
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
