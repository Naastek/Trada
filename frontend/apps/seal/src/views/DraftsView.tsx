import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableFilterHeader, TableFilterOptions, TableSortHeader, TableToolbar, tableAriaSort, type DataTableColumnSpec, type TableActiveFilter, type TableSortDirection } from '@trada/ui/table'
import { CheckCircle2, CircleAlert, CircleX, Trash2 } from 'lucide-react'
import { useMemo, useState, type Dispatch, type ReactElement, type SetStateAction } from 'react'
import type { FeishuImportFailure,SealCaseRecord } from '../../shared/types'
import { type BootstrapPayload } from '../api/client'
import { formatFeishuFailureIdentity } from '../appHelpers'
import { caseDisplayReason,caseDisplayTitle,formatSealDateTime } from '../appPresentation'
import { TaskAttachmentNames } from '../components/TaskAttachmentNames'

type DraftsViewProps = {
  feishuOnly: boolean
  isSealAdmin: boolean
  showAllAdminInboxes: boolean
  setShowAllAdminInboxes: Dispatch<SetStateAction<boolean>>
  importFailureAction: { id: string; kind: "retry" | "check"; } | null
  toggleHiddenImportFailures: () => Promise<void>
  showHiddenImportFailures: boolean
  importFailureHistoryError: string
  noticeRefreshError: string
  bootstrap: BootstrapPayload | null
  visibleFeishuImportFailures: FeishuImportFailure[]
  acknowledgingImportFailureId: string
  importFailureErrors: Record<string, string>
  actOnImportFailure: (failure: FeishuImportFailure, kind: "retry" | "check") => Promise<void>
  acknowledgeImportFailure: (failureId: string) => Promise<void>
  failureAcknowledgeError: string
  query: string
  setQuery: Dispatch<SetStateAction<string>>
  adminInboxGroups: { user: { eligible: boolean; authUserId: string; displayName: string; }; cases: SealCaseRecord[]; }[]
  draggedInboxCaseId: string
  inboxCases: SealCaseRecord[]
  transferCase: (record: SealCaseRecord, targetAuthUserId?: string) => Promise<void>
  isSaving: boolean
  setDraggedInboxCaseId: Dispatch<SetStateAction<string>>
  taskAttachments: (record: SealCaseRecord) => SealCaseRecord[]
  inboxTaskStatus: (record: SealCaseRecord) => "需管理员统一负责人" | "已完成" | "已归档" | "已关闭" | "待盖章" | "草稿"
  currentAuthUserId: string
  openCaseInWorkbench: (record: SealCaseRecord) => void
  transferControls: (record: SealCaseRecord) => ReactElement | null
  canCloseTask: (record: SealCaseRecord) => boolean
  taskIsCompleted: (record: SealCaseRecord) => boolean
  dismissCompletedTask: (record: SealCaseRecord) => Promise<void>
  startClosingTask: (record: SealCaseRecord) => void
  visibleDraftCases: SealCaseRecord[]
  canDeleteCases: boolean
  deleteDraftCase: (record: SealCaseRecord) => Promise<void>
}

