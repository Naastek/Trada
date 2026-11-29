import { requestErrorMessage } from '../errorMessage'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ExternalLink, FilePenLine, RefreshCw } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { Panel } from '@trada/ui/surfaces'
import { DynamicSummary, type DynamicSummaryItem } from '@trada/ui/dynamicSummary'
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { DataTable, TableToolbar, type DataTableColumn, type TableActiveFilter } from '@trada/ui/table'

import { fetchFeishuInbox, type FeishuApprovalRecord } from '../api/client'
import { formatDisplayDateTime } from '../formatDisplayDateTime'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { formatAmount } from './workbenchPresentation'

function errorMessage(error: unknown) { return requestErrorMessage(error, '审批进展加载失败') }

const STATUS: Record<FeishuApprovalRecord['status'], { label: string; tone: StatusBadgeTone }> = {
  pending: { label: '审批中', tone: 'info' },
  approved: { label: '已通过', tone: 'ok' },
  rejected: { label: '已拒绝', tone: 'danger' },
  canceled: { label: '已撤销', tone: 'neutral' },
  returned: { label: '已退回', tone: 'warning' },
}

function ApprovalTable({ approvals, openingId, showSubmitter, hasFilters, onResetFilters, onOpenApproval, onReviseApproval }: { approvals: FeishuApprovalRecord[]; openingId: string | null; showSubmitter: boolean; hasFilters?: boolean; onResetFilters?: () => void; onOpenApproval?: (approval: FeishuApprovalRecord) => void | Promise<void>; onReviseApproval?: (approval: FeishuApprovalRecord) => void | Promise<void> }) {
  const columns = useMemo<DataTableColumn<FeishuApprovalRecord>[]>(() => [
    ...(showSubmitter ? [{
      key: 'submitter',
      title: '提交人',
      width: 'identity' as const,
      render: (approval: FeishuApprovalRecord) => (
        <div className="feishu-approval-stack">
          <strong>{approval.submittedBy?.displayName || '未知用户'}</strong>
          {approval.submittedBy?.username ? <small>{approval.submittedBy.username}</small> : null}
        </div>
      ),
    }] : []),
    {
      key: 'batch',
      title: '报销批次',
      width: 'identity',
      render: (approval) => (
        <div className="feishu-approval-stack">
          <strong>{approval.batchTitle || '报销申请'}</strong>
          {approval.serialNumber ? <small>编号：{approval.serialNumber}</small> : null}
        </div>
      ),
    },
    {
      key: 'amount',
      title: '报销金额',
      width: 'amount',
      numeric: true,
      render: (approval) => <strong>{formatAmount(approval.totalAmountCents)}</strong>,
    },
    {
      key: 'status',
      title: '审批状态',
      width: 'status',
      render: (approval) => {
        const status = STATUS[approval.status]
        return (
          <div className="feishu-approval-status-detail">
            <StatusBadge indicator="icon" tone={status.tone}>{status.label}</StatusBadge>
            {approval.status === 'returned' && approval.returnReason ? <small>退回意见：{approval.returnReason}</small> : null}
          </div>
        )
      },
    },
    {
      key: 'invoiceCount',
      title: '发票',
      width: 'quantity',
      render: (approval) => `${approval.invoiceCount} 张`,
    },
    {
      key: 'submittedAt',
      title: '提交时间',
      width: 'date',
      render: (approval) => formatDisplayDateTime(approval.submittedAt),
    },
    {
      key: 'action',
      title: '操作',
      titleContent: <span className="sr-only">操作</span>,
      width: 'actions',
      render: (approval) => approval.status === 'returned' && approval.canRevise ? (
        <TableActions>
          <TextAction disabled={Boolean(openingId)} icon={<FilePenLine size={14} />} onClick={() => void onReviseApproval?.(approval)}>
            {openingId === approval.id ? '正在创建修订草稿' : '修改后重新提交'}
          </TextAction>
          {approval.canOpenDetail !== false ? (
            <TextAction disabled={Boolean(openingId)} icon={<ExternalLink size={14} />} onClick={() => void onOpenApproval?.(approval)}>
              查看原提交
            </TextAction>
          ) : null}
        </TableActions>
      ) : approval.canOpenDetail === false ? (
        <span className="muted">{approval.isOwn ? '详情已清理' : '仅查看记录'}</span>
      ) : (
        <TableActions>
          <TextAction disabled={Boolean(openingId)} icon={<ExternalLink size={14} />} onClick={() => void onOpenApproval?.(approval)}>
            {openingId === approval.id ? '正在打开' : '查看详情'}
          </TextAction>
        </TableActions>
      ),
    },
  ], [onOpenApproval, onReviseApproval, openingId, showSubmitter])

  return (
    <DataTable
      columns={columns}
      emptyAction={hasFilters && onResetFilters ? <TextAction onClick={onResetFilters}>清除筛选</TextAction> : undefined}
      emptyTitle="无匹配的审批记录"
      rowKey={(approval) => approval.id}
      rows={approvals}
      stickyFirstColumn
      tableClassName="feishu-approval-table"
      viewportClassName="table-wrap"
    />
  )
}

