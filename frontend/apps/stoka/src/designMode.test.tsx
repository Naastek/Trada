import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { createStokaDesignModeFetch, isStokaDesignModeEnabled, setupStokaDesignMode } from './designMode'

async function findLazyPageHeading(name: string) {
  return screen.findByRole('heading', { name }, { timeout: 5000 })
}

describe('Stoka Design Mode', () => {
  beforeEach(() => {
    const localStorageData = new Map<string, string>()
    const localStorageMock = {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => {
        localStorageData.clear()
      }),
    }

    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.localStorage.clear()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('only enables fixtures for development design mode', () => {
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'true' })).toBe(true)
    expect(isStokaDesignModeEnabled({ DEV: true, VITE_DESIGN_MODE: 'false' })).toBe(false)
    expect(isStokaDesignModeEnabled({ DEV: false, VITE_DESIGN_MODE: 'true' })).toBe(false)
  })

  it('does not install fixtures outside development design mode', () => {
    const productionFetch = vi.fn()

    vi.stubGlobal('fetch', productionFetch)
    setupStokaDesignMode({ DEV: false, VITE_DESIGN_MODE: 'true' })

    expect(globalThis.fetch).toBe(productionFetch)
  })

  it('provides a readable XSY shipment import preview fixture', async () => {
    const designFetch = createStokaDesignModeFetch()

    const mappings = await designFetch('/api/shipments/import/mappings').then((response) => response.json())
    const preview = await designFetch('/api/shipments/import/preview', { method: 'POST' }).then((response) => response.json())

    expect(mappings).toMatchObject({
      mappingRevision: 3,
      mappings: [
        { sourceValue: 'WEI YU GREEN', resolution: 'mapped' },
        { sourceValue: 'CHONGQING', resolution: 'stale' },
      ],
    })
    expect(preview).toMatchObject({
      summary: { totalRows: 560, errorRows: 4 },
      warningCount: 869,
      source: { kind: 'xsy', businessDate: '2026-07-24' },
    })
    expect(preview.rows[0]).toMatchObject({ disposition: 'out_of_scope', reason: 'historical_eta' })
  })

  it('serves the spreadsheet template fixture with its binary content and MIME type', async () => {
    const response = await createStokaDesignModeFetch()('/api/inventories/template')

    expect(response.headers.get('Content-Type')).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    const blob = await response.blob()
    expect(blob.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    await expect(blob.text()).resolves.toBe('design-mode-xlsx')
  })

  it('renders full matrix by default with workbench tabs and shipment pages without backend services', async () => {
    vi.stubGlobal('fetch', createStokaDesignModeFetch())
    window.history.replaceState(null, '', '/trada/stoka/')

    render(<App />)

    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '全盘透视', level: 1 })).toHaveClass('sr-only')
    const toolbar = screen.getByRole('toolbar', { name: '全盘透视视角切换' })
    expect(within(toolbar).getByRole('tablist', { name: '工作台视角' })).toBeInTheDocument()
    await waitFor(() => {
      expect(within(toolbar).getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')
    })
    expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: '仓库产品池' })).toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).getByRole('button', { name: '补货队列' })).toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect((await screen.findAllByText(/上海港一仓/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('tab', { name: '总览' }))
    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '总览', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/总览：结论\/摘要/)).not.toBeInTheDocument()
    await waitFor(() => {
      expect(within(screen.getByRole('toolbar', { name: '全盘透视视角切换' })).getByRole('status', { name: '数据同步状态' })).toHaveTextContent('已同步')
    })
    expect((await screen.findAllByText(/黄油鸡排客户/)).length).toBeGreaterThan(0)

    await userEvent.click(screen.getByRole('tab', { name: '矩阵' }))
    expect(await findLazyPageHeading('全盘透视')).toBeInTheDocument()
    expect(screen.queryByText(/矩阵：SKU x 大仓 x 周期 明细/)).not.toBeInTheDocument()

    await userEvent.click(screen.getByRole('tab', { name: '仓库产品池' }))
    expect(await screen.findByRole('heading', { name: '仓库产品池风险' })).toBeInTheDocument()
    expect(screen.queryByText(/仓库产品池：大仓 x 产品系列 库存与备选覆盖/)).not.toBeInTheDocument()
    expect(screen.queryByLabelText('仓库产品池风险汇总')).not.toBeInTheDocument()
    const riskPanel = screen.getByRole('heading', { name: '仓库产品池风险' }).closest('section') as HTMLElement
    const skuPanel = screen.getByRole('heading', { name: 'SKU 明细追溯' }).closest('section') as HTMLElement
    const filterPanel = screen.getByRole('heading', { name: '查询条件' }).closest('section') as HTMLElement
    expect(riskPanel.compareDocumentPosition(filterPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(skuPanel.compareDocumentPosition(filterPanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    await userEvent.click(screen.getByRole('button', { name: '船期安排' }))
    expect(await findLazyPageHeading('船期安排')).toHaveClass('sr-only')
    expect((await screen.findAllByText('DESIGN-SHIP-001')).length).toBeGreaterThan(0)
    expect(screen.getByRole('columnheader', { name: 'ETD POL' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'ETA POD' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '船期默认天数设置' }))
    const timingDialog = screen.getByRole('dialog', { name: '船期默认天数' })
    expect(within(timingDialog).getByLabelText('清关时间天数 当前值')).toHaveValue(2)
    await userEvent.click(within(timingDialog).getByRole('button', { name: '关闭弹窗' }))
    await userEvent.click(screen.getByRole('button', { name: 'XSY 映射设置' }))
    const mappingDialog = await screen.findByRole('dialog', { name: 'XSY 产品与港口映射' })
    expect(mappingDialog).toHaveTextContent('CHONGQING')
    expect(mappingDialog).toHaveTextContent('需更新 1')
  })
})
