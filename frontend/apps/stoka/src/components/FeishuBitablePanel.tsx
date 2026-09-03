import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { RefreshCw, Save, Settings2, Unplug } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { postJson, putJson, requestErrorMessage, requestJson } from '../api/client'
import { dispatchToast } from './toastEvents'
import { Button, FieldFrame, FormActions, FormGrid, Panel, Stack } from './Primitives'
import {
  displayFeishuCapability,
  fallbackUnconfiguredStatus,
  FEISHU_CAPABILITY_LABELS,
  isFeishuBitablePublicStatus,
  ORDER_MAPPING_FIELDS,
  PLAN_MAPPING_FIELDS,
  type FeishuBitablePublicStatus,
} from '../feishuBitable'
import { openFeishuBitableSettings } from '../settingsQuery'

function tableOptions(status: FeishuBitablePublicStatus | null, currentId: string) {
  const discovered = status?.discoveredTables ?? []
  const options = discovered.map((table) => ({
    value: table.tableId,
    label: `${table.tableName}（${table.tableId}）`,
  }))
  if (currentId && !options.some((option) => option.value === currentId)) {
    options.unshift({ value: currentId, label: currentId })
  }
  return options
}

function HelpInput({
  label,
  description,
  value,
  onChange,
  placeholder,
  type = 'text',
  autoComplete,
}: {
  label: string
  description: string
  value: string
  onChange: (value: string) => void
  placeholder?: string
  type?: string
  autoComplete?: string
}) {
  return (
    <FieldFrame label={label} description={description}>
      <input
        autoComplete={autoComplete}
        placeholder={placeholder}
        type={type}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldFrame>
  )
}

function HelpSelect({
  label,
  description,
  value,
  onChange,
  options,
  emptyLabel,
}: {
  label: string
  description: string
  value: string
  onChange: (value: string) => void
  options: Array<{ value: string; label: string }>
  emptyLabel: string
}) {
  return (
    <FieldFrame label={label} description={description}>
      <ChoiceSelectControl
        ariaLabel={label}
        label={label}
        selectedValues={value ? [value] : []}
        onSelectedValuesChange={(values) => onChange(values[0] ?? '')}
        options={options}
        allLabel={emptyLabel}
        sortOptions={false}
      />
    </FieldFrame>
  )
}

function StatusSummary({
  status,
  extraActions,
}: {
  status: FeishuBitablePublicStatus
  extraActions?: ReactNode
}) {
  const capability = displayFeishuCapability(status)
  return (
    <Stack compact>
      <p>
        接入状态：<strong>{FEISHU_CAPABILITY_LABELS[capability]}</strong>
        {status.mode === 'mock' ? ' · 本地 Mock' : ''}
        {status.appId ? ` · App ID ${status.appIdMasked}` : ' · 未配置 App ID'}
        {status.appSecretConfigured ? ' · App Secret 已保存' : ' · 未保存 App Secret'}
        {status.bitableAppTokenMasked ? ` · 表格 ${status.bitableAppTokenMasked}` : ' · 未填表格 Token'}
      </p>
      <p>
        计划表：{status.tables.plans.tableName || status.tables.plans.tableId || '未配置'}
        {status.tables.plans.missingFieldLabels.length ? `，缺列 ${status.tables.plans.missingFieldLabels.join('、')}` : ''}
        {' · '}
        订单表：{status.tables.orders.tableName || status.tables.orders.tableId || '未配置'}
        {status.tables.orders.missingFieldLabels.length ? `，缺列 ${status.tables.orders.missingFieldLabels.join('、')}` : ''}
      </p>
      <p>
        上次探测：{status.lastProbeAt || '尚未探测'}
        {status.lastProbeError ? ` · ${status.lastProbeError}` : ''}
        {' · '}
        上次同步：{status.lastSyncAt || '尚未同步'}
        {status.lastSyncStatus ? ` · ${status.lastSyncStatus}` : ''}
        {status.lastSyncError ? ` · ${status.lastSyncError}` : ''}
      </p>
      {status.notes.map((note) => <p key={note}>{note}</p>)}
      {(status.lastSyncSummary?.mappingIssues.length ?? 0) > 0 ? (
        <ul>
          {status.lastSyncSummary?.mappingIssues.slice(0, 8).map((issue) => (
            <li key={`${issue.table}-${issue.recordId ?? issue.message}`}>{issue.table} {issue.recordId ?? ''}：{issue.message}</li>
          ))}
        </ul>
      ) : null}
      {extraActions}
    </Stack>
  )
}

