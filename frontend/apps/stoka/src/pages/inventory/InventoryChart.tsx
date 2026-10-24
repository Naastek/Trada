import { useEffect, useRef } from 'react'
import { init, use as registerECharts, type EChartsType } from 'echarts/core'
import { BarChart, LineChart } from 'echarts/charts'
import { DataZoomComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent } from 'echarts/components'
import { SVGRenderer } from 'echarts/renderers'
import { EmptyState } from '@trada/ui/states'
import { useTheme } from '@trada/ui/theme'
import type { DynamicWarehouse } from './dynamicInventory'
import { inventoryChartOptions, type InventoryChartColors } from './inventoryChartOptions'

registerECharts([BarChart, LineChart, DataZoomComponent, GridComponent, LegendComponent, MarkLineComponent, TooltipComponent, VisualMapComponent, SVGRenderer])

function chartColors(element: HTMLElement): InventoryChartColors {
  const styles = getComputedStyle(element)
  const color = (name: string) => styles.getPropertyValue(name).trim()
  return {
    accent: color('--color-accent'), danger: color('--color-danger'), warning: color('--color-warning'),
    text: color('--color-text-secondary'), border: color('--color-border-panel'), surface: color('--color-surface'),
  }
}

export function InventoryChart({ warehouse, selectedDate, onSelect }: { warehouse: DynamicWarehouse; selectedDate: string; onSelect: (date: string) => void }) {
  const { theme } = useTheme()
  const container = useRef<HTMLDivElement>(null)
  const chart = useRef<EChartsType | null>(null)
  const latest = useRef({ warehouse, selectedDate, onSelect })
  useEffect(() => { latest.current = { warehouse, selectedDate, onSelect } }, [warehouse, selectedDate, onSelect])
  const hasBalance = warehouse.points.some((point) => point.balanceQtyTon !== null)

  useEffect(() => {
    const element = container.current
    if (!element || !hasBalance) return
    const instance = init(element, undefined, { renderer: 'svg' })
    chart.current = instance
    instance.setOption(inventoryChartOptions(latest.current.warehouse, latest.current.selectedDate, chartColors(element)))
    // Clicking a series or its otherwise empty grid selects the same date as the table controls.
    const select = (event: { offsetX: number; offsetY: number }) => {
      const position = [event.offsetX, event.offsetY]
      const gridIndex = instance.containPixel({ gridIndex: 0 }, position) ? 0 : instance.containPixel({ gridIndex: 1 }, position) ? 1 : null
      if (gridIndex === null) return
      const coordinate = instance.convertFromPixel({ gridIndex }, position)
      const index = Math.round(Array.isArray(coordinate) ? Number(coordinate[0]) : Number.NaN)
      const point = latest.current.warehouse.points[index]
      if (point) latest.current.onSelect(point.date)
    }
    instance.getZr().on('click', select)
    const resize = () => instance.resize()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(resize)
    observer?.observe(element)
    window.addEventListener('resize', resize)
    const themeObserver = new MutationObserver(() => instance.setOption(inventoryChartOptions(latest.current.warehouse, latest.current.selectedDate, chartColors(element))))
    themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] })
    return () => {
      observer?.disconnect()
      themeObserver.disconnect()
      window.removeEventListener('resize', resize)
      instance.getZr().off('click', select)
      instance.dispose()
      chart.current = null
    }
  }, [hasBalance])

  useEffect(() => {
    if (!chart.current || !container.current) return
    // Merge options to preserve the user's zoom and legend state on a same-query refresh.
    chart.current.setOption(inventoryChartOptions(warehouse, selectedDate, chartColors(container.current)))
  }, [warehouse, selectedDate, theme])

  if (!hasBalance) return <EmptyState title="库存资料待确认" message="补齐库存及在途资料后才能绘制余量走势；已知入仓和需求仍可在明细中查看。" />
  return <div ref={container} className="dynamic-inventory__chart" role="img" aria-label={`${warehouse.name}预计库存走势图，库存余量折线与入仓、需求柱形；可用日期控件查看明细`} />
}
