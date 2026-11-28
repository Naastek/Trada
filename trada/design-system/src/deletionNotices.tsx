import { Bell, Check, RotateCcw } from 'lucide-react'
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { FloatingPopover } from './floating'
import { Button } from './controls'
import { FieldFrame } from './form'
import { Modal, ModalActions } from './surfaces'

export type DeletionNotice = {
  id: string
  recordId: string
  kind: string
  code: string | null
  label: string
  action: 'deleted' | 'restored'
  actorName: string | null
  occurredAt: string | null
  detectedAt: string
  readAt: string | null
  affectedApps: string[]
  impact: string[]
  status: 'deleted' | 'restoring' | 'restore_failed' | 'restored'
  needsRestoreBinding: boolean
  version: number
  error: string | null
}

export type DeletionNoticeFeed = { notices: DeletionNotice[]; canRestore: boolean }

export type DeletionNoticeAdapter = {
  load: (signal: AbortSignal) => Promise<DeletionNoticeFeed>
  markRead: (noticeId: string) => Promise<void>
  restore: (noticeId: string, version: number) => Promise<void>
  /** Optional explicit reconciliation path for a verified external replacement. */
  bindRestore?: (noticeId: string, version: number, externalId: string) => Promise<void>
}

type ScopedNotice = { notice: DeletionNotice; identity: string; generation: number }

function displayTime(value: string | null) {
  if (!value) return '时间待确认'
  const date = new Date(value)
  if (!Number.isFinite(date.getTime())) return '时间待确认'
  return new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short', hour12: false }).format(date)
}

function eventLabel(notice: DeletionNotice) {
  return notice.action === 'restored' ? '资料已恢复' : '资料已删除'
}

function actorLabel(notice: DeletionNotice) {
  if (notice.actorName?.trim()) return notice.actorName.trim()
  return notice.action === 'restored' ? '恢复人待确认' : '删除人待确认'
}

function statusLabel(notice: DeletionNotice) {
  if (notice.status === 'restoring') return '恢复中'
  if (notice.status === 'restore_failed') return '恢复失败'
  if (notice.status === 'restored') return '已恢复'
  return '已删除'
}

/**
 * A user-scoped, non-blocking notice surface for a caller-owned change feed.
 * Callers own endpoint selection, session handling, permissions and business wording;
 * this component only owns polling, focus refresh, display and callback lifecycle.
 */
