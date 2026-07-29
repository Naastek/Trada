// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ShipmentImportWorkspace } from './ShipmentImportWorkspace'

const products = [{
  id: 'SKU-001', product_code: 'SKU-001', product_name: '起酥油', product_family: '起酥油', specification: '16kg/箱',
  box_weight_kg: '16', box_conversion_rate: '62.5', shelf_life_days: null, min_production_qty: null, status: 'active',
}]
const warehouses = [{
  id: 'WH-001', warehouse_code: 'WH-001', warehouse_name: '上海仓', port_name: '上海', region: '华东', warehouse_type: '星双耀港口大仓', status: 'active',
}]

async function chooseMappingResolution(user: ReturnType<typeof userEvent.setup>, sourceValue: string, optionLabel: string) {
  await user.click(screen.getByRole('combobox', { name: `${sourceValue} 映射状态` }))
  await user.click(await screen.findByRole('option', { name: optionLabel }))
}

function xsyPreview(mappingRevision: number) {
  return {
    summary: { totalRows: 560, importRows: 146, createRows: 146, updateRows: 0, skippedRows: 414, errorRows: 1 },
    blockingRows: 1,
    errors: [],
    source: {
      kind: 'xsy' as const,
      sheetName: 'XSY 2026',
      mappingRevision,
      formula: { recalculatedRows: 490, validRows: 559, missingRows: 1 },
      scope: { todayOrFutureRows: 146, historicalRows: 386, invalidEtaRows: 28, blockingRows: 1 },
      productMappings: [{ kind: 'product' as const, sourceValue: 'TST', count: 48, resolution: 'unresolved' as const }],
      portMappings: [{ kind: 'port' as const, sourceValue: 'SHANGHAI', count: 48, resolution: 'unresolved' as const }],
    },
    rows: [{
      sourceRow: 2,
      bookingNo: 'BC-100',
      productName: '起酥油',
      warehouseName: '上海仓',
      etd: '2026-07-01',
      eta: '2099-08-01',
      quantityTon: '',
      vesselName: 'PACIFIC STAR',
      issueCodes: ['XSY_QUANTITY_LOOKUP_MISSING'],
    }],
  }
}

