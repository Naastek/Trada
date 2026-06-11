import { useCallback, useEffect, useRef, useState } from 'react'
import { ConfirmDialog } from '../components/ConfirmDialog'

type ConfirmDialogOptions = {
  title: string
  message: string
  impact?: string[]
  requiredText?: string
  confirmLabel?: string
}

export function useConfirmDialog() {
  const [dialog, setDialog] = useState<ConfirmDialogOptions | null>(null)
  const resolverRef = useRef<((confirmed: boolean) => void) | null>(null)

  const finish = useCallback((confirmed: boolean) => {
    resolverRef.current?.(confirmed)
    resolverRef.current = null
    setDialog(null)
  }, [])

  const confirm = useCallback((options: ConfirmDialogOptions) => {
    resolverRef.current?.(false)
    return new Promise<boolean>((resolve) => {
      resolverRef.current = resolve
      setDialog(options)
    })
  }, [])

  useEffect(() => () => {
    resolverRef.current?.(false)
    resolverRef.current = null
  }, [])

  const confirmDialog = dialog ? (
    <ConfirmDialog
      open
      title={dialog.title}
      message={dialog.message}
      impact={dialog.impact}
      requiredText={dialog.requiredText}
      confirmLabel={dialog.confirmLabel}
      onConfirm={() => finish(true)}
      onCancel={() => finish(false)}
    />
  ) : null

  return { confirm, confirmDialog }
}
