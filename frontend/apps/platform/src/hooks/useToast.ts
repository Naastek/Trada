import { useCallback, useState } from 'react'
import type { ToastItem, ToastTone } from '../components/toastEvents'

export function useToast() {
  const [toasts, setToasts] = useState<ToastItem[]>([])
  const pushToast = useCallback((message: string, tone: ToastTone = 'info') => {
    const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`
    setToasts((rows) => [...rows, { id, message, tone }])
    window.setTimeout(() => setToasts((rows) => rows.filter((row) => row.id !== id)), 3200)
  }, [])

  return { toasts, pushToast }
}
