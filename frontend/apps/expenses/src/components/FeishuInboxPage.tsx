import { useCallback, useEffect, useState } from 'react'
import { Ban, CheckCircle2, Clock3, ExternalLink, RefreshCw, XCircle } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { DataTableColumnGroup, type DataTableColumnSpec } from '@trada/ui/table'

import { fetchFeishuInbox, type FeishuApprovalRecord } from '../api/client'
import { formatDisplayDateTime } from '../formatDisplayDateTime'

function errorMessage(error: unknown) { return error instanceof Error ? error.message : '审批通知加载失败' }
const APPROVAL_COLUMNS = [
  { key: 'amount', width: 'identity' },
  { key: 'status', width: 'status' },
  { key: 'invoiceCount', width: 'quantity' },
  { key: 'submittedAt', width: 'date' },
  { key: 'action', width: 'actions' },
] satisfies readonly DataTableColumnSpec[]

const STATUS = {
  pending: { label: '审批中', icon: Clock3 },
  approved: { label: '已通过', icon: CheckCircle2 },
  rejected: { label: '已拒绝', icon: XCircle },
  canceled: { label: '已撤销', icon: Ban },
} satisfies Record<FeishuApprovalRecord['status'], { label: string; icon: typeof Clock3 }>
function formatAmount(cents: number) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100) }

export function FeishuInboxPage({ openingId = null, onOpenApproval }: { openingId?: string | null; onOpenApproval?: (approval: FeishuApprovalRecord) => void | Promise<void> }) {
  const [approvals, setApprovals] = useState<FeishuApprovalRecord[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const load = useCallback(async () => {
    setLoading(true); setError('')
    try { setApprovals((await fetchFeishuInbox()).approvals) }
    catch (cause) { setApprovals([]); setError(errorMessage(cause)) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  return <Panel title="最近报销审批" hint="仅保留最近 3 笔；状态自动同步，打开可查看只读快照。" actions={<Button disabled={loading} icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新状态</Button>}>
    {loading ? <LoadingState message="正在加载审批记录" /> : error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : approvals.length ? <div className="table-wrap table-viewport"><table className="feishu-approval-table">
      <DataTableColumnGroup columns={APPROVAL_COLUMNS} />
      <thead><tr><th>报销金额</th><th>审批状态</th><th>发票</th><th>提交时间</th><th><span className="sr-only">操作</span></th></tr></thead>
      <tbody>{approvals.map((approval) => {
        const status = STATUS[approval.status]
        const StatusIcon = status.icon
        return <tr key={approval.id}><td><div className="feishu-approval-amount"><strong>{formatAmount(approval.totalAmountCents)}</strong><small>{approval.batchTitle || '报销申请'}</small></div></td><td><span className={`feishu-approval-status feishu-approval-status--${approval.status}`}><StatusIcon aria-hidden="true" size={14} />{status.label}</span></td><td>{approval.invoiceCount} 张</td><td>{formatDisplayDateTime(approval.submittedAt)}</td><td><Button disabled={Boolean(openingId)} icon={<ExternalLink size={14} />} onClick={() => void onOpenApproval?.(approval)}>{openingId === approval.id ? '正在打开' : '打开报销'}</Button></td></tr>
      })}</tbody>
    </table></div> : <EmptyState message="暂无审批通知。通过 Expenses 成功上传第一笔飞书审批后，会在这里看到进度。" />}
  </Panel>
}
