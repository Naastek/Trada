import { useMemo, useState } from 'react'
import { CoverageMatrixResponse } from '../../types'
import { todayLocalDate } from '../../utils/format'
import { useApi } from '../../hooks/useApi'
import { requestJson } from '../../api/client'
import { Page, Panel, DataTable } from '../../components/Primitives'
import { StatusCell } from '../../components/StatusCell'
import { LensSwitch, type CoverageLens } from '../../components/LensSwitch'
import { DrillDrawer } from '../../components/DrillDrawer'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'

const emptyMatrix: CoverageMatrixResponse = { lens: 'customer_product', weeks: [], rows: [] }

type DrillPayload = {
  group: Record<string, unknown>
  demands?: unknown[]
  allocations?: unknown[]
  shortages?: unknown[]
  quotas?: unknown[]
  alerts?: unknown[]
}

function sourceLabel(value: unknown) {
  if (value === 'customer_plan') return '客户计划'
  if (value === 'actual_pickup') return '历史提货'
  if (value === 'rough_midterm' || value === 'detailed_nearterm') return '历史计划'
  return String(value ?? '-')
}

function matrixLabelText(label: CoverageMatrixResponse['rows'][number]['label']) {
  return label.secondary ? `${label.primary} / ${label.secondary}` : label.primary
}

function queryForCell(lens: CoverageLens, rowKey: string, meta: Record<string, unknown>, cell: { weekStart: string; weekEnd: string; isoYear?: number; isoWeek?: number }) {
  const params = new URLSearchParams({ lens, rowKey })
  if (cell.isoYear && cell.isoWeek) {
    params.set('isoYear', String(cell.isoYear))
    params.set('isoWeek', String(cell.isoWeek))
  } else {
    params.set('weekStart', cell.weekStart)
    params.set('weekEnd', cell.weekEnd)
  }
  for (const key of ['customerId', 'productId', 'warehouseId', 'dcId']) {
    const value = meta[key]
    if (typeof value === 'string' && value) params.set(key, value)
  }
  return `/api/coverage/cell?${params}`
}

export function WeeklyMatrixPage() {
  const [lens, setLens] = useState<CoverageLens>('customer_product')
  const [from, setFrom] = useState(todayLocalDate())
  const [weeks, setWeeks] = useState(8)
  const [drawerTitle, setDrawerTitle] = useState('')
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillError, setDrillError] = useState('')
  const url = useMemo(() => `/api/coverage/matrix?lens=${lens}&from=${from}&weeks=${weeks}`, [lens, from, weeks])
  const { data, loading, error } = useApi<CoverageMatrixResponse>(url, emptyMatrix)

  async function openCell(rowKey: string, rowLabel: string, meta: Record<string, unknown>, cell: { weekStart: string; weekEnd: string; isoYear?: number; isoWeek?: number }) {
    setDrawerTitle(`${rowLabel} / ${cell.weekStart} 至 ${cell.weekEnd}`)
    setDrill(null)
    setDrillError('')
    try {
      setDrill(await requestJson<DrillPayload>(queryForCell(lens, rowKey, meta, cell)))
    } catch (error) {
      setDrillError(error instanceof Error ? error.message : '明细加载失败')
    }
  }

  return (
    <Page
      eyebrow="MATRIX"
      title="周度覆盖矩阵"
      action={(
        <div className="page-actions">
          <input className="header-select" type="date" value={from} onChange={(event) => setFrom(event.target.value)} />
          <select className="header-select" value={weeks} onChange={(event) => setWeeks(Number(event.target.value))}>
            {[4, 8, 12, 16, 26].map((value) => <option key={value} value={value}>{value} 周</option>)}
          </select>
        </div>
      )}
    >
      <div className="stack">
        <div className="workbench-toolbar">
          <LensSwitch value={lens} onChange={setLens} />
          <span className="muted">点击任意单元格查看需求、库存分配、船期和预警链路</span>
        </div>
        {loading ? <Skeleton label="周度矩阵加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && (data.rows ?? []).length === 0 ? <EmptyState title="暂无矩阵数据，请先运行计算" /> : null}
        {!loading && !error && (data.rows ?? []).length > 0 ? (
          <div className="matrix-scroll">
            <table className="coverage-matrix">
              <thead>
                <tr>
                  <th>对象</th>
                  {(data.weeks ?? []).map((week) => <th key={week.from}>{week.label}</th>)}
                </tr>
              </thead>
              <tbody>
                {(data.rows ?? []).slice(0, 40).map((row) => (
                  <tr key={row.key}>
                    <th>{matrixLabelText(row.label)}</th>
                    {row.cells.map((cell) => (
                      <td key={`${row.key}-${cell.weekStart}`}>
                        <StatusCell
                          percent={Number(cell.coveragePercent)}
                          shortageQtyTon={cell.shortageQtyTon}
                          onClick={() => void openCell(row.key, matrixLabelText(row.label), row.meta, cell)}
                        />
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
      <DrillDrawer open={Boolean(drawerTitle)} title={drawerTitle || '矩阵明细'} onClose={() => {
        setDrawerTitle('')
        setDrill(null)
        setDrillError('')
      }}>
        {drillError ? <ErrorState message={drillError} /> : null}
        {drill ? (
          <div className="stack">
            <Panel title="需求链路" hint={`${drill.demands?.length ?? 0} 条`}>
              <DataTable rows={(drill.demands ?? []) as Record<string, unknown>[]} columns={[
                { key: 'date', title: '日期', render: (row) => String(row.demand_date ?? '-') },
                { key: 'tier', title: '来源', render: (row) => sourceLabel(row.source_tier) },
                { key: 'qty', title: '吨数', render: (row) => String(row.quantity_ton ?? '-') },
              ]} />
            </Panel>
            <Panel title="分配链路" hint={`${drill.allocations?.length ?? 0} 条`}>
              <DataTable rows={(drill.allocations ?? []) as Record<string, unknown>[]} columns={[
                { key: 'source', title: '来源', render: (row) => String(row.source_type ?? '-') },
                { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                { key: 'qty', title: '吨数', render: (row) => String(row.allocated_qty_ton ?? '-') },
              ]} />
            </Panel>
            <Panel title="仓库额度 / 缺口 / 预警">
              <DataTable rows={[...(drill.quotas ?? []), ...(drill.shortages ?? []), ...(drill.alerts ?? [])] as Record<string, unknown>[]} columns={[
                { key: 'type', title: '类型', render: (row) => String(row.alert_type ? '预警' : row.shortage_qty_ton ? '缺口' : '额度') },
                { key: 'reason', title: '说明', render: (row) => String(row.reason ?? row.suggested_action ?? row.status ?? '-') },
                { key: 'qty', title: '吨数', render: (row) => String(row.shortage_qty_ton ?? row.affected_qty_ton ?? row.required_qty_ton ?? '-') },
              ]} />
            </Panel>
          </div>
        ) : !drillError ? <Skeleton label="明细加载中" /> : null}
      </DrillDrawer>
    </Page>
  )
}
