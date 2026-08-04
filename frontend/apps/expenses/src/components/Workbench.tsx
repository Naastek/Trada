import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, closestCenter, useDraggable, useDroppable, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core'
import { AlertTriangle, ArrowDown, ArrowUp, Check, CheckCircle2, Copy, Download, FolderInput, GripVertical, Paperclip, RotateCw, Save, Send, Settings, Trash2, X, ZoomIn } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type SetStateAction, type UIEvent as ReactUIEvent } from 'react'
import { createPortal } from 'react-dom'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { FileInput, SelectField, TextAreaField } from '@trada/ui/form'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { batchAttachmentFileUrl, batchItemFileUrl, batchItemReadablePreviewUrl, createBatch, deleteBatch, deleteBatchAttachment, deleteBatchItem, downloadBatchExport, fetchBatch, fetchBatches, fetchFeishuStatus, fetchReceiptAccountSetting, isRuleWritePartialFailure, previewFeishuSubmission, recognizeMissingBatchItems, reclassifyItems, reorderItems, rerecognizeBatchItem, resolveException, saveReceiptAccountSetting, submitFeishuApproval, updateBatchItem, uploadBatchAttachments, uploadBatchItems, type BatchAttachment, type BatchItem, type BatchSummary, type Exception, type FeishuApprovalRecord, type FeishuConnection, type FeishuPreview } from '../api/client'
import { isRailwayInvoiceFilename } from '../railwayTicket'
import { SubmissionReviewModal } from './SubmissionReviewModal'
import { dispatchExpensesToast } from './toastEvents'
import { applyReclassificationResponse, persistBatchItemReclassification, type WorkbenchBatchPayload } from './workbenchMove'

type BatchPayload = WorkbenchBatchPayload
// Keep these in sync with the authoritative REVIEW_DIR and UNREADABLE_DIR exports in
// backend/apps/expenses/server/ruleEngine.ts. They can be persisted on exception
// items, but are never valid user-selectable expense categories.
const RESERVED_WORKBENCH_CATEGORY_NAMES = new Set(['待人工确认', '无法读取-待处理'])
function errorMessage(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }
function itemDragId(id: string) { return `batch-item:${id}` }
function categoryDropId(category: string) { return `batch-category:${category}` }
function ordered(items: BatchItem[]) { return [...items].sort((a, b) => a.sort_order - b.sort_order) }
function uploadTime(value: string) { return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value)) }
function groupByUpload(items: BatchItem[]) {
  const groups = new Map<number, BatchItem[]>()
  for (const item of items) {
    const sequence = item.upload_sequence ?? 1
    groups.set(sequence, [...(groups.get(sequence) ?? []), item])
  }
  return [...groups.entries()].sort(([left], [right]) => left - right).map(([sequence, groupItems]) => ({ sequence, items: groupItems }))
}
function visibleItems(items: BatchItem[]) { return ordered(items).filter((item) => item.kind === 'invoice') }
function exportOrder(items: BatchItem[]) { return visibleItems(items).map((item) => item.id) }
function withSortOrder(items: BatchItem[], order: string[]) { const rank = new Map(order.map((id, index) => [id, index])); return items.map((item) => rank.has(item.id) ? { ...item, sort_order: rank.get(item.id)! } : item) }
function mergeById<T extends { id: string }>(current: T[], additions: T[]) { const added = new Map(additions.map((entry) => [entry.id, entry])); return [...current.map((entry) => added.get(entry.id) ?? entry), ...additions.filter((entry) => !current.some((currentEntry) => currentEntry.id === entry.id))] }
function isSelectableCategory(category: string) { return !RESERVED_WORKBENCH_CATEGORY_NAMES.has(category) }
function usesReadablePdfPreview(item: BatchItem) { return item.media_type === 'application/pdf' }
function isUnrecognizedInvoice(item: BatchItem) { return item.kind === 'invoice' && item.classification_status === 'exception' }
function isLikelyItineraryFile(file: File) { return /(?:行程单|行程报销单|itinerary)/iu.test(file.name) }
function fileIdentity(file: File) { return `${file.name}\u0000${file.size}\u0000${file.lastModified}` }
function mergeFiles(current: File[], additions: File[]) {
  const seen = new Set(current.map(fileIdentity))
  return [...current, ...additions.filter((file) => !seen.has(fileIdentity(file)))]
}
function buildDuplicateGroups(items: BatchItem[]) {
  const byId = new Map(items.map((item) => [item.id, item]))
  const parent = new Map<string, string>()
  const find = (id: string): string => { const next = parent.get(id) ?? id; if (next === id) return id; const root = find(next); parent.set(id, root); return root }
  const union = (left: string, right: string) => { const leftRoot = find(left); const rightRoot = find(right); if (leftRoot !== rightRoot) parent.set(rightRoot, leftRoot) }
  for (const item of items) {
    const originalId = item.duplicate_warning?.duplicate_of_item_id
    if (!originalId || !byId.has(originalId)) continue
    parent.set(item.id, parent.get(item.id) ?? item.id)
    parent.set(originalId, parent.get(originalId) ?? originalId)
    union(originalId, item.id)
  }
  const grouped = new Map<string, { members: Map<string, BatchItem>; reasons: Set<string> }>()
  for (const item of items) {
    const originalId = item.duplicate_warning?.duplicate_of_item_id
    const original = originalId ? byId.get(originalId) : undefined
    if (!original) continue
    const root = find(item.id)
    const group = grouped.get(root) ?? { members: new Map<string, BatchItem>(), reasons: new Set<string>() }
    group.members.set(original.id, original); group.members.set(item.id, item); group.reasons.add(item.duplicate_warning!.reason)
    grouped.set(root, group)
  }
  return [...grouped.entries()].map(([id, group]) => ({ id, members: ordered([...group.members.values()]), reasons: [...group.reasons] }))
}
function automaticDuplicateKeeper(items: BatchItem[]) {
  return [...items].sort((left, right) => left.sort_order - right.sort_order || left.created_at.localeCompare(right.created_at) || left.id.localeCompare(right.id))[0]!
}
const EMPTY_ITEMS: BatchItem[] = []
const EMPTY_CATEGORY_FOCUS_KEY = '\u0000other-categories'
const noop = () => {}
const noRefresh = async () => {}
function batchLabel(batch: Pick<BatchSummary, 'id' | 'title'>) { return batch.title.trim() || `未命名批次（${batch.id.slice(0, 8)}）` }
function batchTimes(batch: BatchSummary) { return `创建 ${formatBatchTime(batch.created_at)}，更新 ${formatBatchTime(batch.updated_at)}` }
function fileCountSummary(invoiceCount: number, attachmentCount = 0) { return attachmentCount ? `${invoiceCount} 张发票 · ${attachmentCount} 个其他附件` : `${invoiceCount} 张发票` }
function batchFileSummary(batch: BatchSummary) { return fileCountSummary(batch.item_count, batch.attachment_count) }
function formatBatchTime(value: string) { const date = new Date(value); return Number.isNaN(date.getTime()) ? value || '-' : new Intl.DateTimeFormat('zh-CN', { dateStyle: 'short', timeStyle: 'short', hour12: false }).format(date) }
function defaultBatchTitle(date = new Date()) { const pad = (value: number) => String(value).padStart(2, '0'); return `报销批次 ${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}` }
function formatAmount(cents?: number | null) { return cents == null ? '待补充' : new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY' }).format(cents / 100) }
function totalAmount(items: BatchItem[]) { return visibleItems(items).reduce((total, item) => total + (item.amount_cents ?? 0), 0) }
function feishuSubmissionMessage(result: { instanceCode: string; duplicate: boolean; localAuditPending: boolean }) {
  if (result.localAuditPending) return '飞书审批已提交，工作台已清空；内部记录正在自动补齐，请稍后到“审批进展”查看。'
  return result.duplicate ? '该笔报销已提交飞书，工作台已清空。可在“审批进展”查看状态。' : '已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。'
}
function reimbursementCopyText(userName: string, items: BatchItem[], categoryOrder: string[]) {
  const invoices = visibleItems(items)
  const categoryNames = [...new Set([...categoryOrder, ...invoices.map((item) => item.classification_category).filter((value): value is string => Boolean(value))])]
  const categoryLines = categoryNames.flatMap((category) => {
    const categoryItems = invoices.filter((item) => item.classification_category === category)
    return categoryItems.length ? [`${category}：${formatAmount(totalAmount(categoryItems))}，共 ${categoryItems.length} 张发票`] : []
  })
  return [`报销人：${userName.trim() || '当前用户'}`, `报销总金额：${formatAmount(totalAmount(invoices))}`, `发票总数：共 ${invoices.length} 张发票`, '', '分类明细：', ...categoryLines].join('\n')
}
type DetailDraft = { category: string; amount: string; invoiceType: '普通发票' | '增值税专用发票'; taxAmount: string; note: string }
const EMPTY_DETAIL_DRAFT: DetailDraft = { category: '', amount: '', invoiceType: '普通发票', taxAmount: '', note: '' }
function detailDraftFor(item: BatchItem): DetailDraft {
  return { category: item.classification_status === 'exception' ? '' : item.classification_category ?? '', amount: item.amount_cents == null ? '' : (item.amount_cents / 100).toFixed(2), invoiceType: item.invoice_type ?? '普通发票', taxAmount: item.tax_amount_cents == null ? '' : (item.tax_amount_cents / 100).toFixed(2), note: item.note || '' }
}
function sameDetailDraft(left: DetailDraft, right: DetailDraft) {
  return left.category === right.category && left.amount === right.amount && left.invoiceType === right.invoiceType && left.taxAmount === right.taxAmount && left.note === right.note
}

function ReviewItemContent({ item, order, overlay = false }: { item: BatchItem; order: number; overlay?: boolean }) {
  const needsReview = item.requires_manual_review && !item.information_confirmed
  const pending = item.classification_status === 'exception' || item.classification_status === 'deleting' || needsReview
  const recognizedItemTypes = item.matched_item_type_keys?.join('、') || item.classification_category || '已分类'
  return <><span className="workbench-item__number">{order}</span><span className="workbench-item__name"><strong title={item.original_filename}>{item.original_filename}</strong><small>{item.recognition_method === 'pdf_text' ? '电子 PDF 自动识别' : '图片票据'}</small></span><strong className="workbench-item__amount">{formatAmount(item.amount_cents)}</strong><span className={pending || item.duplicate_warning ? 'workbench-status workbench-status--pending' : 'workbench-status'}>{item.classification_status === 'deleting' ? '删除待重试' : item.classification_status === 'exception' ? '待确认分类' : needsReview ? '图片待人工核对' : item.duplicate_warning ? '重复票据预警' : overlay ? '移动分类' : recognizedItemTypes}</span></>
}

function ReviewItemCard({ item, moving, disabled, deleting, order, selected, checked, onDelete, onSelect, onToggle, onOpenCategoryMenu }: { item: BatchItem; moving: boolean; disabled: boolean; deleting: boolean; order: number; selected: boolean; checked: boolean; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: itemDragId(item.id), data: { itemId: item.id }, disabled: moving || disabled || item.classification_status === 'deleting' })
  const className = ['workbench-item', isDragging ? 'workbench-item--dragging' : '', moving ? 'workbench-item--moving' : '', item.requires_manual_review && !item.information_confirmed ? 'workbench-item--review-required' : '', selected ? 'workbench-item--selected' : '', checked ? 'workbench-item--checked' : '', item.duplicate_warning ? 'workbench-item--duplicate' : ''].filter(Boolean).join(' ')
  function openFromKeyboard(event: ReactKeyboardEvent<HTMLButtonElement>) {
    if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
    event.preventDefault()
    const bounds = event.currentTarget.getBoundingClientRect()
    onOpenCategoryMenu(item, { x: bounds.left + 20, y: bounds.top + 28 }, event.currentTarget)
  }
  return <article ref={setNodeRef} aria-busy={moving || deleting || item.classification_status === 'deleting' || undefined} className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLButtonElement>('.workbench-item__select'); if (disabled || item.classification_status === 'deleting' || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}><label className="workbench-item__check"><input aria-label={`选择发票：${item.original_filename}`} checked={checked} disabled={disabled || item.classification_status === 'deleting'} type="checkbox" onChange={() => onToggle(item.id)} /></label><button aria-haspopup="menu" className="workbench-item__select" data-workbench-item-id={item.id} type="button" onClick={() => onSelect(item.id)} onKeyDown={openFromKeyboard}><ReviewItemContent item={item} order={order} /></button><button className="workbench-item__handle" {...attributes} {...listeners} disabled={disabled || item.classification_status === 'deleting'} type="button" aria-label={moving ? `${item.original_filename} 正在保存分类` : `拖动 ${item.original_filename} 以调整分类`}><GripVertical aria-hidden="true" size={15} /></button><IconButton className="workbench-item__delete" disabled={deleting || (disabled && item.classification_status !== 'deleting')} icon={<Trash2 aria-hidden="true" size={14} />} label={deleting ? `正在删除：${item.original_filename}` : `从分类审核删除：${item.original_filename}`} onClick={() => onDelete(item)} />{item.note ? <p className="workbench-item__note">{item.note}</p> : null}</article>
}

