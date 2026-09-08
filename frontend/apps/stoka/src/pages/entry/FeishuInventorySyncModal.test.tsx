// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeishuInventorySyncModal } from './FeishuInventorySyncModal'

const settings = { configured: true, sourceUrl: 'https://feishu.example/sheet', templateId: 'tpl', template: null, credentialsConfigured: true, documentTitle: '库存源表', revision: '1', lastReadAt: null, lastReadStatus: null, lastReadError: null, lastSyncAt: null, lastSyncStatus: null, lastSyncError: null, lastSnapshotId: null }
const preview = {
  sourceTitle: '库存源表', sourceUrl: 'https://feishu.example/sheet', readAt: '2026-09-08T01:00:00.000Z', expiresAt: null, sourceRevision: 2, templateName: '默认模板',
  summary: { inventoryRows: 2, inventoryChangedRows: 1, inventoryZeroRows: 1, transitRows: 2, transitTotalTon: '30', inventoryTotalTon: '20', removedTransitRows: 1, removedInventoryRows: 1, errorCount: 0 },
  sheets: [{ sheetName: 'SKU A', productId: 'p1', productName: 'SKU A', inventoryDate: '2026-09-01', transitDate: '2026-09-03', scheduleYear: 2026, inventoryTotalTon: '20', transitTotalTon: '30', inventoryRows: 2, transitRows: 2 }],
  inventoryRows: [], transitRows: [], removedInventoryRows: [{ id: 'INV-OLD', warehouseId: 'WH-DL', productId: 'SKU-001', warehouseName: '辽宁大连仓', productName: '黄维艺起酥油', previousQuantityTon: '12.000', previousBalanceDate: '2026-09-01' }], errors: [], confirmationToken: 'preview-token',
}

function json(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } }) }

function installFetch(overrides: { preview?: unknown; confirm?: Response } = {}) {
  const mock = vi.fn(async (input: RequestInfo | URL) => {
    const path = String(input)
    if (path.includes('/api/feishu-inventory/settings')) return json(settings)
    if (path.includes('/api/feishu-inventory/preview')) return json(overrides.preview ?? preview)
    if (path.includes('/api/feishu-inventory/confirm')) return overrides.confirm ?? json({ summary: preview.summary, snapshotId: 'snapshot-1' })
    return json({})
  })
  vi.stubGlobal('fetch', mock)
  return mock
}

describe('FeishuInventorySyncModal', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it.each([true, false])('shows the source control separately and blocks mismatches (matches=%s)', async (matches) => {
    installFetch({ preview: { ...preview,
      sheets: [{ ...preview.sheets[0], transitReconciliation: { rowNumber: 10, sourceTotalTon: matches ? '30.000' : '30.001', importedTotalTon: '30.000', matches } }],
      summary: { ...preview.summary, errorCount: matches ? 0 : 1 },
      confirmationToken: matches ? 'preview-token' : undefined,
      errors: matches ? [] : [{ sheetName: 'SKU A', rowNumber: 10, dataType: 'transit', message: '在途复核未通过' }],
    } })
    render(<FeishuInventorySyncModal open onClose={vi.fn()} reload={async () => undefined} onCompleted={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '按工作表汇总' })
    expect(table).toHaveTextContent('在途复核')
    expect(table).toHaveTextContent(matches ? '源表 30 吨 · 一致' : '源表 30.001 吨 · 未通过')
    if (matches) expect(screen.getByRole('button', { name: '确认同步' })).toBeEnabled()
    else expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
  })

  it('shows independently detected inventory and transit dates, and blocks confirmation for row errors', async () => {
    const fetchMock = installFetch({ preview: { ...preview, summary: { ...preview.summary, errorCount: 1 }, confirmationToken: undefined, errors: [{ sheetName: 'SKU A', rowNumber: 7, dataType: 'date', message: '库存日期无效' }] } })
    render(<FeishuInventorySyncModal open onClose={vi.fn()} reload={async () => undefined} onCompleted={vi.fn()} />)
    expect(await screen.findByText(/库存 2026\/09\/01；船期 2026\/09\/03/)).toBeInTheDocument()
    expect(screen.getByText('SKU A 第 7 行：库存日期无效')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/confirm'))).toBe(false)
  })

  it('does not report failure after a confirmed write when page reload fails', async () => {
    const user = userEvent.setup()
    const onCompleted = vi.fn()
    installFetch()
    render(<FeishuInventorySyncModal open onClose={vi.fn()} reload={async () => { throw new Error('offline') }} onCompleted={onCompleted} />)
    await screen.findByText('库存源表')
    await user.click(screen.getByRole('button', { name: '确认同步' }))
    const dialog = await screen.findByRole('dialog', { name: '确认同步飞书库存与在途' })
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))
    await waitFor(() => expect(onCompleted).toHaveBeenCalledWith('已同步飞书库存与在途，但当前页面刷新失败。请刷新页面确认最新数据。'))
  })

  it('identifies inventory absent from the complete source as a removal before confirmation', async () => {
    const user = userEvent.setup()
    installFetch()
    render(<FeishuInventorySyncModal open onClose={vi.fn()} reload={async () => undefined} onCompleted={vi.fn()} />)
    await screen.findByText('库存源表')
    expect(screen.getByLabelText('同步影响')).toHaveTextContent('来源已无记录 1 条')
    await user.click(screen.getByText('查看库存变化和在途变化'))
    expect(screen.getByRole('table', { name: '来源已无记录的库存' })).toHaveTextContent('辽宁大连仓')
    expect(screen.getByText('来源已无记录，确认后移除')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '确认同步' }))
    expect(await screen.findByRole('dialog', { name: '确认同步飞书库存与在途' })).toHaveTextContent('来源已无记录')
  })

  it('discards an unsuccessful confirmation token and requires a fresh preview', async () => {
    const user = userEvent.setup()
    installFetch({ confirm: json({ message: '同步结果待确认，请重新读取。' }, 409) })
    render(<FeishuInventorySyncModal open onClose={vi.fn()} reload={async () => undefined} onCompleted={vi.fn()} />)
    await screen.findByText('库存源表')
    await user.click(screen.getByRole('button', { name: '确认同步' }))
    const dialog = await screen.findByRole('dialog', { name: '确认同步飞书库存与在途' })
    await user.click(within(dialog).getByRole('button', { name: '确认同步' }))

    expect(await screen.findByText('同步结果待确认，请重新读取。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认同步' })).toBeDisabled()
    expect(screen.queryByText('本次预览已过期或无法确认，请重新读取。')).not.toBeInTheDocument()
  })
})
