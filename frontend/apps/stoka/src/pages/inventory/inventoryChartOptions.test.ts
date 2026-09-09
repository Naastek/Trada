// @vitest-environment node
import { init, use as registerECharts } from 'echarts/core'
import { BarChart, LineChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { describe, expect, it } from 'vitest'
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts'
import { inventoryChartOptions, type InventoryChartColors } from './inventoryChartOptions'
import type { DynamicWarehouse } from './dynamicInventory'

registerECharts([BarChart, LineChart, DataZoomComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent, SVGRenderer])

const colors: InventoryChartColors = { accent: '#197', danger: '#a42', warning: '#b71', text: '#565', border: '#ddd', surface: '#fff' }
const warehouse: DynamicWarehouse = {
  warehouseId: 'WH', name: '示例仓', inventoryDate: '2026-09-01', inventoryUpdatedAt: null, openingQtyTon: 12, warning: null,
  points: [
    { date: '2026-09-01', isInventoryBaseline: true, openingQtyTon: null, inboundQtyTon: 0, orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 12, events: [] },
    { date: '2026-09-02', openingQtyTon: 12, inboundQtyTon: 0, orderQtyTon: 10, planQtyTon: 5, balanceQtyTon: -3, events: [] },
    { date: '2026-09-03', openingQtyTon: -3, inboundQtyTon: null, orderQtyTon: 1, planQtyTon: 0, balanceQtyTon: null, events: [] },
    { date: '2026-09-04', openingQtyTon: -3, inboundQtyTon: 3, orderQtyTon: 0, planQtyTon: 0, balanceQtyTon: 0, events: [] },
  ],
}

describe('inventory chart evidence', () => {
  it('plots server balances verbatim, retaining negative, unknown and exact-zero values', () => {
    const option = inventoryChartOptions(warehouse, '2026-09-02', colors)
    const series = option.series as Array<LineSeriesOption | BarSeriesOption>
    expect(series[0].data).toEqual([12, -3, null, 0])
    expect(series[0]).toMatchObject({ type: 'line', step: 'end', connectNulls: false })
    expect(series.slice(1).map((item) => item.data)).toEqual([
      [null, 0, null, 3], [null, -10, -1, -0], [null, -5, -0, -0],
    ])
    expect(option.visualMap).toMatchObject({ seriesIndex: 0, pieces: [{ min: -3, lt: 0, color: colors.danger }, { gte: 0, max: 12, color: colors.accent }] })
  })
  it('changes only the selected cursor when selecting a date, without rescaling daily or weekly demands', () => {
    const daily = inventoryChartOptions(warehouse, '2026-09-02', colors).series as LineSeriesOption[]
    const selected = inventoryChartOptions(warehouse, '2026-09-04', colors).series as LineSeriesOption[]
    expect(selected.map((series) => series.data)).toEqual(daily.map((series) => series.data))
    expect(selected[0].markLine?.data).toContainEqual(expect.objectContaining({ xAxis: '2026-09-04' }))
    const weeklyWarehouse = { ...warehouse, points: warehouse.points.map((point, i) => ({ ...point, planQtyTon: i === 1 ? 35 : 0 })) }
    const weekly = inventoryChartOptions(weeklyWarehouse, '2026-09-02', colors).series as BarSeriesOption[]
    expect(weekly[3].data).toEqual([null, -35, -0, -0])
    expect(warehouse.points[1].planQtyTon).toBe(5)
  })
  it('links zoom across quantity and movement axes without dropping out-of-window evidence or using HTML tooltips', () => {
    const option = inventoryChartOptions(warehouse, '2026-09-02', colors)
    expect(option.dataZoom).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'inside', xAxisIndex: [0, 1], filterMode: 'none' }),
      expect.objectContaining({ type: 'slider', xAxisIndex: [0, 1], filterMode: 'none' }),
    ]))
    expect(option.tooltip).toMatchObject({ confine: true, renderMode: 'richText' })
    expect(option).not.toHaveProperty('dataZoom.start')
  })
})


describe('real ECharts SVG rendering', () => {
  it.each([[12, -3, null, 0], [0, 0, 0, 0], [12, 11, 9, 8], [-3, -6, -8, -9]])('renders finite zero-boundary colors without crashing for %j', (...balances) => {
    const chart = init(null, undefined, { renderer: 'svg', ssr: true, width: 800, height: 400 })
    try {
      chart.setOption(inventoryChartOptions({ ...warehouse, points: warehouse.points.map((point, i) => ({ ...point, balanceQtyTon: balances[i] })) }, '2026-09-02', colors))
      const svg = chart.renderToSVGString()
      expect(svg).toContain('<svg')
      expect(svg).toContain('库存余量')
      expect(svg).not.toContain('NaN')
      expect(svg).not.toContain('Infinity')
    } finally { chart.dispose() }
  })
})
