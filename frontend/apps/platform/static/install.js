/* global navigator, console, document, window, fetch, AbortSignal, Element, HTMLAnchorElement, URL, installMobileRefresh */

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('/trada/service-worker.js').catch((error) => {
    console.warn('Trada 离线入口暂不可用', error)
  })
}

;(() => {
  const loginPath = '/trada/login?next=/trada/'
  const overviewPath = '/trada/'
  const status = document.getElementById('session-status')
  const launcher = document.getElementById('app-launcher')
  const retry = document.getElementById('session-retry')
  const loginActions = document.getElementById('login-actions')
  const previewExit = document.getElementById('preview-exit')
  // Sub-app entry shells load install.js only to register the shared service worker.
  if (!status || !launcher || !retry || !loginActions) return
  const SESSION_IDLE_TIMEOUT_MS = 60 * 60 * 1000
  const SESSION_RECENT_VERIFY_WINDOW_MS = 60 * 1000
  const SESSION_REVOKED_STORAGE_KEY = 'trada:session-revoked-at'
  let lastActivityAt = Date.now()
  let lastSessionVerifiedAt = 0
  let idleTimer = null
  let trusted = false
  let activePreview = null
  let sessionCheckInFlight = null
  let openingApp = false

  async function fetchSession(path, options = {}) {
    return fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
      ...options,
    })
  }

  function displayNameFor(account) {
    const displayName = typeof account.displayName === 'string' ? account.displayName.trim() : ''
    const username = typeof account.username === 'string' ? account.username.trim() : ''
    return displayName || username || '当前账号'
  }

  function showLoginEntry() {
    window.location.assign(loginPath)
  }

  function showLoginFallback(message) {
    status.textContent = message
    launcher.hidden = true
    retry.hidden = false
    loginActions.hidden = false
    if (previewExit) previewExit.hidden = true
  }

  function showLauncher(account, previewContext = null) {
    status.textContent = previewContext
      ? `只读模拟 · ${displayNameFor(account)}（实际登录：${displayNameFor(previewContext.actor)}）`
      : `已登录 · ${displayNameFor(account)}`
    if (previewExit) previewExit.hidden = !previewContext
    const enabled = new Set((account.grants ?? []).filter(grant => grant.enabled).map(grant => grant.moduleKey))
    for (const group of launcher.querySelectorAll('.launcher-group')) {
      const links = Array.from(group.querySelectorAll('a.app-link'))
      for (const link of links) {
        const moduleKey = new URL(link.href).pathname.split('/')[2]
        link.hidden = moduleKey !== 'passauth' && !account.isPlatformAdmin && !enabled.has(moduleKey)
      }
      group.hidden = links.every(link => link.hidden)
    }
    launcher.hidden = false
    retry.hidden = true
    loginActions.hidden = true
    if (window.location.pathname !== '/trada/' && window.location.pathname !== '/trada') {
      window.location.assign(overviewPath)
    }
  }

  async function loadSession({ redirectOnMissing = true } = {}) {
    if (sessionCheckInFlight) return sessionCheckInFlight
    status.textContent = '正在检查登录状态'
    retry.disabled = true
    sessionCheckInFlight = (async () => {
      try {
        const [previewResponse, response] = await Promise.all([
          fetchSession('/trada/passauth/api/passauth/readonly-preview', {
            headers: { accept: 'application/json' },
          }),
          fetchSession('/trada/passauth/api/auth/me', {
            headers: { accept: 'application/json', 'x-trada-preview-id': 'none' },
          }),
        ])
        if (!previewResponse.ok) throw new Error('身份状态暂不可用')
        const preview = await previewResponse.json()
        if (!preview || typeof preview.invalid !== 'boolean' || !Object.prototype.hasOwnProperty.call(preview, 'context')) throw new Error('身份状态无效')
        if (preview.invalid) {
          activePreview = null
          launcher.hidden = true
          if (previewExit) previewExit.hidden = true
          window.location.assign('/trada/passauth/')
          return false
        }
        if (preview.context !== null) {
          activePreview = preview.context
          trusted = false
          scheduleIdleExpiry()
          showLauncher({
            ...preview.context.target,
            isPlatformAdmin: false,
            grants: (Array.isArray(preview.modules) ? preview.modules : []).map(moduleKey => ({ moduleKey, enabled: true })),
          }, preview.context)
          return true
        }
        activePreview = null

        if (response.status === 401 || response.status === 403) {
          if (redirectOnMissing) showLoginEntry()
          else showLoginFallback('登录已过期，请重新登录')
          return false
        }

        if (!response.ok) throw new Error('身份状态暂不可用')
        const body = await response.json()

        if (!body.account) {
          if (redirectOnMissing) showLoginEntry()
          else showLoginFallback('登录已过期，请重新登录')
          return false
        }

        if (body.account.mustChangePassword) {
          showLoginEntry()
          return false
        }
        trusted = body.trusted === true
        lastSessionVerifiedAt = Date.now()
        scheduleIdleExpiry()
        showLauncher(body.account)
        return true
      } catch {
        showLoginFallback('暂时无法检查登录状态，请重试')
        return false
      } finally {
        retry.disabled = false
        sessionCheckInFlight = null
      }
    })()
    return sessionCheckInFlight
  }

  function scheduleIdleExpiry() {
    if (idleTimer !== null) window.clearTimeout(idleTimer)
    if (trusted) return
    const remaining = Math.max(0, SESSION_IDLE_TIMEOUT_MS - (Date.now() - lastActivityAt))
    idleTimer = window.setTimeout(() => {
      if (Date.now() - lastActivityAt >= SESSION_IDLE_TIMEOUT_MS) showLoginEntry()
      else scheduleIdleExpiry()
    }, remaining)
  }

  launcher.addEventListener('click', (event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    const link = target.closest('a.app-link')
    if (!(link instanceof HTMLAnchorElement) || link.hidden) return
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    const recentlyVerified = lastSessionVerifiedAt > 0 && (Date.now() - lastSessionVerifiedAt) < SESSION_RECENT_VERIFY_WINDOW_MS
    if (recentlyVerified && (trusted || (Date.now() - lastActivityAt) < SESSION_IDLE_TIMEOUT_MS)) {
      if (trusted && !activePreview) {
        void fetch('/trada/passauth/api/auth/session', {
          method: 'POST',
          credentials: 'same-origin',
          cache: 'no-store',
          keepalive: true,
          headers: { accept: 'application/json' },
        }).catch(() => {})
      }
      return
    }
    event.preventDefault()
    if (openingApp) return
    openingApp = true
    void (async () => {
      const sessionActive = await loadSession({ redirectOnMissing: false })
      if (!sessionActive || link.hidden) return
      if (trusted && !activePreview) {
        try {
          const response = await fetchSession('/trada/passauth/api/auth/session', {
            method: 'POST',
            headers: { accept: 'application/json' },
          })
          if (response.status === 401) return showLoginEntry()
          if (!response.ok) throw new Error('会话续期失败')
        } catch {
          showLoginFallback('无法验证登录状态，请重试')
          return
        }
      }
      window.location.assign(link.href)
    })().finally(() => { openingApp = false })
  })
  if (previewExit) {
    previewExit.addEventListener('click', () => {
      previewExit.disabled = true
      void fetchSession('/trada/passauth/api/passauth/readonly-preview', {
        method: 'DELETE',
        headers: { accept: 'application/json' },
      }).finally(() => {
        previewExit.disabled = false
        void loadSession({ redirectOnMissing: false })
      })
    })
  }
  window.addEventListener('storage', (event) => {
    if (event.key === SESSION_REVOKED_STORAGE_KEY && event.newValue !== null) showLoginEntry()
  })
  window.addEventListener('focus', () => { void loadSession({ redirectOnMissing: false }) })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') void loadSession({ redirectOnMissing: false })
  })
  for (const eventName of ['pointerdown', 'keydown', 'wheel', 'touchstart']) {
    window.addEventListener(eventName, () => {
      lastActivityAt = Date.now()
      scheduleIdleExpiry()
    }, { passive: true })
  }
  const retrySession = () => loadSession({ redirectOnMissing: false })
  retry.addEventListener('click', retrySession)
  installMobileRefresh(retrySession)
  scheduleIdleExpiry()
  void loadSession()
})()
