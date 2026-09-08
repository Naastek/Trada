import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, RefreshCw, Save } from 'lucide-react'
import { EmptyState, ErrorState, LoadingState, PermissionGate } from '@trada/ui/states'
import { HelpTip } from '@trada/ui/surfaces'
import { requestJson } from '../../api/client'
import { Button, ChoiceSelectControl, DataTable, Field, FormActions, FormGrid, FormSummary, Modal, Panel, Stack, TextAction } from '../../components/Primitives'
import type { AppData } from '../../types'
import { activeProducts, activeWarehouses, formatWarehouseName } from '../../utils/format'
import type { FeishuInventoryInspection, FeishuInventorySettings as Settings, InventoryImportTemplate, InventoryImportTemplateDraft } from '../../feishuInventory'
import './FeishuInventorySettings.css'

const IGNORE = '__ignore__'

function templateDraft(template?: InventoryImportTemplate | null): InventoryImportTemplateDraft {
  return template ? {
    name: template.name,
    isDefault: false,
    totalRowPolicy: template.totalRowPolicy,
    sheetProductMappings: { ...template.sheetProductMappings },
    ignoredSheetNames: [...(template.ignoredSheetNames ?? [])],
    warehouseColumn: template.warehouseColumn,
    quantityColumn: template.quantityColumn,
    dataStartRow: template.dataStartRow,
    quantityUnit: template.quantityUnit,
    warehouseMappings: { ...template.warehouseMappings },
  } : {
    name: '', isDefault: false, totalRowPolicy: 'ignore', sheetProductMappings: {}, ignoredSheetNames: [],
    warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton', warehouseMappings: {},
  }
}

function reconcileDraftWithInspection(draft: InventoryImportTemplateDraft, inspection: FeishuInventoryInspection): InventoryImportTemplateDraft {
  const sheetNames = new Set(inspection.sheets.map((sheet) => sheet.sheetName))
  const ignoredSheetNames = draft.ignoredSheetNames.filter((name) => sheetNames.has(name))
  const ignored = new Set(ignoredSheetNames)
  const participatingSheets = inspection.sheets.filter((sheet) => !ignored.has(sheet.sheetName))
  const sourceNames = [...new Set(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses))]
  return {
    ...draft,
    ignoredSheetNames,
    sheetProductMappings: Object.fromEntries(participatingSheets.map((sheet) => [sheet.sheetName, draft.sheetProductMappings[sheet.sheetName] ?? ''])),
    warehouseMappings: Object.fromEntries(sourceNames.map((source) => [source, draft.warehouseMappings[source] ?? null])),
  }
}

