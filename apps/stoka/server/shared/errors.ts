export class HttpError extends Error {
  status: number

  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function badRequest(message: string): never {
  throw new HttpError(400, message)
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

