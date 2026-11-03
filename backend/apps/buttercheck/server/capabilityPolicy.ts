import type { Request } from 'express'
import { HttpError } from './httpError.js'
export function requiredCapabilities(request: Pick<Request, 'method' | 'path'>): string[] {
  const path = request.path.replace(/\/+$/, '').toLowerCase()
  const method = request.method === 'HEAD' ? 'GET' : request.method
  if (method === 'GET' && ['/bootstrap', '/capabilities'].includes(path)) return []
  // Clearing one's own temporary evidence remains available after revocation.
  if (method === 'DELETE' && path === '/session') return []
  if (method === 'GET' && /^\/tasks(?:\/[^/]+(?:\/files\/[^/]+\/(?:original|pages\/[^/]+\.png|evidence\/[^/]+\.png))?)?$/.test(path)) return ['tasks.view']
  if (method === 'POST') {
    if (path === '/session/start' || path === '/tasks') return ['tasks.create']
    if (/^\/tasks\/[^/]+\/files$/.test(path)) return ['materials.upload']
    if (/^\/tasks\/[^/]+\/retry$/.test(path)) return ['materials.retry']
    if (/^\/tasks\/[^/]+\/(?:confirm|problem|complete)$/.test(path)) return ['tasks.confirm']
    if (/^\/tasks\/[^/]+\/(?:associate|correct|ignore)$/.test(path)) return ['tasks.edit']
  }
  throw new HttpError(404, '接口不存在')
}
