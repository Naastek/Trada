const parameter = 'previewUser'

export function previewUserId(): string {
  return typeof window === 'undefined' ? '' : new URL(window.location.href).searchParams.get(parameter) ?? ''
}

export function setPreviewUserId(id: string) {
  const url = new URL(window.location.href)
  if (id) url.searchParams.set(parameter, id)
  else url.searchParams.delete(parameter)
  window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
}

export function previewRequest(url: string, init?: RequestInit): RequestInit | undefined {
  const id = previewUserId()
  if (!id) return init
  // Logout always revokes the real session, never a simulated identity.
  if ((url === '/api/auth/logout' || url === '/trada/formdesk/api/auth/logout') && init?.method?.toUpperCase() === 'POST') return init
  const formdesk = url.startsWith('/api/') || url.startsWith('/trada/formdesk/api/')
  if (!formdesk) {
    if (url.startsWith('/trada/passauth/api/auth/me')) return init
    throw new Error('用户预览中无法打开其他应用资料，请先退出预览。')
  }
  const method = (init?.method ?? 'GET').toUpperCase()
  if (method !== 'GET' && method !== 'HEAD') {
    throw new Error('当前为只读预览，请退出预览后修改。')
  }
  const headers = new Headers(init?.headers)
  headers.set('X-FormDesk-Preview-User', id)
  return { ...init, headers: Object.fromEntries(headers.entries()) }
}
