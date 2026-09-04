import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Pencil, Settings, Trash2, Upload, Warehouse } from 'lucide-react'
import type { InventoryRow, Product, WarehouseRow, AppData } from '../../types'
import { deleteJson, requestJson } from '../../api/client'
import { n, ton, compactDateTime, displayDate, inventoryStatusOptions, productName, formatWarehouseName, warehouseName, activeProducts, activeWarehouses, optionLabel, todayLocalDate } from '../../utils/format'
import {
  Button,
  Checkbox,
  Chip,
  ChipList,
  DataTable,
  DisplayField,
  Field,
  FileInput,
  FormActions,
  FormGrid,
  FormSummary,
  IconButton,
  ImportForm,
  Message,
  Modal,
  Page,
  PageActions,
  Panel,
  Stack,
  SummaryStrip,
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
import { parseNumeric12Scale3Text } from '../../businessInputValidation'
import { pruneSelection, toggleAllSelection, toggleSelection } from '../../demandBulkSelection'
import { InventoryTransitImportModal } from './InventoryTransitImportModal'
import { TransitSchedulePanel } from './TransitSchedulePanel'

function scrollToSection(id: string) {
  document.getElementById(id)?.scrollIntoView?.({ block: 'start' })
}

const ignoredSheetSelection = '__TRADA_IGNORE_SHEET__'
const totalRowSourcePattern = /^(?:合计|总计)\s*[:：]?$/

type InventoryImportTemplate = {
  id: string
  name: string
  isDefault: boolean
  totalRowPolicy: 'ignore' | 'include'
  sheetProductMappings: Record<string, string>
  ignoredSheetNames: string[]
  warehouseColumn: string
  quantityColumn: string
  dataStartRow: number
  quantityUnit: 'ton' | 'kilogram'
  warehouseMappings: Record<string, string | null>
}

type InspectedSheet = {
  sheetName: string
  columns: Array<{ column: string; header: string; distinctValues: string[] }>
}

type InventoryImportTemplateDraft = Omit<InventoryImportTemplate, 'id'>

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

function columnOptionLabel(column: InspectedSheet['columns'][number]) {
  return `${column.column} · ${column.header || '未命名列'}`
}

export function InventoryPage({
  data,
  reload,
  canEdit = true,
  canReadInventory = true,
  canReadTransit = true,
  canUploadInventoryTransit = false,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
}) {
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
  const [showTemplateManager, setShowTemplateManager] = useState(false)
  const [templates, setTemplates] = useState<InventoryImportTemplate[]>([])
  const [selectedTemplateId, setSelectedTemplateId] = useState('')
  const [balanceDate, setBalanceDate] = useState(todayLocalDate())
  const [templateMode, setTemplateMode] = useState<'select' | 'create'>('select')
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
  const selectedTemplateSheetLabels = useMemo(() => {
    if (!selectedTemplate) return []
    const ignoredSheetNames = selectedTemplate.ignoredSheetNames ?? []
    return [
      ...Object.entries(selectedTemplate.sheetProductMappings).map(([sheetName, productId]) => {
        const product = productOptions.find((item) => item.id === productId)
        return `${sheetName} → ${product?.product_name ?? productId}`
      }),
      ...ignoredSheetNames.map((sheetName) => `${sheetName}（忽略）`),
    ]
  }, [productOptions, selectedTemplate])
  const selectedTemplateWarehouseLabels = useMemo(() => {
    if (!selectedTemplate) return []
    return Object.entries(selectedTemplate.warehouseMappings)
      .sort(([left], [right]) => left.localeCompare(right, 'en'))
      .map(([source, warehouseId]) => {
        const warehouse = warehouseOptions.find((item) => item.id === warehouseId)
        const mappedLabel = warehouse ? formatWarehouseName(warehouse) : warehouseId || '未映射'
        return `${warehouseSourceLabel(source)} → ${mappedLabel}`
      })
  }, [selectedTemplate, warehouseOptions])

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

  function sourcesForDraft(draft = templateDraft, sheets = inspectedSheets) {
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
        warehouseColumn: base.warehouseColumn || defaultWarehouseColumn,
        quantityColumn: base.quantityColumn || defaultQuantityColumn,
        sheetProductMappings: Object.fromEntries(sheets
          .filter((sheet) => !ignoredSheetNames.has(sheet.sheetName))
          .map((sheet) => [sheet.sheetName, base.sheetProductMappings[sheet.sheetName] ?? defaultProductIdForSheet(sheet)])),
      }
      const sourceValues = sourcesForDraft(nextDraft, sheets)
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
        ? response.rows.map((template) => ({ ...template, ignoredSheetNames: template.ignoredSheetNames ?? [] }))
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
      setMessage(error instanceof Error ? error.message : '读取库存导入模板失败')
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
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '设为默认导入模板失败')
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
      await loadTemplates()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '删除导入模板失败')
    } finally {
      setTemplateDeleteBusy(false)
    }
  }

  function openTemplateManager() {
    if (templatesLoadingRef.current) return
    setTemplateMode('select')
    setTemplateSaveError('')
    setShowTemplateManager(true)
    void loadTemplates()
  }

  function closeTemplateManager() {
    setShowTemplateManager(false)
    setTemplateMode('select')
    setTemplateSaveError('')
  }

  function startTemplateCreation() {
    if (templatesLoadingRef.current) return
    const file = selectedImportFileRef.current
    const baseDraft: InventoryImportTemplateDraft = selectedTemplate
      ? {
          name: '',
          isDefault: false,
          totalRowPolicy: selectedTemplate.totalRowPolicy,
          sheetProductMappings: { ...selectedTemplate.sheetProductMappings },
          ignoredSheetNames: [...(selectedTemplate.ignoredSheetNames ?? [])],
          warehouseColumn: selectedTemplate.warehouseColumn,
          quantityColumn: selectedTemplate.quantityColumn,
          dataStartRow: selectedTemplate.dataStartRow,
          quantityUnit: selectedTemplate.quantityUnit,
          warehouseMappings: { ...selectedTemplate.warehouseMappings },
        }
      : {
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
        }
    setTemplateMode('create')
    setTemplateSaveError('')
    setTemplateDraft(baseDraft)
    setShowTemplateManager(true)
    if (file) void inspectInventoryFile(file, baseDraft.dataStartRow, true, baseDraft)
  }

  function updateDraftColumns(patch: Pick<InventoryImportTemplateDraft, 'warehouseColumn' | 'quantityColumn' | 'dataStartRow' | 'quantityUnit'>) {
    setTemplateDraft((current) => {
      const next = { ...current, ...patch }
      const sourceValues = sourcesForDraft(next)
      return {
        ...next,
        warehouseMappings: warehouseMappingsForSources(
          sourceValues,
          next.warehouseMappings,
          warehouseIdForSource,
        ),
      }
    })
  }

  const draftWarehouseSources = sourcesForDraft()
  const selectedTemplateInspectedSources = selectedTemplate ? sourcesForDraft(selectedTemplate, inspectedSheets) : []
  const selectedTemplateHasUnmappedWarehouses = Boolean(
    selectedTemplate && selectedTemplateInspectedSources.some((sourceValue) => !selectedTemplate.warehouseMappings[normalizedWarehouseSource(sourceValue)]),
  )
  const inspectedColumnOptions = Array.from(new Map(
    inspectedSheets.flatMap((sheet) => sheet.columns).map((column) => [column.column, { value: column.column, label: columnOptionLabel(column) }]),
  ).values())
  const mappedDraftSheets = inspectedSheets.filter((sheet) => !(templateDraft.ignoredSheetNames ?? []).includes(sheet.sheetName))
  const sheetsConfigured = inspectedSheets.length > 0 && inspectedSheets.every((sheet) => (
    Boolean(templateDraft.sheetProductMappings[sheet.sheetName])
    !== (templateDraft.ignoredSheetNames ?? []).includes(sheet.sheetName)
  ))
  const templateColumnsValid = Boolean(
    templateDraft.warehouseColumn
      && templateDraft.quantityColumn
      && templateDraft.warehouseColumn !== templateDraft.quantityColumn
      && mappedDraftSheets.length > 0
      && mappedDraftSheets.every((sheet) => (
        sheet.columns.some((column) => column.column === templateDraft.warehouseColumn)
        && sheet.columns.some((column) => column.column === templateDraft.quantityColumn)
      )),
  )
  const unmappedDraftWarehouseSources = draftWarehouseSources.filter((sourceValue) => !templateDraft.warehouseMappings[normalizedWarehouseSource(sourceValue)])
  const templateSaveBlockers = [
    !templateDraft.name.trim() ? '请填写模板名称。' : '',
    !inspectedSheets.length ? '请先上传库存文件，系统才能读取工作表和源仓库。' : '',
    inspectedSheets.length && !sheetsConfigured ? '每个工作表都必须选择对应产品，或标记为忽略。' : '',
    inspectedSheets.length && !templateColumnsValid ? '仓库列和库存列必须不同，且每个作为库存数据的工作表都必须同时包含这两列，才能保存模板。' : '',
    inspectedSheets.length && templateColumnsValid && !draftWarehouseSources.length ? '当前文件没有可映射的源仓库。' : '',
    unmappedDraftWarehouseSources.length ? `存在未映射的源仓库（${unmappedDraftWarehouseSources.map(warehouseSourceLabel).join('、')}），不能保存。不会把一个吨数拆到多个独立仓库。` : '',
  ].filter(Boolean)
  const templateReadyToSave = templateSaveBlockers.length === 0 && Boolean(templateDraft.dataStartRow && templateDraft.quantityUnit)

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
      ? { key: 'balanceDate', label: '库存快照日期已筛选', onClear: () => setFilters((prev) => ({ ...prev, balanceDate: null })) }
      : null,
    isDateFilterActive(filters.updated)
      ? { key: 'updated', label: '更新时间已筛选', onClear: () => setFilters((prev) => ({ ...prev, updated: null })) }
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
  const inventoryAttentionTone = inventoryAttention.exceptionCount > 0
    ? 'danger'
    : inventoryAttention.total > 0 ? 'warn' : 'ok'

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
      title: '库存快照日期',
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
      title: '更新',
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
    <Page
      title="库存与在途"
      action={canUploadInventoryTransit || canEdit ? (
        <PageActions>
          {canUploadInventoryTransit ? <Button icon={<Upload size={15} />} variant="primary" onClick={() => setShowInventoryTransitImport(true)}>上传库存与在途</Button> : null}
          {canEdit ? <Button icon={<Settings size={15} />} onClick={openTemplateManager}>管理导入模板</Button> : null}
        </PageActions>
      ) : undefined}
    >
      <Stack>
        {canReadInventory ? <>
        <SummaryStrip
          label="库存录入概览"
          items={[
            {
              key: 'attention',
              label: '待确认项',
              value: inventoryAttention.total,
              tone: inventoryAttentionTone === 'warn' ? 'warning' : inventoryAttentionTone,
              note: inventoryAttentionDescription,
              icon: <AlertTriangle size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
            {
              key: 'on-hand',
              label: '当前库存',
              value: `${ton(tableInventoryTotals.onHandQtyTon)} 吨`,
              note: `可用 ${ton(tableInventoryTotals.unallocatedQtyTon)} 吨；已分配 ${ton(tableInventoryTotals.allocatedQtyTon)} 吨；冻结 ${ton(tableInventoryTotals.frozenQtyTon)} 吨`,
              icon: <Warehouse size={14} aria-hidden="true" />,
              onClick: () => scrollToSection('inventory-table-panel'),
            },
          ]}
        />
        <Message value={message} />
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
                  label="更新日期"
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
                    <span>模板：<strong>{selectedTemplate?.name ?? '未选择'}</strong>；更新日期：<strong>{balanceDate || '未填写'}</strong>。</span>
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
          {templateMode === 'create' ? (
            <FormGrid
              onInvalid={(event) => {
                event.preventDefault()
                setTemplateSaveError(templateSaveBlockers[0] ?? '请完成全部必填映射后再保存。')
              }}
              onSubmit={(event) => void saveTemplate(event)}
            >
              <FormSummary>
                <strong>新建库存导入模板</strong>
                <span>模板定义创建后不可原地修改；需要新规则时请新建一份模板。</span>
              </FormSummary>
              <Field label="模板名称" required value={templateDraft.name} onChange={(name) => setTemplateDraft((current) => ({ ...current, name }))} placeholder="例如：AAStar 货代模板" />
              <SelectField
                label="是否设为默认模板"
                value={templateDraft.isDefault ? 'yes' : 'no'}
                onChange={(value) => setTemplateDraft((current) => ({ ...current, isDefault: value === 'yes' }))}
                options={[{ value: 'yes', label: '设为默认' }, { value: 'no', label: '仅本次可选' }]}
                sortOptions={false}
              />
              <SelectField
                label="合计行策略"
                value={templateDraft.totalRowPolicy}
                onChange={(totalRowPolicy) => setTemplateDraft((current) => ({ ...current, totalRowPolicy: totalRowPolicy as InventoryImportTemplate['totalRowPolicy'] }))}
                options={[{ value: 'ignore', label: '忽略合计行' }, { value: 'include', label: '合计行计入数据' }]}
                sortOptions={false}
              />
              <FileInput
                accept=".xlsx"
                file={importFlow.file}
                label="用于识别工作表的库存文件"
                placeholder="上传后读取工作表、列和源仓库值"
                onFileSelect={selectInventoryFile}
              />
              {inspectBusy ? <FormSummary>正在读取工作表。</FormSummary> : null}
              {inspectError ? <FormSummary tone="errors">{inspectError}</FormSummary> : null}
              {inspectedSheets.length ? (
                <>
                  <SelectField label="仓库列" value={templateDraft.warehouseColumn} onChange={(warehouseColumn) => updateDraftColumns({ warehouseColumn, quantityColumn: templateDraft.quantityColumn, dataStartRow: templateDraft.dataStartRow, quantityUnit: templateDraft.quantityUnit })} options={inspectedColumnOptions} required sortOptions={false} />
                  <SelectField label="库存列" value={templateDraft.quantityColumn} onChange={(quantityColumn) => updateDraftColumns({ warehouseColumn: templateDraft.warehouseColumn, quantityColumn, dataStartRow: templateDraft.dataStartRow, quantityUnit: templateDraft.quantityUnit })} options={inspectedColumnOptions} required sortOptions={false} />
                  {!templateColumnsValid ? <FormSummary tone="errors">仓库列和库存列必须不同，且每个作为库存数据的工作表都必须同时包含这两列，才能保存模板。</FormSummary> : null}
                  <SelectField label="数据起始行" value={String(templateDraft.dataStartRow)} onChange={(dataStartRow) => {
                    const nextDataStartRow = Number(dataStartRow)
                    updateDraftColumns({ warehouseColumn: templateDraft.warehouseColumn, quantityColumn: templateDraft.quantityColumn, dataStartRow: nextDataStartRow, quantityUnit: templateDraft.quantityUnit })
                    if (importFlow.file) void inspectInventoryFile(importFlow.file, nextDataStartRow, true)
                  }} options={Array.from({ length: 20 }, (_, index) => ({ value: String(index + 1), label: `第 ${index + 1} 行` }))} required sortOptions={false} />
                  <SelectField label="库存单位" value={templateDraft.quantityUnit} onChange={(quantityUnit) => updateDraftColumns({ warehouseColumn: templateDraft.warehouseColumn, quantityColumn: templateDraft.quantityColumn, dataStartRow: templateDraft.dataStartRow, quantityUnit: quantityUnit as InventoryImportTemplate['quantityUnit'] })} options={[{ value: 'ton', label: '吨' }, { value: 'kilogram', label: '千克' }]} required sortOptions={false} />
                  {inspectedSheets.map((sheet) => (
                    <SelectField
                      key={sheet.sheetName}
                      label={`工作表「${sheet.sheetName}」对应产品或处理方式`}
                      value={(templateDraft.ignoredSheetNames ?? []).includes(sheet.sheetName)
                        ? ignoredSheetSelection
                        : templateDraft.sheetProductMappings[sheet.sheetName] ?? ''}
                      onChange={(selection) => setTemplateDraft((current) => {
                        const sheetProductMappings = { ...current.sheetProductMappings }
                        const ignoredSheetNames = new Set(current.ignoredSheetNames ?? [])
                        if (selection === ignoredSheetSelection) {
                          delete sheetProductMappings[sheet.sheetName]
                          ignoredSheetNames.add(sheet.sheetName)
                        } else {
                          ignoredSheetNames.delete(sheet.sheetName)
                          if (selection) sheetProductMappings[sheet.sheetName] = selection
                          else delete sheetProductMappings[sheet.sheetName]
                        }
                        const next = { ...current, sheetProductMappings, ignoredSheetNames: [...ignoredSheetNames] }
                        return {
                          ...next,
                          warehouseMappings: warehouseMappingsForSources(
                            sourcesForDraft(next),
                            next.warehouseMappings,
                            warehouseIdForSource,
                          ),
                        }
                      })}
                      options={[
                        ...productSelectOptions,
                        { value: ignoredSheetSelection, label: '忽略此工作表（说明或备注）' },
                      ]}
                      emptyLabel="请选择产品或处理方式"
                      required
                      sortOptions={false}
                    />
                  ))}
                  {draftWarehouseSources.map((sourceValue) => {
                    const sourceKey = normalizedWarehouseSource(sourceValue)
                    return (
                      <SelectField
                        key={sourceKey}
                        label={`仓库映射：${warehouseSourceLabel(sourceValue)}`}
                        value={templateDraft.warehouseMappings[sourceKey] ?? ''}
                        onChange={(warehouseId) => setTemplateDraft((current) => ({ ...current, warehouseMappings: { ...current.warehouseMappings, [sourceKey]: warehouseId || null } }))}
                        options={warehouseOptions.map((warehouse) => ({ value: warehouse.id, label: formatWarehouseName(warehouse) }))}
                        emptyLabel="请选择对应仓库"
                        required
                        sortOptions={false}
                        wrapOptionLabels
                      />
                    )
                  })}
                  {unmappedDraftWarehouseSources.length ? <FormSummary tone="errors">存在未映射的源仓库（{unmappedDraftWarehouseSources.map(warehouseSourceLabel).join('、')}），不能保存。不会把一个吨数拆到多个独立仓库。</FormSummary> : null}
                </>
              ) : <FormSummary>请先上传文件，系统会读取每个工作表、可选列和归一化后的源仓库值。</FormSummary>}
              {templateSaveError ? <FormSummary tone="errors">{templateSaveError}</FormSummary> : null}
              <FormActions>
                <Button disabled={templateBusy || inspectBusy} type="submit" variant="primary">
                  {templateBusy ? '正在保存模板' : '保存模板'}
                </Button>
                <Button disabled={templateBusy} onClick={() => setTemplateMode('select')}>返回模板管理</Button>
              </FormActions>
            </FormGrid>
          ) : (
            <Stack>
              <FormSummary>
                <strong>当前模板规则</strong>
                <span>规则创建后不能改写。要改映射、合计行或列配置，请按此规则新建一份模板。</span>
              </FormSummary>
              <FormGrid>
                <SelectField
                  label="当前模板"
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
              </FormGrid>
              {selectedTemplate ? (
                <>
                  <FormGrid>
                    <DisplayField
                      label="合计行策略"
                      value={totalRowPolicyLabel(selectedTemplate.totalRowPolicy)}
                      description={selectedTemplate.totalRowPolicy === 'ignore'
                        ? '仓库列是合计/总计，或仓库列为空且同行其它单元格整格为合计/总计时，跳过该行。'
                        : '合计行会按普通库存行读取。'}
                    />
                    <DisplayField
                      label="读取范围"
                      value={`第 ${selectedTemplate.dataStartRow} 行起 · ${selectedTemplate.warehouseColumn} 仓库 · ${selectedTemplate.quantityColumn} 库存 · ${quantityUnitLabel(selectedTemplate.quantityUnit)}`}
                    />
                    <div className="field field--wide">
                      <span>工作表与产品</span>
                      {selectedTemplateSheetLabels.length ? (
                        <ChipList>
                          {selectedTemplateSheetLabels.map((label) => <Chip key={label}>{label}</Chip>)}
                        </ChipList>
                      ) : (
                        <span>尚未配置工作表</span>
                      )}
                    </div>
                    <div className="field field--wide">
                      <span>仓库映射</span>
                      {selectedTemplateWarehouseLabels.length ? (
                        <ChipList>
                          {selectedTemplateWarehouseLabels.map((label) => <Chip key={label}>{label}</Chip>)}
                        </ChipList>
                      ) : (
                        <span>尚未配置仓库映射</span>
                      )}
                    </div>
                  </FormGrid>
                  <FormActions inline>
                    <Button disabled={templatesLoading || inspectBusy} onClick={startTemplateCreation}>
                      按此规则新建模板
                    </Button>
                    {!selectedTemplate.isDefault ? (
                      <Button disabled={defaultTemplateBusy || templateDeleteBusy || templatesLoading} onClick={() => void setSelectedTemplateAsDefault()}>
                        {defaultTemplateBusy ? '正在设为默认模板' : '设为默认模板'}
                      </Button>
                    ) : null}
                    <Button
                      disabled={templateDeleteBusy || defaultTemplateBusy || templatesLoading || templates.length <= 1}
                      variant="danger"
                      onClick={() => void deleteSelectedTemplate()}
                    >
                      {templateDeleteBusy ? '正在删除模板' : '删除模板'}
                    </Button>
                  </FormActions>
                </>
              ) : (
                <>
                  <FormSummary tone="errors">尚未选择导入模板。请新建模板并完成规则配置。</FormSummary>
                  <FormActions inline>
                    <Button disabled={templatesLoading} onClick={startTemplateCreation}>新建导入模板</Button>
                  </FormActions>
                </>
              )}
              <FormActions>
                <Button onClick={closeTemplateManager}>关闭</Button>
              </FormActions>
            </Stack>
          )}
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
            titleHint={`可用库存 = 库存余量 − 已分配 − 冻结。概览和表格合计均按当前筛选汇总。${canEdit ? '库存按所选导入模板解析；填 0 表示清零。' : ''}`}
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
        {confirmDialog}
      </Stack>
    </Page>
  )
}
