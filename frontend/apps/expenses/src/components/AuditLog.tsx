import { ScrollArea } from '@trada/ui/scrollArea'
import { useMemo, useState } from 'react'
import { SearchField } from '@trada/ui/form'
import { DataTableColumnGroup, TableEmptyState, TableFilterDateRange, TableFilterHeader, TableFilterOptions, TableToolbar, TruncatedCell, type DataTableColumnSpec } from '@trada/ui/table'
import type { AuditEntry } from '../api/client'
import { formatDisplayDateTime } from '../formatDisplayDateTime'

const AUDIT_COLUMNS = [
  { key: 'when', width: 'date' },
  { key: 'who', width: 'identity' },
  { key: 'action', width: 'content' },
  { key: 'category', width: 'content' },
  { key: 'summary', width: 'wide-content' },
] satisfies readonly DataTableColumnSpec[]

const ACTION_LABELS: Record<string, string> = {
  category_saved: '保存分类',
  category_deleted: '删除分类',
  category_override_reset: '更新规则分类',
  item_type_saved: '保存开票项目',
  item_type_moved: '调整开票项目分类',
  item_type_deleted: '删除开票项目',
  item_type_override_reset: '更新开票项目',
  custom_rules_imported: '导入规则备份',
  rules_backup_imported: '导入规则备份',
  pending_items_reclassified: '重新分类待处理项目',
  pdf_export_settings_updated: '更新 PDF 导出设置',
}
const NAVIGABLE_CATEGORY_ACTIONS = new Set(['category_saved', 'category_override_reset'])

function actionLabel(action: string) {
  return ACTION_LABELS[action] ?? action.replaceAll('_', ' ')
}

function displaySummary(entry: AuditEntry) {
  if (entry.action === 'category_override_reset') return `更新规则分类：${entry.categoryName ?? '-'}`
  if (entry.action === 'item_type_override_reset') return `更新开票项目：${entry.categoryName ?? '-'}`
  if (entry.action === 'custom_rules_imported') return '导入规则备份'
  return entry.summary
}

function localDateKey(value: string) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return value.slice(0, 10)
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

export function AuditLog({ entries, onOpenCategory }: { entries: AuditEntry[]; onOpenCategory: (categoryName: string) => void }) {
  const [query, setQuery] = useState('')
  const [action, setAction] = useState('')
  const [category, setCategory] = useState('')
  const [startDate, setStartDate] = useState('')
  const [endDate, setEndDate] = useState('')
  const actions = useMemo(() => [...new Set(entries.map((entry) => entry.action))], [entries])
  const categories = useMemo(() => [...new Set(entries.map((entry) => entry.categoryName).filter((value): value is string => Boolean(value)))], [entries])
  const filtered = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return entries.filter((entry) => {
      if (action && entry.action !== action) return false
      if (category && entry.categoryName !== category) return false
      const entryDate = localDateKey(entry.when)
      if (startDate && entryDate < startDate) return false
      if (endDate && entryDate > endDate) return false
      if (!normalizedQuery) return true
      return [displaySummary(entry), entry.categoryName ?? '', entry.who.displayName ?? '', actionLabel(entry.action)].some((value) => value.toLowerCase().includes(normalizedQuery))
    })
  }, [action, category, endDate, entries, query, startDate])

  const hasFilters = Boolean(query || action || category || startDate || endDate)

  return <div className="audit-log">
    <TableToolbar
      label="筛选变更记录"
      summary={`当前 ${filtered.length} 条`}
      onReset={hasFilters ? () => { setQuery(''); setAction(''); setCategory(''); setStartDate(''); setEndDate('') } : undefined}
    >
      <SearchField ariaLabel="搜索变更记录" clearable placeholder="操作人、分类、项目或摘要" size="compact" value={query} onValueChange={setQuery} />
    </TableToolbar>
    <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" >
      <table className="trada-data-table">
        <DataTableColumnGroup columns={AUDIT_COLUMNS} stickyFirstColumn />
        <thead>
          <tr>
            <th>
              <TableFilterHeader
                active={Boolean(startDate || endDate)}
                filter={
                  <TableFilterDateRange
                    fromLabel="开始日期"
                    toLabel="结束日期"
                    value={{ from: startDate, to: endDate }}
                    onChange={(next) => {
                      setStartDate(next?.from ?? '')
                      setEndDate(next?.to ?? '')
                    }}
                    onClear={() => {
                      setStartDate('')
                      setEndDate('')
                    }}
                  />
                }
                label="时间"
              />
            </th>
            <th>操作人</th>
            <th>
              <TableFilterHeader
                active={Boolean(action)}
                filter={
                  <TableFilterOptions
                    allLabel="全部动作"
                    label="动作"
                    options={actions.map((value) => ({ value, label: actionLabel(value) }))}
                    sortOptions={false}
                    value={action}
                    onChange={setAction}
                  />
                }
                label="动作"
              />
            </th>
            <th>
              <TableFilterHeader
                active={Boolean(category)}
                filter={
                  <TableFilterOptions
                    allLabel="全部分类和项目"
                    label="分类或项目"
                    options={categories.map((value) => ({ value, label: value }))}
                    sortOptions={false}
                    value={category}
                    onChange={setCategory}
                  />
                }
                label="分类或项目"
              />
            </th>
            <th>摘要</th>
          </tr>
        </thead>
        <tbody>
          {filtered.length ? filtered.map((entry) => (
            <tr key={entry.id}>
              <td>{formatDisplayDateTime(entry.when)}</td>
              <td>{entry.who.displayName?.trim() || '未记录操作者'}</td>
              <td>{actionLabel(entry.action)}</td>
              <td>{entry.categoryName && NAVIGABLE_CATEGORY_ACTIONS.has(entry.action) ? <button className="audit-category-link" type="button" onClick={() => onOpenCategory(entry.categoryName!)}>{entry.categoryName}</button> : entry.categoryName ?? '-'}</td>
              <td><TruncatedCell text={displaySummary(entry)}>{displaySummary(entry)}</TruncatedCell></td>
            </tr>
          )) : (
            <TableEmptyState colSpan={5} message={entries.length ? '没有符合筛选条件的变更记录。' : '暂无变更记录。'} />
          )}
        </tbody>
      </table>
    </ScrollArea>
  </div>
}
