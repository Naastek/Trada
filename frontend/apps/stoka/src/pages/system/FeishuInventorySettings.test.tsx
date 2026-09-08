// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { FeishuInventorySettings } from './FeishuInventorySettings'

const rules = {
  totalRowPolicy: 'ignore' as const,
  sheetProductMappings: { 黄维艺: 'yellow-sku', 紫维艺: 'purple-sku' },
  ignoredSheetNames: ['说明页'],
  warehouseMappings: { 黄埔组合: 'huangpu', 蛇口组合: 'shekou' },
}
const unconfiguredStatus = { configured: false, sourceUrl: null, rules: null, credentialsConfigured: true, documentTitle: null, revision: null, lastReadAt: null, lastReadStatus: null, lastReadError: null, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, lastSnapshotId: null }
const configuredStatus = { ...unconfiguredStatus, configured: true, sourceUrl: 'https://feishu.example/new-sheet', rules, documentTitle: '新库存源表', revision: '7' }
const inspection = {
  sourceUrl: 'https://feishu.example/new-sheet', documentTitle: '新库存源表', readAt: '2026-09-08T01:00:00.000Z', revision: 8,
  sheets: [
    { sheetId: 'yellow', sheetName: '黄维艺', rowCount: 8, sourceWarehouses: ['黄埔组合'], inventoryDate: '2026-09-01', transitDate: '2026-09-03', scheduleYear: 2026, errors: [] },
    { sheetId: 'purple', sheetName: '紫维艺', rowCount: 8, sourceWarehouses: ['蛇口组合'], inventoryDate: '2026-09-02', transitDate: '2026-09-04', scheduleYear: 2026, errors: [] },
    { sheetId: 'notes', sheetName: '说明页', rowCount: 3, sourceWarehouses: ['无关来源'], inventoryDate: null, transitDate: null, scheduleYear: null, errors: [] },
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

async function openEditor(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '配置来源表' }))
}

describe('FeishuInventorySettings', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('lets a first configuration choose SKU and warehouse mappings directly, then saves source-owned rules', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings') && init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)))
        return json(configuredStatus)
      }
      if (path.includes('/api/feishu-inventory/settings')) return json(unconfiguredStatus)
      if (path.includes('/api/feishu-inventory/inspect')) return json(inspection)
      return json({})
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<FeishuInventorySettings data={data} canManage />)
    await openEditor(user)
    expect(screen.getByRole('combobox', { name: '合计行处理' })).toHaveAttribute('data-choice-value', 'ignore')
    expect(screen.queryByText('原库存导入模板')).not.toBeInTheDocument()
    expect(screen.queryByText('编辑映射并另存模板')).not.toBeInTheDocument()
    await user.type(screen.getByLabelText('飞书电子表格链接'), 'https://feishu.example/new-sheet')
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    const yellow = await screen.findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })
    expect(yellow).toBeEnabled()
    await user.click(yellow)
    await user.click(screen.getByRole('option', { name: '黄维艺' }))
    await user.click(screen.getByRole('combobox', { name: '选择工作表 紫维艺 对应 SKU' }))
    await user.click(screen.getByRole('option', { name: '紫维艺' }))
    await user.click(screen.getByRole('combobox', { name: '选择工作表 说明页 对应 SKU' }))
    await user.click(screen.getByRole('option', { name: '忽略此工作表' }))
    await user.click(screen.getByRole('combobox', { name: '选择 黄埔组合 对应系统仓库' }))
    await user.click(screen.getByRole('option', { name: '黄埔仓' }))
    await user.click(screen.getByRole('combobox', { name: '选择 蛇口组合 对应系统仓库' }))
    await user.click(screen.getByRole('option', { name: '蛇口仓' }))
    await user.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => expect(saved).toEqual([{
      sourceUrl: configuredStatus.sourceUrl,
      expectedRevision: null,
      rules: {
        totalRowPolicy: 'ignore',
        sheetProductMappings: { 黄维艺: 'yellow-sku', 紫维艺: 'purple-sku' },
        ignoredSheetNames: ['说明页'],
        warehouseMappings: { 黄埔组合: 'huangpu', 蛇口组合: 'shekou' },
      },
    }]))
    expect(fetchMock.mock.calls.map(([path]) => String(path)).join('\n')).not.toContain('/api/inventory-import-templates')
  })

  it('restores saved rules, excludes ignored sheets from warehouse mapping, and saves only current source rules', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings') && init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)))
        return json(configuredStatus)
      }
      if (path.includes('/api/feishu-inventory/settings')) return json(configuredStatus)
      if (path.includes('/api/feishu-inventory/inspect')) return json(inspection)
      return json({})
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await openEditor(user)
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    await screen.findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })
    expect(screen.getByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).toHaveAttribute('data-choice-value', 'yellow-sku')
    expect(screen.getByRole('combobox', { name: '选择 黄埔组合 对应系统仓库' })).toHaveAttribute('data-choice-value', 'huangpu')
    expect(screen.queryByRole('combobox', { name: '选择 无关来源 对应系统仓库' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存配置' }))
    await waitFor(() => expect(saved).toEqual([{
      sourceUrl: configuredStatus.sourceUrl,
      expectedRevision: '7',
      rules,
    }]))
  })

  it('re-reads the source when total-row handling changes and keeps compatible mappings', async () => {
    const user = userEvent.setup()
    const requests: Array<{ sourceUrl: string; totalRowPolicy: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings')) return json(configuredStatus)
      if (path.includes('/api/feishu-inventory/inspect')) {
        requests.push(JSON.parse(String(init?.body)))
        return json(inspection)
      }
      return json({})
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await openEditor(user)
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    await screen.findByRole('combobox', { name: '选择 黄埔组合 对应系统仓库' })
    await user.click(screen.getByRole('combobox', { name: '合计行处理' }))
    await user.click(screen.getByRole('option', { name: '读取合计行' }))
    await waitFor(() => expect(requests).toEqual([
      { sourceUrl: configuredStatus.sourceUrl, totalRowPolicy: 'ignore' },
      { sourceUrl: configuredStatus.sourceUrl, totalRowPolicy: 'include' },
    ]))
    expect(await screen.findByRole('combobox', { name: '选择 黄埔组合 对应系统仓库' })).toHaveAttribute('data-choice-value', 'huangpu')
  })

  it('discards an old inspection response after the source changes', async () => {
    const user = userEvent.setup()
    let resolveInspection: ((response: Response) => void) | undefined
    let inspectionReads = 0
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings')) return Promise.resolve(json(unconfiguredStatus))
      if (path.includes('/api/feishu-inventory/inspect')) {
        inspectionReads += 1
        if (inspectionReads === 1) return new Promise<Response>((resolve) => { resolveInspection = resolve })
        return Promise.resolve(json({ ...inspection, sourceUrl: 'https://feishu.example/other-sheet' }))
      }
      return Promise.resolve(json({}))
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await openEditor(user)
    await user.type(screen.getByLabelText('飞书电子表格链接'), 'https://feishu.example/new-sheet')
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    await user.clear(screen.getByLabelText('飞书电子表格链接'))
    await user.type(screen.getByLabelText('飞书电子表格链接'), 'https://feishu.example/other-sheet')
    resolveInspection?.(json(inspection))
    await waitFor(() => expect(screen.queryByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).not.toBeInTheDocument())
    await waitFor(() => expect(screen.getByRole('button', { name: '读取并匹配' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    expect(await screen.findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).toBeEnabled()
  })
})
