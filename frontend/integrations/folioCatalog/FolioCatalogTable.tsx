import { createPortal } from 'react-dom'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import {
  columnFilteringFeature, createFilteredRowModel, createSortedRowModel, rowSortingFeature, tableFeatures, useTable,
} from '@tanstack/react-table'
import { Ellipsis, Pencil, RotateCcw, Search } from 'lucide-react'
import { Button as MenuButton, Menu, MenuItem, MenuTrigger, Popover } from 'react-aria-components'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { formatDateTime } from '@trada/ui/format'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { SearchField } from '@trada/ui/form'
import {
  DataTable,
  TableFilterOptions,
  TableToolbar,
  TruncatedCell,
  type DataTableColumn,
  type DataTableFrozenLayout,
  type DataTableRowContextMenuConfig,
  type TableActiveFilter,
} from '@trada/ui/table'
import { folioApi, readCachedCatalogGrouping, writeCachedCatalogGrouping, type Catalog, type CatalogField, type FolioRecord } from './api'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  FOLIO_STATUS_FILTER_OPTIONS,
  catalogColumnField,
  compareLocaleStrings,
  folioRecordStatus,
  sameFillValue,
  folioTableColumns,
  matchesSearchQuery,
  matchesStatusScope,
  parseStatusScope,
  usesDerivedNetWeight,
  type FolioSort,
  type FolioStatusScope,
} from './folioTable'

const toast = createToastDispatcher('folio:toast')

const CATALOG_DIMENSIONS: Record<string, string[]> = {
  groups: ['角色'],
  entities: ['角色', '供应商细分', '所属集团'],
  products: ['品牌', '包装单位', '计量单位'],
  locations: ['所属集团', '所在地区'],
}

const SKU_HEADERS: Record<string, string> = {
  code: '编号',
  product: '所属产品',
  name: '规格名称',
  net: '每包装净含量',
  pack: '包装单位',
  weight: '每包装净重',
  status: '资料状态',
  sync: '同步状态',
}

const wrappedQuantityColumns = new Set(['net', 'weight', '每包装净含量', '每包装净重'])

/** 名称列与净含量/净重列是查重和核对判断依据，完整换行显示；其余长文本列仅在真实溢出时用共享浮层展示完整值。 */
export function folioCellWraps(catalog: Pick<Catalog, 'key' | 'nameField'> | null | undefined, columnKey: string) {
  return (
    columnKey === catalog?.nameField
    || (catalog?.key === 'skus' && columnKey === 'name')
    || wrappedQuantityColumns.has(columnKey)
  )
}

export function FolioCellText({ value, wrap = false }: { value: string; wrap?: boolean }) {
  return wrap ? <span className="folio-cell-wrap">{value}</span> : <TruncatedCell text={value}>{value}</TruncatedCell>
}

type CatalogRowEditor = {
  record: FolioRecord | null
  mobile?: boolean
  activeField?: string
  activeValue?: unknown
  draftFields?: Record<string, unknown>
  draftUnit?: unknown
  renderCell: (key: string) => ReactNode
  actions: ReactNode
  feedback?: string
}

export type FolioCatalogTableProps = {
  catalog: Catalog
  query: string
  onQueryChange: (value: string) => void
  statusScope: FolioStatusScope
  onStatusScopeChange: (scope: FolioStatusScope) => void
  onResetFilters: () => void
  sort: FolioSort | null
  onSort: (field: string) => void
  filterSource?: FolioRecord[]
  linkedLabel?: (kind: string, id: string) => string
  scoped?: boolean
  rows: FolioRecord[]
  emptyKind: 'none' | 'filtered' | null
  disabled: boolean
  onOpen: (record: FolioRecord) => void
  onRestoreRecord?: (record: FolioRecord) => void
  onPurgeRecord?: (record: FolioRecord) => void
  rowContextMenu?: DataTableRowContextMenuConfig<FolioRecord>
  openActionLabel?: string
  toolbarActions?: ReactNode
  toolbarFilters?: ReactNode
  extraActiveFilters?: readonly TableActiveFilter[]
  readGroupingDefault?: boolean
  canSaveGroupingDefault?: boolean
  rowEditor?: CatalogRowEditor
  frozenColumns?: readonly string[]
  onToggleFrozen?: (key: string) => void
  onStageSelect?: (records: readonly FolioRecord[], field: CatalogField, value: string) => void
  onStageRange?: (records: readonly FolioRecord[], field: CatalogField, value: unknown) => void
  onCancelRange?: () => void
  rangeDraftIds?: readonly string[]
  pendingDraftIds?: readonly string[]
  batchDraftIds?: readonly string[]
  failedDraftIds?: readonly string[]
  onSaveBatch?: (ids: readonly string[]) => Promise<void>
  batchSummary?: string
  parkedFields?: Record<string, Record<string, unknown>>
  parkedUnits?: Record<string, unknown>
  onEditCell?: (record: FolioRecord, field: string) => void
  renderLinks?: (record: FolioRecord, field: CatalogField, disabled: boolean) => ReactNode
  renderCell: (record: FolioRecord, columnKey: string) => ReactNode
}

const locationFeatures = tableFeatures({
  columnFilteringFeature,
  rowSortingFeature,
  filteredRowModel: createFilteredRowModel(),
  sortedRowModel: createSortedRowModel(),
})

export function FolioLocationTable({ rows, sortValue, ...props }: Omit<FolioCatalogTableProps, 'emptyKind'> & {
  sortValue: (record: FolioRecord, field: string) => unknown
}) {
  const { catalog, query, sort, statusScope } = props
  const columns = useMemo(() => folioTableColumns(catalog)
    .filter(column => column.key !== 'actions')
    .map(({ key }) => ({
      id: key,
      accessorFn: (record: FolioRecord) => String(sortValue(record, key) ?? ''),
    })), [catalog, sortValue])
  const state = useMemo(() => ({
    columnFilters: [
      ...(query.trim() ? [{ id: catalog.nameField, value: query }] : []),
      ...(statusScope !== 'all' ? [{ id: '资料状态', value: statusScope }] : []),
    ],
    sorting: sort ? [{ id: sort.field, desc: sort.direction === 'desc' }] : [],
  }), [catalog.nameField, query, sort, statusScope])
  const table = useTable({
    features: locationFeatures, columns, data: rows, state,
    getRowId: record => record.id,
    defaultColumn: {
      sortFn: (left, right, field) => compareLocaleStrings(left.getValue(field), right.getValue(field)),
      filterFn: (row, field, value) => field === '资料状态'
        ? matchesStatusScope(row.original.fields, value, row.original.availability)
        : matchesSearchQuery(value, row.original.code, row.getValue(field), row.original.fields['简称']),
    },
  })
  const visible = table.getRowModel().rows.map(row => row.original)
  return <FolioCatalogTable {...props} rows={visible} filterSource={props.filterSource ?? rows} emptyKind={!rows.length ? 'none' : !visible.length ? 'filtered' : null} />
}

