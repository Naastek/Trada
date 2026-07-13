import { useCallback, useEffect, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import { operationActorLabel, type OperationLogRow } from '../../types'
import { fetchOperationLogs, requestErrorMessage } from '../../api/client'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Button, Page, Panel } from '../../components/Primitives'
import { OperationLogTable } from '../../components/OperationLogTable'

function csvCell(value: unknown) {
  return `"${String(value ?? '').replace(/"/g, '""')}"`
}

function downloadOperationLogs(logs: OperationLogRow[]) {
  const rows = [
    ['时间', '操作人', '动作', '对象类型', '对象 ID', '原因'],
    ...logs.map((row) => [
      row.created_at.slice(0, 19).replace('T', ' '),
      operationActorLabel(row),
      row.action_type,
      row.object_type,
      row.object_id,
      row.reason ?? '-',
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
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const controllerRef = useRef<AbortController | null>(null)

  const load = useCallback(async () => {
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    setLoading(true)
    setError('')
    try {
      setLogs(await fetchOperationLogs(undefined, controller.signal))
    } catch (loadError) {
      if (!controller.signal.aborted) {
        setError(requestErrorMessage(loadError, '操作日志加载失败'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [])

  useEffect(() => {
    void load()
    return () => controllerRef.current?.abort()
  }, [load])

  return (
    <Page
      title="操作日志"
      action={<Button disabled={logs.length === 0} variant="primary" icon={<Download size={15} />} onClick={() => downloadOperationLogs(logs)}>导出日志</Button>}
    >
      <Panel title="当前账号可访问范围内最近 300 条" titleHint="按发生时间倒序展示，保留操作语义、对象和原因。">
        {loading ? <LoadingState message="操作日志加载中..." /> : null}
        {error ? (
          <ErrorState
            title="操作日志加载失败"
            message={error}
            action={<Button onClick={() => void load()}>重试加载操作日志</Button>}
          />
        ) : null}
        {!loading && !error && logs.length === 0 ? <EmptyState title="暂无操作日志" /> : null}
        {!loading && !error && logs.length > 0 ? <OperationLogTable logs={logs} /> : null}
      </Panel>
    </Page>
  )
}
