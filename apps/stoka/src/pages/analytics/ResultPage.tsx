import { useEffect, useMemo, useState } from 'react'
import { BarChart3, RefreshCw } from 'lucide-react'
import { requestErrorMessage, requestJson } from '../../api/client'
import { DataTable, Field, Page, Panel, SelectField, StatGrid } from '../../components/Primitives'
import { EmptyState, ErrorState, Skeleton } from '../../components/states'
import { useApi } from '../../hooks/useApi'
import { AppData } from '../../types'
import { activeCustomers, activeProducts, cleanDcDisplay, customerDcs, customerName, customerProducts, n, ton } from '../../utils/format'
import type { CoverageContext } from '../workbench/CoverageBoardPage'

type ShortageWorklistRow = CoverageContext & {
  id: string
  demandId: string
  customerName: string
  dcName: string
  productName: string
  demandDate: string
  requiredQtyTon: string
  allocatedQtyTon: string
  shortageQtyTon: string
  riskLevel: string
  reason: string
  suggestedAction: string
  status: string
  rowKey: string
}

type ShortageWorklistResponse = {
  rows: ShortageWorklistRow[]
}

type DrillPayload = {
  allocations: Record<string, unknown>[]
  alerts: Record<string, unknown>[]
  replenishmentRequirements: Record<string, unknown>[]
}

type ShortageFilters = {
  from?: string
  to?: string
  customerId?: string
  dcId?: string
  productId?: string
}

const emptyWorklist: ShortageWorklistResponse = { rows: [] }

function queryString(filters: ShortageFilters) {
  const params = new URLSearchParams()
  if (filters.from) params.set('from', filters.from)
  if (filters.to) params.set('to', filters.to)
  if (filters.customerId) params.set('customerId', filters.customerId)
  if (filters.dcId) params.set('dcId', filters.dcId)
  if (filters.productId) params.set('productId', filters.productId)
  const text = params.toString()
  return text ? `?${text}` : ''
}

function filtersFromContext(context: CoverageContext): ShortageFilters {
  return {
    from: context.from ?? '',
    to: context.to ?? '',
    customerId: context.customerId ?? '',
    dcId: context.dcId ?? '',
    productId: context.productId ?? '',
  }
}

