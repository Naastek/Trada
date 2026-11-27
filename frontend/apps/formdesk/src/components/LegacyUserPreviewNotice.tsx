import { useState } from 'react'
import { Button } from '@trada/ui/controls'
import { ErrorState } from '@trada/ui/states'
import { requestErrorMessage } from '../api/client'

export function LegacyUserPreviewNotice({ currentName, onExit }: {
  currentName: string; onExit: () => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  async function exit() {
    setBusy(true)
    setError('')
    try { await onExit() }
    catch (cause) { setError(requestErrorMessage(cause, '退出模拟失败，请重试。')) }
    finally { setBusy(false) }
  }
  return <div className="formdesk-user-preview-actions" aria-label="只读模拟状态">
    <span role="status">只读模拟：{currentName}</span>
    <Button disabled={busy} onClick={() => void exit()}>退出模拟</Button>
    {error ? <ErrorState message={error} /> : null}
  </div>
}
