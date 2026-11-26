import { useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { usePreviewChrome } from '@trada/ui/shell'
import { SESSION_REVOKED_EVENT, SESSION_REVOKED_STORAGE_KEY, notifySessionRevoked } from '@trada/ui/sessionGuard'
import { FullscreenState, LoadingState } from '@trada/ui/states'
import { ThemeProvider } from '@trada/ui/theme'
import { createToastDispatcher } from '@trada/ui/toast'
import { createThemePreferenceController, DEFAULT_THEME, THEME_CACHE_PREFIX } from './themePreferenceController'

export { createThemePreferenceController, DEFAULT_THEME, THEME_CACHE_PREFIX } from './themePreferenceController'

/** Mount inside an authenticated App root with the actual PassAuth actor ID. */
export function AccountThemeProvider({ authUserId, preview = false, toastEventName, children }: {
  authUserId: string | null
  preview?: boolean
  toastEventName?: string
  children: ReactNode
}) {
  const previewChrome = usePreviewChrome()
  const isPreview = preview || Boolean(previewChrome?.banner) || isReadOnlyPreviewActive()
  const controller = useMemo(() => createThemePreferenceController({
    authUserId,
    preview: isPreview,
  }), [authUserId, isPreview])
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot)
  const toast = useMemo(() => toastEventName ? createToastDispatcher(toastEventName) : null, [toastEventName])

  useEffect(() => {
    controller.start()
    return () => controller.dispose()
  }, [controller])

  // A first GET can return 401 before the App has mounted its session guard.
  // Dispatch after the revoked state commits so the App's existing gate receives it.
  useEffect(() => {
    if (!state.notifyRevocation) return
    if (state.localOnlyRevocation) window.dispatchEvent(new Event(SESSION_REVOKED_EVENT))
    else notifySessionRevoked()
  }, [state.notifyRevocation, state.localOnlyRevocation])

  // The theme menu may have closed before an asynchronous failure arrives.
  // Reuse the App's existing ToastProvider and keep the menu error for retry.
  useEffect(() => {
    if (state.error && !state.silentError && authUserId && !isPreview && !state.revoked) toast?.(state.error, 'error')
  }, [authUserId, isPreview, state.error, state.revoked, state.silentError, toast])

  useEffect(() => {
    if (!authUserId || isPreview) return
    const cacheKey = `${THEME_CACHE_PREFIX}${authUserId}`
    const onStorage = (event: StorageEvent) => {
      if (event.key === SESSION_REVOKED_STORAGE_KEY && event.newValue !== null) { controller.revoke(false); return }
      if (event.key === cacheKey) void controller.refresh(false, false, false, true)
    }
    const onRevoked = () => controller.revoke(false)
    const onFocus = () => { void controller.refresh(false, false, false, true) }
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) void controller.refresh(false, false, false, true) }
    window.addEventListener('storage', onStorage)
    window.addEventListener(SESSION_REVOKED_EVENT, onRevoked)
    window.addEventListener('focus', onFocus)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      window.removeEventListener('storage', onStorage)
      window.removeEventListener(SESSION_REVOKED_EVENT, onRevoked)
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [authUserId, controller, isPreview])

  if (!authUserId && !isPreview) {
    return <ThemeProvider theme={DEFAULT_THEME} onThemeChange={() => undefined} readOnly readOnlyReason="当前模式无法保存主题设置">
      {children}
    </ThemeProvider>
  }
  if (!state.ready) {
    return <ThemeProvider theme={DEFAULT_THEME} onThemeChange={() => undefined} readOnly>
      <FullscreenState loading><LoadingState message="正在读取主题设置…" /></FullscreenState>
    </ThemeProvider>
  }
  return <ThemeProvider
    theme={state.theme}
    onThemeChange={controller.select}
    saving={state.saving}
    readOnly={isPreview || state.revoked || state.uncertain || !state.revisionKnown}
    readOnlyReason={isPreview ? '只读模拟中不可修改' : state.revoked ? '登录已失效，请重新登录' : state.uncertain || !state.revisionKnown ? '请先重新读取主题设置' : undefined}
    error={state.error ?? undefined}
    onRetry={controller.retry}
  >
    {children}
  </ThemeProvider>
}
