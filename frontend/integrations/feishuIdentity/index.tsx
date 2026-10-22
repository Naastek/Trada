import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Link2 } from 'lucide-react'
import { MobileMenuAction, SidebarUserMenuAction, usePreviewChrome } from '@trada/ui/shell'
import { SESSION_REVOKED_EVENT } from '@trada/ui/sessionGuard'
import { FeishuSettingsDialog } from './FeishuSettingsDialog'

export { FeishuSettingsDialog } from './FeishuSettingsDialog'

const SettingsContext = createContext<{ open: () => void } | null>(null)

/** The product root owns URL consumption and identity requests; UI receives actions only. */
export function FeishuSettingsProvider({ children, disabled = false, navigate }: {
  children: ReactNode
  disabled?: boolean
  navigate?: (href: string) => void
}) {
  const preview = usePreviewChrome()
  const [open, setOpen] = useState(false)
  const [revoked, setRevoked] = useState(false)
  const blocked = disabled || revoked || Boolean(preview?.banner)
  const allowed = useRef(!blocked)
  useLayoutEffect(() => {
    allowed.current = !blocked
    return () => { allowed.current = false }
  }, [blocked])

  useEffect(() => {
    const revoke = () => { allowed.current = false; setRevoked(true); setOpen(false) }
    window.addEventListener(SESSION_REVOKED_EVENT, revoke)
    return () => window.removeEventListener(SESSION_REVOKED_EVENT, revoke)
  }, [])
  useEffect(() => {
    if (blocked) { setOpen(false); return }
    const url = new URL(window.location.href)
    if (url.searchParams.get('feishuSettings') !== '1') return
    setOpen(true)
    url.searchParams.delete('feishuSettings')
    window.history.replaceState(window.history.state, '', url.pathname + url.search + url.hash)
  }, [blocked])

  return <SettingsContext.Provider value={blocked ? null : { open: () => { if (allowed.current) setOpen(true) } }}>
    {children}
    {open && !blocked ? <FeishuSettingsDialog open onClose={() => setOpen(false)} navigate={navigate} canContinue={() => allowed.current} /> : null}
  </SettingsContext.Provider>
}

export function FeishuSettingsSidebarAction() {
  const settings = useContext(SettingsContext)
  return settings ? <SidebarUserMenuAction label="飞书设置" icon={<Link2 aria-hidden="true" size={16} />} onClick={settings.open} /> : null
}

export function FeishuSettingsMobileAction() {
  const settings = useContext(SettingsContext)
  return settings ? <MobileMenuAction label="飞书设置" icon={<Link2 aria-hidden="true" size={16} />} onClick={settings.open} /> : null
}
