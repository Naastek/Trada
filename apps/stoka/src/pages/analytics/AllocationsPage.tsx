import { AppData } from '../../types'
import { dateOnly, ton, productName, customerName, dcName, warehouseName } from '../../utils/format'
import { Panel, DataTable } from '../../components/Primitives'
export function AllocationPanel({ data }: { data: AppData }) {
  return (
    <Panel title="库存分配明细">
      <DataTable
        rows={data.allocations as unknown as Record<string, unknown>[]}
        columns={[
          { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customer_id)) },
          { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id)) },
          { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id)) },
          { key: 'source', title: '来源', render: (row) => row.source_type === 'shipment' ? '未来供应' : '当前库存' },
          { key: 'warehouse', title: '来源仓', render: (row) => warehouseName(data, String(row.source_warehouse_id)) },
          { key: 'required', title: '需求日', render: (row) => dateOnly(String(row.required_date)) },
          { key: 'available', title: '可用日', render: (row) => dateOnly(String(row.available_date)) },
          { key: 'qty', title: '分配吨数', render: (row) => ton(row.allocated_qty_ton) },
        ]}
      />
    </Panel>
  )
}
