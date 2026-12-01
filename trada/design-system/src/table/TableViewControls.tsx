import {
  useId,
  useMemo,
  useRef,
  useState,
  type DragEvent,
} from 'react'
import {
  AlertCircle,
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Check,
  ChevronDown,
  Cloud,
  Columns3,
  Eye,
  Filter,
  GripVertical,
  HardDrive,
  LayoutGrid,
  Lock,
  MoreHorizontal,
  Pin,
  Plus,
  RotateCcw,
  Save,
  Trash2,
  X,
} from 'lucide-react'
import { Checkbox } from '../checkbox'
import { ChoiceSelectControl, type ChoiceSelectOption } from '../choiceSelect'
import { Button, TextAction } from '../controls'
import { FloatingPopover } from '../floating'
import { FieldFrame } from '../form'
import { SearchField } from '../searchField'
import { Modal, ModalActions } from '../surfaces'
import type { DataTableColumn } from './tableModel'
import {
  TABLE_VIEW_FILTER_OPERATOR_LABELS,
  countActiveTableFilters,
  extractColumnRawValue,
  inferColumnFilterType,
  isColumnFilterable,
  isColumnFreezable,
  isColumnGroupable,
  isColumnHideable,
  isColumnSortable,
  operatorsForFilterType,
  type DataTableViewMode,
  type TableViewFilterOperator,
} from './tableViewModel'
import type { TableViewController } from './TableViewProvider'

interface TableViewNameModalProps {
  open: boolean
  title: string
  initialValue: string
  confirmLabel: string
  onClose: () => void
  onConfirm: (name: string) => void
}

function TableViewNameModal({
  open,
  title,
  initialValue,
  confirmLabel,
  onClose,
  onConfirm,
}: TableViewNameModalProps) {
  const [value, setValue] = useState(initialValue)
  const [lastOpenKey, setLastOpenKey] = useState(`${open}:${initialValue}`)
  const currentOpenKey = `${open}:${initialValue}`
  if (currentOpenKey !== lastOpenKey) {
    setLastOpenKey(currentOpenKey)
    if (open) setValue(initialValue)
  }

  const handleSubmit = () => {
    const trimmed = value.trim()
    if (!trimmed) return
    onConfirm(trimmed)
    onClose()
  }

  return (
    <Modal className="trada-table-view-modal" open={open} title={title} onClose={onClose}>
      <div className="trada-table-view-modal__body">
        <FieldFrame>
          <input
            aria-label={title}
            autoFocus
            className="trada-table-view-modal__input"
            placeholder="输入视图名称…"
            type="text"
            value={value}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                handleSubmit()
              }
            }}
          />
        </FieldFrame>
      </div>
      <ModalActions align="end">
        <Button variant="secondary" onClick={onClose}>取消</Button>
        <Button disabled={!value.trim()} variant="primary" onClick={handleSubmit}>{confirmLabel}</Button>
      </ModalActions>
    </Modal>
  )
}

function renderSyncStatus(controller: TableViewController) {
  const prefix = controller.userLabel ? `${controller.userLabel} · ` : ''
  if (controller.protection.readOnlyPersistence || controller.syncState === 'readonly') {
    return (
      <span className="trada-table-sync-pill trada-table-sync-pill--readonly" title="只读预览模式：视图调整仅在当前会话生效，不会写入账号云端">
        <Eye aria-hidden="true" size={13} />
        <span>{prefix}只读预览</span>
      </span>
    )
  }
  if (controller.syncState === 'saving') {
    return (
      <span className="trada-table-sync-pill">
        <Cloud aria-hidden="true" size={13} />
        <span>正在同步…</span>
      </span>
    )
  }
  if (controller.syncState === 'error') {
    return (
      <span className="trada-table-sync-pill trada-table-sync-pill--error" title={controller.syncError ?? '同步失败'}>
        <AlertCircle aria-hidden="true" size={13} />
        <span>同步异常</span>
      </span>
    )
  }
  if (controller.syncState === 'local-only') {
    return (
      <span className="trada-table-sync-pill trada-table-sync-pill--local" title="已保存在当前浏览器本地缓存">
        <HardDrive aria-hidden="true" size={13} />
        <span>{prefix}本地缓存</span>
      </span>
    )
  }
  return (
    <span className="trada-table-sync-pill trada-table-sync-pill--ok">
      <Cloud aria-hidden="true" size={13} />
      <span>{prefix}已同步</span>
    </span>
  )
}

export interface TableViewBarProps {
  controller: TableViewController
  onRequestSaveAs: () => void
  onRequestRename: () => void
}

