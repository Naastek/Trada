import { useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { requestErrorMessage, requestJson } from '../api/client'

export type PreferenceUser = { id: string; name: string; username: string }

export function UserPreviewControl({ currentId, currentName, onChange }: {
  currentId: string; currentName: string; onChange: (id: string) => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [users, setUsers] = useState<PreferenceUser[]>([])
  const [selected, setSelected] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true)
    setError('')
    void requestJson<{ users: PreferenceUser[] }>('/api/master-data-preferences/users', { signal: controller.signal })
      .then(payload => { if (!controller.signal.aborted) setUsers(payload.users) })
      .catch(cause => { if (!controller.signal.aborted) setError(requestErrorMessage(cause, '用户列表加载失败，请重试。')) })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open])
  async function change(id: string) {
    setBusy(true)
    setError('')
    try { await onChange(id); setOpen(false) }
    catch (cause) { setError(requestErrorMessage(cause, '用户预览切换失败，请重试。')) }
    finally { setBusy(false) }
  }
  return <>
    <div className="formdesk-user-preview-actions" aria-label="用户界面预览">
      {currentId ? <span role="status">只读预览：{currentName}</span> : null}
      <Button disabled={busy} onClick={() => { setSelected(currentId); setOpen(true) }}>切换用户视角</Button>
      {currentId ? <Button disabled={busy} onClick={() => void change('')}>退出预览</Button> : null}
      {error && !open ? <ErrorState message={error} /> : null}
    </div>
    <Modal open={open} title="切换用户视角" onClose={() => { if (!busy) setOpen(false) }}>
      {error ? <ErrorState message={error} /> : null}
      {loading ? <LoadingState message="正在加载用户…" /> : <SelectField label="用户" ariaLabel="预览用户" value={selected}
        emptyLabel="请选择用户" options={users.map(user => ({ value: user.id, label: user.name || user.username }))}
        onChange={setSelected} />}
      <ModalActions><Button disabled={busy} onClick={() => setOpen(false)}>取消</Button>
        <Button variant="primary" disabled={busy || loading || !selected || Boolean(error)} onClick={() => void change(selected)}>预览界面</Button></ModalActions>
    </Modal>
  </>
}