export function ResultPage({
  data,
  onRecalculate,
  busy,
  initialContext,
  onOpenTrend,
}: {
  data: AppData
  onRecalculate: () => Promise<void>
  busy: boolean
  initialContext: CoverageContext
  onOpenTrend: (context: CoverageContext) => void
}) {
  const [filters, setFilters] = useState<ShortageFilters>(() => filtersFromContext(initialContext))
  const [selected, setSelected] = useState<ShortageWorklistRow | null>(null)
  const [drill, setDrill] = useState<DrillPayload | null>(null)
  const [drillLoading, setDrillLoading] = useState(false)
  const [drillError, setDrillError] = useState('')
  const { data: worklist, loading, error, reload } = useApi<ShortageWorklistResponse>(
    `/api/shortage-worklist${queryString(filters)}`,
    emptyWorklist,
  )
  const customerOptions = activeCustomers(data)
  const filteredDcs = filters.customerId ? customerDcs(data, filters.customerId) : data.dcs.filter((row) => row.status === 'active')
  const filteredProducts = filters.customerId ? customerProducts(data, filters.customerId) : activeProducts(data)
  const totals = useMemo(() => worklist.rows.reduce((summary, row) => ({
    required: summary.required + n(row.requiredQtyTon),
    allocated: summary.allocated + n(row.allocatedQtyTon),
    shortage: summary.shortage + n(row.shortageQtyTon),
    p0: summary.p0 + (row.riskLevel === 'P0' ? 1 : 0),
  }), { required: 0, allocated: 0, shortage: 0, p0: 0 }), [worklist.rows])

  useEffect(() => {
    setFilters(filtersFromContext(initialContext))
  }, [initialContext])

  async function recalculate() {
    await onRecalculate()
    await reload()
  }

  async function openRow(row: ShortageWorklistRow) {
    setSelected(row)
    setDrill(null)
    setDrillError('')
    setDrillLoading(true)
    const params = new URLSearchParams({
      lens: 'customer_product',
      rowKey: row.rowKey,
      periodKey: filters.from || filters.to ? 'custom' : (initialContext.periodKey ?? 'this_week'),
      from: filters.from || row.demandDate,
      to: filters.to || row.demandDate,
    })
    try {
      setDrill(await requestJson<DrillPayload>(`/api/coverage/drill?${params}`))
    } catch (nextError) {
      setDrillError(requestErrorMessage(nextError, '缺口解释加载失败'))
    } finally {
      setDrillLoading(false)
    }
  }

  return (
    <Page
      eyebrow="SHORTAGE"
      title="缺口处理"
      action={<button className="primary-button" onClick={() => void recalculate()} disabled={busy}><RefreshCw size={15} />{busy ? '计算中' : '重新计算'}</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '缺口条目', value: worklist.rows.length, tone: worklist.rows.length > 0 ? 'danger' : 'ok' },
            { label: '总缺口', value: `${ton(totals.shortage)} 吨`, tone: totals.shortage > 0 ? 'danger' : 'ok' },
            { label: '已覆盖', value: `${ton(totals.allocated)} 吨` },
            { label: 'P0 风险', value: totals.p0, tone: totals.p0 > 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="筛选条件">
          <div className="form-grid form-grid--filters">
            <Field label="开始日期" type="date" value={filters.from ?? ''} onChange={(from) => setFilters((prev) => ({ ...prev, from }))} />
            <Field label="结束日期" type="date" value={filters.to ?? ''} onChange={(to) => setFilters((prev) => ({ ...prev, to }))} />
            <SelectField
              label="客户"
              value={filters.customerId ?? ''}
              onChange={(customerId) => setFilters((prev) => ({ ...prev, customerId, dcId: '', productId: '' }))}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="DC"
              value={filters.dcId ?? ''}
              onChange={(dcId) => setFilters((prev) => ({ ...prev, dcId }))}
              options={filteredDcs.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="SKU"
              value={filters.productId ?? ''}
              onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
          </div>
        </Panel>
        {loading ? <Skeleton label="缺口清单加载中" /> : null}
        {error ? <ErrorState message={error} /> : null}
        {!loading && !error && worklist.rows.length === 0 ? <EmptyState title="当前筛选没有缺口" /> : null}
        {!loading && !error && worklist.rows.length > 0 ? (
          <Panel title="缺口清单" hint="点击行查看分配明细、预警和补货需求">
            <DataTable
              rows={worklist.rows as unknown as Record<string, unknown>[]}
              columns={[
                { key: 'date', title: '需求日', render: (row) => String(row.demandDate ?? '-') },
                { key: 'customer', title: '客户', render: (row) => String(row.customerName ?? '-') },
                { key: 'dc', title: 'DC', render: (row) => String(row.dcName ?? '-') },
                { key: 'product', title: 'SKU', render: (row) => String(row.productName ?? '-') },
                { key: 'shortage', title: '缺口吨数', render: (row) => `${ton(row.shortageQtyTon)} 吨` },
                { key: 'risk', title: '风险', render: (row) => String(row.riskLevel ?? '-') },
                { key: 'suggestion', title: '处理建议', render: (row) => String(row.suggestedAction ?? '-') },
                { key: 'action', title: '操作', render: (row) => (
                  <button className="text-action" type="button" onClick={() => void openRow(row as unknown as ShortageWorklistRow)}>
                    解释处理
                  </button>
                ) },
              ]}
            />
          </Panel>
        ) : null}
        {selected ? (
          <>
            <Panel
              title={`${selected.customerName} / ${selected.productName}`}
              hint={`${selected.demandDate} 缺口 ${ton(selected.shortageQtyTon)} 吨`}
              actions={<button className="secondary-button" type="button" onClick={() => onOpenTrend({ ...selected, from: filters.from, to: filters.to })}><BarChart3 size={15} />SKU 趋势</button>}
            >
              <div className="drawer-metrics">
                <div><span>需求</span><strong>{ton(selected.requiredQtyTon)} 吨</strong></div>
                <div><span>已覆盖</span><strong>{ton(selected.allocatedQtyTon)} 吨</strong></div>
                <div><span>缺口</span><strong>{ton(selected.shortageQtyTon)} 吨</strong></div>
                <div><span>风险</span><strong>{selected.riskLevel}</strong></div>
              </div>
              <p className="muted">{selected.reason} · {selected.suggestedAction}</p>
            </Panel>
            {drillLoading ? <Skeleton label="解释区加载中" /> : null}
            {drillError ? <ErrorState message={drillError} /> : null}
            {drill ? (
              <>
                <Panel title="分配明细" hint={`${drill.allocations.length} 条`}>
                  <DataTable rows={drill.allocations} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.source_warehouse_id ?? '-') },
                    { key: 'date', title: '可用日', render: (row) => String(row.available_date ?? '-') },
                    { key: 'qty', title: '分配吨数', render: (row) => String(row.allocated_qty_ton ?? '-') },
                    { key: 'source', title: '来源', render: (row) => String(row.source_type ?? '-') },
                  ]} />
                </Panel>
                <Panel title="预警" hint={`${drill.alerts.length} 条`}>
                  <DataTable rows={drill.alerts} columns={[
                    { key: 'type', title: '类型', render: (row) => String(row.alert_type ?? '-') },
                    { key: 'risk', title: '风险', render: (row) => String(row.risk_level ?? '-') },
                    { key: 'date', title: '影响日期', render: (row) => String(row.affected_date ?? '-') },
                    { key: 'reason', title: '说明', render: (row) => String(row.reason ?? '-') },
                  ]} />
                </Panel>
                <Panel title="补货需求" hint={`${drill.replenishmentRequirements.length} 条`}>
                  <DataTable rows={drill.replenishmentRequirements} columns={[
                    { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name ?? row.warehouse_id ?? '-') },
                    { key: 'period', title: '周期', render: (row) => `${row.period_start ?? '-'} 至 ${row.period_end ?? '-'}` },
                    { key: 'required', title: '需求吨数', render: (row) => String(row.required_qty_ton ?? '-') },
                    { key: 'shortage', title: '缺口吨数', render: (row) => String(row.shortage_qty_ton ?? '-') },
                  ]} />
                </Panel>
              </>
            ) : null}
          </>
        ) : null}
      </div>
    </Page>
  )
}