/** Scheme 03 Layer 1: Bitable-style integrated view tabs strip (stays inside table stage, never in top Scheme 07 tabs). */
export function TableViewBar({
  controller,
  onRequestSaveAs,
  onRequestRename,
}: TableViewBarProps) {
  const [moreOpen, setMoreOpen] = useState(false)
  const moreRef = useRef<HTMLButtonElement | null>(null)
  const morePopoverId = useId()
  const { activeView, isDirty, protection } = controller

  return (
    <div className="trada-table-viewbar" data-trada-table-viewbar="true">
      <div aria-label="表格个人视图" className="trada-table-viewtabs" role="tablist">
        {controller.views.map((view) => {
          const isActive = view.id === controller.activeViewId
          return (
            <button
              aria-selected={isActive}
              className={[
                'trada-table-vtab',
                isActive ? 'trada-table-vtab--active' : undefined,
              ].filter(Boolean).join(' ')}
              disabled={protection.lockViews && !isActive}
              key={view.id}
              role="tab"
              title={protection.lockViews && !isActive ? '行内编辑进行中，暂不可切换视图' : view.name}
              type="button"
              onClick={() => controller.selectView(view.id)}
            >
              <span>{view.name}</span>
              {isActive && isDirty ? (
                <span
                  aria-label="当前视图有未保存更改"
                  className="trada-table-vtab__dirty-dot"
                  title="当前视图有未保存更改"
                />
              ) : null}
            </button>
          )
        })}
        <button
          aria-label="新建个人视图"
          className="trada-table-vtab trada-table-vtab--add"
          disabled={protection.lockViews}
          title={protection.lockViews ? '编辑态已锁定视图操作' : '另存为新视图'}
          type="button"
          onClick={onRequestSaveAs}
        >
          <Plus aria-hidden="true" size={13} strokeWidth={2.2} />
        </button>
      </div>

      <div className="trada-table-viewbar__actions">
        {protection.inlineEditing ? (
          <span className="trada-table-lock-pill" title="行内编辑态自动锁定列序、列显隐与分组，防止输入焦点丢失">
            <Lock aria-hidden="true" size={12} />
            <span>编辑锁定</span>
          </span>
        ) : null}

        {isDirty ? (
          <>
            <TextAction onClick={controller.discardChanges}>
              放弃
            </TextAction>
            <Button
              className="trada-table-view-btn"
              disabled={protection.lockViews}
              icon={<Save aria-hidden="true" size={13} />}
              variant="primary"
              onClick={() => void controller.saveCurrentView()}
            >
              保存视图
            </Button>
          </>
        ) : (
          renderSyncStatus(controller)
        )}

        <button
          aria-controls={moreOpen ? morePopoverId : undefined}
          aria-expanded={moreOpen}
          aria-haspopup="menu"
          aria-label="更多视图操作"
          className="trada-table-tool-icon-btn"
          ref={moreRef}
          title="视图管理"
          type="button"
          onClick={() => setMoreOpen((v) => !v)}
        >
          <MoreHorizontal aria-hidden="true" size={14} />
        </button>
        <FloatingPopover
          anchorRef={moreRef}
          className="trada-table-view-popover trada-table-view-popover--menu"
          exclusiveGroup="trada-table-view-controls"
          id={morePopoverId}
          label="视图管理"
          mobileSheet
          open={moreOpen}
          placement="bottom-end"
          role="menu"
          width="auto"
          onClose={() => setMoreOpen(false)}
        >
          <div className="trada-table-view-menu">
            <button
              className="trada-table-view-menu-item"
              disabled={protection.lockViews}
              role="menuitem"
              type="button"
              onClick={() => {
                setMoreOpen(false)
                onRequestSaveAs()
              }}
            >
              <Plus aria-hidden="true" size={13} />
              <span>另存为新视图</span>
            </button>
            {!activeView.isPreset ? (
              <button
                className="trada-table-view-menu-item"
                disabled={protection.lockViews}
                role="menuitem"
                type="button"
                onClick={() => {
                  setMoreOpen(false)
                  onRequestRename()
                }}
              >
                <LayoutGrid aria-hidden="true" size={13} />
                <span>重命名当前视图</span>
              </button>
            ) : null}
            <button
              className="trada-table-view-menu-item"
              role="menuitem"
              type="button"
              onClick={() => {
                setMoreOpen(false)
                controller.resetToSystemDefault()
              }}
            >
              <RotateCcw aria-hidden="true" size={13} />
              <span>恢复系统默认</span>
            </button>
            {!activeView.isPreset ? (
              <button
                className="trada-table-view-menu-item trada-table-view-menu-item--danger"
                disabled={protection.lockViews}
                role="menuitem"
                type="button"
                onClick={() => {
                  setMoreOpen(false)
                  void controller.deleteView(activeView.id)
                }}
              >
                <Trash2 aria-hidden="true" size={13} />
                <span>删除当前视图</span>
              </button>
            ) : null}
          </div>
        </FloatingPopover>
      </div>
    </div>
  )
}

export interface TableViewControlsProps<Row> {
  mode: Exclude<DataTableViewMode, 'off'>
  columns: readonly DataTableColumn<Row>[]
  visibleColumns: readonly DataTableColumn<Row>[]
  rows: readonly Row[]
  groupKeys?: readonly string[]
  controller: TableViewController
  showHint?: boolean
  enableHeaderDrag?: boolean
  enableHeaderMenu?: boolean
}

