import { requestErrorMessage } from '../errorMessage'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useCallback, useEffect, useState } from 'react'
import { Ban, CheckCircle2, Clock3, ExternalLink, FilePenLine, RefreshCw, XCircle } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import { Panel } from '@trada/ui/surfaces'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { DataTableColumnGroup, type DataTableColumnSpec } from '@trada/ui/table'

import { fetchFeishuInbox, type FeishuApprovalRecord } from '../api/client'
import { formatDisplayDateTime } from '../formatDisplayDateTime'

function errorMessage(error: unknown) { return requestErrorMessage(error, '审批进展加载失败') }
const APPROVAL_COLUMNS = [
  { key: 'amount', width: 'identity' },
  { key: 'status', width: 'status' },
  { key: 'invoiceCount', width: 'quantity' },
  { key: 'submittedAt', width: 'date' },
  { key: 'action', width: 'actions' },
] satisfies readonly DataTableColumnSpec[]
const ADMIN_APPROVAL_COLUMNS = [
  { key: 'submitter', width: 'identity' },
  ...APPROVAL_COLUMNS,
] satisfies readonly DataTableColumnSpec[]

const STATUS = {
  pending: { label: '审批中', icon: Clock3 },
  approved: { label: '已通过', icon: CheckCircle2 },
  rejected: { label: '已拒绝', icon: XCircle },
  canceled: { label: '已撤销', icon: Ban },
  returned: { label: '退回待修改', icon: FilePenLine },
} satisfies Record<FeishuApprovalRecord['status'], { label: string; icon: typeof Clock3 }>
function formatAmount(cents: number) { return new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100) }

function ApprovalTable({ approvals, openingId, showSubmitter, onOpenApproval, onReviseApproval }: { approvals: FeishuApprovalRecord[]; openingId: string | null; showSubmitter: boolean; onOpenApproval?: (approval: FeishuApprovalRecord) => void | Promise<void>; onReviseApproval?: (approval: FeishuApprovalRecord) => void | Promise<void> }) {
  return <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport" ><table className="feishu-approval-table">
    <DataTableColumnGroup columns={showSubmitter ? ADMIN_APPROVAL_COLUMNS : APPROVAL_COLUMNS} />
    <thead><tr>{showSubmitter ? <th>提交人</th> : null}<th>报销金额</th><th>审批状态</th><th>发票</th><th>提交时间</th><th><span className="sr-only">操作</span></th></tr></thead>
    <tbody>{approvals.map((approval) => {
      const status = STATUS[approval.status]
      const StatusIcon = status.icon
      return <tr key={approval.id}>{showSubmitter ? <td><div className="feishu-approval-amount"><strong>{approval.submittedBy?.displayName || '未知用户'}</strong>{approval.submittedBy?.username ? <small>{approval.submittedBy.username}</small> : null}</div></td> : null}<td><div className="feishu-approval-amount"><strong>{formatAmount(approval.totalAmountCents)}</strong><small>{approval.batchTitle || '报销申请'}</small>{approval.serialNumber ? <small>编号：{approval.serialNumber}</small> : null}</div></td><td><div className="feishu-approval-status-detail"><span className={`feishu-approval-status feishu-approval-status--${approval.status}`}><StatusIcon aria-hidden="true" size={14} />{status.label}</span>{approval.status === 'returned' && approval.returnReason ? <small>退回意见：{approval.returnReason}</small> : null}</div></td><td>{approval.invoiceCount} 张</td><td>{formatDisplayDateTime(approval.submittedAt)}</td><td>{approval.status === 'returned' && approval.canRevise ? <TableActions><TextAction disabled={Boolean(openingId)} icon={<FilePenLine size={14} />} onClick={() => void onReviseApproval?.(approval)}>{openingId === approval.id ? '正在创建修订草稿' : '修改后重新提交'}</TextAction>{approval.canOpenDetail !== false ? <TextAction disabled={Boolean(openingId)} icon={<ExternalLink size={14} />} onClick={() => void onOpenApproval?.(approval)}>查看原提交</TextAction> : null}</TableActions> : approval.canOpenDetail === false ? <span className="muted">{approval.isOwn ? '详情已清理' : '仅查看记录'}</span> : <TableActions><TextAction disabled={Boolean(openingId)} icon={<ExternalLink size={14} />} onClick={() => void onOpenApproval?.(approval)}>{openingId === approval.id ? '正在打开' : '查看详情'}</TextAction></TableActions>}</td></tr>
    })}</tbody>
  </table></ScrollArea>
}

