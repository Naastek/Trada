import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const state = {
  policy: { name: '费用报销管理办法' },
  categories: [
    { name: '交通费', form: '费用报销', required_attachments: [], note: '日常外出', is_custom: false, overridden: true },
  ],
  item_types: [{ key: '出租车', default_category: '交通费', keywords: ['出租车'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false }],
  context_resolvers: [],
}

const persistedBatch = {
  id: 'batch-1',
  owner_auth_user_id: 'u-normal',
  title: '七月报销',
  status: 'open',
  created_at: '2026-07-13T00:00:00.000Z',
  updated_at: '2026-07-13T01:00:00.000Z',
  item_count: 1,
}

const persistedBatchDetail = {
  batch: persistedBatch,
  items: [],
  exceptions: [],
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

describe('Expenses visual manual integration', () => {
  let currentAccount: { id: string; displayName: string; isPlatformAdmin: boolean }

  beforeEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    window.history.replaceState(null, '', '/trada/expenses/')
    currentAccount = { id: 'u-normal', displayName: '普通员工', isPlatformAdmin: false }

    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: string | URL | Request) => {
        const url = String(input)
        if (url.endsWith('/auth/me')) return response({ account: currentAccount })
        if (url.includes('/auth/preferences/theme')) return response({ theme: 'turquoise', revision: 0 })
        if (url.endsWith('/feishu/setup-status')) {
          return response({
            ready: true,
            connectionConfigured: true,
            identityConfigured: true,
            receiptAccountConfigured: true,
            identity: { feishuUserName: currentAccount.displayName, adminManaged: false },
            receiptAccountUpdatedAt: '2026-07-24T08:00:00.000Z',
          })
        }
        if (url.endsWith('/feishu/receipt-account')) {
          return response({ setting: { value: '户名：张三\n收款人账号：6222\n收款人账号开户行：招行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } })
        }
        if (url.endsWith('/feishu/targets')) return response({ targets: [], defaultConnectionId: '', defaultConnectionResolution: 'selection_required' })
        if (url.endsWith('/batches')) return response({ batches: [persistedBatch] })
        if (url.endsWith(`/batches/${persistedBatch.id}`)) return response(persistedBatchDetail)
        if (url.includes('/rules/state')) return response(state)
        if (url.includes('/history/submissions')) return response({ submissions: [] })
        return response({})
      }),
    )
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows 操作指南 for ordinary users, marks admin branch readonly, syncs manualTab, and preserves keep-alive workbench', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '上传发票与其他附件' })
    const nav = screen.getByRole('navigation', { name: 'Expenses 主导航' })
    const navButtons = within(nav).getAllByRole('button')
    expect(navButtons.at(-1)).toHaveTextContent('操作指南')

    // Mobile menu exposes 操作指南 right above 退出登录 without role="menuitem".
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileNav = screen.getByRole('navigation', { name: '手机导航' })
    const mobileManualButton = within(mobileNav).getByRole('button', { name: '操作指南' })
    expect(mobileManualButton).toHaveClass('mobile-menu__item')
    expect(mobileManualButton).not.toHaveAttribute('role', 'menuitem')

    fireEvent.click(navButtons.at(-1)!)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    expect(screen.queryAllByRole('tab')).toHaveLength(0)
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')

    // Keep-alive workbench stays mounted while hidden.
    expect(document.querySelector('.expenses-keepalive-workbench')).toHaveAttribute('hidden')

    const adminNode = document.querySelector<HTMLElement>('[data-flow-node-id="admin-rules"]')
    expect(adminNode).not.toBeNull()
    expect(adminNode?.dataset.flowNodeKind).toBe('readonly')
    expect(adminNode?.tagName).toBe('DIV')

    // Stage 01 renders rules & mechanism without leaking stage 02 workbench anatomy; stage 02 displays workbench anatomy
    expect(document.querySelector('[data-anatomy-preset]')).toBeNull()
    expect(screen.getByText('票据核验提审 4 步曲')).toBeInTheDocument()

    fireEvent.click(document.querySelector('[data-manual-stage="1"] .trada-manual-rail') as HTMLElement)
    expect(screen.getByText('多批次报销核验工作台')).toBeInTheDocument()

    // Switch to stage 04 (进度跟踪) and click interactive history node
    fireEvent.click(document.querySelector('[data-manual-stage="3"] .trada-manual-rail') as HTMLElement)
    const historyNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="history"]')
    expect(historyNode?.dataset.flowNodeKind).toBe('interactive')
    fireEvent.click(historyNode!)

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('view')).toBe('history')
      expect(new URLSearchParams(window.location.search).has('manualTab')).toBe(false)
    })
  })

  it('allows platform admins to jump from the admin rule branch directly to 规则测试', async () => {
    currentAccount = { id: 'u-admin', displayName: '管理员', isPlatformAdmin: true }
    window.history.replaceState(null, '', '/trada/expenses/?view=manual&manualTab=flow')
    render(<App />)

    await waitFor(() => {
      expect(document.querySelector('[data-manual-layout="focus-accordion"]')).toBeInTheDocument()
    })
    const adminNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="admin-rules"]')
    expect(adminNode?.dataset.flowNodeKind).toBe('interactive')
    fireEvent.click(adminNode!)

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('view')).toBe('test')
      expect(new URLSearchParams(window.location.search).has('manualTab')).toBe(false)
    })
    expect(await screen.findByText('用真实发票验证分类结果')).toBeInTheDocument()
  })

  it('guards unsaved preferences changes before navigating to 操作指南', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=preferences')
    render(<App />)

    const accountInput = await screen.findByRole('textbox', { name: /收款账户/ })
    fireEvent.change(accountInput, { target: { value: '户名：李四\n收款人账号：6228\n收款人账号开户行：工行' } })

    fireEvent.click(within(screen.getByRole('navigation', { name: 'Expenses 主导航' })).getByRole('button', { name: '操作指南' }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的偏好设置？' })
    expect(dialog).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃未保存的偏好设置？' })).not.toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('view')).toBe('preferences')
    expect(screen.getByRole('textbox', { name: /收款账户/ })).toHaveValue('户名：李四\n收款人账号：6228\n收款人账号开户行：工行')
  })
})
