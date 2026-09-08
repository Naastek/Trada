// @vitest-environment jsdom
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { FeishuInventorySettings } from './FeishuInventorySettings'

const oldTemplate = {
  id: 'old-template', name: '旧库存模板', isDefault: true, totalRowPolicy: 'ignore' as const,
  sheetProductMappings: { 土维艺: 'soil-sku', 紫维艺: 'purple-sku' }, ignoredSheetNames: [],
  warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton' as const,
  warehouseMappings: { 旧仓: 'old-warehouse' },
}
const selectedTemplate = {
  ...oldTemplate,
  id: 'current-template', name: '当前库存模板', isDefault: false,
  sheetProductMappings: { 黄维艺: 'yellow-sku', 紫维艺: 'purple-sku' }, ignoredSheetNames: ['说明页'],
  warehouseMappings: { 黄埔组合: 'huangpu', 蛇口组合: 'shekou' },
}
const status = { configured: true, sourceUrl: 'https://feishu.example/new-sheet', templateId: oldTemplate.id, template: oldTemplate, credentialsConfigured: true, documentTitle: '新库存源表', revision: '7', lastReadAt: null, lastReadStatus: null, lastReadError: null, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, lastSnapshotId: null }
const inspection = {
  sourceUrl: status.sourceUrl, documentTitle: '新库存源表', readAt: '2026-09-08T01:00:00.000Z', revision: 8,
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

describe('FeishuInventorySettings', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('reconciles a new source sheet, requires explicit remapping, and saves a clean immutable template', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings') && init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)))
        return json(status)
      }
      if (path.includes('/api/feishu-inventory/settings')) return json(status)
      if (path.includes('/api/inventory-import-templates')) return json({ rows: [oldTemplate] })
      if (path.includes('/api/feishu-inventory/inspect')) return json(inspection)
      return json({})
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await user.click(await screen.findByRole('button', { name: '配置来源表' }))
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))
    await screen.findAllByText('黄维艺')

    expect(screen.getByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '编辑映射并另存模板' }))
    await user.clear(screen.getByLabelText('新模板名称'))
    await user.type(screen.getByLabelText('新模板名称'), '黄紫库存模板')

    await user.click(screen.getByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' }))
    await user.click(screen.getByRole('option', { name: '黄维艺' }))
    await user.click(screen.getByRole('combobox', { name: '选择工作表 说明页 对应 SKU' }))
    await user.click(screen.getByRole('option', { name: '忽略此工作表' }))
    await user.click(screen.getByRole('combobox', { name: '选择 黄埔组合 对应系统仓库' }))
    await user.click(screen.getByRole('option', { name: '黄埔仓' }))
    await user.click(screen.getByRole('combobox', { name: '选择 蛇口组合 对应系统仓库' }))
    await user.click(screen.getByRole('option', { name: '蛇口仓' }))
    await user.click(screen.getByRole('button', { name: '保存为新模板并启用' }))

    await waitFor(() => expect(saved).toHaveLength(1))
    expect(saved[0]).toEqual({
      sourceUrl: status.sourceUrl,
      expectedRevision: '7',
      templateDraft: expect.objectContaining({
        name: '黄紫库存模板', isDefault: false,
        sheetProductMappings: { 黄维艺: 'yellow-sku', 紫维艺: 'purple-sku' },
        ignoredSheetNames: ['说明页'],
        warehouseMappings: { 黄埔组合: 'huangpu', 蛇口组合: 'shekou' },
      }),
    })
  })

  it('uses the template selected before inspection for both displayed mappings and saved configuration', async () => {
    const user = userEvent.setup()
    const saved: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu-inventory/settings') && init?.method === 'PUT') {
        saved.push(JSON.parse(String(init.body)))
        return json({ ...status, templateId: selectedTemplate.id, template: selectedTemplate })
      }
      if (path.includes('/api/feishu-inventory/settings')) return json(status)
      if (path.includes('/api/inventory-import-templates')) return json({ rows: [oldTemplate, selectedTemplate] })
      if (path.includes('/api/feishu-inventory/inspect')) return json(inspection)
      return json({})
    }))
    render(<FeishuInventorySettings data={data} canManage />)
    await user.click(await screen.findByRole('button', { name: '配置来源表' }))
    await user.click(screen.getByRole('combobox', { name: '选择原库存导入模板' }))
    await user.click(screen.getByRole('option', { name: '当前库存模板' }))
    await user.click(screen.getByRole('button', { name: '读取并匹配' }))

    const yellow = await screen.findByRole('combobox', { name: '选择工作表 黄维艺 对应 SKU' })
    expect(yellow).toHaveAttribute('data-choice-value', 'yellow-sku')
    expect(screen.getByRole('combobox', { name: '选择工作表 紫维艺 对应 SKU' })).toHaveAttribute('data-choice-value', 'purple-sku')
    expect(screen.queryByRole('combobox', { name: '选择 无关来源 对应系统仓库' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => expect(saved).toEqual([{
      sourceUrl: status.sourceUrl,
      templateId: selectedTemplate.id,
      expectedRevision: status.revision,
    }]))
  })
})