export function FeishuInboxPage({ authUserId = null, isPlatformAdmin = false, openingId = null, onOpenApproval, onReviseApproval }: { authUserId?: string | null; isPlatformAdmin?: boolean; openingId?: string | null; onOpenApproval?: (approval: FeishuApprovalRecord) => void | Promise<void>; onReviseApproval?: (approval: FeishuApprovalRecord) => void | Promise<void> }) {
  const [cachedApprovals] = useState(() => readCachedExpensesEndpoint<{ approvals: FeishuApprovalRecord[] }>(authUserId, '/api/feishu/inbox')?.data.approvals ?? null)
  const [approvals, setApprovals] = useState<FeishuApprovalRecord[]>(() => cachedApprovals ?? [])
  const [loading, setLoading] = useState(() => cachedApprovals === null)
  const [refreshing, setRefreshing] = useState(false)
  const hasLoadedRef = useRef(cachedApprovals !== null)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const load = useCallback(async (silent = false) => {
    const showInitialLoading = !silent && !hasLoadedRef.current
    if (showInitialLoading) setLoading(true)
    else setRefreshing(true)
    if (!silent) setError('')
    try {
      const nextApprovals = (await fetchFeishuInbox()).approvals
      hasLoadedRef.current = true
      setApprovals(nextApprovals)
      setError('')
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/inbox', { approvals: nextApprovals })
    } catch (cause) {
      if (!hasLoadedRef.current) {
        setApprovals([])
        setError(errorMessage(cause))
      } else if (!silent) {
        setError(errorMessage(cause))
      }
    } finally {
      if (showInitialLoading) setLoading(false)
      setRefreshing(false)
    }
  }, [authUserId])
  useEffect(() => { void load(hasLoadedRef.current) }, [load])

  const filteredApprovals = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    return approvals.filter((approval) => {
      if (statusFilter && approval.status !== statusFilter) return false
      if (!normalized) return true
      const haystack = [
        approval.batchTitle ?? '',
        approval.serialNumber ?? '',
        approval.submittedBy?.displayName ?? '',
        approval.submittedBy?.username ?? '',
        STATUS[approval.status].label,
      ].join(' ').toLowerCase()
      return haystack.includes(normalized)
    })
  }, [approvals, query, statusFilter])

  const activeFilters: TableActiveFilter[] = []
  if (query.trim()) activeFilters.push({ key: 'query', label: '关键词', value: query.trim(), onRemove: () => setQuery('') })
  if (statusFilter) activeFilters.push({ key: 'status', label: '审批状态', value: STATUS[statusFilter as FeishuApprovalRecord['status']]?.label ?? statusFilter, onRemove: () => setStatusFilter('') })
  const resetFilters = () => { setQuery(''); setStatusFilter('') }

  const refresh = <Button disabled={loading || refreshing} icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新状态</Button>
  const toolbar = <TableToolbar activeFilters={activeFilters} label="筛选审批记录" summary={`共 ${filteredApprovals.length} 笔`} onReset={activeFilters.length ? resetFilters : undefined}>
    <SearchField ariaLabel="搜索审批记录" clearable placeholder="搜索标题、编号或提交人" value={query} onValueChange={setQuery} />
    <ChoiceSelectControl allLabel="全部状态" ariaLabel="按审批状态筛选" label="审批状态" options={Object.entries(STATUS).map(([value, entry]) => ({ value, label: entry.label }))} selectedValues={statusFilter ? [statusFilter] : []} sortOptions={false} onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? '')} />
  </TableToolbar>
  const content = (records: FeishuApprovalRecord[], totalCount: number, emptyMessage: string, showSubmitter = false) => loading
    ? <LoadingState motif="sync" message="正在加载审批记录" />
    : error
      ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />
      : totalCount
        ? <ApprovalTable approvals={records} hasFilters={activeFilters.length > 0} openingId={openingId} showSubmitter={showSubmitter} onResetFilters={resetFilters} onOpenApproval={onOpenApproval} onReviseApproval={onReviseApproval} />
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
  if (!isPlatformAdmin) return <div className="stack"><DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="approval-progress" scopeLabel="本人审批" title="审批摘要" /><Panel title="报销审批" actions={refresh}>{approvals.length ? toolbar : null}{content(filteredApprovals, approvals.length, '暂无报销审批')}</Panel></div>
  const ownAll = approvals.filter((approval) => approval.isOwn)
  const otherAll = approvals.filter((approval) => !approval.isOwn)
  const ownApprovals = filteredApprovals.filter((approval) => approval.isOwn)
  const otherApprovals = filteredApprovals.filter((approval) => !approval.isOwn)
  return <div className="stack">
    <DynamicSummary defaultVisibleCount={5} items={summaryItems} preferenceKey="approval-progress" scopeLabel="全部可见审批" title="审批摘要" />
    {approvals.length ? toolbar : null}
    <Panel title="我的报销审批" actions={refresh}>{content(ownApprovals, ownAll.length, '暂无本人报销审批')}</Panel>
    <Panel title="其他成员报销审批">{content(otherApprovals, otherAll.length, '暂无其他成员报销审批', true)}</Panel>
  </div>
}
