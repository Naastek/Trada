import { CopyButton, TextAction, TextActionLink } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import { SearchField } from '@trada/ui/form'
import { StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, TableFilterOptions, TableToolbar, TruncatedCell, type DataTableColumn, type TableActiveFilter, type TableSortDirection } from '@trada/ui/table'
import { useMemo, useState, type Dispatch, type SetStateAction } from 'react'
import type { SealCaseRecord } from '../../shared/types'
import { caseApprovalProofUrl, casePdfUrl, sealedPdfUrl, type BootstrapPayload } from '../api/client'
import { hasSealPermission } from '../appHelpers'
import { caseAssetUsage, caseDisplayReason, caseDisplayTitle, formatSealDateTime } from '../appPresentation'
import { statusLabel } from '../casePresentation'

type ArchiveSortKey = 'reason' | 'operator' | 'time'

function archiveStatusTone(status: SealCaseRecord['status']): StatusBadgeTone {
  if (status === 'archived') return 'ok'
  if (status === 'closed') return 'neutral'
  return 'info'
}

type ArchiveViewProps = {
  query: string
  setQuery: Dispatch<SetStateAction<string>>
  feishuOnly: boolean
  filteredArchivedCases: SealCaseRecord[]
  canDownloadArchivedPdfs: boolean
  canReeditCase: (record: SealCaseRecord) => boolean
  onReeditCase: (record: SealCaseRecord) => void
  bootstrap: BootstrapPayload | null
}

