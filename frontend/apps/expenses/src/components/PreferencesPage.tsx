import { useCallback, useEffect, useState } from 'react'
import { Save } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { SelectField, TextAreaField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState, SuccessState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import {
  fetchFeishuStatus,
  fetchReceiptAccountSetting,
  saveDefaultFeishuConnection,
  saveReceiptAccountSetting,
  type FeishuStatus,
} from '../api/client'
import { requestErrorMessage } from '../errorMessage'
import { dispatchExpensesToast } from './toastEvents'

function message(value: unknown, fallback: string) {
  return requestErrorMessage(value, fallback)
}

export function PreferencesPage({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [receiptValue, setReceiptValue] = useState('')
  const [receiptBaseline, setReceiptBaseline] = useState('')
  const [receiptLoading, setReceiptLoading] = useState(true)
  const [receiptSaving, setReceiptSaving] = useState(false)
  const [receiptError, setReceiptError] = useState('')

  const [feishuStatus, setFeishuStatus] = useState<FeishuStatus | null>(null)
  const [feishuLoading, setFeishuLoading] = useState(true)
  const [feishuSaving, setFeishuSaving] = useState(false)
  const [feishuError, setFeishuError] = useState('')
  const [feishuNotice, setFeishuNotice] = useState('')

  const dirty = receiptValue !== receiptBaseline
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  const loadReceiptAccount = useCallback(async () => {
    setReceiptLoading(true)
    setReceiptError('')
    try {
      const result = await fetchReceiptAccountSetting()
      setReceiptValue(result.setting.value)
      setReceiptBaseline(result.setting.value)
    } catch (cause) {
      setReceiptError(message(cause, '收款账户加载失败'))
    } finally {
      setReceiptLoading(false)
    }
  }, [])

  const loadFeishuStatus = useCallback(async () => {
    setFeishuLoading(true)
    setFeishuError('')
    try {
      const next = await fetchFeishuStatus()
      setFeishuStatus(next)
    } catch (cause) {
      setFeishuError(message(cause, '默认报销流程加载失败'))
    } finally {
      setFeishuLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadReceiptAccount()
    void loadFeishuStatus()
  }, [loadFeishuStatus, loadReceiptAccount])

  async function saveReceiptAccount() {
    if (!dirty || receiptSaving) return
    setReceiptSaving(true)
    setReceiptError('')
    try {
      const result = await saveReceiptAccountSetting(receiptValue)
      setReceiptValue(result.setting.value)
      setReceiptBaseline(result.setting.value)
      dispatchExpensesToast('收款账户已保存。', 'success')
    } catch (cause) {
      setReceiptError(message(cause, '收款账户保存失败'))
    } finally {
      setReceiptSaving(false)
    }
  }

  async function selectDefaultConnection(connectionId: string) {
    if (!connectionId || feishuSaving) return
    setFeishuSaving(true)
    setFeishuError('')
    setFeishuNotice('')
    try {
      await saveDefaultFeishuConnection(connectionId)
      setFeishuStatus((current) => current ? { ...current, defaultConnectionId: connectionId, defaultConnectionResolution: 'saved' } : current)
      const name = feishuStatus?.connections.find((entry) => entry.id === connectionId)?.name || '当前飞书连接'
      setFeishuNotice(`已将“${name}”设为默认报销流程。`)
    } catch (cause) {
      setFeishuError(message(cause, '默认报销流程保存失败'))
    } finally {
      setFeishuSaving(false)
    }
  }

  const enabledConnections = (feishuStatus?.connections ?? []).filter((entry) => entry.enabled)
  const boundConnections = enabledConnections.filter((entry) =>
    (feishuStatus?.identities ?? []).some((identity) => identity.connectionId === entry.id),
  )
  const currentDefault = enabledConnections.find((entry) => entry.id === feishuStatus?.defaultConnectionId) ?? boundConnections[0]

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
        titleHint="存在多个已绑定的飞书连接时，可在此指定新建报销批次默认选中的报销审批流程。"
      >
        {feishuError ? (
          <ErrorState
            message={feishuError}
            action={feishuLoading ? undefined : <Button onClick={() => void loadFeishuStatus()}>重试</Button>}
          />
        ) : null}
        {feishuNotice ? <SuccessState message={feishuNotice} /> : null}
        {feishuLoading ? (
          <LoadingState message="正在加载报销流程…" />
        ) : boundConnections.length > 1 ? (
          <SelectField
            ariaLabel="默认报销流程"
            disabled={feishuSaving}
            emptyLabel="请选择报销流程"
            label="默认报销流程"
            options={boundConnections.map((entry) => ({
              value: entry.id,
              label: `${entry.name} / ${entry.approvalName || '尚未读取'}`,
            }))}
            sortOptions={false}
            value={feishuStatus?.defaultConnectionId ?? ''}
            onChange={(value) => void selectDefaultConnection(value)}
          />
        ) : currentDefault ? (
          <p className="muted">
            当前默认报销流程：<strong>{currentDefault.name}</strong>
            {currentDefault.approvalName ? `（${currentDefault.approvalName}）` : ''}
          </p>
        ) : (
          <EmptyState message="尚未绑定可用的飞书连接。请点击左下角个人头像菜单 →「飞书账号」完成绑定后重试。" />
        )}
      </Panel>
    </div>
  )
}
