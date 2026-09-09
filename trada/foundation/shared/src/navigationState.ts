export type SearchParamUpdates = Record<string, string | null | undefined>

export interface NavigationStateEnvironment {
  hash: string
  pathname: string
  search: string
  replaceState(path: string): void
}

export function readAllowedSearchParam<T extends string>(
  key: string,
  allowed: readonly T[],
  search?: string,
): T | null {
  const value = new URLSearchParams(search ?? window.location.search).get(key)
  return value !== null && (allowed as readonly string[]).includes(value) ? value as T : null
}

function browserNavigationEnvironment(): NavigationStateEnvironment {
  return {
    hash: window.location.hash,
    pathname: window.location.pathname,
    search: window.location.search,
    replaceState: (path) => window.history.replaceState(null, '', path),
  }
}

export function replaceSearchParams(
  updates: SearchParamUpdates,
  environment: NavigationStateEnvironment = browserNavigationEnvironment(),
): void {
  const { hash, pathname, search } = environment
  const params = new URLSearchParams(search)

  for (const [key, value] of Object.entries(updates)) {
    if (value === null || value === undefined) {
      params.delete(key)
    } else {
      params.set(key, value)
    }
  }

  const nextSearch = params.toString()
  environment.replaceState(`${pathname}${nextSearch ? `?${nextSearch}` : ''}${hash}`)
}
