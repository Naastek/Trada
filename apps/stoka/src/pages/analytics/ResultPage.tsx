import { useState } from 'react'
import { AppData } from '../../types'
import { ResultWorkspaceTab } from '../../navigation'
import { n, ton, customerName, cleanDcDisplay, activeProducts, activeCustomers, customerDcs, customerProducts } from '../../utils/format'
import { Page, Panel, Field, SelectField, StatGrid } from '../../components/Primitives'
import { AllocationPanel } from './AllocationsPage'
import { AlertWorkspaceContent } from './AlertsPage'
import { ShortagesPage } from './ShortagesPage'
export function ResultPage({
  data,
  onRecalculate,
  busy,
  activeTab,
  onTabChange,
}: {
  data: AppData
  onRecalculate: (filters?: ResultFilters) => Promise<void>
  busy: boolean
  activeTab: ResultWorkspaceTab
  onTabChange: (tab: ResultWorkspaceTab) => void
}) {
  const [filters, setFilters] = useState<ResultFilters>({})
  const customerOptions = activeCustomers(data)
  const filteredDcs = filters.customerId ? customerDcs(data, filters.customerId) : data.dcs.filter((row) => row.status === 'active')
  const filteredProducts = filters.customerId ? customerProducts(data, filters.customerId) : activeProducts(data)
  const totalShortage = data.results.reduce((sum, row) => sum + n(row.shortageQtyTon), 0)
  const totalAllocated = data.allocations.reduce((sum, row) => sum + n(row.allocated_qty_ton), 0)
  const openAlerts = data.alerts.filter((alert) => alert.status === 'open')
  const urgentAlerts = data.alerts.filter((alert) => ['P0', 'P1'].includes(alert.risk_level))
  const tabs: Array<{ id: ResultWorkspaceTab; label: string }> = [
    { id: 'shortages', label: '缺口与建议' },
    { id: 'allocations', label: '分配明细' },
    { id: 'alerts', label: '预警中心' },
  ]

  return (
    <Page
      eyebrow="RESULT"
      title="结果工作区"
      action={<button className="primary-button" onClick={() => void onRecalculate(filters)} disabled={busy}>{busy ? '计算中' : '重新计算'}</button>}
    >
      <div className="stack">
        <StatGrid
          stats={[
            { label: '缺口条目', value: data.results.length, tone: data.results.length > 0 ? 'danger' : 'ok' },
            { label: '总缺口', value: ton(totalShortage), tone: totalShortage > 0 ? 'danger' : 'ok' },
            { label: '已分配吨数', value: ton(totalAllocated) },
            { label: '分配明细', value: data.allocations.length },
            { label: '未处理预警', value: openAlerts.length, tone: openAlerts.length > 0 ? 'danger' : 'ok' },
            { label: '高优先级', value: urgentAlerts.length, tone: urgentAlerts.length > 0 ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="筛选条件">
          <div className="form-grid form-grid--filters">
            <Field label="需求日期" type="date" value={filters.date ?? ''} onChange={(date) => setFilters((prev) => ({ ...prev, date }))} />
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
              label="产品"
              value={filters.productId ?? ''}
              onChange={(productId) => setFilters((prev) => ({ ...prev, productId }))}
              options={filteredProducts.map((row) => ({ value: row.id, label: row.product_name }))}
            />
          </div>
        </Panel>
        <div className="result-tabs" role="tablist" aria-label="结果工作区视图">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              id={`result-tab-${tab.id}`}
              role="tab"
              type="button"
              aria-selected={activeTab === tab.id}
              aria-controls={`result-panel-${tab.id}`}
              className={activeTab === tab.id ? 'result-tab result-tab--active' : 'result-tab'}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
        {activeTab === 'shortages' ? (
          <div id="result-panel-shortages" role="tabpanel" aria-labelledby="result-tab-shortages">
            <ShortagesPage data={data} />
          </div>
        ) : null}
        {activeTab === 'allocations' ? (
          <div id="result-panel-allocations" role="tabpanel" aria-labelledby="result-tab-allocations">
            <AllocationPanel data={data} />
          </div>
        ) : null}
        {activeTab === 'alerts' ? (
          <div id="result-panel-alerts" role="tabpanel" aria-labelledby="result-tab-alerts">
            <AlertWorkspaceContent data={data} />
          </div>
        ) : null}
      </div>
    </Page>
  )
}

export type ResultFilters = {
  date?: string
  customerId?: string
  dcId?: string
  productId?: string
}
