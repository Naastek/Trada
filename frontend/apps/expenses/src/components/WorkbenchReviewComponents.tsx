import { useDraggable, useDroppable } from '@dnd-kit/core'
import { Check, FolderInput, GripVertical, Inbox, Trash2, ZoomIn } from 'lucide-react'
import { useState, type KeyboardEvent as ReactKeyboardEvent, type RefObject, type ReactNode } from 'react'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { SelectField } from '@trada/ui/form'
import { FloatingPopover } from '@trada/ui/floating'
import type { BatchItem, Exception } from '../api/client'
import { formatAmount } from './workbenchPresentation'
import { categoryDropId, itemDragId, totalAmount, visibleItems } from './workbenchHelpers'

export function ReviewItemContent({ item, order, overlay = false, containerCategory }: { item: BatchItem; order: number; overlay?: boolean; containerCategory?: string }) {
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
  return <>
    <span className="workbench-item__number">{order}</span>
    <span className="workbench-item__main">
      <strong className="workbench-item__filename" title={item.original_filename}>{item.original_filename}</strong>
      {showImageLabel ? <span className="workbench-item__tag">图片票据</span> : null}
      {statusText ? <span className={pending || item.duplicate_warning ? 'workbench-status workbench-status--pending' : 'workbench-status'}>{statusText}</span> : null}
    </span>
    <span className="workbench-item__invoice-type" aria-hidden={!isSpecialVat || undefined}>
      {isSpecialVat ? <span className="workbench-invoice-type-badge">专票</span> : null}
    </span>
    <strong className="workbench-item__amount">{formatAmount(item.amount_cents)}</strong>
  </>
}

function ReviewItemCard({ item, containerCategory, moving, disabled, deleting, order, selected, checked, onDelete, onSelect, onToggle, onOpenCategoryMenu }: { item: BatchItem; containerCategory?: string; moving: boolean; disabled: boolean; deleting: boolean; order: number; selected: boolean; checked: boolean; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement, initialFocus?: boolean) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: itemDragId(item.id), data: { itemId: item.id }, disabled: moving || disabled || item.classification_status === 'deleting' })
  const className = ['workbench-item', item.invoice_type === '增值税专用发票' ? 'workbench-item--special-vat' : '', isDragging ? 'workbench-item--dragging' : '', moving ? 'workbench-item--moving' : '', item.requires_manual_review && !item.information_confirmed ? 'workbench-item--review-required' : '', selected ? 'workbench-item--selected' : '', checked ? 'workbench-item--checked' : '', item.duplicate_warning ? 'workbench-item--duplicate' : ''].filter(Boolean).join(' ')
  function openFromKeyboard(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    onOpenCategoryMenu(item, { x: bounds.left + 20, y: bounds.top + 28 }, event.currentTarget, true)
  }
  return <article ref={setNodeRef} aria-busy={moving || deleting || item.classification_status === 'deleting' || undefined} className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.workbench-item__select'); if (disabled || item.classification_status === 'deleting' || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}><div className="workbench-item__row"><Checkbox ariaLabel={`选择发票：${item.original_filename}`} checked={checked} className="workbench-item__check" disabled={disabled || item.classification_status === 'deleting'} size="compact" onCheckedChange={() => onToggle(item.id)} /><button aria-haspopup="menu" className="workbench-item__select" data-workbench-item-id={item.id} type="button" onClick={() => onSelect(item.id)} onKeyDown={openFromKeyboard}><ReviewItemContent containerCategory={containerCategory} item={item} order={order} /></button><TextAction aria-label={deleting ? `正在删除：${item.original_filename}` : `从当前批次删除：${item.original_filename}`} className="workbench-item__delete" danger disabled={deleting || (disabled && item.classification_status !== 'deleting')} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => onDelete(item)}>删除</TextAction><button className="workbench-item__handle" {...attributes} {...listeners} disabled={disabled || item.classification_status === 'deleting'} type="button" aria-label={moving ? `${item.original_filename} 正在保存分类` : `拖动 ${item.original_filename} 以调整分类`}><GripVertical aria-hidden="true" size={15} /></button></div>{item.note ? <p className="workbench-item__note">{item.note}</p> : null}</article>
}

