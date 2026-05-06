import { useMemo, useState } from 'react'
import { Pin, PinOff } from 'lucide-react'
import { SnapshotDiffResponse, SnapshotDiffRow, SnapshotRow } from '../../types'
import { requestJson } from '../../api/client'
import { useApi } from '../../hooks/useApi'
import { Page, Panel, DataTable } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'

const emptySnapshots: { rows: SnapshotRow[] } = { rows: [] }
const emptyDiff: SnapshotDiffResponse = {
  baseline: { id: '', createdAt: '' },
  target: { id: '', createdAt: '' },
  from: { id: '', calculationRunId: '', createdAt: '', pinned: false, summaryJson: {} },
  to: { id: '', calculationRunId: '', createdAt: '', pinned: false, summaryJson: {} },
  categories: {
    totalsDelta: { coveragePercent: 0, shortageQtyTon: '0.000', openAlerts: 0 },
    improved: [],
    worsened: [],
    newRisks: [],
    resolved: [],
  },
}

function snapshotLabel(row: SnapshotRow) {
  return row.id ? `${String(row.createdAt).slice(0, 16).replace('T', ' ')} / ${row.calculationRunId}` : '自动选择'
}

function DiffTable({ rows }: { rows: SnapshotDiffRow[] }) {
  return (
    <DataTable rows={rows as unknown as Record<string, unknown>[]} columns={[
      { key: 'target', title: '对象', render: (row) => `${String(row.customerName ?? '-')} / ${String(row.productName ?? '-')}` },
      { key: 'week', title: '周', render: (row) => row.weekStart ? `${String(row.weekStart)} 至 ${String(row.weekEnd)}` : '-' },
      { key: 'coverage', title: '覆盖率', render: (row) => `${Number(row.fromCoveragePercent).toFixed(1)}% -> ${Number(row.toCoveragePercent).toFixed(1)}%` },
      { key: 'shortage', title: '缺口', render: (row) => `${String(row.fromShortageQtyTon)} -> ${String(row.toShortageQtyTon)} 吨` },
    ]} />
  )
}

export function SnapshotDiffPage() {
  const [fromId, setFromId] = useState('')
  const [toId, setToId] = useState('')
  const query = fromId && toId ? `?baseline=${fromId}&target=${toId}` : ''
  const snapshots = useApi<{ rows: SnapshotRow[] }>('/api/snapshots', emptySnapshots)
  const diff = useApi<SnapshotDiffResponse>(`/api/snapshots/diff${query}`, emptyDiff)
  const selectedPair = useMemo(() => ({
    from: fromId || diff.data.from.id,
    to: toId || diff.data.to.id,
  }), [diff.data.from.id, diff.data.to.id, fromId, toId])

  async function togglePin(row: SnapshotRow) {
    await requestJson(`/api/snapshots/${row.id}/${row.pinned ? 'unpin' : 'pin'}`, { method: 'POST', body: JSON.stringify({}) })
    await snapshots.reload()
    await diff.reload()
  }

  return (
    <Page
      eyebrow="SNAPSHOT"
      title="计划快照对比"
      action={(
        <div className="page-actions">
          <select className="header-select" value={selectedPair.from} onChange={(event) => setFromId(event.target.value)}>
            <option value="">自动基准</option>
            {snapshots.data.rows.map((row) => <option key={row.id} value={row.id}>{snapshotLabel(row)}</option>)}
          </select>
          <select className="header-select" value={selectedPair.to} onChange={(event) => setToId(event.target.value)}>
            <option value="">自动目标</option>
            {snapshots.data.rows.map((row) => <option key={row.id} value={row.id}>{snapshotLabel(row)}</option>)}
          </select>
        </div>
      )}
    >
      <div className="stack">
        {snapshots.loading || diff.loading ? <Skeleton label="快照加载中" /> : null}
        {snapshots.error ? <ErrorState message={snapshots.error} /> : null}
        {diff.error ? <ErrorState message={diff.error} /> : null}
        {!snapshots.loading && snapshots.data.rows.length === 0 ? <EmptyState title="暂无快照，请先运行两次计算" /> : null}
        <section className="snapshot-summary-grid">
          <div><span>覆盖率变化</span><strong>{diff.data.categories.totalsDelta.coveragePercent >= 0 ? '+' : ''}{diff.data.categories.totalsDelta.coveragePercent}%</strong></div>
          <div><span>缺口变化</span><strong>{diff.data.categories.totalsDelta.shortageQtyTon} 吨</strong></div>
          <div><span>预警变化</span><strong>{diff.data.categories.totalsDelta.openAlerts >= 0 ? '+' : ''}{diff.data.categories.totalsDelta.openAlerts}</strong></div>
        </section>
        <Panel title="快照列表" hint="标记重要后不会被后续清理策略删除">
          <DataTable rows={snapshots.data.rows as unknown as Record<string, unknown>[]} columns={[
            { key: 'created', title: '创建时间', render: (row) => String(row.createdAt).slice(0, 19).replace('T', ' ') },
            { key: 'run', title: '计算批次', render: (row) => String(row.calculationRunId) },
            { key: 'pin', title: '重要', render: (row) => row.pinned ? '已标记' : '-' },
            {
              key: 'action',
              title: '操作',
              render: (row) => (
                <button className="text-action" type="button" onClick={() => void togglePin(row as unknown as SnapshotRow)}>
                  {row.pinned ? <PinOff size={13} /> : <Pin size={13} />}{row.pinned ? '取消标记' : '标记重要'}
                </button>
              ),
            },
          ]} />
        </Panel>
        <Panel title="改善">
          <DiffTable rows={diff.data.categories.improved} />
        </Panel>
        <Panel title="恶化">
          <DiffTable rows={diff.data.categories.worsened} />
        </Panel>
        <div className="grid-2">
          <Panel title="新风险"><DiffTable rows={diff.data.categories.newRisks} /></Panel>
          <Panel title="已消除"><DiffTable rows={diff.data.categories.resolved} /></Panel>
        </div>
      </div>
    </Page>
  )
}
