import { useEffect, useState } from 'react'
import { CheckCircle2, ExternalLink, Landmark, Link2, ShieldAlert } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { TextAreaField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { feishuAuthorizeUrl, fetchReceiptAccountSetting, saveReceiptAccountSetting, type ExpensesSetupStatus } from '../api/client'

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
        <li className={status.identityConfigured ? 'expenses-setup-step expenses-setup-step--complete' : 'expenses-setup-step'}>
          <div className="expenses-setup-step__icon">{status.identityConfigured ? <CheckCircle2 aria-hidden="true" size={18} /> : <Link2 aria-hidden="true" size={18} />}</div>
          <div className="expenses-setup-step__content">
            <div className="expenses-setup-step__heading"><span>步骤 1</span><strong>绑定流程公司的飞书账号</strong><b>{status.identityConfigured ? '已完成' : status.connectionConfigured ? '待绑定' : '等待管理员配置'}</b></div>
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
                : <p className="expenses-setup-step__blocked">Expenses 飞书流程尚未配置，请联系平台管理员。</p>
              : !status.identityConfigured
                ? <Button icon={<Link2 size={15} />} variant="primary" onClick={() => window.location.assign(feishuAuthorizeUrl())}>绑定飞书账号</Button>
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
