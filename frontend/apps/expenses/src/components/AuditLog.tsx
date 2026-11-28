import { useMemo, useState } from 'react'
import { SearchField } from '@trada/ui/form'
import { DataTable, TableFilterDateRange, TableFilterOptions, TableToolbar, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { AuditEntry } from '../api/client'
import { formatDisplayDateTime } from '../formatDisplayDateTime'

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

  const columns = useMemo<DataTableColumn<AuditEntry>[]>(() => [
    {
      key: 'when',
      title: '时间',
      width: 'date',
      filterActive: Boolean(startDate || endDate),
      filterControl: (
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
      ),
      render: (entry) => formatDisplayDateTime(entry.when),
    },
    {
      key: 'who',
      title: '操作人',
      width: 'identity',
      render: (entry) => entry.who.displayName?.trim() || '未记录操作者',
    },
    {
      key: 'action',
      title: '动作',
      width: 'content',
      filterActive: Boolean(action),
      filterControl: (
        <TableFilterOptions
          allLabel="全部动作"
          label="动作"
          options={actions.map((value) => ({ value, label: actionLabel(value) }))}
          sortOptions={false}
          value={action}
          onChange={setAction}
        />
      ),
      render: (entry) => actionLabel(entry.action),
    },
    {
      key: 'category',
      title: '分类或项目',
      width: 'content',
      filterActive: Boolean(category),
      filterControl: (
        <TableFilterOptions
          allLabel="全部分类和项目"
          label="分类或项目"
          options={categories.map((value) => ({ value, label: value }))}
          sortOptions={false}
          value={category}
          onChange={setCategory}
        />
      ),
      render: (entry) => (
        entry.categoryName && NAVIGABLE_CATEGORY_ACTIONS.has(entry.action)
          ? <button className="audit-category-link" type="button" onClick={() => onOpenCategory(entry.categoryName!)}>{entry.categoryName}</button>
          : entry.categoryName ?? '-'
      ),
    },
    {
      key: 'summary',
      title: '摘要',
      width: 'wide-content',
      render: (entry) => <TruncatedCell text={displaySummary(entry)}>{displaySummary(entry)}</TruncatedCell>,
    },
  ], [action, actions, categories, category, endDate, onOpenCategory, startDate])

  return <div className="audit-log">
    <TableToolbar
      label="筛选变更记录"
      summary={`当前 ${filtered.length} 条`}
      onReset={hasFilters ? () => { setQuery(''); setAction(''); setCategory(''); setStartDate(''); setEndDate('') } : undefined}
    >
      <SearchField ariaLabel="搜索变更记录" clearable placeholder="操作人、分类、项目或摘要" size="compact" value={query} onValueChange={setQuery} />
    </TableToolbar>
    <DataTable
      columns={columns}
      emptyMessage={entries.length ? '没有符合筛选条件的变更记录。' : '暂无变更记录。'}
      rowKey={(entry) => entry.id}
      rows={filtered}
      stickyFirstColumn
      viewportClassName="table-wrap"
    />
  </div>
}
