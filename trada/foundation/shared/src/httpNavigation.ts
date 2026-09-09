export interface BrowserNavigationRequest {
  method?: string | null
  accept?: string | null
  secFetchDest?: string | null
  requestedWith?: string | null
}

const HTML_NAVIGATION_FETCH_DESTS = new Set(['document', 'iframe'])

export function isBrowserHtmlNavigationRequest({
  method,
  accept,
  secFetchDest,
  requestedWith,
}: BrowserNavigationRequest): boolean {
  const requestMethod = (method ?? 'GET').toUpperCase()
  if (requestMethod !== 'GET' && requestMethod !== 'HEAD') {
    return false
  }

  if ((requestedWith ?? '').toLowerCase() === 'xmlhttprequest') {
    return false
  }

  const fetchDest = (secFetchDest ?? '').toLowerCase()
  if (HTML_NAVIGATION_FETCH_DESTS.has(fetchDest)) {
    return true
  }

  const normalizedAccept = (accept ?? '').toLowerCase()
  if (!normalizedAccept || normalizedAccept === '*/*') {
    return false
  }

  return normalizedAccept.includes('text/html') && !normalizedAccept.includes('application/json')
}
