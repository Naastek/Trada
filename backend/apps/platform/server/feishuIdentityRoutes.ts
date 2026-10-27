import type express from 'express'
import type { IdentityConnection, IdentityModule, VerifiedIdentityProof } from '@trada/feishu-identity'
import type { FeishuIdentityStore } from '@trada/feishu-identity/store'

import type { PlatformRepository } from './db/repository.js'
import type { AuthenticatedRequest } from './createAppTypes.js'

type Account = NonNullable<AuthenticatedRequest['currentAccount']>

interface RouteAccess {
  account(request: AuthenticatedRequest): Account
  internal(request: express.Request): void
  previewContext(request: express.Request): unknown
  hasPreviewCookie(request: express.Request): boolean
  error(status: number, message: string): Error
}

/** PassAuth's existing personal-identity routes; the event ingress is separate. */
export function registerFeishuIdentityRoutes(
  app: express.Express,
  repository: PlatformRepository,
  store: FeishuIdentityStore | undefined,
  access: RouteAccess,
) {
  const identityModules = (account: Account): IdentityModule[] =>
    (['seal', 'expenses'] as const).filter((key) => account.isPlatformAdmin || repository.getModuleGrant(account.id, key).enabled)

  function identityStore() {
    if (!store) throw access.error(503, '共享飞书身份尚未启用')
    return store
  }

  app.get('/api/passauth/feishu-identities', (request, response) => {
    const account = access.account(request as AuthenticatedRequest)
    if (!store) {
      response.set('Cache-Control', 'no-store').json({ enabled: false, identities: [], connections: [] })
      return
    }
    response.set('Cache-Control', 'no-store').json({
      enabled: true,
      identities: store.list(account.id).map(({ tenantKey, displayName, status, version }) => ({ tenantKey, displayName, status, version })),
      connections: store.connections(identityModules(account)),
    })
  })

  app.post('/api/passauth/feishu-identities/:tenantKey/revoke', (request, response) => {
    const account = access.account(request as AuthenticatedRequest)
    response.set('Cache-Control', 'no-store').json(identityStore().revoke(account.id, String(request.params.tenantKey), request.body?.version))
  })

  app.post('/api/passauth/feishu-identities/bind', (request, response) => {
    const account = access.account(request as AuthenticatedRequest)
    const selected = identityStore().connections(identityModules(account))
      .find((connection) => connection.enabled && connection.module === request.body?.module && connection.connectionId === request.body?.connectionId)
    if (!selected) throw access.error(409, '所选飞书组织不可用，请刷新后重试')
    if (request.body?.tenantKey !== selected.tenantKey) throw access.error(409, '所选飞书组织已变化，请刷新后重试')
    identityStore().prepareBinding(account.id, selected.tenantKey, request.body?.version)
    const id = encodeURIComponent(selected.connectionId)
    const tenantKey = encodeURIComponent(selected.tenantKey)
    const authorizeHref = selected.module === 'seal'
      ? `/trada/seal/api/identity-connections/${id}/authorize?tenantKey=${tenantKey}${request.body?.popup === true ? '&popup=1' : ''}`
      : `/trada/expenses/api/feishu/oauth/authorize?connectionId=${id}&tenantKey=${tenantKey}${request.body?.popup === true ? '&popup=1' : ''}`
    response.set('Cache-Control', 'no-store').json({ authorizeHref })
  })

  for (const action of ['resolve', 'record'] as const) {
    app.post(`/internal/passauth/feishu-identities/:module/${action}`, (request, response) => {
      access.internal(request)
      const account = access.account(request as AuthenticatedRequest)
      if (access.previewContext(request)) throw access.error(403, '只读模拟中不能读取或修改真实飞书身份')
      const module = request.params.module as IdentityModule
      if (!identityModules(account).includes(module)) throw access.error(403, '模块访问未启用')
      if (action === 'resolve') {
        const connections = request.body?.connections as IdentityConnection[]
        if (!Array.isArray(connections) || connections.some((connection) => !connection || connection.module !== module)) {
          throw access.error(400, '应用连接来源不匹配')
        }
        response.set('Cache-Control', 'no-store').json(identityStore().resolve(account.id, connections))
      } else {
        const proof = request.body?.proof as VerifiedIdentityProof
        if (!proof || proof.module !== module) throw access.error(400, '身份来源不匹配')
        response.set('Cache-Control', 'no-store').json(identityStore().record(account.id, proof))
      }
    })
  }

  app.post('/internal/passauth/feishu-identities/seal/event', (request, response) => {
    access.internal(request)
    if (access.hasPreviewCookie(request)) throw access.error(403, '只读模拟中不能解析飞书任务身份')
    const connection = request.body?.connection as IdentityConnection
    if (!connection || connection.module !== 'seal' || !connection.enabled) throw access.error(400, '应用连接无效')
    const shared = identityStore().findByUserId(connection.tenantKey, request.body?.userId)
    const account = shared ? repository.getAccountById(shared.authUserId) : null
    const allowed = account?.status === 'active' && !account.mustChangePassword && identityModules(account).includes('seal')
    response.set('Cache-Control', 'no-store').json(shared ? { ...shared, status: allowed ? shared.status : 'revoked' } : null)
  })

  app.post('/internal/passauth/feishu-identities/seal/legacy-event', (request, response) => {
    access.internal(request)
    if (access.hasPreviewCookie(request)) throw access.error(403, '只读模拟中不能解析飞书任务身份')
    const { tenantKey, userId, authUserId } = request.body ?? {}
    if (![tenantKey, userId, authUserId].every(value => typeof value === 'string' && value.trim()))
      throw access.error(400, '缺少飞书任务身份信息')
    const identity = identityStore()
    const account = repository.getAccountById(authUserId)
    const own = identity.get(authUserId, tenantKey)
    const claimed = identity.findByUserId(tenantKey, userId)
    const eligible = account?.status === 'active' && !account.mustChangePassword && identityModules(account).includes('seal') &&
      (!own || (own.status === 'active' && own.userId === userId)) &&
      (!claimed || (claimed.status === 'active' && claimed.authUserId === authUserId))
    response.set('Cache-Control', 'no-store').json({ eligible: Boolean(eligible) })
  })
}
