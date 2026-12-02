import { CopyButton, TextAction, TextActionLink } from '@trada/ui/controls'
import { TableActions } from '@trada/ui/layout'
import { StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import { useMemo } from 'react'
import type { SealCaseRecord } from '../../shared/types'
import { caseApprovalProofUrl, casePdfUrl, sealedPdfUrl, type BootstrapPayload } from '../api/client'
import { hasSealPermission } from '../appHelpers'
import { caseAssetUsage, caseDisplayReason, caseDisplayTitle, formatSealDateTime } from '../appPresentation'
import { statusLabel } from '../casePresentation'

function archiveStatusTone(status: SealCaseRecord['status']): StatusBadgeTone {
  if (status === 'archived') return 'ok'
  if (status === 'closed') return 'neutral'
  return 'info'
}

type ArchiveViewProps = {
  query?: string
  setQuery?: unknown
  feishuOnly: boolean
  filteredArchivedCases: SealCaseRecord[]
  canDownloadArchivedPdfs: boolean
  canReeditCase: (record: SealCaseRecord) => boolean
  onReeditCase: (record: SealCaseRecord) => void
  bootstrap: BootstrapPayload | null
}

export function ArchiveView({
  feishuOnly,
  filteredArchivedCases,
  canDownloadArchivedPdfs,
  canReeditCase,
  onReeditCase,
  bootstrap
}: ArchiveViewProps) {
  const visibleCases = useMemo(() => filteredArchivedCases, [filteredArchivedCases])

  const columns: readonly DataTableColumn<SealCaseRecord>[] = [
    {
      key: 'reason',
      title: '用印事由',
      width: 'wide-content',
      required: true,
      getValue: (record) => caseDisplayReason(record) || caseDisplayTitle(record),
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
      filterType: 'enum' as const,
      getValue: (record: SealCaseRecord) => statusLabel(record.status),
      render: (record: SealCaseRecord) => (
        <StatusBadge indicator="icon" tone={archiveStatusTone(record.status)}>{statusLabel(record.status)}</StatusBadge>
      ),
    }] : []),
    {
      key: 'operator',
      title: '操作人',
      width: 'identity',
      filterType: 'enum',
      getValue: (record) => record.operatorDisplayName,
      render: (record) => record.operatorDisplayName,
    },
    {
      key: 'assets',
      title: '调用资产',
      width: 'content',
      getValue: (record) => caseAssetUsage(record).map((asset) => asset.summary).join(' '),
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
              <DataTable
                ariaLabel="用印归档记录"
                columns={columns}
                emptyTitle="暂无用印归档记录"
                rowKey={(record) => record.id}
                rows={visibleCases}
                stickyFirstColumn
                tableClassName="archive-table"
                tableId="seal.archive"
                viewMode="full"
                viewportClassName="archive-table-wrap"
              />
            </Panel>
          </section>
  )
}
