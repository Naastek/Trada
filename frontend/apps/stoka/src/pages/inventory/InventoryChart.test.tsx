// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { InventoryChart } from './InventoryChart'
import { ThemeProvider } from '@trada/ui/theme'
import type { DynamicWarehouse } from './dynamicInventory'

const mocks = vi.hoisted(() => {
  const zr = { on: vi.fn(), off: vi.fn() }
  const instance = { setOption: vi.fn(), resize: vi.fn(), dispose: vi.fn(), containPixel: vi.fn(() => true), convertFromPixel: vi.fn(() => [1, 0]), getZr: () => zr }
  return { instance, zr, init: vi.fn(() => instance), disconnect: vi.fn(), observe: vi.fn() }
})
vi.mock('echarts/core', () => ({ init: mocks.init, use: vi.fn() }))

function fixture(): DynamicWarehouse {
  return { warehouseId: 'WH', name: '上海仓', inventoryDate: null, inventoryUpdatedAt: null, openingQtyTon: 10, warning: null,
    points: ['2026-09-01', '2026-09-02'].map((date, i) => ({ date, openingQtyTon: 10, inboundQtyTon: 0, orderQtyTon: 0, planQtyTon: 5, balanceQtyTon: i ? -5 : 5, events: [] })),
  }
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubGlobal('ResizeObserver', class { observe = mocks.observe; disconnect = mocks.disconnect })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('ECharts inventory lifecycle', () => {
  it('selects a date through the chart and merges updates without recreating or resetting zoom', () => {
    const onSelect = vi.fn()
    const warehouse = fixture()
    const view = render(<InventoryChart warehouse={warehouse} selectedDate="2026-09-01" onSelect={onSelect} />)
    expect(screen.getByRole('img', { name: /上海仓预计库存走势图/ })).toBeInTheDocument()
    expect(mocks.init).toHaveBeenCalledTimes(1)
    expect(mocks.init).toHaveBeenCalledWith(expect.any(HTMLElement), undefined, { renderer: 'svg' })
    const click = mocks.zr.on.mock.calls.find(([name]) => name === 'click')![1]
    click({ offsetX: 100, offsetY: 100 })
    expect(onSelect).toHaveBeenCalledWith('2026-09-02')
    const changed = { ...warehouse, points: warehouse.points.map((point) => ({ ...point, balanceQtyTon: 20 })) }
    view.rerender(<InventoryChart warehouse={changed} selectedDate="2026-09-02" onSelect={onSelect} />)
    expect(mocks.init).toHaveBeenCalledTimes(1)
    expect(mocks.instance.setOption.mock.calls.at(-1)).toHaveLength(1)
    expect(mocks.instance.setOption.mock.calls.at(-1)![0].series[0].data).toEqual([20, 20])
    window.dispatchEvent(new Event('resize'))
    expect(mocks.instance.resize).toHaveBeenCalled()
    view.unmount()
    expect(mocks.instance.dispose).toHaveBeenCalledTimes(1)
    expect(mocks.zr.off).toHaveBeenCalledWith('click', click)
    expect(mocks.disconnect).toHaveBeenCalledTimes(1)
    mocks.instance.resize.mockClear()
    window.dispatchEvent(new Event('resize'))
    expect(mocks.instance.resize).not.toHaveBeenCalled()
  })
  it('disposes a previously known plot when inventory becomes unknown, rather than showing old stock', () => {
    const warehouse = fixture()
    const view = render(<InventoryChart warehouse={warehouse} selectedDate="2026-09-01" onSelect={vi.fn()} />)
    view.rerender(<InventoryChart warehouse={{ ...warehouse, points: warehouse.points.map((point) => ({ ...point, balanceQtyTon: null })) }} selectedDate="2026-09-01" onSelect={vi.fn()} />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(screen.getByText('库存资料待确认')).toBeInTheDocument()
    expect(mocks.instance.dispose).toHaveBeenCalledTimes(1)
  })
  it('redraws theme-sensitive ECharts colors without recreating the plot or losing interaction state', () => {
    vi.spyOn(window, 'getComputedStyle').mockImplementation(() => ({
      getPropertyValue: (name: string) => name === '--color-accent'
        ? (document.documentElement.dataset.theme === 'indigo' ? '#2b4b6f' : '#1c4a3f')
        : '#777777',
    }) as CSSStyleDeclaration)
    const warehouse = fixture()
    const chart = (theme: 'turquoise' | 'indigo') => <ThemeProvider theme={theme} onThemeChange={vi.fn()}>
      <InventoryChart warehouse={warehouse} selectedDate="2026-09-01" onSelect={vi.fn()} />
    </ThemeProvider>
    const view = render(chart('turquoise'))
    expect(mocks.instance.setOption.mock.calls.at(-1)![0].series[0].itemStyle.color).toBe('#1c4a3f')
    const previousCalls = mocks.instance.setOption.mock.calls.length
    view.rerender(chart('indigo'))
    expect(mocks.init).toHaveBeenCalledTimes(1)
    expect(mocks.instance.setOption.mock.calls.length).toBeGreaterThan(previousCalls)
    expect(mocks.instance.setOption.mock.calls.at(-1)![0].series[0].itemStyle.color).toBe('#2b4b6f')
    expect(mocks.instance.setOption.mock.calls.at(-1)).toHaveLength(1)
  })
})
