// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { publishFeishuInventoryChanged } from '../../feishuInventorySyncEvents'
import { FeishuInventorySettings } from './FeishuInventorySettings'

const rules = { totalRowPolicy: 'ignore' as const, sheetProductMappings: { 黄维艺: 'yellow-sku', 紫维艺: 'purple-sku' }, ignoredSheetNames: [], warehouseMappings: { 黄埔组合: 'huangpu', 蛇口组合: 'shekou' } }
const unconfiguredStatus = { configured: false, sourceUrl: null, rules: null, credentialsConfigured: true, documentTitle: null, revision: null, lastReadAt: null, lastReadStatus: null, lastReadError: null, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, lastSnapshotId: null }
const sourceSavedStatus = { ...unconfiguredStatus, sourceUrl: 'https://feishu.example/new-sheet', documentTitle: '新库存源表', revision: '1' }
const configuredStatus = { ...sourceSavedStatus, configured: true, rules, revision: '7' }
const inspection = {
  sourceUrl: sourceSavedStatus.sourceUrl, documentTitle: '新库存源表', readAt: '2026-09-08T01:00:00.000Z', revision: 8,
  sheets: [
    { sheetId: 'yellow', sheetName: '黄维艺', rowCount: 8, sourceWarehouses: ['黄埔组合'], inventoryDate: '2026-09-01', transitDate: '2026-09-03', scheduleYear: 2026, errors: [] },
    { sheetId: 'purple', sheetName: '紫维艺', rowCount: 8, sourceWarehouses: ['蛇口组合'], inventoryDate: '2026-09-02', transitDate: '2026-09-04', scheduleYear: 2026, errors: [] },
  ],
}
const data: AppData = {
  ...emptyData,
  products: [
    { id: 'yellow-sku', product_code: 'Y', product_name: '黄维艺', product_family: '油脂', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
    { id: 'purple-sku', product_code: 'P', product_name: '紫维艺', product_family: '油脂', specification: '10kg/箱', box_weight_kg: '10', box_conversion_rate: '100', shelf_life_days: null, min_production_qty: null, status: 'active' },
  ],
  warehouses: [
    { id: 'huangpu', warehouse_code: 'HP', warehouse_name: '黄埔仓', port_name: '黄埔', region: '华南', warehouse_type: '星双耀港口大仓', status: 'active' },
    { id: 'shekou', warehouse_code: 'SK', warehouse_name: '蛇口仓', port_name: '蛇口', region: '华南', warehouse_type: '星双耀港口大仓', status: 'active' },
  ],
}

function json(body: unknown) { return new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }) }

function mockFetch(status: unknown = configuredStatus) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input)
    if (path.includes('/api/feishu-inventory/settings')) return json(status)
    if (path.includes('/api/feishu-inventory/connection')) return json(sourceSavedStatus)
    if (path.includes('/api/feishu-inventory/inspect')) return json(inspection)
    return json({})
  })
}

