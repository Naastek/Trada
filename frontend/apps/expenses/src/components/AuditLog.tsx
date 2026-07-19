import { useMemo, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'
import type { AuditEntry } from '../api/client'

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

function formatTime(value: string) {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'medium', hour12: false }).format(date)
}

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
      return [displaySummary(entry), entry.categoryName ?? '', entry.who.displayName, entry.who.authUserId, actionLabel(entry.action)].some((value) => value.toLowerCase().includes(normalizedQuery))
    })
  }, [action, category, endDate, entries, query, startDate])

  return <div className="audit-log">
    <div className="audit-filters">
      <label><span>搜索</span><input aria-label="搜索变更记录" placeholder="操作人、分类、项目或摘要" value={query} onChange={(event) => setQuery(event.target.value)} /></label>
      <label><span>动作</span><select aria-label="筛选动作" value={action} onChange={(event) => setAction(event.target.value)}><option value="">全部动作</option>{actions.map((value) => <option key={value} value={value}>{actionLabel(value)}</option>)}</select></label>
      <label><span>分类或项目</span><select aria-label="筛选分类或项目" value={category} onChange={(event) => setCategory(event.target.value)}><option value="">全部分类和项目</option>{categories.map((value) => <option key={value} value={value}>{value}</option>)}</select></label>
      <label><span>开始日期</span><input aria-label="筛选开始日期" type="date" value={startDate} onChange={(event) => setStartDate(event.target.value)} /></label>
      <label><span>结束日期</span><input aria-label="筛选结束日期" type="date" value={endDate} onChange={(event) => setEndDate(event.target.value)} /></label>
      {(query || action || category || startDate || endDate) ? <Button onClick={() => { setQuery(''); setAction(''); setCategory(''); setStartDate(''); setEndDate('') }}>清除筛选</Button> : null}
    </div>
    {filtered.length ? <div className="table-wrap table-viewport"><table><thead><tr><th>时间</th><th>操作人</th><th>动作</th><th>分类或项目</th><th>摘要</th></tr></thead><tbody>{filtered.map((entry) => <tr key={entry.id}><td>{formatTime(entry.when)}</td><td>{entry.who.displayName || entry.who.authUserId}</td><td>{actionLabel(entry.action)}</td><td>{entry.categoryName && NAVIGABLE_CATEGORY_ACTIONS.has(entry.action) ? <button className="audit-category-link" type="button" onClick={() => onOpenCategory(entry.categoryName!)}>{entry.categoryName}</button> : entry.categoryName ?? '-'}</td><td title={displaySummary(entry)}>{displaySummary(entry)}</td></tr>)}</tbody></table></div> : <EmptyState message={entries.length ? '没有符合筛选条件的变更记录。' : '暂无变更记录。'} />}
  </div>
}