export function DuplicateChoice({ item, disabled, onKeep }: { item: BatchItem; disabled: boolean; onKeep: () => void }) {
  return <button aria-label={`保留${item.original_filename}`} className="workbench-duplicate-choice" disabled={disabled} type="button" onClick={onKeep}><span><strong title={item.original_filename}>{item.original_filename}</strong><small>{item.classification_category ?? '待确认分类'}，{formatAmount(item.amount_cents)}</small></span><b><Check aria-hidden="true" size={14} />保留此张</b></button>
}

export function CategoryGroup({ category, title = category, groupDrop, dropDisabled = false, actions, items, allItems, movingIds, deletingItemId, selectedItemId, selectedItemIds, onDelete, onSelect, onToggle, onOpenCategoryMenu, disabled }: { category: string; title?: string; groupDrop?: string; dropDisabled?: boolean; actions?: ReactNode; items: BatchItem[]; allItems: BatchItem[]; movingIds: Set<string>; deletingItemId: string; selectedItemId: string | null; selectedItemIds: Set<string>; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement, initialFocus?: boolean) => void; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: groupDrop ? `${categoryDropId(category)}:${groupDrop}` : categoryDropId(category), data: { category, groupDrop }, disabled: disabled || dropDisabled })
  return <section ref={setNodeRef} aria-label={`${title} 分类`} className={isOver ? 'workbench-category workbench-category--over' : 'workbench-category'}><header><strong title={title}>{title}</strong><span>{items.length} 张，{formatAmount(totalAmount(items))}</span></header>{actions}<div className="workbench-category__items">{items.map((item) => <ReviewItemCard checked={selectedItemIds.has(item.id)} containerCategory={category} deleting={deletingItemId === item.id} disabled={disabled || Boolean(deletingItemId)} item={item} key={item.id} moving={movingIds.has(item.id)} onDelete={onDelete} onOpenCategoryMenu={onOpenCategoryMenu} onSelect={onSelect} onToggle={onToggle} order={visibleItems(allItems).findIndex((entry) => entry.id === item.id) + 1} selected={selectedItemId === item.id} />)}{items.length === 0 ? <span className="workbench-category__empty">拖到此处调整分类</span> : null}</div></section>
}

export function NewInvoiceGroupDrop({ category, disabled, onCreate, canCreate }: { category: string; disabled: boolean; onCreate: () => void; canCreate: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: `${categoryDropId(category)}:new-group`, data: { category, groupDrop: 'new' }, disabled })
  return <div ref={setNodeRef} className={`workbench-group-drop${isOver ? ' workbench-category--over' : ''}`}>
    <Button disabled={disabled || !canCreate} onClick={onCreate}>将已选发票新建为组</Button>
    <small>也可将同类发票拖到此处新建组</small>
  </div>
}

export function InboxCategoryTab({ active, count, amount, onSelect }: { active: boolean; count: number; amount: number; onSelect: () => void }) {
  const className = ['workbench-category-tab workbench-category-tab--inbox', count > 0 ? 'workbench-category-tab--inbox-pending' : '', count === 0 ? 'workbench-category-tab--empty' : '', active ? 'workbench-category-tab--active' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} type="button">
    <strong className="workbench-category-tab__label"><Inbox aria-hidden="true" size={13} /><span>inbox</span></strong>
    <span className="workbench-category-tab__count">{count}</span>
    <span className="workbench-category-tab__amount">{formatAmount(amount)}</span>
  </button>
}

export function AllCategoriesTab({ active, count, amount, onSelect }: { active: boolean; count: number; amount: number; onSelect: () => void }) {
  const className = ['workbench-category-tab workbench-category-tab--all', active ? 'workbench-category-tab--active' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} type="button">
    <strong className="workbench-category-tab__label">全部发票</strong>
    <span className="workbench-category-tab__count">{count}</span>
    <span className="workbench-category-tab__amount">{formatAmount(amount)}</span>
  </button>
}

export function CategoryFocusTab({ active, category, count, amount, disabled, onSelect }: { active: boolean; category: string; count: number; amount: number; disabled: boolean; onSelect: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `batch-category-tab:${category}`, data: { category }, disabled: disabled || active })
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

