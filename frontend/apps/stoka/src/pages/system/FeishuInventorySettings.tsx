import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { RefreshCw, Save } from 'lucide-react'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { HelpTip } from '@trada/ui/surfaces'
import { requestJson } from '../../api/client'
import { SettingsEditorRow } from '../../components/SettingsEditorRow'
import { Button, ChoiceSelectControl, DataTable, Field, FormActions, FormSummary, Modal, Panel, Stack } from '../../components/Primitives'
import type { AppData } from '../../types'
import { activeProducts, activeWarehouses, formatWarehouseName } from '../../utils/format'
import type { FeishuInventoryInspection, FeishuInventorySettings as Settings, FeishuInventorySourceRules } from '../../feishuInventory'
import { subscribeFeishuInventoryChanged } from '../../feishuInventorySyncEvents'
import './FeishuInventorySettings.css'

const IGNORE = '__ignore__'

function rulesDraft(rules?: FeishuInventorySourceRules | null): FeishuInventorySourceRules {
  return rules ? {
    totalRowPolicy: rules.totalRowPolicy,
    sheetProductMappings: { ...rules.sheetProductMappings },
    ignoredSheetNames: [...rules.ignoredSheetNames],
    warehouseMappings: { ...rules.warehouseMappings },
  } : { totalRowPolicy: 'ignore', sheetProductMappings: {}, ignoredSheetNames: [], warehouseMappings: {} }
}

function reconcileRulesWithInspection(rules: FeishuInventorySourceRules, inspection: FeishuInventoryInspection): FeishuInventorySourceRules {
  const sheetNames = new Set(inspection.sheets.map((sheet) => sheet.sheetName))
  const ignoredSheetNames = rules.ignoredSheetNames.filter((name) => sheetNames.has(name))
  const ignored = new Set(ignoredSheetNames)
  const participatingSheets = inspection.sheets.filter((sheet) => !ignored.has(sheet.sheetName))
  const sourceNames = [...new Set(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses))]
  return {
    ...rules,
    ignoredSheetNames,
    sheetProductMappings: Object.fromEntries(participatingSheets.map((sheet) => [sheet.sheetName, rules.sheetProductMappings[sheet.sheetName] ?? ''])),
    warehouseMappings: Object.fromEntries(sourceNames.map((source) => [source, rules.warehouseMappings[source] ?? null])),
  }
}

function issueMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function sourceSummary(settings: Settings) {
  if (!settings.credentialsConfigured) return '飞书应用凭据不可用'
  if (!settings.sourceUrl) return '尚未保存来源链接'
  return settings.documentTitle || '来源链接已保存'
}

function rulesSummary(settings: Settings) {
  if (!settings.rules) return '尚未配置读取规则和映射'
  const count = Object.keys(settings.rules.sheetProductMappings).length
  return `已配置 ${count} 个工作表的读取规则`
}

function activitySummary(settings: Settings) {
  const updates: string[] = []
  if (settings.lastReadStatus === 'failed') updates.push(`上次读取失败：${settings.lastReadError || '请重新读取来源表'}`)
  else if (settings.lastReadAt) updates.push(`最近读取：${new Date(settings.lastReadAt).toLocaleString('zh-CN', { hour12: false })}`)
  if (settings.lastSyncStatus === 'failed') updates.push(`上次同步失败：${settings.lastSyncError || '请重新读取后核对'}`)
  else if (settings.lastSyncAt) updates.push(`最近同步：${new Date(settings.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}`)
  return updates.join(' · ') || (settings.sourceUrl ? '来源已保存，尚未读取' : '尚未保存来源链接')
}

