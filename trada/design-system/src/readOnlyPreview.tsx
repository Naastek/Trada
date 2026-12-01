import { Eye } from 'lucide-react'
import { Button, IconButton } from './controls'
import { SelectField } from './form'
import { Modal, ModalActions } from './surfaces'

/** Presentation only: callers own eligibility, session lifecycle and request authorization. */
export function SidebarPreviewAction({ onOpen, disabled = false }: { onOpen: () => void; disabled?: boolean }) {
  return <IconButton label="只读模拟用户" icon={<Eye aria-hidden="true" size={16} />} onClick={onOpen} disabled={disabled} light={false} />
}

export function ReadOnlyPreviewBanner({ targetName, actorName, expiresAt, expired = false, busy = false, error, onExit }: {
  targetName: string
  actorName: string
  expiresAt: string
  expired?: boolean
  busy?: boolean
  error?: string
  onExit: () => void
}) {
  const deadline = new Date(expiresAt)
  const time = Number.isFinite(deadline.getTime()) ? deadline.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }) : ''
  return <section className="readonly-preview-banner" aria-label="只读模拟状态">
    <div className="readonly-preview-banner__identity" role="status">
      <strong>{expired ? '只读模拟已到期' : `只读模拟：${targetName}`}</strong>
      <span className="readonly-preview-banner__session"><span>实际登录：{actorName}</span>{!expired && time ? <span><time dateTime={expiresAt}>{time}</time> 到期</span> : null}</span>
      <span>无法修改数据；密码与登录安全设置不可查看</span>
    </div>
    <Button disabled={busy} onClick={onExit}>{busy ? '正在退出…' : '退出模拟'}</Button>
    {error ? <p className="readonly-preview-banner__error" role="alert">{error}</p> : null}
  </section>
}

export function ReadOnlyPreviewDialog({ open, onClose, accounts, selectedAccountId, onSelectAccount, onStart, loading = false, busy = false, error }: {
  open: boolean
  onClose: () => void
  accounts: readonly { accountId: string; username: string; displayName: string }[]
  selectedAccountId: string
  onSelectAccount: (id: string) => void
  onStart: () => void
  loading?: boolean
  busy?: boolean
  error?: string
}) {
  const selected = accounts.some((account) => account.accountId === selectedAccountId)
  return <Modal open={open} onClose={onClose} title="只读模拟用户" className="readonly-preview-dialog" closeOnBackdrop={!busy} closeOnEscape={!busy} hideCloseButton={busy}>
    <SelectField label="用户" value={selectedAccountId} onChange={onSelectAccount}
      options={accounts.map((account) => ({ value: account.accountId, label: account.displayName ? `${account.displayName}（${account.username}）` : account.username }))}
      disabled={loading || busy} emptyLabel={loading ? '正在加载用户…' : '选择用户'} />
    <p>模拟持续 15 分钟，按目标用户权限只读查看已开通软件，无法修改数据。</p>
    <p>进入或退出将重新加载本浏览器中的应用页面，请先保存正在编辑的内容。</p>
    {!loading && accounts.length === 0 && !error ? <p role="status">没有可模拟的用户</p> : null}
    {error ? <p role="alert">{error}</p> : null}
    <ModalActions>
      <Button disabled={busy} onClick={onClose}>取消</Button>
      <Button variant="primary" disabled={loading || busy || !selected} onClick={onStart}>{busy ? '正在进入…' : '进入只读模拟'}</Button>
    </ModalActions>
  </Modal>
}
