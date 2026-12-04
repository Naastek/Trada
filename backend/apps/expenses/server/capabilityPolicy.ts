import { requireActor, type AuthenticatedRequest } from './auth.js'
import type { CapabilityPermissions } from './capabilityPermissions.js'
import type { Express, Request } from 'express'
import { HttpError } from './httpError.js'
export function requiredCapabilities(request: Pick<Request, 'method' | 'path'>): string[] {
  const path = request.path.replace(/\/+$/, '').toLowerCase()
  const method = request.method === 'HEAD' ? 'GET' : request.method
  if (method === 'GET' && ['/capabilities', '/rules/state'].includes(path)) return []
  // Personal identity connection does not grant any reimbursement action.
  if (method === 'GET' && ['/identity-connections', '/feishu/status', '/feishu/setup-status', '/feishu/options', '/feishu/targets', '/feishu/oauth/authorize', '/feishu/oauth/callback', '/feishu/receipt-account', '/feishu/workflow-defaults'].includes(path)) return []
  if (method === 'PATCH' && ['/feishu/identity/account', '/feishu/receipt-account', '/feishu/workflow-defaults'].includes(path) || method === 'POST' && path === '/feishu/identity/native-account/sync') return []
  if (method === 'GET' && path === '/feishu/inbox') return ['approvals.view']
  if (method === 'GET' && path === '/history/submissions') return ['approvals.view']
  if (method === 'GET' && /^\/history\/submissions\/[^/]+(?:\/(?:approval-form\.pdf|print\.pdf|files\/(?:artifact|invoice|attachment)\/[^/]+))?$/.test(path)) return ['approvals.view', 'batches.view']
  if (method === 'POST' && /^\/feishu\/approvals\/[^/]+\/revision$/.test(path)) return ['approvals.view', 'batches.create']
  if (/^\/batches(?:\/|$)/.test(path)) {
    if (method === 'GET') return /\/export\.(?:xlsx|pdf)$/.test(path) ? ['batches.export'] : ['batches.view']
    if (method === 'DELETE') return ['batches.delete']
    if (method === 'PATCH') return ['batches.edit']
    if (method === 'POST') {
      if (path === '/batches') return ['batches.create']
      if (/\/feishu\/(?:submit|reconcile)$/.test(path)) return ['approvals.submit']
      if (/\/items$/.test(path)) return ['invoices.upload', 'invoices.recognize']
      if (/\/attachments$/.test(path)) return ['invoices.upload']
      if (/\/(?:recognize-missing|recognize)$/.test(path)) return ['invoices.recognize']
      if (/\/exceptions\/[^/]+\/resolve$/.test(path)) return ['batches.edit']
    }
  }
  if (/^\/rules\/(?:categories|item-types|backups|export|import|test)(?:\/|$)/.test(path) || path === '/audit') return ['rules.manage']
  if (path === '/settings/pdf-export') return [] // Existing handler enforces administrator-only access.
  if (/^\/settings\//.test(path) || /^\/feishu\/(?:default-connection|connection|connection-draft|events|definition|identity-links)(?:\/|$)/.test(path)) return ['settings.manage']
  throw new HttpError(404, '接口不存在')
}

export function registerCapabilityGuards(app: Express, permissions: CapabilityPermissions) {
  app.get('/api/capabilities', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    response.json({ permissionKeys: permissions.get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys })
  })
  app.use('/api', (request, _response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      for (const key of requiredCapabilities(request)) permissions.assert(actor, key)
      next()
    } catch (error) { next(error) }
  })

}