export function FeishuInventorySettings({ data, canManage, ownerId = '' }: { data: AppData; canManage: boolean; ownerId?: string }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [connectionOpen, setConnectionOpen] = useState(false)
  const [rulesOpen, setRulesOpen] = useState(false)
  const settingsRequestRef = useRef(0)

  const load = useCallback(async () => {
    const requestId = settingsRequestRef.current + 1
    settingsRequestRef.current = requestId
    setLoading(true)
    setError('')
    try {
      const next = await requestJson<Settings>('/api/feishu-inventory/settings')
      if (requestId === settingsRequestRef.current) setSettings(next)
    } catch (caught) {
      if (requestId === settingsRequestRef.current) setError(issueMessage(caught, '读取库存与在途接入状态失败。'))
    } finally {
      if (requestId === settingsRequestRef.current) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
    return () => { settingsRequestRef.current += 1 }
  }, [load])
  useEffect(() => {
    if (!ownerId) return undefined
    return subscribeFeishuInventoryChanged(ownerId, () => { void load() })
  }, [load, ownerId])

  return <Panel title="库存与在途飞书连接">
    <Stack compact>
      {loading ? <LoadingState message="正在读取飞书接入状态" /> : null}
      {error ? <ErrorState title="无法确认飞书接入状态" message={error} action={<Button icon={<RefreshCw size={15} />} onClick={() => void load()}>重新读取</Button>} /> : null}
      {!loading && !error && settings ? <>
        <div className="settings-grid settings-grid--single">
          <SettingsEditorRow title="来源链接" summary={sourceSummary(settings)} actionLabel={canManage ? '配置来源链接' : undefined} onOpen={canManage ? () => setConnectionOpen(true) : undefined} />
          {settings.sourceUrl ? <SettingsEditorRow title="读取规则与映射" summary={rulesSummary(settings)} actionLabel={canManage ? '配置读取规则' : undefined} onOpen={canManage ? () => setRulesOpen(true) : undefined} /> : null}
        </div>
        <div className="feishu-inventory-status"><strong>{activitySummary(settings)}</strong></div>
      </> : null}
      {connectionOpen && settings ? <FeishuInventoryConnectionModal initialSettings={settings} onClose={() => setConnectionOpen(false)} onSaved={(next) => { setSettings(next); setConnectionOpen(false) }} /> : null}
      {rulesOpen && settings?.sourceUrl ? <FeishuInventoryRulesModal data={data} initialSettings={settings} onClose={() => setRulesOpen(false)} onSaved={(next) => { setSettings(next); setRulesOpen(false) }} /> : null}
    </Stack>
  </Panel>
}

function FeishuInventoryConnectionModal({ initialSettings: incomingSettings, onClose, onSaved }: { initialSettings: Settings; onClose: () => void; onSaved: (settings: Settings) => void }) {
  const [initialSettings] = useState(incomingSettings)
  const [sourceUrl, setSourceUrl] = useState(initialSettings.sourceUrl ?? '')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discardWarning, setDiscardWarning] = useState(false)
  const changed = sourceUrl.trim() !== (initialSettings.sourceUrl ?? '')

  async function save() {
    const normalized = sourceUrl.trim()
    if (!normalized || saving) return
    setSaving(true)
    setError('')
    try {
      onSaved(await requestJson<Settings>('/api/feishu-inventory/connection', { method: 'PUT', body: JSON.stringify({ sourceUrl: normalized, expectedRevision: initialSettings.revision }) }))
    } catch (caught) {
      setError(issueMessage(caught, '保存库存与在途来源链接失败。'))
    } finally { setSaving(false) }
  }

  function requestClose() {
    if (saving) return
    if (changed && !discardWarning) { setDiscardWarning(true); return }
    onClose()
  }

  return <Modal title="配置库存与在途来源链接" open onClose={requestClose} hideCloseButton={saving}>
    <Stack>
      {!initialSettings.credentialsConfigured ? <ErrorState message="当前 Stoka 飞书应用凭据不可用，无法读取来源表。" /> : null}
      {error ? <FormSummary tone="errors"><span role="alert">{error}</span></FormSummary> : null}
      {discardWarning ? <ErrorState message="尚有未保存的来源链接。再次点击放弃更改才会关闭。" /> : null}
      <div className="feishu-inventory-source-field"><Field label="飞书电子表格链接" value={sourceUrl} onChange={setSourceUrl} placeholder="粘贴完整链接" required disabled={saving} /><div className="feishu-inventory-source-field__help"><HelpTip label="来源链接说明" content="保存相同链接会保留当前读取规则。更换链接会清除当前读取规则和来源状态。" /></div></div>
      {changed && initialSettings.sourceUrl ? <FormSummary tone="errors">更换来源链接后，需重新配置读取规则和映射。</FormSummary> : null}
      <FormActions><Button icon={<Save size={15} />} variant="primary" onClick={() => void save()} disabled={!sourceUrl.trim() || saving || !initialSettings.credentialsConfigured}>{saving ? '正在保存' : '保存来源链接'}</Button><Button onClick={requestClose} disabled={saving}>{discardWarning ? '放弃更改' : '取消'}</Button></FormActions>
    </Stack>
  </Modal>
}

