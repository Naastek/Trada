import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { clearAllSwrCaches } from '../../../integrations/folioCatalog/sessionDataCache'
import App from './App'

const groupsCatalog = {
  key: 'groups',
  label: '往来集团',
  nameField: '集团名称',
  fields: [
    { name: '集团名称', type: 'text', required: true },
    { name: '资料状态', type: 'select', options: ['正常', '归档'] },
  ],
} as const

const entitiesCatalog = {
  key: 'entities',
  label: '主体',
  nameField: '全名',
  fields: [
    { name: '全名', type: 'text', required: true },
    { name: '资料状态', type: 'select', options: ['正常', '归档'] },
  ],
} as const

const productsCatalog = { key: 'products', label: '产品', nameField: '产品全名', fields: [] } as const
const locationsCatalog = { key: 'locations', label: '仓库资料', nameField: '仓库名称', fields: [] } as const
const contractsCatalog = { key: 'contracts', label: '合同', nameField: '合同名称', fields: [] } as const

const baseRecord = {
  id: 'group-1',
  kind: 'groups',
  code: 'FG-000001',
  fields: { 集团名称: '华东集团', 资料状态: '正常' },
  version: 1,
  createdAt: '2026-06-01T00:00:00Z',
  updatedAt: '2026-06-01T00:00:00Z',
  syncStatus: 'synced' as const,
  readonlyFields: [],
}

function makeBoot(overrides: Partial<{ isPlatformAdmin: boolean; canEdit: boolean; permissionKeys: string[] }> = {}) {
  return {
    actor: {
      authUserId: 'u-normal',
      displayName: '普通成员',
      isPlatformAdmin: overrides.isPlatformAdmin ?? false,
      canEdit: overrides.canEdit ?? false,
      permissionKeys: overrides.permissionKeys ?? ['records.read', 'history.view'],
    },
    catalogs: [groupsCatalog, entitiesCatalog, productsCatalog, locationsCatalog, contractsCatalog],
    records: [baseRecord],
    sync: {
      configured: true,
      running: false,
      lastRun: null,
      counts: { pending: 0, synced: 1, conflict: 0, error: 0, missing: 0, uncertain: 0 },
      conflicts: [],
    },
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function stubFolioFetch(bootPayload: ReturnType<typeof makeBoot>) {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: string | URL | Request) => {
      const url = String(input)
      if (url === `${TRADA_API_BASE_PATHS.passauth}/auth/preferences/theme`) {
        return json({ theme: 'turquoise', revision: 0 })
      }
      if (url.includes('/bootstrap')) return json(bootPayload)
      if (url.includes('/tasks/counts')) return json({ pending: 0, unread: 0 })
      if (url.includes('/deletion-notices')) return json({ notices: [], unreadCount: 0, canRestore: false })
      return json({ record: baseRecord })
    }),
  )
}

function renderFolio() {
  return render(
    <ToastProvider eventName="folio:toast">
      <App />
    </ToastProvider>,
  )
}

describe('Folio visual manual integration', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    clearAllSwrCaches()
    window.history.replaceState(null, '', '/trada/folio/?view=groups')
  })

  afterEach(() => {
    window.localStorage?.clear?.()
    window.sessionStorage?.clear?.()
    clearAllSwrCaches()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('shows 操作指南 at the bottom of the sidebar for non-admin users, hides deliveryDock, syncs manualTab, and navigates from flow nodes', async () => {
    stubFolioFetch(makeBoot({ isPlatformAdmin: false, canEdit: false }))
    renderFolio()

    const nav = await screen.findByRole('navigation', { name: '资料类别' })
    const navButtons = within(nav).getAllByRole('button')
    expect(navButtons.at(-1)).toHaveTextContent('操作指南')
    expect(screen.getByRole('group', { name: '同步和资料操作' })).toBeInTheDocument()

    fireEvent.click(navButtons.at(-1)!)

    expect(await screen.findByRole('tab', { name: '核心流程' })).toHaveAttribute('aria-selected', 'true')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('flow')
    expect(screen.queryByRole('group', { name: '同步和资料操作' })).not.toBeInTheDocument()

    const flowLink = screen.getByRole('link', { name: /全景工作流/ })
    expect(flowLink).toHaveAttribute('href', '/trada/?view=workflow&from=folio')

    fireEvent.click(screen.getByRole('tab', { name: '界面图解' }))
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('anatomy')
    expect(screen.getByText('主数据台账与四页签详情弹窗')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '规则与红线' }))
    expect(new URLSearchParams(window.location.search).get('manualTab')).toBe('rules')
    expect(screen.getByText('「集团 vs 主体」两层分工')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: '核心流程' }))
    const entitiesNode = document.querySelector<HTMLButtonElement>('[data-flow-node-id="entities"]')
    expect(entitiesNode).not.toBeNull()
    expect(entitiesNode?.dataset.flowNodeKind).toBe('interactive')
    fireEvent.click(entitiesNode!)

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get('view')).toBe('entities')
      expect(new URLSearchParams(window.location.search).has('manualTab')).toBe(false)
    })
  })

  it('guards unsaved edits when switching to 操作指南', async () => {
    stubFolioFetch(makeBoot({ isPlatformAdmin: true, canEdit: true, permissionKeys: ['records.read', 'records.create', 'records.edit', 'history.view'] }))
    renderFolio()

    await screen.findByRole('navigation', { name: '资料类别' })
    fireEvent.click(await screen.findByRole('button', { name: /新建往来集团/ }))
    const nameInput = await screen.findByRole('textbox', { name: /集团名称/ })
    fireEvent.change(nameInput, { target: { value: '未保存的新集团' } })

    fireEvent.click(within(screen.getByRole('navigation', { name: '资料类别' })).getByRole('button', { name: '操作指南' }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存修改' })
    expect(dialog).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '放弃未保存修改' })).not.toBeInTheDocument())
    expect(screen.getByRole('textbox', { name: /集团名称/ })).toHaveValue('未保存的新集团')
    expect(new URLSearchParams(window.location.search).get('view')).toBe('groups')

    fireEvent.click(within(screen.getByRole('navigation', { name: '资料类别' })).getByRole('button', { name: '操作指南' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '放弃未保存修改' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '放弃修改' }))

    expect(await screen.findByRole('tab', { name: '核心流程' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('view')).toBe('manual')
  })
})