export function ExceptionResolver({ exception, item, categories, defaultCategories, checked, onDelete, onPreview, onResolve, onSelectItem, onToggle, onOpenCategoryMenu, deleting, resolving }: { exception: Exception; item: BatchItem | undefined; categories: string[]; defaultCategories: string[]; checked: boolean; onDelete: (item: BatchItem) => void; onPreview: (itemId: string) => void; onResolve: (exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) => void; onSelectItem: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLElement) => void; deleting: boolean; resolving: boolean }) {
  const isItinerary = item?.kind === 'itinerary'
  const options = categories.map((category) => ({ value: category, label: category }))
  const itemTypeCandidates = exception.item_type_candidates
  const [value, setValue] = useState('')
  const [applyAsDefault, setApplyAsDefault] = useState(false)
  const [itemTypeKey, setItemTypeKey] = useState(itemTypeCandidates[0]?.key ?? '')
  const canApplyAsDefault = !value || defaultCategories.includes(value)
  const useDefault = canApplyAsDefault && applyAsDefault
  const defaultInput = useDefault ? { applyAsDefault: true, itemTypeKey: itemTypeCandidates.length === 1 ? itemTypeCandidates[0]?.key : itemTypeKey } : { applyAsDefault: false }
  const isSpecialVat = item?.invoice_type === '增值税专用发票'
  const className = ['workbench-exception', isSpecialVat ? 'workbench-exception--special-vat' : '', isItinerary ? 'workbench-exception--itinerary' : 'workbench-exception--unrecognized', checked ? 'workbench-exception--checked' : ''].filter(Boolean).join(' ')
  return <article className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLButtonElement>('button.trada-checkbox.workbench-exception__check'); if (!item || isItinerary || resolving || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}>{!isItinerary && item ? <Checkbox ariaLabel={`选择发票：${item.original_filename}`} checked={checked} className="workbench-exception__check" disabled={resolving} size="compact" onCheckedChange={() => onToggle(item.id)} /> : null}<button aria-label={`查看发票：${item?.original_filename ?? '已删除项目'}`} className="workbench-exception__target" disabled={!item} type="button" onClick={() => item && onSelectItem(item.id)} /><div className="workbench-exception__summary"><strong>{item?.original_filename ?? '已删除项目'}</strong><div className="workbench-exception__meta"><span title={isItinerary ? undefined : exception.reason}>{isItinerary ? '历史行程单，不参与报销合并' : exception.reason}</span>{isSpecialVat ? <small className="workbench-invoice-type-badge">专票</small> : null}{exception.matched_keywords.length ? <small>命中：{exception.matched_keywords.join('、')}</small> : null}</div></div>{!isItinerary ? <div className="workbench-exception__actions" onClick={(event) => { if (event.target === event.currentTarget && item) onSelectItem(item.id) }}><SelectField ariaLabel={`处理异常 ${item?.original_filename ?? exception.id}`} disabled={resolving || options.length === 0} emptyLabel="请选择" label="确认分类" options={options} sortOptions={false} value={categories.includes(value) ? value : ''} onChange={setValue} />{itemTypeCandidates.length > 0 ? <Checkbox ariaLabel="设为以后默认" checked={useDefault} className="workbench-checkbox" disabled={resolving || !canApplyAsDefault} size="compact" onCheckedChange={setApplyAsDefault}>设为以后默认</Checkbox> : null}{useDefault && itemTypeCandidates.length > 1 ? <SelectField ariaLabel="为以后默认选择开票项目" disabled={resolving} fieldClassName="workbench-item-type-select" label="开票项目" options={itemTypeCandidates.map((candidate) => ({ value: candidate.key, label: `${candidate.key}（当前默认：${candidate.default_category}）` }))} sortOptions={false} value={itemTypeKey} onChange={setItemTypeKey} /> : null}<Button disabled={resolving || !options.some((option) => option.value === value) || (useDefault && !itemTypeKey)} onClick={() => onResolve(exception, { category: value, ...defaultInput })}>{resolving ? '正在处理…' : '解决异常'}</Button></div> : null}<div className="workbench-exception__tools">{item && !isItinerary ? <IconButton disabled={resolving || deleting} icon={<ZoomIn aria-hidden="true" size={14} />} label={`放大预览：${item.original_filename}`} onClick={() => onPreview(item.id)} /> : null}<TextAction aria-label={deleting ? `正在删除未处理项：${item?.original_filename ?? '已删除项目'}` : `删除未处理项：${item?.original_filename ?? '已删除项目'}`} className="workbench-exception__delete" danger disabled={!item || resolving || deleting} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => item && onDelete(item)}>删除</TextAction></div></article>
}
