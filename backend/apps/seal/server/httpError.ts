export const FEISHU_SHARED_USER_ID_REQUIRED = 'FEISHU_SHARED_USER_ID_REQUIRED'

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message)
  }
}