interface RenderedFillRow {
  id: string
  group: number
}

function readRenderedFillRows(table: HTMLTableElement | null): RenderedFillRow[] {
  const body = table?.tBodies[0]
  if (!body) return []
  const result: RenderedFillRow[] = []
  let group = 0
  for (const row of body.rows) {
    if (row.classList.contains('trada-data-table__group-row')) {
      group += 1
      continue
    }
    const id = row.dataset.folioFillRow
    if (id) result.push({ id, group })
  }
  return result
}

function sameRenderedFillRows(left: readonly RenderedFillRow[] | null, right: readonly RenderedFillRow[]) {
  if (!left || left.length !== right.length) return false
  for (let index = 0; index < left.length; index += 1) {
    if (left[index].id !== right[index].id || left[index].group !== right[index].group) return false
  }
  return true
}

function followingRowsInSameGroup(
  entries: ReadonlyArray<{ record: FolioRecord; group: string | number }>,
  sourceId: string | undefined,
): FolioRecord[] {
  if (!sourceId) return []
  const sourceIndex = entries.findIndex(entry => entry.record.id === sourceId)
  if (sourceIndex < 0) return []
  const sourceGroup = entries[sourceIndex].group
  const following: FolioRecord[] = []
  for (let index = sourceIndex + 1; index < entries.length; index += 1) {
    if (entries[index].group !== sourceGroup) break
    following.push(entries[index].record)
  }
  return following
}

