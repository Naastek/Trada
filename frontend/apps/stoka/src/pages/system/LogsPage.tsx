import { useCallback, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import './logsPage.css'
import type { OperationLogRow } from '../../types'
import { fetchOperationLogActors, fetchOperationLogPage, requestErrorMessage, type OperationLogActor } from '../../api/client'
import { readCachedStokaLogsPage, writeCachedStokaLogsPage } from '../../sessionDataCache'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { TextAction, Button, ChoiceSelectControl, DataTable, Page, Panel, Modal, type DataTableColumn } from '../../components/Primitives'
import { operationLogActionLabel, operationLogActorDisplay, operationLogChangeSummary, operationLogModuleLabel, operationLogObjectSummary, operationLogReason, operationLogTime, operationLogDetails } from '../../operationLogPresentation'

function csvCell(value: unknown) {
  const text = String(value ?? '')
  const safeText = /^[=+\-@]/.test(text.trimStart()) ? `'${text}` : text
  return `"${safeText.replace(/"/g, '""')}"`
}

function downloadOperationLogs(logs: OperationLogRow[]) {
  const rows = [
    ['时间（北京时间）', '操作人', '模块', '动作', '对象', '对象编号', '变更内容', '原因'],
    ...logs.map((row) => [
      operationLogTime(row.created_at),
      operationLogActorDisplay(row),
      operationLogModuleLabel(row.object_type, row.action_type),
      operationLogActionLabel(row.action_type),
      operationLogObjectSummary(row),
      row.object_id,
      operationLogChangeSummary(row),
      operationLogReason(row.reason),
    ]),
  ]
  const csv = rows.map((row) => row.map(csvCell).join(',')).join('\n')
  const blob = new Blob([`\uFEFF${csv}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `stoka-operation-logs-${new Date().toISOString().slice(0, 10)}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export function LogsPage() {
  const [logs, setLogs] = useState<OperationLogRow[]>([])
  const [actors, setActors] = useState<OperationLogActor[]>([])
  const readNavigation = () => {
    const params = new URLSearchParams(window.location.search)
    const page = Number(params.get('logPage') ?? '1')
    return { page: Number.isSafeInteger(page) && page > 0 ? page : 1, actor: params.get('logActor') ?? '' }
  }
  const [navigation, setNavigation] = useState(readNavigation)
  const { page, actor: actorKey } = navigation
  const [total, setTotal] = useState(0)
  const [totalPages, setTotalPages] = useState(1)
  const [selectedLog, setSelectedLog] = useState<OperationLogRow | null>(null)
  const navigate = useCallback((page: number, actor: string) => {
    const url = new URL(window.location.href)
    if (page > 1) url.searchParams.set('logPage', String(page)); else url.searchParams.delete('logPage')
    if (actor) url.searchParams.set('logActor', actor); else url.searchParams.delete('logActor')
    window.history.replaceState(window.history.state, '', url)
    setNavigation({ page, actor })
  }, [])
  useEffect(() => {
    const onPopState = () => setNavigation(readNavigation())
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const controllerRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const cached = readCachedStokaLogsPage(page, actorKey)
    if (cached) {
      setLogs(cached.logs)
      setActors(cached.actors)
      setTotal(cached.total)
      setTotalPages(cached.totalPages)
      setLoading(false)
    } else {
      setLoading(true)
      setLogs([])
    }
    setError('')
    try {
      const [nextLogs, nextActors] = await Promise.all([
        fetchOperationLogPage(page, actorKey, controller.signal),
        fetchOperationLogActors(controller.signal),
      ])
      if (controller.signal.aborted) return
      if (actorKey && !nextActors.some((actor) => actor.key === actorKey)) {
        navigate(1, '')
        return
      }
      const lastPage = Math.max(1, nextLogs.pagination.totalPages)
      if (page > lastPage) { navigate(lastPage, actorKey); return }
      setLogs(nextLogs.rows)
      setTotal(nextLogs.pagination.total)
      setTotalPages(lastPage)
      setActors(nextActors)
      writeCachedStokaLogsPage(page, actorKey, {
        logs: nextLogs.rows,
        actors: nextActors,
        total: nextLogs.pagination.total,
        totalPages: lastPage,
      })
    } catch (loadError) {
      if (!controller.signal.aborted && !cached) {
        setError(requestErrorMessage(loadError, '操作日志加载失败'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [actorKey, page, navigate])

  useEffect(() => {
    void load()
    return () => controllerRef.current?.abort()
  }, [load])

  const actorOptions = actors.map((actor) => ({ value: actor.key, label: actor.label }))
  const columns = [
    { key: 'time', title: '北京时间', width: 'date', render: (row) => <span className="operation-time-cell">{operationLogTime(String(row.created_at))}</span> },
    { key: 'actor', title: '操作人', width: 'identity', render: (row) => <strong>{operationLogActorDisplay(row as unknown as OperationLogRow)}</strong> },
    { key: 'module', title: '模块', width: 'identity', render: (row) => <strong title={String(row.object_type)}>{operationLogModuleLabel(String(row.object_type), String(row.action_type))}</strong> },
    { key: 'action', title: '动作', width: 'status', render: (row) => <span className="operation-action-chip" title={String(row.action_type)}>{operationLogActionLabel(String(row.action_type))}</span> },
    { key: 'object', title: '对象', width: 'identity', render: (row) => <span className="operation-object-cell"><strong>{operationLogObjectSummary(row as unknown as OperationLogRow)}</strong><small>{String(row.object_id)}</small></span> },
    { key: 'change', title: '变更内容', width: 'wide-content', render: (row) => <span className="operation-reason-cell">{operationLogChangeSummary(row as unknown as OperationLogRow)}</span> },
    { key: 'details', title: '详情', width: 'status', render: (row) => <TextAction onClick={() => setSelectedLog(row as unknown as OperationLogRow)}>详情</TextAction> },
    { key: 'reason', title: '原因', width: 'wide-content', render: (row) => <span className="operation-reason-cell">{operationLogReason((row as unknown as OperationLogRow).reason)}</span> },
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  return (
    <Page
      title="操作日志"
      action={<Button disabled={logs.length === 0} variant="primary" icon={<Download size={15} />} onClick={() => downloadOperationLogs(logs)}>导出本页</Button>}
    >
      <Panel
        title="操作记录"
        actions={(
          <>
            <span className="muted">操作人</span>
            <ChoiceSelectControl
              ariaLabel="按操作人筛选"
              label="操作人"
              allLabel="全部操作人"
              disabled={loading}
              onSelectedValuesChange={(values) => navigate(1, values[0] ?? '')}
              options={actorOptions}
              selectedValues={actorKey ? [actorKey] : []}
              sortOptions={false}
            />
          </>
        )}
      >
        {loading ? <LoadingState message="操作日志加载中..." /> : null}
        {error ? (
          <ErrorState
            title="操作日志加载失败"
            message={error}
            action={<Button onClick={() => void load()}>重试加载操作日志</Button>}
          />
        ) : null}
        {!loading && !error && logs.length === 0 ? <EmptyState title={actorKey ? '该操作人暂无操作日志' : '暂无操作日志'} /> : null}
        {!loading && !error && logs.length > 0 ? <DataTable tableId="stoka.logs.operations" viewMode="full" viewProcessingMode="manual" resizable ariaLabel="操作日志" rows={logs as unknown as Record<string, unknown>[]} columns={columns} /> : null}
        {!error ? <div className="logs-pagination" role="navigation" aria-label="日志分页">
          <Button disabled={loading || page <= 1} onClick={() => navigate(1, actorKey)}>首页</Button>
          <Button disabled={loading || page <= 1} onClick={() => navigate(page - 1, actorKey)}>上一页</Button>
          <span aria-live="polite">第 {page} / {totalPages} 页，共 {total} 条</span>
          <Button disabled={loading || page >= totalPages} onClick={() => navigate(page + 1, actorKey)}>下一页</Button>
          <Button disabled={loading || page >= totalPages} onClick={() => navigate(totalPages, actorKey)}>末页</Button>
        </div> : null}
      </Panel>
      {selectedLog ? <Modal mobilePresentation="sheet" open title="操作记录详情" onClose={() => setSelectedLog(null)}>
        <p>{operationLogTime(selectedLog.created_at)}（北京时间），{operationLogActorDisplay(selectedLog)}，{operationLogActionLabel(selectedLog.action_type)}</p>
        <p>对象编号：{selectedLog.object_id}</p>
        <p>{operationLogChangeSummary(selectedLog)}</p>
        <p>原因：{operationLogReason(selectedLog.reason)}</p>
        <DataTable tableId="stoka.logs.detail_fields" viewMode="compact" ariaLabel="记录字段详情" rows={operationLogDetails(selectedLog)} columns={[
          { key: 'label', title: '字段', width: 'identity', render: (row) => String(row.label) },
          { key: 'before', title: '变更前', width: 'content', render: (row) => String(row.before) },
          { key: 'after', title: '变更后', width: 'content', render: (row) => String(row.after) },
        ]} />
      </Modal> : null}
    </Page>
  )
}
