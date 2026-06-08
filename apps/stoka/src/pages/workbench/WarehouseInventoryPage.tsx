import { useEffect, useMemo, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { WarehouseInventoryOverview, WarehouseInventoryRow } from '../../types'
import { requestErrorMessage, requestJson } from '../../api/client'
import { displayDate, todayLocalDate, ton } from '../../utils/format'
import { DataTable, Field, Message, Page, Panel, SelectField } from '../../components/Primitives'

const riskLabels: Record<WarehouseInventoryRow['riskLevel'], string> = {
  critical: '当前缺口',
  warning: '未来缺口',
  ok: '库存满足',
}

function customerList(row: WarehouseInventoryRow) {
  return row.acceptedCustomers.map((customer) => customer.customerName).join(' / ') || '-'
}

function demandCustomerList(row: WarehouseInventoryRow) {
  return row.demandCustomers
    .filter((customer) => Number(customer.requiredQtyTon) > 0)
    .map((customer) => `${customer.customerName} ${ton(customer.requiredQtyTon)}吨${Number(customer.shortageQtyTon) > 0 ? `，缺${ton(customer.shortageQtyTon)}吨` : ''}`)
    .join(' / ') || '-'
}

export function WarehouseInventoryPage() {
  const [today, setToday] = useState(todayLocalDate())
  const [horizonDays, setHorizonDays] = useState('90')
  const [overview, setOverview] = useState<WarehouseInventoryOverview | null>(null)
  const [warehouseFilter, setWarehouseFilter] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(false)

  async function loadOverview() {
    setLoading(true)
    setMessage('')
    try {
      const params = new URLSearchParams({ today, horizonDays })
      setOverview(await requestJson<WarehouseInventoryOverview>(`/api/warehouse-inventory/overview?${params.toString()}`))
    } catch (error) {
      setMessage(requestErrorMessage(error, '仓库库存读取失败'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    void loadOverview()
    // Initial load only; the refresh button applies filter controls.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const warehouseOptions = useMemo(() => {
    const values = new Map<string, string>()
    for (const row of overview?.rows ?? []) values.set(row.warehouseId, row.warehouseName)
    return [...values.entries()].map(([value, label]) => ({ value, label }))
  }, [overview])

  const rows = useMemo(
    () => (overview?.rows ?? [])
      .filter((row) => !warehouseFilter || row.warehouseId === warehouseFilter)
      .map((row) => ({ ...row, id: `${row.warehouseId}-${row.productId}` })),
    [overview, warehouseFilter],
  )

  return (
    <Page
      eyebrow="WAREHOUSE"
      title="仓库库存"
      action={(
        <button className="secondary-button" type="button" disabled={loading} onClick={() => void loadOverview()}>
          <RefreshCw size={15} />刷新
        </button>
      )}
    >
      <div className="stack">
        <Message value={message} />
        <Panel title="查询条件" hint={overview ? `预测窗口：${displayDate(overview.today)} 至 ${displayDate(overview.horizonEnd)}` : '按仓库和 SKU 查看当前库存、远期缺口和客户认可范围'}>
          <div className="form-grid form-grid--compact">
            <Field label="起始日期" type="date" value={today} onChange={setToday} />
            <SelectField
              label="预测窗口"
              value={horizonDays}
              onChange={setHorizonDays}
              options={[
                { value: '30', label: '30 天' },
                { value: '60', label: '60 天' },
                { value: '90', label: '90 天' },
                { value: '180', label: '180 天' },
              ]}
            />
            <SelectField
              label="仓库"
              value={warehouseFilter}
              onChange={setWarehouseFilter}
              options={warehouseOptions}
              emptyLabel="全部仓库"
            />
          </div>
        </Panel>
        <Panel title="库存供应概览" hint="同一产品系列内，仅客户认可且标记可替代的 SKU 会参与覆盖计算">
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            empty={loading ? '读取中' : '暂无仓库库存数据'}
            columns={[
              { key: 'risk', title: '状态', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return (
                  <span className={`coverage-badge coverage-badge--${item.riskLevel === 'ok' ? 'covered' : item.riskLevel}`}>
                    {riskLabels[item.riskLevel] ?? '库存'}
                  </span>
                )
              } },
              { key: 'warehouse', title: '仓库', render: (row) => String((row as unknown as WarehouseInventoryRow).warehouseName) },
              { key: 'product', title: 'SKU', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return `${item.productName} / ${item.productFamily}`
              } },
              { key: 'stock', title: '当前可用', render: (row) => `${ton((row as unknown as WarehouseInventoryRow).currentAvailableQtyTon)} 吨` },
              { key: 'inbound', title: '窗口入仓', render: (row) => `${ton((row as unknown as WarehouseInventoryRow).futureInboundQtyTon)} 吨` },
              { key: 'shortage', title: '缺口', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return `${ton(item.currentShortageQtyTon)} / ${ton(item.futureShortageQtyTon)} 吨`
              } },
              { key: 'date', title: '最近缺口', render: (row) => {
                const item = row as unknown as WarehouseInventoryRow
                return item.nearestShortageDate ? `${displayDate(item.nearestShortageDate)} ${item.nearestShortageCustomerName ?? ''}` : '-'
              } },
              { key: 'accepted', title: '认可客户', render: (row) => customerList(row as unknown as WarehouseInventoryRow) },
              { key: 'demand', title: '客户需求', render: (row) => demandCustomerList(row as unknown as WarehouseInventoryRow) },
              { key: 'action', title: '建议', render: (row) => String((row as unknown as WarehouseInventoryRow).suggestedAction ?? '-') },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
