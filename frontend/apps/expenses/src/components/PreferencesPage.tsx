import { useCallback, useEffect, useRef, useState } from 'react'
import { Save } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { TextAreaField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import {
  fetchFeishuStatus,
  fetchReceiptAccountSetting,
  saveReceiptAccountSetting,
  type FeishuStatus,
  type ReceiptAccountSetting,
} from '../api/client'
import { requestErrorMessage } from '../errorMessage'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { dispatchExpensesToast } from './toastEvents'

function message(value: unknown, fallback: string) {
  return requestErrorMessage(value, fallback)
}

export function PreferencesPage({ authUserId = null, onDirtyChange }: { authUserId?: string | null; onDirtyChange?: (dirty: boolean) => void }) {
  const [cachedReceipt] = useState(() => readCachedExpensesEndpoint<{ setting: ReceiptAccountSetting }>(authUserId, '/api/feishu/receipt-account')?.data.setting ?? null)
  const [cachedFeishu] = useState(() => readCachedExpensesEndpoint<FeishuStatus>(authUserId, '/api/feishu/status')?.data ?? null)
  const [receiptValue, setReceiptValue] = useState(() => cachedReceipt?.value ?? '')
  const [receiptBaseline, setReceiptBaseline] = useState(() => cachedReceipt?.value ?? '')
  const [receiptLoading, setReceiptLoading] = useState(() => cachedReceipt === null)
  const [receiptSaving, setReceiptSaving] = useState(false)
  const [receiptError, setReceiptError] = useState('')
  const receiptLoadedRef = useRef(cachedReceipt !== null)

  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(() => cachedFeishu)
  const [feishuLoading, setFeishuLoading] = useState(() => cachedFeishu === null)
  const [feishuError, setFeishuError] = useState('')
  const feishuLoadedRef = useRef(cachedFeishu !== null)

  const dirty = receiptValue !== receiptBaseline
  const dirtyRef = useRef(dirty)
  useEffect(() => { dirtyRef.current = dirty }, [dirty])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  const loadReceiptAccount = useCallback(async (silent = false) => {
    const showLoading = !silent && !receiptLoadedRef.current
    if (showLoading) setReceiptLoading(true)
    if (!silent) setReceiptError('')
    try {
      const result = await fetchReceiptAccountSetting()
      receiptLoadedRef.current = true
      if (!dirtyRef.current) setReceiptValue(result.setting.value)
      setReceiptBaseline(result.setting.value)
      setReceiptError('')
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/receipt-account', result)
    } catch (cause) {
      if (!receiptLoadedRef.current || !silent) setReceiptError(message(cause, '收款账户加载失败'))
    } finally {
      if (showLoading) setReceiptLoading(false)
    }
  }, [authUserId])

  const loadFeishuStatus = useCallback(async (silent = false) => {
    const showLoading = !silent && !feishuLoadedRef.current
    if (showLoading) setFeishuLoading(true)
    if (!silent) setFeishuError('')
    try {
      const next = await fetchFeishuStatus()
      feishuLoadedRef.current = true
      setFeishuStatus(next)
      setFeishuError('')
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/status', next)
    } catch (cause) {
      if (!feishuLoadedRef.current || !silent) setFeishuError(message(cause, '默认报销流程加载失败'))
    } finally {
      if (showLoading) setFeishuLoading(false)
    }
  }, [authUserId])

  useEffect(() => {
    void loadReceiptAccount(receiptLoadedRef.current)
    void loadFeishuStatus(feishuLoadedRef.current)
  }, [loadFeishuStatus, loadReceiptAccount])

  async function saveReceiptAccount() {
    if (!dirty || receiptSaving) return
    setReceiptSaving(true)
    setReceiptError('')
    try {
      const result = await saveReceiptAccountSetting(receiptValue)
      receiptLoadedRef.current = true
      setReceiptValue(result.setting.value)
      setReceiptBaseline(result.setting.value)
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/receipt-account', result)
      dispatchExpensesToast('收款账户已保存。', 'success')
    } catch (cause) {
      setReceiptError(message(cause, '收款账户保存失败'))
    } finally {
      setReceiptSaving(false)
    }
  }

  const enabledConnections = (feishuStatus?.connections ?? []).filter((entry) => entry.enabled)
  const currentDefault = enabledConnections.find((entry) => entry.id === feishuStatus?.defaultConnectionId) ?? enabledConnections[0]
  const currentBound = Boolean(currentDefault && (feishuStatus?.identities ?? []).some((identity) => identity.connectionId === currentDefault.id))

  return (
    <div className="stack">
      <Panel
        title="收款账户"
        titleHint="该设置仅属于当前用户。请完整保留三行格式，提交飞书审批时会自动填入“报销款收款账户”。"
      >
        {receiptError ? (
          <ErrorState
            message={receiptError}
            action={receiptLoading ? undefined : <Button onClick={() => void loadReceiptAccount()}>重试</Button>}
          />
        ) : null}
        {receiptLoading ? (
          <LoadingState message="正在加载收款账户…" />
        ) : (
          <div className="stack stack--compact">
            <TextAreaField
              id="preferences-receipt-account"
              label="报销款收款账户"
              maxLength={1000}
              rows={6}
              value={receiptValue}
              onChange={setReceiptValue}
            />
            <div className="pdf-export-settings__footer">
              <div>{dirty ? <span>有未保存修改</span> : null}</div>
              <Button
                disabled={receiptSaving || !dirty}
                icon={<Save size={15} />}
                loading={receiptSaving}
                variant="primary"
                onClick={() => void saveReceiptAccount()}
              >
                保存收款账户
              </Button>
            </div>
          </div>
        )}
      </Panel>

      <Panel
        title="默认报销流程"
        titleHint="当前统一使用以下飞书报销审批流程。"
      >
        {feishuError ? (
          <ErrorState
            message={feishuError}
            action={feishuLoading ? undefined : <Button onClick={() => void loadFeishuStatus()}>重试</Button>}
          />
        ) : null}
        {feishuLoading ? (
          <LoadingState message="正在加载报销流程…" />
        ) : currentDefault ? (
          <div className="stack stack--compact">
            <p className="muted">
              当前默认报销流程：<strong>{currentDefault.name}</strong>
              {currentDefault.approvalName ? `（${currentDefault.approvalName}）` : ''}
            </p>
            {!currentBound ? (
              <p className="muted">尚未绑定本人飞书账号，请点击左下角个人头像菜单 →「飞书账号」完成绑定后再提交审批。</p>
            ) : null}
          </div>
        ) : (
          <EmptyState message="尚未配置可用的飞书连接，请联系系统管理员。" />
        )}
      </Panel>
    </div>
  )
}
