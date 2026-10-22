import { describe, expect, it } from 'vitest'
import { defaultTableColumnWidth as publicDefaultTableColumnWidth } from './TableSystem'
import { buildGroupedEntries, defaultTableColumnWidth, groupedColumns } from './tableSystemModel'
import { formulaForTableCell, shouldExplainTableCell } from './tableSystemPresentation'
import type { RenderedColumn } from './tableSystemTypes'

describe('table system pure model', () => {
  it('retains source row indexes while collapsing an ancestor group', () => {
    const rows = [{ id: '1', warehouse: '甲仓', series: 'A' }, { id: '2', warehouse: '甲仓', series: 'A' }, { id: '3', warehouse: '乙仓', series: 'B' }]
    const entries = buildGroupedEntries(rows, (row) => [
      { key: row.warehouse, label: row.warehouse },
      { key: `${row.warehouse}/${row.series}`, label: row.series },
    ], new Set(['甲仓']))
    expect(entries.map((entry) => entry.type === 'group' ? `group:${entry.group.key}:${entry.collapsed}` : `row:${entry.sourceIndex}`))
      .toEqual(['group:甲仓:true', 'group:乙仓:false', 'group:乙仓/B:false', 'row:2'])
  })

  it('adds only the changed child group for consecutive sibling paths', () => {
    const rows = [{ id: '1', series: 'B' }, { id: '2', series: 'A' }]
    const entries = buildGroupedEntries(rows, (row) => [
      { key: 'warehouse', label: '仓库' },
      { key: `warehouse/${row.series}`, label: row.series },
    ], new Set<string>())
    expect(entries.map((entry) => entry.type === 'group' ? entry.group.key : entry.row.id))
      .toEqual(['warehouse', 'warehouse/B', '1', 'warehouse/A', '2'])
    expect(entries.filter((entry) => entry.type === 'row').map((entry) => entry.sourceIndex)).toEqual([0, 1])
  })

  it('uses semantic widths and clamps explicit pixel widths', () => {
    expect(defaultTableColumnWidth({ width: 'identity' })).toBe(152)
    expect(publicDefaultTableColumnWidth({ width: 'quantity', pixelWidth: 50 })).toBe(72)
    expect(defaultTableColumnWidth({ width: 'quantity', pixelWidth: 50 })).toBe(72)
    expect(defaultTableColumnWidth({ width: 'date', pixelWidth: 1280 })).toBe(1200)
    expect(defaultTableColumnWidth({ width: 'status', pixelWidth: 99.6 })).toBe(100)
  })

  it('preserves contiguous header groups including horizontal spacer boundaries', () => {
    const column = (key: string, groupTitle?: string): RenderedColumn<Record<string, unknown>> => ({
      type: 'column', sourceIndex: 0, pixelWidth: 120,
      column: { key, title: key, width: 'quantity', groupTitle, render: () => key },
    })
    expect(groupedColumns([column('a', '本周'), column('b', '本周'), { type: 'spacer', key: 'window', pixelWidth: 100 }, column('c', '本周')]))
      .toEqual([{ title: '本周', count: 2 }, { title: '', count: 1 }, { title: '本周', count: 1 }])
  })

  it('explains numeric and date cells without treating placeholders as data', () => {
    expect(shouldExplainTableCell('库存数量', ' 12 ')).toBe(true)
    expect(shouldExplainTableCell('客户', '12')).toBe(false)
    expect(shouldExplainTableCell('库存数量', '-')).toBe(false)
    expect(formulaForTableCell('更新日期', '2026-08-20')).toBe('更新日期 = 当前记录日期字段；派生日期由服务端按业务日历和节点耗时计算后返回。')
    expect(formulaForTableCell('库存数量', 12)).toBe('库存数量 = 当前记录数值字段；如为汇总值，则为当前筛选范围内相关记录求和。')
  })
})