export function DraftsView({
  feishuOnly,
  isSealAdmin,
  showAllAdminInboxes,
  setShowAllAdminInboxes,
  importFailureAction,
  toggleHiddenImportFailures,
  showHiddenImportFailures,
  importFailureHistoryError,
  noticeRefreshError,
  bootstrap,
  visibleFeishuImportFailures,
  acknowledgingImportFailureId,
  importFailureErrors,
  actOnImportFailure,
  acknowledgeImportFailure,
  failureAcknowledgeError,
  query,
  setQuery,
  adminInboxGroups,
  draggedInboxCaseId,
  inboxCases,
  transferCase,
  isSaving,
  setDraggedInboxCaseId,
  taskAttachments,
  inboxTaskStatus,
  currentAuthUserId,
  openCaseInWorkbench,
  transferControls,
  canCloseTask,
  taskIsCompleted,
  dismissCompletedTask,
  startClosingTask,
  visibleDraftCases,
  canDeleteCases,
  deleteDraftCase
}: DraftsViewProps) {
  const [statusFilter, setStatusFilter] = useState('')
  const [sortState, setSortState] = useState<{ key: 'title' | 'updatedAt' | null; direction: TableSortDirection }>({ key: null, direction: 'none' })

  const statusTone = (status: ReturnType<DraftsViewProps['inboxTaskStatus']>): StatusBadgeTone => {
    if (status === '已完成' || status === '已归档') return 'ok'
    if (status === '需管理员统一负责人') return 'warning'
    if (status === '已关闭') return 'neutral'
    return 'info'
  }

  const statusOptions = useMemo(() => {
    const unique = Array.from(new Set(visibleDraftCases.map((record) => inboxTaskStatus(record))))
    return unique.map((status) => ({ value: status, label: status }))
  }, [inboxTaskStatus, visibleDraftCases])

  const displayedDraftCases = useMemo(() => {
    const filtered = statusFilter ? visibleDraftCases.filter((record) => inboxTaskStatus(record) === statusFilter) : visibleDraftCases
    if (!sortState.key || sortState.direction === 'none') return filtered
    const factor = sortState.direction === 'asc' ? 1 : -1
    return [...filtered].sort((left, right) => {
      if (sortState.key === 'title') {
        const leftTitle = feishuOnly ? (caseDisplayReason(left) || caseDisplayTitle(left)) : caseDisplayTitle(left)
        const rightTitle = feishuOnly ? (caseDisplayReason(right) || caseDisplayTitle(right)) : caseDisplayTitle(right)
        return factor * leftTitle.localeCompare(rightTitle, 'zh-CN')
      }
      return factor * left.updatedAt.localeCompare(right.updatedAt)
    })
  }, [feishuOnly, inboxTaskStatus, sortState, statusFilter, visibleDraftCases])

  const activeFilters: TableActiveFilter[] = []
  if (query.trim()) activeFilters.push({ key: 'query', label: '关键词', value: query.trim(), onRemove: () => setQuery('') })
  if (statusFilter) activeFilters.push({ key: 'status', label: '状态', value: statusFilter, onRemove: () => setStatusFilter('') })
  const resetFilters = () => {
    setQuery('')
    setStatusFilter('')
    setSortState({ key: null, direction: 'none' })
  }
  const sortDirectionFor = (key: 'title' | 'updatedAt'): TableSortDirection => (sortState.key === key ? sortState.direction : 'none')
  const toggleSort = (key: 'title' | 'updatedAt', direction: TableSortDirection) => {
    setSortState(direction === 'none' ? { key: null, direction: 'none' } : { key, direction })
  }

  const draftColumns: readonly DataTableColumnSpec[] = feishuOnly
    ? [
        { key: 'title', width: 'wide-content' },
        { key: 'status', width: 'status' },
        { key: 'operator', width: 'identity' },
        { key: 'files', width: 'content' },
        { key: 'updatedAt', width: 'date' },
        { key: 'actions', width: 'actions' },
      ]
    : [
        { key: 'title', width: 'identity' },
        { key: 'status', width: 'status' },
        { key: 'operator', width: 'identity' },
        { key: 'reason', width: 'wide-content' },
        { key: 'files', width: 'content' },
        { key: 'updatedAt', width: 'date' },
        { key: 'actions', width: 'actions' },
      ]
  return (
          <section className="archive-view" aria-label={feishuOnly ? '收件箱' : '草稿箱'}>
            {isSealAdmin ? (
              <div className="inbox-scope-toolbar">
                <span className="muted">
                  {showAllAdminInboxes ? '当前显示所有人的收件箱。' : '当前只显示你自己的收件箱。'}
                </span>
                <Button onClick={() => setShowAllAdminInboxes((current) => !current)}>
                  {showAllAdminInboxes ? '返回我的收件箱' : '查看其他人的收件箱'}
                </Button>
              </div>
            ) : null}
            <div className="inbox-scope-toolbar">
              <Button disabled={Boolean(importFailureAction)} onClick={() => void toggleHiddenImportFailures()}>
                {importFailureAction?.id === 'history' ? '正在读取…' : showHiddenImportFailures ? '只看未隐藏通知' : '查看已隐藏通知'}
              </Button>
              {importFailureHistoryError ? <p role="alert">{importFailureHistoryError}</p> : null}
              {noticeRefreshError || bootstrap?.feishuImportFailuresIncomplete ? <p role="alert">{noticeRefreshError || '审批通知暂未更新，请稍后检查状态。'}</p> : null}
            </div>
            {visibleFeishuImportFailures.length > 0 ? (
              <div className="feishu-import-failures">
                <Panel
                  title={`审批通知（${visibleFeishuImportFailures.length}）`}
                  hint={isSealAdmin && showAllAdminInboxes ? '当前显示全员审批通知。' : undefined}
                >
                <div className="feishu-import-failure-list">
                  {visibleFeishuImportFailures.map((failure) => {
                    const importing = failure.status === 'queued' || failure.status === 'processing'
                    const acknowledging = acknowledgingImportFailureId === failure.id
                    return (
                      <article className={`feishu-import-failure-card${failure.outcomeCode === 'offline_only' ? ' feishu-import-failure-card--offline' : ''}`} key={failure.id}>
                        <div className="feishu-import-failure-card__heading">
                          <span>{failure.outcomeCode === 'offline_only' ? <CheckCircle2 aria-hidden="true" size={17} /> : <CircleAlert aria-hidden="true" size={17} />}</span>
                          <div>
                            <strong>{failure.outcomeCode === 'offline_only' ? '仅线下用章，未创建 Seal 任务' : failure.status === 'queued' ? '已排队，等待导入' : failure.status === 'processing' ? '正在导入，请稍候' : failure.status === 'complete' ? '导入已完成，请检查收件箱' : failure.status === 'failed' && !failure.canRetry ? '导入失败，等待自动重试' : '飞书审批导入失败'}</strong>
                            <small>审批编号 {failure.instanceCode}</small>
                          </div>
                        </div>
                        {failure.outcomeCode === 'offline_only' ? <><p>{failure.offlineStampNames?.length ? `线下章：${failure.offlineStampNames.join('、')}` : '审批仅包含线下用章。'}</p><p>请按已通过的飞书审批线下办理，无需在 Seal 重新导入；如用章方式有误，请先在飞书重新发起正确的审批。</p></> : null}
                        {!failure.status || failure.status === 'terminal' || failure.status === 'failed' ? <p>{failure.errorMessage}</p> : null}
                        <dl className="feishu-import-failure-details">
                          {isSealAdmin ? <div><dt>对应用户</dt><dd>{formatFeishuFailureIdentity(failure)}</dd></div> : null}
                          <div><dt>公司主体</dt><dd>{failure.companyName || '未识别'}</dd></div>
                          <div><dt>用印事由</dt><dd>{failure.sealReason || '未读取'}</dd></div>
                          <div><dt>尝试次数</dt><dd>{failure.attempts ?? 0} 次</dd></div>
                          <div><dt>更新时间</dt><dd>{formatSealDateTime(failure.updatedAt)}</dd></div>
                        </dl>
                        {importFailureErrors[failure.id] ? <p role="alert">{importFailureErrors[failure.id]}</p> : null}
                        <div className="feishu-import-failure-card__actions">
                          {failure.canRetry && !isReadOnlyPreviewActive() ? <Button
                            disabled={Boolean(importFailureAction)}
                            onClick={() => void actOnImportFailure(failure, 'retry')}
                          >{importFailureAction?.id === failure.id && importFailureAction.kind === 'retry' ? '正在提交…' : '重新导入'}</Button> : null}
                          <Button disabled={Boolean(importFailureAction)} onClick={() => void actOnImportFailure(failure, 'check')}>
                            {importFailureAction?.id === failure.id && importFailureAction.kind === 'check' ? '正在检查…' : '检查状态'}
                          </Button>
                          {!importing ? <Button disabled={isReadOnlyPreviewActive() || Boolean(acknowledgingImportFailureId) || Boolean(importFailureAction)} onClick={() => void acknowledgeImportFailure(failure.id)}>
                            {acknowledging ? '正在确认…' : '我知道了，隐藏提醒'}
                          </Button> : null}
                        </div>
                      </article>
                    )
                  })}
                </div>
                {failureAcknowledgeError ? (
                  <ErrorState title="未能隐藏审批提醒" message={failureAcknowledgeError} />
                ) : null}
                </Panel>
              </div>
            ) : null}
            <Panel
              title={feishuOnly ? '待办用印任务' : '草稿列表'}
              hint={feishuOnly && isSealAdmin && showAllAdminInboxes ? '拖动待办卡片到同事列，即可调整实际收件箱归属。' : undefined}
            >
              <TableToolbar
                activeFilters={activeFilters}
                label={feishuOnly ? '筛选待办任务' : '筛选草稿'}
                summary={`共 ${displayedDraftCases.length} 条`}
                onReset={activeFilters.length || sortState.key ? resetFilters : undefined}
              >
                <SearchField
                  ariaLabel={feishuOnly ? '搜索待办标题、事由、操作人、文件名' : '搜索草稿标题、事由、操作人、文件名'}
                  className="search-box"
                  clearable
                  placeholder={feishuOnly ? '搜索待办标题、事由、操作人、文件名' : '搜索草稿标题、事由、操作人、文件名'}
                  value={query}
                  onValueChange={setQuery}
                />
                <span className="muted">{feishuOnly
                  ? isSealAdmin
                    ? showAllAdminInboxes
                      ? '当前显示所有人的收件箱；下拉转交和拖动调配都会立即修改待办归属。'
                      : '只显示你自己的待办任务；需要时可查看其他人的收件箱。'
                    : '只显示飞书审批通过后推送给当前用户的待办任务；可转交给其他已开通 Seal 的同事。'
                  : '只有点击保存并离开的用印单会保留在草稿箱；删除草稿会彻底删除记录和文件。'}</span>
              </TableToolbar>
              {feishuOnly && isSealAdmin && showAllAdminInboxes ? (
                <div className="inbox-board" aria-label="全员收件箱" role="region">
                  {adminInboxGroups.map(({ user, cases: userCases }) => (
                    <section
                      aria-label={`${user.displayName}的收件箱`}
                      className={[
                        'inbox-column',
                        draggedInboxCaseId && user.eligible ? 'inbox-column--drop-ready' : '',
                        !user.eligible ? 'inbox-column--inactive' : '',
                      ].filter(Boolean).join(' ')}
                      key={user.authUserId}
                      onDragOver={(event) => {
                        if (!user.eligible) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                      }}
                      onDrop={(event) => {
                        if (!user.eligible) return
                        event.preventDefault()
                        const caseId = event.dataTransfer.getData('text/plain') || draggedInboxCaseId
                        const record = inboxCases.find((item) => item.id === caseId)
                        if (record && record.operatorAuthUserId !== user.authUserId) {
                          void transferCase(record, user.authUserId)
                        }
                      }}
                    >
                      <header className="inbox-column__header">
                        <div>
                          <strong>{user.displayName}</strong>
                          <span>{user.eligible ? 'Seal 已开通' : '当前不可接收'}</span>
                        </div>
                        <b>{userCases.length}</b>
                      </header>
                      <div className="inbox-column__cases">
                        {userCases.length > 0 ? userCases.map((record) => (
                          <article
                            aria-label={`待办 ${caseDisplayTitle(record)}`}
                            className="inbox-task-card"
                            draggable={!isSaving}
                            key={record.id}
                            onDragEnd={() => setDraggedInboxCaseId('')}
                            onDragStart={(event) => {
                              setDraggedInboxCaseId(record.id)
                              event.dataTransfer.effectAllowed = 'move'
                              event.dataTransfer.setData('text/plain', record.id)
                            }}
                          >
                            <div className="inbox-task-card__content">
                              <strong className="inbox-task-reason">{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
                              <TaskAttachmentNames attachments={taskAttachments(record)} />
                              <span>{inboxTaskStatus(record)}，{formatSealDateTime(record.updatedAt)}</span>
                            </div>
                            <div className="inbox-task-card__actions">
                              {record.operatorAuthUserId === currentAuthUserId ? (
                                <TextAction aria-label={`开始用印 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>开始用印</TextAction>
                              ) : null}
                              {transferControls(record)}
                              {canCloseTask(record) ? (
                                taskIsCompleted(record)
                                  ? <TextAction aria-label={`移出收件箱 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => void dismissCompletedTask(record)}>移出收件箱</TextAction>
                                  : <TextAction danger aria-label={`关闭任务 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => startClosingTask(record)}>关闭任务</TextAction>
                              ) : null}
                            </div>
                          </article>
                        )) : <span className="inbox-column__empty">暂无待办</span>}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
              <ScrollArea className="trada-table-scroll-area" viewportClassName="archive-table-wrap table-viewport" >
                <table className="trada-data-table archive-table">
                  <DataTableColumnGroup columns={draftColumns} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th aria-sort={tableAriaSort(sortDirectionFor('title'))}>
                        <TableSortHeader direction={sortDirectionFor('title')} label={feishuOnly ? '用印事由' : '标题'} onSort={(direction) => toggleSort('title', direction)} />
                      </th>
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
                      <th>操作人</th>
                      {feishuOnly ? null : <th>用印事由</th>}
                      <th>文件</th>
                      <th aria-sort={tableAriaSort(sortDirectionFor('updatedAt'))}>
                        <TableSortHeader direction={sortDirectionFor('updatedAt')} label="更新时间" onSort={(direction) => toggleSort('updatedAt', direction)} />
                      </th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {displayedDraftCases.length > 0 ? (
                      displayedDraftCases.map((record) => {
                        const taskStatus = inboxTaskStatus(record)
                        return (
                        <tr key={record.id}>
                          <td className="inbox-task-reason">{feishuOnly ? caseDisplayReason(record) || caseDisplayTitle(record) : caseDisplayTitle(record)}</td>
                          <td><StatusBadge indicator="icon" tone={statusTone(taskStatus)}>{taskStatus}</StatusBadge></td>
                          <td>{record.operatorDisplayName}</td>
                          {feishuOnly ? null : <td>{caseDisplayReason(record)}</td>}
                          <td><TaskAttachmentNames attachments={taskAttachments(record)} /></td>
                          <td>{formatSealDateTime(record.updatedAt)}</td>
                          <td>
                            <TableActions>
                              <TextAction aria-label={`${feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'} ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>
                                {feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'}
                              </TextAction>
                              {record.source === 'feishu' ? transferControls(record) : null}
                              {record.source === 'feishu' && canCloseTask(record) ? taskIsCompleted(record)
                                ? <TextAction aria-label={`移出收件箱 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => void dismissCompletedTask(record)}>移出收件箱</TextAction>
                                : <TextAction danger aria-label={`关闭任务 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => startClosingTask(record)}>关闭任务</TextAction> : null}
                              {canDeleteCases && record.source !== 'feishu' ? <TextAction aria-label={`删除草稿 ${caseDisplayTitle(record)}`} danger disabled={isSaving} icon={<Trash2 size={12} />} onClick={() => void deleteDraftCase(record)}>删除</TextAction> : null}
                            </TableActions>
                          </td>
                        </tr>
                        )
                      })
                    ) : (
                      <TableEmptyState
                        colSpan={feishuOnly ? 6 : 7}
                        title={feishuOnly ? '暂无待办用印任务' : '暂无草稿'}
                        action={activeFilters.length ? <TextAction onClick={resetFilters}>清空筛选</TextAction> : undefined}
                      />
                    )}
                  </tbody>
                </table>
              </ScrollArea>
              )}
            </Panel>
          </section>
  )
}
