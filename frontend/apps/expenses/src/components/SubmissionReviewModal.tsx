import { requestErrorMessage } from '../errorMessage'
import { connectOptionLabel } from './connectOptionLabel'
import { ScrollArea } from '@trada/ui/scrollArea'
import type { ReviewEvidenceField } from './InvoicePdfReview'
import { AlertTriangle, Check, CheckCircle2, ChevronDown, ChevronRight, Pencil, Save, Send, Settings, X } from 'lucide-react'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { toMinorUnits } from '@trada/ui/format'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { Field, NumericField, SelectField, TextAreaField } from '@trada/ui/form'
import { Modal } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { batchAttachmentFileUrl, type BatchItem, type BatchRevision, type FeishuConnectField, type FeishuPreview, type PdfExportField, type PdfExportSettings } from '../api/client'
import { SubmissionReviewPreview } from './SubmissionReviewPreview'
import { formatAmount } from './workbenchPresentation'

type EditableField = 'category' | 'amount' | 'invoiceType' | 'taxAmount' | 'note' | null
type ReviewDraft = { category: string; amount: string; invoiceType: '普通发票' | '增值税专用发票'; taxAmount: string; note: string }
const DEFAULT_PDF_EXPORT_SETTINGS: PdfExportSettings = {
  separator: '/',
  fields: ['sequence', 'filename', 'category', 'amount'],
}

function draftFor(item: BatchItem): ReviewDraft {
  return {
    category: item.classification_category ?? '',
    amount: item.amount_cents == null ? '' : (item.amount_cents / 100).toFixed(2),
    invoiceType: item.invoice_type ?? '普通发票',
    taxAmount: item.tax_amount_cents == null ? '' : (item.tax_amount_cents / 100).toFixed(2),
    note: item.note ?? '',
  }
}

function isDraftEqual(left: ReviewDraft, right: ReviewDraft) {
  return left.category === right.category && left.amount === right.amount && left.invoiceType === right.invoiceType && left.taxAmount === right.taxAmount && left.note === right.note
}

function isTypingTarget(target: EventTarget | null) {
  return target instanceof HTMLElement && (
    target.matches('input, select, textarea')
    || target.isContentEditable
    || Boolean(target.closest('[role="combobox"], [role="listbox"], [role="option"]'))
  )
}

function findNextUnreviewedItemId(
  list: BatchItem[],
  reviewed: ReadonlySet<string>,
  fromItemId: string | null,
  fallbackIndex = 0,
): string | null {
  if (!list.length) return null
  const foundIndex = fromItemId ? list.findIndex((item) => item.id === fromItemId) : -1
  const anchorIndex = foundIndex >= 0 ? foundIndex : Math.min(Math.max(0, fallbackIndex), list.length - 1)
  for (let offset = 1; offset <= list.length; offset += 1) {
    const candidate = list[(anchorIndex + offset) % list.length]
    if (candidate && candidate.id !== fromItemId && !reviewed.has(candidate.id)) return candidate.id
  }
  return null
}

const PDF_INFO_DEFAULT_MAX_CHARS = 28
const PDF_INFO_NOTE_MAX_CHARS = 100

function compactPdfLabel(value: string, max = PDF_INFO_DEFAULT_MAX_CHARS) {
  const clean = value.replace(/\s+/g, ' ').trim()
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean
}

function pdfFieldText(field: PdfExportField, item: BatchItem, index: number, exportDate: string) {
  const values: Record<PdfExportField, string> = {
    sequence: `序号 ${index + 1}`,
    reimbursement_date: `报销日期 ${exportDate}`,
    category: `类目 ${compactPdfLabel(item.classification_category ?? '待确认', PDF_INFO_DEFAULT_MAX_CHARS)}`,
    amount: item.amount_cents == null ? '金额 待补充' : `金额 ¥${(item.amount_cents / 100).toFixed(2)}`,
    filename: `文件 ${compactPdfLabel(item.original_filename, PDF_INFO_DEFAULT_MAX_CHARS)}`,
    note: `备注 ${compactPdfLabel(item.note || '无', PDF_INFO_NOTE_MAX_CHARS)}`,
  }
  return values[field]
}

function detailConnectFieldLabel(field: FeishuConnectField) {
  if (field.name.includes('（明细行）')) return field.name
  const arrowIndex = field.name.indexOf(' → ')
  if (arrowIndex !== -1) {
    const prefix = field.name.slice(0, arrowIndex).trim()
    const approvalName = field.name.slice(arrowIndex + 3).trim()
    return `${prefix}（明细行）→ ${approvalName}`
  }
  if (field.categories.length > 0) {
    return `${field.categories.join('、')}（明细行）→ ${field.name}`
  }
  return `${field.name}（明细行）`
}

function groupedConnectDisplay(field: FeishuConnectField) {
  const arrowIndex = field.name.indexOf(' → ')
  const rawPrefix = arrowIndex !== -1 ? field.name.slice(0, arrowIndex).trim() : field.name
  const approvalName = arrowIndex !== -1 ? field.name.slice(arrowIndex + 3).trim() : ''
  const groupPrefix = rawPrefix.replace(/ · 发票组 (\d+)/, ' · 组 $1')
  const isStale = Boolean(field.selectedInstanceCode && !field.options.some((option) => option.instanceCode === field.selectedInstanceCode))
  return { groupPrefix, approvalName, isStale }
}

function topLevelConnectFieldLabel(field: FeishuConnectField) {
  const base = field.required ? '整单关联审批' : '整单关联审批（选填）'
  const normalizedName = field.name.trim()
  if (!normalizedName || normalizedName === '关联审批' || normalizedName === '整单关联审批') return base
  return `${base} · ${normalizedName}`
}

