import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react'
import { WorkspaceTabsPage } from '@trada/ui/workspaceTabs'
import { EmptyState, LoadingState } from '@trada/ui/states'
import { replaceSearchParams } from '@trada/shared/navigationState'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'

const DynamicInventoryPanel = lazy(() => import('../inventory/DynamicInventoryPanel').then((module) => ({ default: module.DynamicInventoryPanel })))
import { AlertTriangle, CalendarDays, CloudDownload, Pencil, Settings, Trash2, Upload, Warehouse } from 'lucide-react'
import type { InventoryRow, Product, WarehouseRow, AppData } from '../../types'
import { deleteJson, requestJson } from '../../api/client'
import { n, ton, compactDateTime, displayDate, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, optionLabel, todayLocalDate } from '../../utils/format'
import {
  Button,
  Checkbox,
  ChoiceSelectControl,
  DataTable,
  Field,
  FileInput,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  ImportForm,
  Message,
  Modal,
  PageActions,
  Panel,
  Stack,
  SearchField,
  SelectField,
  TableControlSummary,
  TableFilterChip,
  TableFilterDateRange,
  TableFilterNumber,
  TableFilterSelect,
  useXlsxImport,
  type DataTableColumn,
} from '../../components/Primitives'
import { defaultInventorySorts, emptyInventoryFilters, filterAndSortInventoryRows, isInventoryFilterActive, type InventorySortField, type InventoryTableFilters, type InventoryTableSort } from '../../inventoryTable'
import { inventoryTableStateUpdates, readInventoryTableState, replaceInventoryTransitSearchParams } from '../../inventoryTransitQuery'
import { isDateFilterActive, isNumberFilterActive } from '../../tableColumnFilters'
import { createTableSortChips, moveTableSort, nextTableSort, removeTableSort, sameTableSortStack, tableSortLabelFromColumns } from '../../tableControls'
import { Badge } from '../../components/Badge'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { parseNumeric12Scale3Text } from '../../businessInputValidation'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { InventoryTransitImportModal } from './InventoryTransitImportModal'
import { FeishuInventorySyncModal } from './FeishuInventorySyncModal'
import { InventoryEffectiveDateModal, type InventoryDateSelection } from './InventoryEffectiveDateModal'
import { TransitSchedulePanel } from './TransitSchedulePanel'
import type { InventoryImportTemplate, InventoryImportTemplateDraft } from '../../feishuInventory'
import './InventoryTemplateManager.css'

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

const ignoredSheetSelection = '__TRADA_IGNORE_SHEET__'
const totalRowSourcePattern = /^(?:合计|总计)\s*[:：]?$/

type InspectedSheet = {
  sheetName: string
  columns: Array<{ column: string; header: string; distinctValues: string[] }>
}

const unifiedInventoryFormat = {
  warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3,
  quantityUnit: 'ton', totalRowPolicy: 'ignore',
} as const

function usesUnifiedInventoryFormat(template: InventoryImportTemplateDraft) {
  return template.warehouseColumn === 'B' && template.quantityColumn === 'C'
    && template.dataStartRow === 3 && template.quantityUnit === 'ton' && template.totalRowPolicy === 'ignore'
}

