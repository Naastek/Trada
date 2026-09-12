import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'

import { FolioSourceLink } from './FolioSourceLink'
import { useFolioSource } from './useFolioSource'

afterEach(() => vi.unstubAllGlobals())

it('opens only an exact mapped source in a new tab and hides unknown sources', async () => {
  const fetcher = vi.fn(async (url: string) => ({ ok: true, url, json: async () => ({ record: { id: 'folio-location-1' }, managedFields: ['warehouseName'] }) }))
  vi.stubGlobal('fetch', fetcher)
  const { rerender } = render(<FolioSourceLink table="warehouses" sourceId="W-1" />)
  const link = await screen.findByRole('link', { name: '共同资料' })
  expect(fetcher.mock.calls[0]?.[0]).toBe('/trada/folio/api/source?app=stoka&table=warehouses&id=W-1')
  expect(link).toHaveAttribute('href', 'http://127.0.0.1:5173/trada/folio/?sourceApp=stoka&sourceTable=warehouses&sourceId=W-1')
  expect(link).toHaveAttribute('target', '_blank')
  expect(link).toHaveAttribute('rel', 'noopener noreferrer')
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))
  rerender(<FolioSourceLink table="warehouses" sourceId="unmapped" />)
  expect(screen.queryByRole('link', { name: '共同资料' })).toBeNull()
})

function EditHarness({ id }: { id: string }) {
  const status = useFolioSource('products', id)
  return <><input aria-label="共同名称" readOnly={status.status !== 'unknown'} /><FolioSourceLink table="products" sourceId={id} status={status.status} /></>
}

it('keeps shared fields read-only until an explicit 404, and explains missing Folio permission', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 404 })))
  const { rerender } = render(<EditHarness id="unknown" />)
  expect(screen.getByRole('textbox', { name: '共同名称' })).toHaveAttribute('readonly')
  await waitFor(() => expect(screen.getByRole('textbox', { name: '共同名称' })).not.toHaveAttribute('readonly'))
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 403 })))
  rerender(<EditHarness id="forbidden" />)
  expect(screen.getByRole('textbox', { name: '共同名称' })).toHaveAttribute('readonly')
  expect(await screen.findByRole('status')).toHaveTextContent('需开通 Folio 权限')
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({}) })))
  rerender(<EditHarness id="invalid-response" />)
  expect(await screen.findByRole('status')).toHaveTextContent('暂不可用')
  expect(screen.getByRole('textbox', { name: '共同名称' })).toHaveAttribute('readonly')
})

it('keeps unbound fields editable even when the source resolves to Folio', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ record: { id: 'folio-product-1' }, managedFields: [] }) })))
  function Harness() {
    const source = useFolioSource('products', 'P-2')
    return <input aria-label="未受管名称" readOnly={source.status === 'mapped' ? source.managedFields.includes('productName') : source.status !== 'unknown'} />
  }
  render(<Harness />)
  await waitFor(() => expect(screen.getByRole('textbox', { name: '未受管名称' })).not.toHaveAttribute('readonly'))
})

it('resolves a SKU by kind and carries its exact source identity into navigation', async () => {
  const fetcher = vi.fn(async (url: string) => ({ ok: true, url, status: 200, json: async () => ({ record: { id: 'folio-sku-1' }, managedFields: ['specification'] }) }))
  vi.stubGlobal('fetch', fetcher)
  render(<FolioSourceLink table="products" sourceId="P-9" kind="skus" label="管理规格" />)
  const link = await screen.findByRole('link', { name: '管理规格' })
  expect(fetcher.mock.calls[0]?.[0]).toBe('/trada/folio/api/source?app=stoka&table=products&id=P-9&kind=skus')
  expect(link).toHaveAttribute('href', 'http://127.0.0.1:5173/trada/folio/?sourceApp=stoka&sourceTable=products&sourceId=P-9&sourceKind=skus')
})
