import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { requestJson } from '../../api/client'
import { AppData } from '../../types'
import { activeCustomers, activeProducts, cleanDcDisplay, customerDcs, customerName, customerProducts, dateOnly, n, productName, todayLocalDate, ton } from '../../utils/format'
import { Page, Panel, DataTable, Field, SelectField, Message } from '../../components/Primitives'
import type { CoverageContext } from '../workbench/CoverageBoardPage'

type TrendPoint = {
  date: string
  plannedQtyTon: string
  bufferedPlannedQtyTon: string
  actualPickupQtyTon: string
  inboundQtyTon: string
  inventoryBalanceQtyTon: string
}

type TrendResponse = {
  productId: string
  customerId: string | null
  dcId: string | null
  warehouseId: string | null
  from: string
  to: string
  openingInventoryQtyTon: string
  openingInventoryWarning: string | null
  points: TrendPoint[]
}

const series = [
  { key: 'actualPickupQtyTon', label: '已提货', color: '#c2410c' },
  { key: 'plannedQtyTon', label: '计划提货', color: '#2563eb' },
  { key: 'bufferedPlannedQtyTon', label: '安全计划', color: '#7c3aed' },
  { key: 'inventoryBalanceQtyTon', label: '库存余量', color: '#15803d' },
] as const

function addDays(date: string, days: number) {
  const value = new Date(`${date}T00:00:00.000Z`)
  value.setUTCDate(value.getUTCDate() + days)
  return value.toISOString().slice(0, 10)
}

