import { fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { api } from './api'
import type { Catalog } from './model'

vi.mock('./api', async (importOriginal) => ({
  ...await importOriginal<typeof import('./api')>(),
  api: {
    authorizePrint: vi.fn().mockResolvedValue({ authorized: true }),
    bootstrap: vi.fn(),
    template: vi.fn(),
    catalog: vi.fn(),
    save: vi.fn(),
    refreshPassAuthSession: vi.fn(),
    logout: vi.fn(),
  },
  toast: vi.fn(),
}))

const emptyCatalog: Catalog = { entities: [], contacts: [] }

describe('Label 操作指南与草稿保活', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.localStorage?.clear?.()
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      if (input === '/trada/passauth/api/auth/preferences/theme' && init?.method === 'GET') {
        return Response.json({ theme: 'turquoise', revision: 0 })
      }
      throw new Error(`Unexpected Label manual test request: ${String(input)}`)
    })
    window.history.replaceState(null, '', '/trada/label/')
    vi.mocked(api.bootstrap).mockResolvedValue({
      actor: { authUserId: 'label-manual-user', displayName: '标签测试员', isPlatformAdmin: false },
    })
    vi.mocked(api.template).mockResolvedValue({ template: null, version: 0 })
    vi.mocked(api.catalog).mockResolvedValue(emptyCatalog)
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    vi.unstubAllGlobals()
  })

  it('shows 操作指南 at the bottom of the sidebar and preserves unsaved editor drafts across round-trips', async () => {
    render(<App />)
    await screen.findByRole('button', { name: '添加字段' })

    const desktopNav = screen.getByRole('navigation', { name: 'Label 主导航' })
    const navButtons = within(desktopNav).getAllByRole('button')
    expect(navButtons.at(-1)).toHaveAccessibleName('操作指南')
    expect(navButtons.at(-1)).toHaveAttribute('title', '操作指南')

    // Modify editor draft and confirm dirty state before leaving editor
    fireEvent.change(screen.getByLabelText('样品名称'), { target: { value: '乌龙茶高香样品' } })
    fireEvent.change(screen.getByLabelText('储存方式'), { target: { value: '常温避光密封' } })
    expect(screen.getByText('未保存')).toBeInTheDocument()

    // Navigate to 操作指南 via sidebar
    fireEvent.click(within(desktopNav).getByRole('button', { name: '操作指南' }))
    expect(await screen.findByText('双栏毫米级 A4 标签工作台')).toBeInTheDocument()
    expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(window.location.search).toBe('?view=manual&manualTab=flow')

    // Verify split-canvas crop schematic renders on the same screen
    const anatomy = document.querySelector('[data-anatomy-preset="split-canvas"]')
    expect(anatomy).toBeInTheDocument()
    expect(document.querySelector('.trada-sk-paper__crop-svg')).toBeInTheDocument()

    // Click interactive stage node to return to editor
    const layoutNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="label-layout"]')
    expect(layoutNode).toBeTruthy()
    fireEvent.click(layoutNode!)

    // Draft inputs & dirty status remain 100% intact and manualTab is cleaned from URL
    expect(window.location.search).toBe('?view=editor')
    expect(screen.getByLabelText('样品名称')).toHaveValue('乌龙茶高香样品')
    expect(screen.getByLabelText('储存方式')).toHaveValue('常温避光密封')
    expect(screen.getByText('未保存')).toBeInTheDocument()
  })

  it('respects direct deep link to ?view=manual&manualTab=rules without rewriting back to editor', async () => {
    window.history.replaceState(null, '', '/trada/label/?view=manual&manualTab=rules')
    render(<App />)

    expect(await screen.findByText('3 mm 裁切安全区准则')).toBeInTheDocument()
    expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    expect(window.location.search).toBe('?view=manual&manualTab=rules')
    expect(screen.getByText('开启裁切参考线')).toBeInTheDocument()
    // Deep link to manualTab=rules opens all rules expanded
    expect(document.querySelectorAll('.trada-manual-dual-rule').length).toBeGreaterThanOrEqual(3)

    // Mobile menu renders 操作指南 above logout without role="menuitem"
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileMenu = document.querySelector('.mobile-menu')!
    const manualMobileBtn = within(mobileMenu as HTMLElement).getByRole('button', { name: '操作指南' })
    expect(manualMobileBtn).toHaveClass('mobile-menu__item--active')
    expect(manualMobileBtn).not.toHaveAttribute('role', 'menuitem')
  })
})