export function FeishuInboxPage({ isPlatformAdmin = false, openingId = null, onOpenApproval, onReviseApproval }: { isPlatformAdmin?: boolean; openingId?: string | null; onOpenApproval?: (approval: FeishuApprovalRecord) => void | Promise<void>; onReviseApproval?: (approval: FeishuApprovalRecord) => void | Promise<void> }) {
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

  const refresh = <Button disabled={loading} icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新状态</Button>
  const content = (records: FeishuApprovalRecord[], emptyMessage: string, showSubmitter = false) => loading
    ? <LoadingState message="正在加载审批记录" />
    : error
      ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />
      : records.length
        ? <ApprovalTable approvals={records} openingId={openingId} showSubmitter={showSubmitter} onOpenApproval={onOpenApproval} onReviseApproval={onReviseApproval} />
        : <EmptyState message={emptyMessage} />

  const pendingCount = approvals.filter((approval) => approval.status === 'pending').length
  const returnedCount = approvals.filter((approval) => approval.status === 'returned').length
  const rejectedCount = approvals.filter((approval) => approval.status === 'rejected').length
  const approvedCount = approvals.filter((approval) => approval.status === 'approved').length
  const summaryItems: DynamicSummaryItem[] = [
    { id: 'pending', label: '审批中', value: `${pendingCount} 笔`, state: loading ? 'loading' : error ? 'error' : 'ready', statusLabel: error ? '读取失败' : undefined, severity: pendingCount ? 'attention' : 'normal', active: pendingCount > 0, priority: 1 },
    { id: 'returned', label: '已退回', value: `${returnedCount} 笔`, state: loading ? 'loading' : error ? 'error' : 'ready', statusLabel: error ? '读取失败' : undefined, severity: returnedCount ? 'warning' : 'normal', active: returnedCount > 0, priority: 2 },
    { id: 'rejected', label: '已拒绝', value: `${rejectedCount} 笔`, state: loading ? 'loading' : error ? 'error' : 'ready', statusLabel: error ? '读取失败' : undefined, severity: rejectedCount ? 'warning' : 'normal', active: rejectedCount > 0, priority: 3 },
    { id: 'approved', label: '已通过', value: `${approvedCount} 笔`, state: loading ? 'loading' : error ? 'error' : 'ready', statusLabel: error ? '读取失败' : undefined, active: approvedCount > 0, priority: 4 },
    { id: 'visible-records', label: '可见审批', value: `${approvals.length} 笔`, state: loading ? 'loading' : error ? 'error' : 'ready', statusLabel: error ? '读取失败' : undefined, active: approvals.length > 0, priority: 5 },
  ]
  if (!isPlatformAdmin) return <div className="stack"><DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="approval-progress" scopeLabel="本人审批" title="审批摘要" /><Panel title="报销审批" actions={refresh}>{content(approvals, '暂无报销审批。')}</Panel></div>
  const ownApprovals = approvals.filter((approval) => approval.isOwn)
  const otherApprovals = approvals.filter((approval) => !approval.isOwn)
  return <div className="stack">
    <DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="approval-progress" scopeLabel="全部可见审批" title="审批摘要" />
    <Panel title="我的流程" actions={refresh}>{content(ownApprovals, '暂无本人流程记录。')}</Panel>
    <Panel title="其他用户流程">{content(otherApprovals, '暂无其他用户流程记录。', true)}</Panel>
  </div>
}