describe('FeishuInventorySettings', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('saves the source link separately before opening rules, without showing total-row handling in the link editor', async () => {
    const user = userEvent.setup()
    const fetchMock = mockFetch(unconfiguredStatus)
    vi.stubGlobal('fetch', fetchMock)
    render(<FeishuInventorySettings data={data} canManage />)
    await user.click(await screen.findByRole('button', { name: '配置来源链接' }))
    const dialog = await screen.findByRole('dialog', { name: '配置库存与在途来源链接' })
    expect(within(dialog).queryByRole('combobox', { name: '合计行处理' })).not.toBeInTheDocument()
    await user.type(within(dialog).getByLabelText('飞书电子表格链接'), sourceSavedStatus.sourceUrl)
    await user.click(within(dialog).getByRole('button', { name: '保存来源链接' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/feishu-inventory/connection', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ sourceUrl: sourceSavedStatus.sourceUrl, expectedRevision: null }) })))
    expect(await screen.findByRole('button', { name: '配置读取规则' })).toBeInTheDocument()
  })

  it('reopens a saved source without repasting, reads rules automatically, and keeps each sheet mapping separate', async () => {
    const user = userEvent.setup()
    vi.stubGlobal('fetch', mockFetch())
    render(<FeishuInventorySettings data={data} canManage />)
    expect(await screen.findByRole('heading', { name: '库存与在途飞书连接' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '配置读取规则' }))
    const dialog = await screen.findByRole('dialog', { name: '配置库存与在途读取规则' })
    expect(within(dialog).queryByLabelText('飞书电子表格链接')).not.toBeInTheDocument()
    expect(await within(dialog).findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).toHaveAttribute('data-choice-value', 'yellow-sku')
    expect(within(dialog).getByRole('table', { name: '黄维艺 来源仓库映射' })).toBeInTheDocument()
    expect(within(dialog).getByRole('table', { name: '紫维艺 来源仓库映射' })).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '合计行处理' })).toBeInTheDocument()
  })

  it('keeps one global warehouse alias value consistent across its separate sheet tables', async () => {
    const user = userEvent.setup()
    const sharedInspection = { ...inspection, sheets: inspection.sheets.map((sheet) => ({ ...sheet, sourceWarehouses: ['共同来源'] })) }
    const sharedRules = { ...rules, warehouseMappings: { 共同来源: 'huangpu' } }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings')) return json({ ...configuredStatus, rules: sharedRules })
      if (path.includes('/api/feishu-inventory/inspect')) return json(sharedInspection)
      return json({})
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await user.click(await screen.findByRole('button', { name: '配置读取规则' }))
    const dialog = await screen.findByRole('dialog', { name: '配置库存与在途读取规则' })
    const yellow = await within(dialog).findByRole('combobox', { name: '选择 黄维艺 的 共同来源 对应系统仓库' })
    expect(yellow).toHaveAttribute('data-choice-value', 'huangpu')
    expect(within(dialog).getByRole('combobox', { name: '选择 紫维艺 的 共同来源 对应系统仓库' })).toHaveAttribute('data-choice-value', 'huangpu')
  })

  it('discards an old rule inspection response when a newer reread completes', async () => {
    const user = userEvent.setup()
    let inspectionReads = 0
    let resolveOld: ((response: Response) => void) | undefined
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings')) return Promise.resolve(json(configuredStatus))
      if (!path.includes('/api/feishu-inventory/inspect')) return Promise.resolve(json({}))
      inspectionReads += 1
      if (inspectionReads === 1) return Promise.resolve(json(inspection))
      if (inspectionReads === 2) return new Promise<Response>((resolve) => { resolveOld = resolve })
      return Promise.resolve(json({ ...inspection, documentTitle: '重新读取后的来源表' }))
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await user.click(await screen.findByRole('button', { name: '配置读取规则' }))
    const dialog = await screen.findByRole('dialog', { name: '配置库存与在途读取规则' })
    await within(dialog).findByRole('combobox', { name: '合计行处理' })
    await user.click(within(dialog).getByRole('combobox', { name: '合计行处理' }))
    await user.click(screen.getByRole('option', { name: '读取合计行' }))
    await user.click(within(dialog).getByRole('button', { name: '重新读取' }))
    expect(await within(dialog).findByText('重新读取后的来源表')).toBeInTheDocument()
    resolveOld?.(json({ ...inspection, documentTitle: '旧来源表' }))
    await waitFor(() => expect(within(dialog).queryByText('旧来源表')).not.toBeInTheDocument())
  })

  it('shows source, rules, and read/sync status but no configuration actions without configuration permission', async () => {
    vi.stubGlobal('fetch', mockFetch({
      ...configuredStatus,
      lastReadAt: '2026-09-08T01:00:00.000Z',
      lastReadStatus: 'success',
      lastSyncAt: '2026-09-08T02:00:00.000Z',
      lastSyncStatus: 'success',
    }))
    render(<FeishuInventorySettings data={data} canManage={false} />)
    expect(await screen.findByText('新库存源表')).toBeInTheDocument()
    expect(screen.getByText('已配置 2 个工作表的读取规则')).toBeInTheDocument()
    expect(screen.getByText(/最近读取：/)).toBeInTheDocument()
    expect(screen.getByText(/最近同步：/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '配置来源链接' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '配置读取规则' })).not.toBeInTheDocument()
  })

  it('refreshes status without replacing an open draft or advancing its conflict revision', async () => {
    const user = userEvent.setup()
    let settingsReads = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/inspect')) return json(inspection)
      settingsReads += 1
      return json({ ...configuredStatus, revision: settingsReads > 1 ? '8' : '7' })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FeishuInventorySettings data={data} canManage ownerId="owner-1" />)
    await user.click(await screen.findByRole('button', { name: '配置读取规则' }))
    const dialog = await screen.findByRole('dialog', { name: '配置库存与在途读取规则' })
    const yellow = await within(dialog).findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })
    await user.click(yellow)
    await user.click(screen.getByRole('option', { name: '紫维艺' }))
    publishFeishuInventoryChanged('owner-1')
    await waitFor(() => expect(fetchMock.mock.calls.filter(([path]) => String(path).includes('/api/feishu-inventory/settings')).length).toBeGreaterThan(1))
    expect(within(dialog).getByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).toHaveAttribute('data-choice-value', 'purple-sku')
    await user.click(within(dialog).getByRole('button', { name: '保存读取规则' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/feishu-inventory/settings', expect.objectContaining({ method: 'PUT', body: expect.stringContaining('"expectedRevision":"7"') })))
  })
})
