import { useDroppable } from '@dnd-kit/core'
import { Upload } from 'lucide-react'
import { useRef, useState, type ClipboardEvent as ReactClipboardEvent, type DragEvent as ReactDragEvent } from 'react'
import { TextAction } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { LoadingState } from '@trada/ui/states'
import type { BatchItem, FeishuConnectField, InvoiceApprovalGroup } from '../api/client'
import { connectOptionLabel } from './connectOptionLabel'
import { categoryDropId, extractClipboardFiles, INVOICE_FILE_ACCEPT, isEditableTarget, isNativeFileDrag, totalAmount, visibleItems } from './workbenchHelpers'
import { formatAmount } from './workbenchPresentation'
import { InlineDropUploadSurface, ReviewItemCard } from './WorkbenchReviewComponents'

export interface CategoryConnectOptionsState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  fields: FeishuConnectField[]
  error?: string
}

function approvalFieldLabel(field: FeishuConnectField) {
  const arrowIndex = field.name.indexOf(' → ')
  if (arrowIndex !== -1) {
    const suffix = field.name.slice(arrowIndex + 3).trim()
    if (suffix) return suffix
  }
  return field.name || '关联审批'
}

export function InvoiceApprovalGroupRow({
  category,
  group,
  title,
  showCategoryPrefix = false,
  items,
  allItems,
  attachmentCountByItemId,
  movingIds,
  deletingItemId,
  selectedItemId,
  selectedItemIds,
  readOnly,
  hasBatch = true,
  hasConnection,
  disabled,
  fileDropDisabled,
  groupEditingBlocked,
  canGroupSelection,
  canDissolve = true,
  dissolveLabel = '解散组',
  optionsState,
  savingBinding,
  saveError,
  onDelete,
  onSelect,
  onToggle,
  onOpenCategoryMenu,
  onFileDrop,
  onAddSelected,
  onDissolve,
  onSelectBinding,
  onRetryOptions,
}: {
  category: string
  group: InvoiceApprovalGroup
  title: string
  showCategoryPrefix?: boolean
  items: BatchItem[]
  allItems: BatchItem[]
  attachmentCountByItemId?: ReadonlyMap<string, number>
  movingIds: Set<string>
  deletingItemId: string
  selectedItemId: string | null
  selectedItemIds: Set<string>
  readOnly: boolean
  hasBatch?: boolean
  hasConnection: boolean
  disabled: boolean
  fileDropDisabled: boolean
  groupEditingBlocked: boolean
  canGroupSelection: boolean
  canDissolve?: boolean
  dissolveLabel?: string
  optionsState: CategoryConnectOptionsState
  savingBinding: boolean
  saveError: string
  onDelete: (item: BatchItem) => void
  onSelect: (itemId: string) => void
  onToggle: (itemId: string, shiftKey?: boolean) => void
  onOpenCategoryMenu: (item: BatchItem, point: { x: number; y: number }, trigger: HTMLButtonElement, initialFocus?: boolean) => void
  onFileDrop?: (files: File[], category: string, groupId: string) => void
  onAddSelected: () => void
  onDissolve: () => void
  onSelectBinding: (widgetId: string, instanceCode: string) => void
  onRetryOptions: () => void
}) {
  const { setNodeRef, isOver } = useDroppable({
    id: `${categoryDropId(category)}:${group.id}`,
    data: { category, groupDrop: group.id },
    disabled,
  })
  const [fileDragOver, setFileDragOver] = useState(false)
  const fileDragDepthRef = useRef(0)
  const uploadInputRef = useRef<HTMLInputElement>(null)
  const canAcceptFiles = Boolean(onFileDrop) && !disabled && !fileDropDisabled
  const selectedInGroup = items.filter((item) => selectedItemIds.has(item.id))
  const savedBindingLabels = Object.values(group.bindings).map((binding) => binding.label).filter(Boolean)

  function handlePaste(event: ReactClipboardEvent<HTMLElement>) {
    if (!canAcceptFiles || isEditableTarget(event.target)) return
    const pastedFiles = extractClipboardFiles(event.clipboardData)
    if (pastedFiles.length === 0) return
    event.preventDefault()
    event.stopPropagation()
    onFileDrop?.(pastedFiles, category, group.id)
  }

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
    if (droppedFiles.length > 0) onFileDrop?.(droppedFiles, category, group.id)
  }

  const invoicesClassName = [
    'workbench-invoice-group-row__invoices',
    isOver ? 'workbench-category--over' : '',
    fileDragOver ? 'workbench-category--file-over' : '',
  ].filter(Boolean).join(' ')

  return (
    <section aria-label={`${category} · ${title}`} className="workbench-invoice-group-row">
      <div
        ref={setNodeRef}
        className={invoicesClassName}
        onDragEnter={handleDragEnter}
        onDragLeave={handleDragLeave}
        onDragOver={handleDragOver}
        onDrop={handleDrop}
        onPaste={handlePaste}
      >
        <header className="workbench-invoice-group-row__header">
          <strong className="workbench-invoice-group-row__title" title={showCategoryPrefix ? `${category} · ${title}` : title}>{showCategoryPrefix ? `${category} · ${title}` : title}</strong>
          <span className="workbench-invoice-group-row__stats">
            {selectedInGroup.length > 0 ? (
              <span className="workbench-category__selected-summary">
                已选 {selectedInGroup.length} 张，{formatAmount(totalAmount(selectedInGroup))}
              </span>
            ) : null}
            <span className="workbench-invoice-group-row__total">{items.length} 张，{formatAmount(totalAmount(items))}</span>
          </span>
          {!readOnly ? (
            <div className="workbench-invoice-group-row__actions">
              {onFileDrop ? (
                <>
                  <input
                    accept={INVOICE_FILE_ACCEPT}
                    aria-label={`上传发票到${category} ${title}`}
                    className="sr-only"
                    disabled={!canAcceptFiles}
                    multiple
                    ref={uploadInputRef}
                    tabIndex={-1}
                    type="file"
                    onChange={(event) => {
                      const picked = Array.from(event.target.files ?? [])
                      event.target.value = ''
                      if (picked.length > 0) onFileDrop?.(picked, category, group.id)
                    }}
                  />
                  <TextAction
                    aria-label={`上传发票到${category} ${title}`}
                    disabled={!canAcceptFiles}
                    icon={<Upload aria-hidden="true" size={13} />}
                    onClick={() => uploadInputRef.current?.click()}
                  >
                    上传发票
                  </TextAction>
                </>
              ) : null}
              <TextAction disabled={groupEditingBlocked || !canGroupSelection} onClick={onAddSelected}>加入已选发票</TextAction>
              {canDissolve ? <TextAction danger disabled={groupEditingBlocked} onClick={onDissolve}>{dissolveLabel}</TextAction> : null}
            </div>
          ) : null}
        </header>
        <div className="workbench-category__items">
          {items.map((item) => (
            <ReviewItemCard
              attachmentCount={attachmentCountByItemId?.get(item.id) ?? 0}
              checked={selectedItemIds.has(item.id)}
              containerCategory={category}
              deleting={deletingItemId === item.id}
              disabled={disabled || Boolean(deletingItemId)}
              item={item}
              key={item.id}
              moving={movingIds.has(item.id)}
              onDelete={onDelete}
              onOpenCategoryMenu={onOpenCategoryMenu}
              onSelect={onSelect}
              onToggle={onToggle}
              order={visibleItems(allItems).findIndex((entry) => entry.id === item.id) + 1}
              selected={selectedItemId === item.id}
            />
          ))}
          {items.length === 0 ? (
            !readOnly && onFileDrop ? (
              <InlineDropUploadSurface
                compact
                disabled={!canAcceptFiles}
                dropHint={`松开即可上传并自动归入${title}`}
                hint="点击选择、拖入或粘贴本地发票，也可拖动已有发票到此组"
                label={`点击、拖入或粘贴发票到${category} ${title}`}
                onFiles={(picked) => onFileDrop?.(picked, category, group.id)}
              />
            ) : (
              <span className="workbench-category__empty">
                拖入本地发票自动识别，或拖动已有发票到此组
              </span>
            )
          ) : null}
        </div>
        {fileDragOver ? (
          <div className="workbench-category__file-drop-hint" role="status">
            <Upload aria-hidden="true" size={16} />
            <span>拖放到这里，上传并自动归入{title}</span>
          </div>
        ) : null}
      </div>

      <div aria-label={`${title} 关联审批`} className="workbench-invoice-group-row__approval">
        {readOnly ? (
          <div className="workbench-invoice-group-row__readonly">
            <span className="workbench-invoice-group-row__approval-label">关联审批</span>
            <strong>{savedBindingLabels.length ? savedBindingLabels.join('、') : '未绑定审批'}</strong>
          </div>
        ) : !hasConnection ? (
          <p className="workbench-invoice-group-row__message">请先选择本次报销的飞书组织和流程。</p>
        ) : !hasBatch ? (
          <p className="workbench-invoice-group-row__message">上传发票或新建分组后将自动加载关联审批。</p>
        ) : optionsState.status === 'loading' || optionsState.status === 'idle' ? (
          <LoadingState motif="sync" message="正在加载关联审批…" variant="inline" />
        ) : optionsState.status === 'error' ? (
          <div className="workbench-invoice-group-row__error" role="alert">
            <span>{optionsState.error || '关联审批加载失败'}</span>
            <TextAction onClick={onRetryOptions}>重试</TextAction>
          </div>
        ) : optionsState.fields.length === 0 ? (
          <div className="workbench-invoice-group-row__readonly">
            {savedBindingLabels.length ? (
              <>
                <span className="workbench-invoice-group-row__approval-label">历史关联审批</span>
                <strong>{savedBindingLabels.join('、')}</strong>
              </>
            ) : null}
            <p className="workbench-invoice-group-row__message">当前报销流程不支持为此组绑定单张审批。</p>
          </div>
        ) : (
          <div className="workbench-invoice-group-row__fields">
            {optionsState.fields.map((field) => {
              const saved = group.bindings[field.widgetId]
              const available = Boolean(saved?.instanceCode && field.options.some((option) => option.instanceCode === saved.instanceCode))
              const label = approvalFieldLabel(field)
              return (
                <div className="workbench-invoice-group-row__field" key={field.widgetId}>
                  <SelectField
                    ariaLabel={`${category} ${title} ${label}`}
                    disabled={disabled || groupEditingBlocked || savingBinding}
                    emptyLabel={field.options.length ? '未绑定审批' : '暂无已通过审批'}
                    label={label}
                    options={field.options.map((option) => ({ value: option.instanceCode, label: connectOptionLabel(option) }))}
                    required={field.required}
                    showEmptyOption={field.options.length > 0}
                    sortOptions={false}
                    value={available ? saved!.instanceCode : ''}
                    wrapOptionLabels
                    onChange={(instanceCode) => onSelectBinding(field.widgetId, instanceCode)}
                  />
                  {saved && !available ? (
                    <p className="workbench-invoice-group-row__message workbench-invoice-group-row__message--warning">
                      已绑定的「{saved.label}」当前无法选用，请重新选择。
                    </p>
                  ) : null}
                  {field.options.length === 0 ? (
                    <p className="workbench-invoice-group-row__message">
                      暂无已通过的{label}，请先在飞书提交并通过审批。
                    </p>
                  ) : null}
                  {field.loadWarning ? (
                    <p className="workbench-invoice-group-row__message workbench-invoice-group-row__message--warning">
                      {field.loadWarning}
                    </p>
                  ) : null}
                </div>
              )
            })}
            {savingBinding ? <span className="workbench-invoice-group-row__saving" role="status">正在保存关联审批…</span> : null}
            {saveError ? <p className="workbench-invoice-group-row__message workbench-invoice-group-row__message--error" role="alert">{saveError}</p> : null}
          </div>
        )}
      </div>
    </section>
  )
}
