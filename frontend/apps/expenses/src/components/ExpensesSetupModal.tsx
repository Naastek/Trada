import { useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, Link2, ShieldAlert } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { fetchFeishuStatus, type ExpensesSetupStatus, type FeishuConnection } from '../api/client'

function errorMessage(value: unknown, fallback: string) {
  return value instanceof Error ? value.message : fallback
}

export function ExpensesSetupModal({
  open,
  status,
  loading,
  error,
  isPlatformAdmin,
  onRefresh,
  onOpenFeishuSettings,
}: {
  open: boolean
  status: ExpensesSetupStatus | null
  loading: boolean
  error: string
  isPlatformAdmin: boolean
  onRefresh: () => Promise<void>
  onOpenFeishuSettings: () => void
}) {
  const [eligibleConnections, setEligibleConnections] = useState<FeishuConnection[]>([])
  const [bindableConnections, setBindableConnections] = useState<FeishuConnection[]>([])
  const [savedDefaultConnectionId, setSavedDefaultConnectionId] = useState('')
  const [defaultConnectionLoading, setDefaultConnectionLoading] = useState(false)
  const [defaultConnectionError, setDefaultConnectionError] = useState('')
  const [defaultSelectionRequired, setDefaultSelectionRequired] = useState(false)
  const [connectionOptionsLoaded, setConnectionOptionsLoaded] = useState(false)
  const [connectionOptionsRefresh, setConnectionOptionsRefresh] = useState(0)

  useEffect(() => {
    if (!open || loading || !status) return
    let cancelled = false
    setDefaultConnectionLoading(true)
    setConnectionOptionsLoaded(false)
    setDefaultConnectionError('')
    setDefaultSelectionRequired(false)
    const applyEligibleConnections = (eligible: FeishuConnection[], savedDefaultConnectionId: string) => {
      if (cancelled) return
      setEligibleConnections(eligible)
      const usable = eligible.some((connection) => connection.id === savedDefaultConnectionId)
      setDefaultSelectionRequired(eligible.length > 1 && !usable)
      setSavedDefaultConnectionId(usable ? savedDefaultConnectionId : '')
    }
    if (status.eligibleConnections) applyEligibleConnections(status.eligibleConnections.map((connection) => ({ ...connection, enabled: true, submitMode: 'review' as const })), status.defaultConnectionId ?? '')
    void fetchFeishuStatus()
      .then((next) => {
        if (cancelled) return
        const bindable = next.connections.filter((connection) => connection.enabled)
        setBindableConnections(bindable)
        const linkedConnectionIds = new Set(next.identities.map((identity) => identity.connectionId))
        const eligible = next.connections.filter((connection) => connection.enabled && linkedConnectionIds.has(connection.id))
        applyEligibleConnections(eligible, next.defaultConnectionId)
      })
      .catch((cause) => { if (!cancelled) setDefaultConnectionError(errorMessage(cause, '读取可用飞书主体失败')) })
      .finally(() => { if (!cancelled) { setDefaultConnectionLoading(false); setConnectionOptionsLoaded(true) } })
    return () => { cancelled = true }
  }, [connectionOptionsRefresh, loading, open, status])

  function retryConnectionOptions() {
    setDefaultConnectionError('')
    setConnectionOptionsLoaded(false)
    setConnectionOptionsRefresh((current) => current + 1)
  }

  const selectedDefaultConnection = eligibleConnections.find((connection) => connection.id === savedDefaultConnectionId)
  const feishuStepComplete = Boolean(selectedDefaultConnection)
  const renderBindingAction = () => {
    if (!connectionOptionsLoaded || defaultConnectionLoading) return <LoadingState message="正在读取可绑定的飞书主体..." />
    if (defaultConnectionError) return <ErrorState message={defaultConnectionError} action={<Button onClick={retryConnectionOptions}>重试</Button>} />
    if (!bindableConnections.length) {
      return isPlatformAdmin
        ? <Button icon={<ExternalLink size={15} />} onClick={onOpenFeishuSettings}>配置飞书集成</Button>
        : <p className="expenses-setup-step__blocked">飞书主体尚未配置，请联系管理员。</p>
    }
    return <><p>请在“我的飞书”中选择飞书主体，并匹配该主体内对应的飞书账号。</p><Button icon={<Link2 size={15} />} variant="primary" onClick={onOpenFeishuSettings}>前往我的飞书匹配账号</Button></>
  }

  return <Modal
    className="expenses-setup-modal"
    closeOnEscape={false}
    hideCloseButton
    open={open}
    title="完成报销设置"
    titleIcon={<ShieldAlert aria-hidden="true" size={19} />}
    onClose={() => undefined}
  >
    <p className="expenses-setup-modal__intro">首次使用报销工作台前，请选择飞书主体并匹配本人飞书账号。</p>
    {error ? <ErrorState message={error} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
    {loading ? <LoadingState message="正在检查报销配置..." /> : !status ? null : <>
      <ol className="expenses-setup-steps">
        <li className={feishuStepComplete ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{feishuStepComplete ? <CheckCircle2 aria-hidden="true" size={18} /> : <Link2 aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 1</span><strong>{defaultSelectionRequired ? '选择默认飞书主体' : '匹配飞书账号'}</strong><b>{feishuStepComplete ? '已完成' : defaultSelectionRequired ? '需要选择' : bindableConnections.length ? '待匹配' : '等待管理员配置'}</b></div>
            {status.defaultConnectionResolution === 'auto_repaired' && selectedDefaultConnection ? <div className="expenses-setup-callout"><strong>飞书主体已自动切换</strong><span>原飞书主体不可用，已切换到“{selectedDefaultConnection.name}”。</span></div> : null}
            {feishuStepComplete
              ? <p>默认飞书主体：{selectedDefaultConnection?.name}{status.identity ? `；对应飞书账号：${status.identity.feishuUserName || '已匹配账号'}` : ''}{status.identity?.adminManaged ? '（管理员配置）' : ''}</p>
              : defaultSelectionRequired
                ? <>
                  <p>请在“我的飞书”中选择日常使用的飞书主体；提交前仍可临时选择其他主体。</p>
                  {defaultConnectionError ? <ErrorState message={defaultConnectionError} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
                  {defaultConnectionLoading
                    ? <LoadingState message="正在读取可用飞书主体..." />
                    : <Button icon={<Link2 size={15} />} variant="primary" onClick={onOpenFeishuSettings}>前往我的飞书选择默认主体</Button>}
                </>
                : renderBindingAction()}
          </div>
        </li>
      </ol>
      <ModalActions align="end" className="expenses-setup-modal__actions">
        <Button disabled={loading} onClick={() => void onRefresh()}>重新检查</Button>
      </ModalActions>
    </>}
  </Modal>
}
