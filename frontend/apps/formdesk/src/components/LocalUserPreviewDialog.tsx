import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { requestErrorMessage, requestJson } from '../api/client'

type PreviewUser = { id: string; name: string; username: string }

/** FormDesk administrators without a platform simulation grant keep their existing local scope. */
export function LocalUserPreviewDialog({ open, onClose, onChange }: {
  open: boolean; onClose: () => void; onChange: (id: string) => Promise<void>
}) {
  const [users, setUsers] = useState<PreviewUser[]>([])
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setSelected(''); setLoading(true); setError('')
    void requestJson<{ users: PreviewUser[] }>('/api/master-data-preferences/users', { signal: controller.signal })
      .then(payload => { if (!controller.signal.aborted) setUsers(payload.users) })
      .catch(cause => { if (!controller.signal.aborted) setError(requestErrorMessage(cause, '用户列表加载失败，请重试。')) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open])
  async function start() {
    setBusy(true); setError('')
    try { await onChange(selected); onClose() }
    catch (cause) { setError(requestErrorMessage(cause, '用户预览切换失败，请重试。')) }
    finally { setBusy(false) }
  }
  return <Modal open={open} title="只读模拟用户" onClose={onClose} closeOnBackdrop={!busy} closeOnEscape={!busy} hideCloseButton={busy}>
    {error ? <ErrorState message={error} /> : null}
    {loading ? <LoadingState message="正在加载用户…" /> : <SelectField showEmptyOption={false} label="用户" ariaLabel="预览用户" value={selected}
      emptyLabel="请选择用户" options={users.map(user => ({ value: user.id, label: user.name || user.username }))} onChange={setSelected} />}
    <ModalActions><Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={busy || loading || !selected || Boolean(error)} onClick={() => void start()}>进入只读模拟</Button></ModalActions>
  </Modal>
}
