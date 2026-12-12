import { HttpError as BaseHttpError } from '@trada/backend-kit/httpError'

export class HttpError extends BaseHttpError {
  details: Record<string, unknown> | undefined

  constructor(status: number, message: string, details?: Record<string, unknown>) {
    super(status, message)
    this.details = details
  }
}

export function badRequest(message: string): never {
  throw new HttpError(400, message)
}

export function badRequestWithDetails(message: string, details: Record<string, unknown>): never {
  throw new HttpError(400, message, details)
}

export function unauthorized(message = '请先登录'): never {
  throw new HttpError(401, message)
}

export function forbidden(message = '无权访问'): never {
  throw new HttpError(403, message)
}

export function notFound(message = '记录不存在'): never {
  throw new HttpError(404, message)
}
