import type { DataTableColumnWidth } from '@trada/ui/table'
import type { DataTableColumn, DataTableProps, DataTableRowGroupSegment, RenderedBodyEntry, RenderedColumn } from './tableSystemTypes'

export const semanticColumnWidths: Record<DataTableColumnWidth, number> = {
  identity: 152,
  status: 88,
  'compact-control': 72,
  date: 152,
  quantity: 120,
  amount: 136,
  actions: 160,
  'wide-actions': 224,
  content: 128,
  'wide-content': 224,
}

export const minResizableColumnWidth = 72
export const maxResizableColumnWidth = 1200

export function clampColumnWidth(value: number) {
  return Math.min(maxResizableColumnWidth, Math.max(minResizableColumnWidth, Math.round(value)))
}

export function defaultTableColumnWidth(column: Pick<DataTableColumn, 'width' | 'pixelWidth'>) {
  return clampColumnWidth(column.pixelWidth ?? semanticColumnWidths[column.width])
}

export function buildGroupedEntries<Row extends Record<string, unknown>>(
  rows: readonly Row[],
  rowGroupPath: DataTableProps<Row>['rowGroupPath'],
  collapsedGroupKeys: ReadonlySet<string>,
): RenderedBodyEntry<Row>[] {
  if (!rowGroupPath) return rows.map((row, sourceIndex) => ({ type: 'row', row, sourceIndex }))

  const entries: RenderedBodyEntry<Row>[] = []
  let previousPath: readonly DataTableRowGroupSegment[] = []
  for (let sourceIndex = 0; sourceIndex < rows.length; sourceIndex += 1) {
    const row = rows[sourceIndex]
    const path = rowGroupPath(row)
    let firstDifferentIndex = path.findIndex((segment, index) => previousPath[index]?.key !== segment.key)
    if (firstDifferentIndex < 0) firstDifferentIndex = previousPath.length === path.length ? path.length : previousPath.length

    let hiddenByCollapsedAncestor = false
    for (let index = 0; index < path.length; index += 1) {
      const segment = path[index]
      const collapsed = collapsedGroupKeys.has(segment.key)
      if (index >= firstDifferentIndex && !hiddenByCollapsedAncestor) {
        entries.push({ type: 'group', group: segment, depth: index, collapsed })
      }
      hiddenByCollapsedAncestor ||= collapsed
    }
    if (!hiddenByCollapsedAncestor) entries.push({ type: 'row', row, sourceIndex })
    previousPath = path
  }
  return entries
}

export function groupedColumns<Row extends Record<string, unknown>>(columns: readonly RenderedColumn<Row>[]) {
  const groups: Array<{ title: string; count: number }> = []
  for (const entry of columns) {
    const title = entry.type === 'column' ? entry.column.groupTitle ?? '' : ''
    const previous = groups.at(-1)
    if (previous && previous.title === title) previous.count += 1
    else groups.push({ title, count: 1 })
  }
  return groups
}
