import { createContext, useContext, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { Eye, UserRound } from 'lucide-react'
import { FloatingPopover } from './floating'
import { PreviewChromeContext } from './previewContext'
import { displayRemark } from './displayRemark'
import { ThemeSelector } from './theme'

export interface SidebarChromeContextValue {
  collapsed: boolean
  versionLabel: string
  versionTitle: string
  isLocalDev: boolean
  nextUpdateLabel: string
  onOpenUpdate?: () => void
}

export const SidebarChromeContext = createContext<SidebarChromeContextValue | null>(null)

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

function resolveAvatarInitial(displayName: string): string {
  const trimmed = displayName.trim()
  if (!trimmed) return ''
  const first = Array.from(trimmed)[0] ?? ''
  return /^[a-z]$/i.test(first) ? first.toUpperCase() : first
}

function buildTriggerTooltip(userIdentity?: SidebarUserIdentity): string | undefined {
  if (!userIdentity) return undefined
  const parts = [userIdentity.displayName.trim(), userIdentity.role.trim()].filter(Boolean)
  const remark = displayRemark(userIdentity.note, [userIdentity.role])
  if (remark) parts.push(`备注：${remark}`)
  return parts.join(' · ') || '用户菜单'
}

function UserIdentityCard({ displayName, role, username, note }: SidebarUserIdentity) {
  const trimmedName = displayName.trim()
  const trimmedUsername = username?.trim() ?? ''
  const visibleUsername = trimmedUsername && trimmedUsername.toLowerCase() !== trimmedName.toLowerCase() ? trimmedUsername : ''
  const remark = displayRemark(note, [role])
  return (
    <div className="sidebar-user-menu__header">
      <div className="sidebar-user-menu__header-primary">
        <strong className="sidebar-user-menu__header-name">{displayName}</strong>
        {visibleUsername ? <span className="sidebar-user-menu__username">{visibleUsername}</span> : null}
      </div>
      <div className="sidebar-user-menu__metadata">
        <span className="sidebar-user-menu__role">{role}</span>
        {remark ? <span className="sidebar-user-menu__remark">备注：{remark}</span> : null}
      </div>
    </div>
  )
}

/** Applications own identity and actions; the shared menu owns disclosure and focus. */
export function SidebarUserMenu({ identity, userIdentity, children, productActions }: SidebarUserMenuProps) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const preview = useContext(PreviewChromeContext)
  const sidebarChrome = useContext(SidebarChromeContext)
  const collapsed = sidebarChrome?.collapsed ?? false
  const hasUpdate = Boolean(sidebarChrome?.nextUpdateLabel && sidebarChrome?.onOpenUpdate)
  const versionLabel = sidebarChrome?.versionLabel ?? ''
  const versionTitle = sidebarChrome?.versionTitle ?? ''
  const isLocalDev = Boolean(sidebarChrome?.isLocalDev)
  const nextUpdateLabel = sidebarChrome?.nextUpdateLabel ?? ''
  const avatarInitial = userIdentity ? resolveAvatarInitial(userIdentity.displayName) : ''
  const triggerTitle = buildTriggerTooltip(userIdentity)

  return <>
    <button
      type="button"
      className="sidebar-user-menu__trigger"
      ref={triggerRef}
      aria-label="用户菜单"
      aria-describedby={`${menuId}-identity`}
      aria-haspopup="menu"
      aria-expanded={open}
      aria-controls={open ? menuId : undefined}
      title={triggerTitle}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
      }}
    >
      <span
        aria-hidden="true"
        className="sidebar-user-menu__avatar"
        data-initial={avatarInitial || undefined}
      >
        {avatarInitial ? null : <UserRound aria-hidden="true" size={14} />}
        {hasUpdate ? <span aria-hidden="true" className="sidebar-user-menu__update-dot" /> : null}
      </span>
      <span className="sidebar-user-menu__identity" id={`${menuId}-identity`}>
        {userIdentity ? <strong>{userIdentity.displayName}</strong> : identity}
      </span>
    </button>
    <FloatingPopover
      open={open}
      onClose={() => setOpen(false)}
      anchorRef={triggerRef}
      placement={collapsed ? 'right-end' : 'top-start'}
      width={224}
      role="menu"
      label="用户菜单"
      id={menuId}
      initialFocus
      exclusiveGroup="sidebar-user"
      className="sidebar-user-menu__popover"
    >
      <div role="presentation" onClick={(event) => {
        if ((event.target as Element).closest('button:not(:disabled, .theme-selector__retry)')) setOpen(false)
      }}>
        {userIdentity ? <UserIdentityCard {...userIdentity} /> : null}
        <ThemeSelector withinMenu onSelect={() => { setOpen(false); triggerRef.current?.focus({ preventScroll: true }) }} />
        {preview?.onOpenPreview ? <SidebarUserMenuAction disabled={preview.previewBusy} icon={<Eye aria-hidden="true" size={16} />} label="只读模拟用户" onClick={preview.onOpenPreview} /> : null}
        {productActions}
        {children}
        {versionLabel || hasUpdate ? (
          <div className="sidebar-user-menu__footer">
            {versionLabel ? (
              <span
                aria-label={`版本 ${versionLabel}`}
                className="sidebar-user-menu__version"
                title={versionTitle}
              >
                <span>{versionLabel}</span>
                {isLocalDev && !hasUpdate ? <span className="sidebar-user-menu__dev-tag">开发</span> : null}
              </span>
            ) : <span />}
            {hasUpdate && sidebarChrome?.onOpenUpdate ? (
              <button
                aria-label={`发现新版本 ${nextUpdateLabel}，点击查看更新`}
                className="sidebar-user-menu__footer-update"
                role="menuitem"
                title={`发现新版本 ${nextUpdateLabel}，点击查看更新`}
                type="button"
                onClick={sidebarChrome.onOpenUpdate}
              >
                <span aria-hidden="true" className="sidebar-user-menu__footer-update-dot" />
                <span>有更新</span>
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    </FloatingPopover>
  </>
}

export function SidebarUserMenuAction({ label, icon, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: ReactNode }) {
  return <button {...props} type="button" role="menuitem" className="sidebar-user-menu__action"><span aria-hidden="true">{icon}</span><span>{label}</span></button>
}