export function SubmissionReviewModal({
  batchId,
  categories,
  connectionId = '',
  targetLabel = '',
  targetApprovalName = '',
  companyOptionId,
  connectSelections,
  reimbursementPurpose,
  workflowValues,
  error,
  isRevision = false,
  items,
  loadingConnection = false,
  onClose,
  onRetry,
  onClearError,
  onCompanyOptionChange,
  onConnectSelectionChange,
  onReimbursementPurposeChange,
  onWorkflowValueChange,
  onOpenWorkflowDefaults,
  onRerecognize,
  onSaveItem,
  onSubmit,
  open,
  preview,
  revision,
  submitting,
}: {
  batchId: string
  categories: string[]
  connectionId?: string
  targetLabel?: string
  targetApprovalName?: string
  companyOptionId: string
  connectSelections: Record<string, string>
  reimbursementPurpose: string
  workflowValues: Record<string, string>
  error: string
  isRevision?: boolean
  items: BatchItem[]
  loadingConnection?: boolean
  onRetry?: () => void
  onClose: () => void
  onClearError: () => void
  onCompanyOptionChange: (value: string) => void
  onConnectSelectionChange: (selectionKey: string, value: string) => void
  onReimbursementPurposeChange: (value: string) => void
  onWorkflowValueChange: (selectionKey: string, value: string) => void
  onOpenWorkflowDefaults?: () => void
  onRerecognize: (item: BatchItem, category: string) => Promise<BatchItem>
  onSaveItem: (item: BatchItem, input: { classification_category: string; amount: number; invoice_type: '普通发票' | '增值税专用发票'; tax_amount: number | null; note: string }) => Promise<BatchItem>
  onSubmit: (reviewedItemIds: string[]) => void
  open: boolean
  preview: FeishuPreview | null
  revision?: BatchRevision
  submitting: boolean
}) {
  const [currentItemId, setCurrentItemId] = useState<string | null>(null)
  const [activeEvidenceField, setActiveEvidenceField] = useState<ReviewEvidenceField | null>(null)
  const [reviewedIds, setReviewedIds] = useState<Set<string>>(new Set())
  const [editingField, setEditingField] = useState<EditableField>(null)
  const [draft, setDraft] = useState<ReviewDraft>({ category: '', amount: '', invoiceType: '普通发票', taxAmount: '', note: '' })
  const [baseline, setBaseline] = useState<ReviewDraft>({ category: '', amount: '', invoiceType: '普通发票', taxAmount: '', note: '' })
  const [modulePickerOpen, setModulePickerOpen] = useState(false)
  const [moduleCategory, setModuleCategory] = useState('')
  const [saving, setSaving] = useState(false)
  const [previewState, setPreviewState] = useState<{ itemId: string; status: 'loading' | 'ready' | 'error' }>({ itemId: '', status: 'loading' })
  const [localError, setLocalError] = useState('')
  const [topLevelConnectExpanded, setTopLevelConnectExpanded] = useState(false)
  const reviewRef = useRef<HTMLDivElement>(null)
  const leftScrollRef = useRef<HTMLDivElement>(null)
  const focusEvidenceField = useCallback((field: ReviewEvidenceField) => {
    setActiveEvidenceField(field)
    const group = reviewRef.current?.querySelector<HTMLElement>(`.submission-review__metadata [data-evidence-field="${field}"]`)
    const target = group?.querySelector<HTMLElement>('input:not(:disabled), button:not(:disabled)') ?? group
    target?.focus()
  }, [])
  const previewConnectionId = preview?.connectionId ?? ''
  const orderedItems = useMemo(() => items.map((item, originalIndex) => ({ item, originalIndex })).sort((left, right) => {
    const leftDate = left.item.invoice_date
    const rightDate = right.item.invoice_date
    if (leftDate && rightDate && leftDate !== rightDate) return leftDate.localeCompare(rightDate)
    if (leftDate !== rightDate) return leftDate ? -1 : 1
    return left.item.sort_order - right.item.sort_order
      || (left.item.upload_sequence ?? 0) - (right.item.upload_sequence ?? 0)
      || left.originalIndex - right.originalIndex
  }).map(({ item }) => item), [items])
  const orderedItemsRef = useRef(orderedItems)
  const reviewedIdsRef = useRef(reviewedIds)
  const resolvedIndex = currentItemId ? orderedItems.findIndex((item) => item.id === currentItemId) : -1
  const currentIndex = resolvedIndex >= 0 ? resolvedIndex : (orderedItems.length > 0 ? 0 : -1)
  const currentItem = currentIndex >= 0 ? orderedItems[currentIndex] ?? null : null
  const activeItemId = currentItem?.id ?? null
  const currentItemRef = useRef(currentItem)
  useLayoutEffect(() => {
    orderedItemsRef.current = orderedItems
    reviewedIdsRef.current = reviewedIds
    currentItemRef.current = currentItem
  }, [currentItem, orderedItems, reviewedIds])
  const previewStatus = previewState.itemId === activeItemId ? previewState.status : 'loading'
  const currentTaxMissing = currentItem?.invoice_type === '增值税专用发票' && currentItem.tax_amount_cents == null
  const handlePreviewStatus = useCallback((status: 'loading' | 'ready' | 'error', reportedItemId?: string) => {
    if (!activeItemId) return
    if (reportedItemId && reportedItemId !== activeItemId) return
    setPreviewState((previous) => previous.itemId === activeItemId && previous.status === status ? previous : { itemId: activeItemId, status })
  }, [activeItemId])
  const dirty = !isDraftEqual(draft, baseline)
  const mutationsDisabled = saving || loadingConnection || submitting
  const allReviewed = orderedItems.length > 0 && reviewedIds.size === orderedItems.length
  const requiredCompanyMissing = Boolean(preview?.companyField?.required && !companyOptionId)
  const visibleWorkflowFields = preview?.workflowFields?.filter((field) => !field.visibleWhen || field.visibleWhen.values.includes(workflowValues[field.visibleWhen.selectionKey] ?? '')) ?? []
  const missingRequiredWorkflowFields = visibleWorkflowFields.filter((field) => field.required && !workflowValues[field.selectionKey])
  const requiredWorkflowMissing = missingRequiredWorkflowFields.length > 0
  const receiptAccountVisible = Boolean(preview?.receiptAccount && (!preview.receiptAccount.visibleWhen || preview.receiptAccount.visibleWhen.values.includes(workflowValues[preview.receiptAccount.visibleWhen.selectionKey] ?? '')))
  const receiptAccountMissing = Boolean(receiptAccountVisible && preview?.receiptAccount?.required && !preview.receiptAccount.configured)
  const detailConnectFields = preview?.connectFields.filter((field) => field.placement === 'detailRow') ?? []
  const topLevelConnectFields = preview?.connectFields.filter((field) => field.placement === 'topLevel') ?? []
  const hasRequiredTopLevelConnect = topLevelConnectFields.some((field) => field.required)
  const hasSelectedTopLevelConnect = topLevelConnectFields.some((field) => Boolean(connectSelections[field.selectionKey]))
  const canCollapseTopLevelConnect = detailConnectFields.length > 0 && topLevelConnectFields.length > 0 && !hasRequiredTopLevelConnect && !hasSelectedTopLevelConnect
  const isTopLevelConnectExpanded = !canCollapseTopLevelConnect || topLevelConnectExpanded
  const missingRequiredConnectFields = preview?.connectFields.filter((field) => !field.groupId && field.required && !connectSelections[field.selectionKey]) ?? []
  const groupFields = preview?.connectFields.filter((field) => field.groupId) ?? []
  const incompleteGroup = groupFields.find((field) => (field.selectedInstanceCode && !field.options.some((option) => option.instanceCode === field.selectedInstanceCode))
    || (field.required && !field.selectedInstanceCode)
    || !groupFields.some((candidate) => candidate.groupId === field.groupId && candidate.selectedInstanceCode))
  const groupProblem = incompleteGroup ? `请在分类审核看板核对并绑定${incompleteGroup.name}` : preview?.unsupportedInvoiceGroups?.length ? `当前审批流程无法为这些发票组绑定单张审批：${preview.unsupportedInvoiceGroups.join('、')}` : ''
  const requiredConnectMissing = missingRequiredConnectFields.length > 0 || Boolean(groupProblem)
  const canSelectLatestConnectFields = missingRequiredConnectFields.length > 0 && missingRequiredConnectFields.every((field) => field.options.length > 0)
  const submitRequirements = [
    orderedItems.length - reviewedIds.size > 0 ? `核对剩余 ${orderedItems.length - reviewedIds.size} 张发票` : '',
    loadingConnection ? '等待所选飞书主体加载完成' : '',
    !connectionId ? '选择本次报销流程' : '',
    requiredCompanyMissing ? `选择${preview?.companyField?.name ?? '所属公司'}` : '',
    ...missingRequiredWorkflowFields.map((field) => `${field.options.length ? '选择' : '填写'}${field.categories.length ? `${field.categories.join('、')}的` : ''}${field.name}`),
    receiptAccountMissing ? `设置${preview?.receiptAccount?.name ?? '收款账户'}` : '',
    ...missingRequiredConnectFields.map((field) => `选择${field.name}`),
    groupProblem,
    dirty ? '保存或撤销当前发票修改' : '',
    saving ? '等待当前发票保存完成' : '',
    error ? '处理当前提交错误' : '',
    currentTaxMissing ? '填写当前增值税专用发票税额' : '',
  ].filter(Boolean)
  const pdfExportSettings = preview?.pdfExportSettings ?? DEFAULT_PDF_EXPORT_SETTINGS
  const exportDate = preview?.exportDate ?? new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(new Date())
  const pdfInfoText = currentItem
    ? pdfExportSettings.fields.map((field) => pdfFieldText(field, currentItem, currentIndex, exportDate)).join(` ${pdfExportSettings.separator} `) || '未配置信息项'
    : ''
  const trimmedPurpose = reimbursementPurpose.trim()
  const feishuReasonPreview = preview?.summary
    ? (trimmedPurpose ? `报销用途：${trimmedPurpose}\n\n${preview.summary}` : preview.summary)
    : ''
  const recognizedLabels = useMemo(() => currentItem ? [
    { label: '金额', value: formatAmount(currentItem.amount_cents) },
    { label: '发票类型', value: currentItem.invoice_type ?? '普通发票' },
    ...(currentItem.invoice_type === '增值税专用发票' ? [{ label: '税额', value: formatAmount(currentItem.tax_amount_cents) }] : []),
    { label: '类别', value: currentItem.classification_category || '待确认' },
    ...(currentItem.matched_item_type_keys?.length ? [{ label: '识别项目', value: currentItem.matched_item_type_keys.join('、') }] : []),
  ] : [], [currentItem])

  useEffect(() => {
    const dialog = reviewRef.current?.closest<HTMLElement>('[role="dialog"]')
    const nativeHeading = dialog?.querySelector<HTMLElement>(':scope > .modal-heading')
    if (!nativeHeading) return
    const hideNativeHeading = Boolean(open && preview && connectionId && preview.connectionId === connectionId)
    nativeHeading.hidden = hideNativeHeading
    return () => { nativeHeading.hidden = false }
  }, [connectionId, open, preview])

  useEffect(() => {
    if (!open || submitting || !error) return
    const dialog = reviewRef.current?.closest<HTMLElement>('[role="dialog"]')
    const active = document.activeElement
    // Disabling the submit button can leave keyboard focus on body after failure.
    // Restore the existing dialog's keyboard handling without stealing field focus.
    if (dialog && (active === document.body || (active instanceof HTMLButtonElement && active.disabled && dialog.contains(active)))) {
      dialog.focus({ preventScroll: true })
    }
  }, [error, open, submitting])

  const wasOpenRef = useRef(false)
  const activeConnectionIdRef = useRef('')
  useEffect(() => {
    const wasOpen = wasOpenRef.current
    const prevConnectionId = activeConnectionIdRef.current
    wasOpenRef.current = open
    if (!open) {
      activeConnectionIdRef.current = ''
      return
    }
    const openedNow = !wasOpen
    const switchedConnection = Boolean(prevConnectionId && previewConnectionId && prevConnectionId !== previewConnectionId)
    if (previewConnectionId) activeConnectionIdRef.current = previewConnectionId
    if (!openedNow && !switchedConnection) return
    setCurrentItemId(orderedItemsRef.current[0]?.id ?? null)
    setReviewedIds(new Set())
    setEditingField(null)
    setModulePickerOpen(false)
    setLocalError('')
    setTopLevelConnectExpanded(false)
  }, [open, previewConnectionId])

  const currentItemKey = currentItem
    ? JSON.stringify([currentItem.id, currentItem.classification_category, currentItem.amount_cents, currentItem.invoice_type, currentItem.tax_amount_cents, currentItem.note])
    : ''
  const firstCategory = categories[0] ?? ''
  useEffect(() => {
    const item = currentItemRef.current
    if (!item) return
    const next = draftFor(item)
    setActiveEvidenceField(null)
    setDraft(next)
    setBaseline(next)
    setEditingField(null)
    setModulePickerOpen(false)
    setModuleCategory(item.classification_category ?? firstCategory)
    setLocalError('')
  }, [currentItemKey, firstCategory])

  useEffect(() => {
    if (leftScrollRef.current) leftScrollRef.current.scrollTop = 0
  }, [currentItem?.id])

  useEffect(() => {
    if (!open) return
    function onKeyDown(event: KeyboardEvent) {
      if (isTypingTarget(event.target) || dirty || saving) return
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return
      event.preventDefault()
      const list = orderedItemsRef.current
      if (!list.length) return
      setCurrentItemId((prevId) => {
        const idx = prevId ? list.findIndex((item) => item.id === prevId) : 0
        const safeIdx = idx >= 0 ? idx : 0
        const nextIdx = event.key === 'ArrowUp' ? Math.max(0, safeIdx - 1) : Math.min(list.length - 1, safeIdx + 1)
        return list[nextIdx]?.id ?? prevId
      })
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [dirty, open, saving])

  async function saveDraft(confirmAfterSave = false) {
    const input = draft
    const targetItem = currentItem
    const savedIndex = currentIndex
    if (!targetItem || mutationsDisabled) return
    const parsedAmount = Number(input.amount)
    const parsedTaxAmount = input.taxAmount.trim() ? Number(input.taxAmount) : null
    if (!input.category) {
      setLocalError('请选择报销类目。')
      return
    }
    if (!input.amount.trim() || !Number.isFinite(parsedAmount) || parsedAmount < 0) {
      setLocalError('请输入有效的发票金额。')
      return
    }
    if (input.invoiceType === '增值税专用发票' && (parsedTaxAmount === null || !Number.isFinite(parsedTaxAmount) || parsedTaxAmount < 0)) {
      setLocalError('请输入有效的增值税专用发票税额。')
      return
    }
    const plannedReviewed = confirmAfterSave ? new Set([...reviewedIdsRef.current, targetItem.id]) : null
    const plannedNextItemId = plannedReviewed
      ? findNextUnreviewedItemId(orderedItemsRef.current, plannedReviewed, targetItem.id, savedIndex)
      : null
    setSaving(true)
    setLocalError('')
    try {
      const updated = await onSaveItem(targetItem, {
        classification_category: input.category,
        amount: parsedAmount,
        invoice_type: input.invoiceType,
        tax_amount: input.invoiceType === '增值税专用发票' ? parsedTaxAmount : null,
        note: input.note,
      })
      const next = draftFor(updated)
      setDraft(next)
      setBaseline(next)
      setEditingField(null)
      setModulePickerOpen(false)
      const nextReviewed = new Set(reviewedIdsRef.current)
      if (confirmAfterSave) nextReviewed.add(targetItem.id)
      else nextReviewed.delete(targetItem.id)
      setReviewedIds(nextReviewed)
      if (confirmAfterSave) {
        const latestItems = orderedItemsRef.current
        const plannedStillValid = plannedNextItemId
          && !nextReviewed.has(plannedNextItemId)
          && latestItems.some((item) => item.id === plannedNextItemId)
        const nextItemId = plannedStillValid
          ? plannedNextItemId
          : findNextUnreviewedItemId(latestItems, nextReviewed, targetItem.id, savedIndex)
        if (nextItemId) setCurrentItemId(nextItemId)
      }
    } catch (cause) {
      setLocalError(requestErrorMessage(cause, '保存发票信息失败'))
    } finally {
      setSaving(false)
    }
  }

  async function applyRecognitionModule() {
    if (mutationsDisabled) return
    if (!currentItem || !moduleCategory) {
      setLocalError('请选择要重新识别的类目。')
      return
    }
    setSaving(true)
    setLocalError('')
    try {
      const updated = await onRerecognize(currentItem, moduleCategory)
      const next = draftFor(updated)
      setDraft(next)
      setBaseline(next)
      setEditingField(null)
      setModulePickerOpen(false)
      setReviewedIds((current) => {
        const nextIds = new Set(current)
        nextIds.delete(currentItem.id)
        return nextIds
      })
    } catch (cause) {
      setLocalError(requestErrorMessage(cause, '重新识别发票失败'))
    } finally {
      setSaving(false)
    }
  }

  function confirmCurrent() {
    if (!currentItem || dirty || mutationsDisabled || previewStatus !== 'ready' || currentTaxMissing) {
      if (dirty) setLocalError('请先保存当前字段修改，再确认本张发票。')
      else if (currentTaxMissing) setLocalError('请先填写并保存当前增值税专用发票税额。')
      else if (previewStatus !== 'ready') setLocalError(previewStatus === 'error' ? '票面预览失败，无法确认本张发票。' : '请等待票面预览加载完成。')
      return
    }
    const nextReviewed = new Set(reviewedIds)
    nextReviewed.add(currentItem.id)
    setReviewedIds(nextReviewed)
    const nextItemId = findNextUnreviewedItemId(orderedItems, nextReviewed, currentItem.id, currentIndex)
    if (nextItemId) setCurrentItemId(nextItemId)
  }

  function selectLatestConnectFields() {
    for (const field of missingRequiredConnectFields) {
      const latest = field.options[0]
      if (latest) onConnectSelectionChange(field.selectionKey, latest.instanceCode)
    }
  }

  const reviewTitle = isRevision ? '重新提交：流程信息与发票核对' : '流程信息与发票核对'
  const submitLabel = isRevision ? '确认并重新提交原审批' : targetApprovalName ? `提交至「${targetApprovalName}」` : '确认并提交'
  const loadingSubmitLabel = isRevision ? '正在重新提交…' : '正在提交…'
  const nextUnreviewedItemId = findNextUnreviewedItemId(orderedItems, reviewedIds, currentItem?.id ?? null, currentIndex)
  const categoryBreakdown = useMemo(() => {
    const totals = new Map<string, { category: string; amountCents: number; invoiceCount: number }>()
    if (preview?.details?.length) {
      for (const detail of preview.details) {
        const key = detail.category || '未分类'
        const existing = totals.get(key)
        if (existing) {
          existing.amountCents += detail.amountCents
          existing.invoiceCount += detail.invoiceCount
        } else {
          totals.set(key, { category: key, amountCents: detail.amountCents, invoiceCount: detail.invoiceCount })
        }
      }
      return [...totals.values()]
    }
    for (const item of orderedItems) {
      const key = item.classification_category || '未分类'
      const existing = totals.get(key)
      const amount = item.amount_cents ?? 0
      if (existing) {
        existing.amountCents += amount
        existing.invoiceCount += 1
      } else {
        totals.set(key, { category: key, amountCents: amount, invoiceCount: 1 })
      }
    }
    return [...totals.values()]
  }, [orderedItems, preview?.details])
  const remainingUnreviewedCount = Math.max(0, orderedItems.length - reviewedIds.size)
  const currentReviewed = Boolean(currentItem && reviewedIds.has(currentItem.id))
  const submitDisabled = !allReviewed || receiptAccountMissing || requiredCompanyMissing || requiredWorkflowMissing || requiredConnectMissing || submitting || dirty || saving || Boolean(error) || loadingConnection || !connectionId
  const confirmDisabled = dirty || mutationsDisabled || previewStatus !== 'ready' || currentTaxMissing
  const primaryActionLabel = allReviewed
    ? (submitting ? loadingSubmitLabel : loadingConnection ? '正在加载报销流程…' : submitLabel)
    : currentReviewed
      ? `查看下一张未核对（剩余 ${remainingUnreviewedCount} 张）`
      : currentTaxMissing
        ? '请先补充税额'
        : previewStatus === 'loading'
          ? '正在加载票面…'
          : previewStatus === 'error'
            ? '票面预览失败'
            : remainingUnreviewedCount === 1
              ? '确认本张无误'
              : '确认本张并查看下一张'
  const primaryActionDisabled = allReviewed
    ? submitDisabled
    : currentReviewed
      ? (dirty || mutationsDisabled || !nextUnreviewedItemId)
      : confirmDisabled
  const handlePrimaryAction = () => {
    if (allReviewed) {
      onSubmit([...reviewedIds])
      return
    }
    if (currentReviewed) {
      if (nextUnreviewedItemId) setCurrentItemId(nextUnreviewedItemId)
      return
    }
    confirmCurrent()
  }

  const previewMatchesConnection = Boolean(preview && connectionId && preview.connectionId === connectionId)
  if (open && (!preview || !previewMatchesConnection)) {
    const selectedConnectionName = targetLabel || '所选报销流程'
    return <Modal className="submission-review-modal" mobilePresentation="sheet" open title={reviewTitle} onClose={onClose}>
      <ScrollArea className="submission-review-scroll-area" viewportClassName="submission-review" ref={reviewRef}>
        <section className="submission-review__connection" aria-label="本次审批连接">
          {connectionId ? <small role="status">{isRevision ? '沿原审批重新提交，审批连接和审批流程保持不变。' : `提交至：${selectedConnectionName}`}</small> : null}
        </section>
        {error ? <ErrorState message={error} action={onRetry ? <Button onClick={onRetry}>重新加载</Button> : undefined} /> : loadingConnection ? <LoadingState motif="sync" message="正在加载飞书提交信息…" /> : <p>请关闭窗口，在批次顶部选择报销流程。</p>}
        <Button onClick={onClose}>取消</Button>
      </ScrollArea>
    </Modal>
  }

  return <Modal className="submission-review-modal submission-review-modal--custom-header" closeOnBackdrop closeOnEscape hideCloseButton mobilePresentation="sheet" open={open && Boolean(preview)} title={reviewTitle} onClose={onClose}>
    {preview && currentItem ? <div className="submission-review" ref={reviewRef}>
      <div className="submission-review__titlebar">
        <h2>{reviewTitle}</h2>
        <section aria-label="提交条件" aria-live="polite" className={`submission-review__requirements${submitRequirements.length ? '' : ' submission-review__requirements--ready'}`} role="status">
          {submitRequirements.length ? <AlertTriangle aria-hidden="true" size={15} /> : <CheckCircle2 aria-hidden="true" size={15} />}
          <div className="submission-review__requirements-body">
            <strong>{submitRequirements.length ? `还差 ${submitRequirements.length} 项即可提交` : '提交条件已满足'}</strong>
            {submitRequirements.length ? <ul>{submitRequirements.map((requirement) => <li key={requirement}>{requirement}</li>)}</ul> : <span>{isRevision ? '可以确认并重新提交原飞书审批。' : '可以确认并提交到飞书。'}</span>}
          </div>
        </section>
        <IconButton className="icon-button--light submission-review__close" icon={<X aria-hidden="true" size={16} />} label="关闭弹窗" onClick={onClose} />
      </div>
      <div className="submission-review__header">
        {isRevision ? <section className="submission-review__connection" aria-label="本次审批连接">
          <div className="submission-review__revision-note" role="status"><small>沿原审批重新提交{revision?.serialNumber ? `（编号 ${revision.serialNumber}）` : ''}，审批连接和审批流程保持不变。</small>{revision?.returnReason ? <small>退回意见：{revision.returnReason}</small> : null}</div>
        </section> : null}
        <section aria-label="预览与提交操作" className="submission-review__preview-controls">
          <div className="submission-review__actions">
            <div className="submission-review__nav">
              <div className="submission-review__invoice-dots" aria-label="发票复核进度">{orderedItems.map((item, index) => <button aria-label={`查看第 ${index + 1} 张发票：${item.original_filename}`} className={index === currentIndex ? 'is-current' : reviewedIds.has(item.id) ? 'is-reviewed' : ''} key={item.id} type="button" onClick={() => { if (!dirty) setCurrentItemId(item.id); else setLocalError('请先保存或撤销当前字段修改，再切换发票。') }}>{reviewedIds.has(item.id) ? <Check aria-hidden="true" size={12} /> : index + 1}</button>)}</div>
              <span className="submission-review__reviewed-count">{reviewedIds.size} 张已核对</span>
              <small className="submission-review__keyboard-hint">使用键盘 ↑ / ↓ 切换发票</small>
            </div>
            <div className="submission-review__primary-action">
              <Button disabled={primaryActionDisabled} icon={allReviewed ? <Send size={14} /> : <Check size={14} />} loading={allReviewed && submitting} variant={allReviewed ? 'primary' : 'secondary'} onClick={handlePrimaryAction}>{primaryActionLabel}</Button>
            </div>
          </div>
        </section>
        {error || localError ? <ErrorState message={localError || error} action={<Button onClick={() => { setLocalError(''); onClearError() }}>关闭提示</Button>} /> : null}
      </div>

      <div className="submission-review__split">
        <ScrollArea className="submission-review__left-scroll-area" ref={leftScrollRef} viewportClassName="submission-review__left">
          <section className="submission-review__document" aria-label={`发票预览：${currentItem.original_filename}`}>
            <SubmissionReviewPreview activeEvidenceField={activeEvidenceField} evidenceTone={currentItem.amount_verification_status === 'mismatch' ? 'conflict' : currentItem.amount_verification_status === 'missing' ? 'warning' : 'match'} onEvidenceSelect={focusEvidenceField} batchId={batchId} currentIndex={currentIndex} infoBandText={pdfInfoText} items={orderedItems} onStatusChange={handlePreviewStatus} />
            <div className="submission-review__highlight-layer" aria-label="识别内容高亮">
              {recognizedLabels.map((entry) => <mark key={entry.label}><span>{entry.label}</span><strong>{entry.value}</strong></mark>)}
            </div>
            <div className="submission-review__recognize-action">
              <IconButton disabled={mutationsDisabled} icon={<Pencil aria-hidden="true" size={15} />} label="按指定类目重新识别" onClick={() => setModulePickerOpen((value) => !value)} />
            </div>
            {modulePickerOpen ? <div className="submission-review__module-picker">
              <SelectField ariaLabel="指定识别类目" disabled={mutationsDisabled} label="指定识别类目" options={categories.map((category) => ({ label: category, value: category }))} sortOptions={false} value={moduleCategory} onChange={setModuleCategory} />
              <Button disabled={mutationsDisabled || !moduleCategory} icon={<Pencil size={14} />} onClick={() => void applyRecognitionModule()}>{saving ? '正在重新应用…' : '按此类目重新识别并修改'}</Button>
            </div> : null}
          </section>

          <section className="submission-review__metadata" aria-label="Excel 明细">
            <header><div><strong>Excel 明细</strong><span>字段与“报销明细.xlsx”完全一致；点击报销类目、金额、发票类型、税额或备注可修改</span></div><b>{currentItem.original_filename}</b></header>
            <div className="submission-review__metadata-grid">
              <div><span>序号</span><strong>{currentIndex + 1}</strong></div>
              <div><span>发票名称</span><strong>{currentItem.original_filename}</strong></div>
              <div data-evidence-field="category" tabIndex={-1} onFocusCapture={() => setActiveEvidenceField('category')}>
                <span>报销类目</span>
                {editingField === 'category' ? <SelectField ariaLabel="修改报销类目" disabled={mutationsDisabled} label="修改报销类目" options={categories.map((category) => ({ label: category, value: category }))} sortOptions={false} value={draft.category} onChange={(value) => setDraft((current) => ({ ...current, category: value }))} /> : <button disabled={mutationsDisabled} type="button" onClick={() => setEditingField('category')}>{draft.category || '待确认'}</button>}
              </div>
              <div data-evidence-field="amount" tabIndex={-1} onFocusCapture={() => setActiveEvidenceField('amount')}>
                <span>金额</span>
                {editingField === 'amount' ? <NumericField allowNegative={false} disabled={mutationsDisabled} label="修改金额" suffix="元" value={draft.amount} onChange={(value) => setDraft((current) => ({ ...current, amount: value }))} /> : <button disabled={mutationsDisabled} type="button" onClick={() => setEditingField('amount')}>{formatAmount(toMinorUnits(draft.amount, 2))}</button>}
              </div>
              <div>
                <span>发票类型</span>
                {editingField === 'invoiceType' ? <SelectField ariaLabel="修改发票类型" disabled={mutationsDisabled} label="修改发票类型" options={[{ label: '普通发票', value: '普通发票' }, { label: '增值税专用发票', value: '增值税专用发票' }]} sortOptions={false} value={draft.invoiceType} onChange={(value) => setDraft((current) => ({ ...current, invoiceType: value as ReviewDraft['invoiceType'], taxAmount: value === '普通发票' ? '' : current.taxAmount }))} /> : <button disabled={mutationsDisabled} type="button" onClick={() => setEditingField('invoiceType')}>{draft.invoiceType}</button>}
              </div>
              <div data-evidence-field="taxAmount" tabIndex={-1} onFocusCapture={() => setActiveEvidenceField('taxAmount')}>
                <span>税额</span>
                {draft.invoiceType === '普通发票'
                  ? <strong>不适用</strong>
                  : editingField === 'taxAmount'
                    ? <NumericField allowNegative={false} disabled={mutationsDisabled} label="修改税额" suffix="元" value={draft.taxAmount} onChange={(value) => setDraft((current) => ({ ...current, taxAmount: value }))} />
                    : <button disabled={mutationsDisabled} type="button" onClick={() => setEditingField('taxAmount')}>{formatAmount(toMinorUnits(draft.taxAmount, 2))}</button>}
              </div>
              <div className="submission-review__metadata-note">
                <span>备注</span>
                {editingField === 'note' ? <Field disabled={mutationsDisabled} label="修改备注" maxLength={500} value={draft.note} onChange={(value) => setDraft((current) => ({ ...current, note: value }))} /> : <button disabled={mutationsDisabled} type="button" onClick={() => setEditingField('note')}>{draft.note || '无备注'}</button>}
              </div>
              {(preview.invoiceAttachments?.filter((entry) => entry.batch_item_id === currentItem.id).length ?? 0) > 0 ? (
                <div className="submission-review__metadata-note submission-review__metadata-attachments">
                  <span>发票附件</span>
                  <ul>
                    {preview.invoiceAttachments!.filter((entry) => entry.batch_item_id === currentItem.id).map((attachment) => (
                      <li key={attachment.id}>
                        <a href={batchAttachmentFileUrl(batchId, attachment.id)} rel="noreferrer" target="_blank">{attachment.original_filename}</a>
                        <small>{attachment.delivery === 'pdf' ? '合并入报销附件.pdf' : `独立上传：${attachment.upload_filename ?? attachment.original_filename}`}</small>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
            </div>
            {dirty || editingField ? <div className="submission-review__edit-actions"><Button disabled={mutationsDisabled || !dirty} icon={<Save size={14} />} loading={saving} variant="primary" onClick={() => void saveDraft()}>{saving ? '正在保存…' : '保存本张修改'}</Button>{dirty && previewStatus === 'ready' ? <Button disabled={mutationsDisabled} icon={<Check size={14} />} loading={saving} onClick={() => void saveDraft(true)}>{remainingUnreviewedCount === 1 ? '保存并确认无误' : '保存并确认下一张'}</Button> : null}<Button disabled={mutationsDisabled} onClick={() => { setDraft(baseline); setEditingField(null); setLocalError('') }}>撤销</Button></div> : null}
          </section>
        </ScrollArea>

        <ScrollArea className="submission-review__right-scroll-area" viewportClassName="submission-review__right">
          <section className="submission-review__batch-summary">
            <div className="submission-review__batch-total">
              <div className="submission-review__batch-total-head">
                <span>本次流程合计</span>
                <small>共 {preview.invoiceCount} 张发票</small>
              </div>
              <strong className="submission-review__batch-total-amount">{formatAmount(preview.totalAmountCents)}</strong>
              {categoryBreakdown.length ? <ul className="submission-review__category-breakdown" aria-label="各类目金额汇总">{categoryBreakdown.map((entry) => <li key={entry.category}><span>{entry.category}（{entry.invoiceCount} 张）</span><b>{formatAmount(entry.amountCents)}</b></li>)}</ul> : null}
            </div>
            <div><span>申请人</span><strong>{preview.feishuUserName || '飞书账号名称未配置'}</strong><small>{preview.connectionName}</small></div>
            <div><span>随审批提交</span><strong>{preview.attachments.join('、')}</strong></div>
          </section>

          {preview.invoiceAttachments?.length ? (
            <section className="submission-review__attachments" aria-label="随发票关联的附件">
              <strong>发票附件（{preview.invoiceAttachments.length}）</strong>
              <ul>
                {preview.invoiceAttachments.map((attachment) => (
                  <li key={attachment.id}>
                    {attachment.original_filename}
                    {' · '}
                    {attachment.delivery === 'pdf' ? '合并入报销附件.pdf' : `独立提交：${attachment.upload_filename ?? attachment.original_filename}`}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          {preview.itineraryAttachments?.length ? <section className="submission-review__attachments" aria-label="随飞书提交的其他附件"><strong>其他附件</strong><ul>{preview.itineraryAttachments.map((attachment) => <li key={attachment.id}>{attachment.original_filename}</li>)}</ul></section> : null}

          <section className="submission-review__connect-fields submission-review__purpose-field">
            <div>
              <TextAreaField disabled={mutationsDisabled} label="报销事由补充（选填）" maxLength={500} placeholder="这段文字会显示在飞书“报销事由”的最上方，仅用于说明本次报销的用途。" rows={3} value={reimbursementPurpose} onChange={onReimbursementPurposeChange} />
            </div>
            {feishuReasonPreview ? (
              <div aria-label="飞书报销事由预览" className="submission-review__reason-preview">
                <div className="submission-review__reason-preview-head">
                  <strong>发往飞书的「报销事由」预览</strong>
                  <small>提交时按此内容写入飞书审批</small>
                </div>
                <pre className="submission-review__reason-preview-body">{feishuReasonPreview}</pre>
              </div>
            ) : null}
          </section>

          {preview.companyField ? <section className="submission-review__connect-fields submission-review__company-field">
            {visibleWorkflowFields.length === 0 && onOpenWorkflowDefaults ? (
              <header>
                <strong>提交信息</strong>
                <TextAction aria-label={`设置${preview.connectionName}默认审批信息`} disabled={mutationsDisabled} icon={<Settings aria-hidden="true" size={14} />} onClick={onOpenWorkflowDefaults}>默认设置</TextAction>
              </header>
            ) : <strong>提交信息</strong>}
            <div><SelectField disabled={mutationsDisabled} emptyLabel={preview.companyField.options.length ? `请选择${preview.companyField.name}` : `当前流程没有可选的${preview.companyField.name}`} label={preview.companyField.name} options={preview.companyField.options} required={preview.companyField.required} sortOptions={false} value={companyOptionId} wrapOptionLabels onChange={onCompanyOptionChange} />{preview.companyField.options.length === 0 ? <small>当前飞书连接的审批定义未返回可选公司，请系统管理员重新读取并检查审批定义。</small> : null}</div>
          </section> : null}

          {visibleWorkflowFields.length ? <section className="submission-review__connect-fields submission-review__workflow-fields">
            <header>
              <strong>{preview.connectionName}审批信息</strong>
              {onOpenWorkflowDefaults && (preview.companyField || preview.workflowFields?.some((field) => field.placement === 'topLevel')) ? (
                <TextAction aria-label={`设置${preview.connectionName}默认审批信息`} disabled={mutationsDisabled} icon={<Settings aria-hidden="true" size={14} />} onClick={onOpenWorkflowDefaults}>默认设置</TextAction>
              ) : null}
            </header>
            {visibleWorkflowFields.map((field) => {
            const label = field.categories.length ? `${field.categories.join('、')}，${field.name}` : field.name
            return <div key={field.selectionKey}>{field.options.length
              ? <SelectField disabled={mutationsDisabled} emptyLabel={`请选择${field.name}`} label={label} options={field.options} required={field.required} sortOptions={false} value={workflowValues[field.selectionKey] ?? ''} wrapOptionLabels onChange={(value) => onWorkflowValueChange(field.selectionKey, value)} />
              : field.type === 'textarea'
                ? <TextAreaField disabled={mutationsDisabled} label={label} maxLength={2000} required={field.required} rows={3} value={workflowValues[field.selectionKey] ?? ''} onChange={(value) => onWorkflowValueChange(field.selectionKey, value)} />
              : <Field disabled={mutationsDisabled} inputMode={field.type === 'number' || field.type === 'amount' ? 'decimal' : undefined} label={label} required={field.required} type={field.type === 'date' ? 'date' : field.type === 'number' || field.type === 'amount' ? 'number' : 'text'} value={workflowValues[field.selectionKey] ?? ''} onChange={(value) => onWorkflowValueChange(field.selectionKey, value)} />}</div>
          })}</section> : null}

          {receiptAccountVisible && receiptAccountMissing ? <section className="submission-review__connect-fields"><strong>{preview.receiptAccount?.name}</strong><small>当前报销方式需要收款账户。请关闭本窗口后，在工作台右上角「收款账户」或侧栏「偏好设置」完成填写，再重新预览提交。</small></section> : null}

          {preview.connectFields.length ? (
            <section aria-label="关联审批" className="submission-review__connect-fields submission-review__connect-fields--structured">
              <header>
                <div>
                  <strong>关联审批</strong>
                  <small>已通过的关联审批可以重复使用，不会因之前提交过报销而失效。</small>
                </div>
                {canSelectLatestConnectFields ? (
                  <Button disabled={mutationsDisabled} onClick={selectLatestConnectFields}>选择每项最新一条</Button>
                ) : null}
              </header>

              {detailConnectFields.length > 0 ? (
                <div aria-label="明细行关联审批" className="submission-review__connect-subsection">
                  {detailConnectFields.map((field) => {
                    if (field.groupId) {
                      const { groupPrefix, approvalName, isStale } = groupedConnectDisplay(field)
                      const bound = Boolean(field.selectedInstanceCode && field.selectedLabel && !isStale)
                      return (
                        <div className="submission-review__connect-group-row" key={field.selectionKey}>
                          {bound ? (
                            <p className="submission-review__connect-group-summary">
                              <strong>{groupPrefix}</strong>
                              <span aria-hidden="true"> → </span>
                              <span>{field.selectedLabel}</span>
                            </p>
                          ) : isStale ? (
                            <p className="submission-review__connect-group-summary submission-review__connect-group-summary--missing">
                              <strong>{groupPrefix}</strong>
                              <span>已绑定的「{field.selectedLabel || field.selectedInstanceCode}」当前不可用，请关闭窗口在分类审核看板重新选择</span>
                            </p>
                          ) : (
                            <p className="submission-review__connect-group-summary submission-review__connect-group-summary--missing">
                              <strong>{groupPrefix}{approvalName ? `（${approvalName}）` : ''}</strong>
                              <span>未绑定审批，请关闭窗口并在分类审核看板为该组选择关联审批</span>
                            </p>
                          )}
                        </div>
                      )
                    }
                    const label = detailConnectFieldLabel(field)
                    return (
                      <div className="submission-review__connect-field-row" key={field.selectionKey}>
                        <SelectField
                          disabled={mutationsDisabled}
                          emptyLabel={field.options.length ? `请选择${field.name}` : `暂无已通过的${field.name}`}
                          label={label}
                          options={field.options.map((option) => ({ value: option.instanceCode, label: connectOptionLabel(option) }))}
                          required={field.required}
                          sortOptions={false}
                          value={connectSelections[field.selectionKey] ?? ''}
                          wrapOptionLabels
                          onChange={(value) => onConnectSelectionChange(field.selectionKey, value)}
                        />
                        {field.options.length === 0 ? <small>请先在飞书提交并通过对应审批，然后重新打开本窗口。</small> : field.loadWarning ? <small>{field.loadWarning}</small> : null}
                      </div>
                    )
                  })}
                </div>
              ) : null}

              {topLevelConnectFields.length > 0 ? (
                <div aria-label={hasRequiredTopLevelConnect ? '整单关联审批' : '整单关联审批（选填）'} className="submission-review__connect-top-level">
                  <div className="submission-review__connect-top-level-head">
                    <div>
                      <strong>{hasRequiredTopLevelConnect ? '整单关联审批' : '整单关联审批（选填）'}</strong>
                      <small>
                        {hasRequiredTopLevelConnect
                          ? '当前流程要求为整张报销单选择关联审批。'
                          : '适用于整张报销单共用的关联审批，如已在明细行关联可留空。'}
                      </small>
                    </div>
                    {canCollapseTopLevelConnect ? (
                      <TextAction
                        aria-expanded={isTopLevelConnectExpanded}
                        icon={isTopLevelConnectExpanded ? <ChevronDown aria-hidden="true" size={14} /> : <ChevronRight aria-hidden="true" size={14} />}
                        onClick={() => setTopLevelConnectExpanded((value) => !value)}
                      >
                        {isTopLevelConnectExpanded ? '收起' : '展开填写'}
                      </TextAction>
                    ) : null}
                  </div>
                  {isTopLevelConnectExpanded ? (
                    <div className="submission-review__connect-subsection">
                      {topLevelConnectFields.map((field) => {
                        const label = topLevelConnectFieldLabel(field)
                        return (
                          <div className="submission-review__connect-field-row" key={field.selectionKey}>
                            <SelectField
                              disabled={mutationsDisabled}
                              emptyLabel={field.options.length ? (field.required ? `请选择${field.name}` : '不关联（留空）') : `暂无已通过的${field.name}`}
                              label={label}
                              options={field.options.map((option) => ({ value: option.instanceCode, label: connectOptionLabel(option) }))}
                              required={field.required}
                              showEmptyOption={!field.required && field.options.length > 0}
                              sortOptions={false}
                              value={connectSelections[field.selectionKey] ?? ''}
                              wrapOptionLabels
                              onChange={(value) => onConnectSelectionChange(field.selectionKey, value)}
                            />
                            {field.options.length === 0 ? <small>请先在飞书提交并通过对应审批，然后重新打开本窗口。</small> : field.loadWarning ? <small>{field.loadWarning}</small> : null}
                          </div>
                        )
                      })}
                    </div>
                  ) : null}
                </div>
              ) : null}
            </section>
          ) : null}
        </ScrollArea>
      </div>
    </div> : null}
  </Modal>
}
