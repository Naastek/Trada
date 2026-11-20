import { fireEvent, render, screen, waitFor, cleanup } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { FolioIntakePanel } from './FolioIntakePanel'
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
it.each([
  () => Promise.reject(new TypeError('Failed to fetch')),
  () => Promise.resolve(new Response('服务暂时返回了非 JSON 正文')),
])('shows a business fallback for transport or response parsing failures', async fetch => {
  vi.stubGlobal('fetch', fetch)
  render(<FolioIntakePanel resource="products" canConfigure={false} categories={[]} />)
  expect(await screen.findByRole('alert')).toHaveTextContent('共同资料目录读取失败')
})

it('shows incomplete identities to readers, retains the category draft on focus refresh and displays real failures', async () => {
  let failed = false
  vi.stubGlobal('fetch', async () => failed ? new Response(JSON.stringify({ message: '目录实际读取失败' }), { status: 503 }) : new Response(JSON.stringify({ records: [{ sourceId: 'p1', resource: 'products', folioRecordId: 'sku1', fields: { name: '真实产品', specification: '5kg/箱' }, missingFields: ['品类'], registrationStatus: 'active' }] }), { status: 200 }))
  const categories = [{ id: 'c1', name: '真实品类', status: 'active' as const }]
  const view = render(<FolioIntakePanel resource="products" canConfigure={false} categories={categories} />)
  expect(await screen.findByText(/真实产品/)).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '保存业务配置' })).toBeNull()
  view.rerender(<FolioIntakePanel resource="products" canConfigure categories={categories} />)
  fireEvent.click(screen.getByRole('combobox', { name: '选择品类' })); fireEvent.click(screen.getByRole('option', { name: '真实品类' }))
  fireEvent(window, new Event('focus'))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '选择品类' })).toHaveTextContent('真实品类'))
  failed = true; fireEvent(window, new Event('focus'))
  expect(await screen.findByText('目录实际读取失败')).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: '选择品类' })).toHaveTextContent('真实品类')
})
