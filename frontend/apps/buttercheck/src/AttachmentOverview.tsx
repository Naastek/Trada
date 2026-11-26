import { useMemo, useState } from 'react'
import { SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec, type TableActiveFilter } from '@trada/ui/table'
import type { Evidence, Material, Task } from './api'
import './attachment-overview.css'
import { attachmentFields } from './attachmentFields'

const kindLabels = { delivery: '送货单', quarantine: '检验检疫证明', coa: 'COA', customs: '报关单', seals: '铅封照片', driver: '司机信息', other: '待匹配资料' }
const OVERVIEW_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'material', width: 'identity', minWidth: '11rem' },
  { key: 'field', width: 'content', minWidth: '6.5rem' },
  { key: 'value', width: 'wide-content', minWidth: '12rem' },
  { key: 'relations', width: 'content', minWidth: '9.5rem' },
  { key: 'status', width: 'status', minWidth: '7rem' },
]

function overviewStatusTone(status: string): StatusBadgeTone {
  if (status === '一致') return 'ok'
  if (status === '不一致' || status === '处理失败') return 'danger'
  if (status === '缺少证据') return 'warning'
  return 'neutral'
}

function isAbnormalOverviewStatus(status: string): boolean {
  return status !== '一致' && status !== '不参与核对' && status !== '已被替换'
}

type Props = {
  task: Task
  busy: boolean
  onOpen: (material: Material) => void
  onRetry: (material: Material) => void
  onOpenEvidence?: (evidence: Evidence, label: string, tone?: 'neutral' | 'match' | 'warning' | 'conflict') => void
}

export default function AttachmentOverview({ task, busy, onOpen, onRetry, onOpenEvidence }: Props) {
  const [query, setQuery] = useState('')
  const [statusScope, setStatusScope] = useState<'all' | 'abnormal'>('all')

  const materialGroups = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    return task.materials.map((material, index) => {
      const code = `A${String(index + 1).padStart(2, '0')}，${kindLabels[material.kind]}`
      const allRows = attachmentFields(task, material)
      const rows = allRows.filter((row) => {
        if (statusScope === 'abnormal' && !isAbnormalOverviewStatus(row.status)) return false
        if (!normalizedQuery) return true
        const haystack = [
          code,
          material.name,
          row.fieldLabel,
          row.value ?? '',
          row.observation?.raw ?? '',
          row.status,
          ...row.relationships,
        ].join(' ').toLowerCase()
        return haystack.includes(normalizedQuery)
      })
      return { material, code, rows }
    }).filter((group) => group.rows.length > 0)
  }, [query, statusScope, task])

  const totalRowCount = useMemo(
    () => task.materials.reduce((sum, material) => sum + attachmentFields(task, material).length, 0),
    [task],
  )
  const visibleRowCount = useMemo(
    () => materialGroups.reduce((sum, group) => sum + group.rows.length, 0),
    [materialGroups],
  )

  const activeFilters: TableActiveFilter[] = []
  if (query.trim()) {
    activeFilters.push({
      key: 'query',
      label: '关键词',
      value: query.trim(),
      onRemove: () => setQuery(''),
    })
  }
  if (statusScope === 'abnormal') {
    activeFilters.push({
      key: 'scope',
      label: '核对情况',
      value: '仅看异常',
      onRemove: () => setStatusScope('all'),
    })
  }

  return (
    <Panel title="附件与关联" hint={`${task.materials.length} 份资料`}>
      <TableToolbar
        activeFilters={activeFilters}
        label="筛选附件与关联"
        summary={`显示 ${visibleRowCount} / ${totalRowCount} 条`}
        onReset={activeFilters.length ? () => { setQuery(''); setStatusScope('all') } : undefined}
      >
        <SearchField
          ariaLabel="搜索附件或字段"
          clearable
          placeholder="搜索资料名、字段或原值"
          value={query}
          onValueChange={setQuery}
        />
        <SegmentedControl
          ariaLabel="附件核对状态筛选"
          mode="group"
          options={[
            { value: 'all', label: '全部' },
            { value: 'abnormal', label: '仅看异常' },
          ]}
          value={statusScope}
          onChange={setStatusScope}
        />
      </TableToolbar>
      <ScrollArea
        className="trada-table-scroll-area butter-attachment-scroll-scroll-area"
        viewportClassName="butter-attachment-scroll table-viewport"
        viewportProps={{ role: 'region', 'aria-label': '附件字段与关联关系', tabIndex: 0 }}
      >
        <table className="trada-data-table butter-attachment-table" aria-label="附件与关联">
          <DataTableColumnGroup columns={OVERVIEW_COLUMNS} />
          <thead>
            <tr>
              <th scope="col" className="trada-data-table__cell--frozen trada-data-table__cell--frozen-edge">资料</th>
              <th scope="col">提供字段</th>
              <th scope="col">原文</th>
              <th scope="col">关联资料</th>
              <th scope="col">核对情况</th>
            </tr>
          </thead>
          <tbody>
            {materialGroups.length ? materialGroups.map(({ material, code, rows }) => (
              rows.map((row, rowIndex) => {
                const displayValue = (row.value ?? row.observation?.raw) || '—'
                const evidence = row.observation?.evidence
                const tone = overviewStatusTone(row.status)
                const evidenceTone = row.status === '一致'
                  ? 'match'
                  : row.status === '不一致' || row.status === '处理失败'
                    ? 'conflict'
                    : row.status === '缺少证据'
                      ? 'warning'
                      : 'neutral'
                return (
                  <tr key={`${material.id}:${rowIndex}`}>
                    {rowIndex === 0 ? (
                      <th
                        scope="rowgroup"
                        rowSpan={rows.length}
                        className="trada-data-table__cell--frozen trada-data-table__cell--frozen-edge"
                      >
                        <strong>{code}</strong>
                        <TextAction disabled={busy} onClick={() => onOpen(material)}>{material.name}</TextAction>
                        {material.error ? (
                          <span className="butter-attachment-note">
                            {material.error} <TextAction disabled={busy} onClick={() => onRetry(material)}>重试</TextAction>
                          </span>
                        ) : null}
                      </th>
                    ) : null}
                    <td className="butter-attachment-field">{row.fieldLabel}</td>
                    <td className="butter-attachment-value">
                      {evidence && onOpenEvidence ? (
                        <button
                          className="butter-attachment-value__trigger"
                          disabled={busy}
                          type="button"
                          onClick={() => onOpenEvidence(evidence, `${code}，${row.fieldLabel}`, evidenceTone)}
                        >
                          {displayValue}
                        </button>
                      ) : displayValue}
                      {row.observation && row.observation.raw !== row.observation.value ? (
                        <small>用于比对：{row.observation.value || '未识别'}</small>
                      ) : null}
                    </td>
                    <td className="butter-attachment-relations">
                      {row.relationships.length ? row.relationships.map((relation) => <span key={relation}>{relation}</span>) : '—'}
                    </td>
                    <td className="butter-attachment-status">
                      <StatusBadge indicator={tone === 'neutral' ? 'dot' : 'icon'} tone={tone}>
                        {row.status}
                      </StatusBadge>
                    </td>
                  </tr>
                )
              })
            )) : (
              <TableEmptyState
                colSpan={5}
                title={task.materials.length ? '无匹配的附件记录' : '尚未上传资料'}
                action={activeFilters.length ? <TextAction onClick={() => { setQuery(''); setStatusScope('all') }}>清空筛选</TextAction> : undefined}
              />
            )}
          </tbody>
        </table>
      </ScrollArea>
    </Panel>
  )
}
