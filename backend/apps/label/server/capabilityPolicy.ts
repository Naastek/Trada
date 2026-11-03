import type { Request } from 'express'
import { HttpError } from './httpError.js'
export function requiredCapabilities(request: Pick<Request, 'method' | 'path'>): string[] {
  const path = request.path.replace(/\/+$/, '').toLowerCase()
  const method = request.method === 'HEAD' ? 'GET' : request.method
  if (method === 'GET' && ['/bootstrap', '/capabilities'].includes(path)) return []
  if (method === 'GET' && path === '/catalog') return ['catalog.view']
  if (method === 'GET' && path === '/template') return ['template.view']
  if (method === 'PUT' && path === '/template') return ['template.edit']
  if (method === 'POST' && path === '/print-authorizations') return ['labels.print']
  throw new HttpError(404, '接口不存在')
}