function DuplicateChoice({ item, disabled, onKeep }: { item: BatchItem; disabled: boolean; onKeep: () => void }) {
  return <button aria-label={`保留${item.original_filename}`} className="workbench-duplicate-choice" disabled={disabled} type="button" onClick={onKeep}><span><strong title={item.original_filename}>{item.original_filename}</strong><small>{item.classification_category ?? '待确认分类'} · {formatAmount(item.amount_cents)}</small></span><b><Check aria-hidden="true" size={14} />保留此张</b></button>
}

function CategoryGroup({ category, items, allItems, movingIds, deletingItemId, selectedItemId, selectedItemIds, onDelete, onSelect, onToggle, onOpenCategoryMenu, disabled }: { category: string; items: BatchItem[]; allItems: BatchItem[]; movingIds: Set<string>; deletingItemId: string; selectedItemId: string | null; selectedItemIds: Set<string>; onDelete: (item: BatchItem) => void; onSelect: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement) => void; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: categoryDropId(category), data: { category }, disabled })
  return <section ref={setNodeRef} aria-label={`${category} 分类`} className={isOver ? 'workbench-category workbench-category--over' : 'workbench-category'}><header><strong title={category}>{category}</strong><span>{items.length} 张 · {formatAmount(totalAmount(items))}</span></header><div className="workbench-category__items">{items.map((item) => <ReviewItemCard checked={selectedItemIds.has(item.id)} deleting={deletingItemId === item.id} disabled={disabled || Boolean(deletingItemId)} item={item} key={item.id} moving={movingIds.has(item.id)} onDelete={onDelete} onOpenCategoryMenu={onOpenCategoryMenu} onSelect={onSelect} onToggle={onToggle} order={visibleItems(allItems).findIndex((entry) => entry.id === item.id) + 1} selected={selectedItemId === item.id} />)}{items.length === 0 ? <span className="workbench-category__empty">拖到此处调整分类</span> : null}</div></section>
}

function CategoryDropChip({ category, disabled }: { category: string; disabled: boolean }) {
  const { setNodeRef, isOver } = useDroppable({ id: categoryDropId(category), data: { category }, disabled })
  return <span ref={setNodeRef} className={isOver ? 'workbench-category-chip workbench-category-chip--over' : 'workbench-category-chip'}>{category}</span>
}

function CategoryFocusTab({ active, category, count, amount, disabled, onSelect }: { active: boolean; category: string; count: number; amount: number; disabled: boolean; onSelect: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: `batch-category-tab:${category}`, data: { category }, disabled: disabled || active })
  const className = ['workbench-category-tab', active ? 'workbench-category-tab--active' : '', isOver ? 'workbench-category-tab--over' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} ref={setNodeRef} type="button"><strong title={category}>{category}</strong><small>{count} 张 · {formatAmount(amount)}</small></button>
}

function EmptyCategoriesFocusTab({ active, count, disabled, onSelect }: { active: boolean; count: number; disabled: boolean; onSelect: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: 'batch-category-tab:other-categories', data: { showEmptyCategories: true }, disabled: disabled || active })
  const className = ['workbench-category-tab', 'workbench-category-tab--empty', active ? 'workbench-category-tab--active' : '', isOver ? 'workbench-category-tab--over' : ''].filter(Boolean).join(' ')
  return <button aria-pressed={active} className={className} onClick={onSelect} ref={setNodeRef} type="button"><strong>其他类别</strong><small>{count} 个空类别</small></button>
}

function CategoryContextMenu({ items, categories, point, moving, deleting, onSelect, onDelete, onClose }: { items: BatchItem[]; categories: string[]; point: { x: number; y: number }; moving: boolean; deleting: boolean; onSelect: (category: string) => void; onDelete: () => void; onClose: (restoreFocus?: boolean) => void }) {
  const menuRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: point.x, top: point.y })
  useLayoutEffect(() => {
    const bounds = menuRef.current?.getBoundingClientRect()
    if (!bounds) return
    setPosition({ left: Math.max(8, Math.min(point.x, window.innerWidth - bounds.width - 8)), top: Math.max(8, Math.min(point.y, window.innerHeight - bounds.height - 8)) })
  }, [point])
  useEffect(() => {
    menuRef.current?.querySelector<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)')?.focus()
    function closeOnPointer(event: PointerEvent) { if (!menuRef.current?.contains(event.target as Node)) onClose() }
    function closeWithoutFocus() { onClose() }
    window.addEventListener('pointerdown', closeOnPointer)
    window.addEventListener('resize', closeWithoutFocus)
    window.addEventListener('scroll', closeWithoutFocus, true)
    return () => { window.removeEventListener('pointerdown', closeOnPointer); window.removeEventListener('resize', closeWithoutFocus); window.removeEventListener('scroll', closeWithoutFocus, true) }
  }, [onClose])
  function onMenuKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') { event.preventDefault(); onClose(true); return }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    const options = [...(menuRef.current?.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]:not(:disabled), [role="menuitem"]:not(:disabled)') ?? [])]
    if (!options.length) return
    event.preventDefault()
    const currentIndex = options.indexOf(document.activeElement as HTMLButtonElement)
    const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? options.length - 1 : event.key === 'ArrowDown' ? (currentIndex + 1 + options.length) % options.length : (currentIndex - 1 + options.length) % options.length
    options[nextIndex]?.focus()
  }
  const label = items.length === 1 ? `操作发票“${items[0]!.original_filename}”` : `操作已选 ${items.length} 张发票`
  return createPortal(<div aria-label={label} className="workbench-context-menu" onKeyDown={onMenuKeyDown} ref={menuRef} role="menu" style={position}><header><FolderInput aria-hidden="true" size={15} /><span><strong>{items.length === 1 ? '发票操作' : `批量操作（${items.length} 张）`}</strong><small>{items.length === 1 ? items[0]!.original_filename : '对待处理、自动分类和已分类发票同时生效'}</small></span></header><div>{categories.map((category) => { const current = items.every((item) => category === item.classification_category); return <button aria-checked={current} disabled={moving || deleting || current} key={category} role="menuitemradio" type="button" onClick={() => onSelect(category)}><span>{category}</span>{current ? <><Check aria-hidden="true" size={14} /><small>当前</small></> : null}</button> })}<button className="workbench-context-menu__delete" disabled={moving || deleting} role="menuitem" type="button" onClick={onDelete}><span>删除所选项目</span><Trash2 aria-hidden="true" size={14} /></button></div><footer>右键已选中的任意发票，可批量归类或删除整组选中项</footer></div>, document.body)
}

function ExceptionResolver({ exception, item, categories, checked, onDelete, onResolve, onSelectItem, onToggle, onOpenCategoryMenu, deleting, resolving }: { exception: Exception; item: BatchItem | undefined; categories: string[]; checked: boolean; onDelete: (item: BatchItem) => void; onResolve: (exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) => void; onSelectItem: (itemId: string) => void; onToggle: (itemId: string) => void; onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLInputElement) => void; deleting: boolean; resolving: boolean }) {
  const isItinerary = item?.kind === 'itinerary'
  const options = [...new Set([...exception.candidates, ...categories].filter(isSelectableCategory))].map((category) => ({ value: category, label: category }))
  const itemTypeCandidates = exception.item_type_candidates
  const [value, setValue] = useState('')
  const [applyAsDefault, setApplyAsDefault] = useState(false)
  const [itemTypeKey, setItemTypeKey] = useState(itemTypeCandidates[0]?.key ?? '')
  const defaultInput = applyAsDefault ? { applyAsDefault: true, itemTypeKey: itemTypeCandidates.length === 1 ? itemTypeCandidates[0]?.key : itemTypeKey } : { applyAsDefault: false }
  const className = ['workbench-exception', isItinerary ? 'workbench-exception--itinerary' : 'workbench-exception--unrecognized', checked ? 'workbench-exception--checked' : ''].filter(Boolean).join(' ')
  return <article className={className} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLInputElement>('.workbench-exception__check input'); if (!item || isItinerary || resolving || !trigger) return; event.preventDefault(); onOpenCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}>{!isItinerary && item ? <label className="workbench-exception__check"><input aria-label={`选择发票：${item.original_filename}`} checked={checked} disabled={resolving} type="checkbox" onChange={() => onToggle(item.id)} /></label> : null}<button aria-label={`查看发票：${item?.original_filename ?? '已删除项目'}`} className="workbench-exception__target" disabled={!item} type="button" onClick={() => item && onSelectItem(item.id)} /><div className="workbench-exception__summary"><strong>{item?.original_filename ?? '已删除项目'}</strong><div className="workbench-exception__meta"><span title={isItinerary ? undefined : exception.reason}>{isItinerary ? '历史行程单，不参与报销合并' : exception.reason}</span>{exception.matched_keywords.length ? <small>命中：{exception.matched_keywords.join('、')}</small> : null}</div></div>{!isItinerary ? <div className="workbench-exception__actions" onClick={(event) => { if (event.target === event.currentTarget && item) onSelectItem(item.id) }}><SelectField ariaLabel={`处理异常 ${item?.original_filename ?? exception.id}`} disabled={resolving || options.length === 0} emptyLabel="请选择" label="确认分类" options={options} sortOptions={false} value={value} onChange={setValue} />{itemTypeCandidates.length > 0 ? <label className="workbench-checkbox"><input checked={applyAsDefault} disabled={resolving} type="checkbox" onChange={(event) => setApplyAsDefault(event.target.checked)} />设为以后默认</label> : null}{applyAsDefault && itemTypeCandidates.length > 1 ? <SelectField ariaLabel="为以后默认选择开票项目" disabled={resolving} fieldClassName="workbench-item-type-select" label="开票项目" options={itemTypeCandidates.map((candidate) => ({ value: candidate.key, label: `${candidate.key}（当前默认：${candidate.default_category}）` }))} sortOptions={false} value={itemTypeKey} onChange={setItemTypeKey} /> : null}<Button disabled={resolving || !value || (applyAsDefault && !itemTypeKey)} onClick={() => onResolve(exception, { category: value, ...defaultInput })}>{resolving ? '正在处理…' : '解决异常'}</Button></div> : null}<IconButton className="workbench-exception__delete" disabled={!item || resolving || deleting} icon={<Trash2 aria-hidden="true" size={14} />} label={deleting ? `正在删除未处理项：${item?.original_filename ?? '已删除项目'}` : `删除未处理项：${item?.original_filename ?? '已删除项目'}`} onClick={() => item && onDelete(item)} /></article>
}