describe('ShipmentImportWorkspace', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('invalidates an XSY preview after saving mappings and requires a re-preview before sync', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/api/shipments/import/mappings') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ mappingRevision: 2, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (href.includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({ mappingRevision: 1, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (href.includes('/api/shipments/import/preview')) {
        return new Response(JSON.stringify(xsyPreview(1)), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))

    expect((await screen.findAllByText('XSY 2026')).length).toBeGreaterThan(1)
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
    await chooseMappingResolution(user, 'TST', '不导入')
    await chooseMappingResolution(user, 'SHANGHAI', '不导入')
    await user.click(screen.getByRole('button', { name: '保存映射' }))

    expect(await screen.findByText('映射已保存。为避免使用旧映射，同步已锁定，请重新预检此文件。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/shipments/import/mappings'), expect.objectContaining({ method: 'PUT' }))
  })

  it('keeps confirm disabled when XSY contains an actual missing quantity row', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      const href = String(url)
      if (href.includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({ mappingRevision: 1, mappings: [
          { kind: 'product', sourceValue: 'TST', resolution: 'mapped', targetId: 'SKU-001', targetLabel: '起酥油' },
          { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'mapped', targetId: 'WH-001', targetLabel: '上海仓' },
        ] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (href.includes('/api/shipments/import/preview')) {
        return new Response(JSON.stringify(xsyPreview(1)), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify({}), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))

    const issue = await screen.findByText(/仍有 1 行 Quantity \(MT\) 无法从 Directory \(2\) 回算/)
    expect(issue).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
  })

  it('does not turn a still-unresolved source value into an empty target mapping', async () => {
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({ mappingRevision: 1, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(xsyPreview(1)), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))
    await screen.findByRole('button', { name: '保存映射' })
    await user.click(screen.getByRole('button', { name: '保存映射' }))

    expect(await screen.findByText(/待匹配项不能保存/)).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/shipments/import/mappings'), expect.objectContaining({ method: 'PUT' }))
  })

  it('does not let an unresolved historical source value block today-and-future sync', async () => {
    const preview = {
      summary: { totalRows: 2, importRows: 1, createRows: 1, updateRows: 0, skippedRows: 1, errorRows: 0 },
      blockingRows: 0,
      errors: [],
      warningCount: 1,
      warnings: [{ sourceRow: 3, message: '历史 ETA 已跳过，不影响本次同步' }],
      source: {
        kind: 'xsy' as const,
        sheetName: 'XSY 2026',
        mappingRevision: 1,
        formula: { recalculatedRows: 2, validRows: 2, missingRows: 0 },
        scope: { todayOrFutureRows: 1, historicalRows: 1, invalidEtaRows: 0, blockingRows: 0 },
        productMappings: [
          { kind: 'product' as const, sourceValue: 'CURRENT', count: 1, resolution: 'mapped' as const, targetId: 'SKU-001' },
          { kind: 'product' as const, sourceValue: 'OLD', count: 1, resolution: 'unresolved' as const },
        ],
        portMappings: [{ kind: 'port' as const, sourceValue: 'SHANGHAI', count: 2, resolution: 'mapped' as const, targetId: 'WH-001' }],
      },
      rows: [
        { sourceRow: 2, eta: '2099-08-01', disposition: 'create', issueCodes: [] },
        { sourceRow: 3, eta: '2020-08-01', disposition: 'historical', reason: 'ETA POD 早于业务日，已跳过', issueCodes: ['XSY_PRODUCT_UNMAPPED'] },
      ],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({
          mappingRevision: 1,
          mappings: [
            { kind: 'product', sourceValue: 'CURRENT', resolution: 'mapped', targetId: 'SKU-001', targetLabel: '起酥油' },
            { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'mapped', targetId: 'WH-001', targetLabel: '上海仓' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(preview), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))

    expect(await screen.findByText(/OLD/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeEnabled()
    expect(screen.getByText(/不在本次同步范围，不会阻断/)).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'XSY 跳过与异常队列' })).toHaveTextContent('ETA POD 早于业务日，已跳过')
    expect(screen.getByText(/历史 ETA 已跳过/)).toBeInTheDocument()
  })

  it('translates XSY status codes and renders preview issues as readable vertical lists', async () => {
    const preview = {
      summary: { totalRows: 3, importRows: 0, createRows: 0, updateRows: 0, skippedRows: 3, errorRows: 2 },
      blockingRows: 2,
      errors: [
        { sourceRow: 285, message: 'PRODUCT 尚未映射到 Stoka 产品' },
        { sourceRow: 303, message: 'Port of Discharge 尚未映射到 Stoka 仓库' },
      ],
      warningCount: 10,
      warnings: [
        { sourceRow: 378, message: 'Quantity (MT) 与 Directory (2) 回算结果不一致' },
        { sourceRow: 380, message: 'Quantity (MT) 与 Directory (2) 回算结果不一致' },
      ],
      source: {
        kind: 'xsy' as const,
        sheetName: 'XSY 2026',
        mappingRevision: 1,
        businessDate: '2026-07-24',
        formula: { recalculatedRows: 3, validRows: 3, missingRows: 0 },
        scope: { todayOrFutureRows: 0, historicalRows: 3, invalidEtaRows: 0, blockingRows: 2 },
        productMappings: [],
        portMappings: [],
      },
      rows: [{
        sourceRow: 50,
        bookingNo: 'GOSUSUB8102813',
        productName: 'WHITE MARGARINE SMP 38-42',
        eta: '2026-02-14',
        disposition: 'out_of_scope',
        reason: 'historical_eta',
        issueCodes: [],
      }],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({ mappingRevision: 1, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(preview), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))

    const exceptionTable = await screen.findByRole('table', { name: 'XSY 跳过与异常队列' })
    expect(exceptionTable).toHaveTextContent('范围外')
    expect(exceptionTable).toHaveTextContent('ETA POD 2026-02-14 早于业务日 2026-07-24')
    expect(exceptionTable).not.toHaveTextContent('out_of_scope')
    expect(exceptionTable).not.toHaveTextContent('historical_eta')

    const blockingIssues = screen.getByRole('region', { name: '阻断问题' })
    const warningIssues = screen.getByRole('region', { name: '预检提醒' })
    expect(blockingIssues).toHaveClass('shipment-import-workspace__issue-list')
    expect(within(blockingIssues).getByRole('list')).toBeInTheDocument()
    expect(within(warningIssues).getByRole('list')).toBeInTheDocument()
    expect(warningIssues).toHaveTextContent('另有 8 条提醒')
  })

  it('locks confirmation as soon as a persisted mapping is edited locally', async () => {
    const preview = {
      summary: { totalRows: 1, importRows: 1, createRows: 1, updateRows: 0, skippedRows: 0, errorRows: 0 },
      blockingRows: 0,
      errors: [],
      source: {
        kind: 'xsy' as const,
        sheetName: 'XSY 2026',
        mappingRevision: 1,
        formula: { recalculatedRows: 1, validRows: 1, missingRows: 0 },
        scope: { todayOrFutureRows: 1, historicalRows: 0, invalidEtaRows: 0, blockingRows: 0 },
        productMappings: [{ kind: 'product' as const, sourceValue: 'CURRENT', count: 1, resolution: 'mapped' as const, targetId: 'SKU-001' }],
        portMappings: [{ kind: 'port' as const, sourceValue: 'SHANGHAI', count: 1, resolution: 'mapped' as const, targetId: 'WH-001' }],
      },
      rows: [{ sourceRow: 2, eta: '2099-08-01', disposition: 'create', issueCodes: [] }],
    }
    const fetchMock = vi.fn(async (url: RequestInfo | URL) => {
      if (String(url).includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({
          mappingRevision: 1,
          mappings: [
            { kind: 'product', sourceValue: 'CURRENT', resolution: 'mapped', targetId: 'SKU-001', targetLabel: '起酥油' },
            { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'mapped', targetId: 'WH-001', targetLabel: '上海仓' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(preview), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))
    expect(screen.getByRole('button', { name: '确认同步' })).toBeEnabled()

    await chooseMappingResolution(user, 'CURRENT', '不导入')

    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
    expect(screen.getByText(/映射有未保存更改/)).toBeInTheDocument()
  })

  it('saves resolved mappings without converting remaining unresolved values', async () => {
    let savedBody: Record<string, unknown> | null = null
    const preview = xsyPreview(1)
    preview.source.productMappings.push({ kind: 'product', sourceValue: 'OLD', count: 1, resolution: 'unresolved' })
    const fetchMock = vi.fn(async (url: RequestInfo | URL, init?: RequestInit) => {
      const href = String(url)
      if (href.includes('/api/shipments/import/mappings') && init?.method === 'PUT') {
        savedBody = JSON.parse(String(init.body))
        return new Response(JSON.stringify({ mappingRevision: 2, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (href.includes('/api/shipments/import/mappings')) {
        return new Response(JSON.stringify({ mappingRevision: 1, mappings: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(preview), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()

    render(<ShipmentImportWorkspace products={products} warehouses={warehouses} onClose={vi.fn()} onDownloadTemplate={vi.fn()} onConfirm={vi.fn(async () => ({ ok: true }))} />)
    await user.upload(screen.getByLabelText('已填写船期安排数据文件'), new File(['xlsx'], '星双耀（2025-2026年）.xlsx'))
    await user.click(screen.getByRole('button', { name: '预检船期安排数据' }))
    await chooseMappingResolution(user, 'TST', '不导入')
    await chooseMappingResolution(user, 'SHANGHAI', '不导入')
    await user.click(screen.getByRole('button', { name: '保存映射' }))

    expect(savedBody).toEqual({
      sourceKey: 'xsy',
      mappings: [
        { kind: 'product', sourceValue: 'TST', resolution: 'ignored' },
        { kind: 'port', sourceValue: 'SHANGHAI', resolution: 'ignored' },
      ],
    })
  })
})
