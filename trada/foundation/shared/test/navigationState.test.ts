import { describe, expect, it, vi } from 'vitest'

import { readAllowedSearchParam, replaceSearchParams, type NavigationStateEnvironment } from '../src/navigationState'

function navigationEnvironment(pathname: string, search: string, hash: string) {
  const replaceState = vi.fn()
  return {
    environment: { pathname, search, hash, replaceState } satisfies NavigationStateEnvironment,
    replaceState,
  }
}

describe('navigation state', () => {
  it('reads only an allowed view value', () => {
    expect(readAllowedSearchParam('view', ['workbench', 'rules'] as const, '?view=rules&filter=mine')).toBe('rules')
    expect(readAllowedSearchParam('view', ['workbench'] as const, '?view=rules&filter=mine')).toBeNull()
  })

  it('replaces selected params without losing unrelated query parameters or hash', () => {
    const { environment, replaceState } = navigationEnvironment('/trada/stoka/', '?view=full_matrix&filter=alerts', '#summary')

    replaceSearchParams({ view: 'sku_trend', subview: null }, environment)

    expect(replaceState).toHaveBeenCalledWith('/trada/stoka/?view=sku_trend&filter=alerts#summary')
  })
})