export function Workbench({ categories, currentUserName = '', activeBatchId = null, readOnlyApproval = null, onActiveBatchChange = noop, onCloseReadOnly = noop, onDirtyChange, onRefresh = noRefresh }: { categories: string[]; currentUserName?: string; activeBatchId?: string | null; readOnlyApproval?: FeishuApprovalRecord | null; onActiveBatchChange?: (batchId: string | null) => void; onCloseReadOnly?: () => void; onDirtyChange?: (dirty: boolean) => void; onRefresh?: () => Promise<void> }) {
  const [data, setData] = useState<BatchPayload | null>(null)
  const [batches, setBatches] = useState<BatchSummary[]>([])
  const [batchesLoading, setBatchesLoading] = useState(true)
  const [batchesError, setBatchesError] = useState('')
  const [batchesLoaded, setBatchesLoaded] = useState(false)
  const queueRef = useRef<HTMLElement>(null)
  const reviewRef = useRef<HTMLElement>(null)
  const detailRef = useRef<HTMLElement>(null)
  const reviewScrollTopRef = useRef(0)
  const [files, setFiles] = useState<File[]>([])
  const [itineraryFiles, setItineraryFiles] = useState<File[]>([])
  const [uploadCategory, setUploadCategory] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadingItineraries, setUploadingItineraries] = useState(false)
  const [deletingAttachmentId, setDeletingAttachmentId] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [movingIds, setMovingIds] = useState<Set<string>>(new Set())
  const movingIdsRef = useRef(new Set<string>())
  const [activeDragItemId, setActiveDragItemId] = useState<string | null>(null)
  const [categoryMenu, setCategoryMenu] = useState<{ itemId: string; point: { x: number; y: number } } | null>(null)
  const categoryMenuTriggerRef = useRef<{ itemId: string; element: HTMLElement } | null>(null)
  const [resolvingId, setResolvingId] = useState('')
  const [reordering, setReordering] = useState(false)
  const [downloading, setDownloading] = useState<'both' | null>(null)
  const [copying, setCopying] = useState(false)
  const [feishuPreview, setFeishuPreview] = useState<FeishuPreview | null>(null)
  const [feishuConnections, setFeishuConnections] = useState<FeishuConnection[]>([])
  const [feishuConnectionId, setFeishuConnectionId] = useState('')
  const [feishuPreviewLoading, setFeishuPreviewLoading] = useState(false)
  const [feishuCompanyOptionId, setFeishuCompanyOptionId] = useState('')
  const [feishuConnectSelections, setFeishuConnectSelections] = useState<Record<string, string>>({})
  const [feishuNativeAccountInstanceCode, setFeishuNativeAccountInstanceCode] = useState('')
  const [feishuWorkflowValues, setFeishuWorkflowValues] = useState<Record<string, string>>({})
  const [feishuSubmitError, setFeishuSubmitError] = useState('')
  const [feishuSubmitting, setFeishuSubmitting] = useState(false)
  const [receiptAccountOpen, setReceiptAccountOpen] = useState(false)
  const [receiptAccountValue, setReceiptAccountValue] = useState('')
  const [receiptAccountLoading, setReceiptAccountLoading] = useState(false)
  const [receiptAccountSaving, setReceiptAccountSaving] = useState(false)
  const [receiptAccountError, setReceiptAccountError] = useState('')
  const [batchAuthoritative, setBatchAuthoritative] = useState(false)
  const [authoritativeFetchFailed, setAuthoritativeFetchFailed] = useState(false)
  const [deletingBatchId, setDeletingBatchId] = useState('')
  const [deletingItemId, setDeletingItemId] = useState('')
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set())
  const [focusedCategoryName, setFocusedCategoryName] = useState('')
  const emptyCategoryFocusExplicitRef = useRef(false)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewFailedIds, setPreviewFailedIds] = useState<Set<string>>(new Set())
  const [previewRetryTokens, setPreviewRetryTokens] = useState<Record<string, number>>({})
  const [detailDraft, setDetailDraft] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [detailBaseline, setDetailBaseline] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [savingDetail, setSavingDetail] = useState(false)
  const refreshSequence = useRef(0)
  const batchUploadInFlightRef = useRef(false)
  const feishuPreviewRequestSequence = useRef(0)
  const feishuConnectionIdRef = useRef('')
  const requestedBatchId = readOnlyApproval?.batchId ?? activeBatchId
  const activeBatchIdRef = useRef(requestedBatchId)
  const [targetBatchId, setTargetBatchId] = useState(requestedBatchId)
  const [hasPresentedWorkbench, setHasPresentedWorkbench] = useState(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor))
  const items = data ? data.items : EMPTY_ITEMS
  const attachments = data?.attachments ?? []
  const openExceptions = useMemo(() => data?.exceptions.filter((exception) => exception.status === 'open') ?? [], [data])
  const duplicateGroups = useMemo(() => buildDuplicateGroups(items), [items])
  const duplicateMemberIds = useMemo(() => new Set(duplicateGroups.flatMap((group) => group.members.map((item) => item.id))), [duplicateGroups])
  const standaloneOpenExceptions = useMemo(() => openExceptions.filter((exception) => !duplicateMemberIds.has(exception.batch_item_id)), [duplicateMemberIds, openExceptions])
  const reviewItems = useMemo(() => visibleItems(items), [items])
  const pendingItems = reviewItems.filter((item) => item.classification_status === 'exception')
  const categoryNames = useMemo(() => {
    const itemCategories = reviewItems.filter((item) => item.classification_status !== 'exception').map((item) => item.classification_category).filter((value): value is string => value !== null && isSelectableCategory(value))
    return [...new Set([...categories.filter(isSelectableCategory), ...itemCategories])]
  }, [categories, reviewItems])
  const occupiedCategoryNames = useMemo(() => categoryNames.filter((category) => reviewItems.some((item) => item.classification_status !== 'exception' && item.classification_category === category)), [categoryNames, reviewItems])
  const emptyCategoryNames = useMemo(() => categoryNames.filter((category) => !occupiedCategoryNames.includes(category)), [categoryNames, occupiedCategoryNames])
  const focusedCategory = occupiedCategoryNames.includes(focusedCategoryName) ? focusedCategoryName : occupiedCategoryNames[0] ?? ''
  const showingEmptyCategories = focusedCategoryName === EMPTY_CATEGORY_FOCUS_KEY && emptyCategoryNames.length > 0
  const exportItems = useMemo(() => visibleItems(items), [items])
  const uploadGroups = useMemo(() => groupByUpload(exportItems), [exportItems])
  const unconfirmedItems = exportItems.filter((item) => item.requires_manual_review && !item.information_confirmed)
  const missingAmountItems = exportItems.filter((item) => item.amount_cents == null)
  const selectedItem = selectedItemId ? exportItems.find((item) => item.id === selectedItemId) ?? null : null
  const selectedPreviewFailed = Boolean(selectedItem && previewFailedIds.has(selectedItem.id))
  const selectedPreviewRetryToken = selectedItem ? previewRetryTokens[selectedItem.id] ?? 0 : 0
  const selectedPreviewUrl = selectedItem && data
    ? usesReadablePdfPreview(selectedItem)
      ? `${batchItemReadablePreviewUrl(data.batch.id, selectedItem.id)}${selectedPreviewRetryToken ? `?retry=${selectedPreviewRetryToken}` : ''}`
      : batchItemFileUrl(data.batch.id, selectedItem.id)
    : ''
  const activeDragItem = activeDragItemId ? items.find((item) => item.id === activeDragItemId) ?? null : null
  const categoryMenuItem = categoryMenu ? items.find((item) => item.id === categoryMenu.itemId) ?? null : null
  const categoryMenuItems = categoryMenuItem ? reviewItems.filter((item) => item.kind === 'invoice' && (selectedItemIds.has(categoryMenuItem.id) ? selectedItemIds.has(item.id) : item.id === categoryMenuItem.id)) : []
  const hasPersistedDeletion = items.some((item) => item.classification_status === 'deleting')
  const movingCurrentBatch = items.some((item) => movingIds.has(item.id))
  const itineraryMutationPending = itineraryFiles.length > 0 || uploadingItineraries || Boolean(deletingAttachmentId)
  const batchMutationsBlocked = Boolean(data) && (Boolean(readOnlyApproval) || !batchAuthoritative || loading || uploading || uploadingItineraries || hasPersistedDeletion || downloading !== null || movingCurrentBatch || Boolean(deletingItemId) || Boolean(deletingAttachmentId))
  const selectedItemDeleting = selectedItem?.classification_status === 'deleting'
  const detailDirty = Boolean(selectedItem && !sameDetailDraft(detailDraft, detailBaseline))
  const exportBlocked = batchMutationsBlocked || detailDirty || files.length > 0 || itineraryMutationPending || uploading || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || pendingItems.length > 0 || openExceptions.length > 0 || duplicateGroups.length > 0 || unconfirmedItems.length > 0 || missingAmountItems.length > 0 || downloading !== null || exportItems.length === 0

  function focusCategory(category: string) { emptyCategoryFocusExplicitRef.current = false; setFocusedCategoryName(category) }
  function focusEmptyCategories() { emptyCategoryFocusExplicitRef.current = true; setFocusedCategoryName(EMPTY_CATEGORY_FOCUS_KEY) }
  function setItems(update: SetStateAction<BatchItem[]>) { setData((current) => current ? { ...current, items: typeof update === 'function' ? update(current.items) : update } : current) }
  function clearFiles() { setFiles([]); setUploadCategory('') }
  function clearItineraryFiles() { setItineraryFiles([]) }
  function selectReimbursementFiles(selectedFiles: File[]) {
    const selectedItineraries = selectedFiles.filter(isLikelyItineraryFile)
    setFiles(selectedFiles.filter((file) => !isLikelyItineraryFile(file)))
    if (selectedItineraries.length) {
      setItineraryFiles((current) => mergeFiles(current, selectedItineraries))
      dispatchExpensesToast(`已将 ${selectedItineraries.length} 个行程单移到独立附件区，请单独上传。`, 'info')
    }
  }
  useEffect(() => {
    if (selectedItemId && !selectedItem) setSelectedItemId(null)
  }, [selectedItem, selectedItemId])
  useEffect(() => {
    if (focusedCategoryName === EMPTY_CATEGORY_FOCUS_KEY) {
      if (!emptyCategoryNames.length) setFocusedCategoryName(occupiedCategoryNames[0] ?? '')
      else if (!emptyCategoryFocusExplicitRef.current && occupiedCategoryNames.length) setFocusedCategoryName(occupiedCategoryNames[0]!)
      return
    }
    if (!occupiedCategoryNames.includes(focusedCategoryName)) setFocusedCategoryName(occupiedCategoryNames[0] ?? (emptyCategoryNames.length ? EMPTY_CATEGORY_FOCUS_KEY : ''))
  }, [emptyCategoryNames.length, focusedCategoryName, occupiedCategoryNames])
  useEffect(() => { feishuConnectionIdRef.current = feishuConnectionId }, [feishuConnectionId])
  useEffect(() => {
    const available = new Set(reviewItems.filter((item) => item.kind === 'invoice' && item.classification_status !== 'deleting').map((item) => item.id))
    setSelectedItemIds((current) => new Set([...current].filter((id) => available.has(id))))
  }, [reviewItems])
  useEffect(() => {
    if (!selectedItemId) return
    const frame = requestAnimationFrame(() => {
      const trigger = [...document.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')].find((button) => button.dataset.workbenchItemId === selectedItemId)
      trigger?.closest<HTMLElement>('.workbench-item')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [selectedItemId])
  useEffect(() => {
    if (!batchAuthoritative || selectedItemId || detailDirty) return
    const first = exportItems.find((item) => item.requires_manual_review && !item.information_confirmed)
    if (!first) return
    const draft = detailDraftFor(first)
    setSelectedItemId(first.id)
    setDetailDraft(draft)
    setDetailBaseline(draft)
  }, [batchAuthoritative, detailDirty, exportItems, selectedItemId])
  useEffect(() => {
    onDirtyChange?.(detailDirty)
  }, [detailDirty, onDirtyChange])
  function discardDirtyDetailBefore(action: () => void) {
    if (!detailDirty) {
      action()
      return
    }
    void confirm({
      title: '放弃未保存的发票信息？',
      message: '当前发票的报销类目、金额或备注还有未保存修改。',
      confirmLabel: '放弃并继续',
    }).then((confirmed) => {
      if (confirmed) action()
    })
  }
  function discardPendingItinerariesBefore(action: () => void) {
    if (uploadingItineraries || deletingAttachmentId) return
    if (!itineraryFiles.length) { action(); return }
    void confirm({ title: '放弃未上传的附件？', message: `当前有 ${itineraryFiles.length} 个其他附件尚未上传。`, impact: ['继续切换会清空这些未上传文件，它们不会随飞书审批提交。'], confirmLabel: '放弃并继续' }).then((confirmed) => {
      if (!confirmed) return
      clearItineraryFiles()
      action()
    })
  }
  function requestDetailSelection(itemId: string | null, afterSelect?: () => void) {
    const completeSelection = () => {
      setSelectedItemId(itemId)
      const item = itemId ? items.find((candidate) => candidate.id === itemId) : null
      if (item?.classification_status !== 'exception' && item?.classification_category && isSelectableCategory(item.classification_category)) focusCategory(item.classification_category)
      const nextDraft = item ? detailDraftFor(item) : EMPTY_DETAIL_DRAFT
      setDetailDraft(nextDraft)
      setDetailBaseline(nextDraft)
      if (!itemId) setPreviewOpen(false)
      afterSelect?.()
    }
    if (itemId === selectedItemId) {
      completeSelection()
      return
    }
    discardDirtyDetailBefore(completeSelection)
  }
  function syncSidePanelsWithReview(event: ReactUIEvent<HTMLElement>) {
    const nextScrollTop = event.currentTarget.scrollTop
    const delta = nextScrollTop - reviewScrollTopRef.current
    reviewScrollTopRef.current = nextScrollTop
    if (!delta) return
    for (const panel of [queueRef.current, detailRef.current]) {
      if (panel) panel.scrollTop += delta
    }
  }
  const loadBatches = useCallback(async () => {
    setBatchesLoading(true); setBatchesError('')
    try { setBatches([...(await fetchBatches()).batches].sort((left, right) => right.updated_at.localeCompare(left.updated_at) || right.id.localeCompare(left.id))) }
    catch (cause) { setBatches([]); setBatchesError(errorMessage(cause, '已有批次加载失败')) }
    finally { setBatchesLoading(false); setBatchesLoaded(true) }
  }, [])
  const refreshBatch = useCallback(async (batchId: string) => {
    const sequence = ++refreshSequence.current
    setLoading(true); setAuthoritativeFetchFailed(false); setError('')
    try {
      let latest = await fetchBatch(batchId)
      if (latest.items.some((item) => item.media_type === 'application/pdf' && item.recognition_method === 'none')) latest = await recognizeMissingBatchItems(batchId)
      if (sequence !== refreshSequence.current) return false
      setData(latest)
      setBatchAuthoritative(true)
      return true
    } catch (cause) {
      if (sequence !== refreshSequence.current) return false
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(true)
      setError(`${errorMessage(cause, '加载完整批次失败')}；当前批次操作保持禁用。`)
      return false
    } finally { if (sequence === refreshSequence.current) setLoading(false) }
  }, [])
  useEffect(() => { activeBatchIdRef.current = requestedBatchId; setTargetBatchId(requestedBatchId) }, [requestedBatchId])
  useEffect(() => { if (data) setHasPresentedWorkbench(true) }, [data])
  useEffect(() => { void loadBatches() }, [loadBatches])
  useEffect(() => {
    if (!batchesLoaded) return
    if (!requestedBatchId) return
    if (readOnlyApproval) { if (data?.batch.id !== requestedBatchId) void refreshBatch(requestedBatchId); return }
    if (batchesError) { if (data?.batch.id !== requestedBatchId) void refreshBatch(requestedBatchId); return }
    if (!batches.some((batch) => batch.id === requestedBatchId)) {
      if (data?.batch.id === requestedBatchId) return
      onActiveBatchChange(null); setTargetBatchId(null); setData(null); setBatchAuthoritative(false); return
    }
    if (data?.batch.id !== requestedBatchId) void refreshBatch(requestedBatchId)
  }, [batches, batchesError, batchesLoaded, data?.batch.id, onActiveBatchChange, readOnlyApproval, refreshBatch, requestedBatchId])
  function openBatch(batchId: string) {
    if (movingCurrentBatch || deletingItemId || uploading || uploadingItineraries || deletingAttachmentId) return
    discardPendingItinerariesBefore(() => discardDirtyDetailBefore(() => {
      setError('')
      if (batchId === activeBatchId && data?.batch.id === batchId) { void refreshBatch(batchId); return }
      activeBatchIdRef.current = batchId
      setTargetBatchId(batchId)
      refreshSequence.current += 1
      setData(null)
      setSelectedItemId(null)
      setSelectedItemIds(new Set())
      setPreviewOpen(false)
      clearFiles()
      clearItineraryFiles()
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(false)
      setLoading(true)
      onActiveBatchChange(batchId)
    }))
  }
  function startNewBatch() {
    if (movingCurrentBatch || deletingItemId || uploading || uploadingItineraries || deletingAttachmentId) return
    discardPendingItinerariesBefore(() => discardDirtyDetailBefore(() => {
      activeBatchIdRef.current = null
      setTargetBatchId(null)
      refreshSequence.current += 1
      setData(null)
      setSelectedItemId(null)
      setSelectedItemIds(new Set())
      setPreviewOpen(false)
      clearFiles()
      clearItineraryFiles()
      setError('')
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(false)
      onActiveBatchChange(null)
    }))
  }
  async function saveDetail() {
    if (!data || !selectedItem || savingDetail || batchMutationsBlocked || selectedItemDeleting) return
    const parsedAmount = detailDraft.amount.trim() ? Number(detailDraft.amount) : null
    const parsedTaxAmount = detailDraft.taxAmount.trim() ? Number(detailDraft.taxAmount) : null
    if (detailDraft.amount.trim() && (!Number.isFinite(parsedAmount) || parsedAmount! < 0)) { setError('请输入有效的发票金额。'); return }
    if (parsedAmount === null) { setError('请填写发票金额。'); return }
    if (!detailDraft.category) { setError('请选择报销类目。'); return }
    if (detailDraft.invoiceType === '增值税专用发票' && (parsedTaxAmount === null || !Number.isFinite(parsedTaxAmount) || parsedTaxAmount < 0)) { setError('请填写有效的增值税专用发票税额。'); return }
    setSavingDetail(true); setError('')
    try {
      const response = await updateBatchItem(data.batch.id, selectedItem.id, { classification_category: detailDraft.category, amount: parsedAmount, invoice_type: detailDraft.invoiceType, tax_amount: detailDraft.invoiceType === '增值税专用发票' ? parsedTaxAmount : null, note: detailDraft.note, ...(selectedItem.requires_manual_review ? { confirm_information: true as const } : {}) })
      setData((current) => current ? applyReclassificationResponse(current, response) : current)
      setDetailBaseline(detailDraft)
      dispatchExpensesToast(selectedItem.requires_manual_review ? `已确认“${selectedItem.original_filename}”的图片识别信息。` : `已保存“${selectedItem.original_filename}”的信息。`, 'success')
      const next = exportItems.find((item) => item.id !== selectedItem.id && item.requires_manual_review && !item.information_confirmed)
      if (next) {
        const nextDraft = detailDraftFor(next)
        setSelectedItemId(next.id)
        setDetailDraft(nextDraft)
        setDetailBaseline(nextDraft)
      }
    } catch (cause) { setError(errorMessage(cause, '保存发票信息失败')) }
    finally { setSavingDetail(false) }
  }
  async function upload() {
    if (files.length === 0 || loading || uploadingItineraries || batchUploadInFlightRef.current || (data && batchMutationsBlocked)) return
    let batch = data?.batch
    batchUploadInFlightRef.current = true; setUploading(true); setError('')
    try {
      if (!batch) {
        const createdBatch = (await createBatch(defaultBatchTitle())).batch
        batch = createdBatch
        activeBatchIdRef.current = createdBatch.id
        setTargetBatchId(createdBatch.id)
        setData({ batch: createdBatch, items: [], attachments: [], exceptions: [] })
        setBatches((current) => [{ ...createdBatch, item_count: 0, attachment_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      }
      const originatingBatchId = batch.id
      const response = uploadCategory
        ? await uploadBatchItems(originatingBatchId, files, uploadCategory)
        : await uploadBatchItems(originatingBatchId, files)
      if (activeBatchIdRef.current !== originatingBatchId) return
      const detectedAttachments = response.attachments ?? []
      setData((current) => current?.batch.id === originatingBatchId ? { ...current, items: mergeById(current.items, response.items), attachments: mergeById(current.attachments ?? [], detectedAttachments), exceptions: mergeById(current.exceptions, response.exceptions) } : current)
      setBatchAuthoritative(false)
      clearFiles()
      const uploadResult = detectedAttachments.length ? `已添加 ${response.items.length} 个发票文件；识别到 ${detectedAttachments.length} 个行程单，已归入其他附件。` : `已添加 ${response.items.length} 个文件。`
      await refreshBatch(originatingBatchId)
      dispatchExpensesToast(uploadResult, 'success')
      void loadBatches()
    } catch (cause) { if (!batch || activeBatchIdRef.current === batch.id) setError(errorMessage(cause, '上传文件失败')) }
    finally { batchUploadInFlightRef.current = false; setUploading(false) }
  }
  async function uploadItineraries() {
    if (itineraryFiles.length === 0 || uploading || uploadingItineraries || batchUploadInFlightRef.current || (data && batchMutationsBlocked)) return
    let batch = data?.batch
    batchUploadInFlightRef.current = true; setUploadingItineraries(true); setError('')
    try {
      if (!batch) {
        const createdBatch = (await createBatch(defaultBatchTitle())).batch
        batch = createdBatch
        activeBatchIdRef.current = createdBatch.id
        setTargetBatchId(createdBatch.id)
        setData({ batch: createdBatch, items: [], attachments: [], exceptions: [] })
        setBatches((current) => [{ ...createdBatch, item_count: 0, attachment_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      }
      const batchId = batch.id
      const response = await uploadBatchAttachments(batchId, itineraryFiles)
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => current?.batch.id === batchId ? { ...current, attachments: mergeById(current.attachments ?? [], response.attachments) } : current)
      clearItineraryFiles()
      dispatchExpensesToast(`已添加 ${response.attachments.length} 个其他附件，将随本批次一同提交飞书。`, 'success')
      await refreshBatch(batchId)
      void loadBatches()
    } catch (cause) { if (!batch || activeBatchIdRef.current === batch.id) setError(errorMessage(cause, '上传其他附件失败')) }
    finally { batchUploadInFlightRef.current = false; setUploadingItineraries(false) }
  }
  async function removeAttachment(attachment: BatchAttachment) {
    if (!data || deletingAttachmentId || batchMutationsBlocked) return
    const confirmed = await confirm({ title: '删除其他附件', message: `确定删除“${attachment.original_filename}”吗？`, impact: ['该文件不会随飞书审批提交。'], confirmLabel: '删除附件' })
    if (!confirmed) return
    const batchId = data.batch.id
    setDeletingAttachmentId(attachment.id); setError('')
    try {
      await deleteBatchAttachment(batchId, attachment.id)
      setData((current) => current?.batch.id === batchId ? { ...current, attachments: (current.attachments ?? []).filter((entry) => entry.id !== attachment.id) } : current)
      dispatchExpensesToast(`已删除其他附件“${attachment.original_filename}”。`, 'success')
    } catch (cause) { setError(errorMessage(cause, '删除其他附件失败')) }
    finally { setDeletingAttachmentId('') }
  }
  const closeCategoryMenu = useCallback((restoreFocus = false) => {
    const trigger = categoryMenuTriggerRef.current
    setCategoryMenu(null)
    if (restoreFocus) queueMicrotask(() => {
      const currentTrigger = trigger?.element.isConnected ? trigger.element : [...document.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')].find((button) => button.dataset.workbenchItemId === trigger?.itemId)
      currentTrigger?.focus()
    })
  }, [])
  function moveItemToCategory(item: BatchItem | undefined, category: unknown) {
    if (batchMutationsBlocked || !data || !item || typeof category !== 'string' || item.classification_category === category || movingIdsRef.current.has(item.id)) return
    const batchId = data.batch.id
    focusCategory(category)
    if (categoryMenu) closeCategoryMenu(true)
    movingIdsRef.current.add(item.id); setMovingIds(new Set(movingIdsRef.current))
    void persistBatchItemReclassification({ batchId, itemId: item.id, previousItem: item, category, onChange: (update) => setData((current) => current?.batch.id === batchId ? { ...current, items: update(current.items) } : current), onError: (message) => { if (activeBatchIdRef.current === batchId) setError(message) }, onSuccess: (response) => setData((current) => current?.batch.id === batchId ? applyReclassificationResponse(current, response) : current) }).finally(() => { movingIdsRef.current.delete(item.id); setMovingIds(new Set(movingIdsRef.current)) })
  }
  function toggleBatchSelection(itemId: string) {
    if (batchMutationsBlocked) return
    setSelectedItemIds((current) => {
      const next = new Set(current)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }
  function selectAllInvoices() {
    if (batchMutationsBlocked) return
    setSelectedItemIds(new Set(reviewItems.filter((item) => item.kind === 'invoice' && item.classification_status !== 'deleting').map((item) => item.id)))
  }
  function reclassifySelection(category: string) {
    if (batchMutationsBlocked || !data || !categoryMenuItems.length) return
    const batchId = data.batch.id
    const itemIds = categoryMenuItems.filter((item) => item.classification_category !== category).map((item) => item.id)
    const focusItemId = categoryMenu?.itemId
    if (!itemIds.length) { closeCategoryMenu(true); return }
    closeCategoryMenu(true)
    itemIds.forEach((id) => movingIdsRef.current.add(id)); setMovingIds(new Set(movingIdsRef.current)); setError('')
    void reclassifyItems(batchId, itemIds, category).then((response) => {
      if (activeBatchIdRef.current !== batchId) return
      setData(response)
      focusCategory(category)
      setSelectedItemIds(new Set())
      dispatchExpensesToast(`已将 ${itemIds.length} 张发票归入“${category}”。`, 'success')
      if (focusItemId) requestAnimationFrame(() => [...document.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')].find((button) => button.dataset.workbenchItemId === focusItemId)?.focus())
    }).catch((cause) => { if (activeBatchIdRef.current === batchId) setError(errorMessage(cause, '批量调整分类失败')) }).finally(() => {
      itemIds.forEach((id) => movingIdsRef.current.delete(id)); setMovingIds(new Set(movingIdsRef.current))
    })
  }
  function onReviewDragStart(event: DragStartEvent) {
    const itemId = event.active.data.current?.itemId
    setActiveDragItemId(typeof itemId === 'string' ? itemId : null)
    setCategoryMenu(null)
  }
  function onReviewDragOver(event: DragOverEvent) {
    if (event.over?.data.current?.showEmptyCategories && !showingEmptyCategories) focusEmptyCategories()
  }
  function onReviewDragEnd(event: DragEndEvent) {
    setActiveDragItemId(null)
    const itemId = event.active.data.current?.itemId
    moveItemToCategory(typeof itemId === 'string' ? items.find((candidate) => candidate.id === itemId) : undefined, event.over?.data.current?.category)
  }
  function openCategoryMenu(item: BatchItem, point: { x: number; y: number }, trigger: HTMLElement) {
    if (batchMutationsBlocked || movingIdsRef.current.has(item.id) || item.classification_status === 'deleting') return
    requestDetailSelection(item.id, () => {
      if (!selectedItemIds.has(item.id)) setSelectedItemIds(new Set([item.id]))
      categoryMenuTriggerRef.current = { itemId: item.id, element: trigger }
      setCategoryMenu({ itemId: item.id, point })
    })
  }
  async function onResolve(exception: Exception, input: { category?: string; pairWithItemId?: string; applyAsDefault?: boolean; itemTypeKey?: string }) {
    if (batchMutationsBlocked || !data) return
    setResolvingId(exception.id); setError('')
    try {
      const response = await resolveException(data.batch.id, exception.id, input)
      setData((current) => current ? { ...current, items: current.items.map((item) => item.id === response.item.id ? response.item : item), exceptions: current.exceptions.map((entry) => entry.id === response.exception.id ? response.exception : entry) } : current)
      if (input.applyAsDefault) {
        try { await onRefresh() }
        catch { setError('默认规则已更新，但规则看板刷新失败，请稍后重试。') }
      }
    } catch (cause) {
      if (input.applyAsDefault && isRuleWritePartialFailure(cause)) {
        await Promise.allSettled([onRefresh(), refreshBatch(data.batch.id)])
        dispatchExpensesToast('异常处理和规则调整已保存并自动备份；待处理项目自动重算尚未完成，请稍后重试。', 'info')
      } else setError(errorMessage(cause, '处理异常失败'))
    }
    finally { setResolvingId('') }
  }
  async function removeBatch(batch: BatchSummary) {
    if (batch.id === data?.batch.id && batchMutationsBlocked) return
    if (!(await confirm({ title: '删除报销批次', message: `确定删除“${batchLabel(batch)}”吗？`, impact: ['将永久删除批次中的全部文件和分类记录，并释放该账号的存储空间。'], confirmLabel: '删除批次' }))) return
    setDeletingBatchId(batch.id); setError('')
    try {
      await deleteBatch(batch.id)
      refreshSequence.current += 1
      setBatches((current) => current.filter((entry) => entry.id !== batch.id))
      if (activeBatchId === batch.id || data?.batch.id === batch.id) {
        activeBatchIdRef.current = null
        setTargetBatchId(null)
        setData(null); clearFiles(); setBatchAuthoritative(false); setAuthoritativeFetchFailed(false); onActiveBatchChange(null)
      }
      dispatchExpensesToast('批次已删除，已释放对应的文件存储空间。', 'success')
    } catch (cause) { setError(errorMessage(cause, '删除批次失败')) }
    finally { setDeletingBatchId('') }
  }
  async function removeItem(item: BatchItem) {
    if (!data || deletingItemId || (batchMutationsBlocked && item.classification_status !== 'deleting')) return
    const typeLabel = item.kind === 'itinerary' ? '行程单' : '发票'
    if (!(await confirm({ title: `删除${typeLabel}`, message: `确定从当前批次删除“${item.original_filename}”吗？`, impact: ['将永久删除该文件及其分类记录；如有已关联行程单，会转为待重新关联。'], confirmLabel: `删除${typeLabel}` }))) return
    const batchId = data.batch.id
    setDeletingItemId(item.id); setError('')
    try {
      await deleteBatchItem(batchId, item.id)
      setData((current) => current?.batch.id === batchId ? { ...current, items: current.items.filter((entry) => entry.id !== item.id), exceptions: current.exceptions.filter((entry) => entry.batch_item_id !== item.id) } : current)
      setSelectedItemId(null)
      setSelectedItemIds((current) => { const next = new Set(current); next.delete(item.id); return next })
      setBatchAuthoritative(false)
      if (await refreshBatch(batchId)) dispatchExpensesToast(`已从当前批次删除“${item.original_filename}”。`, 'success')
      void loadBatches()
    } catch (cause) { setError(errorMessage(cause, `删除${typeLabel}失败`)) }
    finally { setDeletingItemId('') }
  }
  async function keepOneDuplicate(keep: BatchItem, discards: BatchItem[]) {
    if (!data || deletingItemId || batchMutationsBlocked) return
    if (!(await confirm({ title: `只保留${keep.original_filename}`, message: discards.length === 1 ? `确定保留“${keep.original_filename}”，并从当前批次删除“${discards[0]!.original_filename}”吗？` : `确定保留“${keep.original_filename}”，并从当前批次删除本组其余 ${discards.length} 张票据吗？`, impact: [discards.length === 1 ? '另一张票据的文件及分类记录将被永久删除，本组最终只保留一张。' : `其余 ${discards.length} 张票据的文件及分类记录将被永久删除，本组最终只保留一张。`], confirmLabel: discards.length === 1 ? '保留此张并删除另一张' : '保留此张并删除其余票据' }))) return
    const batchId = data.batch.id
    const deletedIds = new Set<string>()
    const failedNames: string[] = []
    setDeletingItemId('duplicates'); setError('')
    for (const discard of discards) {
      try { await deleteBatchItem(batchId, discard.id); deletedIds.add(discard.id) }
      catch { failedNames.push(discard.original_filename) }
    }
    setData((current) => current?.batch.id === batchId ? { ...current, items: current.items.filter((item) => !deletedIds.has(item.id)), exceptions: current.exceptions.filter((exception) => !deletedIds.has(exception.batch_item_id)) } : current)
    if (selectedItemId && deletedIds.has(selectedItemId)) {
      const nextDraft = detailDraftFor(keep)
      setSelectedItemId(keep.id)
      setDetailDraft(nextDraft)
      setDetailBaseline(nextDraft)
    }
    setSelectedItemIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))))
    setBatchAuthoritative(false)
    const refreshed = await refreshBatch(batchId)
    if (refreshed) {
      if (failedNames.length) setError(`已保留“${keep.original_filename}”，但另有 ${failedNames.length} 张删除失败，请重试：${failedNames.join('、')}`)
      else dispatchExpensesToast(`已只保留“${keep.original_filename}”，本组其余票据已删除。`, 'success')
    }
    setDeletingItemId('')
    void loadBatches()
  }
  async function keepFirstFromAllDuplicateGroups() {
    if (!data || deletingItemId || batchMutationsBlocked || duplicateGroups.length === 0) return
    const plans = duplicateGroups.map((group) => { const keep = automaticDuplicateKeeper(group.members); return { keep, discards: group.members.filter((item) => item.id !== keep.id) } })
    const discardCount = plans.reduce((total, plan) => total + plan.discards.length, 0)
    if (!(await confirm({ title: '自动处理全部重复票据', message: `将处理 ${plans.length} 组重复票据：每组保留当前排序最前的一张（同序时保留最早上传的一张），共删除其余 ${discardCount} 张。`, impact: ['被判定为重复的其余文件及分类记录将被永久删除；如需自行选择保留项，请取消后逐组处理。'], confirmLabel: '自动保留并删除重复项' }))) return
    const batchId = data.batch.id
    const deletedIds = new Set<string>()
    const failedNames: string[] = []
    const keptItemByDiscardId = new Map(plans.flatMap(({ keep, discards }) => discards.map((discard) => [discard.id, keep] as const)))
    setDeletingItemId('duplicates'); setError('')
    try {
      for (const { discards } of plans) {
        for (const discard of discards) {
          try { await deleteBatchItem(batchId, discard.id); deletedIds.add(discard.id) }
          catch { failedNames.push(discard.original_filename) }
        }
      }
      setData((current) => current?.batch.id === batchId ? { ...current, items: current.items.filter((item) => !deletedIds.has(item.id)), exceptions: current.exceptions.filter((exception) => !deletedIds.has(exception.batch_item_id)) } : current)
      if (selectedItemId && deletedIds.has(selectedItemId)) {
        const replacement = keptItemByDiscardId.get(selectedItemId) ?? null
        const nextDraft = replacement ? detailDraftFor(replacement) : EMPTY_DETAIL_DRAFT
        setSelectedItemId(replacement?.id ?? null)
        setDetailDraft(nextDraft)
        setDetailBaseline(nextDraft)
      }
      setSelectedItemIds((current) => new Set([...current].filter((id) => !deletedIds.has(id))))
      setBatchAuthoritative(false)
      const refreshed = await refreshBatch(batchId)
      if (refreshed) {
        if (failedNames.length) setError(`已删除 ${deletedIds.size} 张重复票据；另有 ${failedNames.length} 张删除失败，请重试：${failedNames.join('、')}`)
        else dispatchExpensesToast(`已自动处理 ${plans.length} 组重复票据：每组保留排序最前的一张，共删除 ${deletedIds.size} 张。`, 'success')
      } else {
        const deletionResult = failedNames.length ? `删除结果：已删除 ${deletedIds.size} 张，另有 ${failedNames.length} 张删除失败（${failedNames.join('、')}）。` : `删除结果：服务器已接受删除 ${deletedIds.size} 张；请重试加载以确认最新批次。`
        setError((current) => `${current} ${deletionResult}`.trim())
      }
      void loadBatches()
    } finally { setDeletingItemId('') }
  }
  async function removeSelectedItems(itemsToDelete: BatchItem[]) {
    if (!data || deletingItemId || batchMutationsBlocked || itemsToDelete.length === 0) return
    closeCategoryMenu()
    if (!(await confirm({ title: '删除所选发票', message: `确定从当前批次删除所选的 ${itemsToDelete.length} 张发票吗？`, impact: ['将永久删除这些文件及其分类记录；如有已关联行程单，会转为待重新关联。'], confirmLabel: '删除所选项目' }))) return
    const batchId = data.batch.id
    const deletedIds = new Set<string>()
    const failedNames: string[] = []
    setDeletingItemId('selection'); setError('')
    for (const item of itemsToDelete) {
      try { await deleteBatchItem(batchId, item.id); deletedIds.add(item.id) }
      catch { failedNames.push(item.original_filename) }
    }
    void loadBatches()
    if (activeBatchIdRef.current === batchId) {
      setData((current) => current?.batch.id === batchId ? { ...current, items: current.items.filter((item) => !deletedIds.has(item.id)), exceptions: current.exceptions.filter((exception) => !deletedIds.has(exception.batch_item_id)) } : current)
      setSelectedItemIds(new Set(itemsToDelete.filter((item) => !deletedIds.has(item.id)).map((item) => item.id)))
      if (selectedItemId && deletedIds.has(selectedItemId)) setSelectedItemId(null)
      setBatchAuthoritative(false)
      const refreshed = await refreshBatch(batchId)
      if (refreshed) {
        if (failedNames.length) setError(`已删除 ${deletedIds.size} 张发票；另有 ${failedNames.length} 张删除失败，请重试：${failedNames.join('、')}`)
        else dispatchExpensesToast(`已从当前批次删除 ${deletedIds.size} 张所选发票。`, 'success')
      }
    }
    setDeletingItemId('')
  }
  async function moveExportItem(itemId: string, direction: -1 | 1) {
    if (batchMutationsBlocked || !data || reordering) return
    const batchId = data.batch.id
    const current = exportItems
    const index = current.findIndex((item) => item.id === itemId)
    const target = index + direction
    if (index < 0 || target < 0 || target >= current.length) return
    const next = [...current]; [next[index], next[target]] = [next[target], next[index]]
    const previousItems = data.items; const nextOrder = exportOrder(withSortOrder(data.items, next.map((item) => item.id)))
    setReordering(true); setError(''); setItems(withSortOrder(data.items, nextOrder))
    try {
      const response = await reorderItems(batchId, nextOrder)
      setData((current) => current?.batch.id === batchId ? { ...current, items: response.items } : current)
    }
    catch (cause) {
      setData((current) => current?.batch.id === batchId ? { ...current, items: previousItems } : current)
      setError(errorMessage(cause, '调整导出顺序失败'))
    }
    finally { setReordering(false) }
  }
  function saveDownload(blob: Blob, filename: string) {
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = filename
    link.click()
    URL.revokeObjectURL(url)
  }
  async function downloadBoth() {
    if (!data || exportBlocked) return
    setDownloading('both'); setError('')
    try {
      const xlsx = await downloadBatchExport(data.batch.id, 'xlsx')
      const pdf = await downloadBatchExport(data.batch.id, 'pdf')
      saveDownload(xlsx, '报销明细.xlsx')
      saveDownload(pdf, '报销附件.pdf')
    }
    catch (cause) { setError(errorMessage(cause, '导出文件失败')) }
    finally { setDownloading(null) }
  }
  async function copyReimbursementInfo() {
    if (!data || exportBlocked || copying) return
    setCopying(true); setError('')
    try {
      if (!navigator.clipboard?.writeText) throw new Error('当前浏览器不支持复制到剪贴板')
      await navigator.clipboard.writeText(reimbursementCopyText(currentUserName, exportItems, categoryNames))
      dispatchExpensesToast('已复制报销信息。', 'success')
    } catch (cause) { setError(errorMessage(cause, '复制报销信息失败')) }
    finally { setCopying(false) }
  }
  async function submitToFeishu() {
    if (!data || exportBlocked || feishuSubmitting) return
    const requestSequence = ++feishuPreviewRequestSequence.current
    const toastId = dispatchExpensesToast('正在加载飞书提交信息…', 'loading', { durationMs: null })
    setFeishuSubmitting(true); setError(''); setFeishuPreviewLoading(true)
    try {
      const status = await fetchFeishuStatus()
      const linkedConnectionIds = new Set(status.identities.map((identity) => identity.connectionId))
      const eligible = status.connections.filter((connection) => connection.enabled && linkedConnectionIds.has(connection.id))
      if (!eligible.length) throw new Error('当前没有可用的飞书主体。请先匹配飞书账号后再提交。')
      const connectionId = status.defaultConnectionId && eligible.some((connection) => connection.id === status.defaultConnectionId) ? status.defaultConnectionId : ''
      if (!connectionId) throw new Error('默认飞书主体不可用。请先在“我的飞书”选择一个已启用且已匹配账号的主体。')
      const preview = await previewFeishuSubmission(data.batch.id, connectionId)
      if (requestSequence !== feishuPreviewRequestSequence.current) return
      if (preview.connectionId !== connectionId) throw new Error('飞书主体已变化，请重新加载提交信息。')
      setFeishuConnections(eligible)
      feishuConnectionIdRef.current = connectionId
      setFeishuConnectionId(connectionId)
      setFeishuCompanyOptionId('')
      setFeishuConnectSelections({})
      setFeishuNativeAccountInstanceCode('')
      setFeishuWorkflowValues({})
      setFeishuSubmitError('')
      setFeishuPreview(preview)
      if (toastId) dispatchExpensesToast.update(toastId, '飞书提交信息已加载，请完成提交前核对。', 'success')
    } catch (cause) {
      if (requestSequence === feishuPreviewRequestSequence.current && toastId) dispatchExpensesToast.update(toastId, errorMessage(cause, '提交飞书审批失败'), 'error')
    }
    finally {
      if (requestSequence === feishuPreviewRequestSequence.current) {
        setFeishuSubmitting(false)
        setFeishuPreviewLoading(false)
      } else if (toastId) {
        dispatchExpensesToast.dismiss(toastId)
      }
    }
  }
  async function changeSubmissionConnection(connectionId: string) {
    if (!data || !connectionId || feishuSubmitting) return
    feishuConnectionIdRef.current = connectionId
    setFeishuConnectionId(connectionId); setFeishuSubmitError(''); setFeishuCompanyOptionId(''); setFeishuConnectSelections({}); setFeishuNativeAccountInstanceCode(''); setFeishuWorkflowValues({})
    await refreshSubmissionReviewPreview(data.batch.id, connectionId, '加载所选飞书主体的提交信息失败')
  }
  async function openReceiptAccountSettings() {
    setReceiptAccountOpen(true)
    setReceiptAccountLoading(true)
    setReceiptAccountError('')
    try { setReceiptAccountValue((await fetchReceiptAccountSetting()).setting.value) }
    catch (cause) { setReceiptAccountError(errorMessage(cause, '收款账户设置加载失败')) }
    finally { setReceiptAccountLoading(false) }
  }
  async function persistReceiptAccountSettings() {
    if (receiptAccountSaving) return
    setReceiptAccountSaving(true)
    setReceiptAccountError('')
    try {
      const result = await saveReceiptAccountSetting(receiptAccountValue)
      setReceiptAccountValue(result.setting.value)
      setReceiptAccountOpen(false)
      dispatchExpensesToast('收款账户设置已保存，提交飞书审批时会自动填写。', 'success')
    } catch (cause) { setReceiptAccountError(errorMessage(cause, '收款账户设置保存失败')) }
    finally { setReceiptAccountSaving(false) }
  }
  async function saveSubmissionReviewItem(item: BatchItem, input: { classification_category: string; amount: number; invoice_type: '普通发票' | '增值税专用发票'; tax_amount: number | null; note: string }) {
    if (!data || feishuSubmitting || feishuPreviewLoading) throw new Error('飞书提交信息加载中，暂时不能修改。')
    const batchId = data.batch.id
    const response = await updateBatchItem(batchId, item.id, { ...input, confirm_information: true })
    setData((current) => current?.batch.id === batchId ? applyReclassificationResponse(current, response) : current)
    await refreshSubmissionReviewPreview(batchId, feishuConnectionIdRef.current, '发票信息已保存，但提交信息刷新失败。请关闭窗口后重新打开提交前复核。')
    return response.item
  }
  async function rerecognizeSubmissionReviewItem(item: BatchItem, category: string) {
    if (!data || feishuSubmitting || feishuPreviewLoading) throw new Error('飞书提交信息加载中，暂时不能重新识别。')
    const batchId = data.batch.id
    const response = await rerecognizeBatchItem(batchId, item.id, category)
    setData((current) => current?.batch.id === batchId ? { ...current, items: current.items.map((entry) => entry.id === response.item.id ? response.item : entry) } : current)
    await refreshSubmissionReviewPreview(batchId, feishuConnectionIdRef.current, '发票已重新识别，但提交信息刷新失败。请关闭窗口后重新打开提交前复核。')
    return response.item
  }
  async function refreshSubmissionReviewPreview(batchId: string, connectionId: string, failureMessage: string) {
    const requestSequence = ++feishuPreviewRequestSequence.current
    setFeishuPreviewLoading(true)
    try {
      const preview = await previewFeishuSubmission(batchId, connectionId)
      if (requestSequence !== feishuPreviewRequestSequence.current) return false
      if (feishuConnectionIdRef.current !== connectionId) {
        setFeishuSubmitError('所选飞书主体已变化，请重新选择主体后重试。')
        return false
      }
      if (preview.connectionId !== connectionId) {
        setFeishuSubmitError('审批预览与所选飞书主体不一致，请重新选择主体后重试。')
        return false
      }
      setFeishuPreview(preview)
      setFeishuCompanyOptionId((current) => preview.companyField?.options.some((option) => option.value === current) ? current : '')
      setFeishuNativeAccountInstanceCode((current) => preview.nativeAccountField?.options.some((option) => option.value === current) ? current : '')
      setFeishuWorkflowValues((current) => Object.fromEntries((preview.workflowFields ?? []).flatMap((field) => field.options.length && !field.options.some((option) => option.value === current[field.selectionKey]) ? [] : current[field.selectionKey] ? [[field.selectionKey, current[field.selectionKey]]] : [])))
      return true
    } catch (cause) {
      if (requestSequence === feishuPreviewRequestSequence.current && feishuConnectionIdRef.current === connectionId) setFeishuSubmitError(errorMessage(cause, failureMessage))
      return false
    } finally { if (requestSequence === feishuPreviewRequestSequence.current) setFeishuPreviewLoading(false) }
  }
  async function confirmFeishuSubmission(reviewedItemIds: string[]) {
    if (!data || !feishuPreview || feishuSubmitting) return
    if (feishuPreview.connectionId !== feishuConnectionId) { setFeishuSubmitError('飞书主体已变化，请重新加载提交信息。'); return }
    const toastId = dispatchExpensesToast('正在提交飞书审批…', 'loading', { durationMs: null })
    setFeishuSubmitting(true); setFeishuSubmitError('')
    try {
      const submission = { ...feishuPreview, connectionId: feishuConnectionId, reviewedItemIds, ...(feishuPreview.companyField ? { companyOptionId: feishuCompanyOptionId } : {}), ...(feishuPreview.nativeAccountField ? { nativeAccountInstanceCode: feishuNativeAccountInstanceCode } : {}), ...(feishuPreview.workflowFields?.length ? { workflowValues: feishuWorkflowValues } : {}), ...(feishuPreview.connectFields.length ? { connectSelections: feishuConnectSelections } : {}) }
      const result = await submitFeishuApproval(data.batch.id, submission)
      const submittedBatchId = data.batch.id
      const successMessage = feishuSubmissionMessage(result)
      setFeishuPreview(null)
      setBatches((current) => current.filter((batch) => batch.id !== submittedBatchId))
      activeBatchIdRef.current = null
      setTargetBatchId(null)
      setData(null)
      setSelectedItemId(null)
      setSelectedItemIds(new Set())
      clearFiles()
      setBatchAuthoritative(false)
      onActiveBatchChange(null)
      if (toastId) dispatchExpensesToast.update(toastId, successMessage, 'success')
    } catch (cause) {
      const message = errorMessage(cause, '提交飞书审批失败')
      setFeishuSubmitError(message)
      if (toastId) dispatchExpensesToast.update(toastId, message, 'error')
    }
    finally { setFeishuSubmitting(false) }
  }
  const hasPendingWork = duplicateGroups.length > 0 || standaloneOpenExceptions.length > 0
  const pendingWorkCount = duplicateGroups.length + standaloneOpenExceptions.length
  const pendingWorkSummary = [duplicateGroups.length ? `${duplicateGroups.length} 组重复` : '', standaloneOpenExceptions.length ? `${standaloneOpenExceptions.length} 张待分类` : ''].filter(Boolean).join(' · ')
  const reviewRequiredCount = duplicateGroups.length + new Set([...pendingItems, ...unconfirmedItems, ...missingAmountItems].filter((item) => !duplicateMemberIds.has(item.id)).map((item) => item.id)).size
  const missingAmountReviewCount = missingAmountItems.filter((item) => !duplicateMemberIds.has(item.id)).length
  const reviewRequiredLabel = missingAmountReviewCount
    ? reviewRequiredCount === missingAmountReviewCount
      ? `${missingAmountReviewCount} 张缺少金额，点击定位`
      : `${reviewRequiredCount} 项待处理，其中 ${missingAmountReviewCount} 张缺少金额，点击定位`
    : `${reviewRequiredCount} 项待处理，点击定位`
  const exportHint = !batchAuthoritative ? '正在校验完整批次；校验完成前不能导出' : hasPendingWork ? `还有 ${pendingWorkCount} 项待处理，完成后才能导出` : unconfirmedItems.length ? `还有 ${unconfirmedItems.length} 张图片票据待人工确认` : missingAmountItems.length ? `还有 ${missingAmountItems.length} 张发票未识别到金额` : '全部票据已核对，可以提交或导出'
  const batchOperationInProgress = loading || uploading || uploadingItineraries || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || Boolean(deletingAttachmentId) || hasPersistedDeletion || movingCurrentBatch || downloading !== null
  const workbenchSubmitRequirements = [
    files.length ? `上传 ${files.length} 个已选择的发票` : '',
    itineraryFiles.length ? `上传 ${itineraryFiles.length} 个已选择的其他附件` : '',
    detailDirty ? '保存或撤销当前发票修改' : '',
    batchOperationInProgress ? '等待当前保存、上传或导出操作完成' : '',
    data && !batchAuthoritative ? '等待完整批次校验完成' : '',
    !files.length && exportItems.length === 0 ? '添加至少 1 张发票' : '',
    duplicateGroups.length ? `处理 ${duplicateGroups.length} 组重复票据` : '',
    standaloneOpenExceptions.length ? `处理 ${standaloneOpenExceptions.length} 张待分类或异常票据` : '',
    unconfirmedItems.length ? `人工核对 ${unconfirmedItems.length} 张图片票据` : '',
    missingAmountItems.length ? `补充 ${missingAmountItems.length} 张发票金额` : '',
  ].filter(Boolean)
  function focusReview() {
    if (duplicateGroups.length) {
      const firstDuplicateChoice = reviewRef.current?.querySelector<HTMLButtonElement>('.workbench-duplicate-choice')
      firstDuplicateChoice?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
      firstDuplicateChoice?.focus({ preventScroll: true })
      return
    }
    const first = exportItems.find((item) => item.requires_manual_review && !item.information_confirmed) ?? missingAmountItems[0] ?? pendingItems[0]
    if (first) { requestDetailSelection(first.id); return }
    reviewRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
    reviewRef.current?.focus({ preventScroll: true })
  }
  const restoringBatch = Boolean(targetBatchId && data?.batch.id !== targetBatchId)
  const overviewStatus = readOnlyApproval
    ? { tone: readOnlyApproval.status === 'approved' ? 'ready' : readOnlyApproval.status === 'pending' ? 'neutral' : 'attention', title: { pending: '飞书审批中', approved: '飞书已通过', rejected: '飞书已拒绝', canceled: '飞书已撤销' }[readOnlyApproval.status], detail: '这是提交时的只读报销快照。' }
    : !data && !restoringBatch && files.length === 0 && itineraryFiles.length === 0
    ? { tone: 'neutral', title: '等待添加发票', detail: '上传后自动识别、查重并分类。' }
    : workbenchSubmitRequirements.length
      ? { tone: 'attention', title: '还不能提交飞书审批', detail: `请完成：${workbenchSubmitRequirements.join('；')}` }
      : { tone: 'ready', title: '批次资料已齐全', detail: '点击提交后，还需逐票核对并选择所属公司及必填关联审批。' }
  const classificationBoard = data ? <DndContext accessibility={{ screenReaderInstructions: { draggable: '按空格键拾取文件，再用方向键选择目标分类，按空格键放下。也可以聚焦卡片后按 Shift 加 F10 打开分类菜单。' } }} collisionDetection={closestCenter} sensors={sensors} onDragCancel={() => setActiveDragItemId(null)} onDragEnd={onReviewDragEnd} onDragOver={onReviewDragOver} onDragStart={onReviewDragStart}><div className="workbench-category-focus"><div aria-label="报销类别" className="workbench-category-tabs" role="group">{occupiedCategoryNames.map((category) => { const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category); return <CategoryFocusTab active={!showingEmptyCategories && focusedCategory === category} amount={totalAmount(categoryItems)} category={category} count={categoryItems.length} disabled={batchMutationsBlocked} key={category} onSelect={() => focusCategory(category)} /> })}{emptyCategoryNames.length ? <EmptyCategoriesFocusTab active={showingEmptyCategories} count={emptyCategoryNames.length} disabled={batchMutationsBlocked} onSelect={focusEmptyCategories} /> : null}</div><div className="workbench-board">{showingEmptyCategories ? <section aria-label={`可直接拖入的空类别（${emptyCategoryNames.length}）`} className="workbench-empty-categories"><header><strong>其他类别</strong><span>可直接拖入</span></header><div>{emptyCategoryNames.map((category) => <CategoryDropChip category={category} disabled={batchMutationsBlocked} key={category} />)}</div></section> : focusedCategory ? <CategoryGroup allItems={items} category={focusedCategory} deletingItemId={deletingItemId} disabled={batchMutationsBlocked} items={reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === focusedCategory)} movingIds={movingIds} onDelete={(item) => void removeItem(item)} onOpenCategoryMenu={openCategoryMenu} onSelect={(itemId) => requestDetailSelection(itemId)} onToggle={toggleBatchSelection} selectedItemId={selectedItem?.id ?? null} selectedItemIds={selectedItemIds} /> : <EmptyState message="暂无已分类发票。" />}</div></div><DragOverlay adjustScale={false} dropAnimation={null}>{activeDragItem ? <article className="workbench-item workbench-item--overlay"><div className="workbench-item__select"><ReviewItemContent item={activeDragItem} order={visibleItems(items).findIndex((item) => item.id === activeDragItem.id) + 1} overlay /></div></article> : null}</DragOverlay></DndContext> : restoringBatch ? <LoadingState message="正在加载批次分类结果..." /> : <EmptyState message="上传后将在这里显示分类结果。" />

  if (!hasPresentedWorkbench && requestedBatchId && data?.batch.id !== requestedBatchId) return <div className="workbench"><LoadingState message="正在恢复报销批次..." /></div>

  return <div className={readOnlyApproval ? 'workbench workbench--readonly' : 'workbench'}>
    <h2 className="sr-only">上传发票与其他附件</h2>
    <section className="workbench-overview" aria-labelledby="workbench-title">
      <div className="workbench-overview__primary">
        <div className="workbench-overview__identity">{readOnlyApproval ? <span>审批记录 · 只读</span> : null}<h2 id="workbench-title">{data ? batchLabel(data.batch) : restoringBatch ? '正在恢复报销批次' : '新报销批次'}</h2></div>
        <div className={`workbench-readiness workbench-readiness--${overviewStatus.tone}`} role="status">{overviewStatus.tone === 'attention' ? <AlertTriangle aria-hidden="true" size={16} /> : <CheckCircle2 aria-hidden="true" size={16} />}<span><strong>{overviewStatus.title}</strong><small>{overviewStatus.detail}</small></span></div>
      </div>
      <dl className="workbench-summary"><div><dt>发票</dt><dd>{exportItems.length} 张</dd></div><div><dt>金额</dt><dd>{formatAmount(totalAmount(exportItems))}</dd></div><div><dt>待处理</dt><dd>{reviewRequiredCount} 项</dd></div></dl>
      {readOnlyApproval ? <div className="workbench-readonly-banner" role="status"><span><strong>正在查看已提交报销</strong><small>审批状态：{{ pending: '审批中', approved: '已通过', rejected: '已拒绝', canceled: '已撤销' }[readOnlyApproval.status]}。此处仅供核对，不能修改或再次提交。</small></span><Button onClick={onCloseReadOnly}>返回审批进展</Button></div> : <div className="workbench-export-actions">
        <div className="workbench-export-actions__primary"><Button aria-label="同时导出 Excel 和 PDF" disabled={exportBlocked} icon={<Download size={15} />} onClick={() => void downloadBoth()}>{downloading === 'both' ? '正在导出两个文件…' : '导出 Excel + PDF'}</Button><Button aria-label="提交飞书费用报销" disabled={exportBlocked || feishuSubmitting} icon={<Send size={15} />} variant="primary" onClick={() => void submitToFeishu()}>{feishuSubmitting ? '正在提交飞书…' : '提交飞书审批'}</Button></div>
        <div className="workbench-export-actions__utility"><Button aria-label="一键复制信息" disabled={exportBlocked || copying} icon={<Copy size={15} />} onClick={() => void copyReimbursementInfo()}>{copying ? '正在复制…' : '复制信息'}</Button><Button aria-label="收款账户设置" icon={<Settings size={15} />} onClick={() => void openReceiptAccountSettings()}>收款账户</Button></div>
        {reviewRequiredCount ? <button className="workbench-export-blocker" type="button" onClick={focusReview}><AlertTriangle aria-hidden="true" size={14} />{reviewRequiredLabel}</button> : null}
      </div>}
    </section>
    {error ? <ErrorState message={error} action={authoritativeFetchFailed && data ? <Button onClick={() => void refreshBatch(data.batch.id)}>重试加载</Button> : <Button onClick={() => setError('')}>关闭</Button>} /> : null}
    {loading ? <LoadingState message="正在加载批次分类结果..." /> : null}
    <div className="workbench-flow">
      <aside className="workbench-queue" aria-label="上传队列" ref={queueRef}>
        <header><h3>本批次文件 <span>{fileCountSummary(exportItems.length, attachments.length)}</span></h3></header>
        {readOnlyApproval ? <><p className="workbench-queue__status">这是已提交审批的文件快照，只能查看。</p>{attachments.length ? <ul aria-label="随审批提交的其他附件" className="workbench-itinerary-list">{attachments.map((attachment) => <li key={attachment.id}><a href={batchAttachmentFileUrl(data?.batch.id ?? '', attachment.id)} rel="noreferrer" target="_blank">{attachment.original_filename}</a><small>{Math.max(1, Math.round(attachment.stored_size_bytes / 1024))} KB</small></li>)}</ul> : null}</> : <div className="workbench-upload-zones">
          <section className={files.length ? 'workbench-queue-import workbench-document-zone workbench-queue-import--ready' : 'workbench-queue-import workbench-document-zone'} aria-labelledby="workbench-import-title">
            <div className="workbench-queue-import__heading"><FolderInput aria-hidden="true" size={17} /><div><h4 id="workbench-import-title">发票</h4>{data ? <p>继续添加到当前批次</p> : restoringBatch ? <p>正在恢复已有批次</p> : null}</div></div>
            <div className="workbench-queue-import__actions"><FileInput accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" className="workbench-queue-file-input" disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked} files={files} formats={['PDF', 'JPG', 'PNG']} instruction="选择、拖拽或粘贴发票" label="发票" multiple placeholder="" onFilesSelect={selectReimbursementFiles} /><div className="workbench-upload-category"><SelectField ariaLabel="本次文件分类" disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked} emptyLabel="自动识别分类" label="本次文件分类" options={categoryNames.map((category) => ({ value: category, label: category }))} sortOptions={false} value={uploadCategory} onChange={setUploadCategory} /></div><Button disabled={files.length === 0 || uploading || uploadingItineraries || loading || batchMutationsBlocked} variant="primary" onClick={() => void upload()}>{uploading ? uploadCategory ? `正在上传并归入${uploadCategory}` : '正在识别、查重和分类' : uploadCategory ? data ? `追加并归入${uploadCategory}` : `创建批次并归入${uploadCategory}` : data ? '追加并自动分类' : '创建批次并自动分类'}</Button></div>
            {uploading || files.length || restoringBatch ? <div className="workbench-upload-progress"><CheckCircle2 aria-hidden="true" size={15} /><span>{uploading ? '正在识别并分类' : files.length ? `已选择 ${files.length} 个发票文件` : '正在加载已有文件'}</span><progress max={Math.max(files.length, 1)} value={uploading || restoringBatch ? 0.65 : 1} /></div> : null}
            {files.length ? <div className="workbench-import-files" aria-label="本次待导入发票"><strong>{uploadCategory || '自动分类'}</strong><span>{files.slice(0, 3).map((file) => file.name).join('、')}{files.length > 3 ? `，另有 ${files.length - 3} 个文件` : ''}</span><TextAction onClick={clearFiles}>清空</TextAction></div> : null}
          </section>
          <section className={itineraryFiles.length ? 'workbench-queue-import workbench-document-zone workbench-queue-import--ready' : 'workbench-queue-import workbench-document-zone'} aria-labelledby="workbench-itinerary-title">
            <div className="workbench-queue-import__heading"><Paperclip aria-hidden="true" size={17} /><div><h4 id="workbench-itinerary-title">其他附件</h4><p>飞书上限 <strong className="workbench-attachment-limit">28</strong> 个附件，超出请在评论区上传。</p></div></div>
            <FileInput accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" className="workbench-itinerary-file-input" description="行程单、支付记录等" disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked} files={itineraryFiles} formats={['PDF', 'JPG', 'PNG']} instruction="选择、拖拽或粘贴附件" label="其他附件" multiple placeholder="" onFilesSelect={setItineraryFiles} />
            {itineraryFiles.length ? <div className="workbench-itinerary-upload__actions"><Button disabled={uploading || uploadingItineraries || loading || batchMutationsBlocked} icon={<Paperclip size={15} />} variant="secondary" onClick={() => void uploadItineraries()}>{uploadingItineraries ? '正在上传…' : '上传其他附件'}</Button><span>{itineraryFiles.length} 个文件：{itineraryFiles.map((file) => file.name).join('、')}</span><TextAction disabled={uploading || uploadingItineraries} onClick={clearItineraryFiles}>清空</TextAction></div> : null}
            {attachments.length ? <ul aria-label="已上传的其他附件" className="workbench-itinerary-list">{attachments.map((attachment) => <li key={attachment.id}><a href={batchAttachmentFileUrl(data?.batch.id ?? '', attachment.id)} rel="noreferrer" target="_blank">{attachment.original_filename}</a><small>{Math.max(1, Math.round(attachment.stored_size_bytes / 1024))} KB</small><IconButton disabled={batchMutationsBlocked || Boolean(deletingAttachmentId)} icon={<Trash2 aria-hidden="true" size={14} />} label={deletingAttachmentId === attachment.id ? `正在删除：${attachment.original_filename}` : `删除其他附件：${attachment.original_filename}`} onClick={() => void removeAttachment(attachment)} /></li>)}</ul> : null}
          </section>
        </div>}
        <div className="workbench-queue__list">{uploadGroups.map((group) => <section className="workbench-upload-group" aria-label={`第 ${group.sequence} 批导入`} key={group.sequence}><div className="workbench-upload-group__divider"><span>第 {group.sequence} 批 · {uploadTime(group.items[0]!.created_at)}</span></div>{group.items.map((item) => { const index = exportItems.findIndex((entry) => entry.id === item.id); const needsReview = item.requires_manual_review && !item.information_confirmed; const needsAttention = isUnrecognizedInvoice(item) || needsReview; return <div className={['workbench-queue__row', selectedItem?.id === item.id ? 'workbench-queue__row--active' : '', selectedItemIds.has(item.id) ? 'workbench-queue__row--checked' : '', isUnrecognizedInvoice(item) ? 'workbench-queue__row--unrecognized' : '', needsReview ? 'workbench-queue__row--review-required' : ''].filter(Boolean).join(' ')} key={item.id} onContextMenu={(event) => { const trigger = event.currentTarget.querySelector<HTMLInputElement>('.workbench-queue__check input'); if (!trigger || item.kind !== 'invoice' || batchMutationsBlocked) return; event.preventDefault(); openCategoryMenu(item, { x: event.clientX, y: event.clientY }, trigger) }}><label className="workbench-queue__check"><input aria-label={`选择发票：${item.original_filename}`} checked={selectedItemIds.has(item.id)} disabled={batchMutationsBlocked || item.kind !== 'invoice'} type="checkbox" onChange={() => toggleBatchSelection(item.id)} /></label><button className="workbench-queue__item" type="button" onClick={() => requestDetailSelection(item.id)}><span className={needsAttention ? 'workbench-queue__index workbench-queue__index--attention' : 'workbench-queue__index'}>{needsAttention ? <AlertTriangle aria-hidden="true" size={12} /> : null}{index + 1}</span><strong title={item.original_filename}>{item.original_filename}</strong><b>{formatAmount(item.amount_cents)}</b></button><IconButton className="workbench-queue__delete" disabled={Boolean(deletingItemId) || (batchMutationsBlocked && item.classification_status !== 'deleting')} icon={<Trash2 aria-hidden="true" size={14} />} label={deletingItemId === item.id ? `正在删除：${item.original_filename}` : `从本批次导入文件删除：${item.original_filename}`} onClick={() => void removeItem(item)} /></div> })}</section>)}</div>
        {!readOnlyApproval && (batchesLoading ? <LoadingState message="正在加载已有批次..." /> : batchesError ? <ErrorState message={batchesError} action={<Button onClick={() => void loadBatches()}>重试</Button>} /> : batches.length ? <details className="workbench-batches"><summary>切换报销批次（{batches.length}）</summary><p>每个账号最多保留 3 个未提交批次；达到上限后，请在这里删除旧批次。</p><div>{batches.map((batch) => <span className="workbench-batch" key={batch.id}><TextAction disabled={loading || uploading || uploadingItineraries || Boolean(deletingAttachmentId) || movingCurrentBatch || Boolean(deletingBatchId) || Boolean(deletingItemId)} onClick={() => openBatch(batch.id)}>{batch.id === activeBatchId ? `当前：${batchLabel(batch)}` : `打开：${batchLabel(batch)}`}（{batchFileSummary(batch)}；{batchTimes(batch)}）</TextAction><TextAction aria-label={`删除批次：${batchLabel(batch)}`} danger disabled={loading || uploading || uploadingItineraries || Boolean(deletingAttachmentId) || Boolean(deletingBatchId) || Boolean(deletingItemId) || (batch.id === data?.batch.id && batchMutationsBlocked)} onClick={() => void removeBatch(batch)}>{deletingBatchId === batch.id ? '正在删除…' : '删除'}</TextAction></span>)}</div></details> : null)}
        {!readOnlyApproval && data ? <TextAction aria-label="新建批次" disabled={loading || uploading || uploadingItineraries || Boolean(deletingAttachmentId) || movingCurrentBatch || Boolean(deletingItemId)} onClick={startNewBatch}>结束当前操作，开始新批次</TextAction> : null}
      </aside>
      <section className="workbench-review" ref={reviewRef} tabIndex={-1} onScroll={syncSidePanelsWithReview}>
        <header><h3>分类审核看板</h3><div className="workbench-review__actions">{selectedItemIds.size ? <strong>{selectedItemIds.size} 张已选</strong> : null}<TextAction disabled={batchMutationsBlocked || reviewItems.length === 0} onClick={selectAllInvoices}>全选发票</TextAction><TextAction disabled={batchMutationsBlocked || selectedItemIds.size === 0} onClick={() => setSelectedItemIds(new Set())}>取消全选</TextAction><Button icon={<RotateCw size={14} />} disabled={!data || batchMutationsBlocked} onClick={() => data && void refreshBatch(data.batch.id)}>刷新</Button></div></header>
        {hasPendingWork ? <section aria-label="待处理 分类" className="workbench-exceptions"><header><strong>待处理</strong><span>{pendingWorkSummary}</span></header><p>疑似重复票据先每组只保留一张；其余票据可单独确认分类，也可勾选后右键批量归类。</p>{duplicateGroups.length ? <div className="workbench-duplicate-warnings" role="alert"><header><div className="workbench-duplicate-warnings__heading"><strong><AlertTriangle aria-hidden="true" size={16} />疑似重复票据（{duplicateGroups.length} 组）</strong><Button disabled={batchMutationsBlocked || Boolean(deletingItemId)} icon={<Check aria-hidden="true" size={14} />} onClick={() => void keepFirstFromAllDuplicateGroups()}>全部重复项目自动保留其中一张</Button></div><p>自动处理会保留每组排序最前的一张（同序时保留最早上传的一张）；也可在下方逐组选择。</p></header><div className="workbench-duplicate-list">{duplicateGroups.map(({ id, members, reasons }) => <section aria-label={`重复票据只保留一张：${members.map((item) => item.original_filename).join(' 与 ')}`} className="workbench-duplicate-pair" key={id} role="group"><p>{reasons.join('；')} · {members.length === 2 ? '二选一' : `${members.length} 张中只保留一张`}</p><div>{members.map((item) => <DuplicateChoice disabled={batchMutationsBlocked || Boolean(deletingItemId)} item={item} key={item.id} onKeep={() => void keepOneDuplicate(item, members.filter((candidate) => candidate.id !== item.id))} />)}</div></section>)}</div></div> : null}{standaloneOpenExceptions.map((exception) => { const item = items.find((candidate) => candidate.id === exception.batch_item_id); return <ExceptionResolver categories={categoryNames} checked={Boolean(item && selectedItemIds.has(item.id))} deleting={deletingItemId === exception.batch_item_id} exception={exception} item={item} key={exception.id} onDelete={(target) => void removeItem(target)} onOpenCategoryMenu={openCategoryMenu} onResolve={onResolve} onSelectItem={(itemId) => requestDetailSelection(itemId)} onToggle={toggleBatchSelection} resolving={batchMutationsBlocked || Boolean(deletingItemId) || resolvingId === exception.id} /> })}</section> : null}
        {hasPendingWork && data ? <details className="workbench-classified-results"><summary>查看已分类结果（{reviewItems.length - pendingItems.length} 张）</summary>{classificationBoard}</details> : classificationBoard}
      </section>
      <aside className="workbench-detail" aria-label="发票详情" ref={detailRef}>
        <header><div><h3>发票详情</h3>{selectedItem ? <span>{exportItems.findIndex((item) => item.id === selectedItem.id) + 1} / {exportItems.length}</span> : null}</div>{selectedItem ? <div className="row-actions"><IconButton disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems[0]?.id === selectedItem.id} icon={<ArrowUp aria-hidden="true" size={14} />} label="上移" onClick={() => void moveExportItem(selectedItem.id, -1)} /><IconButton disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems.at(-1)?.id === selectedItem.id} icon={<ArrowDown aria-hidden="true" size={14} />} label="下移" onClick={() => void moveExportItem(selectedItem.id, 1)} /><IconButton className="workbench-detail__delete" disabled={Boolean(deletingItemId) || (batchMutationsBlocked && !selectedItemDeleting)} icon={<Trash2 aria-hidden="true" size={14} />} label={`删除文件：${selectedItem.original_filename}`} onClick={() => void removeItem(selectedItem)} /><IconButton icon={<X aria-hidden="true" size={15} />} label="取消选择当前发票" onClick={() => requestDetailSelection(null)} /></div> : null}</header>
        {!data || !selectedItem ? <EmptyState message="选择一张发票查看和修改详情。" /> : <>
          <div className="workbench-detail__actions"><p>{selectedItemDeleting ? '上次删除未完成，请点击删除按钮重试。' : exportHint}</p><Button aria-label={selectedItem.requires_manual_review ? '保存本章发票的信息' : '保存发票信息'} disabled={batchMutationsBlocked || selectedItemDeleting || savingDetail || Boolean(deletingItemId) || movingIds.has(selectedItem.id)} variant="primary" onClick={() => void saveDetail()}>{savingDetail ? '正在保存…' : selectedItem.requires_manual_review ? '保存本章发票的信息' : '保存发票信息'}</Button></div>
          <div className="workbench-preview-shell">{selectedPreviewFailed ? <div className="workbench-preview-fallback" role="alert"><strong>PDF 高清预览暂时失败</strong><p>可以重试，或直接查看原 PDF 的全部页面。</p><button type="button" onClick={() => { setPreviewRetryTokens((current) => ({ ...current, [selectedItem.id]: (current[selectedItem.id] ?? 0) + 1 })); setPreviewFailedIds((current) => { const next = new Set(current); next.delete(selectedItem.id); return next }) }}>重试高清预览</button></div> : <><img alt={`发票预览：${selectedItem.original_filename}`} className="workbench-preview workbench-preview--image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} /><button aria-label={`放大查看：${selectedItem.original_filename}`} type="button" onClick={() => setPreviewOpen(true)}><span><ZoomIn aria-hidden="true" size={14} />点击放大</span></button></>}</div>
          <div className="workbench-detail__filename"><strong title={selectedItem.original_filename}>{selectedItem.original_filename}</strong>{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}<span>{selectedItemDeleting ? '删除待重试' : selectedItem.requires_manual_review ? selectedItem.information_confirmed ? '图片已确认' : '待人工确认' : '电子 PDF 自动识别'}</span></div>
          {selectedItem.amount_verification_status === 'missing' ? <p className="workbench-recognition-warning">{isRailwayInvoiceFilename(selectedItem.original_filename) ? '未识别到铁路电子客票票价，请手动填写金额。' : '未识别到经大写金额核对的“价税合计（小写）”，请手动填写金额。'}</p> : selectedItem.amount_verification_status === 'mismatch' ? <p className="workbench-recognition-warning">“价税合计”大写与小写金额不一致，请查看原票并手动填写正确金额。</p> : selectedItem.amount_verification_status === 'uppercase_verified' ? <p className="workbench-recognition-ok">金额已由通行费发票唯一的“价税合计（大写）”识别。</p> : selectedItem.amount_verification_status === 'verified' ? <p className="workbench-recognition-ok">{isRailwayInvoiceFilename(selectedItem.original_filename) ? '金额已从铁路电子客票票价读取。' : '金额已由“价税合计（小写）”识别，并与左侧大写金额核对一致。'}</p> : null}
          <div className="workbench-detail__form"><SelectField ariaLabel="报销类目 *" disabled={batchMutationsBlocked || selectedItemDeleting} emptyLabel="请选择" label="报销类目 *" options={categoryNames.map((category) => ({ value: category, label: category }))} required sortOptions={false} value={detailDraft.category} onChange={(category) => setDetailDraft((current) => ({ ...current, category }))} /><label><span>金额（元）*</span><input aria-label="金额（元）*" disabled={batchMutationsBlocked || selectedItemDeleting} inputMode="decimal" placeholder="0.00" value={detailDraft.amount} onChange={(event) => setDetailDraft((current) => ({ ...current, amount: event.target.value }))} /></label><SelectField ariaLabel="发票类型 *" disabled={batchMutationsBlocked || selectedItemDeleting} label="发票类型 *" options={[{ value: '普通发票', label: '普通发票' }, { value: '增值税专用发票', label: '增值税专用发票' }]} required sortOptions={false} value={detailDraft.invoiceType} onChange={(invoiceType) => setDetailDraft((current) => ({ ...current, invoiceType: invoiceType as DetailDraft['invoiceType'], taxAmount: invoiceType === '普通发票' ? '' : current.taxAmount }))} />{detailDraft.invoiceType === '增值税专用发票' ? <label><span>税额（元）*</span><input aria-label="税额（元）*" disabled={batchMutationsBlocked || selectedItemDeleting} inputMode="decimal" placeholder="0.00" value={detailDraft.taxAmount} onChange={(event) => setDetailDraft((current) => ({ ...current, taxAmount: event.target.value }))} /></label> : <small>普通发票无需识别或填写税额。</small>}<label><span>备注</span><textarea disabled={batchMutationsBlocked || selectedItemDeleting} maxLength={500} placeholder="填写报销用途或补充说明" rows={4} value={detailDraft.note} onChange={(event) => setDetailDraft((current) => ({ ...current, note: event.target.value }))} /><small>{detailDraft.note.length} / 500</small></label></div>
        </>}
      </aside>
    </div>
    {categoryMenu && categoryMenuItems.length ? <CategoryContextMenu categories={categoryNames} deleting={Boolean(deletingItemId)} items={categoryMenuItems} moving={categoryMenuItems.some((item) => movingIds.has(item.id))} point={categoryMenu.point} onClose={closeCategoryMenu} onDelete={() => void removeSelectedItems(categoryMenuItems)} onSelect={reclassifySelection} /> : null}
    <Modal className="workbench-preview-modal" open={previewOpen && Boolean(selectedItem && data)} title={selectedItem ? `查看发票：${selectedItem.original_filename}` : '查看发票'} onClose={() => setPreviewOpen(false)}>{selectedItem && data ? <div className="workbench-preview-modal__content">{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}{selectedPreviewFailed ? <div className="workbench-preview-fallback" role="alert"><strong>PDF 高清预览暂时失败</strong><p>可以关闭后重试，或查看上方原 PDF。</p></div> : <img alt={`放大发票预览：${selectedItem.original_filename}`} className="workbench-preview-modal__frame workbench-preview-modal__image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} />}</div> : null}</Modal>
    <Modal className="receipt-account-modal" open={receiptAccountOpen} title="收款账户设置" onClose={() => { if (!receiptAccountSaving) setReceiptAccountOpen(false) }}>
      <p className="receipt-account-modal__hint">该设置仅属于当前 Expenses 用户。请完整保留三行格式，提交飞书审批时会自动填入“报销款收款账户”。</p>
      {receiptAccountError ? <ErrorState message={receiptAccountError} action={receiptAccountLoading ? undefined : <Button onClick={() => void openReceiptAccountSettings()}>重新加载</Button>} /> : null}
      {receiptAccountLoading ? <LoadingState message="正在加载收款账户设置..." /> : <TextAreaField id="receipt-account-value" label="报销款收款账户" maxLength={1000} rows={6} value={receiptAccountValue} onChange={setReceiptAccountValue} />}
      <ModalActions align="end"><Button disabled={receiptAccountLoading || receiptAccountSaving} icon={<Save size={15} />} variant="primary" onClick={() => void persistReceiptAccountSettings()}>{receiptAccountSaving ? '正在保存…' : '保存设置'}</Button><Button disabled={receiptAccountSaving} onClick={() => setReceiptAccountOpen(false)}>取消</Button></ModalActions>
    </Modal>
    <SubmissionReviewModal batchId={data?.batch.id ?? ''} categories={categoryNames} companyOptionId={feishuCompanyOptionId} connectSelections={feishuConnectSelections} nativeAccountInstanceCode={feishuNativeAccountInstanceCode} workflowValues={feishuWorkflowValues} connectionId={feishuConnectionId} connections={feishuConnections} error={feishuSubmitError} items={exportItems} loadingConnection={feishuPreviewLoading} onClearError={() => setFeishuSubmitError('')} onClose={() => { if (!feishuSubmitting) { setFeishuPreview(null); setFeishuSubmitError('') } }} onCompanyOptionChange={setFeishuCompanyOptionId} onConnectionChange={(connectionId) => void changeSubmissionConnection(connectionId)} onConnectSelectionChange={(selectionKey, value) => setFeishuConnectSelections((current) => ({ ...current, [selectionKey]: value }))} onNativeAccountChange={setFeishuNativeAccountInstanceCode} onWorkflowValueChange={(selectionKey, value) => setFeishuWorkflowValues((current) => ({ ...current, [selectionKey]: value }))} onRerecognize={rerecognizeSubmissionReviewItem} onSaveItem={saveSubmissionReviewItem} onSubmit={(reviewedItemIds) => void confirmFeishuSubmission(reviewedItemIds)} open={Boolean(feishuPreview && data)} preview={feishuPreview} submitting={feishuSubmitting} />
    {confirmDialog}
  </div>
}
