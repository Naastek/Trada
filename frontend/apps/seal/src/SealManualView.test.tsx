import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import type { BootstrapPayload } from './api/client'
import { createBootstrap, jsonResponse } from '../tests/fixtures/appTestFixtures'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: () => <div aria-label="PDF 用印预览" />,
}))

describe('Seal visual manual integration', () => {
  let bootstrap: BootstrapPayload

  beforeEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    bootstrap = createBootstrap()
    window.history.replaceState(null, '', '/trada/seal/')
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('keeps 操作指南 visible and accessible in Feishu-only mode for non-admin operators without admin permissions', async () => {
    const feishuOnlyOperator: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      currentUser: {
        ...bootstrap.currentUser,
        isPlatformAdmin: false,
        role: 'operator',
        effectivePermissionKeys: ['page.drafts', 'page.archive', 'case.read'],
      } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(feishuOnlyOperator)))

    render(<App />)

    const nav = await screen.findByRole('navigation', { name: 'Seal 导航' })
    const navButtons = within(nav).getAllByRole('button')
    expect(navButtons.at(-1)).toHaveTextContent('操作指南')
    expect(navButtons.at(-1)).toBeEnabled()

    // Mobile menu also exposes 操作指南 right above 退出登录 without role="menuitem".
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileNav = screen.getByRole('navigation', { name: '手机导航' })
    const mobileManualButton = within(mobileNav).getByRole('button', { name: '操作指南' })
    expect(mobileManualButton).toHaveClass('mobile-menu__item')
    expect(mobileManualButton).not.toHaveAttribute('role', 'menuitem')

    fireEvent.click(navButtons.at(-1)!)

    expect(await screen.findByRole('tab', { name: '核心流程' })).toHaveAttribute('aria-selected', 'true')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('flow')

    // Admin branch & Feishu intake are readonly for ordinary users; inbox & archive are interactive.
    expect(document.querySelector<HTMLElement>('[data-flow-node-id="feishu-intake"]')?.dataset.flowNodeKind).toBe('readonly')
    expect(document.querySelector<HTMLElement>('[data-flow-node-id="admin-assets"]')?.dataset.flowNodeKind).toBe('readonly')
    expect(document.querySelector<HTMLElement>('[data-flow-node-id="inbox"]')?.dataset.flowNodeKind).toBe('interactive')

    fireEvent.click(screen.getByRole('tab', { name: '界面图解' }))
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('anatomy')
    expect(screen.getByText('PDF 电子签章画布工作台')).toBeInTheDocument()
    expect(document.querySelector('.trada-sk-paper__seal-svg')).not.toBeNull()

    fireEvent.click(screen.getByRole('tab', { name: '规则与红线' }))
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('rules')
    expect(screen.getByText('安全盖章 3 步核验')).toBeInTheDocument()

    // Clicking an interactive node navigates cleanly and clears manualTab.
    fireEvent.click(screen.getByRole('tab', { name: '核心流程' }))
    fireEvent.click(document.querySelector<HTMLButtonElement>('[data-flow-node-id="inbox"]')!)

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('view')).toBe('drafts')
      expect(new URLSearchParams(window.location.search).has('manualTab')).toBe(false)
    })
  })

  it('preserves direct ?view=manual&manualTab=anatomy load in Feishu-only mode even when user has minimal permissions', async () => {
    window.history.replaceState(null, '', '/trada/seal/?view=manual&manualTab=anatomy')
    const minimalUser: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      currentUser: {
        ...bootstrap.currentUser,
        isPlatformAdmin: false,
        role: 'operator',
        effectivePermissionKeys: ['page.archive'],
      } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(minimalUser)))

    render(<App />)

    expect(await screen.findByRole('tab', { name: '界面图解' })).toHaveAttribute('aria-selected', 'true')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('anatomy')
  })

  it('routes clicking 操作指南 through draft leave protection when workbench has unsaved content', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
    render(<App />)

    const reasonInput = await screen.findByLabelText('用印标题与事由')
    fireEvent.change(reasonInput, { target: { value: '未保存的合同用印事由' } })

    const nav = screen.getByRole('navigation', { name: 'Seal 导航' })
    fireEvent.click(within(nav).getByRole('button', { name: '操作指南' }))

    const leaveDialog = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    expect(leaveDialog).toBeInTheDocument()

    // Cancelling keeps the user in workbench with unsaved content intact.
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '继续编辑' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '离开前保存草稿？' })).not.toBeInTheDocument())
    expect(screen.getByLabelText('用印标题与事由')).toHaveValue('未保存的合同用印事由')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('workbench')

    // Discarding proceeds cleanly to 操作指南.
    fireEvent.click(within(nav).getByRole('button', { name: '操作指南' }))
    const leaveDialogAgain = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    fireEvent.click(within(leaveDialogAgain).getByRole('button', { name: '不保存离开' }))

    expect(await screen.findByRole('tab', { name: '核心流程' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')
  })

  it('lets Seal admins click the signing-assets branch node to open 印章与签名', async () => {
    window.history.replaceState(null, '', '/trada/seal/?view=manual&manualTab=flow')
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input)
        if (path.includes('/trada/folio/api/signing-assets')) {
          return jsonResponse({
            actor: {
              authUserId: 'user-admin',
              displayName: '管理员',
              isPlatformAdmin: true,
              canEditStamps: true,
              readonlyPreview: false,
            },
            folders: [],
            owners: [],
            assets: [],
          })
        }
        if (path.includes('/trada/folio/api/bootstrap')) return jsonResponse({ records: [] })
        return jsonResponse(bootstrap)
      }),
    )

    render(<App />)

    expect(await screen.findByRole('tab', { name: '核心流程' })).toBeInTheDocument()
    const adminNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="admin-assets"]')
    expect(adminNode?.dataset.flowNodeKind).toBe('interactive')
    fireEvent.click(adminNode!)

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('view')).toBe('assets')
      expect(new URLSearchParams(window.location.search).has('manualTab')).toBe(false)
    })
  })
})
