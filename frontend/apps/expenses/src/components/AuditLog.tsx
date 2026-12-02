import { useMemo } from 'react'
import { DataTable, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { AuditEntry } from '../api/client'
import { formatDisplayDate, formatDisplayDateTime } from '../formatDisplayDateTime'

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

export function AuditLog({ entries, onOpenCategory }: { entries: AuditEntry[]; onOpenCategory: (categoryName: string) => void }) {
  const columns = useMemo<DataTableColumn<AuditEntry>[]>(() => [
    {
      key: 'when',
      title: '时间',
      width: 'date',
      filterType: 'date',
      getValue: (entry) => formatDisplayDate(entry.when),
      render: (entry) => formatDisplayDateTime(entry.when),
    },
    {
      key: 'who',
      title: '操作人',
      width: 'identity',
      getValue: (entry) => entry.who.displayName?.trim() || '未记录操作者',
      render: (entry) => entry.who.displayName?.trim() || '未记录操作者',
    },
    {
      key: 'action',
      title: '动作',
      width: 'content',
      filterType: 'enum',
      getValue: (entry) => actionLabel(entry.action),
      render: (entry) => actionLabel(entry.action),
    },
    {
      key: 'category',
      title: '分类或项目',
      width: 'content',
      filterType: 'enum',
      getValue: (entry) => entry.categoryName ?? '',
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
      getValue: (entry) => displaySummary(entry),
      render: (entry) => <TruncatedCell text={displaySummary(entry)}>{displaySummary(entry)}</TruncatedCell>,
    },
  ], [onOpenCategory])

  return <div className="audit-log">
    <DataTable
      columns={columns}
      emptyMessage={entries.length ? '没有符合筛选条件的变更记录。' : '暂无变更记录。'}
      rowKey={(entry) => entry.id}
      rows={entries}
      stickyFirstColumn
      tableId="expenses.audit_log"
      viewMode="compact"
      viewportClassName="table-wrap"
    />
  </div>
}
