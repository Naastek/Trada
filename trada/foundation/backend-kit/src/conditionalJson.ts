import { createHash } from 'node:crypto'
import type { Request, Response } from 'express'

export interface ConditionalJsonOptions {
  readonlyPreview?: unknown
  etag?: string
}

export function etagMatchesHeader(headerValue: string | undefined, etag: string): boolean {
  if (!headerValue) return false
  const normalizedTarget = etag.replace(/^W\//, '')
  return headerValue
    .split(',')
    .map((part) => part.trim())
    .some((candidate) => candidate === '*' || candidate === etag || candidate.replace(/^W\//, '') === normalizedTarget)
}

/** Sends a private revalidatable JSON response with ETag / 304 Not Modified support. */
export function sendConditionalJson(
  request: Request,
  response: Response,
  payload: unknown,
  options: ConditionalJsonOptions = {},
): void {
  const body = JSON.stringify(payload)
  const existingCacheControl = String(response.getHeader('Cache-Control') ?? '')
  const disableCache = Boolean(options.readonlyPreview) || existingCacheControl.toLowerCase().includes('no-store')
  if (disableCache) {
    response.removeHeader('ETag')
    if (options.readonlyPreview && !existingCacheControl.toLowerCase().includes('no-store')) {
      response.setHeader('Cache-Control', 'no-store')
    }
    response.setHeader('Content-Type', 'application/json; charset=utf-8')
    response.setHeader('Content-Length', Buffer.byteLength(body))
    response.end(body)
    return
  }
  const etag = options.etag ?? `W/"${createHash('sha256').update(body).digest('base64url').slice(0, 27)}"`
  response.setHeader('Cache-Control', 'private, no-cache')
  response.vary('Cookie')
  response.setHeader('ETag', etag)
  if (etagMatchesHeader(request.get('if-none-match'), etag)) {
    response.status(304).end()
    return
  }
  response.setHeader('Content-Type', 'application/json; charset=utf-8')
  response.send(body)
}
