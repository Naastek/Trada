import { AppData } from '../../types'
import { dateOnly, n, ton, parameterNumber, cleanDcDisplay } from '../../utils/format'
import { Page, Panel, DataTable, StatGrid } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
export function DashboardPage({ data, onRecalculate, busy }: { data: AppData; onRecalculate: () => Promise<void>; busy: boolean }) {
  const totalDemand = data.demands.reduce((sum, row) => sum + n(row.quantity_ton), 0)
  const available = data.inventories.reduce((sum, row) => sum + n(row.available_qty_ton), 0)
  const futureSupply = data.shipments.reduce((sum, row) => sum + n(row.quantity_ton), 0)
  const shortage = data.shortages.reduce((sum, row) => sum + n(row.shortage_qty_ton), 0)
  const highestRisk = data.alerts.find((alert) => ['P0', 'P1'].includes(alert.risk_level)) ?? data.alerts[0]
  const criticalRunwayDays = parameterNumber(data, 'alert_runway_critical_days', 7)
  const overstockDays = parameterNumber(data, 'overstock_dos_threshold_days', 60)
  const criticalRunwayCount = data.inventories.filter((row) => row.runway_days !== null && n(row.runway_days) < criticalRunwayDays).length
  const overstockCount = data.inventories.filter((row) => row.runway_days !== null && n(row.runway_days) > overstockDays).length
  const recentActualKeys = new Set(
    data.demands
      .filter((row) => row.demand_tier === 'actual_pickup')
      .map((row) => `${row.customer_id}:${row.dc_id}:${row.product_id}:${dateOnly(row.demand_date)}`),
  )
  const missingActualCount = data.demands.filter((row) =>
    row.demand_tier === 'detailed_nearterm' &&
    !recentActualKeys.has(`${row.customer_id}:${row.dc_id}:${row.product_id}:${dateOnly(row.demand_date)}`),
  ).length
  return (
    <Page
      eyebrow="OVERVIEW"
      title="首页总览看板"
      action={<button className="primary-button" onClick={() => void onRecalculate()} disabled={busy}>{busy ? '计算中' : '重新计算'}</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '总需求吨数', value: ton(totalDemand) },
            { label: '当前未分配库存', value: ton(available) },
            { label: '未来在途供应', value: ton(futureSupply) },
            { label: '当前缺口', value: ton(shortage), tone: shortage > 0 ? 'danger' : 'ok' },
            { label: '预警数量', value: data.alerts.length },
            { label: '最高风险', value: highestRisk ? `${highestRisk.risk_level} ${highestRisk.reason}` : '暂无' },
            { label: `runway < ${criticalRunwayDays} 天`, value: criticalRunwayCount, tone: criticalRunwayCount > 0 ? 'danger' : 'ok' },
            { label: '压仓 SKU 数', value: overstockCount, tone: overstockCount > 0 ? 'danger' : 'ok' },
            { label: '未确认实际提货', value: missingActualCount },
          ]}
        />
        <Panel title="客户 / DC 风险">
          <DataTable
            rows={data.results as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'customerName', title: '客户', render: (row) => String(row.customerName) },
              { key: 'dcName', title: 'DC', render: (row) => cleanDcDisplay(String(row.dcName), String(row.customerName)) },
              { key: 'productName', title: '产品', render: (row) => String(row.productName) },
              { key: 'demandDate', title: '日期', render: (row) => dateOnly(String(row.demandDate)) },
              { key: 'requiredQtyTon', title: '需求', render: (row) => ton(row.requiredQtyTon) },
              { key: 'allocatedQtyTon', title: '已分配', render: (row) => ton(row.allocatedQtyTon) },
              { key: 'shortageQtyTon', title: '缺口', render: (row) => ton(row.shortageQtyTon) },
              { key: 'riskLevel', title: '等级', render: (row) => <Badge value={String(row.riskLevel)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