export function ArchiveView({
  query,
  setQuery,
  feishuOnly,
  filteredArchivedCases,
  canDownloadArchivedPdfs,
  canReeditCase,
  onReeditCase,
  bootstrap
}: ArchiveViewProps) {
  const [statusFilter, setStatusFilter] = useState('')
  const [operatorFilter, setOperatorFilter] = useState('')
  const [sortState, setSortState] = useState<{ key: ArchiveSortKey | null; direction: TableSortDirection }>({ key: null, direction: 'none' })

  const statusOptions = useMemo(() => {
    const unique = Array.from(new Set(filteredArchivedCases.map((record) => record.status)))
    return unique.map((status) => ({ value: status, label: statusLabel(status) }))
  }, [filteredArchivedCases])

  const operatorOptions = useMemo(() => {
    const unique = Array.from(new Set(filteredArchivedCases.map((record) => record.operatorDisplayName).filter(Boolean)))
    return unique.map((name) => ({ value: name, label: name }))
  }, [filteredArchivedCases])

  const visibleCases = useMemo(() => {
    const filtered = filteredArchivedCases.filter((record) => {
      if (statusFilter && record.status !== statusFilter) return false
      if (operatorFilter && record.operatorDisplayName !== operatorFilter) return false
      return true
    })
    if (!sortState.key || sortState.direction === 'none') return filtered
    const factor = sortState.direction === 'asc' ? 1 : -1
    return [...filtered].sort((left, right) => {
      if (sortState.key === 'reason') {
        return factor * (caseDisplayReason(left) || caseDisplayTitle(left)).localeCompare(caseDisplayReason(right) || caseDisplayTitle(right), 'zh-CN')
      }
      if (sortState.key === 'operator') {
        return factor * (left.operatorDisplayName || '').localeCompare(right.operatorDisplayName || '', 'zh-CN')
      }
      return factor * (left.archivedAt || left.updatedAt).localeCompare(right.archivedAt || right.updatedAt)
    })
  }, [filteredArchivedCases, operatorFilter, sortState, statusFilter])

  const activeFilters: TableActiveFilter[] = []
  if (query.trim()) activeFilters.push({ key: 'query', label: '关键词', value: query.trim(), onRemove: () => setQuery('') })
  if (statusFilter) activeFilters.push({ key: 'status', label: '状态', value: statusLabel(statusFilter as SealCaseRecord['status']), onRemove: () => setStatusFilter('') })
  if (operatorFilter) activeFilters.push({ key: 'operator', label: '操作人', value: operatorFilter, onRemove: () => setOperatorFilter('') })

  const resetAll = () => {
    setQuery('')
    setStatusFilter('')
    setOperatorFilter('')
    setSortState({ key: null, direction: 'none' })
  }

  const handleSort = (field: string) => {
    const key = field as ArchiveSortKey
    const next: TableSortDirection = sortState.key === key
      ? (sortState.direction === 'asc' ? 'desc' : sortState.direction === 'desc' ? 'none' : 'asc')
      : 'asc'
    setSortState(next === 'none' ? { key: null, direction: 'none' } : { key, direction: next })
  }

  const columns: readonly DataTableColumn<SealCaseRecord>[] = [
    {
      key: 'reason',
      title: '用印事由',
      width: 'wide-content',
      sortField: 'reason',
      render: (record) => record.status === 'closed' ? (
        <div className="archive-record-summary">
          <strong>{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
          <small>
            {record.companyName || '未记录公司主体'}，审批编号 {record.feishuInstanceCode || '—'}
            {record.feishuInstanceCode ? <CopyButton iconOnly label="复制审批编号" value={record.feishuInstanceCode} /> : null}
          </small>
          {typeof record.summaryJson?.closeReason === 'string' ? <small>关闭原因：{record.summaryJson.closeReason}</small> : null}
        </div>
      ) : caseDisplayReason(record),
    },
    ...(feishuOnly ? [{
      key: 'status',
      title: '状态',
      width: 'status' as const,
      filterActive: Boolean(statusFilter),
      filterControl: ({ close }: { close: () => void }) => (
        <TableFilterOptions
          label="状态"
          options={statusOptions}
          value={statusFilter}
          onChange={setStatusFilter}
          onRequestClose={close}
        />
      ),
      render: (record: SealCaseRecord) => (
        <StatusBadge indicator="icon" tone={archiveStatusTone(record.status)}>{statusLabel(record.status)}</StatusBadge>
      ),
    }] : []),
    {
      key: 'operator',
      title: '操作人',
      width: 'identity',
      sortField: 'operator',
      filterActive: Boolean(operatorFilter),
      filterControl: ({ close }) => (
        <TableFilterOptions
          label="操作人"
          options={operatorOptions}
          value={operatorFilter}
          onChange={setOperatorFilter}
          onRequestClose={close}
        />
      ),
      render: (record) => record.operatorDisplayName,
    },
    {
      key: 'assets',
      title: '调用资产',
      width: 'content',
      render: (record) => caseAssetUsage(record).length > 0 ? (
        <div className="usage-list">
          {caseAssetUsage(record).map((asset) => (
            <span className="usage-pill" key={asset.id}>
              {asset.summary}
            </span>
          ))}
        </div>
      ) : '—',
    },
    {
      key: 'file',
      title: '文件',
      width: 'content',
      getCellProps: () => ({ className: 'task-file-name' }),
      render: (record) => record.sourceFileName ? <TruncatedCell text={record.sourceFileName}>{record.sourceFileName}</TruncatedCell> : '—',
    },
    {
      key: 'proof',
      title: 'OA 截图',
      width: 'compact-control',
      render: (record) => record.approvalProofFileName ? (
        <a
          className="archive-proof-link"
          href={caseApprovalProofUrl(record.id, record.updatedAt)}
          rel="noreferrer"
          target="_blank"
        >
          <img alt={`OA 审批截图：${caseDisplayReason(record) || caseDisplayTitle(record)}`} src={caseApprovalProofUrl(record.id, record.updatedAt)} />
        </a>
      ) : '—',
    },
    {
      key: 'time',
      title: '处理时间',
      width: 'date',
      sortField: 'time',
      render: (record) => formatSealDateTime(record.archivedAt || record.updatedAt),
    },
    {
      key: 'actions',
      title: '操作',
      width: 'actions',
      resizable: false,
      render: (record) => {
        if (record.status === 'archived') {
          const editable = canReeditCase(record)
          if (!editable && !canDownloadArchivedPdfs) {
            return <span className="muted">无下载权限</span>
          }
          return (
            <TableActions>
              {editable ? (
                <TextAction
                  aria-label={`调整盖章 ${caseDisplayTitle(record)}`}
                  onClick={() => onReeditCase(record)}
                >
                  调整盖章
                </TextAction>
              ) : null}
              {canDownloadArchivedPdfs ? (
                <TextActionLink href={sealedPdfUrl(record.id, record.updatedAt)}>下载 PDF</TextActionLink>
              ) : null}
            </TableActions>
          )
        }
        return record.status === 'closed' && record.sourceFileName && bootstrap && hasSealPermission(bootstrap.currentUser, 'case.read')
          ? <TableActions><TextActionLink href={casePdfUrl(record.id, record.updatedAt)} target="_blank" rel="noreferrer">查看附件</TextActionLink></TableActions>
          : <span className="muted">{record.status === 'closed' && !record.sourceFileName ? '仅文字记录' : '仅供查阅'}</span>
      },
    },
  ]

  return (
          <section className="archive-view" aria-label="用印归档">
            <Panel
              title="归档记录"
              hint="仅本人最近 3 条已归档记录可调整盖章位置并基于原文件重新导出，不允许上传或替换文件。"
            >
              <TableToolbar
                activeFilters={activeFilters}
                label="筛选用印归档"
                summary={`共 ${visibleCases.length} 条`}
                onReset={activeFilters.length || sortState.key ? resetAll : undefined}
              >
                <SearchField
                  ariaLabel="搜索用印事由、操作人、文件名"
                  className="search-box"
                  clearable
                  placeholder="搜索用印事由、操作人、文件名"
                  value={query}
                  onValueChange={setQuery}
                />
              </TableToolbar>
              <DataTable
                ariaLabel="用印归档记录"
                columns={columns}
                emptyAction={activeFilters.length ? <TextAction onClick={resetAll}>清除筛选</TextAction> : undefined}
                emptyMessage={activeFilters.length ? '调整或清空筛选条件' : undefined}
                emptyTitle={activeFilters.length ? '没有匹配结果' : '暂无用印归档记录'}
                rowKey={(record) => record.id}
                rows={visibleCases}
                sort={sortState.key && sortState.direction !== 'none' ? { field: sortState.key, direction: sortState.direction } : null}
                stickyFirstColumn
                tableClassName="archive-table"
                viewportClassName="archive-table-wrap"
                onSort={handleSort}
              />
            </Panel>
          </section>
  )
}