export function FeishuBitablePanel({
  variant,
  canManage = false,
  canSync = false,
  onSynced,
  onOpenSettings,
}: {
  variant: 'workspace' | 'settings'
  canManage?: boolean
  canSync?: boolean
  onSynced?: () => Promise<void>
  onOpenSettings?: () => void
}) {
  const [status, setStatus] = useState<FeishuBitablePublicStatus | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [appId, setAppId] = useState('')
  const [appSecret, setAppSecret] = useState('')
  const [bitableAppToken, setBitableAppToken] = useState('')
  const [planTableId, setPlanTableId] = useState('')
  const [orderTableId, setOrderTableId] = useState('')
  const [planMapping, setPlanMapping] = useState<Record<string, string>>({})
  const [orderMapping, setOrderMapping] = useState<Record<string, string>>({})

  function applyStatus(next: FeishuBitablePublicStatus) {
    setStatus(next)
    setAppId(next.appId ?? '')
    setPlanTableId(next.tables.plans.tableId ?? '')
    setOrderTableId(next.tables.orders.tableId ?? '')
    setPlanMapping({ ...next.mapping.plans })
    setOrderMapping({ ...next.mapping.orders })
    if (!next.bitableAppTokenConfigured) setBitableAppToken('')
    setAppSecret('')
  }

  const loadStatus = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const payload = await requestJson<unknown>('/api/feishu-bitable/status')
      if (!isFeishuBitablePublicStatus(payload)) {
        applyStatus(fallbackUnconfiguredStatus())
        return
      }
      applyStatus(payload)
    } catch (loadError) {
      setStatus(null)
      setError(requestErrorMessage(loadError, '无法读取飞书多维表格接入状态'))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadStatus()
  }, [loadStatus])

  const planOptions = useMemo(() => tableOptions(status, planTableId), [planTableId, status])
  const orderOptions = useMemo(() => tableOptions(status, orderTableId), [orderTableId, status])

  function jumpToSettings() {
    openFeishuBitableSettings()
    onOpenSettings?.()
  }

  async function saveSettings() {
    setBusy(true)
    try {
      const payload = await putJson<unknown>('/api/feishu-bitable/settings', {
        appId: appId.trim(),
        appSecret: appSecret.trim() || undefined,
        bitableAppToken: bitableAppToken.trim() || undefined,
        planTableId,
        orderTableId,
        mapping: { plans: planMapping, orders: orderMapping },
      })
      if (!isFeishuBitablePublicStatus(payload)) throw new Error('保存后未返回真实接入状态')
      applyStatus(payload)
      dispatchToast('飞书多维表格配置已保存。', 'success')
    } catch (saveError) {
      dispatchToast(requestErrorMessage(saveError, '保存飞书配置失败'), 'error')
    } finally {
      setBusy(false)
    }
  }

  async function probe() {
    setBusy(true)
    try {
      const payload = await postJson<unknown>('/api/feishu-bitable/probe', {})
      if (!isFeishuBitablePublicStatus(payload)) throw new Error('探测后未返回真实接入状态')
      applyStatus(payload)
      dispatchToast(payload.mode === 'mock' ? '已读取本地 Mock 表结构，仍不是真实飞书接入。' : '已探测多维表格字段。', payload.mode === 'mock' ? 'info' : 'success')
    } catch (probeError) {
      dispatchToast(requestErrorMessage(probeError, '探测飞书多维表格失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  async function sync() {
    setBusy(true)
    try {
      const payload = await postJson<{ status?: unknown; summary?: FeishuBitablePublicStatus['lastSyncSummary'] }>('/api/feishu-bitable/sync', {})
      if (!isFeishuBitablePublicStatus(payload.status)) throw new Error('同步后未返回真实接入状态')
      applyStatus(payload.status)
      const issues = payload.summary?.mappingIssues ?? payload.status.lastSyncSummary?.mappingIssues ?? []
      if (issues.length) {
        dispatchToast(`同步完成，但有 ${issues.length} 条记录未能写入。`, 'error')
      } else {
        dispatchToast(payload.status.mode === 'mock' ? '已从本地 Mock 同步计划和订单，不是真实飞书数据。' : '已从飞书多维表格同步计划和订单。', payload.status.mode === 'mock' ? 'info' : 'success')
      }
      await onSynced?.()
    } catch (syncError) {
      dispatchToast(requestErrorMessage(syncError, '同步飞书多维表格失败'), 'error')
      await loadStatus()
    } finally {
      setBusy(false)
    }
  }

  const title = variant === 'settings' ? '连接飞书多维表格' : '飞书计划与订单'
  const titleHint = variant === 'settings'
    ? '在本页填写 Stoka 自己的飞书应用和表格。不要使用 Seal 或 Expenses 的凭据。Mock 只能显示待验证。'
    : '计划和订单从飞书多维表格同步。连接配置在系统设置中维护；预留库存百分比在计划列表中调节。'

  return (
    <Panel title={title} titleHint={titleHint}>
      {loading ? <LoadingState message="正在读取飞书接入状态" /> : null}
      {!loading && error ? (
        <ErrorState
          title="无法确认飞书接入状态"
          message={error}
          action={<Button icon={<RefreshCw size={15} />} onClick={() => void loadStatus()}>重新读取</Button>}
        />
      ) : null}
      {!loading && !error && !status ? (
        <EmptyState title="尚未读取到接入状态" message="保存配置或重新读取后才能判断是否已接入。" />
      ) : null}
      {!loading && !error && status ? (
        <Stack compact>
          <StatusSummary
            status={status}
            extraActions={variant === 'workspace' ? (
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void loadStatus()}>刷新状态</Button>
                <Button icon={<Settings2 size={15} />} onClick={jumpToSettings}>连接飞书多维表格</Button>
                {canSync ? <Button icon={<RefreshCw size={15} />} variant="primary" disabled={busy} onClick={() => void sync()}>同步计划和订单</Button> : null}
              </FormActions>
            ) : null}
          />
          {variant === 'settings' ? (
            <>
              <PermissionGate
                allowed={canManage}
                fallback={<p>只有管理员且具备业务参数维护权限才能保存飞书连接。当前可查看接入状态。</p>}
              >
                <Stack compact>
                  <p>1. 飞书应用凭证：打开飞书开放平台 → 企业自建应用 → 凭证与基础信息。必须是 Stoka 专用应用。</p>
                  <FormGrid>
                    <HelpInput
                      label="App ID"
                      description="从「凭证与基础信息」复制，形如 cli_。不要填写 Seal 或 Expenses 的 App ID。"
                      value={appId}
                      placeholder="cli_..."
                      autoComplete="off"
                      onChange={setAppId}
                    />
                    <HelpInput
                      label="App Secret"
                      description="同一页复制。保存后不再回显明文；留空表示保持已保存的密钥。"
                      value={appSecret}
                      placeholder={status.appSecretConfigured ? '已保存；留空保持不变' : '从凭证与基础信息复制'}
                      type="password"
                      autoComplete="new-password"
                      onChange={setAppSecret}
                    />
                  </FormGrid>
                  <p>2. 多维表格：打开飞书表格，从地址栏复制。格式 https://xxx.feishu.cn/base/&lt;AppToken&gt;?table=&lt;TableId&gt;。</p>
                  <FormGrid>
                    <HelpInput
                      label="多维表格 App Token"
                      description="地址栏 /base/ 后面那一段，形如 bascn...。把 Stoka 应用添加为该表格的文档应用后再填。"
                      value={bitableAppToken}
                      placeholder={status.bitableAppTokenMasked ? `已保存 ${status.bitableAppTokenMasked}` : 'bascn...'}
                      autoComplete="off"
                      onChange={setBitableAppToken}
                    />
                    <HelpInput
                      label="计划表 ID"
                      description="地址栏 table= 后面那一段，形如 tbl...。可先手动粘贴，探测成功后也能从下拉选择。"
                      value={planTableId}
                      placeholder="tbl..."
                      autoComplete="off"
                      onChange={setPlanTableId}
                    />
                    <HelpInput
                      label="订单表 ID"
                      description="地址栏 table= 后面那一段，形如 tbl...。只同步计划时可留空。"
                      value={orderTableId}
                      placeholder="tbl..."
                      autoComplete="off"
                      onChange={setOrderTableId}
                    />
                    {planOptions.length > 0 ? (
                      <HelpSelect
                        label="从探测结果选择计划表"
                        description="探测表格后，可用这里回填计划表 ID。仍以文本框中的 ID 为准。"
                        value={planTableId}
                        onChange={setPlanTableId}
                        options={planOptions}
                        emptyLabel="未选择"
                      />
                    ) : null}
                    {orderOptions.length > 0 ? (
                      <HelpSelect
                        label="从探测结果选择订单表"
                        description="探测表格后，可用这里回填订单表 ID。仍以文本框中的 ID 为准。"
                        value={orderTableId}
                        onChange={setOrderTableId}
                        options={orderOptions}
                        emptyLabel="未选择"
                      />
                    ) : null}
                  </FormGrid>
                  <p>3. 计划列名映射：填写飞书计划表表头原文，不要填 Stoka 字段英文名。</p>
                  <FormGrid>
                    {PLAN_MAPPING_FIELDS.map((field) => (
                      <HelpInput
                        key={`plan-${field.key}`}
                        label={`计划列 · ${field.title}`}
                        description={field.help}
                        value={planMapping[field.key] ?? ''}
                        onChange={(value) => setPlanMapping((current) => ({ ...current, [field.key]: value }))}
                      />
                    ))}
                  </FormGrid>
                  <p>4. 订单列名映射：填写飞书订单表表头原文。</p>
                  <FormGrid>
                    {ORDER_MAPPING_FIELDS.map((field) => (
                      <HelpInput
                        key={`order-${field.key}`}
                        label={`订单列 · ${field.title}`}
                        description={field.help}
                        value={orderMapping[field.key] ?? ''}
                        onChange={(value) => setOrderMapping((current) => ({ ...current, [field.key]: value }))}
                      />
                    ))}
                  </FormGrid>
                </Stack>
              </PermissionGate>
              <FormActions inline>
                <Button icon={<RefreshCw size={15} />} disabled={busy} onClick={() => void loadStatus()}>刷新状态</Button>
                {canManage ? <Button icon={<Save size={15} />} disabled={busy} onClick={() => void saveSettings()}>保存连接</Button> : null}
                {canManage ? <Button icon={<Unplug size={15} />} disabled={busy} onClick={() => void probe()}>探测表格</Button> : null}
                {canSync ? <Button icon={<RefreshCw size={15} />} variant="primary" disabled={busy} onClick={() => void sync()}>同步计划和订单</Button> : null}
              </FormActions>
            </>
          ) : null}
        </Stack>
      ) : null}
    </Panel>
  )
}
