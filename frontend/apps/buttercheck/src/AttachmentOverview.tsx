import { useMemo, useState } from 'react'
import { SegmentedControl, TextAction } from '@trada/ui/controls'
import { StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn, type TableActiveFilter } from '@trada/ui/table'
import type { Evidence, Material, Task } from './api'
import './attachment-overview.css'
import { attachmentFields } from './attachmentFields'

const kindLabels = { delivery: '送货单', quarantine: '检验检疫证明', coa: 'COA', customs: '报关单', seals: '铅封照片', driver: '司机信息', other: '待匹配资料' }

type OverviewRow = {
  id: string
  material: Material
  code: string
  field: ReturnType<typeof attachmentFields>[number]
}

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

  const overviewRows = useMemo<OverviewRow[]>(
    () => materialGroups.flatMap(({ material, code, rows }) =>
      rows.map((field, rowIndex) => ({
        id: `${material.id}:${rowIndex}`,
        material,
        code,
        field,
      })),
    ),
    [materialGroups],
  )

  const columns = useMemo<DataTableColumn<OverviewRow>[]>(() => [
    {
      key: 'field',
      title: '提供字段',
      width: 'content',
      minWidth: '6.5rem',
      required: true,
      getValue: (item) => item.field.fieldLabel,
      render: (item) => item.field.fieldLabel,
    },
    {
      key: 'value',
      title: '原文',
      width: 'wide-content',
      minWidth: '12rem',
      getValue: (item) => (item.field.value ?? item.field.observation?.raw) || '',
      render: (item) => {
        const row = item.field
        const displayValue = (row.value ?? row.observation?.raw) || '—'
        const evidence = row.observation?.evidence
        const evidenceTone = row.status === '一致'
          ? 'match'
          : row.status === '不一致' || row.status === '处理失败'
            ? 'conflict'
            : row.status === '缺少证据'
              ? 'warning'
              : 'neutral'
        return (
          <div className="butter-attachment-value">
            {evidence && onOpenEvidence ? (
              <TextAction
                disabled={busy}
                onClick={() => onOpenEvidence(evidence, `${item.code}，${row.fieldLabel}`, evidenceTone)}
              >
                {displayValue}
              </TextAction>
            ) : displayValue}
            {row.observation && row.observation.raw !== row.observation.value ? (
              <small>用于比对：{row.observation.value || '未识别'}</small>
            ) : null}
          </div>
        )
      },
    },
    {
      key: 'relations',
      title: '关联资料',
      width: 'content',
      minWidth: '9.5rem',
      getValue: (item) => item.field.relationships.join(' '),
      render: (item) => (
        <div className="butter-attachment-relations">
          {item.field.relationships.length ? item.field.relationships.map((relation) => <span key={relation}>{relation}</span>) : '—'}
        </div>
      ),
    },
    {
      key: 'status',
      title: '核对情况',
      width: 'status',
      minWidth: '7rem',
      filterType: 'enum',
      getValue: (item) => item.field.status,
      render: (item) => (
        <StatusBadge indicator="icon" tone={overviewStatusTone(item.field.status)}>
          {item.field.status}
        </StatusBadge>
      ),
    },
  ], [busy, onOpenEvidence])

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
        onReset={activeFilters.length ? () => setStatusScope('all') : undefined}
      >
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
      <DataTable
        ariaLabel="附件与关联"
        columns={columns}
        emptyAction={activeFilters.length ? <TextAction onClick={() => setStatusScope('all')}>清除筛选</TextAction> : undefined}
        emptyTitle={task.materials.length ? '无匹配的附件记录' : '尚未上传资料'}
        rowGroupPath={(item) => [{
          key: item.material.id,
          label: (
            <span className="butter-attachment-group">
              <strong>{item.code}</strong>
              <TextAction disabled={busy} onClick={() => onOpen(item.material)}>{item.material.name}</TextAction>
              {item.material.error ? (
                <span className="butter-attachment-note">
                  {item.material.error} <TextAction disabled={busy} onClick={() => onRetry(item.material)}>重试</TextAction>
                </span>
              ) : null}
            </span>
          ),
        }]}
        rowKey={(item) => item.id}
        rows={overviewRows}
        stickyFirstColumn={false}
        tableClassName="butter-attachment-table"
        tableId="buttercheck.attachment_overview"
        viewMode="compact"
        viewProtection={{ lockGrouping: true }}
        viewportClassName="butter-attachment-scroll"
        viewportProps={{ role: 'region', 'aria-label': '附件字段与关联关系', tabIndex: 0 }}
      />
    </Panel>
  )
}
