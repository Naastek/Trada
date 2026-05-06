import { useState } from 'react'
import { FileClock } from 'lucide-react'
import { QuotaRow, AppData } from '../../types'
import { apiUrl, postJson } from '../../api/client'
import { dateOnly, n, ton, cleanDcDisplay } from '../../utils/format'
import { Page, Panel, DataTable, Message, StatGrid } from '../../components/Primitives'
import { Badge } from '../../components/Badge'
export function QuotaPage({ data, reload }: { data: AppData; reload: () => Promise<void> }) {
  const [message, setMessage] = useState('')
  async function setLock(row: QuotaRow, locked: boolean) {
    setMessage('')
    try {
      await postJson(`/api/quotas/${row.id}/${locked ? 'lock' : 'unlock'}`, {})
      await reload()
      setMessage(locked ? '额度已锁定' : '额度已解锁')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '额度更新失败')
    }
  }

  return (
    <Page
      eyebrow="QUOTA"
      title="DC-大仓额度"
      action={<button className="secondary-button" type="button" onClick={() => window.open(apiUrl('/api/quotas/export.csv'), '_blank')}><FileClock size={15} />导出 CSV</button>}
    >
      <div className="stack">
        <Message value={message} />
        <StatGrid
          stats={[
            { label: '额度行', value: data.quotas.length },
            { label: '已锁定', value: data.quotas.filter((row) => row.status === 'locked').length },
            { label: '缺口吨数', value: ton(data.quotas.reduce((sum, row) => sum + n(row.shortage_qty_ton), 0)), tone: data.quotas.some((row) => n(row.shortage_qty_ton) > 0) ? 'danger' : 'ok' },
          ]}
        />
        <Panel title="额度列表" hint="自动计算行会随重新计算刷新，锁定后保留人工值">
          <DataTable
            rows={data.quotas as unknown as Record<string, unknown>[]}
            columns={[
              { key: 'period', title: '周期', render: (row) => `${dateOnly(String(row.period_start))} 至 ${dateOnly(String(row.period_end))}` },
              { key: 'customer', title: '客户', render: (row) => String(row.customer_name) },
              { key: 'dc', title: 'DC', render: (row) => cleanDcDisplay(String(row.dc_name), String(row.customer_name)) },
              { key: 'warehouse', title: '大仓', render: (row) => String(row.warehouse_name) },
              { key: 'product', title: '产品', render: (row) => String(row.product_name) },
              { key: 'required', title: '需求额度', render: (row) => ton(row.required_qty_ton) },
              { key: 'reserved', title: '已覆盖', render: (row) => ton(row.reserved_qty_ton) },
              { key: 'shortage', title: '缺口', render: (row) => ton(row.shortage_qty_ton) },
              { key: 'source', title: '来源', render: (row) => <Badge value={String(row.source)} /> },
              { key: 'status', title: '状态', render: (row) => <Badge value={String(row.status)} /> },
              {
                key: 'action',
                title: '操作',
                render: (row) => {
                  const quota = row as unknown as QuotaRow
                  return quota.status === 'locked' ? (
                    <button className="text-action" type="button" onClick={() => void setLock(quota, false)}>解锁</button>
                  ) : (
                    <button className="text-action" type="button" onClick={() => void setLock(quota, true)}>锁定</button>
                  )
                },
              },
            ]}
          />
        </Panel>
      </div>
    </Page>
  )
}
