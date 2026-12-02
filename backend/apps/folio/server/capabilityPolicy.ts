import type { Request } from 'express'
import { HttpError } from './httpError.js'

export function requiredCapabilities(request: Pick<Request, 'method' | 'path'>): string[] {
  const path = request.path.replace(/\/+$/, '').toLowerCase()
  const method = request.method === 'HEAD' ? 'GET' : request.method
  if (method === 'GET' && ['/bootstrap', '/capabilities'].includes(path)) return []
  if (/^\/sync\/change-events(?:\/|$)/.test(path) || /^\/records\/[^/]+\/[^/]+\/assign-code$/.test(path)) return ['system.manage']
  if (/^\/projection(?:\/|$)/.test(path) || path === '/read-model/projection/retry') return ['projection.manage']
  if (/^\/catalog-grouping\/[^/]+$/.test(path)) {
    if (method === 'GET') return ['records.view']
    if (method === 'PUT') return ['records.edit']
  }
  if (method === 'GET') {
    if (path === '/supplier-subtypes') return ['records.view']
    if (path === '/history' || /^\/records\/[^/]+\/[^/]+\/history$/.test(path)) return ['history.view']
    if (/^\/contacts(?:\/[^/]+\/revisions)?$/.test(path)) return ['contacts.view']
    if (/^\/tasks(?:\/[^/]+\/assignees|\/counts)?$/.test(path)) return ['tasks.view']
    if (path === '/signing-assets' || path === '/signing-asset-folders' || /^\/signing-assets\/[^/]+\/image$/.test(path)) return ['records.view']
    if (path === '/contract-editor/bootstrap' || path === '/contract-editor/drafts' || /^\/contract-editor\/(?:contracts|attachments)\/[^/]+$/.test(path)) return ['records.view']
    if (/^\/contracts\/[^/]+\/fulfillment$/.test(path)) return ['records.view']
    if (/^\/contracts\/[^/]+\/delete-check$/.test(path)) return ['records.edit', 'records.view']
    if (path === '/source' || path === '/sync' || /^\/(?:records\/[^/]+\/[^/]+(?:\/impact)?|attachments\/[^/]+|requests\/[^/]+)$/.test(path)) return ['records.view']
  }
  if (method === 'POST') {
    if (path === '/supplier-subtypes') return ['records.view']
    if (path === '/contacts') return ['contacts.create']
    if (path === '/signing-asset-folders') return ['records.edit']
    if (path === '/signing-assets' || /^\/signing-assets\/[^/]+\/replacement$/.test(path)) return ['records.view']
    if (path === '/contract-editor/contracts') return ['records.create']
    if (path === '/contract-editor/attachments') return ['attachments.upload']
    if (path === '/contract-editor/drafts' || path === '/contract-editor/recognize') return ['records.view']
    if (/^\/records\/[^/]+$/.test(path)) return ['records.create']
    if (/^\/tasks\/[^/]+\/read$/.test(path)) return ['tasks.view']
    if (/^\/tasks\/[^/]+\/(assign|transfer)$/.test(path)) return ['tasks.manage']
    if (/^\/tasks\/[^/]+\/resolve$/.test(path)) return ['tasks.manage', 'records.edit']
    if (/^\/contracts\/[^/]+\/restore$/.test(path)) return ['records.edit', 'records.view']
    if (path === '/attachments') return ['attachments.upload']
    if (path === '/read-model/run' || path === '/sync/run' || /^\/sync\/(?:missing\/[^/]+\/archive|uncertain\/[^/]+\/resolve|conflicts\/[^/]+\/resolve)$/.test(path)) return ['sync.run']
  }
  if (method === 'PATCH') {
    if (/^\/signing-asset-folders\/[^/]+$/.test(path)) return ['records.edit']
    if (/^\/signing-assets\/[^/]+$/.test(path)) return ['records.view']
  }
  if (method === 'DELETE') {
    if (/^\/signing-assets\/[^/]+$/.test(path)) return ['records.view']
    if (/^\/contract-editor\/drafts\/[^/]+$/.test(path)) return ['records.view']
    if (/^\/contracts\/[^/]+$/.test(path)) return ['records.edit', 'records.view']
  }
  if (method === 'PUT' && /^\/contacts\/[^/]+$/.test(path)) return ['contacts.edit']
  if (method === 'PUT' && /^\/contract-editor\/contracts\/[^/]+$/.test(path)) return ['records.edit']
  if (method === 'PUT' && /^\/contracts\/[^/]+\/quotas$/.test(path)) return ['records.edit']
  if (method === 'PUT' && /^\/records\/[^/]+\/[^/]+$/.test(path)) return ['records.edit']
  throw new HttpError(404, '接口不存在')
}
