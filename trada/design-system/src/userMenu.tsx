import { useContext, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ChevronDown, Eye, UserRound } from 'lucide-react'
import { FloatingPopover } from './floating'
import { PreviewChromeContext } from './previewContext'
import { displayRemark } from './displayRemark'
import { ThemeSelector } from './theme'

export interface SidebarUserIdentity {
  displayName: string
  role: string
  username?: string
  note?: string
}

type SidebarUserMenuProps = { children: ReactNode; productActions?: ReactNode } & (
  | { userIdentity: SidebarUserIdentity; identity?: never }
  | { /** @deprecated Use userIdentity for consistent identity presentation. */ identity: ReactNode; userIdentity?: never }
)

function UserIdentity({ displayName, role, username, note }: SidebarUserIdentity) {
  const trimmedName = displayName.trim()
  const trimmedUsername = username?.trim() ?? ''
  const visibleUsername = trimmedUsername && trimmedUsername.toLowerCase() !== trimmedName.toLowerCase() ? trimmedUsername : ''
  const remark = displayRemark(note, [role])
  return <><strong>{displayName}</strong><span className="sidebar-user-menu__metadata">
    {visibleUsername ? <><span className="sidebar-user-menu__username">{visibleUsername}</span>{' '}</> : null}
    <span className="sidebar-user-menu__role">{role}</span>
    {remark ? <>{' '}<span className="sidebar-user-menu__remark">备注：{remark}</span></> : null}
  </span></>
}

/** Applications own identity and actions; the shared menu owns disclosure and focus. */
export function SidebarUserMenu({ identity, userIdentity, children, productActions }: SidebarUserMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const preview = useContext(PreviewChromeContext)
  return <>
    <button type="button" className="sidebar-user-menu__trigger" ref={triggerRef}
      aria-label="用户菜单" aria-describedby={`${menuId}-identity`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
      }}>
      <UserRound aria-hidden="true" className="sidebar-user-menu__avatar" size={18} />
      <span className="sidebar-user-menu__identity" id={`${menuId}-identity`}>{userIdentity ? <UserIdentity {...userIdentity} /> : identity}</span>
      <ChevronDown aria-hidden="true" className="sidebar-user-menu__chevron" size={14} />
    </button>
    <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef} placement="top-start"
      width={224} role="menu" label="用户菜单" id={menuId} initialFocus exclusiveGroup="sidebar-user"
      className="sidebar-user-menu__popover">
      <div role="presentation" onClick={(event) => {
        if ((event.target as Element).closest('button:not(:disabled, .theme-selector__retry)')) setOpen(false)
      }}>
        <ThemeSelector withinMenu onSelect={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }) }} />
        {preview?.onOpenPreview ? <SidebarUserMenuAction disabled={preview.previewBusy} icon={<Eye aria-hidden="true" size={16} />} label="只读模拟用户" onClick={preview.onOpenPreview} /> : null}
        {productActions}
        {children}
      </div>
    </FloatingPopover>
  </>
}

export function SidebarUserMenuAction({ label, icon, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: ReactNode }) {
  return <button {...props} type="button" role="menuitem" className="sidebar-user-menu__action"><span aria-hidden="true">{icon}</span><span>{label}</span></button>
}