export function FolioCatalogTable({
  catalog,
  query,
  onQueryChange,
  statusScope,
  onStatusScopeChange,
  onResetFilters,
  sort,
  onSort,
  rows,
  filterSource = rows,
  linkedLabel,
  scoped = false,
  emptyKind,
  disabled,
  onOpen,
  onRestoreRecord,
  onPurgeRecord,
  rowContextMenu,
  openActionLabel,
  toolbarActions,
  toolbarFilters,
  extraActiveFilters,
  rowEditor,
  onEditCell,
  onStageSelect, onStageRange, onCancelRange, rangeDraftIds,
  pendingDraftIds, batchDraftIds, failedDraftIds, onSaveBatch, batchSummary, parkedFields,
  parkedUnits,
  frozenColumns: frozen,
  renderCell, renderLinks, readGroupingDefault, canSaveGroupingDefault,
}: FolioCatalogTableProps) {
  const columns = useMemo(() => folioTableColumns(catalog).filter(column => column.key !== 'actions'), [catalog])
  const tableRef = useRef<HTMLTableElement>(null)
  const controlsRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const viewport = tableRef.current?.closest<HTMLElement>('.folio-table-wrap')
    const shell = viewport?.closest<HTMLElement>('.app-shell__main-viewport, .folio-embedded__viewport')
    if (!viewport) return
    let lastMaxHeight = ''
    const fitHeight = () => {
      const viewportRect = viewport.getBoundingClientRect()
      if (viewportRect.width === 0 && viewportRect.height === 0) return
      const bottom = shell?.getBoundingClientRect().bottom ?? window.innerHeight
      const nextHeight = `${Math.max(144, Math.floor(bottom - viewportRect.top - 12))}px`
      if (nextHeight !== lastMaxHeight) {
        lastMaxHeight = nextHeight
        viewport.style.setProperty('--trada-table-viewport-max-height', nextHeight)
      }
    }
    fitHeight()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(fitHeight)
    for (const element of [shell, controlsRef.current, viewport.parentElement?.parentElement]) {
      if (element) observer?.observe(element)
    }
    window.addEventListener('resize', fitHeight)
    return () => {
      observer?.disconnect()
      window.removeEventListener('resize', fitHeight)
    }
  }, [catalog.key])
  const showActions = Boolean(rowEditor) || Boolean(openActionLabel)
  const actionWidth = rowEditor ? (rowEditor.mobile ? 120 : 176) : openActionLabel ? 84 : 0
  const columnCount = columns.length + Number(showActions)
  const [sticky, setSticky] = useState<DataTableFrozenLayout>({ offsets: {}, width: 0, lastKey: null })

  function frozenCell(key: string) {
    const offset = sticky.offsets[key]
    return offset === undefined
      ? {}
      : {
          className: 'folio-frozen-cell',
          'data-frozen': 'true' as const,
          'data-frozen-edge': sticky.lastKey === key ? ('true' as const) : undefined,
          style: { insetInlineStart: offset },
        }
  }

  const [searchOpen, setSearchOpen] = useState(false)
  const searchId = useId()
  const searchWrapRef = useRef<HTMLDivElement>(null)
  const searchExpanded = searchOpen || Boolean(query)
  useEffect(() => {
    if (!searchOpen) return
    searchWrapRef.current?.querySelector<HTMLInputElement>('input[type="search"]')?.focus({ preventScroll: true })
  }, [searchOpen])
  const hasGrouping = Object.hasOwn(CATALOG_DIMENSIONS, catalog.key)
  const [activeCatalogKey, setActiveCatalogKey] = useState(catalog.key)
  const [filters, setFilters] = useState<Record<string, string[]>>({})
  const [groupingOverride, setGroupingOverride] = useState<string | null>(null)
  const [groupingDefault, setGroupingDefault] = useState<string | null>(() =>
    hasGrouping && readGroupingDefault ? readCachedCatalogGrouping(catalog.key) : null,
  )
  const [savingGrouping, setSavingGrouping] = useState(false)
  const [batchMode, setBatchMode] = useState(false)
  const [checkedRows, setCheckedRows] = useState<string[]>([])
  const [rangePickSource, setRangePickSource] = useState<string | null>(null)
  const [rangePreview, setRangePreview] = useState<{ source: string; end: string } | null>(null)
  const [rangeDraftColumn, setRangeDraftColumn] = useState<string | null>(null)
  const [rangeSummary, setRangeSummary] = useState<{ source: string; count: number; changed: number } | null>(null)
  const drag = useRef<{ pointer: number; x: number; y: number; moved: boolean } | null>(null)
  const [batchOpen, setBatchOpen] = useState(false)
  const [assignment, setAssignment] = useState({ key: '', value: '' })
  const [renderedFillRows, setRenderedFillRows] = useState<RenderedFillRow[] | null>(null)
  const [viewRevision, setViewRevision] = useState(0)

  if (activeCatalogKey !== catalog.key) {
    setActiveCatalogKey(catalog.key)
    setFilters({})
    setGroupingOverride(null)
    setGroupingDefault(hasGrouping && readGroupingDefault ? readCachedCatalogGrouping(catalog.key) : null)
    setSearchOpen(false)
    setBatchMode(false)
    setCheckedRows([])
    setRangePickSource(null)
    setRangePreview(null)
    setRangeDraftColumn(null)
    setRangeSummary(null)
    setBatchOpen(false)
    setAssignment({ key: '', value: '' })
    setRenderedFillRows(null)
  }

  const loadingGrouping = hasGrouping && readGroupingDefault && groupingDefault === null
  useEffect(() => {
    if (!hasGrouping || !readGroupingDefault) return
    let active = true
    const cached = readCachedCatalogGrouping(catalog.key)
    if (cached !== null) {
      setGroupingDefault((current) => (current === cached ? current : cached))
    }
    void folioApi.catalogGrouping(catalog.key)
      .then(({ field }) => {
        const nextField = typeof field === 'string' ? field : ''
        writeCachedCatalogGrouping(catalog.key, nextField)
        if (active) setGroupingDefault(nextField)
      })
      .catch(() => {
        if (!active) return
        if (cached === null) {
          setGroupingDefault('')
          toast('未能加载默认分组。', 'error')
        }
      })
    return () => { active = false }
  }, [catalog.key, hasGrouping, readGroupingDefault])
  const groupBy = groupingOverride ?? groupingDefault ?? ''
  async function chooseGrouping(value: string) {
    if (value !== 'save-default') {
      setGroupingOverride(value === 'none' ? '' : value)
      return
    }
    if (!canSaveGroupingDefault || savingGrouping) return
    setSavingGrouping(true)
    try {
      await folioApi.saveCatalogGrouping(catalog.key, groupBy)
      writeCachedCatalogGrouping(catalog.key, groupBy)
      setGroupingDefault(groupBy)
      toast('已保存为全员默认。', 'success')
    } catch (error) {
      toast(error instanceof Error ? error.message : '保存默认分组失败。', 'error')
    } finally {
      setSavingGrouping(false)
    }
  }
  const edited = rowEditor?.record
  const dimensions = (CATALOG_DIMENSIONS[catalog.key] ?? []).flatMap(name =>
    catalog.fields.filter(field => field.name === name))
  function valuesFor(record: FolioRecord, name: string) {
    if (name === '资料状态') return [folioRecordStatus(record)]
    const value = record.fields[name]
    const values = (Array.isArray(value) ? value : [value]).filter(
      (entry): entry is string => typeof entry === 'string' && Boolean(entry.trim()))
    return values.length ? [...new Set(values)].sort() : ['']
  }
  function valueLabel(name: string, value: string) {
    if (!value) return '未填写'
    const target = dimensions.find(field => field.name === name)?.target
    return target ? linkedLabel?.(target, value) ?? '关联资料已失效' : value
  }
  const filterFields = dimensions.filter(field => catalog.key !== 'locations' || field.name !== '所属集团')
  const activeFilters = filterFields.filter(field => filters[field.name]?.length)
  const visibleRows = rows.filter(record => activeFilters.every(field =>
    valuesFor(record, field.name).some(value => filters[field.name].includes(value))))
  const detachedEditor = edited && !visibleRows.some(row => row.id === edited.id)
  const groups = new Map<string, { label: string; records: FolioRecord[] }>()
  if (groupBy) {
    for (const record of visibleRows) {
      const values = valuesFor(record, groupBy)
      const key = JSON.stringify(values)
      const group = groups.get(key) ?? {
        label: values.map(value => valueLabel(groupBy, value)).sort(compareLocaleStrings).join('、'),
        records: [],
      }
      group.records.push(record)
      groups.set(key, group)
    }
  }
  const orderedGroups = [...groups].sort(([, left], [, right]) => compareLocaleStrings(left.label, right.label))
  const displayedRows = groupBy ? orderedGroups.flatMap(([, group]) => group.records) : visibleRows
  const groupByRecordId = new Map<string, { key: string; label: string; count: number }>()
  if (groupBy) {
    for (const [groupKey, group] of orderedGroups) {
      for (const record of group.records) {
        groupByRecordId.set(record.id, { key: groupKey, label: group.label, count: group.records.length })
      }
    }
  }
  const tableRows = detachedEditor ? [edited, ...displayedRows] : displayedRows
  const tableRecordById = new Map(tableRows.map(record => [record.id, record]))
  useLayoutEffect(() => {
    const table = tableRef.current
    if (!table) return
    const next = readRenderedFillRows(table)
    setRenderedFillRows(current => (sameRenderedFillRows(current, next) ? current : next))
  }, [tableRows, groupBy, viewRevision, edited?.id, rangePickSource])
  const orderedFillRows = renderedFillRows !== null
    ? renderedFillRows
        .map(entry => {
          const record = tableRecordById.get(entry.id)
          return record ? { record, group: entry.group } : null
        })
        .filter((entry): entry is { record: FolioRecord; group: number } => Boolean(entry))
    : displayedRows.map(record => ({ record, group: groupBy ? (groupByRecordId.get(record.id)?.key ?? '') : '' }))
  const checkedVisibleRows = displayedRows.filter(record => checkedRows.includes(record.id))
  const bulkEnabled = Boolean(onStageSelect) && !disabled && (!rowEditor || Boolean(edited))
  const singleSelectColumns = columns.filter(({ key }) => {
    const field = catalogColumnField(catalog, key)
    return field?.type === 'select' && !field.derived && Boolean(field.options?.length)
  })
  const sourceColumn = columns.find(({ key }) => catalogColumnField(catalog, key)?.name === rowEditor?.activeField)
  const sourceField = sourceColumn && catalogColumnField(catalog, sourceColumn.key)
  const sourceValue = rowEditor?.activeValue
  const activeSourceId = detachedEditor ? undefined : edited?.id
  const sameGroupFollowingRows = followingRowsInSameGroup(orderedFillRows, activeSourceId)
  const sameGroupFollowingIds = new Set(sameGroupFollowingRows.map(record => record.id))
  const fillTargets = sourceColumn && activeSourceId
    ? sameGroupFollowingRows.filter(record => checkedRows.includes(record.id) && editableField(record, sourceColumn.key))
    : []
  const canFill = bulkEnabled && edited && sourceColumn && editableField(edited, sourceColumn.key) && fillTargets.length > 0 && typeof sourceValue === 'string' && sourceField?.type === 'select' && sourceField.options?.includes(sourceValue)
  const rangePending = Boolean(rangeDraftIds?.length)
  const canDrag = Boolean(onStageRange && !disabled && !rangePending && sourceField && sourceColumn &&
    edited && !detachedEditor && editableField(edited, sourceColumn.key) && sameGroupFollowingRows.some(record => editableField(record, sourceColumn.key)))
  const rangeSource = canDrag ? JSON.stringify([edited?.id, sourceField?.name, sourceValue]) : null
  const fillHandleRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    const handle = fillHandleRef.current
    const cell = handle?.closest('td')
    const viewport = cell?.closest<HTMLElement>('.folio-table-wrap')
    if (!handle || !cell || !viewport) return
    const position = () => {
      const bounds = cell.getBoundingClientRect()
      const container = viewport.getBoundingClientRect()
      const right = container.left + viewport.clientLeft + viewport.clientWidth - actionWidth
      const left = container.left + viewport.clientLeft + (cell.classList.contains('folio-frozen-cell') ? 0 : sticky.width)
      const visibleWidth = Math.min(right, bounds.right) - Math.max(left, bounds.left)
      handle.style.insetInlineEnd = visibleWidth >= handle.offsetWidth + 4
        ? `${Math.max(0, bounds.right - right + 4)}px` : ''
    }
    position()
    viewport.addEventListener('scroll', position, { passive: true })
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(position)
    observer?.observe(viewport)
    observer?.observe(cell)
    return () => {
      viewport.removeEventListener('scroll', position)
      observer?.disconnect()
    }
  }, [canDrag, edited?.id, sourceColumn?.key, sticky.width, actionWidth])
  const rangePick = rangeSource !== null && rangePickSource === rangeSource
  function rangeTargets(endId: string | null, liveEntries = orderedFillRows) {
    if (!canDrag || !sourceField || !sourceColumn || !endId || !activeSourceId) return []
    const following = followingRowsInSameGroup(liveEntries, activeSourceId)
    const endOffset = following.findIndex(record => record.id === endId)
    if (endOffset < 0) return []
    return following.slice(0, endOffset + 1).filter(record =>
      editableField(record, sourceColumn.key))
  }
  function liveRangeTargets(endId: string | null) {
    const liveEntries = tableRef.current?.tBodies[0]
      ? readRenderedFillRows(tableRef.current)
          .map(entry => {
            const record = tableRecordById.get(entry.id)
            return record ? { record, group: entry.group } : null
          })
          .filter((entry): entry is { record: FolioRecord; group: number } => Boolean(entry))
      : orderedFillRows
    return rangeTargets(endId, liveEntries)
  }
  function fieldValue(record: FolioRecord, name: string) {
    const fields = edited?.id === record.id ? rowEditor?.draftFields : parkedFields?.[record.id]
    return fields ? fields[name] : name === '资料状态' ? folioRecordStatus(record) : record.fields[name]
  }
  function changedTargets(targets: FolioRecord[], field: CatalogField) {
    return targets.filter(record => !sameFillValue(field, fieldValue(record, field.name), sourceValue))
  }
  function stageRange(endId: string | null) {
    const targets = liveRangeTargets(endId)
    if (targets.length && sourceField && sourceColumn && rangeSource) {
      const changed = changedTargets(targets, sourceField)
      setRangeSummary({ source: rangeSource, count: targets.length, changed: changed.length })
      if (changed.length) {
        setRangeDraftColumn(sourceColumn.key)
        onStageRange?.(changed, sourceField, sourceValue)
      }
    }
    setRangePreview(null)
    setRangePickSource(null)
  }
  function rowAtPointer(event: PointerEvent<HTMLButtonElement>) {
    const row = document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-folio-fill-row]')
    return row && tableRef.current?.contains(row) ? row.dataset.folioFillRow ?? null : null
  }
  function startRangeDrag(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    drag.current = { pointer: event.pointerId, x: event.clientX, y: event.clientY, moved: false }
    setRangeSummary(null)
    setRangePickSource(null)
    setRangePreview(null)
  }
  function moveRangeDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (current?.pointer !== event.pointerId) return
    current.moved ||= Math.hypot(event.clientX - current.x, event.clientY - current.y) >= 5
    if (current.moved) previewRange(rowAtPointer(event))
  }
  function endRangeDrag(event: PointerEvent<HTMLButtonElement>) {
    const current = drag.current
    if (current?.pointer !== event.pointerId) return
    drag.current = null
    if (current.moved) stageRange(rowAtPointer(event))

  }
  function resetRangeDrag() {
    drag.current = null
    setRangePreview(null)
    setRangePickSource(null)
  }
  function previewRange(end: string | null) {
    setRangePreview(rangeSource && end ? { source: rangeSource, end } : null)
  }
  const previewTargets = rangeTargets(rangePreview?.source === rangeSource ? rangePreview.end : null)
  const highlightIds = new Set(previewTargets.map(record => record.id))
  const previewChanges = sourceField ? changedTargets(previewTargets, sourceField).length : 0
  const visibleRangeIds = displayedRows.filter(record => rangeDraftIds?.includes(record.id) && pendingDraftIds?.includes(record.id)).map(record => record.id)
  const assignColumn = singleSelectColumns.find(({ key }) => key === assignment.key)
  const assignField = assignColumn && catalogColumnField(catalog, assignColumn.key)
  const eligibleAssignments = singleSelectColumns.filter(({ key }) => checkedVisibleRows.some(record => editableField(record, key)))
  const assignTargets = assignColumn && assignField && assignment.value ? checkedVisibleRows.filter(record => {
    if (!editableField(record, assignColumn.key)) return false
    return fieldValue(record, assignField.name) !== assignment.value
  }) : []
  const visibleBatchDrafts = displayedRows.filter(record => batchDraftIds?.includes(record.id))
  const hasFailures = visibleBatchDrafts.some(record => failedDraftIds?.includes(record.id))
  function toggleBatchMode() {
    if (batchMode) setCheckedRows([])
    setBatchMode(!batchMode)
  }
  function openBatch() {
    setAssignment({ key: '', value: '' })
    setBatchOpen(true)
  }
  function fillDown() {
    if (!rangePending && canFill && sourceField && typeof sourceValue === 'string') onStageSelect?.(fillTargets, sourceField, sourceValue)
  }
  const visibleEmptyKind = emptyKind ?? (visibleRows.length ? null : 'filtered')
  function headerLabel(key: string) {
    if (catalog.key === 'locations' && key === catalog.nameField) return '地点名称'
    if (catalog.key === 'locations' && key === 'sync') return '保存与同步'
    if (catalog.key === 'skus') return SKU_HEADERS[key] ?? key
    if (key === '计量单位' && catalog.nameField === '产品全名') return '净含量单位'
    if (key === 'weight') return '每包装净重'
    if (key === 'code') return '编号'
    if (key === 'sync') return '同步状态'
    if (key === 'createdAt') return '添加时间'
    if (key === 'createdBy') return '添加用户'
    return key
  }
  function editableField(record: FolioRecord, key: string) {
    const field = catalogColumnField(catalog, key)
    if (!field || field.derived || record.readonlyFields?.includes(field.name)) return
    if ((field.name === '每包装净重' || field.name === '净重单位') && usesDerivedNetWeight(catalog, edited?.id === record.id ? rowEditor?.draftUnit : parkedUnits && Object.hasOwn(parkedUnits, record.id) ? parkedUnits[record.id] : record.fields['计量单位'])) return
    return field
  }

  function renderNewRecord() {
    return <tr key="new-record" className="folio-row-edit" aria-label={`${catalog.label}行编辑`}>
      {columns.map(column => {
        const frozenProps = frozenCell(column.key)
        return <td key={column.key} {...frozenProps} className={`folio-data-cell ${frozenProps.className ?? ''}`}>
          {rowEditor?.renderCell(column.key)}
        </td>
      })}
      {showActions ? <td className="folio-edit-actions folio-edit-actions--frozen">{rowEditor?.actions}</td> : null}
    </tr>
  }

  function handleFillShortcut(event: KeyboardEvent) {
    if (event.key === 'Escape' && rangePick && !event.defaultPrevented) {
      event.preventDefault()
      resetRangeDrag()
      return
    }
    if (rangePending || !canFill || event.defaultPrevented || !(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'd') return
    event.preventDefault()
    fillDown()
  }

  const deletedCount = useMemo(
    () => (catalog.key === 'contracts' ? (filterSource ?? rows).filter((r) => r.availability === 'deleted').length : 0),
    [catalog.key, filterSource, rows],
  )
  const statusFilterOptions = useMemo(() => {
    if (catalog.key !== 'contracts') return [...FOLIO_STATUS_FILTER_OPTIONS]
    return [
      ...FOLIO_STATUS_FILTER_OPTIONS,
      { value: 'deleted', label: deletedCount > 0 ? `已删除 (${deletedCount})` : '已删除' },
    ]
  }, [catalog.key, deletedCount])

  const mobileField = rowEditor?.mobile && columns.find(column =>
    catalogColumnField(catalog, column.key)?.name === rowEditor.activeField)
  const filterCount = activeFilters.length + Number(statusScope !== 'active')
  const toolbarActiveFilters: TableActiveFilter[] = [
    ...(extraActiveFilters ?? []),
    ...(statusScope !== 'active' ? [{
      key: 'statusScope',
      label: '资料状态',
      value: statusFilterOptions.find(option => option.value === statusScope)?.label ?? '全部状态',
      onRemove: () => onStatusScopeChange('active'),
    }] : []),
    ...activeFilters.map((field) => {
      const values = filters[field.name] ?? []
      return {
        key: `dim:${field.name}`,
        label: headerLabel(field.name),
        value: values.map(value => valueLabel(field.name, value)).join('、'),
        onRemove: () => setFilters(current => {
          const next = { ...current }
          delete next[field.name]
          return next
        }),
      }
    }),
  ]

  function renderRecordCell(record: FolioRecord, columnKey: string) {
    const editing = edited?.id === record.id
    const pending = pendingDraftIds?.includes(record.id)
    const selectable = batchMode && Boolean(onStageSelect) && singleSelectColumns.some(({ key }) => editableField(record, key))
    const code = record.code?.trim() || '待编号'
    const openDisabled = disabled || Boolean(rowEditor) || Boolean(rangeDraftIds?.includes(record.id))
    const openTitle = openActionLabel ? `${openActionLabel}${catalog.label}` : '打开完整资料详情'
    const columnField = catalogColumnField(catalog, columnKey)
    const field = onEditCell && editableField(record, columnKey)
    const active = Boolean(editing && field && rowEditor?.activeField === field.name)
    const target = canDrag && rangePick && sourceColumn?.key === columnKey && sameGroupFollowingIds.has(record.id)
    const staged = Boolean(field && rangeDraftIds?.includes(record.id) && parkedFields?.[record.id])
    const displayRecord = staged ? { ...record, fields: { ...record.fields, ...parkedFields?.[record.id] } } : record
    const links = !target && columnField?.type === 'link'
      ? renderLinks?.(displayRecord, columnField, disabled || Boolean(rowEditor) || staged)
      : null
    const editLabel = `编辑${headerLabel(columnKey)} · ${record.code ?? String(record.fields[catalog.nameField])}`
    const editDisabled = disabled || Boolean(rowEditor && !edited) || (staged && !target)
    const editorVisibility = active && !rowEditor?.mobile ? { visibility: 'hidden' as const } : undefined
    const openFromName = !onEditCell && catalog.key === 'contracts' && columnKey === catalog.nameField

    return (
      <>
        {columnKey === 'code' ? (
          <div className="folio-row-identity">
            {selectable && visibleRows.some(row => row.id === record.id) ? (
              <Checkbox
                ariaLabel={`选择资料 · ${code}`}
                checked={checkedRows.includes(record.id)}
                disabled={!bulkEnabled}
                size="compact"
                onCheckedChange={checked => setCheckedRows(current => checked ? [...current, record.id] : current.filter(id => id !== record.id))}
              />
            ) : null}
            <button
              aria-label={`查看资料 · ${code}`}
              className="folio-cell-action folio-code-action"
              disabled={openDisabled}
              title={openTitle}
              type="button"
              onClick={() => onOpen(record)}
            >
              {code}
            </button>
            {pending ? <span className="folio-pending-draft" title="点击任一可编辑格继续">{failedDraftIds?.includes(record.id) ? '草稿待重试' : '草稿'}</span> : null}
          </div>
        ) : links ? (
          <div className="folio-reference-cell" style={editorVisibility}>
            <div className="folio-reference-values">{links}</div>
            {onEditCell && field ? (
              <button
                aria-label={editLabel}
                className="folio-cell-action folio-reference-edit"
                disabled={editDisabled}
                title={editLabel}
                type="button"
                onClick={() => onEditCell(record, field.name)}
              >
                <Pencil aria-hidden="true" size={14} />
              </button>
            ) : null}
          </div>
        ) : onEditCell && field ? (
          <button
            aria-label={editLabel}
            className="folio-cell-action"
            disabled={editDisabled}
            style={editorVisibility}
            type="button"
            onClick={() => target ? stageRange(record.id) : onEditCell(record, field.name)}
            onFocus={target ? () => previewRange(record.id) : undefined}
            onPointerEnter={target ? () => previewRange(record.id) : undefined}
          >
            {renderCell(displayRecord, columnKey)}
          </button>
        ) : openFromName ? (
          <button
            className="folio-cell-action folio-code-action"
            disabled={openDisabled}
            title={openTitle}
            type="button"
            onClick={() => onOpen(record)}
          >
            {renderCell(record, columnKey)}
          </button>
        ) : (
          renderCell(record, columnKey)
        )}
        {active && !rowEditor?.mobile ? <div className="folio-cell-editor-overlay">{rowEditor?.renderCell(columnKey)}</div> : null}
        {active && canDrag && sourceColumn?.key === columnKey ? (
          <button
            aria-label="向下填充范围"
            aria-pressed={rangePick}
            className="folio-fill-handle"
            ref={fillHandleRef}
            title="向下拖动。键盘可按回车，再选择终点"
            type="button"
            onClick={event => { if (event.detail === 0) setRangePickSource(rangeSource) }}
            onLostPointerCapture={() => { if (drag.current) resetRangeDrag() }}
            onPointerCancel={resetRangeDrag}
            onPointerDown={startRangeDrag}
            onPointerMove={moveRangeDrag}
            onPointerUp={endRangeDrag}
          />
        ) : null}
      </>
    )
  }

  const dataTableColumns: DataTableColumn<FolioRecord>[] = [
    ...columns.map((column): DataTableColumn<FolioRecord> => {
      const columnField = catalogColumnField(catalog, column.key)
      const isStatusColumn = column.key === '资料状态' || (catalog.key === 'skus' && column.key === 'status')
      const dimensionFilter = columnField ? filterFields.find(field => field.name === columnField.name) : undefined
      const selectedDimensionValues = dimensionFilter ? (filters[dimensionFilter.name] ?? []) : []
      const dimensionOptions = dimensionFilter ? [...new Set([
        ...selectedDimensionValues,
        ...(dimensionFilter.options ?? []),
        ...filterSource.flatMap(record => valuesFor(record, dimensionFilter.name)),
      ])].map(value => ({
        value: `value:${value}`,
        label: valueLabel(dimensionFilter.name, value),
      })) : []
      const isFrozen = sticky.offsets[column.key] !== undefined

      const isCodeColumn = column.key === 'code'
      const isSyncColumn = column.key === '同步状态' || (catalog.key === 'skus' && column.key === 'sync')
      const isCreatedAtColumn = column.key === 'createdAt'
      const isCreatedByColumn = column.key === 'createdBy'
      const resolvedFieldName = columnField?.name ?? column.key
      const inferredFilterType = isStatusColumn || isSyncColumn
        ? ('enum' as const)
        : columnField?.type === 'number'
          ? ('number' as const)
          : columnField?.type === 'date'
            ? ('date' as const)
            : columnField?.type === 'select' || columnField?.type === 'multiSelect'
              ? ('enum' as const)
              : ('text' as const)

      const isNumericColumn = column.width === 'quantity' || columnField?.type === 'number'
      return {
        key: column.key,
        title: headerLabel(column.key),
        width: column.width,
        numeric: isNumericColumn,
        minWidth: column.key === 'code' ? 112 : column.minWidth,
        pinned: frozen ? frozen.includes(column.key) : isCodeColumn,
        required: isCodeColumn || column.key === catalog.nameField || (catalog.key === 'skus' && column.key === 'name'),
        filterType: inferredFilterType,
        groupable: !isCodeColumn,
        sortField: column.key,
        allowOverflow: Boolean(rowEditor),
        getValue: (record) => {
          if (isCodeColumn) return record.code
          if (isStatusColumn) return folioRecordStatus(record)
          if (isSyncColumn) return record.syncStatus
          if (isCreatedAtColumn) return formatDateTime(record.createdAt, { timeZone: 'Asia/Shanghai', empty: '' })
          if (isCreatedByColumn) return record.createdByDisplayName?.trim() || ''
          const raw = record.fields[resolvedFieldName]
          if (Array.isArray(raw)) {
            if (columnField?.type === 'link' && linkedLabel && columnField.target) {
              return raw.map((id) => linkedLabel(columnField.target!, String(id))).join('、')
            }
            return raw.join('、')
          }
          if (raw === null || raw === undefined) return ''
          return typeof raw === 'number' ? raw : String(raw)
        },
        filterActive: isStatusColumn ? statusScope !== 'active' : selectedDimensionValues.length > 0,
        filterAriaLabel: isStatusColumn
          ? (statusScope !== 'active' ? '筛选资料状态，已筛选' : '筛选资料状态')
          : dimensionFilter
            ? (selectedDimensionValues.length > 0 ? `筛选${headerLabel(dimensionFilter.name)}，已筛选` : `筛选${headerLabel(dimensionFilter.name)}`)
            : undefined,
        filterControl: isStatusColumn ? (
          <TableFilterOptions
            allLabel="全部状态"
            label="资料状态"
            options={statusFilterOptions}
            sortOptions={false}
            value={statusScope === 'all' ? '' : statusScope}
            onChange={(value) => onStatusScopeChange(parseStatusScope(value ? [value] : []))}
          />
        ) : dimensionFilter ? (
          <TableFilterOptions
            allLabel={`全部${headerLabel(dimensionFilter.name)}`}
            allowMultiSelect
            label={headerLabel(dimensionFilter.name)}
            options={dimensionOptions}
            value={selectedDimensionValues.map(value => `value:${value}`)}
            onChange={(values) => setFilters(current => ({
              ...current,
              [dimensionFilter.name]: values.map(value => value.slice(6)),
            }))}
          />
        ) : undefined,
        headerCellProps: isFrozen ? { className: 'folio-frozen-cell' } : undefined,
        getCellProps: (record) => {
          const highlighted = (sourceColumn?.key === column.key && highlightIds.has(record.id)) ||
            (rangeDraftColumn === column.key && rangeDraftIds?.includes(record.id))
          return {
            className: isFrozen ? 'folio-data-cell folio-frozen-cell' : 'folio-data-cell',
            'data-fill-highlighted': highlighted || undefined,
          }
        },
        render: (record) => renderRecordCell(record, column.key),
      }
    }),
    ...(showActions ? [{
      key: 'actions',
      title: rowEditor ? '编辑操作' : '操作',
      width: 'actions' as const,
      pixelWidth: actionWidth,
      pinnedEnd: Boolean(rowEditor),
      resizable: false,
      headerCellProps: { className: rowEditor ? 'folio-edit-actions--frozen' : 'folio-edit-actions' },
      getCellProps: (record: FolioRecord) => ({
        className: edited?.id === record.id ? 'folio-edit-actions folio-edit-actions--frozen' : 'folio-edit-actions',
      }),
      render: (record: FolioRecord) => {
        const editing = edited?.id === record.id
        const code = record.code?.trim() || '待编号'
        const openDisabled = disabled || Boolean(rowEditor) || Boolean(rangeDraftIds?.includes(record.id))
        if (editing) return rowEditor?.actions
        if (record.availability === 'deleted') {
          if (onRestoreRecord || onPurgeRecord) {
            return (
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8 }}>
                {onRestoreRecord ? (
                  <TextAction
                    disabled={openDisabled}
                    icon={<RotateCcw aria-hidden="true" size={14} />}
                    title={`恢复${catalog.label} · ${code}`}
                    onClick={() => onRestoreRecord(record)}
                  >
                    恢复
                  </TextAction>
                ) : null}
                {onPurgeRecord ? (
                  <TextAction
                    disabled={openDisabled}
                    danger
                    title={`立即彻底删除${catalog.label} · ${code}`}
                    onClick={() => onPurgeRecord(record)}
                  >
                    彻底删除
                  </TextAction>
                ) : null}
              </span>
            )
          }
          return (
            <TextAction
              disabled={openDisabled}
              title={`查看${catalog.label} · ${code}`}
              onClick={() => onOpen(record)}
            >
              查看
            </TextAction>
          )
        }
        if (!openActionLabel) return null
        return (
          <TextAction
            disabled={openDisabled}
            icon={openActionLabel === '编辑' ? <Pencil aria-hidden="true" size={14} /> : undefined}
            title={`${openActionLabel}${catalog.label} · ${code}`}
            onClick={() => onOpen(record)}
          >
            {openActionLabel}
          </TextAction>
        )
      },
    }] : []),
  ]

  const beforeRowsContent = (
    <>
      {rowEditor && !edited ? renderNewRecord() : null}
      {detachedEditor ? (
        <tr className="folio-draft-notice" key="detached-editor">
          <td colSpan={columnCount}><span className="folio-group-heading" role="status">当前筛选外的草稿已置顶保留</span></td>
        </tr>
      ) : null}
    </>
  )

  return (
    <>
      {rowEditor?.mobile ? createPortal(
        <section onKeyDown={handleFillShortcut} className="folio-mobile-editor" aria-label={`编辑资料 · ${edited?.code ?? '待编号'}`}>
          <div className="folio-mobile-editor__identity">{edited?.code || '待编号'}</div>
          {mobileField ? rowEditor.renderCell(mobileField.key) : null}
          {rowEditor.feedback ? <p className="inline-error folio-mobile-editor__feedback" role="alert">{rowEditor.feedback}</p> : null}
        </section>, document.body,
      ) : null}
      <div ref={controlsRef} className="folio-catalog-controls">
      <TableToolbar className="folio-catalog-toolbar" activeFilters={toolbarActiveFilters}
        actions={<>
        {onStageSelect && singleSelectColumns.length > 0 ? <>
          <Button className="folio-batch-toggle" aria-pressed={batchMode}
            disabled={!batchMode && (!bulkEnabled || rangePending)} onClick={toggleBatchMode}>
            {batchMode ? '退出批量修改' : '批量修改'}
          </Button>
          <MenuTrigger>
            <MenuButton className="folio-more-toggle" aria-label="更多操作">
              <Ellipsis size={16} aria-hidden="true" />
            </MenuButton>
            <Popover className="folio-table-popover" placement="bottom end">
              <Menu aria-label="更多操作" onAction={key => { if (key === 'batch') toggleBatchMode() }}>
                <MenuItem id="batch" isDisabled={!batchMode && (!bulkEnabled || rangePending)}>
                  {batchMode ? '退出批量修改' : '批量修改'}
                </MenuItem>
              </Menu>
            </Popover>
          </MenuTrigger>
        </> : null}
        {toolbarActions}
      </>} label={`筛选${catalog.label}`} summary={`当前 ${visibleRows.length} 条`}
        onReset={query || scoped || filterCount ? () => {
          setFilters({})
          setSearchOpen(false)
          onResetFilters()
        } : undefined}>
        <IconButton
          className={`folio-search-toggle${searchExpanded ? ' folio-search-toggle--active' : ''}`}
          aria-expanded={searchExpanded}
          aria-controls={searchId}
          icon={<Search size={16} aria-hidden="true" />}
          label={searchExpanded ? '收起搜索' : `搜索${catalog.label}`}
          onClick={() => {
            if (searchExpanded && !query) setSearchOpen(false)
            else setSearchOpen(open => !open)
          }}
        />
        <div
          id={searchId}
          ref={searchWrapRef}
          className="folio-catalog-search"
          data-expanded={searchExpanded}
          onKeyDown={event => {
            if (event.key === 'Escape' && !query && searchOpen) {
              event.preventDefault()
              setSearchOpen(false)
              controlsRef.current?.querySelector<HTMLElement>('.folio-search-toggle')?.focus({ preventScroll: true })
            }
          }}
        >
          <SearchField clearable ariaLabel={`搜索${catalog.label}`} placeholder={catalog.key === 'locations' ? '搜索地点名称、集团或编号' : '搜索名称、简称或编号'} size="compact" value={query} onValueChange={onQueryChange} />
        </div>
        {toolbarFilters}
        {hasGrouping ? <ChoiceSelectControl
          label="分组" ariaLabel="分组" allLabel="分组" showEmptyOption={false} sortOptions={false}
          disabled={loadingGrouping}
          selectedValues={loadingGrouping ? [] : [groupBy || 'none']}
          options={[{ value: 'none', label: '不分组' }, ...[...dimensions.map(field => field.name), '资料状态'].map(value => ({
            value, label: `按${headerLabel(value)}分组`,
          })), ...(canSaveGroupingDefault ? [{ value: 'save-default', label: '保存为全员默认', disabled: savingGrouping || (groupingOverride === null && groupingDefault === null) }] : [])]}
          onSelectedValuesChange={values => { if (values[0]) void chooseGrouping(values[0]) }}
        /> : null}
      </TableToolbar>
      {onStageSelect && (batchMode || visibleBatchDrafts.length > 0 || batchSummary) ? (
        <div className="folio-batch-controls" role="group" aria-label="批量修改操作">
          {batchMode ? <>
            <span>已选 {checkedVisibleRows.length} 行</span>
            <Button variant={visibleBatchDrafts.length ? "secondary" : "primary"} disabled={!bulkEnabled || rangePending || !eligibleAssignments.length}
              onClick={openBatch}>修改已选行</Button>
            {canFill && !rangePending ? <Button onClick={fillDown} title="从当前单选格向下复制（Ctrl+D / ⌘D）">填充已选行</Button> : null}
            <Button className="folio-batch-exit-mobile" onClick={toggleBatchMode}>退出批量</Button>
          </> : null}
          {visibleBatchDrafts.length > 0 && !rangePending ? <Button variant="primary" disabled={disabled} onClick={() => void onSaveBatch?.(visibleBatchDrafts.map(record => record.id))}>
            {hasFailures ? '重试保存' : '保存草稿'}（{visibleBatchDrafts.length} 条）
          </Button> : null}
          {batchSummary ? <span role="status">{batchSummary}</span> : null}
        </div>
      ) : null}
      {canDrag && (previewTargets.length > 0 || rangePick || rangeSummary?.source === rangeSource) ? <div className="folio-fill-feedback" role="status">
        {previewTargets.length
          ? `选中 ${previewTargets.length} 条，${previewChanges} 条有变化，${previewTargets.length - previewChanges} 条值相同。`
          : rangePick ? `选定「${headerLabel(sourceColumn!.key)}」列下方的终点，按回车确认，按 Esc 退出。`
          : `选中 ${rangeSummary?.count} 条，值均相同。`}
      </div> : null}
      {rangePending ? <div className="folio-batch-controls">
        <span role="status">填充草稿 {rangeDraftIds?.length} 条{rangeDraftIds?.length !== visibleRangeIds.length ? `，当前可见 ${visibleRangeIds.length} 条` : ''}</span>
        {rangeSummary && rangeSummary.count > rangeSummary.changed
          ? <span>另有 {rangeSummary.count - rangeSummary.changed} 条值相同。</span> : null}
        <Button variant="primary" disabled={disabled || !visibleRangeIds.length} onClick={() => void onSaveBatch?.(visibleRangeIds)}>
          {visibleRangeIds.some(id => failedDraftIds?.includes(id)) ? '重试保存填充' : '保存填充'}
        </Button>
        <Button disabled={disabled} onClick={onCancelRange}>取消填充</Button>
      </div> : null}
      <Modal mobilePresentation="sheet" open={batchOpen} title="批量修改" onClose={() => setBatchOpen(false)}>
        <div className="folio-batch-form">
          <p>已选 {checkedVisibleRows.length} 行。只能修改当前筛选中可编辑的单选字段。</p>
          <ChoiceSelectControl label="字段" ariaLabel="批量修改字段" selectedValues={assignment.key ? [assignment.key] : []}
            options={eligibleAssignments.map(({ key }) => ({ value: key, label: headerLabel(key) }))}
            allLabel="选择字段" disabled={!bulkEnabled}
            onSelectedValuesChange={values => setAssignment({ key: values[0] ?? '', value: '' })} />
          {assignField ? <ChoiceSelectControl label="值" ariaLabel="批量修改值"
            selectedValues={assignment.value ? [assignment.value] : []}
            options={(assignField.options ?? []).map(value => ({ value, label: value }))}
            allLabel="选择值" disabled={!bulkEnabled}
            onSelectedValuesChange={values => setAssignment(current => ({ ...current, value: values[0] ?? '' }))} /> : null}
          {assignment.value ? <p role="status">将修改 {assignTargets.length} 条。应用后生成草稿，保存后生效。</p> : null}
        </div>
        <ModalActions align="end">
          <Button onClick={() => setBatchOpen(false)}>取消</Button>
          <Button variant="primary" disabled={!bulkEnabled || !assignField || !assignTargets.length} onClick={() => {
            if (!assignField) return
            onStageSelect?.(assignTargets, assignField, assignment.value)
            setBatchOpen(false)
          }}>应用到草稿</Button>
        </ModalActions>
      </Modal>
      </div>
      <DataTable<FolioRecord>
        tableId={`folio.catalog.${catalog.key}`}
        viewMode="full"
        viewProtection={{ inlineEditing: Boolean(rowEditor) }}
        ariaLabel={`${catalog.label}列表`}
        beforeRows={beforeRowsContent}
        columns={dataTableColumns}
        emptyMessage={visibleEmptyKind === 'filtered' || activeFilters.length || scoped ? '请调整搜索或筛选后重试。' : `还没有${catalog.label}。`}
        emptyTitle={visibleEmptyKind === 'none' && !activeFilters.length && !scoped ? '暂无资料' : '没有匹配的资料'}
        getRowProps={(record) => {
          const editing = edited?.id === record.id
          return {
            'aria-label': editing ? `${catalog.label}行编辑` : undefined,
            className: editing ? 'folio-table__row folio-row-edit' : 'folio-table__row',
            'data-folio-fill-row': record.id,
          }
        }}
        hideEmptyState={Boolean(rowEditor)}
        loading={loadingGrouping}
        loadingMessage="正在加载默认分组"
        pinnedColumns={frozen}
        resizable
        rowContextMenu={rowContextMenu}
        rowGroupPath={groupBy ? (record) => {
          if (detachedEditor && record.id === edited.id) return []
          const g = groupByRecordId.get(record.id)
          return g ? [{ key: g.key, label: `${g.label} · ${g.count} 条` }] : []
        } : undefined}
        rowKey={(record) => record.id}
        rows={tableRows}
        sort={sort ? { field: sort.field, direction: sort.direction } : null}
        stickyFirstColumn={false}
        tableClassName="folio-table folio-catalog-table"
        tableRef={tableRef}
        viewportClassName="folio-table-wrap"
        viewportProps={{ tabIndex: -1 }}
        onFrozenLayoutChange={setSticky}
        onSort={onSort}
        onTableKeyDown={handleFillShortcut}
        onViewStateChange={() => setViewRevision(current => current + 1)}
      />
    </>
  )
}
