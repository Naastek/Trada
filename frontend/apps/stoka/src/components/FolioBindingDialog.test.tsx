import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { FolioBindingDialog } from './FolioBindingDialog'

afterEach(() => vi.unstubAllGlobals())

it('selects an independent product by full name and submits its identity without a second selector', async () => {
  const user = userEvent.setup()
  const onSaved = vi.fn(async () => {})
  const onBound = vi.fn()
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'POST') return Response.json({ sourceId: 'local-20kg' })
    return Response.json({ records: [
      { id: 'p16', kind: 'products', availability: 'available', version: 2, code: 'P-16', fields: { 产品名称: '黄维艺', 产品全名: '黄维艺 16KG/箱' } },
      { id: 'p20', kind: 'products', availability: 'available', version: 3, code: 'P-20', fields: { 产品名称: '黄维艺', 产品全名: '黄维艺 20KG/箱' } },
    ] })
  })
  vi.stubGlobal('fetch', fetchMock)
  render(<FolioBindingDialog sourceTable="products" open onClose={() => {}} onSaved={onSaved} onBound={onBound}
    existing={{ sourceId: 'local-20kg', name: '黄维艺', fields: { productName: '黄维艺' } }} />)

  await user.click(screen.getByRole('combobox', { name: /Folio 资料/ }))
  await screen.findByRole('option', { name: 'P-16，黄维艺 16KG/箱' })
  await user.click(screen.getByRole('option', { name: 'P-20，黄维艺 20KG/箱' }))
  expect(screen.queryByRole('combobox', { name: /Folio 产品规格/ })).toBeNull()
  await user.click(screen.getByRole('button', { name: '确认关联' }))

  await waitFor(() => expect(onBound).toHaveBeenCalledWith('local-20kg'))
  expect(JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body))).toEqual({
    sourceTable: 'products', folioRecordId: 'p20', sourceRecordId: 'local-20kg',
    expectedSource: { productName: '黄维艺' }, recordVersions: { p20: 3 },
  })
})