function normalizedWarehouseSource(value: string) {
  return value
    .normalize('NFKC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((token) => token.trim().replace(/[\t ]+/g, ' ').toUpperCase())
    .filter(Boolean)
    .sort((left, right) => left.localeCompare(right, 'en'))
    .join('\n')
}

function warehouseSourceLabel(value: string) {
  return normalizedWarehouseSource(value).replace(/\n/g, ' + ') || value
}

function normalizedTemplateWarehouseMappings(mappings: Record<string, string | null>) {
  const result: Record<string, string | null> = {}
  for (const [source, target] of Object.entries(mappings)) {
    const key = normalizedWarehouseSource(source)
    // Old templates may contain aliases with different punctuation/case. A
    // conflicting target must be selected again, never chosen by entry order.
    result[key] = key in result && result[key] !== target ? null : target
  }
  return result
}

function totalRowPolicyLabel(policy: InventoryImportTemplate['totalRowPolicy']) {
  switch (policy) {
    case 'ignore':
      return '忽略合计行'
    case 'include':
      return '合计行计入数据'
    default: {
      const exhaustive: never = policy
      return exhaustive
    }
  }
}

function quantityUnitLabel(unit: InventoryImportTemplate['quantityUnit']) {
  switch (unit) {
    case 'ton':
      return '吨'
    case 'kilogram':
      return '千克'
    default: {
      const exhaustive: never = unit
      return exhaustive
    }
  }
}

const warehouseSourceTokenHints: Record<string, readonly string[]> = {
  HUANGPU: ['HUANGPU', '黄埔'],
  SHEKOU: ['SHEKOU', '蛇口'],
}

function warehouseCoversSourceToken(
  token: string,
  warehouse: Pick<WarehouseRow, 'warehouse_name' | 'warehouse_code' | 'port_name'>,
) {
  const haystack = `${warehouse.warehouse_name}\n${warehouse.port_name}\n${warehouse.warehouse_code}`
    .normalize('NFKC')
    .toUpperCase()
  const hints = warehouseSourceTokenHints[token] ?? [token]
  return hints.some((hint) => haystack.includes(hint.normalize('NFKC').toUpperCase()))
}

function uniqueWarehouseIdForSource(
  sourceValue: string,
  warehouses: Array<Pick<WarehouseRow, 'id' | 'warehouse_name' | 'warehouse_code' | 'port_name'>>,
) {
  const normalized = normalizedWarehouseSource(sourceValue)
  if (!normalized) return null
  const exactMatches = warehouses.filter((warehouse) => [warehouse.warehouse_name, warehouse.warehouse_code, warehouse.port_name]
    .some((value) => normalizedWarehouseSource(String(value ?? '')) === normalized))
  if (exactMatches.length === 1) return exactMatches[0].id
  if (exactMatches.length > 1) return null
  const tokens = normalized.split('\n').filter(Boolean)
  if (tokens.length < 2) return null
  const covering = warehouses.filter((warehouse) => tokens.every((token) => warehouseCoversSourceToken(token, warehouse)))
  return covering.length === 1 ? covering[0].id : null
}

function warehouseMappingsForSources(
  sourceValues: string[],
  warehouseMappings: Record<string, string | null>,
  fallbackForSource: (sourceValue: string) => string | null = () => null,
) {
  return Object.fromEntries(sourceValues.map((sourceValue) => {
    const key = normalizedWarehouseSource(sourceValue)
    return [key, warehouseMappings[key] ?? fallbackForSource(sourceValue)]
  }))
}

function isTotalRowSource(value: string) {
  return totalRowSourcePattern.test(value.normalize('NFKC').trim())
}

export function InventoryPage({
  data,
  reload,
  canEdit = true,
  canReadInventory = true,
  canReadTransit = true,
  canUploadInventoryTransit = false,
  canReadDynamicInventory = false,
  planModel = DEFAULT_PLAN_MODEL,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
  canReadDynamicInventory?: boolean
  planModel?: PlanModel
}) {
  const [requestedView, setRequestedView] = useState(() => new URLSearchParams(window.location.search).get('invView'))
  const inventoryView = canReadDynamicInventory && requestedView === 'dynamic' ? 'dynamic' : 'current'
  useEffect(() => {
    replaceSearchParams({ invView: inventoryView === 'dynamic' ? 'dynamic' : null })
  }, [inventoryView])
  useEffect(() => {
    const read = () => setRequestedView(new URLSearchParams(window.location.search).get('invView'))
    window.addEventListener('popstate', read)
    return () => window.removeEventListener('popstate', read)
  }, [])
  type InventoryImportSummary = {
    totalRows: number
    updateRows: number
    zeroRows: number
    skippedRows: number
    missingSystemRows: number
    errorRows: number
  }

  type InventoryDisplayRow = {
    key: string
    id: string
    warehouse_id: string
    product_id: string
    warehouse_name: string
    product_name: string
    on_hand_qty_ton: string
    available_qty_ton: string
    allocated_qty_ton: string
    frozen_qty_ton: string
    balance_date: string | null
    update_time: string
    status: string
    hasRecord: boolean
  }

  const initialTableState = readInventoryTableState()
  const [filters, setFilters] = useState<InventoryTableFilters>(initialTableState.filters)
  const [sort, setSort] = useState<InventoryTableSort[]>(initialTableState.sort)
  const [showImportModal, setShowImportModal] = useState(false)
  const [showInventoryTransitImport, setShowInventoryTransitImport] = useState(false)
  const [showFeishuInventorySync, setShowFeishuInventorySync] = useState(false)
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const [templates, setTemplates] = useState<InventoryImportTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [balanceDate, setBalanceDate] = useState(todayLocalDate())
  const [templateMode, setTemplateMode] = useState<'select' | 'create'>('select')
  const [templateSourceName, setTemplateSourceName] = useState('')
  const [templateRequiresSample, setTemplateRequiresSample] = useState(false)
  const [templateManagerMessage, setTemplateManagerMessage] = useState('')
  const [templateDraft, setTemplateDraft] = useState<InventoryImportTemplateDraft>({
    name: '',
    isDefault: false,
    totalRowPolicy: 'ignore',
    sheetProductMappings: {},
    ignoredSheetNames: [],
    warehouseColumn: '',
    quantityColumn: '',
    dataStartRow: 3,
    quantityUnit: 'ton',
    warehouseMappings: {},
  })
  const [inspectedSheets, setInspectedSheets] = useState<InspectedSheet[]>([])
  const [inspectBusy, setInspectBusy] = useState(false)
  const [inspectError, setInspectError] = useState('')
  const [templateBusy, setTemplateBusy] = useState(false)
  const [templateSaveError, setTemplateSaveError] = useState('')
  const [defaultTemplateBusy, setDefaultTemplateBusy] = useState(false)
  const [templateDeleteBusy, setTemplateDeleteBusy] = useState(false)
  const [templatesLoading, setTemplatesLoading] = useState(false)
  const [editingRow, setEditingRow] = useState<InventoryDisplayRow | null>(null)
  const [editingOnHandQtyTon, setEditingOnHandQtyTon] = useState('')
  const [editingReason, setEditingReason] = useState('')
  const [editingBusy, setEditingBusy] = useState(false)
  const [selectedInventoryKeys, setSelectedInventoryKeys] = useState<string[]>([])
  const [bulkAligning, setBulkAligning] = useState(false)
  const [dateSelection, setDateSelection] = useState<InventoryDateSelection[] | null>(null)
  const [bulkOnHandQtyByKey, setBulkOnHandQtyByKey] = useState<Record<string, string>>({})
  const [bulkAlignReason, setBulkAlignReason] = useState('')
  const [message, setMessage] = useState('')
  const inspectRequestIdRef = useRef(0)
  const selectedImportFileRef = useRef<File | null>(null)
  const templatesLoadingRef = useRef(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const importFlow = useXlsxImport<InventoryImportSummary>({
    previewEndpoint: () => inventoryImportPath('/api/inventories/import/preview'),
    confirmEndpoint: () => inventoryImportPath('/api/inventories/import/confirm'),
    previewErrorFallback: '库存数据预检失败',
    confirmErrorFallback: '库存数据同步失败',
    onMessage: setMessage,
    bindingKey: `${selectedTemplateId}:${balanceDate}`,
    canPreview: Boolean(selectedTemplateId && balanceDate),
  })
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const productOptions = useMemo(() => activeProducts(data), [data])
  const productSelectOptions = useMemo(() => productOptions.map((product) => ({ value: product.id, label: product.product_name })), [productOptions])
  const selectedTemplate = templates.find((template) => template.id === selectedTemplateId) ?? null

  function inventoryImportPath(path: string) {
    const query = new URLSearchParams({ templateId: selectedTemplateId, balanceDate })
    return `${path}?${query.toString()}`
  }

  function warehouseIdForSource(sourceValue: string) {
    return uniqueWarehouseIdForSource(sourceValue, warehouseOptions)
  }

  function defaultProductIdForSheet(sheet: InspectedSheet) {
    const sheetName = sheet.sheetName.trim()
    const exactMatches = productOptions.filter((product) => product.product_name.trim() === sheetName)
    if (exactMatches.length === 1) return exactMatches[0].id
    const containingMatches = productOptions.filter((product) => {
      const productName = product.product_name.trim()
      return productName.includes(sheetName) || sheetName.includes(productName)
    })
    return containingMatches.length === 1 ? containingMatches[0].id : ''
  }

  function sourcesForDraft(draft = templateDraft, sheets = inspectedSheets, useFile = Boolean(importFlow.file)) {
    // Without a workbook, edit the saved rules in full. Once a file is supplied,
    // only its actual sources may be saved; failed/pending scans never fall back.
    if (!useFile) return Object.keys(draft.warehouseMappings)
    const ignoredSheetNames = new Set(draft.ignoredSheetNames ?? [])
    return sheets
      .filter((sheet) => !ignoredSheetNames.has(sheet.sheetName))
      .flatMap((sheet) => sheet.columns.find((column) => column.column === draft.warehouseColumn)?.distinctValues ?? [])
      .map((value) => value.trim()).filter(Boolean)
      .filter((value) => draft.totalRowPolicy !== 'ignore' || !isTotalRowSource(value))
      .filter((value, index, values) => values.findIndex((candidate) => normalizedWarehouseSource(candidate) === normalizedWarehouseSource(value)) === index)
  }

  function hydrateDraftForSheets(sheets: InspectedSheet[], seedDraft?: InventoryImportTemplateDraft) {
    const firstSheet = sheets[0]
    const defaultWarehouseColumn = firstSheet?.columns.find((column) => /仓|warehouse/i.test(`${column.header} ${column.column}`))?.column ?? firstSheet?.columns[0]?.column ?? ''
    const defaultQuantityColumn = firstSheet?.columns.find((column) => /库存|数量|qty|quantity|stock/i.test(`${column.header} ${column.column}`))?.column ?? firstSheet?.columns[1]?.column ?? ''
    setTemplateDraft((current) => {
      const base = seedDraft ?? current
      const ignoredSheetNames = new Set(base.ignoredSheetNames ?? [])
      const nextDraft = {
        ...base,
        ignoredSheetNames: [...ignoredSheetNames].filter((name) => sheets.some((sheet) => sheet.sheetName === name)),
        warehouseColumn: base.warehouseColumn || defaultWarehouseColumn,
        quantityColumn: base.quantityColumn || defaultQuantityColumn,
        sheetProductMappings: Object.fromEntries(sheets
          .filter((sheet) => !ignoredSheetNames.has(sheet.sheetName))
          .map((sheet) => [sheet.sheetName, base.sheetProductMappings[sheet.sheetName] ?? defaultProductIdForSheet(sheet)])),
      }
      const sourceValues = sourcesForDraft(nextDraft, sheets, true)
      return {
        ...nextDraft,
        warehouseMappings: warehouseMappingsForSources(
          sourceValues,
          base.warehouseMappings,
          warehouseIdForSource,
        ),
      }
    })
  }

  async function inspectInventoryFile(
    file: File | null,
    dataStartRow: number,
    hydrateDraft = templateMode === 'create',
    seedDraft?: InventoryImportTemplateDraft,
  ) {
    const requestId = inspectRequestIdRef.current + 1
    inspectRequestIdRef.current = requestId
    setInspectedSheets([])
    setInspectError('')
    if (!file) {
      setInspectBusy(false)
      return
    }
    setInspectBusy(true)
    try {
      const body = new FormData()
      body.append('file', file)
      const response = await requestJson<{ sheets?: InspectedSheet[] }>(
        `/api/inventories/import/inspect?${new URLSearchParams({ dataStartRow: String(dataStartRow) }).toString()}`,
        { method: 'POST', body },
      )
      const sheets = Array.isArray(response.sheets) ? response.sheets : []
      if (requestId !== inspectRequestIdRef.current) return
      setInspectedSheets(sheets)
      if (hydrateDraft) hydrateDraftForSheets(sheets, seedDraft)
    } catch (error) {
      if (requestId !== inspectRequestIdRef.current) return
      setInspectError(error instanceof Error ? error.message : '读取工作表失败')
    } finally {
      if (requestId === inspectRequestIdRef.current) setInspectBusy(false)
    }
  }

  function selectInventoryFile(file: File | null) {
    if (templatesLoadingRef.current) {
      setMessage('正在读取导入模板，请稍后再选择文件')
      return
    }
    selectedImportFileRef.current = file
    importFlow.selectFile(file)
    const dataStartRow = templateMode === 'create' ? templateDraft.dataStartRow : selectedTemplate?.dataStartRow ?? 3
    void inspectInventoryFile(file, dataStartRow)
  }

  async function loadTemplates(resetSelection = false) {
    templatesLoadingRef.current = true
    setTemplatesLoading(true)
    try {
      const response = await requestJson<{ rows?: InventoryImportTemplate[] }>('/api/inventory-import-templates')
      const nextTemplates = Array.isArray(response.rows)
        ? response.rows.map((template) => ({
          ...template,
          ignoredSheetNames: template.ignoredSheetNames ?? [],
          warehouseMappings: normalizedTemplateWarehouseMappings(template.warehouseMappings),
        }))
        : []
      const defaultTemplate = nextTemplates.find((template) => template.isDefault)
      const candidateId = resetSelection ? '' : selectedTemplateId
      const nextSelectedId = candidateId && nextTemplates.some((template) => template.id === candidateId)
        ? candidateId
        : defaultTemplate?.id || nextTemplates[0]?.id || ''
      setTemplates(nextTemplates)
      setSelectedTemplateId(nextSelectedId)
      const nextSelected = nextTemplates.find((template) => template.id === nextSelectedId)
      if (selectedImportFileRef.current && nextSelected) void inspectInventoryFile(selectedImportFileRef.current, nextSelected.dataStartRow, false)
    } catch (error) {
      const message = error instanceof Error ? error.message : '读取库存导入模板失败'
      setMessage(message)
      setTemplateManagerMessage(message)
    } finally {
      templatesLoadingRef.current = false
      setTemplatesLoading(false)
    }
  }

  async function setSelectedTemplateAsDefault() {
    if (!selectedTemplate || selectedTemplate.isDefault) return
    setDefaultTemplateBusy(true)
    setMessage('')
    try {
      await requestJson<{ row?: InventoryImportTemplate }>(
        `/api/inventory-import-templates/${encodeURIComponent(selectedTemplate.id)}/default`,
        { method: 'POST' },
      )
      setTemplates((current) => current.map((template) => ({ ...template, isDefault: template.id === selectedTemplate.id })))
      setMessage(`已将 ${selectedTemplate.name} 设为默认导入模板`)
      setTemplateManagerMessage(`已将 ${selectedTemplate.name} 设为默认导入模板`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '设为默认导入模板失败')
      setTemplateManagerMessage(error instanceof Error ? error.message : '设为默认导入模板失败')
    } finally {
      setDefaultTemplateBusy(false)
    }
  }

  async function deleteSelectedTemplate() {
    if (!selectedTemplate) return
    if (templates.length <= 1) {
      setMessage('至少保留一份库存导入模板')
      return
    }
    const confirmed = await confirm({
      title: '确认删除导入模板',
      message: `确认删除「${selectedTemplate.name}」？模板规则创建后不能改写，删除后不能再用于新的导入。`,
      impact: selectedTemplate.isDefault
        ? ['当前默认模板被删除后，会自动把另一份模板设为默认。', '历史已确认导入仍保留当时的规则快照。']
        : ['删除后不可恢复；需要新规则时请再新建模板。', '历史已确认导入仍保留当时的规则快照。'],
      confirmLabel: '删除模板',
    })
    if (!confirmed) return
    setTemplateDeleteBusy(true)
    setMessage('')
    try {
      await deleteJson(`/api/inventory-import-templates/${encodeURIComponent(selectedTemplate.id)}`)
      setMessage(`已删除导入模板：${selectedTemplate.name}`)
      setTemplateManagerMessage(`已删除导入模板：${selectedTemplate.name}`)
      await loadTemplates()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除导入模板失败')
      setTemplateManagerMessage(error instanceof Error ? error.message : '删除导入模板失败')
    } finally {
      setTemplateDeleteBusy(false)
    }
  }

  function openTemplateManager() {
    if (templatesLoadingRef.current) return
    if (!showImportModal) {
      // An independent management visit starts with saved rules, not a sample
      // left behind by an earlier visit that could silently prune its mappings.
      inspectRequestIdRef.current += 1
      selectedImportFileRef.current = null
      importFlow.reset()
      setInspectedSheets([])
      setInspectError('')
      setInspectBusy(false)
    }
    setTemplateMode('select')
    setTemplateSaveError('')
    setTemplateManagerMessage('')
    setShowTemplateManager(true)
    void loadTemplates()
  }

  function closeTemplateManager() {
    if (templateBusy || templateDeleteBusy || defaultTemplateBusy) return
    inspectRequestIdRef.current += 1
    setInspectBusy(false)
    setShowTemplateManager(false)
    setTemplateMode('select')
    setTemplateSaveError('')
  }

  function startTemplateCreation() {
    beginTemplateDraft('copy')
  }

  function beginTemplateDraft(intent: 'edit' | 'copy' | 'new') {
    if (templatesLoadingRef.current) return
    const file = selectedImportFileRef.current
    const source = intent === 'new' ? null : selectedTemplate
    let name = source && intent === 'edit' ? `${source.name.slice(0, 85)}（修订）` : ''
    for (let revision = 2; name && templates.some((template) => template.name === name); revision += 1) {
      name = `${source!.name.slice(0, 85)}（修订 ${revision}）`
    }
    const baseDraft: InventoryImportTemplateDraft = source
      ? {
          name,
          isDefault: false,
          totalRowPolicy: source.totalRowPolicy,
          sheetProductMappings: { ...source.sheetProductMappings },
          ignoredSheetNames: [...(source.ignoredSheetNames ?? [])],
          warehouseColumn: source.warehouseColumn,
          quantityColumn: source.quantityColumn,
          dataStartRow: source.dataStartRow,
          quantityUnit: source.quantityUnit,
          warehouseMappings: { ...source.warehouseMappings },
        }
      : {
          name: '',
          isDefault: false,
          totalRowPolicy: 'ignore',
          sheetProductMappings: {},
          ignoredSheetNames: [],
          warehouseColumn: 'B',
          quantityColumn: 'C',
          dataStartRow: 3,
          quantityUnit: 'ton',
          warehouseMappings: {},
        }
    setTemplateMode('create')
    setTemplateSourceName(source?.name ?? '')
    setTemplateRequiresSample(!source || !usesUnifiedInventoryFormat(source))
    setTemplateManagerMessage('')
    setTemplateSaveError('')
    setTemplateDraft(baseDraft)
    setShowTemplateManager(true)
    if (file) void inspectInventoryFile(file, baseDraft.dataStartRow, true, baseDraft)
  }

  function convertDraftToUnifiedFormat() {
    const next = { ...templateDraft, ...unifiedInventoryFormat }
    setTemplateDraft(next)
    setTemplateRequiresSample(true)
    if (selectedImportFileRef.current) void inspectInventoryFile(selectedImportFileRef.current, 3, true, next)
  }

  function updateDraftSheet(sheetName: string, selection: string) {
    setTemplateDraft((current) => {
      const sheetProductMappings = { ...current.sheetProductMappings }
      const ignoredSheetNames = new Set(current.ignoredSheetNames ?? [])
      if (selection === ignoredSheetSelection) {
        delete sheetProductMappings[sheetName]
        ignoredSheetNames.add(sheetName)
      } else {
        ignoredSheetNames.delete(sheetName)
        sheetProductMappings[sheetName] = selection
      }
      const next = { ...current, sheetProductMappings, ignoredSheetNames: [...ignoredSheetNames] }
      return { ...next, warehouseMappings: warehouseMappingsForSources(sourcesForDraft(next), next.warehouseMappings, warehouseIdForSource) }
    })
  }

  const draftWarehouseSources = sourcesForDraft()
  const selectedTemplateInspectedSources = selectedTemplate ? sourcesForDraft(selectedTemplate, inspectedSheets) : []
  const selectedTemplateHasUnmappedWarehouses = Boolean(
    selectedTemplate && selectedTemplateInspectedSources.some((sourceValue) => !selectedTemplate.warehouseMappings[normalizedWarehouseSource(sourceValue)]),
  )
  const hasTemplateFile = Boolean(importFlow.file)
  const draftSheetNames = hasTemplateFile
    ? inspectedSheets.map((sheet) => sheet.sheetName)
    : [...new Set([...Object.keys(templateDraft.sheetProductMappings), ...templateDraft.ignoredSheetNames])]
  const mappedDraftSheetNames = draftSheetNames.filter((name) => !templateDraft.ignoredSheetNames.includes(name))
  const sheetsConfigured = draftSheetNames.length > 0 && draftSheetNames.every((name) => (
    productOptions.some((product) => product.id === templateDraft.sheetProductMappings[name])
    !== templateDraft.ignoredSheetNames.includes(name)
  ))
  const templateColumnsValid = usesUnifiedInventoryFormat(templateDraft) && mappedDraftSheetNames.length > 0 && (
    !hasTemplateFile || inspectedSheets.filter((sheet) => mappedDraftSheetNames.includes(sheet.sheetName)).every((sheet) => (
      sheet.columns.some((column) => column.column === templateDraft.warehouseColumn)
      && sheet.columns.some((column) => column.column === templateDraft.quantityColumn)
    ))
  )
  const unmappedDraftWarehouseSources = draftWarehouseSources.filter((sourceValue) => (
    !warehouseOptions.some((warehouse) => warehouse.id === templateDraft.warehouseMappings[normalizedWarehouseSource(sourceValue)])
  ))
  const templateSaveBlockers = [
    !templateDraft.name.trim() ? '请填写模板名称。' : '',
    !usesUnifiedInventoryFormat(templateDraft) ? '此规则不适用于库存与在途统一导入，请先转换为统一导入格式。' : '',
    templateRequiresSample && !hasTemplateFile ? '新建模板或转换读取格式后，请上传符合统一格式的样例文件并核对映射。' : '',
    inspectBusy ? '正在读取样例文件，请稍后保存。' : '',
    inspectError ? `样例文件读取失败：${inspectError}` : '',
    !draftSheetNames.length ? '请先上传样例文件，识别工作表和源仓库。' : '',
    draftSheetNames.length && !sheetsConfigured ? '每个工作表都必须选择启用的产品，或标记为忽略。' : '',
    draftSheetNames.length && !mappedDraftSheetNames.length ? '至少保留一个对应产品的库存工作表。' : '',
    hasTemplateFile && draftSheetNames.length && !templateColumnsValid ? '每个库存工作表都必须包含 B 列仓库和 C 列库存。' : '',
    draftSheetNames.length && !draftWarehouseSources.length ? '当前规则没有可映射的源仓库，请上传样例文件核对。' : '',
    unmappedDraftWarehouseSources.length ? `存在未映射或未启用的源仓库（${unmappedDraftWarehouseSources.map(warehouseSourceLabel).join('、')}），请选择对应仓库后再保存。` : '',
  ].filter(Boolean)
  const templateReadyToSave = templateSaveBlockers.length === 0
  const displayedTemplate = templateMode === 'create' ? templateDraft : selectedTemplate
  const displayedSheetNames = templateMode === 'create' ? draftSheetNames : selectedTemplate
    ? [...Object.keys(selectedTemplate.sheetProductMappings), ...selectedTemplate.ignoredSheetNames] : []
  const displayedWarehouseSources = templateMode === 'create' ? draftWarehouseSources : Object.keys(selectedTemplate?.warehouseMappings ?? {})
  const templateControlsBusy = templateBusy || inspectBusy || templatesLoading || templateDeleteBusy || defaultTemplateBusy

  function mappingsForCurrentFile() {
    const ignoredSheetNames = templateDraft.ignoredSheetNames ?? []
    return {
      sheetProductMappings: Object.fromEntries(
        Object.entries(templateDraft.sheetProductMappings).filter(([sheetName, productId]) => (
          Boolean(productId) && !ignoredSheetNames.includes(sheetName)
        )),
      ),
      ignoredSheetNames,
      warehouseMappings: warehouseMappingsForSources(draftWarehouseSources, templateDraft.warehouseMappings),
    }
  }

  async function saveTemplate(event: React.FormEvent) {
    event.preventDefault()
    if (templateBusy || !canEdit) return
    if (!templateReadyToSave) {
      setTemplateSaveError(templateSaveBlockers[0] ?? '请完成全部必填映射后再保存。')
      return
    }
    setTemplateSaveError('')
    setTemplateBusy(true)
    try {
      const currentFileMappings = mappingsForCurrentFile()
      const response = await requestJson<{ row?: InventoryImportTemplate }>('/api/inventory-import-templates', {
        method: 'POST',
        body: JSON.stringify({
          ...templateDraft,
          ...currentFileMappings,
          name: templateDraft.name.trim(),
        }),
      })
      const template = response.row
      if (!template?.id) throw new Error('创建库存导入模板后未返回模板')
      if (templateDraft.isDefault && !template.isDefault) {
        await requestJson(`/api/inventory-import-templates/${encodeURIComponent(template.id)}/default`, { method: 'POST' })
        template.isDefault = true
      }
      setTemplates((current) => {
        const withoutCreated = current.filter((item) => item.id !== template.id)
        return template.isDefault
          ? [...withoutCreated.map((item) => ({ ...item, isDefault: false })), template]
          : [...withoutCreated, template]
      })
      setSelectedTemplateId(template.id)
      setTemplateMode('select')
      setMessage(`已创建导入模板：${template.name}`)
      setTemplateManagerMessage(`已保存新模板「${template.name}」。${templateSourceName ? '原模板和历史导入规则已保留。' : '导入数据前仍需预检。'}`)
    } catch (error) {
      const message = error instanceof Error ? error.message : '创建库存导入模板失败'
      setTemplateSaveError(message)
      setMessage(message)
    } finally {
      setTemplateBusy(false)
    }
  }
  const inventoryRows = useMemo<InventoryDisplayRow[]>(() => {
    const byPair = new Map<string, InventoryRow[]>()
    for (const row of data.inventories) {
      const pairKey = `${row.warehouse_id}:${row.product_id}`
      byPair.set(pairKey, [...(byPair.get(pairKey) ?? []), row])
    }
    const toDisplayRow = (existing: InventoryRow, warehouse?: WarehouseRow, product?: Product): InventoryDisplayRow => ({
      key: existing.id,
      id: existing.id,
      warehouse_id: existing.warehouse_id,
      product_id: existing.product_id,
      warehouse_name: warehouse ? formatWarehouseName(warehouse) : String(existing.warehouse_name ?? existing.warehouse_id),
      product_name: product?.product_name ?? String(existing.product_name ?? existing.product_id),
      on_hand_qty_ton: existing.on_hand_qty_ton,
      available_qty_ton: String(existing.available_qty_ton),
      allocated_qty_ton: existing.allocated_qty_ton,
      frozen_qty_ton: existing.frozen_qty_ton,
      balance_date: existing.balance_date ?? null,
      update_time: existing.update_time,
      status: existing.status,
      hasRecord: true,
    })
    const warehouseById = new Map(warehouseOptions.map((warehouse) => [warehouse.id, warehouse]))
    const listedPairs = new Set<string>()
    const listedWarehouseRows = warehouseOptions.flatMap((warehouse) =>
      productOptions.flatMap((product) => {
        const pairKey = `${warehouse.id}:${product.id}`
        listedPairs.add(pairKey)
        const existingRows = byPair.get(pairKey) ?? []
        if (existingRows.length === 0) {
          const placeholder: InventoryDisplayRow = {
            key: `${warehouse.id}:${product.id}`,
            id: '',
            warehouse_id: warehouse.id,
            product_id: product.id,
            warehouse_name: warehouse.warehouse_name,
            product_name: product.product_name,
            on_hand_qty_ton: '0',
            available_qty_ton: '0',
            allocated_qty_ton: '0',
            frozen_qty_ton: '0',
            balance_date: null,
            update_time: '',
            status: 'normal',
            hasRecord: false,
          }
          return [placeholder]
        }
        return existingRows.map((existing) => toDisplayRow(existing, warehouse, product))
      }),
    )
    const leftoverProductRows = data.inventories
      .filter((existing) => warehouseById.has(existing.warehouse_id) && !listedPairs.has(`${existing.warehouse_id}:${existing.product_id}`))
      .map((existing) =>
        toDisplayRow(
          existing,
          warehouseById.get(existing.warehouse_id),
          data.products.find((product) => product.id === existing.product_id),
        ),
      )
    return [...listedWarehouseRows, ...leftoverProductRows]
  }, [data.inventories, data.products, productOptions, warehouseOptions])

  const visibleInventoryRows = useMemo(
    () => filterAndSortInventoryRows(inventoryRows, { filters, sort }),
    [filters, inventoryRows, sort],
  )

  useEffect(() => {
    replaceInventoryTransitSearchParams(inventoryTableStateUpdates(filters, sort))
  }, [filters, sort])
  const inventoryRowByKey = useMemo(() => new Map(inventoryRows.map((row) => [row.key, row])), [inventoryRows])
  const visibleInventoryKeys = useMemo(() => visibleInventoryRows.map((row) => row.key), [visibleInventoryRows])
  const visibleInventoryKeySet = useMemo(() => new Set(visibleInventoryKeys), [visibleInventoryKeys])
  const selectedVisibleInventoryKeys = useMemo(() => selectedInventoryKeys.filter((key) => visibleInventoryKeySet.has(key)), [selectedInventoryKeys, visibleInventoryKeySet])
  const selectedVisibleInventoryRows = useMemo(
    () => selectedVisibleInventoryKeys.flatMap((key) => {
      const row = inventoryRowByKey.get(key)
      return row ? [row] : []
    }),
    [inventoryRowByKey, selectedVisibleInventoryKeys],
  )
  const selectedInventoryKeySet = useMemo(() => new Set(selectedInventoryKeys), [selectedInventoryKeys])
  const allVisibleInventorySelected = visibleInventoryKeys.length > 0 && selectedVisibleInventoryKeys.length === visibleInventoryKeys.length
  const visibleInventoryTotals = useMemo(
    () => visibleInventoryRows.reduce(
      (summary, row) => ({
        onHandQtyTon: summary.onHandQtyTon + n(row.on_hand_qty_ton),
        unallocatedQtyTon: summary.unallocatedQtyTon + n(row.available_qty_ton),
        allocatedQtyTon: summary.allocatedQtyTon + n(row.allocated_qty_ton),
        frozenQtyTon: summary.frozenQtyTon + n(row.frozen_qty_ton),
      }),
      { onHandQtyTon: 0, unallocatedQtyTon: 0, allocatedQtyTon: 0, frozenQtyTon: 0 },
    ),
    [visibleInventoryRows],
  )
  const activeInventoryFilters = [
    filters.query.trim()
      ? {
          key: 'query',
          label: `搜索：${filters.query.trim()}`,
          onClear: () => setFilters((prev) => ({ ...prev, query: '' })),
        }
      : null,
    ...filters.warehouseIds.map((warehouseId) => ({
      key: `warehouse:${warehouseId}`,
      label: `仓库：${warehouseName(data, warehouseId)}`,
      onClear: () => setFilters((prev) => ({ ...prev, warehouseIds: prev.warehouseIds.filter((id) => id !== warehouseId) })),
    })),
    ...filters.productIds.map((productId) => ({
      key: `product:${productId}`,
      label: `产品：${productName(data, productId)}`,
      onClear: () => setFilters((prev) => ({ ...prev, productIds: prev.productIds.filter((id) => id !== productId) })),
    })),
    ...filters.statuses.map((status) => ({
      key: `status:${status}`,
      label: `状态：${optionLabel(inventoryStatusOptions, status)}`,
      onClear: () => setFilters((prev) => ({ ...prev, statuses: prev.statuses.filter((value) => value !== status) })),
    })),
    isNumberFilterActive(filters.onHand)
      ? { key: 'onHand', label: '库存余量已筛选', onClear: () => setFilters((prev) => ({ ...prev, onHand: null })) }
      : null,
    isNumberFilterActive(filters.allocated)
      ? { key: 'allocated', label: '已分配已筛选', onClear: () => setFilters((prev) => ({ ...prev, allocated: null })) }
      : null,
    isNumberFilterActive(filters.available)
      ? { key: 'available', label: '可用库存已筛选', onClear: () => setFilters((prev) => ({ ...prev, available: null })) }
      : null,
    isDateFilterActive(filters.balanceDate)
      ? { key: 'balanceDate', label: '库存有效日期已筛选', onClear: () => setFilters((prev) => ({ ...prev, balanceDate: null })) }
      : null,
    isDateFilterActive(filters.updated)
      ? { key: 'updated', label: '系统更新时间已筛选', onClear: () => setFilters((prev) => ({ ...prev, updated: null })) }
      : null,
  ].filter((filter): filter is TableFilterChip => Boolean(filter))
  const hasInventoryFilters = isInventoryFilterActive(filters)
  const tableInventoryTotals = visibleInventoryTotals
  const hasInventoryControls = Boolean(
    hasInventoryFilters || !sameTableSortStack(sort, defaultInventorySorts),
  )
  const inventoryAttention = useMemo(() => {
    const missingCount = visibleInventoryRows.filter((row) => !row.hasRecord).length
    const staleCount = visibleInventoryRows.filter((row) => row.status === 'stale').length
    const exceptionCount = visibleInventoryRows.filter((row) => row.status === 'exception').length

    return {
      missingCount,
      staleCount,
      exceptionCount,
      total: missingCount + staleCount + exceptionCount,
    }
  }, [visibleInventoryRows])
  const inventoryAttentionDescription = inventoryAttention.total > 0
    ? `${inventoryAttention.missingCount} 组未建记录，${inventoryAttention.staleCount} 组待确认，${inventoryAttention.exceptionCount} 组异常`
    : '筛选范围内库存记录齐全'
  const thisWeekTransit = useMemo(() => {
    const today = todayLocalDate()
    const end = new Date(`${today}T00:00:00.000Z`)
    end.setUTCDate(end.getUTCDate() + (7 - (end.getUTCDay() || 7)))
    const weekEnd = end.toISOString().slice(0, 10)
    const rows = data.shipments.filter((row) => row.available_date >= today && row.available_date <= weekEnd)
    return {
      weekEnd,
      count: new Set(rows.map((row) => row.id)).size,
      qtyTon: rows.reduce((total, row) => total + n(row.quantity_ton), 0),
    }
  }, [data.shipments])

  useEffect(() => {
    setSelectedInventoryKeys((current) => pruneSelection(current, inventoryRows.map((row) => row.key)))
  }, [inventoryRows])

  function openInventoryEditor(row: InventoryDisplayRow) {
    setMessage('')
    setEditingRow(row)
    setEditingOnHandQtyTon(row.on_hand_qty_ton)
    setEditingReason('')
  }

  async function saveInventoryBalance(event: React.FormEvent) {
    event.preventDefault()
    if (!editingRow) return
    const reason = editingReason.trim()
    if (!reason) {
      setMessage('请填写手动对齐原因')
      return
    }
    const parsedOnHandQty = parseNumeric12Scale3Text(editingOnHandQtyTon, '库存余量', true)
    if (!parsedOnHandQty.ok) {
      setMessage(parsedOnHandQty.message)
      return
    }
    const confirmed = await confirm({
      title: '确认手动对齐库存',
      message: `确认将 ${editingRow.warehouse_name} / ${editingRow.product_name} 库存手动对齐为 ${ton(parsedOnHandQty.value)} 吨？`,
      impact: [
        `原因：${reason}`,
        '保存后会写入库存快照并触发相关计算刷新。',
      ],
      confirmLabel: '确认对齐',
    })
    if (!confirmed) return
    setMessage('')
    setEditingBusy(true)
    try {
      const balanceDate = todayLocalDate()
      await requestJson('/api/inventories/align', {
        method: 'POST',
        body: JSON.stringify({
          ...(editingRow.hasRecord ? { id: editingRow.id } : {}),
          warehouseId: editingRow.warehouse_id,
          productId: editingRow.product_id,
          onHandQtyTon: parsedOnHandQty.value,
          balanceDate,
          reason,
        }),
      })
      await reload()
      setEditingRow(null)
      setEditingOnHandQtyTon('')
      setEditingReason('')
      setMessage('库存已手动对齐，更新时间已同步')
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '库存手动对齐失败')
    } finally {
      setEditingBusy(false)
    }
  }

  function startBulkAlign() {
    if (!selectedVisibleInventoryRows.length) return
    setBulkOnHandQtyByKey(Object.fromEntries(selectedVisibleInventoryRows.map((row) => [row.key, row.on_hand_qty_ton])))
    setBulkAlignReason('')
    setBulkAligning(true)
  }

  async function saveBulkInventoryAlignment(event: React.FormEvent) {
    event.preventDefault()
    const reason = bulkAlignReason.trim()
    if (!reason) {
      setMessage('请填写批量手动对齐原因')
      return
    }
    const rows: Array<{ id?: string; warehouseId: string; productId: string; onHandQtyTon: string }> = []
    for (const row of selectedVisibleInventoryRows) {
      const parsedQty = parseNumeric12Scale3Text(bulkOnHandQtyByKey[row.key] ?? '', '库存余量', true)
      if (!parsedQty.ok) {
        setMessage(`${row.warehouse_name} / ${row.product_name}：${parsedQty.message}`)
        return
      }
      rows.push({
        ...(row.hasRecord ? { id: row.id } : {}),
        warehouseId: row.warehouse_id,
        productId: row.product_id,
        onHandQtyTon: parsedQty.value,
      })
    }
    if (!rows.length) return
    const confirmed = await confirm({
      title: '确认批量手动对齐库存',
      message: `确认手动对齐 ${rows.length} 条库存余量？`,
      impact: [
        `原因：${reason}`,
        '保存后会逐条写入库存快照并触发相关计算刷新。',
      ],
      confirmLabel: '确认批量对齐',
    })
    if (!confirmed) return
    setMessage('')
    setEditingBusy(true)
    try {
      await requestJson('/api/inventories/bulk-align', {
        method: 'POST',
        body: JSON.stringify({ rows, balanceDate: todayLocalDate(), reason }),
      })
      await reload()
      setSelectedInventoryKeys([])
      setBulkAligning(false)
      setMessage(`已手动对齐 ${rows.length} 条库存`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量库存手动对齐失败')
    } finally {
      setEditingBusy(false)
    }
  }

  async function bulkDeleteInventories() {
    if (!selectedVisibleInventoryRows.length) return
    if (selectedVisibleInventoryRows.some((row) => !row.hasRecord)) {
      setMessage('所选库存包含尚未创建的占位行，不能删除；请取消占位行后再删除真实库存记录。')
      return
    }
    const ids = selectedVisibleInventoryRows.map((row) => row.id)
    const confirmed = await confirm({
      title: '确认批量删除库存记录',
      message: `确认删除 ${ids.length} 条当前库存记录？`,
      impact: ['只删除当前库存记录，不删除历史库存快照。'],
      confirmLabel: '删除所选库存',
    })
    if (!confirmed) return
    setMessage('')
    setEditingBusy(true)
    try {
      await requestJson('/api/inventories/bulk-delete', { method: 'POST', body: JSON.stringify({ ids }) })
      await reload()
      setSelectedInventoryKeys([])
      setMessage(`已删除 ${ids.length} 条当前库存记录`)
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '批量删除库存失败')
    } finally {
      setEditingBusy(false)
    }
  }

  async function confirmImport() {
    if (!importFlow.preview || importFlow.preview.summary.errorRows > 0) return
    const confirmed = await confirm({
      title: '确认同步库存数据',
      message: `确认同步 ${importFlow.preview.summary.updateRows} 条库存余量？`,
      impact: [
        `清零 ${importFlow.preview.summary.zeroRows} 条，跳过 ${importFlow.preview.summary.skippedRows} 条。`,
        '同步后后端会按库存对齐来源记录快照。',
      ],
      confirmLabel: '确认同步',
    })
    if (!confirmed) return
    const result = await importFlow.runConfirm<{ summary: InventoryImportSummary }>()
    if (!result) return
    await reload()
    setShowImportModal(false)
    importFlow.reset()
    setMessage(`库存数据已同步：更新 ${result.summary.updateRows} 条，清零 ${result.summary.zeroRows} 条`)
  }

  const inventoryTableColumns = [
    ...(canEdit ? [{
      key: 'select',
      title: '选择',
      width: 'compact-control' as const,
      footer: '合计',
      render: (row: Record<string, unknown>) => {
        const inventory = row as unknown as InventoryDisplayRow
        return <Checkbox ariaLabel={`选择库存 ${inventory.key}`} checked={selectedInventoryKeySet.has(inventory.key)} disabled={editingBusy || bulkAligning} onCheckedChange={() => setSelectedInventoryKeys((current) => toggleSelection(current, inventory.key))} />
      },
    }] : []),
    {
      key: 'warehouse',
      title: '仓库',
      width: 'identity',
      sortField: 'warehouse',
      filterActive: filters.warehouseIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选仓库"
          value={filters.warehouseIds}
          onChange={(warehouseIds) => setFilters((prev) => ({ ...prev, warehouseIds }))}
          options={warehouseOptions.map((row) => ({ value: row.id, label: formatWarehouseName(row) }))}
          allLabel="全部仓库"
          allowMultiSelect
        />
      ),
      footer: canEdit ? '—' : '合计',
      render: (row) => warehouseName(data, String(row.warehouse_id)),
    },
    {
      key: 'product',
      title: '产品',
      width: 'identity',
      sortField: 'product',
      filterActive: filters.productIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选产品"
          value={filters.productIds}
          onChange={(productIds) => setFilters((prev) => ({ ...prev, productIds }))}
          options={data.products.filter((row) => row.storage_state !== 'pending').map((row) => ({ value: row.id, label: row.product_name }))}
          allLabel="全部产品"
          allowMultiSelect
        />
      ),
      footer: '—',
      render: (row) => String(row.product_name),
    },
    {
      key: 'onHand',
      title: '库存余量',
      width: 'quantity',
      sortField: 'onHand',
      filterActive: isNumberFilterActive(filters.onHand),
      filterControl: (
        <TableFilterNumber value={filters.onHand} onChange={(onHand) => setFilters((prev) => ({ ...prev, onHand }))} />
      ),
      footer: ton(visibleInventoryTotals.onHandQtyTon),
      render: (row) => ton(row.on_hand_qty_ton),
    },
    {
      key: 'allocated',
      title: '已分配',
      width: 'quantity',
      sortField: 'allocated',
      filterActive: isNumberFilterActive(filters.allocated),
      filterControl: (
        <TableFilterNumber value={filters.allocated} onChange={(allocated) => setFilters((prev) => ({ ...prev, allocated }))} />
      ),
      footer: ton(visibleInventoryTotals.allocatedQtyTon),
      render: (row) => ton(row.allocated_qty_ton),
    },
    {
      key: 'frozen',
      title: '冻结',
      width: 'quantity',
      footer: ton(visibleInventoryTotals.frozenQtyTon),
      render: (row) => ton(row.frozen_qty_ton),
    },
    {
      key: 'available',
      title: '可用库存',
      width: 'quantity',
      sortField: 'available',
      filterActive: isNumberFilterActive(filters.available),
      filterControl: (
        <TableFilterNumber value={filters.available} onChange={(available) => setFilters((prev) => ({ ...prev, available }))} />
      ),
      footer: ton(visibleInventoryTotals.unallocatedQtyTon),
      render: (row) => ton(row.available_qty_ton),
    },
    {
      key: 'balanceDate',
      title: '库存有效日期',
      width: 'date',
      sortField: 'balanceDate',
      filterActive: isDateFilterActive(filters.balanceDate),
      filterControl: (
        <TableFilterDateRange value={filters.balanceDate} onChange={(balanceDate) => setFilters((prev) => ({ ...prev, balanceDate }))} />
      ),
      footer: '—',
      render: (row) => displayDate(row.balance_date),
    },
    {
      key: 'updated',
      title: '系统更新时间',
      width: 'date',
      sortField: 'updated',
      filterActive: isDateFilterActive(filters.updated),
      filterControl: (
        <TableFilterDateRange value={filters.updated} onChange={(updated) => setFilters((prev) => ({ ...prev, updated }))} />
      ),
      footer: '—',
      render: (row) => compactDateTime(String(row.update_time)),
    },
    {
      key: 'status',
      title: '状态',
      width: 'status',
      sortField: 'status',
      filterActive: filters.statuses.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选状态"
          value={filters.statuses}
          onChange={(statuses) => setFilters((prev) => ({ ...prev, statuses }))}
          options={inventoryStatusOptions}
          allLabel="全部状态"
          allowMultiSelect
        />
      ),
      footer: '—',
      render: (row) => <Badge value={String(row.status)} />,
    },
    ...(canEdit
      ? [{
          key: 'actions',
          title: '操作',
          width: 'actions' as const,
          footer: '—',
          render: (row: Record<string, unknown>) => (
            <IconButton
              icon={<Pencil size={15} />}
              label="手动对齐库存"
              onClick={() => openInventoryEditor(row as unknown as InventoryDisplayRow)}
            />
          ),
        }]
      : []),
  ] satisfies Array<DataTableColumn<Record<string, unknown>>>

  return (
    <WorkspaceTabsPage
      title="库存与在途"
      label="库存视图"
      value={inventoryView}
      options={[{ value: 'current', label: '库存与在途' }, ...(canReadDynamicInventory ? [{ value: 'dynamic', label: '动态库存' }] : [])]}
      onChange={setRequestedView}
      actions={inventoryView === 'current' && (canUploadInventoryTransit || canEdit) ? (
        <PageActions>
          {canUploadInventoryTransit ? <Button icon={<CloudDownload size={15} />} variant="primary" onClick={() => setShowFeishuInventorySync(true)}>从飞书读取</Button> : null}
          {canUploadInventoryTransit ? <Button icon={<Upload size={15} />} onClick={() => setShowInventoryTransitImport(true)}>上传库存与在途</Button> : null}
          {canEdit ? <Button icon={<Settings size={15} />} onClick={openTemplateManager}>管理导入模板</Button> : null}
        </PageActions>
      ) : undefined}
    >
      {inventoryView === 'dynamic' ? <Suspense fallback={<LoadingState message="正在打开动态库存…" />}><DynamicInventoryPanel data={data} planModel={planModel} /></Suspense> : <Stack>
        {canReadInventory ? <>
        <DynamicSummary
          preferenceKey="inventory-transit"
          title="库存与在途概览"
          defaultVisibleCount={5}
          items={[
            {
              id: 'inventory-attention',
              label: '待确认项',
              value: inventoryAttention.total,
              description: inventoryAttentionDescription,
              icon: <AlertTriangle size={14} aria-hidden="true" />,
              severity: inventoryAttention.exceptionCount > 0 ? 'critical' : 'attention',
              state: inventoryAttention.exceptionCount > 0 ? 'error' : inventoryAttention.missingCount > 0 ? 'unknown' : inventoryAttention.staleCount > 0 ? 'stale' : 'ready',
              statusLabel: inventoryAttention.exceptionCount > 0 ? '异常' : inventoryAttention.missingCount > 0 ? '待确认' : inventoryAttention.staleCount > 0 ? '已过期' : undefined,
              active: inventoryAttention.total > 0,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              id: 'current-inventory',
              label: '当前库存',
              value: `${ton(tableInventoryTotals.onHandQtyTon)} 吨`,
              description: `可用 ${ton(tableInventoryTotals.unallocatedQtyTon)} 吨，已分配 ${ton(tableInventoryTotals.allocatedQtyTon)} 吨，冻结 ${ton(tableInventoryTotals.frozenQtyTon)} 吨`,
              icon: <Warehouse size={14} aria-hidden="true" />,
              severity: 'info',
              active: tableInventoryTotals.onHandQtyTon > 0,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            ...(canReadTransit ? [{
              id: 'this-week-inbound-plan',
              label: '本周预计入仓',
              value: `${ton(thisWeekTransit.qtyTon)} 吨`,
              description: `${thisWeekTransit.count} 条在途计划，按计划可用日统计，截至 ${displayDate(thisWeekTransit.weekEnd)}；不代表船舶数量`,
              icon: <CalendarDays size={14} aria-hidden="true" />,
              severity: 'attention' as const,
              active: thisWeekTransit.count > 0,
              onClick: () => scrollToSection('transit-schedule-panel'),
            }] : []),
          ]}
        />
        <Message value={message} />
        <FeishuInventorySyncModal
          open={showFeishuInventorySync}
          onClose={() => setShowFeishuInventorySync(false)}
          reload={reload}
          onCompleted={setMessage}
        />
        <Modal title="上传库存数据" open={showImportModal} onClose={() => {
          closeTemplateManager()
          setShowImportModal(false)
        }}>
            <Stack>
              <FormGrid>
                <SelectField
                  label="导入模板"
                  value={selectedTemplateId}
                  onChange={(templateId) => {
                    if (templatesLoadingRef.current) return
                    const file = importFlow.file
                    const nextTemplate = templates.find((template) => template.id === templateId)
                    setSelectedTemplateId(templateId)
                    if (file) void inspectInventoryFile(file, nextTemplate?.dataStartRow ?? 3, false)
                  }}
                  options={templates.map((template) => ({ value: template.id, label: template.name }))}
                  emptyLabel="请选择导入模板"
                  sortOptions={false}
                  disabled={templatesLoading}
                  createAction={{ label: '＋ 新建导入模板', onSelect: startTemplateCreation, disabled: templatesLoading }}
                />
                <Field
                  label="库存有效日期"
                  required
                  type="date"
                  value={balanceDate}
                  disabled={templatesLoading}
                  onChange={(nextDate) => {
                    setBalanceDate(nextDate)
                  }}
                />
              </FormGrid>
              <FormActions inline>
                <Button disabled={templatesLoading} icon={<Settings size={15} aria-hidden="true" />} onClick={openTemplateManager}>
                  管理模板
                </Button>
              </FormActions>
              {!selectedTemplate ? (
                <>
                  <FormSummary tone="errors">尚未选择导入模板。请先管理模板并完成规则配置后再导入。</FormSummary>
                  <FormActions inline>
                    <Button disabled={templatesLoading} onClick={startTemplateCreation}>新建导入模板</Button>
                  </FormActions>
                </>
              ) : null}
              {selectedTemplateHasUnmappedWarehouses ? (
                <>
                  <FormSummary tone="errors">{selectedTemplate?.name} 存在未映射的源仓库，不能用于导入。请新建一份模板，为本次文件中的每个来源明确选择一个 Stoka 仓库。</FormSummary>
                  <FormActions inline>
                    <Button disabled={templatesLoading || inspectBusy} variant="primary" onClick={startTemplateCreation}>新建模板并补齐仓库映射</Button>
                  </FormActions>
                </>
              ) : null}
              <ImportForm
                busy={importFlow.busy || inspectBusy}
                busyLabel="正在核对库存数据…"
                confirmDisabled={!selectedTemplate || selectedTemplateHasUnmappedWarehouses || !importFlow.preview || (importFlow.preview.summary?.errorRows ?? 0) > 0 || (importFlow.preview.summary?.updateRows ?? 0) === 0}
                errors={importFlow.preview?.errors}
                file={importFlow.file}
                fileLabel="已填写库存数据文件"
                filePlaceholder="请选择按模板规则填写后的 XLSX 文件"
                previewLabel="重新预检"
                showPreviewAction={Boolean(importFlow.file && importFlow.previewStatus === 'error')}
                notes={(
                  <>
                    <span>模板：<strong>{selectedTemplate?.name ?? '未选择'}</strong>；库存有效日期：<strong>{balanceDate || '未填写'}</strong>。</span>
                    {inspectBusy ? <span>正在读取工作表和可匹配的仓库值。</span> : null}
                    {!inspectBusy && inspectedSheets.length ? <span>已扫描 {inspectedSheets.length} 个工作表：{inspectedSheets.map((sheet) => sheet.sheetName).join('、')}。</span> : null}
                    {inspectError ? <span>{inspectError}</span> : null}
                  </>
                )}
                summary={importFlow.preview?.summary ? [
                  { label: '总行数', value: importFlow.preview.summary.totalRows },
                  { label: '更新', value: importFlow.preview.summary.updateRows },
                  { label: '清零', value: importFlow.preview.summary.zeroRows },
                  { label: '跳过', value: importFlow.preview.summary.skippedRows },
                  { label: '缺少组合', value: importFlow.preview.summary.missingSystemRows },
                  { label: '错误', value: importFlow.preview.summary.errorRows },
                ] : null}
                onCancel={() => {
                  closeTemplateManager()
                  setShowImportModal(false)
                }}
                onConfirm={() => void confirmImport()}
                onFileSelect={selectInventoryFile}
                onPreview={() => void importFlow.runPreview()}
              />
            </Stack>
        </Modal>
        <Modal title="库存导入模板管理" open={showTemplateManager} onClose={closeTemplateManager}>
          <div className="inventory-template-manager">
            <FormGrid onInvalid={(event) => {
              event.preventDefault()
              setTemplateSaveError(templateSaveBlockers[0] ?? '请完成全部必填映射后再保存。')
            }} onSubmit={(event) => {
              if (templateMode === 'create') void saveTemplate(event)
              else event.preventDefault()
            }}>
              <div className="inventory-template-manager__toolbar">
                {templateMode === 'create' ? (
                  <>
                    <Field label="模板名称" required value={templateDraft.name} disabled={templateControlsBusy} onChange={(name) => setTemplateDraft((current) => ({ ...current, name }))} placeholder="为这份规则填写新名称" />
                    <SelectField
                      label="默认模板"
                      value={templateDraft.isDefault ? 'yes' : 'no'}
                      disabled={templateControlsBusy}
                      onChange={(value) => setTemplateDraft((current) => ({ ...current, isDefault: value === 'yes' }))}
                      options={[{ value: 'no', label: '保持当前默认模板' }, { value: 'yes', label: '将新模板设为默认' }]}
                      sortOptions={false}
                    />
                  </>
                ) : (
                  <>
                    <SelectField
                      label="当前模板"
                      value={selectedTemplateId}
                      onChange={(templateId) => {
                        if (templatesLoadingRef.current) return
                        setTemplateManagerMessage('')
                        const file = selectedImportFileRef.current
                        const nextTemplate = templates.find((template) => template.id === templateId)
                        setSelectedTemplateId(templateId)
                        if (file) void inspectInventoryFile(file, nextTemplate?.dataStartRow ?? 3, false)
                      }}
                      options={templates.map((template) => ({ value: template.id, label: template.name }))}
                      emptyLabel="请选择导入模板"
                      sortOptions={false}
                      disabled={templateControlsBusy}
                    />
                    {selectedTemplate?.isDefault ? <span className="inventory-template-manager__default">默认模板</span> : null}
                    <FormActions inline>
                      {selectedTemplate ? <Button variant="primary" icon={<Pencil size={14} aria-hidden="true" />} disabled={templateControlsBusy} onClick={() => beginTemplateDraft('edit')}>修改规则</Button> : null}
                      {selectedTemplate ? <Button disabled={templateControlsBusy} onClick={startTemplateCreation}>复制新建</Button> : null}
                      <Button disabled={templateControlsBusy} onClick={() => beginTemplateDraft('new')}>新建模板</Button>
                    </FormActions>
                  </>
                )}
              </div>
              {templateManagerMessage ? <FormSummary><span role="status">{templateManagerMessage}</span></FormSummary> : null}
              {templatesLoading ? <LoadingState message="正在读取导入模板…" /> : null}
              {templateMode === 'create' ? (
                <FormSummary>
                  <span>{templateSourceName ? `正在修改「${templateSourceName}」的规则副本。` : '新建库存与在途导入模板。'}保存会生成新模板，原模板和历史导入记录不变。</span>
                </FormSummary>
              ) : null}
              {displayedTemplate ? (
                <>
                  <section className="inventory-template-manager__section" aria-label="文件读取规则">
                    <div className="inventory-template-manager__section-heading">
                      <h3>文件读取规则</h3>
                      <span className="muted">{usesUnifiedInventoryFormat(displayedTemplate) ? '统一导入 · 固定格式' : '历史自定义格式'}</span>
                    </div>
                    <dl className="inventory-template-manager__rules">
                      <div><dt>数据起始行</dt><dd>第 {displayedTemplate.dataStartRow} 行</dd></div>
                      <div><dt>仓库列</dt><dd>{displayedTemplate.warehouseColumn} 列</dd></div>
                      <div><dt>库存列</dt><dd>{displayedTemplate.quantityColumn} 列</dd></div>
                      <div><dt>库存单位</dt><dd>{quantityUnitLabel(displayedTemplate.quantityUnit)}</dd></div>
                      <div><dt>合计行策略</dt><dd>{totalRowPolicyLabel(displayedTemplate.totalRowPolicy)}</dd></div>
                      {usesUnifiedInventoryFormat(displayedTemplate) ? <div><dt>在途读取范围</dt><dd>D 列起，第 2 行填写周数</dd></div> : null}
                    </dl>
                    {usesUnifiedInventoryFormat(displayedTemplate) ? (
                      <p className="muted">库存与在途统一导入使用以上固定格式；工作表对应产品和来源仓库映射可修改。合计行只用于汇总，不重复计入库存。</p>
                    ) : (
                      <>
                        <FormSummary tone="errors">此模板不适用于“上传库存与在途”。统一导入要求 B 列仓库、C 列库存、D 列起在途、第 3 行开始、单位吨，并忽略合计行。</FormSummary>
                        {templateMode === 'create' ? <Button disabled={templateControlsBusy} onClick={convertDraftToUnifiedFormat}>转换为统一导入格式</Button> : <p className="muted">点击“修改规则”后可转换副本，历史模板保持原样。</p>}
                      </>
                    )}
                  </section>
                  {templateMode === 'create' ? (
                    <section className="inventory-template-manager__section" aria-label="样例文件">
                      <h3>样例文件</h3>
                      <p className="muted">{templateRequiresSample ? '新建模板或转换读取格式后，必须上传符合 B/C 列、吨单位的样例并核对映射。转换规则不会改写文件内容。' : '修改已有映射无需上传；识别新的工作表或来源仓库时，请上传样例。'}保存时仅保留样例出现的映射，样例不会写入库存或在途。</p>
                      <FileInput accept=".xlsx" file={importFlow.file} label="用于识别工作表的库存文件" placeholder="选择库存与在途 XLSX 样例文件" disabled={templateBusy} onFileSelect={selectInventoryFile} />
                      {inspectBusy ? <LoadingState message="正在读取样例文件…" /> : null}
                      {inspectError ? <FormSummary tone="errors">{inspectError}</FormSummary> : null}
                    </section>
                  ) : null}
                  <section className="inventory-template-manager__section" aria-label="工作表与产品">
                    <div className="inventory-template-manager__section-heading"><h3>工作表与产品</h3><span className="muted">{displayedSheetNames.length} 个工作表</span></div>
                    <div className="inventory-template-manager__mapping-table">
                      <DataTable
                        ariaLabel="工作表与产品映射"
                        empty="尚未配置工作表，请先上传样例文件。"
                        rows={displayedSheetNames.map((sheetName) => ({ id: sheetName, sheetName }))}
                        columns={[
                          { key: 'source', title: '文件中的工作表', width: 'identity', render: (row) => String(row.sheetName) },
                          { key: 'target', title: '对应产品或处理方式', width: 'wide-content', render: (row) => {
                            const sheetName = String(row.sheetName)
                            const ignored = displayedTemplate.ignoredSheetNames.includes(sheetName)
                            const targetId = displayedTemplate.sheetProductMappings[sheetName]
                            const product = productOptions.find((item) => item.id === targetId)
                            const invalid = !ignored && !product
                            return <>
                              {templateMode === 'create' ? (
                                <ChoiceSelectControl label={`工作表「${sheetName}」对应产品或处理方式`} ariaLabel={`选择工作表「${sheetName}」对应产品或处理方式`} selectedValues={ignored ? [ignoredSheetSelection] : targetId ? [targetId] : []} onSelectedValuesChange={([value]) => updateDraftSheet(sheetName, value ?? '')} options={[...productSelectOptions, { value: ignoredSheetSelection, label: '忽略此工作表（说明或备注）' }]} allLabel="请选择产品或处理方式" disabled={templateControlsBusy} invalid={invalid} required sortOptions={false} wrapOptionLabels />
                              ) : ignored ? '忽略此工作表' : product?.product_name}
                              {invalid ? <span className="inventory-template-manager__invalid">{targetId ? '原产品未启用，请重新选择' : '未选择产品'}</span> : null}
                            </>
                          } },
                        ]}
                      />
                    </div>
                  </section>
                  <section className="inventory-template-manager__section" aria-label="仓库映射">
                    <div className="inventory-template-manager__section-heading"><h3>仓库映射</h3><span className="muted">{displayedWarehouseSources.length} 个来源</span></div>
                    <p className="muted">每个来源对应一个系统仓库，不会自动拆分或重复计入多个仓库。</p>
                    <div className="inventory-template-manager__mapping-table">
                      <DataTable
                        ariaLabel="来源仓库映射"
                        empty="尚未配置仓库映射，请上传样例文件识别来源。"
                        rows={displayedWarehouseSources.map((source) => ({ id: normalizedWarehouseSource(source), source }))}
                        columns={[
                          { key: 'source', title: '文件中的仓库名称', width: 'identity', render: (row) => warehouseSourceLabel(String(row.source)) },
                          { key: 'target', title: '对应系统仓库', width: 'wide-content', render: (row) => {
                            const source = String(row.source)
                            const sourceKey = normalizedWarehouseSource(source)
                            const targetId = displayedTemplate.warehouseMappings[sourceKey]
                            const warehouse = warehouseOptions.find((item) => item.id === targetId)
                            return <>
                              {templateMode === 'create' ? (
                                <ChoiceSelectControl label={`仓库映射：${warehouseSourceLabel(source)}`} ariaLabel={`选择仓库映射：${warehouseSourceLabel(source)}`} selectedValues={targetId ? [targetId] : []} onSelectedValuesChange={([value]) => setTemplateDraft((current) => ({ ...current, warehouseMappings: { ...current.warehouseMappings, [sourceKey]: value || null } }))} options={warehouseOptions.map((item) => ({ value: item.id, label: formatWarehouseName(item) }))} allLabel="请选择对应仓库" disabled={templateControlsBusy} invalid={!warehouse} required sortOptions={false} wrapOptionLabels />
                              ) : warehouse ? formatWarehouseName(warehouse) : null}
                              {!warehouse ? <span className="inventory-template-manager__invalid">{targetId ? '原仓库未启用，请重新选择' : '未映射，请选择对应仓库'}</span> : null}
                            </>
                          } },
                        ]}
                      />
                    </div>
                  </section>
                </>
              ) : !templatesLoading ? <EmptyState title="暂无导入模板" message="新建模板并上传样例文件，完成工作表和仓库映射。" /> : null}
              {templateSaveError && templateMode === 'create' ? <FormSummary tone="errors"><span role="alert">{templateSaveError}</span></FormSummary> : null}
              <div className="inventory-template-manager__footer">
                {templateMode === 'create' ? (
                  <>
                    <p className="muted">{hasTemplateFile ? '保存前核对本次样例中的全部映射；实际导入仍需预检。' : '当前使用已保存的映射，尚未使用新样例验证；实际导入仍需预检。'}</p>
                    <FormActions><Button disabled={templateControlsBusy} type="submit" variant="primary">{templateBusy ? '正在保存模板' : '保存为新模板'}</Button><Button disabled={templateBusy} onClick={() => {
                      inspectRequestIdRef.current += 1
                      setInspectBusy(false)
                      setTemplateMode('select')
                      setTemplateSaveError('')
                    }}>取消修改</Button></FormActions>
                  </>
                ) : (
                  <>
                    <FormActions>
                      {selectedTemplate && !selectedTemplate.isDefault ? <Button disabled={templateControlsBusy} onClick={() => void setSelectedTemplateAsDefault()}>设为默认模板</Button> : null}
                      {selectedTemplate ? <Button disabled={templateControlsBusy || templates.length <= 1} variant="danger" onClick={() => void deleteSelectedTemplate()}>删除模板</Button> : null}
                      <Button disabled={templateBusy || templateDeleteBusy || defaultTemplateBusy} onClick={closeTemplateManager}>关闭</Button>
                    </FormActions>
                    {selectedTemplate && templates.length <= 1 ? <p className="muted">至少保留一份模板，当前模板暂不能删除。</p> : null}
                  </>
                )}
              </div>
            </FormGrid>
          </div>
        </Modal>
        <Modal title="批量手动对齐库存" open={bulkAligning} onClose={() => {
          if (!editingBusy) setBulkAligning(false)
        }}>
          <FormGrid onSubmit={(event) => void saveBulkInventoryAlignment(event)}>
            <FormSummary>逐条确认所选库存余量；共同原因会写入每条库存操作记录。</FormSummary>
            {selectedVisibleInventoryRows.map((row) => (
              <div className="field field--wide" key={row.key}>
                <span>{row.warehouse_name} / {row.product_name}</span>
                <input
                  aria-label={`${row.warehouse_name} ${row.product_name} 批量库存余量`}
                  required
                  type="number"
                  min="0"
                  max="999999999.999"
                  step="0.001"
                  value={bulkOnHandQtyByKey[row.key] ?? ''}
                  onChange={(event) => setBulkOnHandQtyByKey((current) => ({ ...current, [row.key]: event.target.value }))}
                />
              </div>
            ))}
            <label className="field"><span>对齐原因</span><input required aria-label="批量对齐原因" value={bulkAlignReason} onChange={(event) => setBulkAlignReason(event.target.value)} placeholder="例如：月末盘点对齐" /></label>
            <FormActions><Button disabled={editingBusy} type="submit" variant="primary">保存批量对齐</Button><Button disabled={editingBusy} onClick={() => setBulkAligning(false)}>取消</Button></FormActions>
          </FormGrid>
        </Modal>
        <Modal title="手动对齐库存" open={Boolean(editingRow)} onClose={() => {
          if (editingBusy) return
          setEditingRow(null)
          setEditingOnHandQtyTon('')
          setEditingReason('')
        }}>
          {editingRow ? (
            <FormGrid onSubmit={(event) => void saveInventoryBalance(event)}>
              <Field disabled label="仓库" value={editingRow.warehouse_name} onChange={() => undefined} />
              <Field disabled label="产品" value={editingRow.product_name} onChange={() => undefined} />
              <label className="field">
                <span>库存余量</span>
                <input
                  required
                  type="number"
                  min="0"
                  max="999999999.999"
                  step="0.001"
                  value={editingOnHandQtyTon}
                  onChange={(event) => setEditingOnHandQtyTon(event.target.value)}
                />
              </label>
              <label className="field">
                <span>对齐原因</span>
                <input
                  required
                  value={editingReason}
                  onChange={(event) => setEditingReason(event.target.value)}
                  placeholder="例如：月末盘点对齐"
                />
              </label>
              <FormSummary>
                <span>已分配：<strong>{ton(editingRow.allocated_qty_ton)}</strong></span>
                <span>手动对齐会记录原因并刷新本行更新时间。</span>
              </FormSummary>
              <FormActions>
                <Button disabled={editingBusy} type="submit" variant="primary">保存对齐</Button>
                <Button
                  disabled={editingBusy}
                  onClick={() => {
                    setEditingRow(null)
                    setEditingOnHandQtyTon('')
                    setEditingReason('')
                  }}
                >
                  取消
                </Button>
              </FormActions>
            </FormGrid>
          ) : null}
        </Modal>
        <div id="inventory-table-panel">
          <Panel
            title="所有仓库 / 产品库存"
            titleHint={`库存有效日期表示该日结束时的盘点库存；系统更新时间是最近一次写入时间。可用库存 = 库存余量 − 已分配 − 冻结。概览和表格合计均按当前筛选汇总。${canEdit ? '库存按所选导入模板解析；填 0 表示清零。' : ''}`}
            hint={canEdit ? undefined : '当前账号仅可查看库存，不能修改'}
            actions={(
              <PageActions>
                <SearchField
                  ariaLabel="搜索仓库或产品"
                  placeholder="搜索仓库 / 产品"
                  size="compact"
                  value={filters.query}
                  onValueChange={(query) => setFilters((prev) => ({ ...prev, query }))}
                />
                <Button
                  disabled={!hasInventoryControls}
                  onClick={() => {
                    setFilters(emptyInventoryFilters)
                    setSort(defaultInventorySorts)
                  }}
                >
                  清除筛选
                </Button>
              </PageActions>
            )}
          >
          <DataTable
            ariaLabel="库存表"
            rows={visibleInventoryRows as unknown as Record<string, unknown>[]}
            controlMode
            bulkSelection={canEdit ? {
              selectAllLabel: '选择全部库存',
              selectedCount: selectedVisibleInventoryKeys.length,
              totalCount: visibleInventoryKeys.length,
              allSelected: allVisibleInventorySelected,
              disabled: !visibleInventoryKeys.length || editingBusy || bulkAligning,
              onToggleAll: () => setSelectedInventoryKeys((current) => toggleAllSelection(current, visibleInventoryKeys)),
              actions: [
                { key: 'align-inventory', label: '修改所选库存', icon: <Pencil size={15} />, disabled: !selectedVisibleInventoryRows.length || editingBusy, onClick: startBulkAlign },
                { key: 'effective-date', label: '修改有效日期', icon: <CalendarDays size={15} />, disabled: !selectedVisibleInventoryRows.length || selectedVisibleInventoryRows.length > 200 || selectedVisibleInventoryRows.some((row) => !row.hasRecord) || editingBusy, onClick: () => setDateSelection([...selectedVisibleInventoryRows]) },
                { key: 'delete-inventory', label: '删除所选库存', icon: <Trash2 size={15} />, variant: 'danger', disabled: !selectedVisibleInventoryRows.length || editingBusy, onClick: () => void bulkDeleteInventories() },
              ],
            } : undefined}
            sort={sort}
            onSort={(field) => setSort((prev) => nextTableSort(prev, field as InventorySortField))}
            controlSummary={(
              <TableControlSummary
                sortLabel={tableSortLabelFromColumns(sort, inventoryTableColumns)}
                sortChips={createTableSortChips(sort, inventoryTableColumns, (field) => setSort((prev) => removeTableSort(prev, field)))}
                onSortReorder={(fromIndex, toIndex) => setSort((prev) => moveTableSort(prev, fromIndex, toIndex))}
                filters={activeInventoryFilters}
              />
            )}
            columns={inventoryTableColumns}
          />
          </Panel>
        </div>
        </> : null}
        <TransitSchedulePanel data={data} canRead={canReadTransit} />
        <InventoryTransitImportModal
          open={showInventoryTransitImport}
          onClose={() => setShowInventoryTransitImport(false)}
          onCompleted={setMessage}
          reload={reload}
        />
        {canEdit && dateSelection ? <InventoryEffectiveDateModal
          rows={dateSelection}
          onClose={() => setDateSelection(null)}
          onCompleted={(message) => { setMessage(message); setSelectedInventoryKeys([]) }}
          reload={reload}
        /> : null}
        {confirmDialog}
      </Stack>}
    </WorkspaceTabsPage>
  )
}
