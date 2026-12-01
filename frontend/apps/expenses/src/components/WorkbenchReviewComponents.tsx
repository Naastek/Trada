import { useDraggable, useDroppable } from '@dnd-kit/core'
import { Check, FolderInput, GripVertical, Inbox, Layers, Paperclip, Plus, Trash2, Upload, ZoomIn } from 'lucide-react'
import { useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type ReactNode } from 'react'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { SelectField } from '@trada/ui/form'
import { FloatingPopover } from '@trada/ui/floating'
import type { BatchItem, Exception } from '../api/client'
import { formatAmount } from './workbenchPresentation'
import { categoryDropId, extractClipboardFiles, INVOICE_FILE_ACCEPT, isEditableTarget, isNativeFileDrag, itemDragId, totalAmount, visibleItems } from './workbenchHelpers'

export function InlineDropUploadSurface({
  accept = INVOICE_FILE_ACCEPT,
  compact = false,
  disabled = false,
  dropHint = '松开即可上传并自动识别',
  emptyTitle,
  hint = '点击选择、拖入或粘贴（Ctrl/Cmd + V）本地文件',
  label,
  onFiles,
}: {
  accept?: string
  compact?: boolean
  disabled?: boolean
  dropHint?: string
  emptyTitle?: string
  hint?: string
  label: string
  onFiles: (files: File[]) => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  const dragDepthRef = useRef(0)
  const [dragOver, setDragOver] = useState(false)

  function openPicker() {
    if (disabled) return
    inputRef.current?.click()
  }

  function handleDragEnter(event: ReactDragEvent<HTMLDivElement>) {
    if (disabled || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current += 1
    setDragOver(true)
  }

  function handleDragOver(event: ReactDragEvent<HTMLDivElement>) {
    if (disabled || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'copy'
    if (!dragOver) setDragOver(true)
  }

  function handleDragLeave(event: ReactDragEvent<HTMLDivElement>) {
    if (disabled || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
    if (dragDepthRef.current === 0) setDragOver(false)
  }

  function handleDrop(event: ReactDragEvent<HTMLDivElement>) {
    if (disabled || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    dragDepthRef.current = 0
    setDragOver(false)
    const dropped = Array.from(event.dataTransfer.files ?? [])
    if (dropped.length > 0) onFiles(dropped)
  }

  function handlePaste(event: ReactClipboardEvent<HTMLDivElement>) {
    if (disabled) return
    const pasted = extractClipboardFiles(event.clipboardData)
    if (pasted.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    onFiles(pasted)
  }

  function handleKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (disabled) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      openPicker()
    }
  }

  const className = [
    'workbench-inline-upload',
    compact ? 'workbench-inline-upload--compact' : '',
    dragOver ? 'workbench-inline-upload--drag-over' : '',
    disabled ? 'workbench-inline-upload--disabled' : '',
  ].filter(Boolean).join(' ')

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-label={label}
      className={className}
      role="button"
      tabIndex={disabled ? -1 : 0}
      onClick={openPicker}
      onDragEnter={handleDragEnter}
      onDragLeave={handleDragLeave}
      onDragOver={handleDragOver}
      onDrop={handleDrop}
      onKeyDown={handleKeyDown}
      onPaste={handlePaste}
    >
      <input
        accept={accept}
        aria-label={label}
        className="sr-only"
        disabled={disabled}
        multiple
        ref={inputRef}
        tabIndex={-1}
        type="file"
        onChange={(event) => {
          const picked = Array.from(event.target.files ?? [])
          event.target.value = ''
          if (picked.length > 0) onFiles(picked)
        }}
        onClick={(event) => event.stopPropagation()}
      />
      <Upload aria-hidden="true" size={compact ? 14 : 18} />
      <div className="workbench-inline-upload__copy">
        {emptyTitle ? <strong>{dragOver ? dropHint : emptyTitle}</strong> : null}
        <span>{dragOver && !emptyTitle ? dropHint : hint}</span>
      </div>
    </div>
  )
}

export function ReviewItemContent({ item, order, overlay = false, containerCategory, attachmentCount = 0 }: { item: BatchItem; order: number; overlay?: boolean; containerCategory?: string; attachmentCount?: number }) {
  const needsReview = item.requires_manual_review && !item.information_confirmed
  const pending = item.classification_status === 'exception' || item.classification_status === 'deleting' || needsReview
  const distinctItemTypes = (item.matched_item_type_keys ?? []).filter((key) => key && key !== containerCategory)
  const fallbackCategory = item.classification_category && item.classification_category !== containerCategory ? item.classification_category : ''
  const statusText = item.classification_status === 'deleting'
    ? '删除待重试'
    : item.classification_status === 'exception'
      ? '待确认分类'
      : needsReview
        ? '图片待人工核对'
        : item.duplicate_warning
          ? '重复票据预警'
          : overlay
            ? '移动分类'
            : distinctItemTypes.join('、') || fallbackCategory
  const showImageLabel = item.recognition_method !== 'pdf_text'
  const isSpecialVat = item.invoice_type === '增值税专用发票'
  const trimmedNote = item.note?.trim() ?? ''
  return <>
    <span className="workbench-item__number">{order}</span>
    <span className="workbench-item__main">
      <span className="workbench-item__title-line">
        <strong className="workbench-item__filename" title={item.original_filename}>{item.original_filename}</strong>
        {showImageLabel ? <span className="workbench-item__tag">图片票据</span> : null}
        {attachmentCount > 0 ? <span className="workbench-item__tag workbench-item__tag--attachment">附件 {attachmentCount}</span> : null}
      </span>
      <span className={trimmedNote ? 'workbench-item__note' : 'workbench-item__note workbench-item__note--empty'} title={trimmedNote ? `备注：${trimmedNote}` : undefined}>
        {trimmedNote ? `备注：${trimmedNote}` : '备注：'}
      </span>
    </span>
    <span className="workbench-item__status-col">
      {statusText ? <span className={pending || item.duplicate_warning ? 'workbench-status workbench-status--pending' : 'workbench-status'}>{statusText}</span> : null}
    </span>
    <span className="workbench-item__invoice-type" aria-hidden={!isSpecialVat || undefined}>
      {isSpecialVat ? <span className="workbench-invoice-type-badge">专票</span> : null}
    </span>
    <strong className="workbench-item__amount">{formatAmount(item.amount_cents)}</strong>
  </>
}

export function ReviewItemCard({ item, containerCategory, attachmentCount = 0, moving, disabled, deleting, order, selected, checked, onDelete, onSelect, onToggle, onOpenCategoryMenu }: { item: BatchItem; containerCategory?: string; attachmentCount?: number; moving: boolean; disabled: boolean; deleting: boolean; order: number; selected: boolean; checked: boolean; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string, shiftKey?: boolean) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement, initialFocus?: boolean) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: itemDragId(item.id), data: { itemId: item.id }, disabled: moving || disabled || item.classification_status === 'deleting' })
  const pendingShiftRef = useRef(false)
  const className = ['workbench-item', item.invoice_type === '增值税专用发票' ? 'workbench-item--special-vat' : '', isDragging ? 'workbench-item--dragging' : '', moving ? 'workbench-item--moving' : '', item.requires_manual_review && !item.information_confirmed ? 'workbench-item--review-required' : '', selected ? 'workbench-item--selected' : '', checked ? 'workbench-item--checked' : '', item.duplicate_warning ? 'workbench-item--duplicate' : ''].filter(Boolean).join(' ')
  function openFromKeyboard(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    onOpenCategoryMenu(item, { x: bounds.left + 20, y: bounds.top + 28 }, event.currentTarget, true)
  }
  return <article ref={setNodeRef} aria-busy={moving || deleting || item.classification_status === 'deleting' || undefined} className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.workbench-item__select'); if (disabled || item.classification_status === 'deleting' || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}><div className="workbench-item__row"><span style={{ display: 'contents' }} onClickCapture={(event) => { pendingShiftRef.current = event.shiftKey }} onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }}><Checkbox ariaLabel={`选择发票：${item.original_filename}`} checked={checked} className="workbench-item__check" disabled={disabled || item.classification_status === 'deleting'} size="compact" onCheckedChange={() => { const shift = pendingShiftRef.current; pendingShiftRef.current = false; onToggle(item.id, shift) }} /></span><button aria-haspopup="menu" className="workbench-item__select" data-workbench-item-id={item.id} type="button" onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }} onClick={(event) => { if (event.shiftKey) { event.preventDefault(); onToggle(item.id, true); return } onSelect(item.id) }} onKeyDown={openFromKeyboard}><ReviewItemContent attachmentCount={attachmentCount} containerCategory={containerCategory} item={item} order={order} /></button><TextAction aria-label={deleting ? `正在删除：${item.original_filename}` : `从当前批次删除：${item.original_filename}`} className="workbench-item__delete" danger disabled={deleting || (disabled && item.classification_status !== 'deleting')} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => onDelete(item)}>删除</TextAction><button className="workbench-item__handle" {...attributes} {...listeners} disabled={disabled || item.classification_status === 'deleting'} type="button" aria-label={moving ? `${item.original_filename} 正在保存分类` : `拖动 ${item.original_filename} 以调整分类`}><GripVertical aria-hidden="true" size={15} /></button></div></article>
}

