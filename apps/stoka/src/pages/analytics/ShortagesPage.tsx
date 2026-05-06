import { AppData } from '../../types'
import { dateOnly, ton, cleanDcDisplay } from '../../utils/format'
import { Badge } from '../../components/Badge'
import { Panel, DataTable } from '../../components/Primitives'

export function ShortagesPage({ data }: { data: AppData }) {
  return (
    <Panel title="缺口与建议">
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
          { key: 'reason', title: '原因', render: (row) => String(row.reason) },
          { key: 'suggestedAction', title: '建议动作', render: (row) => String(row.suggestedAction) },
        ]}
      />
    </Panel>
  )
}
