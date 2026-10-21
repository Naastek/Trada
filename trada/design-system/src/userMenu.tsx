import { useContext, useEffect, useId, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { ChevronDown, Eye, Link2, UserRound } from 'lucide-react'
import { FloatingPopover } from './floating'
import { FeishuSettingsDialog } from './feishuSettings'
import { PreviewChromeContext } from './previewContext'

/** Applications own identity and actions; the shared menu owns disclosure and focus. */
export function SidebarUserMenu({ identity, children }: { identity: ReactNode; children: ReactNode }) {
  const [feishuOpen, setFeishuOpen] = useState(false)
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuId = useId()
  const preview = useContext(PreviewChromeContext)
  useEffect(()=>{
    const url=new URL(window.location.href)
    if (url.searchParams.get('feishuSettings')!=='1' || preview?.banner) return
    setFeishuOpen(true)
    url.searchParams.delete('feishuSettings')
    window.history.replaceState(window.history.state,'',url.pathname+url.search+url.hash)
  },[preview?.banner])
  return <>
    <button type="button" className="sidebar-user-menu__trigger" ref={triggerRef}
      aria-label="用户菜单" aria-describedby={`${menuId}-identity`} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
      }}>
      <UserRound aria-hidden="true" className="sidebar-user-menu__avatar" size={18} />
      <span className="sidebar-user-menu__identity" id={`${menuId}-identity`}>{identity}</span>
      <ChevronDown aria-hidden="true" className="sidebar-user-menu__chevron" size={14} />
    </button>
    <FloatingPopover open={open} onClose={() => setOpen(false)} anchorRef={triggerRef} placement="top-start"
      width={224} role="menu" label="用户菜单" id={menuId} initialFocus exclusiveGroup="sidebar-user"
      className="sidebar-user-menu__popover">
      <div className="sidebar-user-menu__heading" role="presentation">{identity}</div>
      <div role="presentation" onClick={(event) => {
        if ((event.target as HTMLElement).closest('button:not(:disabled)')) setOpen(false)
      }}>
        {preview?.onOpenPreview ? <SidebarUserMenuAction disabled={preview.previewBusy} icon={<Eye aria-hidden="true" size={16} />} label="只读模拟用户" onClick={preview.onOpenPreview} /> : null}
        {children}
        {!preview?.banner ? <SidebarUserMenuAction label="飞书设置" icon={<Link2 aria-hidden="true" size={16} />} onClick={() => setFeishuOpen(true)} /> : null}
      </div>
    </FloatingPopover>
    {feishuOpen ? <FeishuSettingsDialog open onClose={() => setFeishuOpen(false)} /> : null}
  </>
}

export function SidebarUserMenuAction({ label, icon, ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { label: string; icon: ReactNode }) {
  return <button {...props} type="button" role="menuitem" className="sidebar-user-menu__action"><span aria-hidden="true">{icon}</span><span>{label}</span></button>
}
