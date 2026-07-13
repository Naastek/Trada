import { useCallback, useEffect, useRef, useState } from 'react'
import { fetchOperationLogs, requestErrorMessage, type OperationLogFilter } from '../api/client'
import type { OperationLogRow } from '../types'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Button, Modal, ModalActions, Stack } from './Primitives'
import { OperationLogTable } from './OperationLogTable'

export type OperationHistoryTarget = OperationLogFilter & {
  title: string
}

export function OperationHistoryDialog({
  onClose,
  target,
}: {
  onClose: () => void
  target: OperationHistoryTarget
}) {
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
      setLogs(await fetchOperationLogs({ objectType: target.objectType, objectId: target.objectId }, controller.signal))
    } catch (loadError) {
      if (!controller.signal.aborted) {
        setError(requestErrorMessage(loadError, '操作历史加载失败'))
      }
    } finally {
      if (!controller.signal.aborted) {
        setLoading(false)
      }
    }
  }, [target.objectId, target.objectType])

  useEffect(() => {
    void load()
    return () => controllerRef.current?.abort()
  }, [load])

  return (
    <Modal open title={target.title} onClose={onClose}>
      <Stack compact>
        {loading ? <LoadingState message="操作历史加载中..." /> : null}
        {error ? (
          <ErrorState
            title="操作历史加载失败"
            message={error}
            action={<Button onClick={() => void load()}>重试加载历史</Button>}
          />
        ) : null}
        {!loading && !error && logs.length === 0 ? <EmptyState title="暂无操作历史" /> : null}
        {!loading && !error && logs.length > 0 ? <OperationLogTable ariaLabel="对象操作历史" logs={logs} /> : null}
        <ModalActions align="end">
          <Button onClick={onClose}>关闭</Button>
        </ModalActions>
      </Stack>
    </Modal>
  )
}
