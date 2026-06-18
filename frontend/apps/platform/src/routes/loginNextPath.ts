const ALLOWED_NEXT_PATHS = ['/', '/formdesk', '/stoka', '/seal', '/passauth', '/account-center'] as const
const NEXT_PATH_BASE_URL = 'https://trada.local'

export function safeNextPath(rawNextPath: string | null): string | null {
  const raw = rawNextPath?.trim()

  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return null
  }

  let nextUrl: URL

  try {
    nextUrl = new URL(raw, NEXT_PATH_BASE_URL)
  } catch {
    return null
  }

  if (nextUrl.origin !== NEXT_PATH_BASE_URL) {
    return null
  }

  const allowed = ALLOWED_NEXT_PATHS.some((path) => {
    if (path === '/') {
      return nextUrl.pathname === '/'
    }

    return nextUrl.pathname === path || nextUrl.pathname.startsWith(`${path}/`)
  })

  return allowed ? `${nextUrl.pathname}${nextUrl.search}${nextUrl.hash}` : null
}
