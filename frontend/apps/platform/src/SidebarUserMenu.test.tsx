import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { PreviewChromeContext } from '../../../../trada/design-system/src/previewContext'

describe('shared sidebar user menu', () => {
  it('keeps identity visible and exposes actions with keyboard focus and Escape recovery', async () => {
    const logout = vi.fn(), binding = vi.fn(), preview = vi.fn()
    render(<PreviewChromeContext.Provider value={{ action: null, banner: null, onOpenPreview: preview }}>
      <SidebarUserMenu identity={<><strong>验收管理员</strong><span>管理员</span></>}>
        <SidebarUserMenuAction label="飞书账号" icon={null} onClick={binding} />
        <SidebarUserMenuAction label="退出登录" icon={null} onClick={logout} />
      </SidebarUserMenu>
    </PreviewChromeContext.Provider>)
    const trigger = screen.getByRole('button', { name: '用户菜单' })
    expect(trigger).toHaveTextContent('验收管理员管理员')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    await waitFor(() => expect(screen.getByRole('menuitem', { name: '只读模拟用户' })).toHaveFocus())
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(screen.getByRole('menuitem', { name: '飞书账号' })).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    await waitFor(() => expect(trigger).toHaveFocus())
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(trigger)
    fireEvent.click(await screen.findByRole('menuitem', { name: '退出登录' }))
    expect(logout).toHaveBeenCalledTimes(1)
    expect(binding).not.toHaveBeenCalled()
    expect(preview).not.toHaveBeenCalled()
  })
  it('excludes preview for ordinary accounts and preserves disabled actions', async () => {
    const logout = vi.fn()
    render(<SidebarUserMenu identity={<><strong>普通账号</strong><span>普通用户</span></>}><SidebarUserMenuAction label="退出登录" disabled icon={null} onClick={logout} /></SidebarUserMenu>)
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(await screen.findByRole('menuitem', { name: '退出登录' })).toBeDisabled()
    expect(screen.queryByRole('menuitem', { name: '只读模拟用户' })).not.toBeInTheDocument()
  })
})