/** Combined Scheme 03 controls: ViewBar (full mode) + Ribbon + ActiveChips + Name Modal. */
export function TableViewControls<Row>({
  mode,
  columns,
  visibleColumns,
  rows,
  groupKeys = [],
  controller,
  showHint = true,
  enableHeaderDrag = true,
  enableHeaderMenu = true,
}: TableViewControlsProps<Row>) {
  const [openPanel, setOpenPanel] = useState<'views' | 'fields' | 'filter' | 'group' | 'sort' | 'freeze' | null>(null)
  const [nameModal, setNameModal] = useState<{ mode: 'save-as' | 'rename'; initialValue: string } | null>(null)
  const [draggingColKey, setDraggingColKey] = useState<string | null>(null)
  const [dropColKey, setDropColKey] = useState<string | null>(null)

  const viewsBtnRef = useRef<HTMLButtonElement | null>(null)
  const fieldsBtnRef = useRef<HTMLButtonElement | null>(null)
  const filterBtnRef = useRef<HTMLButtonElement | null>(null)
  const groupBtnRef = useRef<HTMLButtonElement | null>(null)
  const sortBtnRef = useRef<HTMLButtonElement | null>(null)
  const freezeBtnRef = useRef<HTMLButtonElement | null>(null)

  const { working, protection, activeView, isDirty } = controller
  const columnMap = useMemo(() => new Map(columns.map((col) => [col.key, col])), [columns])

  const orderedAllColumns = useMemo(() => {
    const result: DataTableColumn<Row>[] = []
    const seen = new Set<string>()
    for (const key of working.colOrder) {
      const col = columnMap.get(key)
      if (col && !seen.has(key)) {
        seen.add(key)
        result.push(col)
      }
    }
    for (const col of columns) {
      if (!seen.has(col.key)) {
        seen.add(col.key)
        result.push(col)
      }
    }
    return result
  }, [working.colOrder, columnMap, columns])

  const filterableColumns = useMemo(() => columns.filter(isColumnFilterable), [columns])
  const groupableColumns = useMemo(() => columns.filter(isColumnGroupable), [columns])
  const sortableColumns = useMemo(() => columns.filter(isColumnSortable), [columns])
  const freezableVisibleColumns = useMemo(
    () => visibleColumns.filter(isColumnFreezable),
    [visibleColumns],
  )

  const activeFilterCount = countActiveTableFilters(working.filters)
  const hiddenCount = working.hiddenCols.length
  const frozenCount = working.frozenCols.length
  const sortCount = working.sorts.length
  const groupColTitle = working.groupBy ? columnMap.get(working.groupBy)?.title : null

  const fieldOptions: ChoiceSelectOption[] = useMemo(
    () => filterableColumns.map((col) => ({ value: col.key, label: col.title })),
    [filterableColumns],
  )
  const sortFieldOptions: ChoiceSelectOption[] = useMemo(
    () => sortableColumns.map((col) => ({ value: col.key, label: col.title })),
    [sortableColumns],
  )

  // Cache distinct enum values per column key lazily when filter popover is open
  const enumOptionsByKey = useMemo(() => {
    const map = new Map<string, ChoiceSelectOption[]>()
    if (openPanel !== 'filter') return map
    for (const col of filterableColumns) {
      if (col.filterOptions && col.filterOptions.length > 0) {
        map.set(col.key, [...col.filterOptions])
        continue
      }
      if (inferColumnFilterType(col) === 'enum') {
        const distinct = new Set<string>()
        for (const row of rows) {
          const val = extractColumnRawValue(row, col)
          if (val !== null && val !== undefined && String(val).trim() !== '') {
            distinct.add(String(val))
          }
          if (distinct.size >= 100) break
        }
        map.set(col.key, [...distinct].map((v) => ({ value: v, label: v })))
      }
    }
    return map
  }, [openPanel, filterableColumns, rows])

  const togglePanel = (panel: 'views' | 'fields' | 'filter' | 'group' | 'sort' | 'freeze') => {
    setOpenPanel((current) => (current === panel ? null : panel))
  }

  const openSaveAs = () => {
    setNameModal({ mode: 'save-as', initialValue: `${activeView.name} - 我的视图` })
  }

  const openRename = () => {
    setNameModal({ mode: 'rename', initialValue: activeView.name })
  }

  const activeConditionsExist = Boolean(
    working.groupBy
    || activeFilterCount > 0
    || sortCount > 0
    || frozenCount > 0
    || hiddenCount > 0,
  )

  const hintText = useMemo(() => {
    if (!showHint || mode === 'compact' || protection.inlineEditing) return null
    const parts: string[] = []
    if (enableHeaderDrag && !protection.lockColumnOrder) parts.push('拖拽表头排顺')
    if (enableHeaderMenu) parts.push('点击表头 ▾ 直操')
    return parts.length > 0 ? parts.join(' · ') : null
  }, [showHint, mode, protection.inlineEditing, protection.lockColumnOrder, enableHeaderDrag, enableHeaderMenu])

  const visibleOrderKeys = useMemo(() => visibleColumns.map((col) => col.key), [visibleColumns])

  return (
    <div className={['trada-table-engine-header', mode === 'compact' ? 'trada-table-engine-header--compact' : undefined].filter(Boolean).join(' ')}>
      {mode === 'full' ? (
        <TableViewBar
          controller={controller}
          onRequestRename={openRename}
          onRequestSaveAs={openSaveAs}
        />
      ) : null}

      <div
        className={[
          'trada-table-ribbon',
          mode === 'compact' ? 'trada-table-ribbon--compact' : undefined,
        ].filter(Boolean).join(' ')}
        data-trada-table-ribbon={mode}
      >
        <div className="trada-table-ribbon__left">
          {mode === 'compact' ? (
            <>
              <button
                aria-expanded={openPanel === 'views'}
                aria-haspopup="dialog"
                className={[
                  'trada-table-tool',
                  'trada-table-tool--view-capsule',
                  isDirty ? 'trada-table-tool--active' : undefined,
                ].filter(Boolean).join(' ')}
                disabled={protection.lockViews}
                ref={viewsBtnRef}
                type="button"
                onClick={() => togglePanel('views')}
              >
                <LayoutGrid aria-hidden="true" size={13} />
                <span>{activeView.name}</span>
                {isDirty ? <span className="trada-table-vtab__dirty-dot" /> : null}
                <ChevronDown aria-hidden="true" size={12} />
              </button>
              <FloatingPopover
                anchorRef={viewsBtnRef}
                className="trada-table-view-popover"
                exclusiveGroup="trada-table-view-controls"
                label="切换个人视图"
                mobileSheet
                open={openPanel === 'views'}
                placement="bottom-start"
                role="dialog"
                width="auto"
                onClose={() => setOpenPanel(null)}
              >
                <div className="trada-table-view-popover__head">
                  <span>个人视图</span>
                  {renderSyncStatus(controller)}
                </div>
                <div className="trada-table-view-menu">
                  {controller.views.map((view) => {
                    const isActive = view.id === controller.activeViewId
                    return (
                      <button
                        className={[
                          'trada-table-view-menu-item',
                          isActive ? 'trada-table-view-menu-item--active' : undefined,
                        ].filter(Boolean).join(' ')}
                        key={view.id}
                        type="button"
                        onClick={() => {
                          controller.selectView(view.id)
                          setOpenPanel(null)
                        }}
                      >
                        <span>{view.name}</span>
                        {isActive ? <Check aria-hidden="true" size={13} /> : null}
                      </button>
                    )
                  })}
                </div>
                <div className="trada-table-view-popover__foot">
                  {isDirty ? (
                    <>
                      <TextAction onClick={controller.discardChanges}>放弃</TextAction>
                      <Button
                        className="trada-table-view-btn"
                        variant="primary"
                        onClick={() => {
                          void controller.saveCurrentView()
                          setOpenPanel(null)
                        }}
                      >
                        保存视图
                      </Button>
                    </>
                  ) : (
                    <>
                      <TextAction
                        onClick={() => {
                          controller.resetToSystemDefault()
                          setOpenPanel(null)
                        }}
                      >
                        恢复默认
                      </TextAction>
                      <Button
                        className="trada-table-view-btn"
                        variant="secondary"
                        onClick={() => {
                          setOpenPanel(null)
                          openSaveAs()
                        }}
                      >
                        另存为新视图
                      </Button>
                    </>
                  )}
                </div>
              </FloatingPopover>
            </>
          ) : null}

          <button
            aria-expanded={openPanel === 'fields'}
            aria-haspopup="dialog"
            className={[
              'trada-table-tool',
              hiddenCount > 0 ? 'trada-table-tool--active' : undefined,
            ].filter(Boolean).join(' ')}
            disabled={protection.lockColumnVisibility && protection.lockColumnOrder && protection.lockFreeze}
            ref={fieldsBtnRef}
            type="button"
            onClick={() => togglePanel('fields')}
          >
            <Columns3 aria-hidden="true" size={13} />
            <span>字段配置</span>
            {hiddenCount > 0 ? (
              <span className="trada-table-tool__meta">({visibleColumns.length}/{columns.length})</span>
            ) : null}
          </button>

          <button
            aria-expanded={openPanel === 'filter'}
            aria-haspopup="dialog"
            className={[
              'trada-table-tool',
              activeFilterCount > 0 ? 'trada-table-tool--active' : undefined,
            ].filter(Boolean).join(' ')}
            ref={filterBtnRef}
            type="button"
            onClick={() => togglePanel('filter')}
          >
            <Filter aria-hidden="true" size={13} />
            <span>筛选</span>
            {activeFilterCount > 0 ? <span className="trada-table-tool__badge">{activeFilterCount}</span> : null}
          </button>

          {groupableColumns.length > 0 ? (
            <button
              aria-expanded={openPanel === 'group'}
              aria-haspopup="dialog"
              className={[
                'trada-table-tool',
                working.groupBy ? 'trada-table-tool--active' : undefined,
              ].filter(Boolean).join(' ')}
              disabled={protection.lockGrouping}
              ref={groupBtnRef}
              title={protection.lockGrouping ? '当前模式已锁定分组' : undefined}
              type="button"
              onClick={() => togglePanel('group')}
            >
              <LayoutGrid aria-hidden="true" size={13} />
              <span>分组</span>
              {groupColTitle ? <span className="trada-table-tool__meta">· {groupColTitle}</span> : null}
            </button>
          ) : null}

          {sortableColumns.length > 0 ? (
            <button
              aria-expanded={openPanel === 'sort'}
              aria-haspopup="dialog"
              className={[
                'trada-table-tool',
                sortCount > 0 ? 'trada-table-tool--active' : undefined,
              ].filter(Boolean).join(' ')}
              disabled={protection.lockSorting}
              ref={sortBtnRef}
              type="button"
              onClick={() => togglePanel('sort')}
            >
              <ArrowUpDown aria-hidden="true" size={13} />
              <span>排序</span>
              {sortCount > 0 ? <span className="trada-table-tool__badge">{sortCount}</span> : null}
            </button>
          ) : null}

          {freezableVisibleColumns.length > 0 ? (
            <button
              aria-expanded={openPanel === 'freeze'}
              aria-haspopup="dialog"
              className={[
                'trada-table-tool',
                frozenCount > 0 ? 'trada-table-tool--active' : undefined,
              ].filter(Boolean).join(' ')}
              disabled={protection.lockFreeze}
              ref={freezeBtnRef}
              type="button"
              onClick={() => togglePanel('freeze')}
            >
              <Pin aria-hidden="true" size={13} />
              <span>冻结</span>
              {frozenCount > 0 ? <span className="trada-table-tool__meta">({frozenCount}列)</span> : null}
            </button>
          ) : null}
        </div>

        <div className="trada-table-ribbon__right">
          {hintText ? <span className="trada-table-ribbon__hint">{hintText}</span> : null}
          <div className="trada-table-ribbon__search">
            <SearchField
              ariaLabel="搜索表格"
              clearable
              placeholder="搜索表格…"
              size="compact"
              value={working.search}
              onValueChange={controller.setSearch}
            />
          </div>
        </div>
      </div>

      {/* Fields Popover */}
      <FloatingPopover
        anchorRef={fieldsBtnRef}
        className="trada-table-view-popover trada-table-view-popover--fields"
        exclusiveGroup="trada-table-view-controls"
        label="字段显隐与顺序"
        mobileSheet
        open={openPanel === 'fields'}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpenPanel(null)}
      >
        <div className="trada-table-view-popover__head">
          <span>字段显隐与顺序</span>
          <span className="trada-table-view-popover__meta">
            显示 {visibleColumns.length} / {columns.length}
          </span>
        </div>
        <div className="trada-table-fields-list">
          {orderedAllColumns.map((col, index) => {
            const isHidden = working.hiddenCols.includes(col.key)
            const isFrozen = working.frozenCols.includes(col.key)
            const hideable = isColumnHideable(col) && !protection.lockColumnVisibility
            const freezable = isColumnFreezable(col) && !protection.lockFreeze && !isHidden
            const canReorder = !protection.lockColumnOrder && !col.pinnedEnd
            return (
              <div
                className={[
                  'trada-table-field-item',
                  draggingColKey === col.key ? 'trada-table-field-item--dragging' : undefined,
                  dropColKey === col.key ? 'trada-table-field-item--drop-target' : undefined,
                ].filter(Boolean).join(' ')}
                draggable={canReorder}
                key={col.key}
                onDragEnd={() => {
                  setDraggingColKey(null)
                  setDropColKey(null)
                }}
                onDragOver={(event) => {
                  if (!canReorder || !draggingColKey || draggingColKey === col.key) return
                  event.preventDefault()
                  setDropColKey(col.key)
                }}
                onDragStart={(event: DragEvent<HTMLDivElement>) => {
                  if (!canReorder) return
                  setDraggingColKey(col.key)
                  event.dataTransfer.effectAllowed = 'move'
                  event.dataTransfer.setData('text/plain', col.key)
                }}
                onDrop={(event) => {
                  event.preventDefault()
                  const fromKey = draggingColKey ?? event.dataTransfer.getData('text/plain')
                  if (fromKey && fromKey !== col.key && canReorder) {
                    controller.reorderColumn(fromKey, col.key)
                  }
                  setDraggingColKey(null)
                  setDropColKey(null)
                }}
              >
                <span className="trada-table-field-item__grip" aria-hidden="true">
                  <GripVertical size={13} />
                </span>
                <Checkbox
                  ariaLabel={`显示${col.title}`}
                  checked={!isHidden}
                  disabled={!hideable}
                  size="compact"
                  onCheckedChange={() => controller.toggleColumnVisible(col.key)}
                >
                  <span className="trada-table-field-item__label">{col.title}</span>
                </Checkbox>
                <div className="trada-table-field-item__actions">
                  <button
                    aria-label={isFrozen ? `取消冻结${col.title}` : `冻结${col.title}`}
                    className={['trada-table-mini-btn', isFrozen ? 'trada-table-mini-btn--pinned' : undefined].filter(Boolean).join(' ')}
                    disabled={!freezable}
                    title={isFrozen ? '取消冻结' : '冻结此列'}
                    type="button"
                    onClick={() => controller.toggleFreeze(col.key)}
                  >
                    <Pin aria-hidden="true" size={12} />
                  </button>
                  <button
                    aria-label={`上移${col.title}`}
                    className="trada-table-mini-btn"
                    disabled={!canReorder || index === 0}
                    title="向前移一列"
                    type="button"
                    onClick={() => controller.stepColumn(col.key, -1)}
                  >
                    <ArrowUp aria-hidden="true" size={12} />
                  </button>
                  <button
                    aria-label={`下移${col.title}`}
                    className="trada-table-mini-btn"
                    disabled={!canReorder || index === orderedAllColumns.length - 1}
                    title="向后移一列"
                    type="button"
                    onClick={() => controller.stepColumn(col.key, 1)}
                  >
                    <ArrowDown aria-hidden="true" size={12} />
                  </button>
                </div>
              </div>
            )
          })}
        </div>
        <div className="trada-table-view-popover__foot">
          <TextAction
            disabled={protection.lockColumnVisibility || hiddenCount === 0}
            onClick={controller.showAllColumns}
          >
            显示全部
          </TextAction>
          <TextAction
            disabled={protection.lockColumnOrder}
            onClick={controller.resetColumnOrder}
          >
            恢复默认顺序
          </TextAction>
        </div>
      </FloatingPopover>

      {/* Filter Popover */}
      <FloatingPopover
        anchorRef={filterBtnRef}
        className="trada-table-view-popover trada-table-view-popover--filter"
        exclusiveGroup="trada-table-view-controls"
        label="筛选条件"
        mobileSheet
        open={openPanel === 'filter'}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpenPanel(null)}
      >
        <div className="trada-table-view-popover__head">
          <span>筛选条件</span>
          <span className="trada-table-view-popover__meta">满足以下全部条件</span>
        </div>
        <div className="trada-table-config-list">
          {working.filters.length === 0 ? (
            <p className="trada-table-view-popover__empty">暂无筛选条件，点击下方添加。</p>
          ) : (
            working.filters.map((condition) => {
              const col = columnMap.get(condition.field)
              const filterType = col ? inferColumnFilterType(col) : 'text'
              const ops = operatorsForFilterType(filterType)
              const opOptions: ChoiceSelectOption[] = ops.map((op) => ({
                value: op,
                label: TABLE_VIEW_FILTER_OPERATOR_LABELS[op],
              }))
              const needsValue = condition.op !== 'isEmpty' && condition.op !== 'isNotEmpty'
              const enumOptions = col ? enumOptionsByKey.get(col.key) : undefined

              return (
                <div className="trada-table-config-row" key={condition.id}>
                  <ChoiceSelectControl
                    ariaLabel="筛选字段"
                    label="筛选字段"
                    options={fieldOptions}
                    selectedValues={[condition.field]}
                    showEmptyOption={false}
                    sortOptions={false}
                    triggerClassName="trada-table-config-select trada-table-config-select--field"
                    onSelectedValuesChange={(values) => {
                      if (values[0]) controller.updateFilter(condition.id, { field: values[0], value: '' })
                    }}
                  />
                  <ChoiceSelectControl
                    ariaLabel="筛选运算符"
                    label="筛选运算符"
                    options={opOptions}
                    selectedValues={[condition.op]}
                    showEmptyOption={false}
                    sortOptions={false}
                    triggerClassName="trada-table-config-select trada-table-config-select--op"
                    onSelectedValuesChange={(values) => {
                      if (values[0]) controller.updateFilter(condition.id, { op: values[0] as TableViewFilterOperator })
                    }}
                  />
                  {needsValue ? (
                    enumOptions && enumOptions.length > 0 ? (
                      <ChoiceSelectControl
                        ariaLabel="筛选值"
                        label="筛选值"
                        options={enumOptions}
                        selectedValues={condition.value ? [condition.value] : []}
                        showEmptyOption={false}
                        triggerClassName="trada-table-config-select trada-table-config-select--value"
                        onSelectedValuesChange={(values) => {
                          controller.updateFilter(condition.id, { value: values[0] ?? '' })
                        }}
                      />
                    ) : (
                      <input
                        aria-label="筛选值"
                        className="trada-table-config-input"
                        placeholder={filterType === 'number' ? '输入数值…' : '输入关键字…'}
                        type={filterType === 'number' ? 'number' : filterType === 'date' ? 'date' : 'text'}
                        value={condition.value}
                        onChange={(event) => controller.updateFilter(condition.id, { value: event.target.value })}
                      />
                    )
                  ) : null}
                  <button
                    aria-label="移除此筛选条件"
                    className="trada-table-mini-btn"
                    title="移除条件"
                    type="button"
                    onClick={() => controller.removeFilter(condition.id)}
                  >
                    <X aria-hidden="true" size={13} />
                  </button>
                </div>
              )
            })
          )}
        </div>
        <div className="trada-table-view-popover__foot">
          <Button
            className="trada-table-view-btn"
            icon={<Plus aria-hidden="true" size={13} />}
            variant="secondary"
            onClick={() => controller.addFilter()}
          >
            添加条件
          </Button>
          {working.filters.length > 0 ? (
            <TextAction onClick={controller.clearFilters}>
              清空筛选
            </TextAction>
          ) : null}
        </div>
      </FloatingPopover>

      {/* Group Popover */}
      <FloatingPopover
        anchorRef={groupBtnRef}
        className="trada-table-view-popover trada-table-view-popover--menu"
        exclusiveGroup="trada-table-view-controls"
        label="按字段分组"
        mobileSheet
        open={openPanel === 'group'}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpenPanel(null)}
      >
        <div className="trada-table-view-popover__head">
          <span>按字段分组</span>
        </div>
        <div className="trada-table-view-menu">
          <button
            className={[
              'trada-table-view-menu-item',
              !working.groupBy ? 'trada-table-view-menu-item--active' : undefined,
            ].filter(Boolean).join(' ')}
            type="button"
            onClick={() => {
              controller.setGroupBy(null)
              setOpenPanel(null)
            }}
          >
            <span>不分组</span>
            {!working.groupBy ? <Check aria-hidden="true" size={13} /> : null}
          </button>
          {groupableColumns.map((col) => {
            const selected = working.groupBy === col.key
            return (
              <button
                className={[
                  'trada-table-view-menu-item',
                  selected ? 'trada-table-view-menu-item--active' : undefined,
                ].filter(Boolean).join(' ')}
                key={col.key}
                type="button"
                onClick={() => {
                  controller.setGroupBy(col.key)
                  setOpenPanel(null)
                }}
              >
                <span>{col.title}</span>
                {selected ? <Check aria-hidden="true" size={13} /> : null}
              </button>
            )
          })}
        </div>
        {working.groupBy && groupKeys.length > 0 ? (
          <div className="trada-table-view-popover__foot">
            <TextAction onClick={() => controller.setAllGroupsCollapsed(groupKeys, false)}>
              全部展开
            </TextAction>
            <TextAction onClick={() => controller.setAllGroupsCollapsed(groupKeys, true)}>
              全部折叠
            </TextAction>
          </div>
        ) : null}
      </FloatingPopover>

      {/* Sort Popover */}
      <FloatingPopover
        anchorRef={sortBtnRef}
        className="trada-table-view-popover trada-table-view-popover--sort"
        exclusiveGroup="trada-table-view-controls"
        label="多列排序"
        mobileSheet
        open={openPanel === 'sort'}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpenPanel(null)}
      >
        <div className="trada-table-view-popover__head">
          <span>多列排序</span>
          <span className="trada-table-view-popover__meta">按优先级从上到下</span>
        </div>
        <div className="trada-table-config-list">
          {working.sorts.length === 0 ? (
            <p className="trada-table-view-popover__empty">暂无排序规则，可点击列头或下方添加。</p>
          ) : (
            working.sorts.map((sortRule, index) => (
              <div className="trada-table-config-row" key={`${sortRule.field}-${index}`}>
                <span className="trada-table-sort-rank">{index + 1}</span>
                <ChoiceSelectControl
                  ariaLabel={`第 ${index + 1} 排序字段`}
                  label="排序字段"
                  options={sortFieldOptions}
                  selectedValues={[sortRule.field]}
                  showEmptyOption={false}
                  sortOptions={false}
                  triggerClassName="trada-table-config-select trada-table-config-select--field"
                  onSelectedValuesChange={(values) => {
                    if (values[0]) controller.updateSort(index, { field: values[0] })
                  }}
                />
                <Button
                  className="trada-table-view-btn"
                  variant="secondary"
                  onClick={() => controller.updateSort(index, { direction: sortRule.direction === 'asc' ? 'desc' : 'asc' })}
                >
                  {sortRule.direction === 'asc' ? (
                    <>
                      <ArrowUp aria-hidden="true" size={12} />
                      <span>升序</span>
                    </>
                  ) : (
                    <>
                      <ArrowDown aria-hidden="true" size={12} />
                      <span>降序</span>
                    </>
                  )}
                </Button>
                <button
                  aria-label="提高排序优先级"
                  className="trada-table-mini-btn"
                  disabled={index === 0}
                  title="上移优先级"
                  type="button"
                  onClick={() => controller.moveSort(index, index - 1)}
                >
                  <ArrowUp aria-hidden="true" size={12} />
                </button>
                <button
                  aria-label="降低排序优先级"
                  className="trada-table-mini-btn"
                  disabled={index === working.sorts.length - 1}
                  title="下移优先级"
                  type="button"
                  onClick={() => controller.moveSort(index, index + 1)}
                >
                  <ArrowDown aria-hidden="true" size={12} />
                </button>
                <button
                  aria-label="移除排序规则"
                  className="trada-table-mini-btn"
                  title="移除"
                  type="button"
                  onClick={() => controller.removeSort(index)}
                >
                  <X aria-hidden="true" size={13} />
                </button>
              </div>
            ))
          )}
        </div>
        <div className="trada-table-view-popover__foot">
          <Button
            className="trada-table-view-btn"
            disabled={working.sorts.length >= sortableColumns.length}
            icon={<Plus aria-hidden="true" size={13} />}
            variant="secondary"
            onClick={() => controller.addSort()}
          >
            添加排序
          </Button>
          {working.sorts.length > 0 ? (
            <TextAction onClick={controller.clearSorts}>
              清空排序
            </TextAction>
          ) : null}
        </div>
      </FloatingPopover>

      {/* Freeze Popover */}
      <FloatingPopover
        anchorRef={freezeBtnRef}
        className="trada-table-view-popover trada-table-view-popover--menu"
        exclusiveGroup="trada-table-view-controls"
        label="快速冻结前 N 列"
        mobileSheet
        open={openPanel === 'freeze'}
        placement="bottom-start"
        role="dialog"
        width="auto"
        onClose={() => setOpenPanel(null)}
      >
        <div className="trada-table-view-popover__head">
          <span>快速冻结前 N 列</span>
        </div>
        <div className="trada-table-view-menu">
          {[0, 1, 2, 3, 4]
            .filter((n) => n === 0 || n <= freezableVisibleColumns.length)
            .map((n) => {
              const targetCol = n > 0 ? freezableVisibleColumns[n - 1] : null
              const isSelected = frozenCount === n
              return (
                <button
                  className={[
                    'trada-table-view-menu-item',
                    isSelected ? 'trada-table-view-menu-item--active' : undefined,
                  ].filter(Boolean).join(' ')}
                  key={n}
                  type="button"
                  onClick={() => {
                    controller.freezeFirstN(n, visibleOrderKeys)
                    setOpenPanel(null)
                  }}
                >
                  <span>
                    {n === 0 ? '不冻结任何列' : `冻结前 ${n} 列（至 ${targetCol?.title ?? ''}）`}
                  </span>
                  {isSelected ? <Check aria-hidden="true" size={13} /> : null}
                </button>
              )
            })}
        </div>
      </FloatingPopover>

      {/* Active Conditions Chips Strip */}
      {activeConditionsExist ? (
        <div className="trada-table-chips-bar" data-trada-table-chips="true">
          {working.groupBy ? (
            <span className="trada-table-cond-chip">
              <span className="trada-table-cond-chip__tag">分组</span>
              <span>{groupColTitle ?? working.groupBy}</span>
              {!protection.lockGrouping ? (
                <button
                  aria-label="取消分组"
                  className="trada-table-cond-chip__x"
                  title="取消分组"
                  type="button"
                  onClick={() => controller.setGroupBy(null)}
                >
                  <X aria-hidden="true" size={11} />
                </button>
              ) : null}
            </span>
          ) : null}

          {working.filters.map((f) => {
            if (!f.field) return null
            if (f.op !== 'isEmpty' && f.op !== 'isNotEmpty' && f.value.trim() === '') return null
            const colTitle = columnMap.get(f.field)?.title ?? f.field
            const opLabel = TABLE_VIEW_FILTER_OPERATOR_LABELS[f.op]
            return (
              <span className="trada-table-cond-chip" key={f.id}>
                <span className="trada-table-cond-chip__tag">筛选</span>
                <span>
                  {colTitle} {opLabel} {f.op === 'isEmpty' || f.op === 'isNotEmpty' ? '' : f.value}
                </span>
                <button
                  aria-label={`移除${colTitle}筛选`}
                  className="trada-table-cond-chip__x"
                  title="移除筛选"
                  type="button"
                  onClick={() => controller.removeFilter(f.id)}
                >
                  <X aria-hidden="true" size={11} />
                </button>
              </span>
            )
          })}

          {working.sorts.map((s, idx) => {
            const colTitle = columnMap.get(s.field)?.title ?? s.field
            return (
              <span className="trada-table-cond-chip" key={`${s.field}-${idx}`}>
                <span className="trada-table-cond-chip__tag">排序{idx + 1}</span>
                <span>{colTitle} {s.direction === 'asc' ? '↑' : '↓'}</span>
                {!protection.lockSorting ? (
                  <button
                    aria-label={`移除${colTitle}排序`}
                    className="trada-table-cond-chip__x"
                    title="移除排序"
                    type="button"
                    onClick={() => controller.removeSort(idx)}
                  >
                    <X aria-hidden="true" size={11} />
                  </button>
                ) : null}
              </span>
            )
          })}

          {frozenCount > 0 ? (
            <span className="trada-table-cond-chip">
              <span className="trada-table-cond-chip__tag">冻结</span>
              <span>
                {frozenCount} 列 ({working.frozenCols.map((k) => columnMap.get(k)?.title ?? k).join('、')})
              </span>
              {!protection.lockFreeze ? (
                <button
                  aria-label="取消全部冻结"
                  className="trada-table-cond-chip__x"
                  title="取消全部冻结"
                  type="button"
                  onClick={controller.clearFreeze}
                >
                  <X aria-hidden="true" size={11} />
                </button>
              ) : null}
            </span>
          ) : null}

          {hiddenCount > 0 ? (
            <span className="trada-table-cond-chip">
              <span className="trada-table-cond-chip__tag">隐藏</span>
              <span>{hiddenCount} 列</span>
              {!protection.lockColumnVisibility ? (
                <button
                  aria-label="显示全部列"
                  className="trada-table-cond-chip__x"
                  title="显示全部列"
                  type="button"
                  onClick={controller.showAllColumns}
                >
                  <X aria-hidden="true" size={11} />
                </button>
              ) : null}
            </span>
          ) : null}

          <button
            className="trada-table-chips-bar__clear"
            type="button"
            onClick={controller.clearAllConditions}
          >
            清空条件
          </button>
        </div>
      ) : null}

      <TableViewNameModal
        confirmLabel={nameModal?.mode === 'rename' ? '确定' : '创建视图'}
        initialValue={nameModal?.initialValue ?? ''}
        open={Boolean(nameModal)}
        title={nameModal?.mode === 'rename' ? '重命名视图' : '新建个人视图'}
        onClose={() => setNameModal(null)}
        onConfirm={(name) => {
          if (nameModal?.mode === 'rename') {
            void controller.renameView(activeView.id, name)
          } else {
            void controller.saveAsNewView(name)
          }
        }}
      />
    </div>
  )
}

