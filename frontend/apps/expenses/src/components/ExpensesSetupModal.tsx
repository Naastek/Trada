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
  const [defaultConnectionLoading, setDefaultConnectionLoading] = useState(false)
  const [defaultConnectionSaving, setDefaultConnectionSaving] = useState(false)
  const [defaultConnectionError, setDefaultConnectionError] = useState('')
  const [defaultConnectionNeedsRepair, setDefaultConnectionNeedsRepair] = useState(false)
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
    setDefaultConnectionNeedsRepair(false)
    const applyEligibleConnections = (eligible: FeishuConnection[], savedDefaultConnectionId: string) => {
      if (cancelled) return
      setEligibleConnections(eligible)
      const usable = eligible.some((connection) => connection.id === savedDefaultConnectionId)
      setDefaultConnectionNeedsRepair(eligible.length > 0 && !usable)
      setDefaultConnectionId(usable ? savedDefaultConnectionId : '')
    }
    if (status.eligibleConnections) applyEligibleConnections(status.eligibleConnections.map((connection) => ({ ...connection, enabled: true, submitMode: 'review' as const })), status.defaultConnectionId ?? '')
    void fetchFeishuStatus()
      .then((next) => {
        if (cancelled) return
        const bindable = next.connections.filter((connection) => connection.enabled)
        setBindableConnections(bindable)
        setBindingConnectionId((current) => bindable.some((connection) => connection.id === current) ? current : '')
        const linkedConnectionIds = new Set(next.identities.map((identity) => identity.connectionId))
        const eligible = next.connections.filter((connection) => connection.enabled && linkedConnectionIds.has(connection.id))
        applyEligibleConnections(eligible, next.defaultConnectionId)
      })
      .catch((cause) => { if (!cancelled) setDefaultConnectionError(errorMessage(cause, '读取可用飞书连接失败')) })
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
      setDefaultConnectionNeedsRepair(false)
      await onRefresh()
    } catch (cause) {
      setDefaultConnectionError(errorMessage(cause, '保存默认报销飞书失败'))
    } finally {
      setDefaultConnectionSaving(false)
    }
  }

  return <Modal
    className="expenses-setup-modal"
    closeOnEscape={false}
    hideCloseButton
    open={open}
    title="完成报销前置配置"
    titleIcon={<ShieldAlert aria-hidden="true" size={19} />}
    onClose={() => undefined}
  >
    <p className="expenses-setup-modal__intro">首次使用报销工作台前，请完成飞书身份绑定和本人收款账户。两项全部完成后，工作台会自动开放。</p>
    {error ? <ErrorState message={error} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
    {loading ? <LoadingState message="正在检查报销配置..." /> : !status ? null : <>
      <ol className="expenses-setup-steps">
        {!status.ready && defaultConnectionNeedsRepair ? <li className="expenses-setup-step">
          <div className="expenses-setup-step__icon"><Link2 aria-hidden="true" size={18} /></div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 1</span><strong>选择默认报销飞书</strong><b>需要选择</b></div>
            <p>原默认飞书不可用。请选择一个已启用且已绑定当前账号的飞书流程；保存后仍可在提交前单独改选。</p>
            {defaultConnectionError ? <ErrorState message={defaultConnectionError} action={<Button onClick={() => void onRefresh()}>重新检查</Button>} /> : null}
            {defaultConnectionLoading ? <LoadingState message="正在读取可用飞书连接..." /> : <><NativeSelectField id="setup-default-feishu-connection" label="默认报销飞书" options={[{ value: '', label: '请选择默认报销飞书' }, ...eligibleConnections.map((connection) => ({ value: connection.id, label: connection.name }))]} value={defaultConnectionId} onChange={setDefaultConnectionId} /><Button disabled={defaultConnectionSaving || !defaultConnectionId} variant="primary" onClick={() => void saveDefaultConnection()}>{defaultConnectionSaving ? '正在保存默认飞书…' : '保存默认飞书'}</Button></>}
          </div>
        </li> : null}
        <li className={status.identityConfigured ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{status.identityConfigured ? <CheckCircle2 aria-hidden="true" size={18} /> : <Link2 aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 1</span><strong>绑定流程公司的飞书账号</strong><b>{status.identityConfigured ? '已完成' : bindableConnections.length ? '待绑定' : status.connectionConfigured ? '待绑定' : '等待管理员配置'}</b></div>
            {status.identityConfigured && status.identity
              ? <p>当前已绑定：{status.identity.feishuUserName || status.identity.feishuUserId}{status.identity.adminManaged ? '（管理员配置）' : ''}</p>
              : <p>授权会在默认浏览器打开。请确认浏览器当前登录的是流程公司对应的飞书账号。</p>}
            {!status.identityConfigured ? <div className="expenses-setup-callout">
              <strong>账号切换提示</strong>
              <span>如您在恒伟实创报销，请提前切换浏览器登录飞书至上海实创的飞书账号。</span>
            </div> : null}
            {!status.connectionConfigured
              ? isPlatformAdmin
                ? <Button icon={<ExternalLink size={15} />} onClick={onOpenFeishuSettings}>先配置飞书应用</Button>
                : !connectionOptionsLoaded || defaultConnectionLoading ? <LoadingState message="正在读取可绑定的飞书连接..." />
                : defaultConnectionError ? <ErrorState message={defaultConnectionError} action={<Button onClick={retryConnectionOptions}>重试</Button>} />
                : bindableConnections.length ? <><NativeSelectField id="setup-binding-feishu-connection" label="要绑定的飞书报销连接" options={[{ value: '', label: '请选择飞书报销连接' }, ...bindableConnections.map((connection) => ({ value: connection.id, label: connection.name }))]} value={bindingConnectionId} onChange={setBindingConnectionId} /><Button disabled={!bindingConnectionId} icon={<Link2 size={15} />} variant="primary" onClick={() => window.location.assign(feishuAuthorizeUrl(bindingConnectionId))}>绑定飞书账号</Button></> : <p className="expenses-setup-step__blocked">Expenses 飞书流程尚未配置，请联系平台管理员。</p>
              : !status.identityConfigured
                ? !connectionOptionsLoaded || defaultConnectionLoading ? <LoadingState message="正在读取可绑定的飞书连接..." />
                : defaultConnectionError ? <ErrorState message={defaultConnectionError} action={<Button onClick={retryConnectionOptions}>重试</Button>} />
                : bindableConnections.length ? <><NativeSelectField id="setup-binding-feishu-connection" label="要绑定的飞书报销连接" options={[{ value: '', label: '请选择飞书报销连接' }, ...bindableConnections.map((connection) => ({ value: connection.id, label: connection.name }))]} value={bindingConnectionId} onChange={setBindingConnectionId} /><Button disabled={!bindingConnectionId} icon={<Link2 size={15} />} variant="primary" onClick={() => window.location.assign(feishuAuthorizeUrl(bindingConnectionId))}>绑定飞书账号</Button></> : <p className="expenses-setup-step__blocked">Expenses 飞书流程尚未配置，请联系平台管理员。</p>
                : null}
          </div>
        </li>
        <li className={status.receiptAccountConfigured ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{status.receiptAccountConfigured ? <CheckCircle2 aria-hidden="true" size={18} /> : <Landmark aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 2</span><strong>填写本人收款账户</strong><b>{status.receiptAccountConfigured ? '已完成' : '待填写'}</b></div>
            <p>信息按当前 Trada 用户单独加密保存，提交费用报销时自动填入对应字段。</p>
            {receiptAccountError ? <ErrorState message={receiptAccountError} /> : null}
            {receiptAccountLoading
              ? <LoadingState message="正在加载收款账户..." />
              : <TextAreaField id="setup-receipt-account-value" label="报销款收款账户" maxLength={1000} rows={4} value={receiptAccountValue} onChange={setReceiptAccountValue} />}
            <Button disabled={receiptAccountLoading || receiptAccountSaving} icon={<Landmark size={15} />} variant={status.receiptAccountConfigured ? 'secondary' : 'primary'} onClick={() => void saveReceiptAccount()}>{receiptAccountSaving ? '正在保存…' : status.receiptAccountConfigured ? '更新收款账户' : '保存收款账户'}</Button>
          </div>
        </li>
      </ol>
      <ModalActions align="end" className="expenses-setup-modal__actions">
        <span className="expenses-setup-modal__footer">{status.ready ? '配置已完成，正在开放工作台…' : '完成两项配置后才能使用报销工作台。'}</span>
        <Button disabled={loading} onClick={() => void onRefresh()}>重新检查</Button>
      </ModalActions>
    </>}
  </Modal>
}