function FeishuInventoryRulesModal({ data, initialSettings: incomingSettings, onClose, onSaved }: { data: AppData; initialSettings: Settings; onClose: () => void; onSaved: (settings: Settings) => void }) {
  const [initialSettings] = useState(incomingSettings)
  const sourceUrl = initialSettings.sourceUrl!
  const [inspection, setInspection] = useState<FeishuInventoryInspection | null>(null)
  const [rules, setRules] = useState<FeishuInventorySourceRules>(() => rulesDraft(initialSettings.rules))
  const [inspecting, setInspecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discardWarning, setDiscardWarning] = useState(false)
  const requestRef = useRef(0)
  const products = useMemo(() => activeProducts(data), [data])
  const warehouses = useMemo(() => activeWarehouses(data), [data])

  const inspect = useCallback(async (totalRowPolicy: FeishuInventorySourceRules['totalRowPolicy']) => {
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setInspection(null)
    setError('')
    setInspecting(true)
    try {
      const next = await requestJson<FeishuInventoryInspection>('/api/feishu-inventory/inspect', { method: 'POST', body: JSON.stringify({ sourceUrl, totalRowPolicy }) })
      if (requestId !== requestRef.current) return
      setInspection(next)
      setRules((current) => reconcileRulesWithInspection({ ...current, totalRowPolicy }, next))
    } catch (caught) {
      if (requestId === requestRef.current) setError(issueMessage(caught, '读取来源表失败，请确认链接和访问权限。'))
    } finally {
      if (requestId === requestRef.current) setInspecting(false)
    }
  }, [sourceUrl])

  useEffect(() => {
    void inspect(initialSettings.rules?.totalRowPolicy ?? 'ignore')
    return () => { requestRef.current += 1 }
  }, [initialSettings, inspect])

  function updateRules(update: (current: FeishuInventorySourceRules) => FeishuInventorySourceRules) {
    requestRef.current += 1
    setRules((current) => inspection ? reconcileRulesWithInspection(update(current), inspection) : update(current))
  }

  function updateTotalRowPolicy(totalRowPolicy: FeishuInventorySourceRules['totalRowPolicy']) {
    if (totalRowPolicy === rules.totalRowPolicy) return
    requestRef.current += 1
    setRules((current) => ({ ...current, totalRowPolicy }))
    void inspect(totalRowPolicy)
  }

  const mappedSheets = inspection?.sheets ?? []
  const participatingSheets = mappedSheets.filter((sheet) => !rules.ignoredSheetNames.includes(sheet.sheetName))
  const participatingSources = [...new Set(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses))]
  const mappingValid = participatingSheets.length > 0
    && participatingSheets.every((sheet) => Boolean(rules.sheetProductMappings[sheet.sheetName]))
    && participatingSources.every((source) => Boolean(rules.warehouseMappings[source]))
  const canSave = Boolean(inspection && mappingValid && !saving && !inspecting)
  const hasPendingChanges = JSON.stringify(rules) !== JSON.stringify(rulesDraft(initialSettings.rules))

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      onSaved(await requestJson<Settings>('/api/feishu-inventory/settings', { method: 'PUT', body: JSON.stringify({ sourceUrl, rules: reconcileRulesWithInspection(rules, inspection!), expectedRevision: initialSettings.revision }) }))
    } catch (caught) {
      setError(issueMessage(caught, '保存库存与在途读取规则失败。'))
    } finally { setSaving(false) }
  }

  function requestClose() {
    if (saving) return
    if (hasPendingChanges && !discardWarning) { setDiscardWarning(true); return }
    onClose()
  }

  return <Modal title="配置库存与在途读取规则" open onClose={requestClose} hideCloseButton={saving}>
    <div className="feishu-inventory-settings-modal"><Stack>
      {error ? <FormSummary tone="errors"><span role="alert">{error}</span></FormSummary> : null}
      {discardWarning ? <ErrorState message="尚有未保存的读取规则。再次点击放弃更改才会关闭。" /> : null}
      <div className="feishu-inventory-inspection-summary"><strong>{inspection?.documentTitle || initialSettings.documentTitle || '已保存来源表'}</strong><span>{inspecting ? '正在读取工作表' : sourceUrl}</span></div>
      {inspection ? <>
        <div className="field feishu-inventory-total-policy">
          <div className="feishu-inventory-field-label"><span>合计行处理</span><HelpTip label="合计行处理说明" content="读取合计行会把标记为合计的行作为正常数据读取。若与明细落入同一 SKU 和仓库，预览会报重复并阻止同步。" /></div>
          <ChoiceSelectControl label="合计行处理" ariaLabel="合计行处理" selectedValues={[rules.totalRowPolicy]} onSelectedValuesChange={([value]) => updateTotalRowPolicy(value === 'include' ? 'include' : 'ignore')} options={[{ value: 'ignore', label: '忽略合计行' }, { value: 'include', label: '读取合计行' }]} disabled={saving} required sortOptions={false} />
        </div>
        {mappedSheets.map((sheet) => {
          const ignored = rules.ignoredSheetNames.includes(sheet.sheetName)
          const selected = rules.sheetProductMappings[sheet.sheetName]
          return <section className="feishu-inventory-sheet-rule" key={sheet.sheetId}>
            <div className="feishu-inventory-mapping-heading"><h3>{sheet.sheetName}</h3><span>库存 {sheet.inventoryDate || '未识别'}；船期 {sheet.transitDate || '未识别'}</span></div>
            <div className="field feishu-inventory-product-choice"><span>对应 SKU</span><ChoiceSelectControl label={`工作表 ${sheet.sheetName} 对应 SKU`} ariaLabel={`选择工作表 ${sheet.sheetName} 对应 SKU`} selectedValues={ignored ? [IGNORE] : selected ? [selected] : []} onSelectedValuesChange={([value]) => updateRules((current) => ({ ...current, ignoredSheetNames: value === IGNORE ? [...new Set([...current.ignoredSheetNames, sheet.sheetName])] : current.ignoredSheetNames.filter((name) => name !== sheet.sheetName), sheetProductMappings: { ...current.sheetProductMappings, [sheet.sheetName]: value === IGNORE ? '' : value ?? '' } }))} options={[...products.map((product) => ({ value: product.id, label: product.product_name })), { value: IGNORE, label: '忽略此工作表' }]} allLabel="请选择 SKU" required invalid={!ignored && !selected} disabled={saving} sortOptions={false} wrapOptionLabels /></div>
            {!ignored ? <DataTable ariaLabel={`${sheet.sheetName} 来源仓库映射`} empty="该工作表未识别来源仓库。" rows={sheet.sourceWarehouses.map((source) => ({ id: `${sheet.sheetId}:${source}`, source }))} columns={[
              { key: 'source', title: '来源仓库', width: 'content', render: (raw) => (raw as unknown as { source: string }).source },
              { key: 'target', title: '系统仓库', width: 'wide-content', render: (raw) => { const source = (raw as unknown as { source: string }).source; const target = rules.warehouseMappings[source]; return <ChoiceSelectControl label={`${sheet.sheetName} 的 ${source} 对应系统仓库`} ariaLabel={`选择 ${sheet.sheetName} 的 ${source} 对应系统仓库`} selectedValues={target ? [target] : []} onSelectedValuesChange={([value]) => updateRules((current) => ({ ...current, warehouseMappings: { ...current.warehouseMappings, [source]: value ?? null } }))} options={warehouses.map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) }))} allLabel="请选择系统仓库" required invalid={!target} disabled={saving} sortOptions={false} wrapOptionLabels /> } },
            ]} /> : null}
          </section>
        })}
        {mappedSheets.some((sheet) => sheet.errors.length) ? <ErrorState title="来源表存在需要处理的行" message={mappedSheets.flatMap((sheet) => sheet.errors.map((issue) => `${sheet.sheetName}${issue.rowNumber ? ` 第 ${issue.rowNumber} 行` : ''}：${issue.message}`)).join('；')} /> : null}
      </> : null}
      {!inspection && inspecting ? <LoadingState message="正在读取库存与在途来源表" /> : null}
      {inspection && !mappingValid ? <ErrorState message="至少保留一个参与同步的工作表，并完成其 SKU 和来源仓库映射后再保存。" /> : null}
      <FormActions><Button icon={<RefreshCw size={15} />} onClick={() => void inspect(rules.totalRowPolicy)} disabled={saving}>重新读取</Button><Button icon={<Save size={15} />} variant="primary" onClick={() => void save()} disabled={!canSave}>{saving ? '正在保存' : '保存读取规则'}</Button><Button onClick={requestClose} disabled={saving}>{discardWarning ? '放弃更改' : '取消'}</Button></FormActions>
    </Stack></div>
  </Modal>
}
