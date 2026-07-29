// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShipmentImportMappingSettings } from './ShipmentImportMappingSettings'

const products = [{
  id: 'SKU-001',
  product_code: 'SKU-001',
  product_name: '起酥油',
  product_family: '起酥油',
  specification: '16kg/箱',
  box_weight_kg: '16',
  box_conversion_rate: '62.5',
  shelf_life_days: null,
  min_production_qty: null,
  status: 'active',
}]

const warehouses = [{
  id: 'WH-001',
  warehouse_code: 'WH-001',
  warehouse_name: '上海仓',
  port_name: '上海',
  region: '华东',
  warehouse_type: '星双耀港口大仓',
  status: 'active',
}]

describe('ShipmentImportMappingSettings', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('checks all stored mappings and repairs a stale target from the settings modal', async () => {
    let savedBody: Record<string, unknown> | null = null
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        savedBody = JSON.parse(String(init.body))
        return new Response(JSON.stringify({
          mappingRevision: 8,
          mappings: [
            { kind: 'product', sourceValue: 'TST', resolution: 'mapped', targetId: 'SKU-001', targetLabel: '起酥油', updatedAt: '2026-07-24T10:00:00Z' },
            { kind: 'product', sourceValue: 'OLD', resolution: 'ignored', updatedAt: '2026-07-23T10:00:00Z' },
            { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'mapped', targetId: 'WH-001', targetLabel: '上海仓', updatedAt: '2026-07-24T11:00:00Z' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      expect(String(url)).toContain('/api/shipments/import/mappings?sourceKey=xsy')
      return new Response(JSON.stringify({
        mappingRevision: 7,
        mappings: [
          { kind: 'product', sourceValue: 'TST', resolution: 'mapped', targetId: 'SKU-001', targetLabel: '起酥油', updatedAt: '2026-07-24T10:00:00Z' },
          { kind: 'product', sourceValue: 'OLD', resolution: 'ignored', updatedAt: '2026-07-23T10:00:00Z' },
          { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'stale', targetId: null, targetLabel: null, updatedAt: '2026-07-22T10:00:00Z' },
        ],
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(
      <ShipmentImportMappingSettings
        open
        products={products}
        warehouses={warehouses}
        onClose={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: 'XSY 产品与港口映射' })
    expect(dialog).toHaveTextContent('需更新 1')
    expect(dialog).toHaveTextContent('正常 1')
    expect(dialog).toHaveTextContent('不导入 1')
    const staleRow = within(dialog).getByRole('row', { name: /SHANGHAI/ })
    expect(within(staleRow).getByText('需更新')).toBeInTheDocument()

    await user.click(within(staleRow).getByRole('combobox', { name: 'SHANGHAI 映射状态' }))
    await user.click(await screen.findByRole('option', { name: '映射到 Stoka' }))
    expect(within(dialog).getByRole('button', { name: '重新检查映射' })).toBeDisabled()
    expect(within(dialog).getByText(/有 1 项映射尚未保存/)).toBeInTheDocument()
    await user.click(within(staleRow).getByRole('combobox', { name: 'SHANGHAI Stoka 目标' }))
    await user.click(await screen.findByRole('option', { name: '上海仓' }))
    await user.click(within(staleRow).getByRole('button', { name: '保存 SHANGHAI 映射' }))

    await waitFor(() => {
      expect(savedBody).toEqual({
        sourceKey: 'xsy',
        mappings: [{ kind: 'port', sourceValue: 'SHANGHAI', resolution: 'mapped', targetId: 'WH-001' }],
      })
    })
    await waitFor(() => expect(dialog).not.toHaveTextContent('需更新 1'))
    expect(dialog).toHaveTextContent('正常 2')
  })

  it('reloads mapping health when the user asks to recheck it', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      mappingRevision: 3,
      mappings: [],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(
      <ShipmentImportMappingSettings
        open
        products={products}
        warehouses={warehouses}
        onClose={vi.fn()}
      />,
    )

    const dialog = await screen.findByRole('dialog', { name: 'XSY 产品与港口映射' })
    expect(within(dialog).getByText('还没有已保存的 XSY 映射')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('button', { name: '重新检查映射' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))
  })
})
