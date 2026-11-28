import { CopyButton, TextAction, TextActionLink } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import { SearchField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableFilterHeader, TableFilterOptions, TableSortHeader, TableToolbar, TruncatedCell, tableAriaSort, type DataTableColumnSpec, type TableActiveFilter, type TableSortDirection } from '@trada/ui/table'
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
  bootstrap: BootstrapPayload | null
}

export function ArchiveView({
  query,
  setQuery,
  feishuOnly,
  filteredArchivedCases,
  canDownloadArchivedPdfs,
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

  const columns: readonly DataTableColumnSpec[] = feishuOnly
    ? [
        { key: 'reason', width: 'wide-content' },
        { key: 'status', width: 'status' },
        { key: 'operator', width: 'identity' },
        { key: 'assets', width: 'content' },
        { key: 'file', width: 'content' },
        { key: 'proof', width: 'compact-control' },
        { key: 'time', width: 'date' },
        { key: 'actions', width: 'actions' },
      ]
    : [
        { key: 'reason', width: 'wide-content' },
        { key: 'operator', width: 'identity' },
        { key: 'assets', width: 'content' },
        { key: 'file', width: 'content' },
        { key: 'proof', width: 'compact-control' },
        { key: 'time', width: 'date' },
        { key: 'actions', width: 'actions' },
      ]

  const sortDirectionFor = (key: ArchiveSortKey): TableSortDirection => (sortState.key === key ? sortState.direction : 'none')
  const toggleSort = (key: ArchiveSortKey, direction: TableSortDirection) => {
    setSortState(direction === 'none' ? { key: null, direction: 'none' } : { key, direction })
  }

  return (
          <section className="archive-view" aria-label="用印归档">
            <Panel title="归档记录">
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
              <ScrollArea className="trada-table-scroll-area" viewportClassName="archive-table-wrap table-viewport" >
                <table className="trada-data-table archive-table">
                  <DataTableColumnGroup columns={columns} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th aria-sort={tableAriaSort(sortDirectionFor('reason'))}>
                        <TableSortHeader direction={sortDirectionFor('reason')} label="用印事由" onSort={(direction) => toggleSort('reason', direction)} />
                      </th>
                      {feishuOnly ? (
                        <th>
                          <TableFilterHeader
                            active={Boolean(statusFilter)}
                            filter={({ close }) => (
                              <TableFilterOptions
                                label="状态"
                                options={statusOptions}
                                value={statusFilter}
                                onChange={setStatusFilter}
                                onRequestClose={close}
                              />
                            )}
                            label="状态"
                          />
                        </th>
                      ) : null}
                      <th aria-sort={tableAriaSort(sortDirectionFor('operator'))}>
                        <TableSortHeader
                          activeFilter={Boolean(operatorFilter)}
                          direction={sortDirectionFor('operator')}
                          filter={({ close }) => (
                            <TableFilterOptions
                              label="操作人"
                              options={operatorOptions}
                              value={operatorFilter}
                              onChange={setOperatorFilter}
                              onRequestClose={close}
                            />
                          )}
                          label="操作人"
                          onSort={(direction) => toggleSort('operator', direction)}
                        />
                      </th>
                      <th>调用资产</th>
                      <th>文件</th>
                      <th>OA 截图</th>
                      <th aria-sort={tableAriaSort(sortDirectionFor('time'))}>
                        <TableSortHeader direction={sortDirectionFor('time')} label="处理时间" onSort={(direction) => toggleSort('time', direction)} />
                      </th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleCases.length > 0 ? (
                      visibleCases.map((record) => (
                        <tr key={record.id}>
                          <td>
                            {record.status === 'closed' ? (
                              <div className="archive-record-summary">
                                <strong>{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
                                <small>
                                  {record.companyName || '未记录公司主体'}，审批编号 {record.feishuInstanceCode || '-'}
                                  {record.feishuInstanceCode ? <CopyButton iconOnly label="复制审批编号" value={record.feishuInstanceCode} /> : null}
                                </small>
                                {typeof record.summaryJson?.closeReason === 'string' ? <small>关闭原因：{record.summaryJson.closeReason}</small> : null}
                              </div>
                            ) : caseDisplayReason(record)}
                          </td>
                          {feishuOnly ? <td><StatusBadge indicator="icon" tone={archiveStatusTone(record.status)}>{statusLabel(record.status)}</StatusBadge></td> : null}
                          <td>{record.operatorDisplayName}</td>
                          <td>
                            {caseAssetUsage(record).length > 0 ? (
                              <div className="usage-list">
                                {caseAssetUsage(record).map((asset) => (
                                  <span className="usage-pill" key={asset.id}>
                                    {asset.summary}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td className="task-file-name">{record.sourceFileName ? <TruncatedCell text={record.sourceFileName}>{record.sourceFileName}</TruncatedCell> : '-'}</td>
                          <td>
                            {record.approvalProofFileName ? (
                              <a
                                className="archive-proof-link"
                                href={caseApprovalProofUrl(record.id, record.updatedAt)}
                                rel="noreferrer"
                                target="_blank"
                              >
                                <img alt={`OA 审批截图：${caseDisplayReason(record) || caseDisplayTitle(record)}`} src={caseApprovalProofUrl(record.id, record.updatedAt)} />
                              </a>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td>{formatSealDateTime(record.archivedAt || record.updatedAt)}</td>
                          <td>
                            {record.status === 'archived' && canDownloadArchivedPdfs
                              ? <TableActions><TextActionLink href={sealedPdfUrl(record.id)}>下载 PDF</TextActionLink></TableActions>
                              : record.status === 'closed' && record.sourceFileName && bootstrap && hasSealPermission(bootstrap.currentUser, 'case.read')
                                ? <TableActions><TextActionLink href={casePdfUrl(record.id, record.updatedAt)} target="_blank" rel="noreferrer">查看附件</TextActionLink></TableActions>
                                : <span className="muted">{record.status === 'archived' ? '无下载权限' : record.status === 'closed' && !record.sourceFileName ? '仅文字记录' : '仅供查阅'}</span>}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <TableEmptyState
                        colSpan={feishuOnly ? 8 : 7}
                        title="暂无用印归档记录"
                        action={activeFilters.length ? <TextAction onClick={resetAll}>清除筛选</TextAction> : undefined}
                      />
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            </Panel>
          </section>
  )
}
