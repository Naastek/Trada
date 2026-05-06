import { useState } from 'react'
import { AppData } from '../../types'
import { dateOnly, ton, alertRiskOptions, alertTypeOptions, alertStatusOptions, productName, customerName, dcName, alertTypeLabel } from '../../utils/format'
import { Panel, DataTable, SelectField, StatGrid } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
export type AlertFilters = {
  riskLevel: string
  alertType: string
  status: string
}

export function AlertWorkspaceContent({ data }: { data: AppData }) {
  const [filters, setFilters] = useState<AlertFilters>({ riskLevel: '', alertType: '', status: '' })
  const visibleAlerts = data.alerts.filter((alert) => {
    if (filters.riskLevel && alert.risk_level !== filters.riskLevel) return false
    if (filters.alertType && alert.alert_type !== filters.alertType) return false
    if (filters.status && alert.status !== filters.status) return false
    return true
  })
  const openAlerts = data.alerts.filter((alert) => alert.status === 'open')
  const urgentAlerts = data.alerts.filter((alert) => ['P0', 'P1'].includes(alert.risk_level))
  const masterDataAlerts = data.alerts.filter((alert) => alert.alert_type.startsWith('master_data'))

  return (
    <div className="stack">
      <StatGrid
        stats={[
          { label: '未处理预警', value: openAlerts.length, tone: openAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '高优先级', value: urgentAlerts.length, tone: urgentAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '主数据预警', value: masterDataAlerts.length, tone: masterDataAlerts.length > 0 ? 'danger' : 'ok' },
          { label: '当前筛选结果', value: `${visibleAlerts.length} / ${data.alerts.length}` },
        ]}
      />
      <Panel title="预警筛选">
        <div className="form-grid form-grid--filters">
          <SelectField
            label="风险等级"
            value={filters.riskLevel}
            onChange={(riskLevel) => setFilters((prev) => ({ ...prev, riskLevel }))}
            options={alertRiskOptions}
          />
          <SelectField
            label="预警类型"
            value={filters.alertType}
            onChange={(alertType) => setFilters((prev) => ({ ...prev, alertType }))}
            options={alertTypeOptions}
          />
          <SelectField
            label="处理状态"
            value={filters.status}
            onChange={(status) => setFilters((prev) => ({ ...prev, status }))}
            options={alertStatusOptions}
          />
        </div>
      </Panel>
      <Panel title="预警列表">
        <DataTable
          rows={visibleAlerts as unknown as Record<string, unknown>[]}
          empty="暂无匹配预警"
          columns={[
            { key: 'type', title: '类型', render: (row) => alertTypeLabel(row.alert_type) },
            { key: 'risk', title: '等级', render: (row) => <Badge value={String(row.risk_level)} /> },
            { key: 'customer', title: '客户', render: (row) => customerName(data, String(row.customer_id ?? '')) },
            { key: 'dc', title: 'DC', render: (row) => dcName(data, String(row.dc_id ?? '')) },
            { key: 'product', title: '产品', render: (row) => productName(data, String(row.product_id ?? '')) },
            { key: 'qty', title: '影响吨数', render: (row) => row.affected_qty_ton ? ton(row.affected_qty_ton) : '-' },
            { key: 'date', title: '影响日期', render: (row) => dateOnly(String(row.affected_date ?? '')) },
            { key: 'reason', title: '原因', render: (row) => String(row.reason) },
            { key: 'action', title: '建议动作', render: (row) => String(row.suggested_action) },
            { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
          ]}
        />
      </Panel>
    </div>
  )
}
