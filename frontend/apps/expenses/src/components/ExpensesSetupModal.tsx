import { useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, Landmark, Link2, ShieldAlert } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { NativeSelectField, TextAreaField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { feishuAuthorizeUrl, fetchFeishuStatus, fetchReceiptAccountSetting, saveDefaultFeishuConnection, saveReceiptAccountSetting, type ExpensesSetupStatus, type FeishuConnection } from '../api/client'

function errorMessage(value: unknown, fallback: string) {
  return value instanceof Error ? value.message : fallback
}

function bindButtonLabel(connectionName: string) {
  return connectionName.endsWith('飞书') ? `绑定${connectionName}账号` : `绑定${connectionName}飞书账号`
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
  const [receiptAccountValue, setReceiptAccountValue] = useState('')
  const [receiptAccountLoading, setReceiptAccountLoading] = useState(false)
  const [receiptAccountSaving, setReceiptAccountSaving] = useState(false)
  const [receiptAccountError, setReceiptAccountError] = useState('')
  const [eligibleConnections, setEligibleConnections] = useState<FeishuConnection[]>([])
  const [bindableConnections, setBindableConnections] = useState<FeishuConnection[]>([])
  const [bindingConnectionId, setBindingConnectionId] = useState('')
  const [defaultConnectionId, setDefaultConnectionId] = useState('')
  const [savedDefaultConnectionId, setSavedDefaultConnectionId] = useState('')
  const [defaultConnectionLoading, setDefaultConnectionLoading] = useState(false)
  const [defaultConnectionSaving, setDefaultConnectionSaving] = useState(false)
  const [defaultConnectionError, setDefaultConnectionError] = useState('')
  const [defaultSelectionRequired, setDefaultSelectionRequired] = useState(false)
  const [connectionOptionsLoaded, setConnectionOptionsLoaded] = useState(false)
  const [connectionOptionsRefresh, setConnectionOptionsRefresh] = useState(0)

  useEffect(() => {
    if (!open || loading || !status) return
    let cancelled = false
    setReceiptAccountLoading(true)
    setReceiptAccountError('')
    void fetchReceiptAccountSetting()
      .then(({ setting }) => {
        if (!cancelled) setReceiptAccountValue(setting.value)
      })
      .catch((cause) => {
        if (!cancelled) setReceiptAccountError(errorMessage(cause, '收款账户设置加载失败'))
      })
      .finally(() => {
        if (!cancelled) setReceiptAccountLoading(false)
      })
    return () => { cancelled = true }
  }, [loading, open, status])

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
      setDefaultConnectionId(usable ? savedDefaultConnectionId : '')
    }
    if (status.eligibleConnections) applyEligibleConnections(status.eligibleConnections.map((connection) => ({ ...connection, enabled: true, submitMode: 'review' as const })), status.defaultConnectionId ?? '')
    void fetchFeishuStatus()
      .then((next) => {
        if (cancelled) return
        const bindable = next.connections.filter((connection) => connection.enabled)
        setBindableConnections(bindable)
        setBindingConnectionId((current) => bindable.some((connection) => connection.id === current) ? current : bindable.length === 1 ? bindable[0]!.id : '')
        const linkedConnectionIds = new Set(next.identities.map((identity) => identity.connectionId))
        const eligible = next.connections.filter((connection) => connection.enabled && linkedConnectionIds.has(connection.id))
        applyEligibleConnections(eligible, next.defaultConnectionId)
      })
      .catch((cause) => { if (!cancelled) setDefaultConnectionError(errorMessage(cause, '读取可用报销流程失败')) })
      .finally(() => { if (!cancelled) { setDefaultConnectionLoading(false); setConnectionOptionsLoaded(true) } })
    return () => { cancelled = true }
  }, [connectionOptionsRefresh, loading, open, status])

  function retryConnectionOptions() {
    setDefaultConnectionError('')
    setConnectionOptionsLoaded(false)
    setConnectionOptionsRefresh((current) => current + 1)
  }

  async function saveReceiptAccount() {
    if (receiptAccountSaving) return
    setReceiptAccountSaving(true)
    setReceiptAccountError('')
    try {
      const result = await saveReceiptAccountSetting(receiptAccountValue)
      setReceiptAccountValue(result.setting.value)
      await onRefresh()
    } catch (cause) {
      setReceiptAccountError(errorMessage(cause, '收款账户设置保存失败'))
    } finally {
      setReceiptAccountSaving(false)
    }
  }

  async function saveDefaultConnection() {
    if (!defaultConnectionId || defaultConnectionSaving) return
    setDefaultConnectionSaving(true)
    setDefaultConnectionError('')
    try {
      await saveDefaultFeishuConnection(defaultConnectionId)
      setDefaultSelectionRequired(false)
      setSavedDefaultConnectionId(defaultConnectionId)
      await onRefresh()
    } catch (cause) {
      setDefaultConnectionError(errorMessage(cause, '保存默认报销流程失败'))
    } finally {
      setDefaultConnectionSaving(false)
    }
  }

  const selectedDefaultConnection = eligibleConnections.find((connection) => connection.id === savedDefaultConnectionId)
  const feishuStepComplete = Boolean(selectedDefaultConnection)
  const renderBindingAction = () => {
    if (!connectionOptionsLoaded || defaultConnectionLoading) return <LoadingState message="正在读取可绑定的报销流程..." />
    if (defaultConnectionError) return <ErrorState message={defaultConnectionError} action={<Button onClick={retryConnectionOptions}>重试</Button>} />
    if (!bindableConnections.length) {
      return isPlatformAdmin
        ? <Button icon={<ExternalLink size={15} />} onClick={onOpenFeishuSettings}>配置报销流程</Button>
        : <p className="expenses-setup-step__blocked">报销流程尚未配置，请联系管理员。</p>
    }
    if (bindableConnections.length === 1) {
      const connection = bindableConnections[0]!
      return <><p>将前往飞书完成授权。请确认当前登录的是“{connection.name}”对应的账号。</p><Button icon={<Link2 size={15} />} variant="primary" onClick={() => window.location.assign(feishuAuthorizeUrl(connection.id))}>{bindButtonLabel(connection.name)}</Button></>
    }
    return <><p>将前往飞书完成授权。请选择流程，并确认当前登录的是对应的飞书账号。</p><NativeSelectField id="setup-binding-feishu-connection" label="报销流程" options={[{ value: '', label: '请选择报销流程' }, ...bindableConnections.map((connection) => ({ value: connection.id, label: connection.name }))]} value={bindingConnectionId} onChange={setBindingConnectionId} /><Button disabled={!bindingConnectionId} icon={<Link2 size={15} />} variant="primary" onClick={() => window.location.assign(feishuAuthorizeUrl(bindingConnectionId))}>绑定飞书账号</Button></>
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
    <p className="expenses-setup-modal__intro">首次使用报销工作台前，请绑定飞书账号并填写本人收款账户。</p>
    {error ? <ErrorState message={error} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
    {loading ? <LoadingState message="正在检查报销配置..." /> : !status ? null : <>
      <ol className="expenses-setup-steps">
        <li className={feishuStepComplete ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{feishuStepComplete ? <CheckCircle2 aria-hidden="true" size={18} /> : <Link2 aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 1</span><strong>{defaultSelectionRequired ? '选择默认报销流程' : '绑定飞书账号'}</strong><b>{feishuStepComplete ? '已完成' : defaultSelectionRequired ? '需要选择' : bindableConnections.length ? '待绑定' : '等待管理员配置'}</b></div>
            {status.defaultConnectionResolution === 'auto_repaired' && selectedDefaultConnection ? <div className="expenses-setup-callout"><strong>报销流程已自动切换</strong><span>原报销流程不可用，已切换到“{selectedDefaultConnection.name}”。</span></div> : null}
            {feishuStepComplete
              ? <p>默认报销流程：{selectedDefaultConnection?.name}{status.identity ? `；飞书账号：${status.identity.feishuUserName || '已绑定账号'}` : ''}{status.identity?.adminManaged ? '（管理员配置）' : ''}</p>
              : defaultSelectionRequired
                ? <>
                  <p>请选择日常使用的默认报销流程；提交前仍可临时选择其他流程。</p>
                  {defaultConnectionError ? <ErrorState message={defaultConnectionError} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
                  {defaultConnectionLoading ? <LoadingState message="正在读取可用报销流程..." /> : <>
                    <NativeSelectField id="setup-default-feishu-connection" label="默认报销流程" options={[{ value: '', label: '请选择默认报销流程' }, ...eligibleConnections.map((connection) => ({ value: connection.id, label: connection.name }))]} value={defaultConnectionId} onChange={setDefaultConnectionId} />
                    <Button disabled={defaultConnectionSaving || !defaultConnectionId} variant="primary" onClick={() => void saveDefaultConnection()}>{defaultConnectionSaving ? '正在保存默认流程…' : '保存默认流程'}</Button>
                  </>}
                </>
                : renderBindingAction()}
          </div>
        </li>
        <li className={status.receiptAccountConfigured ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{status.receiptAccountConfigured ? <CheckCircle2 aria-hidden="true" size={18} /> : <Landmark aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 2</span><strong>填写本人收款账户</strong><b>{status.receiptAccountConfigured ? '已完成' : '待填写'}</b></div>
            <p>仅用于本人的报销，不会与其他账号共享；提交时自动填入对应字段。</p>
            {receiptAccountError ? <ErrorState message={receiptAccountError} /> : null}
            {receiptAccountLoading
              ? <LoadingState message="正在加载收款账户..." />
              : <TextAreaField id="setup-receipt-account-value" label="报销款收款账户" maxLength={1000} rows={4} value={receiptAccountValue} onChange={setReceiptAccountValue} />}
            <Button disabled={receiptAccountLoading || receiptAccountSaving} icon={<Landmark size={15} />} variant={status.receiptAccountConfigured ? 'secondary' : 'primary'} onClick={() => void saveReceiptAccount()}>{receiptAccountSaving ? '正在保存…' : status.receiptAccountConfigured ? '更新收款账户' : '保存收款账户'}</Button>
          </div>
        </li>
      </ol>
      <ModalActions align="end" className="expenses-setup-modal__actions">
        <Button disabled={loading} onClick={() => void onRefresh()}>重新检查</Button>
      </ModalActions>
    </>}
  </Modal>
}