function draftForSave(draft: InventoryImportTemplateDraft, inspection: FeishuInventoryInspection): InventoryImportTemplateDraft {
  const reconciled = reconcileDraftWithInspection(draft, inspection)
  return {
    ...reconciled,
    name: reconciled.name.trim(),
    isDefault: false,
  }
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
  const [templates, setTemplates] = useState<InventoryImportTemplate[]>([])
  const [templateId, setTemplateId] = useState(initialSettings.templateId ?? '')
  const [inspection, setInspection] = useState<FeishuInventoryInspection | null>(null)
  const [draft, setDraft] = useState<InventoryImportTemplateDraft>(() => templateDraft(initialSettings.template))
  const [editingMappings, setEditingMappings] = useState(false)
  const [loadingTemplates, setLoadingTemplates] = useState(true)
  const [inspecting, setInspecting] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [discardWarning, setDiscardWarning] = useState(false)
  const requestRef = useRef(0)
  const products = useMemo(() => activeProducts(data), [data])
  const warehouses = useMemo(() => activeWarehouses(data), [data])
  const selectedTemplate = templates.find((template) => template.id === templateId) ?? null

  useEffect(() => {
    let active = true
    requestJson<{ rows?: InventoryImportTemplate[] }>('/api/inventory-import-templates')
      .then((response) => { if (active) setTemplates(Array.isArray(response.rows) ? response.rows : []) })
      .catch((caught) => { if (active) setError(issueMessage(caught, '读取库存导入模板失败。')) })
      .finally(() => { if (active) setLoadingTemplates(false) })
    return () => { active = false }
  }, [])

  function updateSourceUrl(value: string) {
    if (value === sourceUrl) return
    requestRef.current += 1
    setSourceUrl(value)
    setInspection(null)
    setError('')
  }

  function selectTemplate(nextId: string) {
    setTemplateId(nextId)
    const next = templates.find((item) => item.id === nextId) ?? null
    if (!editingMappings) setDraft(() => inspection ? reconcileDraftWithInspection(templateDraft(next), inspection) : templateDraft(next))
  }

  async function inspect() {
    const normalized = sourceUrl.trim()
    if (!normalized) { setError('请先粘贴完整的飞书电子表格链接。'); return }
    const requestId = requestRef.current + 1
    requestRef.current = requestId
    setInspection(null)
    setError('')
    setInspecting(true)
    try {
      const next = await requestJson<FeishuInventoryInspection>('/api/feishu-inventory/inspect', { method: 'POST', body: JSON.stringify({ sourceUrl: normalized }) })
      if (requestId !== requestRef.current) return
      setInspection(next)
      setDraft((current) => reconcileDraftWithInspection(current, next))
    } catch (caught) {
      if (requestId === requestRef.current) setError(issueMessage(caught, '读取来源表失败，请确认链接和访问权限。'))
    } finally {
      if (requestId === requestRef.current) setInspecting(false)
    }
  }

  const mappedSheets = inspection?.sheets ?? []
  const participatingSheets = mappedSheets.filter((sheet) => !draft.ignoredSheetNames.includes(sheet.sheetName))
  const participatingSources = [...new Set(participatingSheets.flatMap((sheet) => sheet.sourceWarehouses))]
  const mappingValid = participatingSheets.length > 0
    && participatingSheets.every((sheet) => Boolean(draft.sheetProductMappings[sheet.sheetName]))
    && participatingSources.every((source) => Boolean(draft.warehouseMappings[source]))
  const canSave = Boolean(sourceUrl.trim() && inspection && mappingValid && (editingMappings ? draft.name.trim() : templateId) && !saving)

  async function save() {
    if (!canSave) return
    setSaving(true)
    setError('')
    try {
      const payload = editingMappings
        ? { sourceUrl: sourceUrl.trim(), templateDraft: draftForSave(draft, inspection!), expectedRevision: initialSettings.revision }
        : { sourceUrl: sourceUrl.trim(), templateId, expectedRevision: initialSettings.revision }
      onSaved(await requestJson<Settings>('/api/feishu-inventory/settings', { method: 'PUT', body: JSON.stringify(payload) }))
    } catch (caught) {
      setError(issueMessage(caught, '保存库存与在途来源表失败。'))
    } finally { setSaving(false) }
  }

  function editMappings() {
    setEditingMappings(true)
    setDraft((current) => inspection ? reconcileDraftWithInspection(current, inspection) : templateDraft(selectedTemplate ?? initialSettings.template))
  }

  const hasPendingChanges = sourceUrl !== (initialSettings.sourceUrl ?? '') || Boolean(inspection) || editingMappings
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
          <span>原库存导入模板</span>
          <ChoiceSelectControl label="原库存导入模板" ariaLabel="选择原库存导入模板" selectedValues={templateId ? [templateId] : []} onSelectedValuesChange={([value]) => selectTemplate(value ?? '')} options={templates.map((template) => ({ value: template.id, label: template.isDefault ? `${template.name}（默认）` : template.name }))} allLabel="请选择模板" disabled={loadingTemplates || saving} required sortOptions={false} />
        </div>
      </FormGrid>
      <FormActions><Button icon={<RefreshCw size={15} />} onClick={() => void inspect()} disabled={inspecting || saving || !initialSettings.credentialsConfigured} variant="primary">{inspecting ? '正在读取并匹配' : '读取并匹配'}</Button></FormActions>
      {inspection ? <>
        <div className="feishu-inventory-inspection-summary"><strong>{inspection.documentTitle}</strong><span>已识别 {inspection.sheets.length} 个工作表</span></div>
        <div className="feishu-inventory-mapping-heading"><h3>工作表与 SKU</h3>{!editingMappings ? <TextAction icon={<Pencil size={13} />} onClick={editMappings}>编辑映射并另存模板</TextAction> : null}</div>
        {editingMappings ? <Field label="新模板名称" value={draft.name} onChange={(name) => setDraft((current) => ({ ...current, name }))} required disabled={saving} /> : null}
        <DataTable ariaLabel="工作表与SKU映射" empty="来源表没有可匹配的工作表。" rows={mappedSheets} columns={[
          { key: 'sheet', title: '工作表', width: 'identity', render: (raw) => (raw as unknown as FeishuInventoryInspection['sheets'][number]).sheetName },
          { key: 'dates', title: '识别日期', width: 'content', render: (raw) => { const sheet = raw as unknown as FeishuInventoryInspection['sheets'][number]; return `库存 ${sheet.inventoryDate || '未识别'}；船期 ${sheet.transitDate || '未识别'}` } },
          { key: 'product', title: '对应 SKU', width: 'wide-content', render: (raw) => { const sheet = raw as unknown as FeishuInventoryInspection['sheets'][number];
            const ignored = draft.ignoredSheetNames.includes(sheet.sheetName)
            const selected = draft.sheetProductMappings[sheet.sheetName]
            return <ChoiceSelectControl label={`工作表 ${sheet.sheetName} 对应 SKU`} ariaLabel={`选择工作表 ${sheet.sheetName} 对应 SKU`} selectedValues={ignored ? [IGNORE] : selected ? [selected] : []} onSelectedValuesChange={([value]) => setDraft((current) => reconcileDraftWithInspection({ ...current, ignoredSheetNames: value === IGNORE ? [...new Set([...current.ignoredSheetNames, sheet.sheetName])] : current.ignoredSheetNames.filter((name) => name !== sheet.sheetName), sheetProductMappings: { ...current.sheetProductMappings, [sheet.sheetName]: value === IGNORE ? '' : value ?? '' } }, inspection!))} options={[...products.map((product) => ({ value: product.id, label: product.product_name })), { value: IGNORE, label: '忽略此工作表' }]} allLabel="请选择 SKU" required invalid={!ignored && !selected} disabled={saving || !editingMappings} sortOptions={false} wrapOptionLabels />
          } },
        ]} />
        <div className="feishu-inventory-mapping-heading"><h3>来源仓库映射</h3><HelpTip label="来源仓库映射说明" content="每个来源仓库组合只能对应一个系统仓库，数量不会拆分到多个仓库。" /></div>
        <DataTable ariaLabel="来源仓库映射" empty="所选工作表未识别来源仓库。" rows={participatingSheets.flatMap((sheet) => sheet.sourceWarehouses.map((source) => ({ id: `${sheet.sheetId}:${source}`, sheetName: sheet.sheetName, source })))} columns={[
          { key: 'sheet', title: '工作表', width: 'identity', render: (raw) => (raw as unknown as { sheetName: string; source: string }).sheetName },
          { key: 'source', title: '来源仓库', width: 'content', render: (raw) => (raw as unknown as { sheetName: string; source: string }).source },
          { key: 'target', title: '系统仓库', width: 'wide-content', render: (raw) => { const row = raw as unknown as { sheetName: string; source: string };
            const target = draft.warehouseMappings[row.source]
            return <ChoiceSelectControl label={`${row.source} 对应系统仓库`} ariaLabel={`选择 ${row.source} 对应系统仓库`} selectedValues={target ? [target] : []} onSelectedValuesChange={([value]) => setDraft((current) => reconcileDraftWithInspection({ ...current, warehouseMappings: { ...current.warehouseMappings, [row.source]: value ?? null } }, inspection!))} options={warehouses.map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) }))} allLabel="请选择系统仓库" required invalid={!target} disabled={saving || !editingMappings} sortOptions={false} wrapOptionLabels />
          } },
        ]} />
        {mappedSheets.some((sheet) => sheet.errors.length) ? <ErrorState title="来源表存在需要处理的行" message={mappedSheets.flatMap((sheet) => sheet.errors.map((issue) => `${sheet.sheetName}${issue.rowNumber ? ` 第 ${issue.rowNumber} 行` : ''}：${issue.message}`)).join('；')} /> : null}
      </> : null}
      {inspection && !mappingValid ? <ErrorState message="至少保留一个参与同步的工作表，并完成其 SKU 和来源仓库映射后再保存。" /> : null}
      <FormActions><Button icon={<Save size={15} />} variant="primary" onClick={() => void save()} disabled={!canSave}>{saving ? '正在保存' : editingMappings ? '保存为新模板并启用' : '保存配置'}</Button><Button onClick={requestClose} disabled={saving}>{discardWarning ? '放弃更改' : '取消'}</Button></FormActions>
    </Stack></div>
  </Modal>
}
