import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import { MobileMenuAction, SidebarUserMenuAction, usePreviewChrome } from '@trada/ui/shell'
import { SESSION_REVOKED_EVENT } from '@trada/ui/sessionGuard'
import { FeishuSettingsDialog } from './FeishuSettingsDialog'
import { feishuIntegrationHref } from './navigation'
import { FEISHU_IDENTITY_CHANGED_EVENT, FEISHU_IDENTITY_INVALIDATION_KEY } from './identityChanges'

export { FeishuSettingsDialog } from './FeishuSettingsDialog'

export type FeishuSettingsRequest = {
  module?: 'seal' | 'expenses'
  connectionId?: string
  tenantKey?: string
  onConnected?: () => void
}
type SettingsAction = { open: (request?: FeishuSettingsRequest) => void; openPage: () => void; canContinue: () => boolean }
const SettingsContext = createContext<SettingsAction | null>(null)

export function useFeishuSettings(): SettingsAction | null { return useContext(SettingsContext) }

/** The product root owns URL consumption and identity requests; UI receives actions only. */
export function FeishuSettingsProvider({ children, disabled = false, navigate, onOpenPage }: {
  children: ReactNode
  disabled?: boolean
  navigate?: (href: string) => void
  onOpenPage?: () => void
}) {
  const preview = usePreviewChrome()
  const [open, setOpen] = useState(false)
  const [request, setRequest] = useState<FeishuSettingsRequest>()
  const [requestId, setRequestId] = useState(0)
  const [revoked, setRevoked] = useState(false)
  const blocked = disabled || revoked || Boolean(preview?.banner)
  const allowed = useRef(!blocked)
  const openedPersonalPage = useRef(false)
  useLayoutEffect(() => {
    allowed.current = !blocked
    return () => { allowed.current = false }
  }, [blocked])

  useEffect(() => {
    const revoke = () => { allowed.current = false; setRevoked(true); setOpen(false); setRequest(undefined) }
    window.addEventListener(SESSION_REVOKED_EVENT, revoke)
    return () => window.removeEventListener(SESSION_REVOKED_EVENT, revoke)
  }, [])
  useEffect(() => {
    const refresh = () => { if (allowed.current) window.dispatchEvent(new Event(FEISHU_IDENTITY_CHANGED_EVENT)) }
    const storage = (event: StorageEvent) => {
      if (event.key === FEISHU_IDENTITY_INVALIDATION_KEY && event.newValue && event.newValue !== event.oldValue) refresh()
    }
    const focus = () => {
      if (!openedPersonalPage.current) return
      openedPersonalPage.current = false
      refresh()
    }
    window.addEventListener('storage', storage)
    window.addEventListener('focus', focus)
    return () => { window.removeEventListener('storage', storage); window.removeEventListener('focus', focus) }
  }, [])
  useEffect(() => {
    if (blocked) { setOpen(false); setRequest(undefined); return }
    const url = new URL(window.location.href)
    if (url.searchParams.get('feishuSettings') !== '1') return
    setOpen(true)
    url.searchParams.delete('feishuSettings')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [blocked])

  return <SettingsContext.Provider value={blocked ? null : {
    open: (next?: FeishuSettingsRequest) => { if (allowed.current) { setRequest(next); setRequestId(value => value + 1); setOpen(true) } },
    // Keep the business workspace intact when the account center lives in another App.
    openPage: () => { if (allowed.current) { if (onOpenPage) onOpenPage(); else { openedPersonalPage.current = true; window.open(feishuIntegrationHref(), '_blank', 'noopener') } } },
    canContinue: () => allowed.current,
  }}>
    {children}
    {open && !blocked ? <FeishuSettingsDialog key={requestId} open request={request} onClose={() => { setOpen(false); setRequest(undefined) }} navigate={navigate} canContinue={() => allowed.current} /> : null}
  </SettingsContext.Provider>
}

export function FeishuPersonalSettings() {
  const settings = useContext(SettingsContext)
  return settings ? <FeishuSettingsDialog open presentation="page" onClose={() => undefined} canContinue={settings.canContinue} /> : null
}

export function FeishuSettingsSidebarAction() {
  const settings = useContext(SettingsContext)
  return settings ? <SidebarUserMenuAction label="飞书设置" icon={<Link2 aria-hidden="true" size={16} />} onClick={() => settings.openPage()} /> : null
}

export function FeishuSettingsMobileAction() {
  const settings = useContext(SettingsContext)
  return settings ? <MobileMenuAction label="飞书设置" icon={<Link2 aria-hidden="true" size={16} />} onClick={() => settings.openPage()} /> : null
}
