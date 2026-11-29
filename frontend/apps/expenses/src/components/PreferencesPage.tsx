import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Save } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { SelectField, TextAreaField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import {
  fetchFeishuStatus,
  fetchFeishuWorkflowDefaults,
  fetchReceiptAccountSetting,
  saveFeishuWorkflowDefaults,
  saveReceiptAccountSetting,
  type FeishuStatus,
  type FeishuWorkflowDefaultsSetting,
  type ReceiptAccountSetting,
} from '../api/client'
import { requestErrorMessage } from '../errorMessage'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { dispatchExpensesToast } from './toastEvents'
import { WorkflowDefaultsFields } from './WorkflowDefaultsFields'
import {
  normalizeWorkflowValuesForFields,
  workflowValuesEqual,
} from './workflowDefaultsHelpers'

function message(value: unknown, fallback: string) {
  return requestErrorMessage(value, fallback)
}

function workflowDefaultsCacheKey(connectionId: string) {
  return connectionId
    ? `/api/feishu/workflow-defaults?connectionId=${encodeURIComponent(connectionId)}`
    : '/api/feishu/workflow-defaults'
}

export function PreferencesPage({ authUserId = null, onDirtyChange }: { authUserId?: string | null; onDirtyChange?: (dirty: boolean) => void }) {
  const [cachedReceipt] = useState(() => readCachedExpensesEndpoint<{ setting: ReceiptAccountSetting }>(authUserId, '/api/feishu/receipt-account')?.data.setting ?? null)
  const [cachedFeishu] = useState(() => readCachedExpensesEndpoint<FeishuStatus>(authUserId, '/api/feishu/status')?.data ?? null)
  const [cachedWorkflowDefaults] = useState(() => readCachedExpensesEndpoint<{ setting: FeishuWorkflowDefaultsSetting | null }>(authUserId, '/api/feishu/workflow-defaults')?.data.setting ?? null)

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

  const [selectedConnectionId, setSelectedConnectionId] = useState(() => cachedWorkflowDefaults?.connectionId ?? '')
  const [workflowSetting, setWorkflowSetting] = useState<FeishuWorkflowDefaultsSetting | null>(() => cachedWorkflowDefaults)
  const [workflowCompanyOptionId, setWorkflowCompanyOptionId] = useState(() => cachedWorkflowDefaults?.companyOptionId ?? '')
  const [workflowCompanyBaseline, setWorkflowCompanyBaseline] = useState(() => cachedWorkflowDefaults?.companyOptionId ?? '')
  const [workflowValues, setWorkflowValues] = useState<Record<string, string>>(() => cachedWorkflowDefaults?.workflowValues ?? {})
  const [workflowValuesBaseline, setWorkflowValuesBaseline] = useState<Record<string, string>>(() => cachedWorkflowDefaults?.workflowValues ?? {})
  const [workflowLoading, setWorkflowLoading] = useState(() => cachedWorkflowDefaults === null)
  const [workflowSaving, setWorkflowSaving] = useState(false)
  const [workflowError, setWorkflowError] = useState('')
  const workflowLoadedRef = useRef(cachedWorkflowDefaults !== null)
  const workflowRequestSeqRef = useRef(0)

  const receiptDirty = receiptValue !== receiptBaseline
  const receiptDirtyRef = useRef(receiptDirty)
  useEffect(() => { receiptDirtyRef.current = receiptDirty }, [receiptDirty])

  const normalizedWorkflowDraft = useMemo(
    () => normalizeWorkflowValuesForFields(workflowSetting?.workflowFields ?? [], workflowValues),
    [workflowSetting?.workflowFields, workflowValues],
  )
  const normalizedWorkflowBaseline = useMemo(
    () => normalizeWorkflowValuesForFields(workflowSetting?.workflowFields ?? [], workflowValuesBaseline),
    [workflowSetting?.workflowFields, workflowValuesBaseline],
  )
  const workflowDirty = Boolean(workflowSetting) && (
    workflowCompanyOptionId !== workflowCompanyBaseline
    || !workflowValuesEqual(normalizedWorkflowDraft, normalizedWorkflowBaseline)
  )
  const workflowDirtyRef = useRef(workflowDirty)
  useEffect(() => { workflowDirtyRef.current = workflowDirty }, [workflowDirty])

  const dirty = receiptDirty || workflowDirty
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])

  const loadReceiptAccount = useCallback(async (silent = false) => {
    const showLoading = !silent && !receiptLoadedRef.current
    if (showLoading) setReceiptLoading(true)
    if (!silent) setReceiptError('')
    try {
      const result = await fetchReceiptAccountSetting()
      receiptLoadedRef.current = true
      if (!receiptDirtyRef.current) setReceiptValue(result.setting.value)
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

  const loadWorkflowDefaults = useCallback(async (connectionId = '', silent = false) => {
    const seq = ++workflowRequestSeqRef.current
    const cacheKey = workflowDefaultsCacheKey(connectionId)
    const cached = readCachedExpensesEndpoint<{ setting: FeishuWorkflowDefaultsSetting | null }>(authUserId, cacheKey)?.data.setting ?? null
    const showLoading = !silent && !cached
    if (cached && !silent) {
      setWorkflowSetting(cached)
      setWorkflowCompanyOptionId(cached.companyOptionId)
      setWorkflowCompanyBaseline(cached.companyOptionId)
      setWorkflowValues(cached.workflowValues)
      setWorkflowValuesBaseline(cached.workflowValues)
    }
    if (showLoading) setWorkflowLoading(true)
    if (!silent) setWorkflowError('')
    try {
      const result = await fetchFeishuWorkflowDefaults(connectionId)
      if (seq !== workflowRequestSeqRef.current) return
      workflowLoadedRef.current = true
      const next = result.setting
      setWorkflowSetting(next)
      if (next && !connectionId) setSelectedConnectionId(next.connectionId)
      const nextCompany = next?.companyOptionId ?? ''
      const nextValues = next?.workflowValues ?? {}
      if (!silent || !workflowDirtyRef.current) {
        setWorkflowCompanyOptionId(nextCompany)
        setWorkflowValues(nextValues)
      }
      setWorkflowCompanyBaseline(nextCompany)
      setWorkflowValuesBaseline(nextValues)
      setWorkflowError('')
      writeCachedExpensesEndpoint(authUserId, cacheKey, result)
      if (next) writeCachedExpensesEndpoint(authUserId, workflowDefaultsCacheKey(next.connectionId), result)
    } catch (cause) {
      if (seq !== workflowRequestSeqRef.current) return
      if (!workflowLoadedRef.current || !silent) setWorkflowError(message(cause, '默认审批信息加载失败'))
    } finally {
      if (seq === workflowRequestSeqRef.current && showLoading) setWorkflowLoading(false)
    }
  }, [authUserId])

  useEffect(() => {
    void loadReceiptAccount(receiptLoadedRef.current)
    void loadFeishuStatus(feishuLoadedRef.current)
    void loadWorkflowDefaults('', workflowLoadedRef.current)
  }, [loadFeishuStatus, loadReceiptAccount, loadWorkflowDefaults])

  async function saveReceiptAccount() {
    if (!receiptDirty || receiptSaving) return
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

  async function saveWorkflowDefaults() {
    if (!workflowSetting || !workflowDirty || workflowSaving) return
    setWorkflowSaving(true)
    setWorkflowError('')
    try {
      const result = await saveFeishuWorkflowDefaults({
        connectionId: workflowSetting.connectionId,
        companyOptionId: workflowCompanyOptionId,
        workflowValues: normalizedWorkflowDraft,
      })
      const saved = result.setting
      const nextSetting: FeishuWorkflowDefaultsSetting = {
        ...workflowSetting,
        companyOptionId: saved.companyOptionId,
        workflowValues: saved.workflowValues,
        updatedAt: saved.updatedAt,
      }
      setWorkflowSetting(nextSetting)
      setWorkflowCompanyOptionId(saved.companyOptionId)
      setWorkflowCompanyBaseline(saved.companyOptionId)
      setWorkflowValues(saved.workflowValues)
      setWorkflowValuesBaseline(saved.workflowValues)
      writeCachedExpensesEndpoint(authUserId, workflowDefaultsCacheKey(saved.connectionId), { setting: nextSetting })
      if (!selectedConnectionId || saved.connectionId === currentDefault?.id) {
        writeCachedExpensesEndpoint(authUserId, '/api/feishu/workflow-defaults', { setting: nextSetting })
      }
      dispatchExpensesToast('默认审批信息已保存。', 'success')
    } catch (cause) {
      setWorkflowError(message(cause, '默认审批信息保存失败'))
    } finally {
      setWorkflowSaving(false)
    }
  }

  const enabledConnections = (feishuStatus?.connections ?? []).filter((entry) => entry.enabled)
  const currentDefault = enabledConnections.find((entry) => entry.id === feishuStatus?.defaultConnectionId) ?? enabledConnections[0]
  const currentBound = Boolean(currentDefault && (feishuStatus?.identities ?? []).some((identity) => identity.connectionId === currentDefault.id))
  const hasConfigurableWorkflowFields = Boolean(workflowSetting && (workflowSetting.companyField || workflowSetting.workflowFields.length > 0))
  const activeConnectionId = selectedConnectionId || workflowSetting?.connectionId || currentDefault?.id || ''

  function handleConnectionChange(nextConnectionId: string) {
    setSelectedConnectionId(nextConnectionId)
    void loadWorkflowDefaults(nextConnectionId, false)
  }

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
          <LoadingState motif="sync" message="正在加载收款账户…" />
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
              <div>{receiptDirty ? <span>有未保存修改</span> : null}</div>
              <Button
                disabled={receiptSaving || !receiptDirty}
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
        title={workflowSetting?.connectionName ? `${workflowSetting.connectionName}审批信息默认选择` : '审批信息默认选择'}
        titleHint="该设置仅属于当前用户。打开「流程信息与发票核对」时会自动填入此处保存的默认审批信息。"
      >
        {enabledConnections.length > 1 ? (
          <SelectField
            ariaLabel="报销流程"
            disabled={workflowLoading || workflowSaving}
            label="报销流程"
            options={enabledConnections.map((entry) => ({ value: entry.id, label: entry.name }))}
            sortOptions={false}
            value={activeConnectionId}
            onChange={handleConnectionChange}
          />
        ) : null}
        {workflowError ? (
          <ErrorState
            message={workflowError}
            action={workflowLoading ? undefined : <Button onClick={() => void loadWorkflowDefaults(activeConnectionId)}>重试</Button>}
          />
        ) : null}
        {workflowLoading ? (
          <LoadingState message="正在加载默认审批信息…" />
        ) : !workflowSetting ? (
          <EmptyState message="尚未配置可用的飞书连接，请联系系统管理员。" />
        ) : !hasConfigurableWorkflowFields ? (
          <EmptyState message="当前报销流程暂无可设置的默认审批字段。" />
        ) : (
          <div className="stack stack--compact">
            <WorkflowDefaultsFields
              companyField={workflowSetting.companyField}
              companyOptionId={workflowCompanyOptionId}
              disabled={workflowSaving}
              idPrefix="preferences-workflow-default"
              workflowFields={workflowSetting.workflowFields}
              workflowValues={workflowValues}
              onCompanyOptionChange={setWorkflowCompanyOptionId}
              onWorkflowValueChange={(selectionKey, value) => setWorkflowValues((current) => ({ ...current, [selectionKey]: value }))}
            />
            <div className="pdf-export-settings__footer">
              <div>{workflowDirty ? <span>有未保存修改</span> : null}</div>
              <Button
                disabled={workflowSaving || !workflowDirty}
                icon={<Save size={15} />}
                loading={workflowSaving}
                variant="primary"
                onClick={() => void saveWorkflowDefaults()}
              >
                保存默认审批信息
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
          <LoadingState motif="sync" message="正在加载报销流程…" />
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
