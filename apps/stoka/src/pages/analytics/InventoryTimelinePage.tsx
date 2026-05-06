import { AppData } from '../../types'
import { dateOnly, n, ton, parameterNumber, compactDateTime } from '../../utils/format'
import { Page, Panel, DataTable, StatGrid } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
export function InventoryTimelinePage({ data }: { data: AppData }) {
  const rows = [...data.inventories].sort((left, right) =>
    `${left.warehouse_name}${left.product_name}`.localeCompare(`${right.warehouse_name}${right.product_name}`),
  )
  const warningDays = parameterNumber(data, 'alert_runway_warning_days', 14)
  const criticalDays = parameterNumber(data, 'alert_runway_critical_days', 7)

  return (
    <Page eyebrow="RUNWAY" title="库存水位">
      <div className="stack">
        <StatGrid
          stats={[
            { label: '低于紧急线', value: rows.filter((row) => row.runway_days !== null && n(row.runway_days) < criticalDays).length, tone: 'danger' },
            { label: '低于预警线', value: rows.filter((row) => row.runway_days !== null && n(row.runway_days) < warningDays).length },
            { label: '总库存', value: ton(rows.reduce((sum, row) => sum + n(row.on_hand_qty_ton), 0)) },
          ]}
        />
        <Panel title="仓库 / SKU 水位" hint={`紧急 ${criticalDays} 天，预警 ${warningDays} 天`}>
          <DataTable
            rows={rows as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'warehouse', title: '仓库', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'onHand', title: '库存余量', render: (row) => ton(row.on_hand_qty_ton) },
              { key: 'available', title: '可用库存', render: (row) => ton(row.available_qty_ton) },
              { key: 'safety', title: '安全库存', render: (row) => ton(row.safety_stock_qty_ton) },
              { key: 'frozen', title: '冻结', render: (row) => ton(row.frozen_qty_ton) },
              { key: 'daily', title: '日消耗', render: (row) => ton(row.daily_consumption_ton) },
              { key: 'runway', title: '见底天数', render: (row) => row.runway_days ? `${row.runway_days} 天` : '-' },
              { key: 'updated', title: '更新', render: (row) => compactDateTime(String(row.update_time)) },
            ]}
          />
        </Panel>
        <Panel title="未来船期到货条" hint="按预计可用日排序，辅助判断见底点前是否有货到仓">
          <DataTable
            rows={data.shipments as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'date', title: '预计可用日', render: (row) => dateOnly(String(row.expected_available_date)) },
              { key: 'warehouse', title: '大仓', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'qty', title: '吨数', render: (row) => ton(row.quantity_ton) },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