export interface TableHeaderQuickMenuProps<Row> {
  column: DataTableColumn<Row>
  columnIndex: number
  visibleCount: number
  visibleOrderKeys: readonly string[]
  controller: TableViewController
}

/** Scheme 03 Bitable-style column header quick menu (`▾`): sort, group, freeze-up-to, move left/right, hide. */
export function TableHeaderQuickMenu<Row>({
  column,
  columnIndex,
  visibleCount,
  visibleOrderKeys,
  controller,
}: TableHeaderQuickMenuProps<Row>) {
  const [open, setOpen] = useState(false)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const menuId = useId()
  const { working, protection } = controller

  const isFrozen = working.frozenCols.includes(column.key)
  const isGroupedByThis = working.groupBy === column.key
  const sortIndex = working.sorts.findIndex((s) => s.field === column.key)
  const canSort = isColumnSortable(column) && !protection.lockSorting
  const canGroup = isColumnGroupable(column) && !protection.lockGrouping
  const canFreeze = isColumnFreezable(column) && !protection.lockFreeze
  const canMove = !protection.lockColumnOrder && !column.pinnedEnd
  const canHide = isColumnHideable(column) && !protection.lockColumnVisibility

  if (!canSort && !canGroup && !canFreeze && !canMove && !canHide) return null

  return (
    <>
      <button
        aria-controls={open ? menuId : undefined}
        aria-expanded={open}
        aria-haspopup="menu"
        aria-label={`${column.title}列快捷菜单`}
        className={[
          'trada-data-table__header-menu-trigger',
          open ? 'trada-data-table__header-menu-trigger--open' : undefined,
        ].filter(Boolean).join(' ')}
        ref={triggerRef}
        title="列快捷菜单"
        type="button"
        onClick={(event) => {
          event.stopPropagation()
          setOpen((v) => !v)
        }}
      >
        <ChevronDown aria-hidden="true" size={12} strokeWidth={2.2} />
      </button>
      <FloatingPopover
        anchorRef={triggerRef}
        className="trada-table-view-popover trada-table-view-popover--menu"
        exclusiveGroup="trada-table-header-menu"
        id={menuId}
        label={`列操作 · ${column.title}`}
        mobileSheet
        open={open}
        placement="bottom-end"
        role="menu"
        width="auto"
        onClose={() => setOpen(false)}
      >
        <div className="trada-table-view-popover__head">
          <span>列操作 · {column.title}</span>
        </div>
        <div className="trada-table-view-menu">
          {canSort ? (
            <>
              <button
                className="trada-table-view-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  controller.setPrimarySort(column.key, 'asc')
                  setOpen(false)
                }}
              >
                <ArrowUp aria-hidden="true" size={13} />
                <span>按此列升序</span>
              </button>
              <button
                className="trada-table-view-menu-item"
                role="menuitem"
                type="button"
                onClick={() => {
                  controller.setPrimarySort(column.key, 'desc')
                  setOpen(false)
                }}
              >
                <ArrowDown aria-hidden="true" size={13} />
                <span>按此列降序</span>
              </button>
              {sortIndex >= 0 ? (
                <button
                  className="trada-table-view-menu-item"
                  role="menuitem"
                  type="button"
                  onClick={() => {
                    controller.removeSort(sortIndex)
                    setOpen(false)
                  }}
                >
                  <X aria-hidden="true" size={13} />
                  <span>取消此列排序</span>
                </button>
              ) : null}
            </>
          ) : null}

          {canGroup ? (
            <button
              className="trada-table-view-menu-item"
              role="menuitem"
              type="button"
              onClick={() => {
                controller.setGroupBy(isGroupedByThis ? null : column.key)
                setOpen(false)
              }}
            >
              <LayoutGrid aria-hidden="true" size={13} />
              <span>{isGroupedByThis ? '取消按此列分组' : '按此列分组'}</span>
            </button>
          ) : null}

          {canFreeze ? (
            <button
              className="trada-table-view-menu-item"
              role="menuitem"
              type="button"
              onClick={() => {
                if (isFrozen) controller.toggleFreeze(column.key)
                else controller.freezeUpTo(column.key, visibleOrderKeys)
                setOpen(false)
              }}
            >
              <Pin aria-hidden="true" size={13} />
              <span>{isFrozen ? '取消冻结此列' : '冻结至此列'}</span>
            </button>
          ) : null}

          {canMove ? (
            <>
              <button
                className="trada-table-view-menu-item"
                disabled={columnIndex <= 0}
                role="menuitem"
                type="button"
                onClick={() => {
                  controller.stepColumn(column.key, -1)
                  setOpen(false)
                }}
              >
                <ArrowLeft aria-hidden="true" size={13} />
                <span>向左移一列</span>
              </button>
              <button
                className="trada-table-view-menu-item"
                disabled={columnIndex >= visibleCount - 1}
                role="menuitem"
                type="button"
                onClick={() => {
                  controller.stepColumn(column.key, 1)
                  setOpen(false)
                }}
              >
                <ArrowRight aria-hidden="true" size={13} />
                <span>向右移一列</span>
              </button>
            </>
          ) : null}

          {canHide ? (
            <button
              className="trada-table-view-menu-item trada-table-view-menu-item--danger"
              role="menuitem"
              type="button"
              onClick={() => {
                controller.toggleColumnVisible(column.key)
                setOpen(false)
              }}
            >
              <X aria-hidden="true" size={13} />
              <span>隐藏此列</span>
            </button>
          ) : null}
        </div>
      </FloatingPopover>
    </>
  )
}
