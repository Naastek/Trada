import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import App from './App'

const entityCatalog = { key: 'entities', label: '主体', nameField: '全名', fields: [
  { name: '全名', type: 'text', required: true },
  { name: '主体用途', type: 'multiSelect', options: ['我方主体', '往来主体'] },
  { name: '往来角色', type: 'multiSelect', options: ['客户', '供应商', '物流商'] },
  { name: '资料状态', type: 'select', options: ['正常', '归档'] },
] }
const sync = { configured: true, running: false, conflicts: [], counts: {}, primary: { deliveries: [], backupConfigured: true } }
beforeEach(() => window.history.replaceState(null, '', '/trada/folio/'))
afterEach(() => vi.unstubAllGlobals())
function setupFetch() {
  const records: Array<Record<string, unknown>> = []
  const writes: Array<Record<string, unknown>> = []
  vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/bootstrap')) return Response.json({ masterDataMode: 'primary', actor: { authUserId: 'entity-admin', displayName: '管理员', isPlatformAdmin: true, canEdit: true }, catalogs: [entityCatalog], records, sync })
    if (url.endsWith('/auth/preferences/theme')) return Response.json({ theme: 'turquoise', revision: 0 })
    if (url.endsWith('/sync')) return Response.json(sync)
    if (url.endsWith('/records/entities') && init?.method === 'POST') {
      const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body)
      const record = { id: 'entity-created', kind: 'entities', code: 'FE-NEW-001', fields: body.fields, version: 1, availability: 'available', syncStatus: 'pending', readonlyFields: [], createdAt: '', updatedAt: '' }
      records.push(record); return Response.json({ record })
    }
    return Response.json({ counts: { pending: 0, unread: 0 }, conflicts: [], revisions: [], changes: [], references: [] })
  }))
  return { records, writes }
}
function renderFolio() { return render(<ToastProvider eventName="folio:toast"><App /></ToastProvider>) }

it.each(['客户', '供应商'])('prefills the entity usage and %s tag from FormDesk, saves both tags, and restores them on reload', async role => {
  window.history.replaceState(null, '', `/trada/folio/?view=entities&action=create&usage=${encodeURIComponent('往来主体')}&role=${encodeURIComponent(role)}`)
  const mock = setupFetch()
  const first = renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('往来主体')
  expect(within(editor).getByRole('combobox', { name: '选择往来角色' })).toHaveTextContent(role)
  expect(within(editor).getByText('补充资料').closest('details')).not.toHaveAttribute('open')
  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '可兼任的往来主体' } })
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择往来角色' }))
  fireEvent.click(screen.getByRole('button', { name: '启用往来角色多选' }))
  fireEvent.click(screen.getByRole('checkbox', { name: role === '客户' ? '选择往来角色 供应商' : '选择往来角色 客户' }))
  fireEvent.keyDown(screen.getByRole('dialog', { name: '往来角色选择器' }), { key: 'Escape' })
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({ 全名: '可兼任的往来主体', 主体用途: ['往来主体'], 往来角色: expect.arrayContaining(['客户', '供应商']) })
  await waitFor(() => expect(window.location.search).toContain('record=entity-created'))
  first.unmount()
  renderFolio()
  const restored = await screen.findByRole('dialog', { name: '编辑主体' })
  expect(within(restored).getByRole('region', { name: '基本信息' })).toBeInTheDocument()
  expect(within(restored).getByRole('region', { name: '归属与登记' })).toBeInTheDocument()
  expect(within(restored).getByRole('combobox', { name: '选择往来角色' })).toHaveTextContent('已选 2 项')
  fireEvent.click(within(restored).getByRole('combobox', { name: '选择往来角色' }))
  for (const tag of ['客户', '供应商']) expect(screen.getByRole('checkbox', { name: `选择往来角色 ${tag}` })).toBeChecked()
  fireEvent.keyDown(screen.getByRole('dialog', { name: '往来角色选择器' }), { key: 'Escape' })
  expect(within(restored).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('往来主体')
})

it('prefills 物流商 tag when opened from Richer freight creation flow', async () => {
  window.history.replaceState(null, '', `/trada/folio/?view=entities&action=create&usage=${encodeURIComponent('往来主体')}&role=${encodeURIComponent('物流商')}`)
  const mock = setupFetch(); renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('往来主体')
  expect(within(editor).getByRole('combobox', { name: '选择往来角色' })).toHaveTextContent('物流商')
  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '华东冷链物流有限公司' } })
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({ 全名: '华东冷链物流有限公司', 主体用途: ['往来主体'], 往来角色: ['物流商'] })
})

it('ignores URL role and usage values outside their separate allowlists', async () => {
  window.history.replaceState(null, '', '/trada/folio/?view=entities&action=create&usage=供应商&role=我方主体')
  const mock = setupFetch(); renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })
  expect(within(editor).getByRole('combobox', { name: '选择往来角色' })).toHaveTextContent('未选择')
  expect(within(editor).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('未选择')
  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '不推断角色的主体' } })
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({ 主体用途: [], 往来角色: [] })
})

it('auto-adds 往来主体 when selecting a role tag and blocks saving 往来主体 without any role tag', async () => {
  window.history.replaceState(null, '', '/trada/folio/?view=entities&action=create')
  const mock = setupFetch()
  renderFolio()
  const editor = await screen.findByRole('dialog', { name: '新建主体' })

  expect(within(editor).getByText(/我方主体 → 单据抬头/)).toBeInTheDocument()
  expect(within(editor).getByText(/供应商 → 上游公司/)).toBeInTheDocument()

  fireEvent.change(within(editor).getByRole('textbox', { name: '全名' }), { target: { value: '吉维尼测试主体' } })
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择主体用途' }))
  fireEvent.click(screen.getByRole('option', { name: '往来主体' }))
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))

  expect(await within(editor).findByRole('alert')).toHaveTextContent('已勾选往来主体，请至少选择一个往来角色')
  expect(mock.writes).toHaveLength(0)

  // Clear usage back to empty, then pick 供应商 directly and verify 往来主体 is auto-added
  fireEvent.click(within(editor).getByRole('combobox', { name: '选择主体用途' }))
  fireEvent.click(screen.getByRole('button', { name: '未选择' }))
  expect(within(editor).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('未选择')

  fireEvent.click(within(editor).getByRole('combobox', { name: '选择往来角色' }))
  fireEvent.click(screen.getByRole('option', { name: '供应商' }))

  expect(within(editor).getByRole('combobox', { name: '选择主体用途' })).toHaveTextContent('往来主体')
  fireEvent.click(within(editor).getByRole('button', { name: '保存资料' }))
  await waitFor(() => expect(mock.writes).toHaveLength(1))
  expect(mock.writes[0].fields).toMatchObject({
    全名: '吉维尼测试主体',
    主体用途: ['往来主体'],
    往来角色: ['供应商'],
  })
})
