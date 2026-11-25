import { requestErrorMessage, sanitizeErrorMessage } from '@trada/shared/browserTransport'

export function requestMessage(value: unknown, fallback = '请求失败，请稍后重试。'): string {
  return sanitizeErrorMessage(value, fallback)
}

export function errorMessage(cause: unknown, fallback = '请求失败，请稍后重试。'): string {
  return requestErrorMessage(cause, fallback)
}
