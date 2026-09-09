import type { ComposeOption } from 'echarts/core'
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts'
import type { DataZoomComponentOption, GridComponentOption, LegendComponentOption, MarkLineComponentOption, TooltipComponentOption, VisualMapComponentOption } from 'echarts/components'
import type { DynamicWarehouse } from './dynamicInventory'
import { ton } from '../../utils/format'

export type InventoryChartOption = ComposeOption<BarSeriesOption | LineSeriesOption | DataZoomComponentOption | GridComponentOption | LegendComponentOption | MarkLineComponentOption | TooltipComponentOption | VisualMapComponentOption>
export type InventoryChartColors = { accent: string; danger: string; warning: string; text: string; border: string; surface: string }

/** Plot server quantities verbatim; chart zoom and date selection never recalculate demand. */
export function inventoryChartOptions(warehouse: DynamicWarehouse, selectedDate: string, colors: InventoryChartColors): InventoryChartOption {
  const dates = warehouse.points.map((point) => point.date)
  const balances = warehouse.points.flatMap((point) => point.balanceQtyTon === null ? [] : [point.balanceQtyTon])
  const colorMin = Math.min(-1, ...balances), colorMax = Math.max(1, ...balances)
  const label = { color: colors.text, fontSize: 11, hideOverlap: true }
  const axis = { type: 'category' as const, data: dates, axisLabel: { ...label, formatter: (date: string) => date.slice(5) }, axisTick: { show: false }, axisLine: { lineStyle: { color: colors.border } } }
  return {
    animation: false,
    textStyle: { fontFamily: 'inherit', color: colors.text },
    legend: { top: 0, left: 'center', itemWidth: 14, itemHeight: 9, itemGap: 12, textStyle: { color: colors.text, fontSize: 11 }, data: ['日末余量', '预计入仓', '订单需求', '计划需求'] },
    grid: [{ left: 58, right: 16, top: 62, height: '43%' }, { left: 58, right: 16, top: '66%', bottom: 65 }],
    tooltip: {
      trigger: 'axis', confine: true, renderMode: 'richText',
      backgroundColor: colors.surface, borderColor: colors.border,
      textStyle: { color: colors.text, fontSize: 12 },
      axisPointer: { type: 'line', lineStyle: { color: colors.text, type: 'dashed' } },
      valueFormatter: (value) => value == null || value === '-' ? '待确认' : `${ton(Number(value))} 吨`,
    },
    axisPointer: { link: [{ xAxisIndex: 'all' }] },
    xAxis: [{ ...axis, gridIndex: 0, axisLabel: { show: false } }, { ...axis, gridIndex: 1 }],
    yAxis: [
      { type: 'value', gridIndex: 0, name: '库存余量（吨）', nameTextStyle: label, axisLabel: label, min: (value) => Math.min(0, value.min), splitLine: { lineStyle: { color: colors.border } } },
      { type: 'value', gridIndex: 1, splitNumber: 2, name: '入仓 / 需求（吨）', nameTextStyle: label, axisLabel: label, splitLine: { lineStyle: { color: colors.border } } },
    ],
    dataZoom: [
      { type: 'inside', xAxisIndex: [0, 1], filterMode: 'none', zoomOnMouseWheel: 'ctrl', moveOnMouseWheel: false },
      { type: 'slider', xAxisIndex: [0, 1], filterMode: 'none', bottom: 6, height: 22, brushSelect: false, borderColor: colors.border, backgroundColor: colors.surface, fillerColor: colors.border, dataBackground: { lineStyle: { color: colors.border }, areaStyle: { color: colors.border } }, selectedDataBackground: { lineStyle: { color: colors.accent }, areaStyle: { color: colors.accent, opacity: 0.12 } }, handleStyle: { color: colors.surface, borderColor: colors.accent }, textStyle: label, showDetail: false },
    ],
    visualMap: { show: false, type: 'piecewise', seriesIndex: 0, dimension: 1, min: colorMin, max: colorMax, pieces: [{ min: colorMin, lt: 0, color: colors.danger }, { gte: 0, max: colorMax, color: colors.accent }] },
    series: [
      {
        id: 'inventory-balance', name: '日末余量', type: 'line', xAxisIndex: 0, yAxisIndex: 0,
        data: warehouse.points.map((point) => point.balanceQtyTon),
        step: 'end', connectNulls: false, showSymbol: false, symbolSize: 7,
        lineStyle: { width: 2.5 }, itemStyle: { color: colors.accent },
        markLine: { silent: true, symbol: 'none', animation: false, data: [
          { yAxis: 0, label: { show: false }, lineStyle: { color: colors.danger, type: 'dashed', opacity: 0.6 } },
          { xAxis: selectedDate, label: { formatter: selectedDate.slice(5), color: colors.text }, lineStyle: { color: colors.text, type: 'dashed' } },
        ] },
      },
      { id: 'inventory-inbound', name: '预计入仓', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, barMaxWidth: 14, stack: 'movement', itemStyle: { color: colors.accent }, data: warehouse.points.map((point) => point.isInventoryBaseline ? null : point.inboundQtyTon) },
      { id: 'inventory-orders', name: '订单需求', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, barMaxWidth: 14, stack: 'movement', itemStyle: { color: colors.danger }, data: warehouse.points.map((point) => point.isInventoryBaseline ? null : -point.orderQtyTon) },
      { id: 'inventory-plans', name: '计划需求', type: 'bar', xAxisIndex: 1, yAxisIndex: 1, barMaxWidth: 14, stack: 'movement', itemStyle: { color: colors.warning }, data: warehouse.points.map((point) => point.isInventoryBaseline ? null : -point.planQtyTon) },
    ],
  }
}
