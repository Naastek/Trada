import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, RefreshCw, Save } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { HelpTip } from '@trada/ui/surfaces'
import { requestJson } from '../../api/client'
import { Button, ChoiceSelectControl, DataTable, Field, FormActions, FormGrid, FormSummary, Modal, Panel, Stack } from '../../components/Primitives'
import type { AppData } from '../../types'
import { activeProducts, activeWarehouses, formatWarehouseName } from '../../utils/format'
import type { FeishuInventoryInspection, FeishuInventorySettings as Settings, FeishuInventorySourceRules } from '../../feishuInventory'
import './FeishuInventorySettings.css'

const IGNORE = '__ignore__'

function rulesDraft(rules?: FeishuInventorySourceRules | null): FeishuInventorySourceRules {
  return rules ? {
    totalRowPolicy: rules.totalRowPolicy,
    sheetProductMappings: { ...rules.sheetProductMappings },
    ignoredSheetNames: [...rules.ignoredSheetNames],
    warehouseMappings: { ...rules.warehouseMappings },
  } : {
    totalRowPolicy: 'ignore', sheetProductMappings: {}, ignoredSheetNames: [], warehouseMappings: {},
  }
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

function rulesForSave(rules: FeishuInventorySourceRules, inspection: FeishuInventoryInspection): FeishuInventorySourceRules {
  return reconcileRulesWithInspection(rules, inspection)
}

function issueMessage(error: unknown, fallback: string) {
  return error instanceof Error && error.message ? error.message : fallback
}

function statusText(settings: Settings) {
  if (!settings.credentialsConfigured) return '未检测到飞书应用凭据'
  if (!settings.configured) return '尚未配置来源表'
  if (settings.lastSyncStatus === 'failed') return settings.lastSyncError || '上次同步失败，请重新读取后核对。'
  if (settings.lastSyncAt) return `最近同步：${new Date(settings.lastSyncAt).toLocaleString('zh-CN', { hour12: false })}`
  return '已配置，尚未同步'
}

export function FeishuInventorySettings({ data, canManage }: { data: AppData; canManage: boolean }) {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [editorOpen, setEditorOpen] = useState(false)

  async function load() {
    setLoading(true)
    setError('')
    try {
      setSettings(await requestJson<Settings>('/api/feishu-inventory/settings'))
    } catch (caught) {
      setError(issueMessage(caught, '读取库存与在途接入状态失败。'))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { void load() }, [])

  return <Panel
    title="库存与在途"
    titleHint="使用当前 Stoka 飞书应用读取普通电子表格。每个工作表独立识别库存日期和船期更新日期。"
    actions={canManage ? <Button icon={<Pencil size={15} />} onClick={() => setEditorOpen(true)} variant="primary">配置来源表</Button> : undefined}
  >
    <Stack>
      {loading ? <LoadingState message="正在读取库存与在途接入状态…" /> : null}
      {error ? <ErrorState message={error} action={<Button icon={<RefreshCw size={15} />} onClick={() => void load()}>重新读取</Button>} /> : null}
      {!loading && !error && settings ? <>
        <div className="feishu-inventory-status">
          <strong>{statusText(settings)}</strong>
          {settings.documentTitle ? <span>{settings.documentTitle}</span> : null}
        </div>
        {!canManage ? <PermissionGate allowed={false} fallback={<EmptyState title="无配置权限" message="同步需要库存和船期编辑权限；修改来源或映射还需要管理系统参数权限。" />}>{null}</PermissionGate> : null}
      </> : null}
      {editorOpen && settings ? <FeishuInventorySettingsModal data={data} initialSettings={settings} onClose={() => setEditorOpen(false)} onSaved={(next) => { setSettings(next); setEditorOpen(false) }} /> : null}
    </Stack>
  </Panel>
}

function FeishuInventorySettingsModal({ data, initialSettings, onClose, onSaved }: { data: AppData; initialSettings: Settings; onClose: () => void; onSaved: (settings: Settings) => void }) {
  const [sourceUrl, setSourceUrl] = useState(initialSettings.sourceUrl ?? '')
  const [inspection, setInspection] = useState<FeishuInventoryInspection | null>(null)
  const [rules, setRules] = useState<FeishuInventorySourceRules>(() => rulesDraft(initialSettings.rules))
  const [inspecting, setInspecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discardWarning, setDiscardWarning] = useState(false)
  const requestRef = useRef(0)
  const products = useMemo(() => activeProducts(data), [data])
  const warehouses = useMemo(() => activeWarehouses(data), [data])
  function updateSourceUrl(value: string) {
    if (value === sourceUrl) return
    requestRef.current += 1
    setSourceUrl(value)
    setInspection(null)
    setInspecting(false)
    setError('')
  }

  async function inspect(totalRowPolicy = rules.totalRowPolicy) {
    const normalized = sourceUrl.trim()
    if (!normalized) { setError('请先粘贴完整的飞书电子表格链接。'); return }
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setInspection(null)
    setError('')
    setInspecting(true)
    try {
      const next = await requestJson<FeishuInventoryInspection>('/api/feishu-inventory/inspect', { method: 'POST', body: JSON.stringify({ sourceUrl: normalized, totalRowPolicy }) })
      if (requestId !== requestRef.current) return
      setInspection(next)
      setRules((current) => reconcileRulesWithInspection({ ...current, totalRowPolicy }, next))
    } catch (caught) {
      if (requestId === requestRef.current) setError(issueMessage(caught, '读取来源表失败，请确认链接和访问权限。'))
    } finally {
      if (requestId === requestRef.current) setInspecting(false)
    }
  }

  const mappedSheets = inspection?.sheets ?? []
  const participatingSheets = mappedSheets.filter((sheet) => !rules.ignoredSheetNames.includes(sheet.sheetName))
  const participatingSources = [...new Set(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses))]
  const mappingValid = participatingSheets.length > 0
    && participatingSheets.every((sheet) => Boolean(rules.sheetProductMappings[sheet.sheetName]))
    && participatingSources.every((source) => Boolean(rules.warehouseMappings[source]))
  const canSave = Boolean(sourceUrl.trim() && inspection && mappingValid && !saving && !inspecting)

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      const payload = { sourceUrl: sourceUrl.trim(), rules: rulesForSave(rules, inspection!), expectedRevision: initialSettings.revision }
      onSaved(await requestJson<Settings>('/api/feishu-inventory/settings', { method: 'PUT', body: JSON.stringify(payload) }))
    } catch (caught) {
      setError(issueMessage(caught, '保存库存与在途来源表失败。'))
    } finally { setSaving(false) }
  }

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

  const hasPendingChanges = sourceUrl !== (initialSettings.sourceUrl ?? '') || Boolean(inspection)
  function requestClose() {
    if (saving) return
    if (hasPendingChanges && !discardWarning) {
      setDiscardWarning(true)
      return
    }
    onClose()
  }

  return <Modal title="配置库存与在途来源表" open onClose={requestClose} hideCloseButton={saving}>
    <div className="feishu-inventory-settings-modal"><Stack>
      {!initialSettings.credentialsConfigured ? <ErrorState message="当前 Stoka 飞书应用凭据不可用，无法读取来源表。" /> : null}
      {error ? <FormSummary tone="errors"><span role="alert">{error}</span></FormSummary> : null}
      {discardWarning ? <ErrorState message="尚有未保存的来源或映射修改。再次点击放弃更改才会关闭。" /> : null}
      <FormGrid>
        <Field label="飞书电子表格链接" value={sourceUrl} onChange={updateSourceUrl} placeholder="粘贴完整链接" required disabled={saving} />
        <div className="field">
          <div className="feishu-inventory-field-label"><span>合计行处理</span><HelpTip label="合计行处理说明" content="读取合计行会把标记为合计的行作为正常数据读取。若与明细落入同一 SKU 和仓库，预览会报重复并阻止同步。" /></div>
          <ChoiceSelectControl label="合计行处理" ariaLabel="合计行处理" selectedValues={[rules.totalRowPolicy]} onSelectedValuesChange={([value]) => updateTotalRowPolicy(value === 'include' ? 'include' : 'ignore')} options={[{ value: 'ignore', label: '忽略合计行' }, { value: 'include', label: '读取合计行' }]} disabled={saving} required sortOptions={false} />
        </div>
      </FormGrid>
      <FormActions><Button icon={<RefreshCw size={15} />} onClick={() => void inspect()} disabled={inspecting || saving || !initialSettings.credentialsConfigured} variant="primary">{inspecting ? '正在读取并匹配' : '读取并匹配'}</Button></FormActions>
      {inspection ? <>
        <div className="feishu-inventory-inspection-summary"><strong>{inspection.documentTitle}</strong><span>已识别 {inspection.sheets.length} 个工作表</span></div>
        <div className="feishu-inventory-mapping-heading"><h3>工作表与 SKU</h3></div>
        <DataTable ariaLabel="工作表与SKU映射" empty="来源表没有可匹配的工作表。" rows={mappedSheets} columns={[
          { key: 'sheet', title: '工作表', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryInspection['sheets'][number]).sheetName },
          { key: 'dates', title: '识别日期', width: 'content', render: (raw) => { const sheet = raw as unknown as FeishuInventoryInspection['sheets'][number]; return `库存 ${sheet.inventoryDate || '未识别'}；船期 ${sheet.transitDate || '未识别'}` } },
          { key: 'product', title: '对应 SKU', width: 'wide-content', render: (raw) => { const sheet = raw as unknown as FeishuInventoryInspection['sheets'][number];
            const ignored = rules.ignoredSheetNames.includes(sheet.sheetName)
            const selected = rules.sheetProductMappings[sheet.sheetName]
            return <ChoiceSelectControl label={`工作表 ${sheet.sheetName} 对应 SKU`} ariaLabel={`选择工作表 ${sheet.sheetName} 对应 SKU`} selectedValues={ignored ? [IGNORE] : selected ? [selected] : []} onSelectedValuesChange={([value]) => updateRules((current) => ({ ...current, ignoredSheetNames: value === IGNORE ? [...new Set([...current.ignoredSheetNames, sheet.sheetName])] : current.ignoredSheetNames.filter((name) => name !== sheet.sheetName), sheetProductMappings: { ...current.sheetProductMappings, [sheet.sheetName]: value === IGNORE ? '' : value ?? '' } }))} options={[...products.map((product) => ({ value: product.id, label: product.product_name })), { value: IGNORE, label: '忽略此工作表' }]} allLabel="请选择 SKU" required invalid={!ignored && !selected} disabled={saving} sortOptions={false} wrapOptionLabels />
          } },
        ]} />
        <div className="feishu-inventory-mapping-heading"><h3>来源仓库映射</h3><HelpTip label="来源仓库映射说明" content="每个来源仓库组合只能对应一个系统仓库，数量不会拆分到多个仓库。" /></div>
        <DataTable ariaLabel="来源仓库映射" empty="所选工作表未识别来源仓库。" rows={Object.values(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses.map((source) => ({ id: source, source, sheetNames: [sheet.sheetName] }))).reduce<Record<string, { id: string; source: string; sheetNames: string[] }>>((rows, row) => ({ ...rows, [row.source]: rows[row.source] ? { ...rows[row.source], sheetNames: [...rows[row.source].sheetNames, ...row.sheetNames] } : row }), {}))} columns={[
          { key: 'sheet', title: '工作表', width: 'identity', render: (raw) => (raw as unknown as { sheetNames: string[] }).sheetNames.join('、') },
          { key: 'source', title: '来源仓库', width: 'content', render: (raw) => (raw as unknown as { source: string }).source },
          { key: 'target', title: '系统仓库', width: 'wide-content', render: (raw) => { const row = raw as unknown as { source: string };
            const target = rules.warehouseMappings[row.source]
            return <ChoiceSelectControl label={`${row.source} 对应系统仓库`} ariaLabel={`选择 ${row.source} 对应系统仓库`} selectedValues={target ? [target] : []} onSelectedValuesChange={([value]) => updateRules((current) => ({ ...current, warehouseMappings: { ...current.warehouseMappings, [row.source]: value ?? null } }))} options={warehouses.map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) }))} allLabel="请选择系统仓库" required invalid={!target} disabled={saving} sortOptions={false} wrapOptionLabels />
          } },
        ]} />
        {mappedSheets.some((sheet) => sheet.errors.length) ? <ErrorState title="来源表存在需要处理的行" message={mappedSheets.flatMap((sheet) => sheet.errors.map((issue) => `${sheet.sheetName}${issue.rowNumber ? ` 第 ${issue.rowNumber} 行` : ''}：${issue.message}`)).join('；')} /> : null}
      </> : null}
      {inspection && !mappingValid ? <ErrorState message="至少保留一个参与同步的工作表，并完成其 SKU 和来源仓库映射后再保存。" /> : null}
      <FormActions><Button icon={<Save size={15} />} variant="primary" onClick={() => void save()} disabled={!canSave}>{saving ? '正在保存' : '保存配置'}</Button><Button onClick={requestClose} disabled={saving}>{discardWarning ? '放弃更改' : '取消'}</Button></FormActions>
    </Stack></div>
  </Modal>
}
