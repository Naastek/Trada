import type { ReactNode } from 'react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, Check, ChevronDown, ChevronRight, RefreshCw, UserRound } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, SearchField, SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState, StatusBadge } from '@trada/ui/states'
import { Modal, ModalActions, Page } from '@trada/ui/surfaces'
import { DataTable, TableColumnFilter, TableFilterOptions, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Catalog, FolioRecord } from './api'
import { ApiError } from './api'
import { valueText } from './historyValue'
import { folioTasksDefaultCache } from './pageCaches'
import * as taskApi from './taskApi'

type StatusScope = '' | taskApi.FolioTaskStatus
type AssigneeScope = string
type DialogState = { task: taskApi.FolioTask; action: 'assign' | 'transfer' } | null

function initialStatus(): StatusScope {
  const value = new URLSearchParams(window.location.search).get('tasks_status')
  return value === 'unassigned' || value === 'pending' || value === 'resolved' ? value : ''
}

function initialAssignee(): AssigneeScope {
  const value = new URLSearchParams(window.location.search).get('tasks_assignee')
  return value || ''
}

const statusOptions = [
  { value: '', label: '全部状态' },
  { value: 'unassigned', label: '未分配' },
  { value: 'pending', label: '待处理' },
  { value: 'resolved', label: '已解决' },
]

function statusLabel(status: taskApi.FolioTaskStatus) {
  return status === 'unassigned' ? '未分配' : status === 'pending' ? '待处理' : '已解决'
}

function typeLabel(type: taskApi.FolioTaskType) {
  return type === 'feishu_conflict' ? '飞书同步冲突' : '应用同步异常'
}

function actionLabel(action: taskApi.FolioTaskEvent['action']) {
  return ({ created: '创建事项', assigned: '分配处理人', transferred: '转交事项', resolved: '解决事项' })[action]
}

function eventDetails(event: taskApi.FolioTaskEvent) {
  if (event.action === 'assigned' || event.action === 'transferred') {
    if (!event.details?.toAssignee) return '当时负责人未记录'
    const from = event.details.fromAssignee === null ? '未分配' : event.details.fromAssignee?.displayName || '当时负责人未记录'
    return `${from} → ${event.details.toAssignee.displayName || '未知负责人'}`
  }
  if (event.action === 'resolved') return event.details?.choice ? ({local:'保留 Folio',external:'采用飞书',folio:'采用 Folio',source:'采用来源'})[event.details.choice] : '处理方式未记录'
  return null
}

function timeLabel(value: string | null) {
  if (!value || Number.isNaN(new Date(value).getTime())) return '时间待确认'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(new Date(value))
}

function eventActorLabel(actor: taskApi.FolioTaskActor) {
  if (actor.displayName) return actor.displayName
  return actor.authUserId === 'system' || actor.authUserId.startsWith('system:') ? '系统' : '操作者未取得'
}

const projectionFieldLabels: Record<string, string> = {
  name: '名称', shortName: '简称', officialName: '产品名称', specification: '规格名称', customerName: '客户名称', productName: '产品名称',
  warehouseName: '仓库名称', receiverAddress: '收货地址', receiverName: '联系人', receiverPhone: '联系电话', region: '区域', taxId: '税号',
}

type ComparisonRow = { label: string; value: unknown; known: boolean }
type Comparison = { fieldLabel: string; rows: ComparisonRow[]; complete: boolean }

function fieldLabel(task: taskApi.FolioTask, fieldName: string, catalogs: Catalog[]) {
  const catalog = catalogs.find(item => item.key === task.recordKind)
  if (catalog?.fields.some(field => field.name === fieldName)) return fieldName
  return projectionFieldLabels[fieldName] ?? (/[\u3400-\u9fff]/.test(fieldName) ? fieldName : '资料字段')
}

function comparison(task: taskApi.FolioTask, catalogs: Catalog[]): Comparison | null {
  const values = task.underlying
  if (!values || typeof values.fieldName !== 'string' || !values.fieldName.trim()) return null
  const names = task.type === 'feishu_conflict'
    ? [{ label: '原始值', key: 'baselineValue' }, { label: 'Folio 值', key: 'localValue' }, { label: '飞书值', key: 'externalValue' }]
    : [{ label: '原始值', key: 'expected' }, { label: 'Folio 值', key: 'desired' }, { label: '来源值', key: 'current' }]
  const rows = names.map(({ label, key }) => ({ label, value: values[key as keyof taskApi.FolioTaskComparison], known: Object.hasOwn(values, key) }))
  return { fieldLabel: fieldLabel(task, values.fieldName, catalogs), rows, complete: rows.every(row => row.known) }
}