function linePoints(points: TrendPoint[], key: (typeof series)[number]['key'], max: number) {
  if (points.length === 0) return ''
  const width = 760
  const height = 240
  const xStep = points.length === 1 ? 0 : width / (points.length - 1)
  return points
    .map((point, index) => {
      const x = 40 + index * xStep
      const y = 20 + height - (n(point[key]) / max) * height
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
}

export function InventoryTimelinePage({ data, initialContext }: { data: AppData; initialContext: CoverageContext }) {
  const defaultProductId = initialContext.productId ?? data.products.find((row) => row.status === 'active')?.id ?? ''
  const [customerId, setCustomerId] = useState(initialContext.customerId ?? '')
  const [dcId, setDcId] = useState(initialContext.dcId ?? '')
  const [warehouseId, setWarehouseId] = useState(initialContext.warehouseId ?? '')
  const [productId, setProductId] = useState(defaultProductId)
  const [from, setFrom] = useState(initialContext.from ?? todayLocalDate())
  const [to, setTo] = useState(initialContext.to ?? addDays(todayLocalDate(), 30))
  const [trend, setTrend] = useState<TrendResponse | null>(null)
  const [message, setMessage] = useState('')
  const customerOptions = activeCustomers(data)
  const filteredDcs = customerId ? customerDcs(data, customerId) : data.dcs.filter((row) => row.status === 'active')
  const filteredProducts = customerId ? customerProducts(data, customerId) : activeProducts(data)
  const activeWarehouses = data.warehouses.filter((row) => row.status === 'active')
  const maxValue = useMemo(() => {
    const values = trend?.points.flatMap((point) => series.map((item) => n(point[item.key]))) ?? [1]
    return Math.max(1, ...values) * 1.1
  }, [trend])

  async function loadTrend() {
    if (!productId || !from || !to) return
    setMessage('')
    try {
      const params = new URLSearchParams({ productId, from, to })
      if (customerId) params.set('customerId', customerId)
      if (dcId) params.set('dcId', dcId)
      if (warehouseId) params.set('warehouseId', warehouseId)
      setTrend(await requestJson<TrendResponse>(`/api/inspection/sku-trend?${params}`))
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '趋势加载失败')
    }
  }

  useEffect(() => {
    if (!productId && defaultProductId) setProductId(defaultProductId)
  }, [defaultProductId, productId])

  useEffect(() => {
    void loadTrend()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [productId, customerId, dcId, warehouseId, from, to])

  useEffect(() => {
    setCustomerId(initialContext.customerId ?? '')
    setDcId(initialContext.dcId ?? '')
    setWarehouseId(initialContext.warehouseId ?? '')
    setProductId(initialContext.productId ?? defaultProductId)
    setFrom(initialContext.from ?? todayLocalDate())
    setTo(initialContext.to ?? addDays(todayLocalDate(), 30))
  }, [defaultProductId, initialContext])

  return (
    <Page
      eyebrow="INSPECTION"
      title="SKU 趋势"
      action={<button className="secondary-button" type="button" onClick={() => void loadTrend()}><RefreshCw size={15} />刷新</button>}
    >
      <div className="stack">
        <Message value={message} />
        <Message value={trend?.openingInventoryWarning ?? ''} />
        <Panel title="筛选条件">
          <div className="form-grid">
            <SelectField
              label="客户"
              value={customerId}
              onChange={(nextCustomerId) => {
                setCustomerId(nextCustomerId)
                setDcId('')
                setProductId('')
              }}
              options={customerOptions.map((row) => ({ value: row.id, label: row.customer_name }))}
            />
            <SelectField
              label="DC"
              value={dcId}
              onChange={setDcId}
              options={filteredDcs.map((row) => ({ value: row.id, label: cleanDcDisplay(row.dc_name, customerName(data, row.customer_id)) }))}
            />
            <SelectField
              label="仓库"
              value={warehouseId}
              onChange={setWarehouseId}
              options={activeWarehouses.map((row) => ({ value: row.id, label: row.warehouse_name }))}
            />
            <SelectField
              label="SKU"
              value={productId}
              onChange={setProductId}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
            <Field label="开始日期" type="date" value={from} onChange={setFrom} />
            <Field label="结束日期" type="date" value={to} onChange={setTo} />
            <div className="form-actions">
              <button className="primary-button" type="button" onClick={() => void loadTrend()}>查看趋势</button>
            </div>
          </div>
        </Panel>
        <Panel title="SKU 趋势" hint="展示已提货、计划提货、安全计划和库存余量走势">
          <div className="form-summary">
            <strong>{productName(data, productId)}</strong>
            <span>期初库存 {ton(trend?.openingInventoryQtyTon)} 吨</span>
          </div>
          <svg aria-label="SKU 趋势折线图" role="img" viewBox="0 0 840 300" className="trend-chart">
            <line x1="40" y1="260" x2="800" y2="260" stroke="#d8dee4" />
            <line x1="40" y1="20" x2="40" y2="260" stroke="#d8dee4" />
            {[0.25, 0.5, 0.75, 1].map((ratio) => (
              <g key={ratio}>
                <line x1="40" y1={260 - ratio * 240} x2="800" y2={260 - ratio * 240} stroke="#eef1f4" />
                <text x="6" y={264 - ratio * 240} fontSize="11" fill="#68717d">{ton(maxValue * ratio)}</text>
              </g>
            ))}
            {trend ? series.map((item) => (
              <polyline
                key={item.key}
                fill="none"
                stroke={item.color}
                strokeLinecap="round"
                strokeLinejoin="round"
                strokeWidth="3"
                points={linePoints(trend.points, item.key, maxValue)}
              />
            )) : null}
            {trend?.points.filter((_, index) => index === 0 || index === trend.points.length - 1).map((point, index) => (
              <text key={`${point.date}-${index}`} x={index === 0 ? 40 : 740} y="286" fontSize="11" fill="#68717d">
                {dateOnly(point.date)}
              </text>
            ))}
          </svg>
          <div className="legend-row">
            {series.map((item) => (
              <span key={item.key} className="legend-row__item">
                <i style={{ background: item.color }} />
                {item.label}
              </span>
            ))}
          </div>
        </Panel>
        <Panel title="日趋势明细" hint={`显示 ${trend?.points.length ?? 0} 天`}>
          <DataTable
            rows={(trend?.points ?? []) as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '日期', render: (row) => dateOnly(String(row.date)) },
              { key: 'actual', title: '已提货', render: (row) => ton(row.actualPickupQtyTon) },
              { key: 'plan', title: '计划提货', render: (row) => ton(row.plannedQtyTon) },
              { key: 'buffer', title: '放大计划', render: (row) => ton(row.bufferedPlannedQtyTon) },
              { key: 'inbound', title: '入仓补充', render: (row) => ton(row.inboundQtyTon) },
              { key: 'balance', title: '库存余量', render: (row) => ton(row.inventoryBalanceQtyTon) },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
