import type { PreviewReadAuthorization } from '@trada/shared/moduleAccess'

export type ReadonlyPreviewPathMatcher = RegExp | string

export interface ReadonlyPreviewPolicyOptions {
  /**
   * Paths (matched after stripping a leading `/api` prefix) that expose
   * credentials, OAuth rebinding, or session-switching and must be denied even
   * on read-only HTTP methods.
   */
  blockedReadPaths?: readonly ReadonlyPreviewPathMatcher[]
  /**
   * Paths (matched after stripping a leading `/api` prefix) explicitly
   * classified as side-effect-free `POST` query envelopes.
   */
  postQueryPaths?: readonly ReadonlyPreviewPathMatcher[]
}

const API_PREFIX_PATTERN = /^\/api(?=\/|$)/

export function normalizeReadonlyPreviewPath(requestPath: string): string {
  return requestPath.replace(API_PREFIX_PATTERN, '')
}

function matchesPath(path: string, matchers: readonly ReadonlyPreviewPathMatcher[] | undefined): boolean {
  if (!matchers?.length) return false
  return matchers.some((matcher) => (typeof matcher === 'string' ? path === matcher : matcher.test(path)))
}

/**
 * Returns `true` when an HTTP method is blocked during PassAuth read-only
 * preview. Only `GET`, `HEAD`, and explicitly authorized `POST` query envelopes
 * are permitted.
 */
export function isReadonlyPreviewBlockedMethod(
  method: string | undefined,
  options?: { allowedQueryMethod?: 'POST' },
): boolean {
  const normalized = (method ?? '').toUpperCase()
  if (normalized === 'GET' || normalized === 'HEAD') return false
  if (normalized === 'POST' && options?.allowedQueryMethod === 'POST') return false
  return true
}

/**
 * Creates a default-allow read-only preview path policy with explicit app-owned
 * denylists (credential/OAuth endpoints) and optional side-effect-free POST
 * query envelope allowances. Writes remain blocked by HTTP method.
 */
export function createReadonlyPreviewPolicy(
  options: ReadonlyPreviewPolicyOptions = {},
): (requestPath: string) => PreviewReadAuthorization {
  const blockedReadPaths = options.blockedReadPaths
  const postQueryPaths = options.postQueryPaths

  return function readonlyPreviewRead(requestPath: string): PreviewReadAuthorization {
    const normalized = normalizeReadonlyPreviewPath(requestPath)
    const denied = matchesPath(normalized, blockedReadPaths)
    const queryMethod = !denied && matchesPath(normalized, postQueryPaths) ? ('POST' as const) : undefined
    return {
      sideEffectFree: !denied,
      actorCanRead: !denied,
      targetCanRead: true,
      containsCredentials: denied,
      ...(queryMethod ? { queryMethod } : {}),
    }
  }
}

export const allowAllReadonlyPreviewReads = createReadonlyPreviewPolicy()
