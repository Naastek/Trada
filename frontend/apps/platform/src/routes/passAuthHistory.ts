import type { AccountDetailSection } from './AccountDetail'

const DETAIL_HISTORY_INDEX = '__passauthDetailHistoryIndex'

export function detailHistoryIndex(): number | null {
  const value: unknown = window.history.state?.[DETAIL_HISTORY_INDEX]
  return typeof value === 'number' && Number.isInteger(value) ? value : null
}

export function markDetailHistoryEntry(index: number, url?: string) {
  const state = window.history.state
  window.history.replaceState({ ...(state && typeof state === 'object' ? state : {}), [DETAIL_HISTORY_INDEX]: index }, '', url ?? window.location.href)
}

export function pushPassAuthViewHistory(url: URL) {
  const currentIndex = detailHistoryIndex() ?? 0
  if (detailHistoryIndex() === null) markDetailHistoryEntry(currentIndex)
  const state = window.history.state
  window.history.pushState(
    { ...(state && typeof state === 'object' ? state : {}), [DETAIL_HISTORY_INDEX]: currentIndex + 1 },
    '',
    `${url.pathname}${url.search}${url.hash}`,
  )
}

export function writeDetailUrl(accountId: string | null, section: AccountDetailSection, replace = false) {
  const url = new URL(window.location.href)
  if (accountId) {
    url.searchParams.set('account', accountId)
    url.searchParams.set('section', section)
  } else {
    url.searchParams.delete('account')
    url.searchParams.delete('section')
  }
  const index = (detailHistoryIndex() ?? 0) + (replace ? 0 : 1)
  const state = window.history.state
  window.history[replace ? 'replaceState' : 'pushState']({ ...(state && typeof state === 'object' ? state : {}), [DETAIL_HISTORY_INDEX]: index }, '', `${url.pathname}${url.search}${url.hash}`)
}

export function writePermissionAppUrl(key: string | undefined) {
  const url = new URL(window.location.href)
  if (key) url.searchParams.set('permissionApp', key)
  else url.searchParams.delete('permissionApp')
  markDetailHistoryEntry(detailHistoryIndex() ?? 0, url.href)
  return url.href
}