function comparisonValue(value: unknown, task: taskApi.FolioTask, fieldName: string, catalogs: Catalog[], records: FolioRecord[]) {
  const catalog = catalogs.find(item => item.key === task.recordKind)
  if (catalog?.fields.some(field => field.name === fieldName)) return valueText(value, true, fieldName, catalog, catalogs, records)
  if (value === null || value === '') return '空'
  if (typeof value === 'string' || typeof value === 'number') return String(value)
  if (typeof value === 'boolean') return value ? '是' : '否'
  return '内容待核对'
}

export function FolioTasksPage({
  header,
  boot,
  onCountsChange,
  onOpenRecord,
  onChanged,
}: {
  header?: ReactNode
  boot: Bootstrap
  onCountsChange: (counts: taskApi.TaskCounts) => void
  onOpenRecord: (id: string) => void
  onChanged: () => void
}) {
  const [query, setQuery] = useState('')
  const [status, setStatus] = useState<StatusScope>(initialStatus)
  const [assigneeScope, setAssigneeScope] = useState<AssigneeScope>(initialAssignee)
  const [initialCached] = useState(() => (!status && !assigneeScope ? folioTasksDefaultCache.read(boot.actor.authUserId) : null))
  const [tasks, setTasks] = useState<taskApi.FolioTask[]>(() => initialCached?.tasks ?? [])
  const [counts, setCounts] = useState<taskApi.TaskCounts>(() => initialCached?.counts ?? { pending: 0, unread: 0 })
  const [hasCounts, setHasCounts] = useState(() => Boolean(initialCached))
  const [cursor, setCursor] = useState<string | undefined>(() => initialCached?.nextCursor)
  const [loading, setLoading] = useState(() => !initialCached)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState<string | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [assignees, setAssignees] = useState<taskApi.TaskAssignee[]>([])
  const [assigneeId, setAssigneeId] = useState('')
  const [note, setNote] = useState('')
  const [dialogError, setDialogError] = useState('')
  const [readErrors, setReadErrors] = useState<Record<string, string>>({})
  const [pendingAction, setPendingAction] = useState<string | null>(null)
  const requestId = useRef(0)
  const assignmentRequestId = useRef(0)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const active = useRef(true)
  const reading = useRef(new Set<string>())
  useEffect(() => { active.current = true; return () => { active.current = false } }, [])

  const publishCounts = useCallback((next: taskApi.TaskCounts) => {
    setHasCounts(true)
    setCounts(next)
    onCountsChange(next)
  }, [onCountsChange])

  const assigneeOptions = useMemo(() => {
    const known = new Map<string, string>()
    tasks.forEach(task => {
      if (task.assignee?.id && task.assignee.displayName) known.set(task.assignee.id, task.assignee.displayName)
    })
    return [
      { value: '', label: '全部负责人' },
      { value: '__mine__', label: '我负责' },
      { value: '__unassigned__', label: '未分配' },
      ...Array.from(known, ([id, label]) => ({ value: id, label })),
    ]
  }, [tasks])

  useEffect(() => {
    const url = new URL(window.location.href)
    if (status) url.searchParams.set('tasks_status', status); else url.searchParams.delete('tasks_status')
    if (assigneeScope) url.searchParams.set('tasks_assignee', assigneeScope); else url.searchParams.delete('tasks_assignee')
    window.history.replaceState(null, '', `${url.pathname}${url.search}${url.hash}`)
  }, [assigneeScope, status])

  const load = useCallback(async (append = false, nextCursor?: string) => {
    const id = ++requestId.current
    const isDefault = !append && !status && !assigneeScope
    const cached = isDefault ? folioTasksDefaultCache.read(boot.actor.authUserId) : null
    const background = Boolean(cached)
    if (append) setLoadingMore(true)
    else if (!background) { setLoading(true); setError('') }
    try {
      const result = await taskApi.list({
        ...(assigneeScope === '__unassigned__' ? { status: 'unassigned' } : status ? { status } : {}),
        ...(assigneeScope && assigneeScope !== '__unassigned__' ? { assigneeAuthUserId: assigneeScope === '__mine__' ? boot.actor.authUserId : assigneeScope } : {}),
        ...(append && nextCursor ? { cursor: nextCursor } : {}),
      })
      if (requestId.current !== id) return
      if (isDefault) {
        folioTasksDefaultCache.write({ tasks: result.tasks, counts: result.counts, nextCursor: result.nextCursor }, boot.actor.authUserId)
      }
      setTasks(current => append ? [...new Map([...current, ...result.tasks].map(task => [task.id, task])).values()] : result.tasks)
      publishCounts(result.counts)
      setCursor(result.nextCursor)
    } catch (cause) {
      if (requestId.current === id && !background) setError(cause instanceof ApiError ? cause.message : '待处理事项加载失败，请重试。')
    } finally {
      if (requestId.current === id) { setLoading(false); setLoadingMore(false) }
    }
  }, [assigneeScope, boot.actor.authUserId, publishCounts, status])

  useEffect(() => { void load(); return () => { requestId.current += 1 } }, [load, refreshVersion])

  function markRead(task: taskApi.FolioTask) {
    const key = `${task.id}:${task.version}`
    if (task.readAt || reading.current.has(key)) return
    reading.current.add(key)
    setReadErrors(current => {
      const next = { ...current }
      delete next[task.id]
      return next
    })
    void taskApi.read(task.id, task.version).then(() => {
      if (active.current) setRefreshVersion(current => current + 1)
    }).catch(cause => {
      if (!active.current) return
      setReadErrors(current => ({ ...current, [task.id]: cause instanceof ApiError ? cause.message : '标记已读失败，请重试。' }))
      if (cause instanceof ApiError && cause.status === 409) setRefreshVersion(current => current + 1)
    }).finally(() => { reading.current.delete(key) })
  }

  function openTask(task: taskApi.FolioTask) {
    setExpanded(current => current === task.id ? null : task.id)
    markRead(task)
  }

  async function openAssignment(task: taskApi.FolioTask, action: 'assign' | 'transfer') {
    const id = ++assignmentRequestId.current
    setDialog({ task, action }); setAssigneeId(task.assignee?.id ?? ''); setNote(''); setDialogError('')
    try {
      const result = await taskApi.assignees(task.id)
      if (assignmentRequestId.current !== id) return
      setAssignees(result.assignees)
      if (!task.assignee?.id && result.assignees.length === 1) setAssigneeId(result.assignees[0].id)
    } catch (cause) {
      if (assignmentRequestId.current !== id) return
      setAssignees([])
      setDialogError(cause instanceof ApiError ? cause.message : '可转交人员加载失败，请重试。')
    }
  }

  function closeAssignment() {
    if (pendingAction) return
    assignmentRequestId.current += 1
    setDialog(null)
  }

  async function submitAssignment() {
    if (!dialog || !assigneeId) { setDialogError('请选择处理人。'); return }
    const operation = `${dialog.action}:${dialog.task.id}`
    if (pendingAction) return
    setPendingAction(operation); setDialogError('')
    try {
      if (dialog.action === 'assign') {
        await taskApi.assign(dialog.task.id, dialog.task.version, assigneeId, note)
      } else {
        await taskApi.transfer(dialog.task.id, dialog.task.version, assigneeId, note)
      }
      setDialog(null)
      await load()
      onChanged()
    } catch (cause) {
      setDialogError(cause instanceof ApiError ? cause.message : '处理人保存失败，请重试。')
    } finally {
      setPendingAction(null)
    }
  }

  async function resolveTask(task: taskApi.FolioTask, choice: 'local' | 'external' | 'folio' | 'source') {
    const operation = `resolve:${task.id}`
    if (pendingAction) return
    setPendingAction(operation); setError('')
    try {
      await taskApi.resolve(task.id, task.version, choice)
      await load()
      onChanged()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '事项处理失败，请重试。')
    } finally {
      setPendingAction(null)
    }
  }

  const visibleTasks = useMemo(() => {
    const needle = query.trim().toLowerCase()
    if (!needle) return tasks
    return tasks.filter(task => [
      typeLabel(task.type),
      task.label,
      task.assignee?.displayName ?? '未分配',
      statusLabel(task.status),
    ].some(part => part.toLowerCase().includes(needle)))
  }, [query, tasks])
  const hasActiveFilters = Boolean(query.trim() || status || assigneeScope)

  return <Page title="待处理事项">
    {header}
    <TableToolbar
      label="筛选待处理事项"
      summary={hasCounts ? <><strong>待处理 {counts.pending}</strong>，<span>{counts.unread ? `${counts.unread} 项未读` : '全部已读'}</span></> : <span>{loading ? '正在读取事项数量' : '事项数量未取得'}</span>}
      onReset={hasActiveFilters ? () => { setQuery(''); setStatus(''); setAssigneeScope('') } : undefined}
      actions={<Button disabled={loading} icon={<RefreshCw size={15} />} onClick={() => void load()}>刷新</Button>}
    >
      <SearchField
        ariaLabel="搜索待处理事项"
        clearable
        placeholder="搜索事项类型、资料或负责人"
        size="compact"
        value={query}
        onValueChange={setQuery}
      />
    </TableToolbar>
    <div className="folio-tasks__head" role="group" aria-label="待处理事项列筛选">
      <span>事项类型</span>
      <span className="folio-tasks__head-cell">
        <span>关联资料 / 负责人</span>
        <TableColumnFilter active={Boolean(assigneeScope)} label="负责人">
          <TableFilterOptions
            allLabel="全部负责人"
            label="负责人"
            options={assigneeOptions.filter(option => option.value !== '')}
            sortOptions={false}
            value={assigneeScope}
            onChange={(value) => {
              setAssigneeScope(value)
              if (value === '__unassigned__') setStatus('unassigned')
            }}
          />
        </TableColumnFilter>
      </span>
      <span className="folio-tasks__head-cell">
        <span>处理状态</span>
        <TableColumnFilter active={Boolean(status)} label="处理状态">
          <TableFilterOptions
            allLabel="全部状态"
            label="处理状态"
            options={statusOptions.filter(option => option.value !== '')}
            sortOptions={false}
            value={status}
            onChange={(value) => {
              const next = value as StatusScope
              setStatus(next)
              if (assigneeScope === '__unassigned__' && next !== 'unassigned') setAssigneeScope('')
            }}
          />
        </TableColumnFilter>
      </span>
    </div>
    {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {loading && visibleTasks.length === 0 ? <LoadingState message="正在加载待处理事项" /> : null}
    {!loading && !error && visibleTasks.length === 0 ? <EmptyState title="暂无待处理事项" message="当前筛选条件下没有需要处理的事项。" /> : null}
    <ol className="folio-tasks__list" aria-label="待处理事项列表">{visibleTasks.map(task => {
      const open = expanded === task.id
      const resolving = pendingAction === `resolve:${task.id}`
      const taskComparison = comparison(task, boot.catalogs)
      return <li className={task.readAt ? 'folio-task' : 'folio-task folio-task--unread'} key={task.id}>
        <div className="folio-task__summary">
          <button aria-expanded={open} className="folio-task__toggle" type="button" onClick={() => openTask(task)}>{open ? <ChevronDown size={16} /> : <ChevronRight size={16} />}<span><strong>{typeLabel(task.type)}</strong></span></button>
          <div className="folio-task__subject"><strong>{task.label}</strong><span>{task.assignee?.displayName || '未分配'}，更新于 {timeLabel(task.updatedAt)}</span></div>
          <StatusBadge indicator="icon" tone={task.status === 'resolved' ? 'ok' : task.status === 'pending' ? 'warning' : 'neutral'}>{statusLabel(task.status)}</StatusBadge>
        </div>
        {open ? <div className="folio-task__details">
          <dl><div><dt>负责人</dt><dd>{task.assignee?.displayName || '未分配'}</dd></div><div><dt>创建时间</dt><dd>{timeLabel(task.createdAt)}</dd></div>{task.resolvedAt ? <div><dt>解决时间</dt><dd>{timeLabel(task.resolvedAt)}</dd></div> : null}</dl>
          {task.recordId ? <TextAction onClick={() => onOpenRecord(task.recordId!)}>查看关联资料</TextAction> : null}
          {taskComparison ? <section className="folio-task__comparison"><h2>冲突值对照</h2><DataTable
            ariaLabel="冲突值对照"
            columns={[
              { key: 'field', title: '字段', width: 'identity', isRowHeader: true, render: (row: { fieldLabel: string; rows: typeof taskComparison.rows }) => row.fieldLabel },
              ...taskComparison.rows.map((_row, index) => ({
                key: `value-${index}`,
                title: index === 0 ? '原始值' : index === 1 ? 'Folio 值' : (task.type === 'feishu_conflict' ? '飞书值' : '来源值'),
                width: 'content' as const,
                render: (entry: { fieldLabel: string; rows: typeof taskComparison.rows }) => {
                  const cell = entry.rows[index]
                  return cell?.known ? comparisonValue(cell.value, task, task.underlying!.fieldName!, boot.catalogs, boot.records) : '未取得'
                },
              })),
            ] satisfies DataTableColumn<{ fieldLabel: string; rows: typeof taskComparison.rows }>[]}
            rowKey={(row) => row.fieldLabel}
            rows={[{ fieldLabel: taskComparison.fieldLabel, rows: taskComparison.rows }]}
            stickyFirstColumn
            tableClassName="folio-history__table"
            viewportClassName="folio-history__table-wrap"
          />{!taskComparison.complete ? <p className="inline-error">未取得完整的冲突值，暂不能裁决。</p> : null}</section> : task.status !== 'resolved' ? <p className="inline-error">未取得可核对的冲突值，暂不能裁决。</p> : null}
          <section className="folio-task__events"><h2>流转记录</h2><ol>{task.events.map(event => <li key={event.id}><strong>{actionLabel(event.action)}</strong><span>{eventActorLabel(event.actor)}，{timeLabel(event.createdAt)}</span>{eventDetails(event) ? <span>{eventDetails(event)}</span> : null}{event.note ? <p>{event.note}</p> : null}</li>)}</ol></section>
          {readErrors[task.id] ? <p className="inline-error">{readErrors[task.id]} <TextAction onClick={() => markRead(task)}>重试</TextAction></p> : null}
          {task.status !== 'resolved' ? <div className="folio-task__actions">
            {task.status === 'unassigned' ? <Button disabled={Boolean(pendingAction)} icon={<UserRound size={15} />} onClick={() => void openAssignment(task, 'assign')}>分配处理人</Button> : <Button disabled={Boolean(pendingAction)} icon={<ArrowRightLeft size={15} />} onClick={() => void openAssignment(task, 'transfer')}>转交</Button>}
            {boot.actor.canEdit && !(boot.masterDataMode === 'primary' && task.type === 'feishu_conflict') ? task.type === 'feishu_conflict' ? <><Button disabled={Boolean(pendingAction) || !taskComparison?.complete} onClick={() => void resolveTask(task, 'local')}>{resolving ? '正在处理…' : '保留 Folio'}</Button><Button disabled={Boolean(pendingAction) || !taskComparison?.complete} variant="primary" onClick={() => void resolveTask(task, 'external')}>{resolving ? '正在处理…' : '采用飞书'}</Button></> : <><Button disabled={Boolean(pendingAction) || !taskComparison?.complete} onClick={() => void resolveTask(task, 'folio')}>{resolving ? '正在处理…' : '采用 Folio'}</Button>{boot.masterDataMode !== 'primary' ? <Button disabled={Boolean(pendingAction) || !taskComparison?.complete} variant="primary" onClick={() => void resolveTask(task, 'source')}>{resolving ? '正在处理…' : '采用来源'}</Button> : null}</> : null}
          </div> : null}
        </div> : null}
      </li>
    })}</ol>
    {cursor ? <Button disabled={loadingMore} onClick={() => void load(true, cursor)}>{loadingMore ? '正在加载…' : '加载更多'}</Button> : null}
    {dialog ? <Modal open title={dialog.action === 'assign' ? '分配处理人' : '转交事项'} onClose={closeAssignment}>
      <SelectField label="处理人" options={[{ value: '', label: '请选择' }, ...assignees.flatMap(item => item.displayName ? [{ value: item.id, label: item.displayName }] : [])]} sortOptions={false} value={assigneeId} onChange={setAssigneeId} />
      <Field label="备注" placeholder="可选，说明转交原因" value={note} onChange={setNote} />
      {dialogError ? <p className="inline-error">{dialogError}</p> : null}
      <ModalActions align="end"><Button disabled={Boolean(pendingAction)} onClick={closeAssignment}>取消</Button><Button disabled={Boolean(pendingAction) || !assigneeId} icon={<Check size={15} />} variant="primary" onClick={() => void submitAssignment()} loading={Boolean(pendingAction)}>{dialog.action === 'assign' ? '确认分配' : '确认转交'}</Button></ModalActions>
    </Modal> : null}
  </Page>
}
