import { TextActionLink } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { Panel } from '@trada/ui/surfaces'
import { TableEmptyState } from '@trada/ui/table'
import type { Dispatch,SetStateAction } from 'react'
import type { SealCaseRecord } from '../../shared/types'
import { caseApprovalProofUrl,casePdfUrl,sealedPdfUrl,type BootstrapPayload } from '../api/client'
import { hasSealPermission } from '../appHelpers'
import { caseAssetUsage,caseDisplayReason,caseDisplayTitle,formatSealDateTime } from '../appPresentation'
import { statusLabel } from '../casePresentation'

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
  return (
          <section className="archive-view" aria-label="操作日志">
            <Panel title="历史用印文件">
              <div className="archive-toolbar">
                <SearchField
                  ariaLabel="搜索用印事由、操作人、文件名"
                  className="search-box"
                  placeholder="搜索用印事由、操作人、文件名"
                  value={query}
                  onValueChange={setQuery}
                />
              </div>
              <ScrollArea className="trada-table-scroll-area" viewportClassName="archive-table-wrap table-viewport" >
                <table className="archive-table">
                  <thead>
                    <tr>
                      <th>用印事由</th>
                      {feishuOnly ? <th>状态</th> : null}
                      <th>操作人</th>
                      <th>调用资产</th>
                      <th>文件</th>
                      <th>OA 截图</th>
                      <th>处理时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredArchivedCases.length > 0 ? (
                      filteredArchivedCases.map((record) => (
                        <tr key={record.id}>
                          <td>
                            {record.status === 'closed' ? (
                              <div className="archive-record-summary">
                                <strong>{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
                                <small>{record.companyName || '未记录公司主体'}，审批编号 {record.feishuInstanceCode || '-'}</small>
                                {typeof record.summaryJson?.closeReason === 'string' ? <small>关闭原因：{record.summaryJson.closeReason}</small> : null}
                              </div>
                            ) : caseDisplayReason(record)}
                          </td>
                          {feishuOnly ? <td>{statusLabel(record.status)}</td> : null}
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
                          <td className="task-file-name">{record.sourceFileName || '-'}</td>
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
                              ? <TextActionLink href={sealedPdfUrl(record.id)}>下载 PDF</TextActionLink>
                              : record.status === 'closed' && record.sourceFileName && bootstrap && hasSealPermission(bootstrap.currentUser, 'case.read')
                                ? <TextActionLink href={casePdfUrl(record.id, record.updatedAt)} target="_blank" rel="noreferrer">查看附件</TextActionLink>
                                : <span className="muted">{record.status === 'archived' ? '无下载权限' : record.status === 'closed' && !record.sourceFileName ? '仅文字记录' : '仅供查阅'}</span>}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <TableEmptyState colSpan={feishuOnly ? 8 : 7} title="暂无历史用印记录" />
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            </Panel>
          </section>
  )
}
