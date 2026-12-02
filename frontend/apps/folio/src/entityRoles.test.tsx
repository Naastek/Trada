import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'

function makeEntityCatalog(subtypes: string[] = ['货品', '物流', '仓储']) {
  return {
    key: 'entities',
    label: '主体',
    nameField: '全名',
    fields: [
      { name: '全名', type: 'text', required: true },
      { name: '简称', type: 'text' },
      { name: '角色', type: 'multiSelect', options: ['我方', '客户', '供应商'] },
      { name: '供应商细分', type: 'multiSelect', options: subtypes },
      { name: '资料状态', type: 'select', options: ['正常', '归档'] },
    ],
  }
}

const sync = { configured: true, running: false, conflicts: [], counts: {}, primary: { deliveries: [], backupConfigured: true } }
beforeEach(() => window.history.replaceState(null, '', '/trada/folio/'))
afterEach(() => vi.unstubAllGlobals())

function setupFetch() {
  const records: Array<Record<string, unknown>> = []
  const writes: Array<Record<string, unknown>> = []
  let subtypes = ['货品', '物流', '仓储']
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/bootstrap')) {
      return Response.json({
        masterDataMode: 'primary',
        actor: { authUserId: 'entity-biz', displayName: '李子钊', isPlatformAdmin: false, canEdit: true },
        catalogs: [makeEntityCatalog(subtypes)],
        records,
        sync,
      })
    }
    if (url.endsWith('/supplier-subtypes') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as { value?: string }
      const value = String(body.value ?? '').trim()
      if (value && !subtypes.includes(value)) subtypes = [...subtypes, value]
      return Response.json({ option: value, options: subtypes, created: true }, { status: 201 })
    }
    if (url.endsWith('/auth/preferences/theme')) return Response.json({ theme: 'turquoise', revision: 0 })
    if (url.endsWith('/sync')) return Response.json(sync)
    if (url.endsWith('/records/entities') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>
      writes.push(body)
      const record = {
        id: 'entity-created',
        kind: 'entities',
        code: 'FE-NEW-001',
        fields: body.fields,
        version: 1,
        availability: 'available',
        syncStatus: 'pending',
        readonlyFields: [],
        createdAt: '',
        updatedAt: '',
      }
      records.push(record)
      return Response.json({ record })
    }
    return Response.json({ counts: { pending: 0, unread: 0 }, conflicts: [], revisions: [], changes: [], references: [] })
  }))
  return { records, writes }
}

function renderFolio() {
  return render(
    <ToastProvider eventName="folio:toast">
      <App />
    </ToastProvider>,
  )
}

it('prefills 角色 from FormDesk URL, supports default multi-select without toggling mode, saves 角色 + 供应商细分, and restores on reload', async () => {
  window.history.replaceState(null, '', `/trada/folio/?view=entities&action=create&role=${encodeURIComponent('客户')}`)
  const mock = setupFetch()
  const first = renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择角色' })).toHaveTextContent('客户')
  // 供应商细分 is hidden until 供应商 is selected
  expect(within(editor).queryByRole('combobox', { name: '选择供应商细分' })).not.toBeInTheDocument()
  expect(within(editor).getByText('补充资料').closest('details')).not.toHaveAttribute('open')

  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '可兼任的往来主体' } })
  // 角色 opens directly in multi-select checkbox mode
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择角色' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择角色 供应商' }))
  fireEvent.keyDown(screen.getByRole('dialog', { name: '角色选择器' }), { key: 'Escape' })

  // 供应商细分 appears and is required
  const subtypeTrigger = within(editor).getByRole('combobox', { name: '选择供应商细分' })
  fireEvent.click(subtypeTrigger)
  fireEvent.click(screen.getByRole('checkbox', { name: '选择供应商细分 货品' }))
  fireEvent.keyDown(screen.getByRole('dialog', { name: '供应商细分选择器' }), { key: 'Escape' })

  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({
    全名: '可兼任的往来主体',
    角色: expect.arrayContaining(['客户', '供应商']),
    供应商细分: ['货品'],
  })

  await waitFor(() => expect(window.location.search).toContain('record=entity-created'))
  first.unmount()
  renderFolio()
  const restored = await screen.findByRole('dialog', { name: '编辑主体' })
  expect(within(restored).getByRole('region', { name: '基本信息' })).toBeInTheDocument()
  expect(within(restored).getByRole('region', { name: '归属与登记' })).toBeInTheDocument()
  expect(within(restored).getByRole('combobox', { name: '选择角色' })).toHaveTextContent('已选 2 项')
  expect(within(restored).getByRole('combobox', { name: '选择供应商细分' })).toHaveTextContent('货品')
})

it('maps legacy 物流商 URL parameter to 供应商 + 物流 subtype for Richer freight flow', async () => {
  window.history.replaceState(null, '', `/trada/folio/?view=entities&action=create&usage=${encodeURIComponent('往来主体')}&role=${encodeURIComponent('物流商')}`)
  const mock = setupFetch()
  renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择角色' })).toHaveTextContent('供应商')
  expect(within(editor).getByRole('combobox', { name: '选择供应商细分' })).toHaveTextContent('物流')
  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '华东冷链物流有限公司' } })
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({
    全名: '华东冷链物流有限公司',
    角色: ['供应商'],
    供应商细分: ['物流'],
  })
})

it('ignores unknown URL role values outside allowlist', async () => {
  window.history.replaceState(null, '', '/trada/folio/?view=entities&action=create&role=未知角色')
  const mock = setupFetch()
  renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择角色' })).toHaveTextContent('未选择')
  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '不推断角色的主体' } })
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({ 角色: [], 供应商细分: [] })
})

it('requires 供应商细分 when 供应商 is selected and lets business users add a custom subtype inline', async () => {
  window.history.replaceState(null, '', '/trada/folio/?view=entities&action=create')
  const mock = setupFetch()
  renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })

  expect(within(editor).getByText(/可多选：我方/)).toBeInTheDocument()

  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '上海报关服务有限公司' } })
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择角色' }))
  fireEvent.click(screen.getByRole('checkbox', { name: '选择角色 供应商' }))
  fireEvent.keyDown(screen.getByRole('dialog', { name: '角色选择器' }), { key: 'Escape' })

  // Attempting to save without selecting a supplier subtype is blocked
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  expect(await within(editor).findByRole('alert')).toHaveTextContent('已勾选供应商，请至少选择一个供应商细分')
  expect(mock.writes).toHaveLength(0)

  // Open 供应商细分 dropdown and click 新增供应商细分
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择供应商细分' }))
  fireEvent.click(screen.getByRole('button', { name: '新增供应商细分' }))
  const addDialog = await screen.findByRole('dialog', { name: '新增供应商细分' })
  fireEvent.change(within(addDialog).getByRole('textbox', { name: '细分名称' }), { target: { value: '报关' } })
  fireEvent.click(within(addDialog).getByRole('button', { name: '确认新增' }))

  await waitFor(() => {
    expect(within(editor).getByRole('combobox', { name: '选择供应商细分' })).toHaveTextContent('报关')
  })

  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({
    全名: '上海报关服务有限公司',
    角色: ['供应商'],
    供应商细分: ['报关'],
  })
})
