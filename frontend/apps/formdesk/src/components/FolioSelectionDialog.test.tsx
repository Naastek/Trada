import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import type { BootstrapPayload } from '../../shared/types'
import { FolioSelectionDialog } from './FolioSelectionDialog'

afterEach(() => vi.unstubAllGlobals())
it('selects the explicit Folio ID and retries only refresh after binding already succeeded', async () => {
  let posts = 0; let refreshes = 0
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (url.includes('folio-catalog')) return new Response(JSON.stringify({ records: [{ id: 'folio-client', code: 'FE-000001', kind: 'entities', version: 3, availability: 'available', fields: { 全名: '可选客户', 主体用途: ['往来主体'], 往来角色: ['客户'], 资料状态: '使用中' } }], boundRecordIds: [] }))
    if (url.includes('folio-bindings')) { posts++; expect(JSON.parse(String(init?.body))).toMatchObject({ folioRecordId: 'folio-client', recordVersion: 3 }); return new Response('{}') }
    refreshes++
    return refreshes === 1 ? new Response('{}', { status: 503 }) : new Response(JSON.stringify({ masterData: { customers: [] } }))
  }))
  const onSaved = vi.fn()
  render(<FolioSelectionDialog resource="customers" bootstrap={{ masterData: { customers: [] } } as unknown as BootstrapPayload} onClose={vi.fn()} onSaved={onSaved} />)
  await userEvent.click(await screen.findByRole('combobox', { name: 'Folio 往来主体' }))
  await userEvent.click(await screen.findByRole('option', { name: /可选客户/ }))
  fireEvent.click(screen.getByRole('button', { name: '选用资料' }))
  expect(await screen.findByText('资料已选用，但列表刷新失败，请重试刷新列表。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '刷新列表' }))
  await waitFor(() => expect(onSaved).toHaveBeenCalledOnce())
  expect(posts).toBe(1)
  expect(refreshes).toBe(2)
})

 it('excludes groups, supplier-only entities and own-only entities from customer selection', async () => {
  const records = [
    { id: 'group', code: 'FG-001', kind: 'groups', fields: { 集团名称: '不能选的集团', 往来角色: ['客户'] } },
    { id: 'supplier', code: 'FE-002', kind: 'entities', fields: { 全名: '仅供应商', 主体用途: ['往来主体'], 往来角色: ['供应商'] } },
    { id: 'own', code: 'FE-003', kind: 'entities', fields: { 全名: '仅我方主体', 主体用途: ['我方主体'], 往来角色: ['客户'] } },
    { id: 'entity', code: 'FE-004', kind: 'entities', fields: { 全名: '客户主体', 主体用途: ['往来主体'], 往来角色: ['客户','供应商'] } },
  ].map(row => ({ ...row, version: 1, availability: 'available' }))
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ records, boundRecordIds: [] }))))
  render(<FolioSelectionDialog resource="customers" bootstrap={{ masterData: { customers: [] } } as unknown as BootstrapPayload} onClose={vi.fn()} onSaved={vi.fn()} />)
  await userEvent.click(await screen.findByRole('combobox', { name: 'Folio 往来主体' }))
  expect(screen.getByRole('option', { name: /FE-004，客户主体/ })).toBeInTheDocument()
  expect(screen.queryByRole('option', { name: /不能选的集团|仅供应商|仅我方主体/ })).not.toBeInTheDocument()
  const create = screen.getByRole('link', { name: '在 Folio 新增往来主体' })
  expect(create).toHaveAttribute('href', expect.stringContaining('view=entities'))
  expect(create).toHaveAttribute('href', expect.stringContaining('usage='))
  expect(create).toHaveAttribute('href', expect.stringContaining('role='))
})

it('prefills an old customer in Folio and selects the returned numbered record without binding automatically', async () => {
  const postMessage = vi.fn()
  const popup = { postMessage } as unknown as Window
  const open = vi.fn<(url: string) => Window>(() => popup)
  vi.stubGlobal('open', open)
  let records: unknown[] = []
  const fetcher = vi.fn<(url: string) => Promise<Response>>(async () => Response.json({ records, boundRecordIds: [] }))
  vi.stubGlobal('fetch', fetcher)
  render(<FolioSelectionDialog resource="customers" existing={{ sourceId: 'old', name: '验收公司', fields: { shortName: '验收' } }} bootstrap={{} as BootstrapPayload} onClose={vi.fn()} onSaved={vi.fn()} />)
  await userEvent.click(await screen.findByRole('button', { name: '在 Folio 新建主体' }))
  const url = new URL(String(open.mock.calls[0]?.[0]))
  const ticket = url.searchParams.get('formdeskTicket')
  const message = (type: string, id?: string) => fireEvent(window, new MessageEvent('message', { source: popup, origin: url.origin, data: { type, ticket, id } }))
  message('folio:entity-draft')
  expect(postMessage).toHaveBeenCalledWith({ type: 'formdesk:entity-draft', ticket, name: '验收公司', shortName: '验收' }, url.origin)
  records = [{ id: 'created', code: 'FOL-E-000001', kind: 'entities', version: 1, availability: 'available', fields: { 全名: '验收公司', 主体用途: ['往来主体'], 往来角色: ['客户'] } }]
  message('folio:entity-saved', 'created')
  await waitFor(() => expect(screen.getByRole('button', { name: '确认关联' })).toBeEnabled())
  expect(screen.getByRole('combobox', { name: 'Folio 往来主体' })).toHaveTextContent('FOL-E-000001')
  expect(fetcher.mock.calls.every(call => !String(call[0]).includes('bindings'))).toBe(true)
})
