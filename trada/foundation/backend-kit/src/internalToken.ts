import { timingSafeEqual } from 'node:crypto'

export const INTERNAL_PLATFORM_TOKEN_HEADER = 'x-trada-internal-token'

type HeaderRequest = {
  get(name: string): string | undefined
}

type Next = (error?: unknown) => void

export interface InternalPlatformTokenGuardOptions<UnauthorizedError extends Error> {
  expectedToken: string | undefined
  createUnauthorizedError: () => UnauthorizedError
}

/**
 * The only shared invariant for app-to-app internal endpoints. Callers keep their
 * own error class, route namespace, authorization, and business semantics.
 */
export function hasValidInternalPlatformToken(
  providedToken: string | undefined,
  expectedToken: string | undefined,
): boolean {
  if (!providedToken || !expectedToken) {
    return false
  }

  const provided = Buffer.from(providedToken)
  const expected = Buffer.from(expectedToken)
  return provided.length === expected.length && timingSafeEqual(provided, expected)
}

export function createInternalPlatformTokenGuard<UnauthorizedError extends Error>({
  expectedToken,
  createUnauthorizedError,
}: InternalPlatformTokenGuardOptions<UnauthorizedError>) {
  return (request: HeaderRequest, _response: unknown, next: Next) => {
    if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), expectedToken)) {
      next(createUnauthorizedError())
      return
    }

    next()
  }
}