export function DuplicateChoice({ item, disabled, onKeep }: { item: BatchItem; disabled: boolean; onKeep: () => void }) {
  return <button aria-label={`保留${item.original_filename}`} className="workbench-duplicate-choice" disabled={disabled} type="button" onClick={onKeep}><span><strong title={item.original_filename}>{item.original_filename}</strong><small>{item.classification_category ?? '待确认分类'}，{formatAmount(item.amount_cents)}</small></span><b><Check aria-hidden="true" size={14} />保留此张</b></button>
}

export function CategoryGroup({ category, title = category, groupDrop, dropDisabled = false, fileDropDisabled = false, actions, items, allItems, attachmentCountByItemId, movingIds, deletingItemId, selectedItemId, selectedItemIds, onDelete, onSelect, onToggle, onOpenCategoryMenu, onFileDrop, disabled }: { category: string; title?: string; groupDrop?: string; dropDisabled?: boolean; fileDropDisabled?: boolean; actions?: ReactNode; items: BatchItem[]; allItems: BatchItem[]; attachmentCountByItemId?: ReadonlyMap<string, number>; movingIds: Set<string>; deletingItemId: string; selectedItemId: string | null; selectedItemIds: Set<string>; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string, shiftKey?: boolean) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement, initialFocus?: boolean) => void; onFileDrop?: (files: File[], category: string) => void; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: groupDrop ? `${categoryDropId(category)}:${groupDrop}` : categoryDropId(category), data: { category, groupDrop }, disabled: disabled || dropDisabled })
  const [fileDragOver, setFileDragOver] = useState(false)
  const fileDragDepthRef = useRef(0)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const canAcceptFiles = Boolean(onFileDrop) && !disabled && !fileDropDisabled
  const selectedInGroup = items.filter((item) => selectedItemIds.has(item.id))

  function handleDragEnter(event: ReactDragEvent<HTMLElement>) {
    if (!canAcceptFiles || !isNativeFileDrag(event)) return
    event.preventDefault()
    fileDragDepthRef.current += 1
    setFileDragOver(true)
  }

  function handleDragOver(event: ReactDragEvent<HTMLElement>) {
    if (!canAcceptFiles || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = 'copy'
    if (!fileDragOver) setFileDragOver(true)
  }

  function handleDragLeave(event: ReactDragEvent<HTMLElement>) {
    if (!canAcceptFiles || !isNativeFileDrag(event)) return
    event.preventDefault()
    fileDragDepthRef.current = Math.max(0, fileDragDepthRef.current - 1)
    if (fileDragDepthRef.current === 0) setFileDragOver(false)
  }

  function handleDrop(event: ReactDragEvent<HTMLElement>) {
    if (!canAcceptFiles || !isNativeFileDrag(event)) return
    event.preventDefault()
    event.stopPropagation()
    fileDragDepthRef.current = 0
    setFileDragOver(false)
    const droppedFiles = Array.from(event.dataTransfer.files ?? [])
    if (droppedFiles.length > 0) onFileDrop?.(droppedFiles, category)
  }

  function handlePaste(event: ReactClipboardEvent<HTMLElement>) {
    if (!canAcceptFiles || isEditableTarget(event.target)) return
    const pastedFiles = extractClipboardFiles(event.clipboardData)
    if (pastedFiles.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    onFileDrop?.(pastedFiles, category)
  }

  const className = [
    'workbench-category',
    isOver ? 'workbench-category--over' : '',
    fileDragOver ? 'workbench-category--file-over' : '',
  ].filter(Boolean).join(' ')

  return <section
    ref={setNodeRef}
    aria-label={`${title} 分类`}
    className={className}
    onDragEnter={handleDragEnter}
    onDragLeave={handleDragLeave}
    onDragOver={handleDragOver}
    onDrop={handleDrop}
    onPaste={handlePaste}
  >
    <header>
      <strong title={title}>{title}</strong>
      {selectedInGroup.length > 0 ? (
        <span className="workbench-category__selected-summary">
          已选 {selectedInGroup.length} 张，{formatAmount(totalAmount(selectedInGroup))}
        </span>
      ) : null}
      <span className="workbench-category__header-right">
        {onFileDrop ? (
          <>
            <input
              accept={INVOICE_FILE_ACCEPT}
              aria-label={`上传发票到${title}`}
              className="sr-only"
              disabled={!canAcceptFiles}
              multiple
              ref={uploadInputRef}
              tabIndex={-1}
              type="file"
              onChange={(event) => {
                const picked = Array.from(event.target.files ?? [])
                event.target.value = ''
                if (picked.length > 0) onFileDrop?.(picked, category)
              }}
            />
            <TextAction
              aria-label={`上传发票到${title}`}
              disabled={!canAcceptFiles}
              icon={<Upload aria-hidden="true" size={13} />}
              onClick={() => uploadInputRef.current?.click()}
            >
              上传发票
            </TextAction>
          </>
        ) : null}
        <span className="workbench-category__total">{items.length} 张，{formatAmount(totalAmount(items))}</span>
      </span>
    </header>
    {actions}
    <div className="workbench-category__items">
      {items.map((item) => <ReviewItemCard attachmentCount={attachmentCountByItemId?.get(item.id) ?? 0} checked={selectedItemIds.has(item.id)} containerCategory={category} deleting={deletingItemId === item.id} disabled={disabled || Boolean(deletingItemId)} item={item} key={item.id} moving={movingIds.has(item.id)} onDelete={onDelete} onOpenCategoryMenu={onOpenCategoryMenu} onSelect={onSelect} onToggle={onToggle} order={visibleItems(allItems).findIndex((entry) => entry.id === item.id) + 1} selected={selectedItemId === item.id} />)}
      {items.length === 0 ? (
        onFileDrop ? (
          <InlineDropUploadSurface
            compact
            disabled={!canAcceptFiles}
            dropHint={`松开即可上传到「${title}」`}
            hint="点击选择、拖入或粘贴本地发票，也可拖动已有发票到此分类"
            label={`点击、拖入或粘贴发票到${title}`}
            onFiles={(picked) => onFileDrop?.(picked, category)}
          />
        ) : (
          <span className="workbench-category__empty">拖到此处调整分类</span>
        )
      ) : null}
    </div>
    {fileDragOver ? (
      <div className="workbench-category__file-drop-hint" role="status">
        <Upload aria-hidden="true" size={16} />
        <span>拖放到这里，以上传到该分类，并开始自动识别</span>
      </div>
    ) : null}
  </section>
}

export function NewInvoiceGroupDrop({ category, disabled, onCreate, canCreateFromSelection, hasIncompatibleSelection, selectedCount }: { category: string; disabled: boolean; onCreate: () => void; canCreateFromSelection: boolean; hasIncompatibleSelection: boolean; selectedCount: number }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${categoryDropId(category)}:new-group`, data: { category, groupDrop: 'new' }, disabled })
  return <div ref={setNodeRef} className={`workbench-group-drop${isOver ? ' workbench-category--over' : ''}`}>
    <Button disabled={disabled || hasIncompatibleSelection} icon={<Plus aria-hidden="true" size={14} />} variant="secondary" onClick={onCreate}>
      {canCreateFromSelection ? `新增一组（带入 ${selectedCount} 张）` : '新增一组'}
    </Button>
    <small>
      {hasIncompatibleSelection
        ? '当前勾选包含其他类目或待处理发票，取消勾选后可新建空组'
        : canCreateFromSelection
          ? '点击将已选发票建为新组，或拖入同类发票新建组'
          : '点击新建空组，或将同类发票拖到此处直接建组'}
    </small>
  </div>
}

export function InboxCategoryTab({ active, count, amount, onSelect }: { active: boolean; count: number; amount: number; onSelect: () => void }) {
  const className = ['workbench-category-tab workbench-category-tab--system workbench-category-tab--inbox', count > 0 ? 'workbench-category-tab--inbox-pending' : '', count === 0 ? 'workbench-category-tab--empty' : '', active ? 'workbench-category-tab--active' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} type="button">
    <strong className="workbench-category-tab__label"><Inbox aria-hidden="true" size={13} /><span>inbox</span></strong>
    <span className="workbench-category-tab__count">{count}</span>
    <span className="workbench-category-tab__amount">{formatAmount(amount)}</span>
  </button>
}

export function AllCategoriesTab({ active, count, amount, onSelect }: { active: boolean; count: number; amount: number; onSelect: () => void }) {
  const className = ['workbench-category-tab workbench-category-tab--system workbench-category-tab--all', active ? 'workbench-category-tab--active' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} type="button">
    <strong className="workbench-category-tab__label"><Layers aria-hidden="true" size={13} /><span>全部发票</span></strong>
    <span className="workbench-category-tab__count">{count}</span>
    <span className="workbench-category-tab__amount">{formatAmount(amount)}</span>
  </button>
}

export function BatchAttachmentsTab({
  active,
  count,
  maxCount,
  disabled = false,
  onSelect,
  onFileDrop,
}: {
  active: boolean
  count: number
  maxCount: number
  disabled?: boolean
  onSelect: () => void
  onFileDrop?: (files: File[]) => void
}) {
  const [dragOver, setDragOver] = useState(false)
  const dragDepthRef = useRef(0)
  const canDrop = Boolean(onFileDrop) && !disabled
  const className = [
    'workbench-category-tab workbench-category-tab--system workbench-category-tab--attachments',
    count === 0 ? 'workbench-category-tab--empty' : '',
    active ? 'workbench-category-tab--active' : '',
    dragOver ? 'workbench-category-tab--over' : '',
  ].filter(Boolean).join(' ')
  return (
    <button
      aria-pressed={active}
      className={className}
      type="button"
      onClick={onSelect}
      onDragEnter={(event) => {
        if (!canDrop || !isNativeFileDrag(event)) return
        event.preventDefault()
        dragDepthRef.current += 1
        setDragOver(true)
      }}
      onDragLeave={(event) => {
        if (!canDrop || !isNativeFileDrag(event)) return
        event.preventDefault()
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1)
        if (dragDepthRef.current === 0) setDragOver(false)
      }}
      onDragOver={(event) => {
        if (!canDrop || !isNativeFileDrag(event)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'copy'
        if (!dragOver) setDragOver(true)
      }}
      onDrop={(event) => {
        if (!canDrop || !isNativeFileDrag(event)) return
        event.preventDefault()
        event.stopPropagation()
        dragDepthRef.current = 0
        setDragOver(false)
        const dropped = Array.from(event.dataTransfer.files ?? [])
        if (dropped.length > 0) onFileDrop?.(dropped)
      }}
    >
      <strong className="workbench-category-tab__label"><Paperclip aria-hidden="true" size={13} /><span>整单附件</span></strong>
      <span className="workbench-category-tab__count">{count}</span>
      <span className="workbench-category-tab__amount">{`上限 ${maxCount}`}</span>
    </button>
  )
}

export function CategoryFocusTab({ active, category, count, amount, disabled, onSelect }: { active: boolean; category: string; count: number; amount: number; disabled: boolean; onSelect: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `batch-category-tab:${category}`, data: { category }, disabled })
  const className = ['workbench-category-tab', count === 0 ? 'workbench-category-tab--empty' : '', active ? 'workbench-category-tab--active' : '', isOver ? 'workbench-category-tab--over' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} ref={setNodeRef} type="button">
    <strong className="workbench-category-tab__label" title={category}>{category}</strong>
    <span className="workbench-category-tab__count">{count}</span>
    <span className="workbench-category-tab__amount">{formatAmount(amount)}</span>
  </button>
}

export function CategoryContextMenu({ open, items, categories, point, moving, deleting, initialFocus, triggerRef, onSelect, onDelete, onClose }: { open: boolean; items: BatchItem[]; categories: string[]; point: { x: number; y: number }; moving: boolean; deleting: boolean; initialFocus: boolean; triggerRef: RefObject<HTMLElement | null>; onSelect: (category: string) => void; onDelete: () => void; onClose: () => void }) {
  const label = items.length === 1 ? `操作发票“${items[0]!.original_filename}”` : `操作已选 ${items.length} 张发票`
  return <FloatingPopover anchorPoint={point} className="workbench-context-menu" exclusiveGroup="workbench-context-menu" id="workbench-context-menu" initialFocus={initialFocus} label={label} open={open} returnFocusRef={triggerRef} role="menu" width={256} onClose={onClose}><header><FolderInput aria-hidden="true" size={15} /><span><strong>{items.length === 1 ? '发票操作' : `批量操作（${items.length} 张）`}</strong><small>{items.length === 1 ? items[0]!.original_filename : '对待处理、自动分类和已分类发票同时生效'}</small></span></header><div className="workbench-context-menu__options">{categories.map((category) => { const current = items.every((item) => category === item.classification_category); return <button aria-checked={current} disabled={moving || deleting || current} key={category} role="menuitemradio" type="button" onClick={() => onSelect(category)}><span>{category}</span>{current ? <><Check aria-hidden="true" size={14} /><small>当前</small></> : null}</button> })}<button className="workbench-context-menu__delete" disabled={moving || deleting} role="menuitem" type="button" onClick={onDelete}><span>删除所选项目</span><Trash2 aria-hidden="true" size={14} /></button></div><footer>右键已选中的任意发票，可批量归类或删除整组选中项</footer></FloatingPopover>
}

export function ExceptionResolver({ exception, item, categories, defaultCategories, checked, onDelete, onPreview, onResolve, onSelectItem, onToggle, onOpenCategoryMenu, deleting, resolving }: { exception: Exception; item: BatchItem | undefined; categories: string[]; defaultCategories: string[]; checked: boolean; onDelete: (item: BatchItem) => void; onPreview: (itemId: string) => void; onResolve: (exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) => void; onSelectItem: (itemId: string) => void; onToggle: (itemId: string, shiftKey?: boolean) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLElement) => void; deleting: boolean; resolving: boolean }) {
  const isItinerary = item?.kind === 'itinerary'
  const pendingShiftRef = useRef(false)
  const options = categories.map((category) => ({ value: category, label: category }))
  const itemTypeCandidates = exception.item_type_candidates
  const [value, setValue] = useState('')
  const [applyAsDefault, setApplyAsDefault] = useState(false)
  const [itemTypeKey, setItemTypeKey] = useState(itemTypeCandidates[0]?.key ?? '')
  const effectiveItemTypeKey = itemTypeCandidates.some((candidate) => candidate.key === itemTypeKey)
    ? itemTypeKey
    : (itemTypeCandidates[0]?.key ?? '')
  const canApplyAsDefault = !value || defaultCategories.includes(value)
  const useDefault = canApplyAsDefault && applyAsDefault
  const defaultInput = useDefault ? { applyAsDefault: true, itemTypeKey: itemTypeCandidates.length === 1 ? itemTypeCandidates[0]?.key : effectiveItemTypeKey } : { applyAsDefault: false }
  const isSpecialVat = item?.invoice_type === '增值税专用发票'
  const className = ['workbench-exception', isSpecialVat ? 'workbench-exception--special-vat' : '', isItinerary ? 'workbench-exception--itinerary' : 'workbench-exception--unrecognized', checked ? 'workbench-exception--checked' : ''].filter(Boolean).join(' ')
  return <article className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLButtonElement>('button.trada-checkbox.workbench-exception__check'); if (!item || isItinerary || resolving || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}>{!isItinerary && item ? <span style={{ display: 'contents' }} onClickCapture={(event) => { pendingShiftRef.current = event.shiftKey }} onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }}><Checkbox ariaLabel={`选择发票：${item.original_filename}`} checked={checked} className="workbench-exception__check" disabled={resolving} size="compact" onCheckedChange={() => { const shift = pendingShiftRef.current; pendingShiftRef.current = false; onToggle(item.id, shift) }} /></span> : null}<button aria-label={`查看发票：${item?.original_filename ?? '已删除项目'}`} className="workbench-exception__target" disabled={!item} type="button" onMouseDown={(event) => { if (event.shiftKey) event.preventDefault() }} onClick={(event) => { if (!item) return; if (event.shiftKey && !isItinerary) { event.preventDefault(); onToggle(item.id, true); return } onSelectItem(item.id) }} /><div className="workbench-exception__summary"><strong>{item?.original_filename ?? '已删除项目'}</strong><div className="workbench-exception__meta"><span title={isItinerary ? undefined : exception.reason}>{isItinerary ? '历史行程单，不参与报销合并' : exception.reason}</span>{isSpecialVat ? <small className="workbench-invoice-type-badge">专票</small> : null}{exception.matched_keywords.length ? <small>命中：{exception.matched_keywords.join('、')}</small> : null}</div></div>{!isItinerary ? <div className="workbench-exception__actions" onClick={(event) => { if (event.target === event.currentTarget && item) onSelectItem(item.id) }}><SelectField ariaLabel={`处理异常 ${item?.original_filename ?? exception.id}`} disabled={resolving || options.length === 0} emptyLabel="请选择" label="确认分类" options={options} sortOptions={false} value={categories.includes(value) ? value : ''} onChange={setValue} />{itemTypeCandidates.length > 0 ? <Checkbox ariaLabel="设为以后默认" checked={useDefault} className="workbench-checkbox" disabled={resolving || !canApplyAsDefault} size="compact" onCheckedChange={setApplyAsDefault}>设为以后默认</Checkbox> : null}{useDefault && itemTypeCandidates.length > 1 ? <SelectField ariaLabel="为以后默认选择开票项目" disabled={resolving} fieldClassName="workbench-item-type-select" label="开票项目" options={itemTypeCandidates.map((candidate) => ({ value: candidate.key, label: `${candidate.key}（当前默认：${candidate.default_category}）` }))} sortOptions={false} value={effectiveItemTypeKey} onChange={setItemTypeKey} /> : null}<Button disabled={resolving || !options.some((option) => option.value === value) || (useDefault && !effectiveItemTypeKey)} onClick={() => onResolve(exception, { category: value, ...defaultInput })}>{resolving ? '正在处理…' : '解决异常'}</Button></div> : null}<div className="workbench-exception__tools">{item && !isItinerary ? <IconButton disabled={resolving || deleting} icon={<ZoomIn aria-hidden="true" size={14} />} label={`放大预览：${item.original_filename}`} onClick={() => onPreview(item.id)} /> : null}<TextAction aria-label={deleting ? `正在删除未处理项：${item?.original_filename ?? '已删除项目'}` : `删除未处理项：${item?.original_filename ?? '已删除项目'}`} className="workbench-exception__delete" danger disabled={!item || resolving || deleting} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => item && onDelete(item)}>删除</TextAction></div></article>
}