export function DeletionNoticeCenter({
  identityKey,
  adapter,
  pollIntervalMs = 45_000,
  mobileTrigger,
}: {
  /** Stable authenticated-user identity. Changing it clears the previous user's feed. */
  identityKey: string | null | undefined
  adapter: DeletionNoticeAdapter
  pollIntervalMs?: number
  /** Optional mobile presentation; feed, unread count and actions keep one lifecycle. */
  mobileTrigger?: { label: string; icon: ReactNode }
}) {
  const [feed, setFeed] = useState<DeletionNoticeFeed | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const [restoring, setRestoring] = useState<ScopedNotice | null>(null)
  const [restoreError, setRestoreError] = useState('')
  const [restorePending, setRestorePending] = useState(false)
  const [binding, setBinding] = useState<ScopedNotice | null>(null)
  const [bindingExternalId, setBindingExternalId] = useState('')
  const [bindingError, setBindingError] = useState('')
  const [bindingPending, setBindingPending] = useState(false)
  const [bellRinging, setBellRinging] = useState(false)
  const prevUnreadRef = useRef<number | null>(null)
  const bellTimerRef = useRef<number | null>(null)
  const anchorRef = useRef<HTMLButtonElement>(null)
  const requestId = useRef(0)
  const openIdentityRef = useRef<string | null | undefined>(null)
  const feedIdentityRef = useRef<string | null | undefined>(null)
  const errorIdentityRef = useRef<string | null | undefined>(null)
  const activeIdentityRef = useRef<string | null | undefined>(identityKey)
  const identityGenerationRef = useRef(0)

  // Effects clean up after a render. Advance the generation during the render
  // that receives a different account so a late callback cannot write A's
  // result into B's feed in that gap.
  if (activeIdentityRef.current !== identityKey) {
    activeIdentityRef.current = identityKey
    identityGenerationRef.current += 1
  }

  const isActiveIdentity = (identity: string, generation: number) =>
    activeIdentityRef.current === identity && identityGenerationRef.current === generation

  const restoreVisible = Boolean(restoring && isActiveIdentity(restoring.identity, restoring.generation))
  const bindingVisible = Boolean(binding && isActiveIdentity(binding.identity, binding.generation))

  const refresh = useCallback(async (
    signal?: AbortSignal,
    target?: { identity: string; generation: number },
  ) => {
    const identity = target?.identity ?? identityKey
    const generation = target?.generation ?? identityGenerationRef.current
    if (!identity || !isActiveIdentity(identity, generation) || signal?.aborted) return
    const current = ++requestId.current
    try {
      const next = await adapter.load(signal ?? new AbortController().signal)
      if (!isActiveIdentity(identity, generation) || current !== requestId.current || signal?.aborted) return
      feedIdentityRef.current = identity
      errorIdentityRef.current = identity
      setFeed({ notices: Array.isArray(next.notices) ? next.notices : [], canRestore: next.canRestore === true })
      setError('')
    } catch {
      if (!isActiveIdentity(identity, generation) || current !== requestId.current || signal?.aborted) return
      errorIdentityRef.current = identity
      setError('资料变更通知暂时无法更新，请稍后重试。')
    }
  }, [adapter, identityKey])

  useEffect(() => {
    requestId.current += 1
    feedIdentityRef.current = null
    errorIdentityRef.current = null
    setFeed(null)
    setError('')
    openIdentityRef.current = null
    setOpen(false)
    setRestoring(null)
    setRestoreError('')
    setRestorePending(false)
    setBinding(null)
    setBindingExternalId('')
    setBindingError('')
    setBindingPending(false)
    prevUnreadRef.current = null
    setBellRinging(false)
    if (bellTimerRef.current !== null) {
      window.clearTimeout(bellTimerRef.current)
      bellTimerRef.current = null
    }
    if (!identityKey) return
    const controller = new AbortController()
    void refresh(controller.signal)
    const timer = window.setInterval(() => void refresh(), pollIntervalMs)
    const onFocus = () => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => {
      controller.abort()
      window.clearInterval(timer)
      window.removeEventListener('focus', onFocus)
      document.removeEventListener('visibilitychange', onFocus)
    }
  }, [identityKey, pollIntervalMs, refresh])

  const markRead = async (notice: DeletionNotice) => {
    if (notice.readAt) return
    const identity = identityKey
    const generation = identityGenerationRef.current
    if (!identity || !isActiveIdentity(identity, generation)) return
    try {
      await adapter.markRead(notice.id)
      if (!isActiveIdentity(identity, generation)) return
      setFeed((current) => current ? {
        ...current,
        notices: current.notices.map((item) => item.id === notice.id ? { ...item, readAt: new Date().toISOString() } : item),
      } : current)
    } catch {
      if (!isActiveIdentity(identity, generation)) return
      setError('已知晓状态保存失败，请稍后重试。')
    }
  }

  const submitRestore = async () => {
    if (!restoring || restorePending) return
    const { notice, identity, generation } = restoring
    if (!isActiveIdentity(identity, generation)) return
    setRestorePending(true)
    setRestoreError('')
    try {
      await adapter.restore(notice.id, notice.version)
      if (!isActiveIdentity(identity, generation)) return
      setRestoring(null)
      await refresh(undefined, { identity, generation })
    } catch {
      if (!isActiveIdentity(identity, generation)) return
      setRestoreError('恢复资料失败，请稍后重试。')
    } finally {
      if (!isActiveIdentity(identity, generation)) return
      setRestorePending(false)
    }
  }

  const submitRestoreBinding = async () => {
    if (!binding || bindingPending || !adapter.bindRestore) return
    const externalId = bindingExternalId.trim()
    if (!externalId) {
      setBindingError('请填写已在飞书核实的记录 ID。')
      return
    }
    const { notice, identity, generation } = binding
    if (!isActiveIdentity(identity, generation)) return
    setBindingPending(true)
    setBindingError('')
    try {
      await adapter.bindRestore(notice.id, notice.version, externalId)
      if (!isActiveIdentity(identity, generation)) return
      setBinding(null)
      setBindingExternalId('')
      await refresh(undefined, { identity, generation })
    } catch {
      if (!isActiveIdentity(identity, generation)) return
      setBindingError('核对并绑定飞书记录失败，请检查记录 ID 后重试。')
    } finally {
      if (!isActiveIdentity(identity, generation)) return
      setBindingPending(false)
    }
  }

  const hasScopedFeed = Boolean(identityKey) && feedIdentityRef.current === identityKey
  const notices = hasScopedFeed ? feed?.notices ?? [] : []
  const canRestore = hasScopedFeed && feed?.canRestore === true
  const noticePopoverOpen = Boolean(identityKey) && open && openIdentityRef.current === identityKey
  const scopedError = Boolean(identityKey) && errorIdentityRef.current === identityKey ? error : ''
  const unread = notices.filter((notice) => !notice.readAt).length

  useEffect(() => () => {
    if (bellTimerRef.current !== null) {
      window.clearTimeout(bellTimerRef.current)
      bellTimerRef.current = null
    }
  }, [])

  useEffect(() => {
    if (!hasScopedFeed) return
    const previous = prevUnreadRef.current
    prevUnreadRef.current = unread
    if (unread > 0 && (previous === null || unread > previous)) {
      setBellRinging(true)
      if (bellTimerRef.current !== null) window.clearTimeout(bellTimerRef.current)
      bellTimerRef.current = window.setTimeout(() => {
        bellTimerRef.current = null
        setBellRinging(false)
      }, 650)
    }
  }, [hasScopedFeed, unread])

  if (!identityKey) return null

  const title = unread ? `资料变更通知，${unread} 条未读` : '资料变更通知'
  return <>
    <button
      ref={anchorRef}
      type="button"
      className={`trada-deletion-notice-trigger${mobileTrigger ? ' trada-deletion-notice-trigger--mobile-label' : ''}`}
      data-bell-ringing={bellRinging ? 'true' : undefined}
      aria-label={mobileTrigger ? `${mobileTrigger.label}：${title}` : title}
      aria-expanded={noticePopoverOpen}
      onClick={() => {
        if (noticePopoverOpen) {
          openIdentityRef.current = null
          setOpen(false)
          return
        }
        openIdentityRef.current = identityKey
        setOpen(true)
        void refresh()
      }}
    >
      <Bell
        aria-hidden="true"
        size={17}
        className={[
          'trada-deletion-notice-trigger__bell',
          bellRinging ? 'trada-deletion-notice-trigger__bell--ring' : '',
          mobileTrigger ? 'trada-deletion-notice-trigger__desktop-icon' : '',
        ].filter(Boolean).join(' ')}
      />
      {mobileTrigger ? <span className="trada-deletion-notice-trigger__mobile" aria-hidden="true">{mobileTrigger.icon}{mobileTrigger.label}</span> : null}
      <span className="sr-only">{title}</span>
      {unread ? <span className="trada-deletion-notice-trigger__count" aria-hidden="true">{unread > 99 ? '99+' : unread}</span> : null}
    </button>
    {noticePopoverOpen ? <FloatingPopover
      open={open}
      onClose={() => { openIdentityRef.current = null; setOpen(false) }}
      anchorRef={anchorRef}
      placement="bottom-end"
      width={390}
      role="dialog"
      label="资料变更通知"
      initialFocus
      className="trada-deletion-notice-popover"
    >
      <div className="trada-deletion-notice-popover__header"><strong>资料变更通知</strong><Button onClick={() => void refresh()} variant="secondary">刷新</Button></div>
      {scopedError ? <p className="trada-deletion-notice-error" role="alert">{scopedError}</p> : null}
      {!scopedError && !hasScopedFeed ? <p role="status">正在读取通知。</p> : null}
      {hasScopedFeed && notices.length === 0 ? <p role="status">暂无资料变更通知。</p> : null}
      {notices.map((notice) => <article className="trada-deletion-notice" data-unread={!notice.readAt || undefined} key={notice.id}>
        <div className="trada-deletion-notice__heading"><strong>{eventLabel(notice)}</strong><span>{statusLabel(notice)}</span></div>
        <p className="trada-deletion-notice__record">{notice.code ? <><span>{notice.code}</span>{' '}</> : null}<span>{notice.label || '资料名称待确认'}</span></p>
        <p className="trada-deletion-notice__metadata"><span>{actorLabel(notice)}</span>{' '}<time dateTime={notice.occurredAt ?? undefined}>{displayTime(notice.occurredAt)}</time></p>
        {notice.impact.length ? <p>关联影响：{notice.impact.join('；')}</p> : null}
        {notice.affectedApps.length ? <p>关联应用：{notice.affectedApps.length} 个</p> : null}
        {notice.status === 'restore_failed' && notice.error ? <p className="trada-deletion-notice-error" role="alert">恢复未完成：{notice.error}</p> : null}
        <div className="trada-deletion-notice__actions">
          {!notice.readAt ? <Button icon={<Check aria-hidden="true" size={14} />} onClick={() => void markRead(notice)}>已知晓</Button> : <span>已知晓</span>}
          {canRestore && notice.needsRestoreBinding && adapter.bindRestore ? <Button icon={<RotateCcw aria-hidden="true" size={14} />} onClick={() => { if (!identityKey) return; setBindingError(''); setBindingExternalId(''); setBinding({ notice, identity: identityKey, generation: identityGenerationRef.current }) }}>核对并绑定飞书记录</Button> : null}
          {canRestore && !notice.needsRestoreBinding && notice.action === 'deleted' && (notice.status === 'deleted' || notice.status === 'restore_failed') ? <Button icon={<RotateCcw aria-hidden="true" size={14} />} onClick={() => { if (!identityKey) return; setRestoreError(''); setRestoring({ notice, identity: identityKey, generation: identityGenerationRef.current }) }}>恢复资料</Button> : null}
        </div>
      </article>)}
    </FloatingPopover> : null}
    {restoreVisible ? <Modal open title="确认恢复资料" onClose={() => { if (!restorePending) setRestoring(null) }} hideCloseButton={restorePending}>
      <p>确认恢复“{restoring?.notice.label || '这项资料'}”？没有删除快照时，系统只能恢复 Folio 留存字段；飞书编号和历史记录不保证恢复。</p>
      {restoreError ? <p className="inline-error" role="alert">{restoreError}</p> : null}
      <ModalActions align="end">
        <Button disabled={restorePending || !restoreVisible} onClick={() => setRestoring(null)}>取消</Button>
        <Button disabled={restorePending || !restoreVisible} variant="primary" onClick={() => void submitRestore()}>{restorePending && restoreVisible ? '正在恢复' : '确认恢复'}</Button>
      </ModalActions>
    </Modal> : null}
    {bindingVisible ? <Modal open title="核对并绑定飞书记录" onClose={() => { if (!bindingPending) setBinding(null) }} hideCloseButton={bindingPending}>
      <p>请先在飞书核实该记录确为本次恢复新增的记录，再填写其记录 ID。系统仅校验字段一致，不保证该记录的创建归属；确认后才会恢复关联。</p>
      <FieldFrame label="飞书记录 ID" error={bindingError || undefined}>
        <input aria-label="飞书记录 ID" autoComplete="off" disabled={bindingPending || !bindingVisible} value={bindingExternalId} onChange={(event) => setBindingExternalId(event.target.value)} />
      </FieldFrame>
      <ModalActions align="end">
        <Button disabled={bindingPending || !bindingVisible} onClick={() => setBinding(null)}>取消</Button>
        <Button disabled={bindingPending || !bindingVisible || !bindingExternalId.trim()} variant="primary" onClick={() => void submitRestoreBinding()}>{bindingPending && bindingVisible ? '正在绑定并恢复' : '确认绑定并恢复'}</Button>
      </ModalActions>
    </Modal> : null}
  </>
}
