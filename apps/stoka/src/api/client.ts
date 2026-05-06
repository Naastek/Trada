export const apiBasePath = (import.meta.env.VITE_API_BASE_PATH?.replace(/\/$/, '') || '/api')
export function apiUrl(url: string): string {
  return url.startsWith('/api') ? `${apiBasePath}${url.slice('/api'.length)}` : url
}

export interface RequestError extends Error {
  status?: number
}

export function createRequestError(message: string, status: number): RequestError {
  return Object.assign(new Error(message), { status })
}

export function requestErrorStatus(error: unknown): number | null {
  return typeof error === 'object' &&
    error !== null &&
    'status' in error &&
    typeof (error as { status?: unknown }).status === 'number'
    ? (error as { status: number }).status
    : null
}

export function requestErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback
}

export async function requestJson<T>(url: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const response = await fetch(apiUrl(url), {
    credentials: 'include',
    ...init,
    headers: {
      ...(init?.body && !isForm ? { 'Content-Type': 'application/json' } : {}),
      ...init?.headers,
    },
  })
  if (!response.ok) {
    const body = (await response.json().catch(() => null)) as { message?: string } | null
    throw createRequestError(body?.message ?? '请求失败', response.status)
  }
  return (await response.json()) as T
}

export async function revokePassAuthSession(): Promise<void> {
  await fetch('/passauth/api/auth/logout', {
    method: 'POST',
    credentials: 'include',
  }).catch(() => undefined)
}

export async function rows<T>(url: string): Promise<T[]> {
  return requestJson<{ rows: T[] }>(url).then((data) => data.rows)
}

export async function optionalRows<T>(url: string): Promise<T[]> {
  return rows<T>(url).catch((error) => {
    const status = requestErrorStatus(error)
    if (status === 401 || status === 403) {
      throw error
    }

    return []
  })
}

export function postJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'POST', body: JSON.stringify(payload) })
}

export function patchJson<T>(url: string, payload: Record<string, unknown>): Promise<T> {
  return requestJson<T>(url, { method: 'PATCH', body: JSON.stringify(payload) })
}

export function deleteJson<T>(url: string): Promise<T> {
  return requestJson<T>(url, { method: 'DELETE' })
}
