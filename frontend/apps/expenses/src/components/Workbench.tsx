import { InvoiceGroupApprovalModal } from './InvoiceGroupApprovalModal'
import { ScrollArea } from '@trada/ui/scrollArea'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { AlertCircle, AlertTriangle, ArrowDown, ArrowUp, Check, CheckCircle2, CirclePlus, FileText, Loader2, Paperclip, Pencil, RotateCw, Save, Send, Settings, Trash2, X, ZoomIn } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type CSSProperties, type SetStateAction } from 'react'
import { Button, CopyButton, IconButton, TextAction } from '@trada/ui/controls'
import { PageActions } from '@trada/ui/layout'
import { FileInput, NumericField, SelectField, TextAreaField, TextAreaControl } from '@trada/ui/form'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { WorkbenchFeishuTarget } from './WorkbenchFeishuTarget'
import { useBatchFeishuSelection } from './useBatchFeishuSelection'
import { useWorkbenchFeishuTargets } from './useWorkbenchFeishuTargets'
import { feishuSubmissionMessage, batchLabel, defaultBatchTitle, formatAmount } from './workbenchPresentation'
import { WorkbenchEmptyDetail } from './WorkbenchEmptyDetail'
import { ErrorState, InlineStatus, LoadingState, type InlineStatusState } from '@trada/ui/states'
import { batchAttachmentFileUrl, batchItemFileUrl, batchItemReadablePreviewUrl, createBatch, deleteBatch, deleteBatchAttachment, deleteBatchItem, fetchBatch, fetchBatches, fetchReceiptAccountSetting, isRuleWritePartialFailure, requestErrorStatus, previewFeishuSubmission, reconcileFeishuSubmission, recognizeMissingBatchItems, reclassifyItems, renameBatch, reorderItems, rerecognizeBatchItem, resolveException, saveFeishuWorkflowDefaults, saveReceiptAccountSetting, saveInvoiceGroups, type InvoiceGroupsChange, submitFeishuApproval, updateBatchItem, uploadBatchAttachments, uploadBatchItems, type BatchAttachment, type BatchItem, type BatchSummary, type Exception, type FeishuApprovalRecord, type FeishuPreview, type FeishuWorkflowDefaultsSetting, type ReceiptAccountSetting } from '../api/client'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { SubmissionReviewModal } from './SubmissionReviewModal'
import { WorkflowDefaultsModal } from './WorkflowDefaultsFields'
import { resolvePreviewWorkflowState } from './workflowDefaultsHelpers'
import { dispatchExpensesToast } from './toastEvents'
import { applyReclassificationResponse, dragSelectionItems, pointerFirstCollisionDetection, type WorkbenchBatchPayload } from './workbenchMove'
type BatchPayload = WorkbenchBatchPayload
import { AllCategoriesTab, CategoryContextMenu, CategoryFocusTab, CategoryGroup, DuplicateChoice, ExceptionResolver, InboxCategoryTab, NewInvoiceGroupDrop, ReviewItemContent } from './WorkbenchReviewComponents'
import { automaticDuplicateKeeper, buildDuplicateGroups, detailDraftAttemptKey, detailDraftFor, EMPTY_DETAIL_DRAFT, EMPTY_ITEMS, errorMessage, exportOrder, isLikelyItineraryFile, isSelectableCategory, mergeById, mergeFiles, noRefresh, noop, sameDetailDraft, totalAmount, usesReadablePdfPreview, visibleItems, withSortOrder, type DetailDraft } from './workbenchHelpers'
const MAX_USER_BATCH_COUNT = 6
const NEW_BATCH_TAB_VALUE = '__new_batch__'
const ALL_CATEGORIES_KEY = '__all__'
const INBOX_CATEGORY_KEY = '__inbox__'

function findOldestBatch(batches: BatchSummary[]): BatchSummary | null {
  if (!batches.length) return null
  return [...batches].sort((left, right) => left.created_at.localeCompare(right.created_at)
    || left.updated_at.localeCompare(right.updated_at)
    || left.id.localeCompare(right.id))[0] ?? null
}

export function Workbench({ categories, authUserId = null, isActive = true, syncNonce = 0, activeBatchId = null, readOnlyApproval = null, onActiveBatchChange = noop, onCloseReadOnly = noop, onDirtyChange, onRefresh = noRefresh }: { categories: string[]; authUserId?: string | null; currentUserName?: string; isActive?: boolean; syncNonce?: number; activeBatchId?: string | null; readOnlyApproval?: FeishuApprovalRecord | null; onActiveBatchChange?: (batchId: string | null) => void; onCloseReadOnly?: () => void; onDirtyChange?: (dirty: boolean) => void; onRefresh?: () => Promise<void> }) {
  const submissionStatusId = useId()
  const batchCacheRef = useRef<Map<string, BatchPayload>>(new Map())
  const [data, setRawData] = useState<BatchPayload | null>(null)
  const setData = useCallback((update: SetStateAction<BatchPayload | null>) => {
    setRawData((current) => {
      const next = typeof update === 'function' ? update(current) : update
      if (next) batchCacheRef.current.set(next.batch.id, next)
      return next
    })
  }, [])
  const [groupSaving, setGroupSaving] = useState(false)
  const groupSaveInFlight = useRef(false)
  const [bindingGroupId, setBindingGroupId] = useState<string | null>(null)
  const [batches, setBatches] = useState<BatchSummary[]>([])
  const [batchesLoading, setBatchesLoading] = useState(true)
  const [batchesError, setBatchesError] = useState('')
  const [batchesLoaded, setBatchesLoaded] = useState(false)
  const batchesLoadedRef = useRef(false)
  const [syncedNonce, setSyncedNonce] = useState(syncNonce)
  const wasActiveRef = useRef(isActive)
  const prevReadOnlyBatchIdRef = useRef<string | null>(readOnlyApproval?.batchId ?? null)
  const categoriesRef = useRef<HTMLDivElement>(null)
  const reviewRef = useRef<HTMLDivElement>(null)
  const detailRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const [editingTitle, setEditingTitle] = useState(false)
  const [titleDraft, setTitleDraft] = useState('')
  const [pendingBatchTitle, setPendingBatchTitle] = useState('')
  const [renamingBatch, setRenamingBatch] = useState(false)
  const [invoiceClassifyModalOpen, setInvoiceClassifyModalOpen] = useState(false)
  const [attachmentsModalOpen, setAttachmentsModalOpen] = useState(false)
  const [detailSaveStatus, setDetailSaveStatus] = useState<{ status: InlineStatusState; message?: string }>({ status: 'idle' })
  const [detailFieldErrors, setDetailFieldErrors] = useState<{ amount?: string; taxAmount?: string }>({})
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
  const [activeDragWidth, setActiveDragWidth] = useState(330)
  const [categoryMenu, setCategoryMenu] = useState<{ itemId: string; point: { x: number; y: number }; initialFocus: boolean } | null>(null)
  const categoryMenuTriggerRef = useRef<HTMLElement | null>(null)
  const [resolvingId, setResolvingId] = useState('')
  const [reordering, setReordering] = useState(false)
  const [feishuPreview, setFeishuPreview] = useState<FeishuPreview | null>(null)
  const [feishuReviewOpen, setFeishuReviewOpen] = useState(false)
  const [feishuConnectionId, setFeishuConnectionId] = useState('')
  const [feishuPreviewLoading, setFeishuPreviewLoading] = useState(false)
  const [feishuCompanyOptionId, setFeishuCompanyOptionId] = useState('')
  const [feishuConnectSelections, setFeishuConnectSelections] = useState<Record<string, string>>({})
  const [feishuReimbursementPurpose, setFeishuReimbursementPurpose] = useState('')
  const [feishuWorkflowValues, setFeishuWorkflowValues] = useState<Record<string, string>>({})
  const [feishuSubmitError, setFeishuSubmitError] = useState('')
  const [feishuSubmitting, setFeishuSubmitting] = useState(false)
  const [submissionUncertain, setSubmissionUncertain] = useState(false)
  const [reconciling, setReconciling] = useState(false)
  const submissionInFlight = useRef(false)
  const reconciliationInFlight = useRef(false)
  const uncertainSubmissionToast = useRef<string | false>(false)
  const [initialReceiptAccountCache] = useState(() => readCachedExpensesEndpoint<{ setting: ReceiptAccountSetting }>(authUserId, '/api/feishu/receipt-account')?.data.setting ?? null)
  const [receiptAccountOpen, setReceiptAccountOpen] = useState(false)
  const [receiptAccountValue, setReceiptAccountValue] = useState(() => initialReceiptAccountCache?.value ?? '')
  const [receiptAccountConfigured, setReceiptAccountConfigured] = useState<boolean | null>(() => initialReceiptAccountCache ? Boolean(initialReceiptAccountCache.configured) : null)
  const receiptAccountLoadedRef = useRef(Boolean(initialReceiptAccountCache))
  const [receiptAccountLoading, setReceiptAccountLoading] = useState(false)
  const [receiptAccountSaving, setReceiptAccountSaving] = useState(false)
  const [receiptAccountError, setReceiptAccountError] = useState('')
  const [workflowDefaultsOpen, setWorkflowDefaultsOpen] = useState(false)
  const [workflowDefaultsSaving, setWorkflowDefaultsSaving] = useState(false)
  const [workflowDefaultsError, setWorkflowDefaultsError] = useState('')
  const [batchAuthoritative, setBatchAuthoritative] = useState(false)
  const [authoritativeFetchFailed, setAuthoritativeFetchFailed] = useState(false)
  const [deletingBatchId, setDeletingBatchId] = useState('')
  const [deletingItemId, setDeletingItemId] = useState('')
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set())
  const [mobilePane, setMobilePane] = useState<'categories' | 'review' | 'detail'>('review')
  const [focusedCategoryName, setFocusedCategoryName] = useState(ALL_CATEGORIES_KEY)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewFailedIds, setPreviewFailedIds] = useState<Set<string>>(new Set())
  const [previewRetryTokens, setPreviewRetryTokens] = useState<Record<string, number>>({})
  const [detailDraft, setDetailDraft] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [detailBaseline, setDetailBaseline] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [savingDetail, setSavingDetail] = useState(false)
  const refreshSequence = useRef(0)
  const batchUploadInFlightRef = useRef(false)
  const failedDetailAutoSaveKeyRef = useRef('')
  const selectedItemIdRef = useRef<string | null>(null)
  const feishuPreviewRequestSequence = useRef(0)
  const feishuConnectionIdRef = useRef('')
  const requestedBatchId = readOnlyApproval?.batchId ?? activeBatchId
  const activeBatchIdRef = useRef(requestedBatchId)
  const [targetBatchId, setTargetBatchId] = useState(requestedBatchId)
  const [hasPresentedWorkbench, setHasPresentedWorkbench] = useState(false)
  const { confirm, confirmDialog } = useConfirmDialog()
  const targetBatchSummary = useMemo(
    () => (targetBatchId ? batches.find((entry) => entry.id === targetBatchId) : undefined),
    [batches, targetBatchId],
  )
  const workflowTarget = useWorkbenchFeishuTargets(data?.batch ?? targetBatchSummary, Boolean(readOnlyApproval))
  const targetSelection = useBatchFeishuSelection({ batch: data?.batch, activeBatchId: activeBatchIdRef, uploadInFlight: batchUploadInFlightRef,
    blocked: () => batchMutationsBlocked || detailDirty || feishuReviewOpen || Boolean(data?.batch.feishuRevision),
    onSaved: (batch, created) => {
      if (created) { activeBatchIdRef.current = batch.id; setTargetBatchId(batch.id); setData({ batch, items: [], attachments: [], exceptions: [] }); setBatchAuthoritative(true); onActiveBatchChange(batch.id) }
      else setData((current) => current?.batch.id === batch.id ? { ...current, batch } : current)
      workflowTarget.reload(); setUploadCategory(''); closeSubmissionReview(); setFeishuCompanyOptionId(''); setFeishuConnectSelections({}); setFeishuWorkflowValues({}); void loadBatches(true)
    },
    onFailure: async (batch, created) => {
      if (created) { activeBatchIdRef.current = batch.id; setTargetBatchId(batch.id); onActiveBatchChange(batch.id) }
      await refreshBatch(batch.id)
    },
  })
  const targetSaving = targetSelection.saving
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor))
  const items = data ? data.items : EMPTY_ITEMS
  const attachments = data?.attachments ?? []
  const openExceptions = useMemo(() => data?.exceptions.filter((exception) => exception.status === 'open') ?? [], [data])
  const duplicateGroups = useMemo(() => buildDuplicateGroups(items), [items])
  const duplicateMemberIds = useMemo(() => new Set(duplicateGroups.flatMap((group) => group.members.map((item) => item.id))), [duplicateGroups])
  const standaloneOpenExceptions = useMemo(() => openExceptions.filter((exception) => !duplicateMemberIds.has(exception.batch_item_id)), [duplicateMemberIds, openExceptions])
  const reviewItems = useMemo(() => visibleItems(items), [items])
  const pendingItems = reviewItems.filter((item) => item.classification_status === 'exception')
  const expenseTypes = targetSaving ? undefined : workflowTarget.expenseTypes
  const selectableCategories = useMemo(
    () => [...new Set((expenseTypes?.labels ?? []).filter(isSelectableCategory))],
    [expenseTypes],
  )
  const itemCategoryNames = useMemo(
    () => [...new Set(reviewItems.filter((item) => item.classification_status !== 'exception').map((item) => item.classification_category).filter((value): value is string => value !== null && isSelectableCategory(value)))],
    [reviewItems],
  )
  const expenseTypesResolved = Boolean(expenseTypes && !expenseTypes.error)
  const categoryNames = useMemo(() => readOnlyApproval
    ? itemCategoryNames
    : selectableCategories, [itemCategoryNames, readOnlyApproval, selectableCategories])
  const boardCategoryNames = useMemo(
    () => (readOnlyApproval || expenseTypesResolved ? categoryNames : itemCategoryNames),
    [categoryNames, expenseTypesResolved, itemCategoryNames, readOnlyApproval],
  )
  const currentUploadCategory = selectableCategories.includes(uploadCategory) ? uploadCategory : ''
  const occupiedCategoryNames = useMemo(() => boardCategoryNames.filter((category) => reviewItems.some((item) => item.classification_status !== 'exception' && item.classification_category === category)), [boardCategoryNames, reviewItems])
  const inboxItems = useMemo(() => reviewItems.filter((item) => (
    item.classification_status === 'exception'
    || !isSelectableCategory(item.classification_category ?? '')
    || ((readOnlyApproval || expenseTypesResolved) && !categoryNames.includes(item.classification_category ?? ''))
  )), [categoryNames, expenseTypesResolved, readOnlyApproval, reviewItems])
  const focusedCategory = focusedCategoryName === ALL_CATEGORIES_KEY || focusedCategoryName === INBOX_CATEGORY_KEY
    ? focusedCategoryName
    : categoryNames.includes(focusedCategoryName) ? focusedCategoryName : ALL_CATEGORIES_KEY
  const exportItems = useMemo(() => visibleItems(items), [items])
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
  const activeDragItems = activeDragItemId ? dragSelectionItems(reviewItems, selectedItemIds, activeDragItemId) : []
  const categoryMenuItem = categoryMenu ? items.find((item) => item.id === categoryMenu.itemId) ?? null : null
  const categoryMenuItems = categoryMenuItem ? reviewItems.filter((item) => item.kind === 'invoice' && (selectedItemIds.has(categoryMenuItem.id) ? selectedItemIds.has(item.id) : item.id === categoryMenuItem.id)) : []
  const hasPersistedDeletion = items.some((item) => item.classification_status === 'deleting')
  const movingCurrentBatch = items.some((item) => movingIds.has(item.id))
  const itineraryMutationPending = itineraryFiles.length > 0 || uploadingItineraries || Boolean(deletingAttachmentId)
  const receiptPending = submissionUncertain || data?.batch.status === 'submit_unknown' || data?.batch.status === 'resubmit_unknown' || data?.batch.status === 'exporting'
  const submissionLocked = receiptPending || feishuSubmitting || reconciling
  const batchMutationsBlocked = groupSaving || targetSaving || Boolean(data) && (submissionLocked || Boolean(readOnlyApproval) || !batchAuthoritative || loading || uploading || uploadingItineraries || hasPersistedDeletion || movingCurrentBatch || Boolean(deletingItemId) || Boolean(deletingAttachmentId))
  const selectedItemDeleting = selectedItem?.classification_status === 'deleting'
  const detailDirty = Boolean(selectedItem && !sameDetailDraft(detailDraft, detailBaseline))
  const exportBlocked = batchMutationsBlocked || detailDirty || files.length > 0 || itineraryMutationPending || uploading || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || pendingItems.length > 0 || openExceptions.length > 0 || duplicateGroups.length > 0 || unconfirmedItems.length > 0 || missingAmountItems.length > 0 || exportItems.length === 0

  function focusCategory(category: string) { setFocusedCategoryName(category) }
  function setItems(update: SetStateAction<BatchItem[]>) { setData((current) => current ? { ...current, items: typeof update === 'function' ? update(current.items) : update } : current) }
  function clearFiles() { setFiles([]); setUploadCategory('') }
  function removePendingFile(target: File) {
    setFiles((current) => current.filter((file) => file !== target))
  }
  function clearItineraryFiles() { setItineraryFiles([]) }
  function selectReimbursementFiles(selectedFiles: File[]) {
    const selectedItineraries = selectedFiles.filter(isLikelyItineraryFile)
    const selectedInvoices = selectedFiles.filter((file) => !isLikelyItineraryFile(file))
    if (selectedInvoices.length) {
      setFiles((current) => mergeFiles(current, selectedInvoices))
    }
    if (selectedItineraries.length) {
      const attachmentsToUpload = mergeFiles(itineraryFiles, selectedItineraries)
      selectAndUploadItineraries(attachmentsToUpload)
    }
  }
  useEffect(() => {
    if (selectedItemId && !selectedItem) setSelectedItemId(null)
  }, [selectedItem, selectedItemId])
  useEffect(() => {
    if (focusedCategoryName !== ALL_CATEGORIES_KEY && focusedCategoryName !== INBOX_CATEGORY_KEY && !categoryNames.includes(focusedCategoryName)) setFocusedCategoryName(ALL_CATEGORIES_KEY)
  }, [categoryNames, focusedCategoryName])
  useEffect(() => { feishuConnectionIdRef.current = feishuConnectionId }, [feishuConnectionId])
  useEffect(() => { selectedItemIdRef.current = selectedItemId }, [selectedItemId])
  useEffect(() => {
    const available = new Set(reviewItems.filter((item) => item.kind === 'invoice' && item.classification_status !== 'deleting').map((item) => item.id))
    setSelectedItemIds((current) => new Set([...current].filter((id) => available.has(id))))
  }, [reviewItems])
  useEffect(() => {
    if (!isActive || !selectedItemId) return
    const frame = requestAnimationFrame(() => {
      const trigger = [...document.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')].find((button) => button.dataset.workbenchItemId === selectedItemId)
      trigger?.closest<HTMLElement>('.workbench-item')?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
    })
    return () => cancelAnimationFrame(frame)
  }, [isActive, selectedItemId])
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
      if (focusedCategory !== ALL_CATEGORIES_KEY && focusedCategory !== INBOX_CATEGORY_KEY && item?.classification_status !== 'exception' && item?.classification_category && isSelectableCategory(item.classification_category)) focusCategory(item.classification_category)
      const nextDraft = item ? detailDraftFor(item) : EMPTY_DETAIL_DRAFT
      setDetailDraft(nextDraft)
      setDetailBaseline(nextDraft)
      if (itemId) setMobilePane('detail')
      if (!itemId) setPreviewOpen(false)
      afterSelect?.()
    }
    if (itemId === selectedItemId) {
      completeSelection()
      return
    }
    discardDirtyDetailBefore(completeSelection)
  }
  const loadBatches = useCallback(async (silent = false) => {
    const showLoading = !silent && !batchesLoadedRef.current
    if (showLoading) setBatchesLoading(true)
    if (!silent) setBatchesError('')
    try {
      const sorted = [...(await fetchBatches()).batches].sort((left, right) => right.updated_at.localeCompare(left.updated_at) || right.id.localeCompare(left.id))
      setBatches(sorted)
      setBatchesError('')
    } catch (cause) {
      if (!silent || !batchesLoadedRef.current) {
        setBatches([])
        setBatchesError(errorMessage(cause, '已有批次加载失败'))
      }
    } finally {
      if (showLoading) setBatchesLoading(false)
      batchesLoadedRef.current = true
      setBatchesLoaded(true)
    }
  }, [])
  const refreshBatch = useCallback(async (batchId: string, options?: { silent?: boolean }) => {
    const silent = options?.silent ?? false
    const sequence = ++refreshSequence.current
    if (!silent) setLoading(true)
    setAuthoritativeFetchFailed(false)
    setError('')
    try {
      let latest = await fetchBatch(batchId)
      if (latest.items.some((item) => item.media_type === 'application/pdf' && item.recognition_method === 'none')) latest = await recognizeMissingBatchItems(batchId)
      batchCacheRef.current.set(batchId, latest)
      if (sequence !== refreshSequence.current) return false
      setRawData((current) => (current && JSON.stringify(current) === JSON.stringify(latest) ? current : latest))
      setBatchAuthoritative(true)
      return true
    } catch (cause) {
      if (sequence !== refreshSequence.current) return false
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(true)
      setError(`${errorMessage(cause, '加载完整批次失败')}；当前批次操作保持禁用。`)
      return false
    } finally { if (sequence === refreshSequence.current && !silent) setLoading(false) }
  }, [])
  useEffect(() => { activeBatchIdRef.current = requestedBatchId; setTargetBatchId(requestedBatchId) }, [requestedBatchId])
  useEffect(() => { if (data) setHasPresentedWorkbench(true) }, [data])
  useEffect(() => { void loadBatches() }, [loadBatches])
  const refreshReceiptAccountSummary = useCallback(() => {
    if (readOnlyApproval) return
    void Promise.resolve(fetchReceiptAccountSetting()).then((result) => {
      if (!result?.setting) return
      receiptAccountLoadedRef.current = true
      setReceiptAccountValue(result.setting.value)
      setReceiptAccountConfigured(Boolean(result.setting.configured))
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/receipt-account', result)
    }).catch(() => {
      if (!receiptAccountLoadedRef.current) setReceiptAccountConfigured(null)
    })
  }, [authUserId, readOnlyApproval])
  useEffect(() => {
    refreshReceiptAccountSummary()
  }, [refreshReceiptAccountSummary])
  useEffect(() => {
    const wasActive = wasActiveRef.current
    wasActiveRef.current = isActive
    if (!wasActive && isActive && batchesLoadedRef.current) {
      void loadBatches(true)
      refreshReceiptAccountSummary()
    }
  }, [isActive, loadBatches, refreshReceiptAccountSummary])
  useEffect(() => {
    if (syncNonce === syncedNonce) return
    let active = true
    if (readOnlyApproval) batchCacheRef.current.clear()
    void loadBatches(true).finally(() => {
      if (active) setSyncedNonce(syncNonce)
    })
    return () => { active = false }
  }, [loadBatches, readOnlyApproval, syncNonce, syncedNonce])
  useEffect(() => {
    const prevReadOnlyId = prevReadOnlyBatchIdRef.current
    prevReadOnlyBatchIdRef.current = readOnlyApproval?.batchId ?? null
    if (prevReadOnlyId && !readOnlyApproval && data?.batch.id === prevReadOnlyId) {
      setRawData(null)
      setBatchAuthoritative(false)
    }
  }, [data?.batch.id, readOnlyApproval])
  useEffect(() => {
    if (!batchesLoaded || syncNonce !== syncedNonce) return
    if (!requestedBatchId || activeBatchIdRef.current !== requestedBatchId) return
    const openFromCacheOrFetch = (batchId: string) => {
      const cached = batchCacheRef.current.get(batchId)
      if (cached) {
        setRawData(cached)
        setBatchAuthoritative(true)
        setAuthoritativeFetchFailed(false)
        setLoading(false)
        void refreshBatch(batchId, { silent: true })
      } else {
        void refreshBatch(batchId)
      }
    }
    if (readOnlyApproval) { if (data?.batch.id !== requestedBatchId) openFromCacheOrFetch(requestedBatchId); return }
    if (batchesError) { if (data?.batch.id !== requestedBatchId) openFromCacheOrFetch(requestedBatchId); return }
    if (!batches.some((batch) => batch.id === requestedBatchId)) {
      if (data?.batch.id === requestedBatchId) return
      onActiveBatchChange(null); setTargetBatchId(null); setData(null); setBatchAuthoritative(false); return
    }
    if (data?.batch.id !== requestedBatchId) openFromCacheOrFetch(requestedBatchId)
  }, [batches, batchesError, batchesLoaded, data?.batch.id, onActiveBatchChange, readOnlyApproval, refreshBatch, requestedBatchId, syncNonce, syncedNonce])
  function openBatch(batchId: string) {
    if (targetSaving || submissionLocked || movingCurrentBatch || deletingItemId || deletingBatchId || uploading || uploadingItineraries || deletingAttachmentId) return
    discardPendingItinerariesBefore(() => discardDirtyDetailBefore(() => {
      setError('')
      if (batchId === activeBatchId && data?.batch.id === batchId) { void refreshBatch(batchId, { silent: true }); return }
      activeBatchIdRef.current = batchId
      setTargetBatchId(batchId)
      refreshSequence.current += 1
      const cached = batchCacheRef.current.get(batchId)
      setSelectedItemId(null)
      setSelectedItemIds(new Set())
      setPreviewOpen(false)
      setEditingTitle(false)
      setTitleDraft('')
      setPendingBatchTitle('')
      setAttachmentsModalOpen(false)
      clearFiles()
      clearItineraryFiles()
      if (cached) {
        setRawData(cached)
        setBatchAuthoritative(true)
        setAuthoritativeFetchFailed(false)
        setLoading(false)
        onActiveBatchChange(batchId)
        void refreshBatch(batchId, { silent: true })
        return
      }
      setRawData(null)
      setBatchAuthoritative(false)
      setAuthoritativeFetchFailed(false)
      setLoading(true)
      onActiveBatchChange(batchId)
    }))
  }
  function resetToNewBatchState() {
    activeBatchIdRef.current = null
    setTargetBatchId(null)
    refreshSequence.current += 1
    setRawData(null)
    setSelectedItemId(null)
    setSelectedItemIds(new Set())
    setPreviewOpen(false)
    setEditingTitle(false)
    setTitleDraft('')
    setPendingBatchTitle('')
    setInvoiceClassifyModalOpen(false)
    setAttachmentsModalOpen(false)
    clearFiles()
    clearItineraryFiles()
    setError('')
    setBatchAuthoritative(false)
    setAuthoritativeFetchFailed(false)
    setMobilePane('review')
    onActiveBatchChange(null)
  }
  async function confirmAndEvictOldestBatchIfNeeded() {
    if (batches.length < MAX_USER_BATCH_COUNT) return true
    const oldest = findOldestBatch(batches)
    if (!oldest) return true
    const oldestLabel = batchLabel(oldest)
    const confirmed = await confirm({
      title: `未提交批次已达上限（${MAX_USER_BATCH_COUNT} 个）`,
      message: `当前账号已有 ${batches.length} 个未提交报销批次。继续新建批次将自动删除最旧批次“${oldestLabel}”。`,
      impact: ['该最旧批次中的全部发票、附件与分类记录将被永久删除且无法恢复。', '点击取消将保留全部现有批次。'],
      confirmLabel: '删除最旧批次并新建',
    })
    if (!confirmed) return false
    setDeletingBatchId(oldest.id)
    setError('')
    try {
      await deleteBatch(oldest.id)
      batchCacheRef.current.delete(oldest.id)
      setBatches((current) => current.filter((entry) => entry.id !== oldest.id))
      if (activeBatchIdRef.current === oldest.id || data?.batch.id === oldest.id) {
        activeBatchIdRef.current = null
        setTargetBatchId(null)
        setRawData(null)
        setBatchAuthoritative(false)
        setAuthoritativeFetchFailed(false)
        onActiveBatchChange(null)
      }
      dispatchExpensesToast(`已自动删除最旧批次“${oldestLabel}”。`, 'info')
      return true
    } catch (cause) {
      setError(errorMessage(cause, '自动删除最旧批次失败'))
      return false
    } finally {
      setDeletingBatchId('')
    }
  }
  function startNewBatch() {
    if (targetSaving || submissionLocked || movingCurrentBatch || deletingItemId || deletingBatchId || uploading || uploadingItineraries || deletingAttachmentId) return
    discardPendingItinerariesBefore(() => discardDirtyDetailBefore(() => {
      if (batches.length < MAX_USER_BATCH_COUNT) {
        resetToNewBatchState()
        return
      }
      void confirmAndEvictOldestBatchIfNeeded().then((proceed) => {
        if (proceed) resetToNewBatchState()
      })
    }))
  }
  const saveDetail = useCallback(async (confirmInformation = false) => {
    if (!data || !selectedItem || savingDetail || batchMutationsBlocked || selectedItemDeleting) return
    const batchId = data.batch.id
    const itemId = selectedItem.id
    const itemName = selectedItem.original_filename
    const draftToSave = detailDraft
    const parsedAmount = draftToSave.amount.trim() ? Number(draftToSave.amount) : null
    const parsedTaxAmount = draftToSave.taxAmount.trim() ? Number(draftToSave.taxAmount) : null
    if (detailDraft.amount.trim() && (!Number.isFinite(parsedAmount) || parsedAmount! < 0)) {
      setDetailFieldErrors({ amount: '请输入有效的发票金额。' })
      setDetailSaveStatus({ status: 'error', message: '金额格式无效' })
      return
    }
    if (parsedAmount === null) {
      setDetailFieldErrors({ amount: '请填写发票金额。' })
      setDetailSaveStatus({ status: 'error', message: '请填写发票金额' })
      return
    }
    if (!detailDraft.category || (detailDraft.category !== detailBaseline.category && !selectableCategories.includes(detailDraft.category))) { setError('请选择报销类目。'); return }
    if (detailDraft.invoiceType === '增值税专用发票' && (parsedTaxAmount === null || !Number.isFinite(parsedTaxAmount) || parsedTaxAmount < 0)) {
      setDetailFieldErrors({ taxAmount: '请填写有效的增值税专用发票税额。' })
      setDetailSaveStatus({ status: 'error', message: '税额格式无效' })
      return
    }
    setDetailFieldErrors({})
    setSavingDetail(true); setError('')
    setDetailSaveStatus({ status: 'saving', message: '正在保存…' })
    try {
      const response = await updateBatchItem(batchId, itemId, { classification_category: draftToSave.category, amount: parsedAmount, invoice_type: draftToSave.invoiceType, tax_amount: draftToSave.invoiceType === '增值税专用发票' ? parsedTaxAmount : null, note: draftToSave.note, ...(confirmInformation ? { confirm_information: true as const } : {}) })
      setData((current) => current ? applyReclassificationResponse(current, response) : current)
      failedDetailAutoSaveKeyRef.current = ''
      if (selectedItemIdRef.current === itemId) setDetailBaseline(draftToSave)
      if (confirmInformation) {
        dispatchExpensesToast(`已确认“${itemName}”的票面信息。`, 'success')
        setDetailSaveStatus({ status: 'saved', message: '已确认票面信息' })
      } else {
        setDetailSaveStatus({ status: 'saved', message: `已自动保存“${itemName}”的改动。` })
      }
      const next = confirmInformation ? exportItems.find((item) => item.id !== itemId && item.requires_manual_review && !item.information_confirmed) : undefined
      if (next && selectedItemIdRef.current === itemId) {
        const nextDraft = detailDraftFor(next)
        setSelectedItemId(next.id)
        setDetailDraft(nextDraft)
        setDetailBaseline(nextDraft)
      }
    } catch (cause) {
      failedDetailAutoSaveKeyRef.current = detailDraftAttemptKey(itemId, draftToSave)
      const message = errorMessage(cause, '保存发票信息失败')
      setDetailSaveStatus({ status: 'error', message })
      if (confirmInformation) setError(message)
    }
    finally { setSavingDetail(false) }
  }, [batchMutationsBlocked, data, detailBaseline.category, detailDraft, exportItems, savingDetail, selectableCategories, selectedItem, selectedItemDeleting])
  useEffect(() => {
    if (!detailDirty || savingDetail || batchMutationsBlocked || selectedItemDeleting || !selectedItem || failedDetailAutoSaveKeyRef.current === detailDraftAttemptKey(selectedItem.id, detailDraft)) return
    const timer = window.setTimeout(() => { void saveDetail(false) }, 700)
    return () => window.clearTimeout(timer)
  }, [batchMutationsBlocked, detailDirty, detailDraft, saveDetail, savingDetail, selectedItem, selectedItemDeleting])
  async function upload() {
    if (files.length === 0 || loading || uploadingItineraries || batchUploadInFlightRef.current || (data && batchMutationsBlocked)) return
    let batch = data?.batch
    if (!batch && !(await confirmAndEvictOldestBatchIfNeeded())) return
    batchUploadInFlightRef.current = true; setUploading(true); setError('')
    try {
      if (!batch) {
        const createdBatch = (await createBatch(pendingBatchTitle || defaultBatchTitle())).batch
        batch = createdBatch
        setPendingBatchTitle('')
        activeBatchIdRef.current = createdBatch.id
        setTargetBatchId(createdBatch.id)
        setData({ batch: createdBatch, items: [], attachments: [], exceptions: [] })
        setBatches((current) => [{ ...createdBatch, item_count: 0, attachment_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      }
      const originatingBatchId = batch.id
      const response = currentUploadCategory
        ? await uploadBatchItems(originatingBatchId, files, currentUploadCategory)
        : await uploadBatchItems(originatingBatchId, files)
      if (activeBatchIdRef.current !== originatingBatchId) return
      const detectedAttachments = response.attachments ?? []
      setData((current) => current?.batch.id === originatingBatchId ? { ...current, items: mergeById(current.items, response.items), attachments: mergeById(current.attachments ?? [], detectedAttachments), exceptions: mergeById(current.exceptions, response.exceptions) } : current)
      setBatchAuthoritative(false)
      clearFiles()
      setInvoiceClassifyModalOpen(false)
      const uploadResult = detectedAttachments.length ? `已添加 ${response.items.length} 个发票文件；识别到 ${detectedAttachments.length} 个行程单，已归入其他附件。` : `已添加 ${response.items.length} 个文件。`
      await refreshBatch(originatingBatchId)
      dispatchExpensesToast(uploadResult, 'success')
      void loadBatches()
    } catch (cause) { if (!batch || activeBatchIdRef.current === batch.id) setError(errorMessage(cause, '上传文件失败')) }
    finally { batchUploadInFlightRef.current = false; setUploading(false) }
  }
  async function uploadItineraries(filesToUpload = itineraryFiles) {
    if (filesToUpload.length === 0 || uploading || uploadingItineraries || batchUploadInFlightRef.current || (data && batchMutationsBlocked)) return
    let batch = data?.batch
    if (!batch && !(await confirmAndEvictOldestBatchIfNeeded())) { clearItineraryFiles(); return }
    batchUploadInFlightRef.current = true; setUploadingItineraries(true); setError('')
    try {
      if (!batch) {
        const createdBatch = (await createBatch(pendingBatchTitle || defaultBatchTitle())).batch
        batch = createdBatch
        setPendingBatchTitle('')
        activeBatchIdRef.current = createdBatch.id
        setTargetBatchId(createdBatch.id)
        setData({ batch: createdBatch, items: [], attachments: [], exceptions: [] })
        setBatches((current) => [{ ...createdBatch, item_count: 0, attachment_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      }
      const batchId = batch.id
      const response = await uploadBatchAttachments(batchId, filesToUpload)
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => current?.batch.id === batchId ? { ...current, attachments: mergeById(current.attachments ?? [], response.attachments) } : current)
      clearItineraryFiles()
      dispatchExpensesToast(`已添加 ${response.attachments.length} 个其他附件，将随本批次一同提交飞书。`, 'success')
      await refreshBatch(batchId)
      void loadBatches()
    } catch (cause) {
      clearItineraryFiles()
      if (!batch || activeBatchIdRef.current === batch.id) {
        const refreshed = batch ? await refreshBatch(batch.id) : true
        if (refreshed) setError(errorMessage(cause, '上传其他附件失败'))
      }
    }
    finally { batchUploadInFlightRef.current = false; setUploadingItineraries(false) }
  }
  function selectAndUploadItineraries(selectedFiles: File[]) {
    setItineraryFiles(selectedFiles)
    void uploadItineraries(selectedFiles)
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
  const closeCategoryMenu = useCallback(() => setCategoryMenu(null), [])
  function moveItemsToCategory(itemsToMove: BatchItem[], category: unknown, focusItemId?: string) {
    if (batchMutationsBlocked || !data || typeof category !== 'string' || !selectableCategories.includes(category) || !itemsToMove.length) return
    const batchId = data.batch.id
    const itemIds = itemsToMove.filter((item) => item.classification_category !== category && item.classification_status !== 'deleting' && !movingIdsRef.current.has(item.id)).map((item) => item.id)
    if (!itemIds.length) { if (categoryMenu) closeCategoryMenu(); return }
    if (categoryMenu) closeCategoryMenu()
    itemIds.forEach((id) => movingIdsRef.current.add(id)); setMovingIds(new Set(movingIdsRef.current)); setError('')
    void reclassifyItems(batchId, itemIds, category).then((response) => {
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => ({ ...response, attachments: response.attachments ?? current?.attachments ?? [] }))
      focusCategory(category)
      setSelectedItemIds(new Set())
      dispatchExpensesToast(`已将 ${itemIds.length} 张发票归入“${category}”。`, 'success')
      if (focusItemId) requestAnimationFrame(() => requestAnimationFrame(() => [...document.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')].find((button) => button.dataset.workbenchItemId === focusItemId)?.focus()))
    }).catch((cause) => { if (activeBatchIdRef.current === batchId) setError(errorMessage(cause, itemIds.length > 1 ? '批量调整分类失败' : '调整分类失败')) }).finally(() => {
      itemIds.forEach((id) => movingIdsRef.current.delete(id)); setMovingIds(new Set(movingIdsRef.current))
    })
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
    const focusItemId = categoryMenu?.itemId
    moveItemsToCategory(categoryMenuItems, category, focusItemId ?? undefined)
  }
  function onReviewDragStart(event: DragStartEvent) {
    const itemId = event.active.data.current?.itemId
    setActiveDragItemId(typeof itemId === 'string' ? itemId : null)
    setActiveDragWidth(Math.max(1, event.active.rect.current.initial?.width ?? 330))
    setCategoryMenu(null)
  }
  const invoiceGroups = data?.batch.invoiceApprovalGroups ?? []
  const bindingGroup = invoiceGroups.find((group) => group.id === bindingGroupId)

  async function persistInvoiceGroups(change: InvoiceGroupsChange) {
    if (!data || batchMutationsBlocked || savingDetail || reordering || movingIdsRef.current.size || groupSaveInFlight.current) return
    const batch = data.batch
    groupSaveInFlight.current = true
    setGroupSaving(true)
    try {
      const result = await saveInvoiceGroups(batch, change)
      if (activeBatchIdRef.current !== batch.id) return
      setData((current) => current?.batch.id === batch.id ? { ...current, batch: { ...current.batch, ...result.batch, invoiceApprovalGroups: result.batch.invoiceApprovalGroups } } : current)
    } catch (cause) {
      if (activeBatchIdRef.current === batch.id && requestErrorStatus(cause) === 409) await refreshBatch(batch.id)
      throw cause
    } finally {
      groupSaveInFlight.current = false
      setGroupSaving(false)
    }
  }

  function groupInvoices(category: string, destination: string, invoices: BatchItem[]) {
    if (groupEditingBlocked || !invoices.length) return
    if (invoices.some((item) => item.classification_category !== category || item.paired_item_id || !['auto', 'confirmed'].includes(item.classification_status))) {
      setError('请先选择同分类的发票，再调整分组。')
      return
    }
    const ids = new Set(invoices.map((item) => item.id))
    const groups = invoiceGroups.map((group) => ({
      ...group,
      itemIds: group.id === destination ? [...new Set([...group.itemIds, ...ids])] : group.itemIds.filter((id) => !ids.has(id)),
    })).filter((group) => group.itemIds.length > 0)
    if (destination === 'new') groups.push({ id: crypto.randomUUID(), category, itemIds: [...ids], bindings: {} })
    void persistInvoiceGroups({ groups: groups.map(({ id, category, itemIds }) => ({ id, category, itemIds })) }).then(() => setSelectedItemIds(new Set())).catch((cause) => setError(errorMessage(cause, '保存发票分组失败')))
  }

  function onReviewDragEnd(event: DragEndEvent) {
    setActiveDragItemId(null)
    const itemId = event.active.data.current?.itemId
    const invoices = typeof itemId === 'string' ? dragSelectionItems(reviewItems, selectedItemIds, itemId) : []
    const target = event.over?.data.current
    if (target?.groupDrop && (target.groupDrop !== 'ungrouped' || invoices.every((item) => item.classification_category === target.category))) {
      groupInvoices(target.category, target.groupDrop, invoices)
      return
    }
    moveItemsToCategory(invoices, target?.category)
  }
  function openCategoryMenu(item: BatchItem, point: { x: number; y: number }, trigger: HTMLElement, initialFocus = false) {
    if (batchMutationsBlocked || movingIdsRef.current.has(item.id) || item.classification_status === 'deleting') return
    requestDetailSelection(item.id, () => {
      if (!selectedItemIds.has(item.id)) setSelectedItemIds(new Set([item.id]))
      categoryMenuTriggerRef.current = trigger
      setCategoryMenu({ itemId: item.id, point, initialFocus })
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
    if (!(await confirm({ title: '删除报销批次', message: `确定删除“${batchLabel(batch)}”吗？`, impact: ['将永久删除批次中的全部文件和分类记录，并释放该账号的存储空间。'], confirmLabel: '删除批次', confirmMode: 'hold' }))) return
    setDeletingBatchId(batch.id); setError('')
    try {
      await deleteBatch(batch.id)
      batchCacheRef.current.delete(batch.id)
      refreshSequence.current += 1
      setBatches((current) => current.filter((entry) => entry.id !== batch.id))
      if (activeBatchId === batch.id || data?.batch.id === batch.id) {
        activeBatchIdRef.current = null
        setTargetBatchId(null)
        setRawData(null); clearFiles(); setBatchAuthoritative(false); setAuthoritativeFetchFailed(false); onActiveBatchChange(null)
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
    if (!(await confirm({ title: '自动处理全部重复票据', message: `将处理 ${plans.length} 组重复票据：每组保留当前排序最前的一张（同序时保留最早上传的一张），共删除其余 ${discardCount} 张。`, impact: ['被判定为重复的其余文件及分类记录将被永久删除；如需自行选择保留项，请取消后逐组处理。'], confirmLabel: '自动保留并删除重复项', confirmMode: 'hold' }))) return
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
    if (!(await confirm({ title: '删除所选发票', message: `确定从当前批次删除所选的 ${itemsToDelete.length} 张发票吗？`, impact: ['将永久删除这些文件及其分类记录；如有已关联行程单，会转为待重新关联。'], confirmLabel: '删除所选项目', confirmMode: 'hold' }))) return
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
      setData((current) => current?.batch.id === batchId ? { ...current, batch: response.batch ?? current.batch, items: response.items } : current)
    }
    catch (cause) {
      setData((current) => current?.batch.id === batchId ? { ...current, items: previousItems } : current)
      setError(errorMessage(cause, '调整导出顺序失败'))
    }
    finally { setReordering(false) }
  }
  function closeSubmissionReview() {
    if (submissionInFlight.current) return
    ++feishuPreviewRequestSequence.current
    setFeishuReviewOpen(false)
    setWorkflowDefaultsOpen(false)
    setFeishuPreview(null)
    setFeishuPreviewLoading(false)
    setFeishuSubmitError('')
    setFeishuReimbursementPurpose('')
  }
  async function submitToFeishu() {
    if (receiptAccountConfigured === false) {
      setError('收款账户未填写，请先点击右上角「收款账户」完成填写后再提交。')
      return
    }
    if (!data || exportBlocked || feishuSubmitting || !workflowTarget.ready) return
    const requestSequence = ++feishuPreviewRequestSequence.current
    setFeishuReviewOpen(true)
    setFeishuPreview(null)
    setFeishuConnectionId('')
    feishuConnectionIdRef.current = ''
    setFeishuSubmitError('')
    setError('')
    setFeishuPreviewLoading(true)
    setFeishuCompanyOptionId('')
    setFeishuConnectSelections({})
    setFeishuReimbursementPurpose('')
    setFeishuWorkflowValues({})
    try {
      const connectionId = data.batch.feishuRevision?.connectionId || data.batch.feishu_target_connection_id || ''
      if (!workflowTarget.ready || !connectionId) throw new Error('请先选择可用的报销流程并完成飞书授权。')
      feishuConnectionIdRef.current = connectionId
      setFeishuConnectionId(connectionId)
      if (!connectionId) return
      const preview = await previewFeishuSubmission(data.batch.id, connectionId)
      if (requestSequence !== feishuPreviewRequestSequence.current) return
      if (preview.connectionId !== connectionId) throw new Error('飞书主体已变化，请重新加载提交信息。')
      setFeishuPreview(preview)
      const resolvedDefaults = resolvePreviewWorkflowState(preview, '', {})
      setFeishuCompanyOptionId(resolvedDefaults.companyOptionId)
      setFeishuWorkflowValues(resolvedDefaults.workflowValues)
    } catch (cause) {
      if (requestSequence === feishuPreviewRequestSequence.current) setFeishuSubmitError(errorMessage(cause, '加载提交信息失败，请重试。'))
    } finally {
      if (requestSequence === feishuPreviewRequestSequence.current) setFeishuPreviewLoading(false)
    }
  }
  async function openReceiptAccountSettings() {
    setReceiptAccountOpen(true)
    const showLoading = !receiptAccountLoadedRef.current
    if (showLoading) setReceiptAccountLoading(true)
    setReceiptAccountError('')
    try {
      const result = await fetchReceiptAccountSetting()
      receiptAccountLoadedRef.current = true
      setReceiptAccountValue(result.setting.value)
      setReceiptAccountConfigured(Boolean(result.setting.configured))
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/receipt-account', result)
    }
    catch (cause) { if (showLoading) setReceiptAccountError(errorMessage(cause, '收款账户设置加载失败')) }
    finally { if (showLoading) setReceiptAccountLoading(false) }
  }
  async function persistReceiptAccountSettings() {
    if (receiptAccountSaving) return
    setReceiptAccountSaving(true)
    setReceiptAccountError('')
    try {
      const result = await saveReceiptAccountSetting(receiptAccountValue)
      receiptAccountLoadedRef.current = true
      setReceiptAccountValue(result.setting.value)
      setReceiptAccountConfigured(Boolean(result.setting.configured))
      writeCachedExpensesEndpoint(authUserId, '/api/feishu/receipt-account', result)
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
      setFeishuCompanyOptionId((current) => resolvePreviewWorkflowState(preview, current, {}).companyOptionId)
      setFeishuWorkflowValues((current) => resolvePreviewWorkflowState(preview, '', current).workflowValues)
      return true
    } catch (cause) {
      if (requestSequence === feishuPreviewRequestSequence.current && feishuConnectionIdRef.current === connectionId) setFeishuSubmitError(errorMessage(cause, failureMessage))
      return false
    } finally { if (requestSequence === feishuPreviewRequestSequence.current) setFeishuPreviewLoading(false) }
  }
  function openWorkflowDefaultsSettings() {
    if (!feishuPreview) return
    setWorkflowDefaultsError('')
    setWorkflowDefaultsOpen(true)
  }
  async function persistWorkflowDefaultsSettings(input: { companyOptionId: string; workflowValues: Record<string, string> }) {
    if (!feishuPreview || workflowDefaultsSaving) return
    setWorkflowDefaultsSaving(true)
    setWorkflowDefaultsError('')
    try {
      const result = await saveFeishuWorkflowDefaults({
        connectionId: feishuPreview.connectionId,
        companyOptionId: input.companyOptionId,
        workflowValues: input.workflowValues,
      })
      const saved = result.setting
      setFeishuPreview((current) => current && current.connectionId === saved.connectionId
        ? { ...current, defaultCompanyOptionId: saved.companyOptionId, defaultWorkflowValues: saved.workflowValues }
        : current)
      if (saved.companyOptionId) setFeishuCompanyOptionId(saved.companyOptionId)
      if (Object.keys(saved.workflowValues).length > 0) {
        setFeishuWorkflowValues((current) => ({ ...current, ...saved.workflowValues }))
      }
      const syncCache = (endpoint: string) => {
        const cached = readCachedExpensesEndpoint<{ setting: FeishuWorkflowDefaultsSetting | null }>(authUserId, endpoint)
        if (cached?.data.setting?.connectionId === saved.connectionId) {
          writeCachedExpensesEndpoint(authUserId, endpoint, {
            setting: {
              ...cached.data.setting,
              companyOptionId: saved.companyOptionId,
              workflowValues: saved.workflowValues,
              updatedAt: saved.updatedAt,
            },
          })
        }
      }
      syncCache(`/api/feishu/workflow-defaults?connectionId=${encodeURIComponent(saved.connectionId)}`)
      syncCache('/api/feishu/workflow-defaults')
      setWorkflowDefaultsOpen(false)
      dispatchExpensesToast('默认审批信息已保存，下次提交将自动填入。', 'success')
    } catch (cause) {
      setWorkflowDefaultsError(errorMessage(cause, '默认审批信息保存失败'))
    } finally {
      setWorkflowDefaultsSaving(false)
    }
  }
  async function confirmFeishuSubmission(reviewedItemIds: string[]) {
    if (!data || !feishuPreview || submissionLocked || submissionInFlight.current) return
    if (feishuPreview.connectionId !== feishuConnectionId) { setFeishuSubmitError('飞书主体已变化，请重新加载提交信息。'); return }
    const isRevision = Boolean(data.batch.feishuRevision)
    const toastId = dispatchExpensesToast(isRevision ? '正在重新提交原飞书审批…' : '正在提交飞书审批…', 'loading', { durationMs: null })
    submissionInFlight.current = true
    setFeishuSubmitting(true); setFeishuSubmitError('')
    try {
      const reimbursementPurpose = feishuReimbursementPurpose.trim()
      const submission = { ...feishuPreview, connectionId: feishuConnectionId, reviewedItemIds, ...(reimbursementPurpose ? { reimbursementPurpose } : {}), ...(feishuPreview.companyField ? { companyOptionId: feishuCompanyOptionId } : {}), ...(feishuPreview.workflowFields?.length ? { workflowValues: feishuWorkflowValues } : {}), ...(feishuPreview.connectFields.length ? { connectSelections: feishuConnectSelections } : {}) }
      const result = await submitFeishuApproval(data.batch.id, submission)
      const successMessage = feishuSubmissionMessage(result, isRevision)
      finishSubmittedBatch(data.batch.id)
      if (toastId) dispatchExpensesToast.update(toastId, successMessage, 'success')
    } catch (cause) {
      let uncertain = true
      try {
        const latest = await fetchBatch(data.batch.id)
        setData(latest)
        setBatchAuthoritative(true)
        uncertain = !['draft', 'open'].includes(latest.batch.status)
      } catch { setBatchAuthoritative(false) }
      setSubmissionUncertain(uncertain)
      if (uncertain) { setFeishuPreview(null); setFeishuReviewOpen(false) }
      const message = uncertain
        ? '提交结果尚未确认，当前批次已锁定。请核对回执，勿重复提交。'
        : cause instanceof TypeError ? '网络连接中断，未能确认提交结果。请稍后重试。' : errorMessage(cause, '提交飞书审批失败，请稍后重试。')
      setFeishuSubmitError(message)
      if (uncertain) { setError(message); uncertainSubmissionToast.current = toastId }
      if (toastId) dispatchExpensesToast.update(toastId, message, 'error')
    }
    finally { submissionInFlight.current = false; setFeishuSubmitting(false) }
  }
  function finishSubmittedBatch(batchId: string) {
    ++feishuPreviewRequestSequence.current
    batchCacheRef.current.delete(batchId)
    setFeishuReviewOpen(false)
    setFeishuPreview(null)
    setBatches((current) => current.filter((batch) => batch.id !== batchId))
    activeBatchIdRef.current = null
    setTargetBatchId(null)
    setRawData(null)
    setSelectedItemId(null)
    setSelectedItemIds(new Set())
    setInvoiceClassifyModalOpen(false)
    clearFiles()
    setBatchAuthoritative(false)
    setSubmissionUncertain(false)
    setError('')
    onActiveBatchChange(null)
  }
  async function checkSubmissionReceipt() {
    if (!data || reconciliationInFlight.current || submissionInFlight.current) return
    reconciliationInFlight.current = true
    if (uncertainSubmissionToast.current) dispatchExpensesToast.dismiss(uncertainSubmissionToast.current)
    uncertainSubmissionToast.current = false
    setReconciling(true)
    setError('')
    try {
      const result = await reconcileFeishuSubmission(data.batch.id)
      if (result.status === 'submitted' && result.instanceCode) {
        finishSubmittedBatch(data.batch.id)
        dispatchExpensesToast(feishuSubmissionMessage({ ...result, instanceCode: result.instanceCode, localAuditPending: Boolean(result.localAuditPending) }, Boolean(data.batch.feishuRevision)), 'success')
      } else {
        setSubmissionUncertain(true)
        setError('暂未查到审批回执，当前批次仍锁定。请稍后再次核对。')
      }
    } catch (cause) {
      setSubmissionUncertain(true)
      setError(cause instanceof TypeError
        ? '未能核对审批回执，请检查网络后重试。当前批次仍锁定。'
        : '暂时无法确认审批回执，当前批次仍锁定。请稍后再次核对。')
    } finally { reconciliationInFlight.current = false; setReconciling(false) }
  }
  const hasPendingWork = duplicateGroups.length > 0 || standaloneOpenExceptions.length > 0
  const pendingWorkSummary = [duplicateGroups.length ? `${duplicateGroups.length} 组重复` : '', standaloneOpenExceptions.length ? `${standaloneOpenExceptions.length} 张待分类` : ''].filter(Boolean).join('，')
  const reviewRequiredCount = duplicateGroups.length + new Set([...pendingItems, ...unconfirmedItems, ...missingAmountItems].filter((item) => !duplicateMemberIds.has(item.id)).map((item) => item.id)).size
  const missingAmountReviewCount = missingAmountItems.filter((item) => !duplicateMemberIds.has(item.id)).length
  const reviewRequiredLabel = missingAmountReviewCount
    ? reviewRequiredCount === missingAmountReviewCount
      ? `${missingAmountReviewCount} 张缺少金额，点击定位`
      : `${reviewRequiredCount} 项待处理，其中 ${missingAmountReviewCount} 张缺少金额，点击定位`
    : `${reviewRequiredCount} 项待处理，点击定位`
  const receiptAccountMissing = !readOnlyApproval && receiptAccountConfigured === false
  const MAX_OTHER_ATTACHMENTS = 28
  const remainingAttachmentCount = Math.max(0, MAX_OTHER_ATTACHMENTS - attachments.length)
  const batchOperationInProgress = loading || uploading || uploadingItineraries || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || Boolean(deletingAttachmentId) || hasPersistedDeletion || movingCurrentBatch
  const workbenchSubmitRequirements = [
    receiptAccountMissing ? '填写右上角「收款账户」' : '',
    files.length ? `上传 ${files.length} 个已选择的发票` : '',
    itineraryFiles.length ? `上传 ${itineraryFiles.length} 个已选择的其他附件` : '',
    detailDirty ? '保存或撤销当前发票修改' : '',
    batchOperationInProgress ? '等待当前保存或上传操作完成' : '',
    data && !batchAuthoritative ? '等待完整批次校验完成' : '',
    !files.length && exportItems.length === 0 ? '添加至少 1 张发票' : '',
    duplicateGroups.length ? `处理 ${duplicateGroups.length} 组重复票据` : '',
    standaloneOpenExceptions.length ? `处理 ${standaloneOpenExceptions.length} 张待分类或异常票据` : '',
    unconfirmedItems.length ? `人工核对 ${unconfirmedItems.length} 张图片票据` : '',
    missingAmountItems.length ? `补充 ${missingAmountItems.length} 张发票金额` : '',
  ].filter(Boolean)
  function focusReview() {
    setMobilePane('review')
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
  const summaryState = authoritativeFetchFailed ? 'error' : restoringBatch ? 'loading' : 'ready'
  const submissionRequirementText = receiptPending
    ? '提交结果待确认，当前批次已锁定，请核对审批回执。'
    : !restoringBatch && (data || files.length || itineraryFiles.length || receiptAccountMissing) && workbenchSubmitRequirements.length
      ? `${workbenchSubmitRequirements.join('；')}。` : ''
  const summaryValueText = (readyText: string) => summaryState === 'loading' ? '读取中' : summaryState === 'error' ? '读取失败' : readyText
  const groupEditingBlocked = batchMutationsBlocked || savingDetail || detailDirty || reordering || movingCurrentBatch
  const isAllCategoriesView = focusedCategory === ALL_CATEGORIES_KEY
  const isInboxView = focusedCategory === INBOX_CATEGORY_KEY
  const selectedForGrouping = reviewItems.filter((item) => selectedItemIds.has(item.id))
  const uncategorizedItems = useMemo(() => reviewItems.filter((item) => (
    item.classification_status !== 'exception'
    && (!isSelectableCategory(item.classification_category ?? '')
      || ((readOnlyApproval || expenseTypesResolved) && !categoryNames.includes(item.classification_category ?? '')))
  )), [categoryNames, expenseTypesResolved, readOnlyApproval, reviewItems])
  function renderCategorySection(category: string) {
    const canGroupCategory = ['交通费', '差旅费', '招待费', '团建费'].includes(category)
    const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)
    const categoryGroups = invoiceGroups.filter((group) => group.category === category)
    const groupedIds = new Set(categoryGroups.flatMap((group) => group.itemIds))
    const canGroupSelection = selectedForGrouping.length > 0 && selectedForGrouping.length === selectedItemIds.size
      && selectedForGrouping.every((item) => item.classification_category === category && !item.paired_item_id && ['auto', 'confirmed'].includes(item.classification_status))
    const categoryGroupProps = {
      allItems: items, category, deletingItemId, disabled: batchMutationsBlocked, movingIds,
      onDelete: (item: BatchItem) => void removeItem(item), onOpenCategoryMenu: openCategoryMenu,
      onSelect: requestDetailSelection, onToggle: toggleBatchSelection, selectedItemId: selectedItem?.id ?? null, selectedItemIds,
    }
    return <div className="workbench-category-section" key={category}>
      <CategoryGroup {...categoryGroupProps} title={categoryGroups.length ? `${category}，未分组` : category}
        groupDrop={categoryGroups.length ? 'ungrouped' : undefined} items={categoryItems.filter((item) => !groupedIds.has(item.id))} />
      {categoryGroups.map((group) => {
        const groupItems = categoryItems.filter((item) => group.itemIds.includes(item.id))
        const title = `发票组 ${invoiceGroups.indexOf(group) + 1}`
        const labels = Object.values(group.bindings).map((binding) => binding.label)
        return <CategoryGroup {...categoryGroupProps} key={group.id} title={title} groupDrop={group.id} items={groupItems} actions={
          <div className="workbench-group-actions">
            <span>{labels.length ? labels.join('、') : '待绑定审批'}</span>
            {!readOnlyApproval ? <>
              <TextAction disabled={groupEditingBlocked} onClick={() => setBindingGroupId(group.id)}>{labels.length ? '更换审批' : '选择审批'}</TextAction>
              <TextAction disabled={groupEditingBlocked || !canGroupSelection} onClick={() => groupInvoices(group.category, group.id, selectedForGrouping)}>加入已选发票</TextAction>
              <TextAction disabled={groupEditingBlocked} onClick={() => groupInvoices(group.category, 'ungrouped', groupItems)}>解散组</TextAction>
            </> : null}
          </div>
        } />
      })}
      {!readOnlyApproval && canGroupCategory && categoryItems.length ? <NewInvoiceGroupDrop category={category} disabled={groupEditingBlocked} canCreate={canGroupSelection} onCreate={() => groupInvoices(category, 'new', selectedForGrouping)} /> : null}
    </div>
  }
  const uncategorizedGroupProps = {
    allItems: items, category: '', deletingItemId, disabled: batchMutationsBlocked, movingIds,
    onDelete: (item: BatchItem) => void removeItem(item), onOpenCategoryMenu: openCategoryMenu,
    onSelect: requestDetailSelection, onToggle: toggleBatchSelection, selectedItemId: selectedItem?.id ?? null, selectedItemIds,
  }
  const classificationBoard = restoringBatch ? <LoadingState motif="document" message="正在加载批次分类结果..." /> : (
    <div className="workbench-board">
      {isInboxView ? (
        uncategorizedItems.length > 0
          ? <CategoryGroup {...uncategorizedGroupProps} title="inbox · 未分类" items={uncategorizedItems} dropDisabled />
          : !hasPendingWork
            ? <div className="workbench-board-empty"><span>inbox 暂无未分类发票。</span></div>
            : null
      ) : isAllCategoriesView ? (
        <>
          {occupiedCategoryNames.length > 0
            ? occupiedCategoryNames.map(renderCategorySection)
            : !uncategorizedItems.length && !hasPendingWork && categoryNames.length > 0
              ? <div className="workbench-board-empty"><span>暂无发票，可在上方添加发票，或选择左侧类目查看。</span></div>
              : null}
          {uncategorizedItems.length ? <CategoryGroup {...uncategorizedGroupProps} title="未归入当前表单的发票" items={uncategorizedItems} dropDisabled /> : null}
        </>
      ) : focusedCategory ? renderCategorySection(focusedCategory) : null}
    </div>
  )

  if (!hasPresentedWorkbench && requestedBatchId && data?.batch.id !== requestedBatchId) return <div className="workbench"><LoadingState motif="document" message="正在恢复报销批次..." /></div>

  function startEditingTitle() {
    if (readOnlyApproval || restoringBatch || renamingBatch || (data && batchMutationsBlocked)) return
    setTitleDraft(data ? batchLabel(data.batch) : pendingBatchTitle || defaultBatchTitle())
    setEditingTitle(true)
    requestAnimationFrame(() => {
      titleInputRef.current?.focus()
      titleInputRef.current?.select()
    })
  }
  function cancelEditingTitle() {
    setEditingTitle(false)
    setTitleDraft('')
  }
  async function commitBatchTitle() {
    if (renamingBatch) return
    const nextTitle = titleDraft.trim()
    if (!nextTitle) {
      setError('批次名称不能为空。')
      titleInputRef.current?.focus()
      return
    }
    if (nextTitle.length > 120) {
      setError('批次名称不能超过 120 字。')
      titleInputRef.current?.focus()
      return
    }
    if (!data) {
      setPendingBatchTitle(nextTitle)
      setEditingTitle(false)
      setError('')
      return
    }
    if (nextTitle === batchLabel(data.batch)) {
      setEditingTitle(false)
      return
    }
    const batchId = data.batch.id
    setRenamingBatch(true)
    setError('')
    try {
      const response = await renameBatch(batchId, nextTitle)
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => current?.batch.id === batchId ? { ...current, batch: response.batch } : current)
      setBatches((current) => current.map((entry) => entry.id === batchId ? { ...entry, title: response.batch.title, updated_at: response.batch.updated_at } : entry))
      setEditingTitle(false)
      dispatchExpensesToast('批次名称已更新。', 'success')
    } catch (cause) {
      setError(errorMessage(cause, '重命名批次失败'))
    } finally {
      setRenamingBatch(false)
    }
  }

  const currentBatchHeading = data ? batchLabel(data.batch) : targetBatchSummary ? batchLabel(targetBatchSummary) : restoringBatch ? '正在恢复报销批次' : pendingBatchTitle || '新报销批次'
  const batchTabsLocked = targetSaving || submissionLocked || loading || uploading || uploadingItineraries || renamingBatch || Boolean(deletingAttachmentId) || movingCurrentBatch || Boolean(deletingBatchId) || Boolean(deletingItemId)
  const activeBatchTabValue = targetBatchId ?? data?.batch.id ?? NEW_BATCH_TAB_VALUE
  const batchTabOptions: WorkspaceTab<string>[] = [
    ...batches.map((batch) => ({
      value: batch.id,
      label: batch.item_count > 0 ? `${batchLabel(batch)}（${batch.item_count}）` : batchLabel(batch),
      closable: true,
      dirty: batch.id === data?.batch.id && detailDirty,
    })),
    ...(activeBatchTabValue === NEW_BATCH_TAB_VALUE ? [{ value: NEW_BATCH_TAB_VALUE, label: pendingBatchTitle || '新报销批次', closable: false }] : []),
  ]
  const showCategorySidebarItems = categoryNames.length > 0

  return <div className={readOnlyApproval ? 'workbench workbench--readonly' : 'workbench'}>
    <h2 className="sr-only">上传发票与其他附件</h2>
    {!readOnlyApproval ? (
      batchesError ? <div className="workbench-batch-tabs-status" role="alert"><span>{batchesError}</span><TextAction onClick={() => void loadBatches()}>重试</TextAction></div>
        : <DocumentTabsBar
          actions={batchesLoading && !batchesLoaded ? <span className="workbench-batch-tabs__loading">正在加载批次…</span> : undefined}
          addTabLabel="新建报销批次"
          className={batchTabsLocked ? 'workbench-batch-tabs workbench-batch-tabs--locked' : 'workbench-batch-tabs'}
          label="报销批次"
          options={batchTabOptions}
          value={activeBatchTabValue}
          onAddTab={() => { if (!batchTabsLocked) startNewBatch() }}
          onChange={(nextValue) => {
            if (batchTabsLocked || nextValue === NEW_BATCH_TAB_VALUE) return
            openBatch(nextValue)
          }}
          onCloseTab={(batchId) => {
            if (batchTabsLocked) return
            const target = batches.find((entry) => entry.id === batchId)
            if (target) void removeBatch(target)
          }}
        />
    ) : null}
    <section className="workbench-overview" aria-labelledby="workbench-title">
      <div className="workbench-overview__header">
        <div className="workbench-overview__primary">
          <div className="workbench-overview__identity">
            {readOnlyApproval ? <span className="workbench-overview__eyebrow">审批记录，只读</span> : data?.batch.feishuRevision ? <span className="workbench-overview__eyebrow">退回修改{data.batch.feishuRevision.serialNumber ? <>，编号 {data.batch.feishuRevision.serialNumber} <CopyButton iconOnly label="复制审批编号" value={data.batch.feishuRevision.serialNumber} /></> : ''}</span> : null}
            {editingTitle ? (
              <form className="workbench-title-editor" onSubmit={(event) => { event.preventDefault(); void commitBatchTitle() }}>
                <input
                  aria-label="批次名称"
                  className="workbench-title-editor__input"
                  disabled={renamingBatch}
                  maxLength={120}
                  ref={titleInputRef}
                  type="text"
                  value={titleDraft}
                  onChange={(event) => setTitleDraft(event.target.value)}
                  onKeyDown={(event) => { if (event.key === 'Escape') { event.preventDefault(); cancelEditingTitle() } }}
                />
                <IconButton disabled={renamingBatch || !titleDraft.trim()} icon={<Check size={14} />} label="保存批次名称" type="submit" />
                <IconButton disabled={renamingBatch} icon={<X size={14} />} label="取消重命名" onClick={cancelEditingTitle} />
              </form>
            ) : (
              <div className="workbench-overview__title-row">
                <h2 id="workbench-title" title={currentBatchHeading}>{currentBatchHeading}</h2>
                {!readOnlyApproval && !restoringBatch ? (
                  <IconButton
                    className="workbench-title-edit-btn"
                    disabled={renamingBatch || (Boolean(data) && batchMutationsBlocked)}
                    icon={<Pencil size={14} />}
                    label="重命名批次"
                    onClick={startEditingTitle}
                  />
                ) : null}
              </div>
            )}
          </div>
        </div>
        {!readOnlyApproval ? (
          <div className="workbench-overview__status">
            {submissionRequirementText ? (
              <div aria-label={receiptPending ? '审批回执状态' : '提交前待完成事项'} className="workbench-submit-status" id={submissionStatusId} role={receiptPending ? 'status' : 'note'}>
                <span title={submissionRequirementText}>{submissionRequirementText}</span>
                {receiptAccountMissing && !receiptPending ? <button className="workbench-export-blocker" type="button" onClick={() => void openReceiptAccountSettings()}>
                  <AlertTriangle aria-hidden="true" size={14} />收款账户未填写，点击设置
                </button> : null}
                {reviewRequiredCount && !receiptPending ? <button className="workbench-export-blocker" type="button" onClick={focusReview}>
                  <AlertTriangle aria-hidden="true" size={14} />{reviewRequiredLabel}
                </button> : null}
              </div>
            ) : null}
          </div>
        ) : null}
        {readOnlyApproval ? <div className="workbench-readonly-banner" role="status"><span><strong>正在查看已提交报销</strong><small>审批状态：{{ pending: '审批中', approved: '已通过', rejected: '已拒绝', canceled: '已撤销', returned: '已退回' }[readOnlyApproval.status]}。此处仅供核对，不能修改或再次提交。</small></span><Button onClick={onCloseReadOnly}>返回审批进展</Button></div> : <div className="workbench-export-actions">
          <div className="workbench-export-actions__bar">
            <Button aria-label="收款账户" className={receiptAccountMissing ? 'workbench-receipt-account-btn--missing' : undefined} icon={receiptAccountMissing ? <AlertTriangle size={15} /> : <Settings size={15} />} title={receiptAccountMissing ? '收款账户未填写，填写后才可提交报销' : undefined} onClick={() => void openReceiptAccountSettings()}>收款账户{receiptAccountMissing ? <span className="workbench-receipt-account-badge">未填写</span> : null}</Button>
            {receiptPending ? <Button aria-describedby={submissionStatusId} disabled={reconciling || feishuSubmitting} icon={<RotateCw size={15} />} variant="primary" onClick={() => void checkSubmissionReceipt()}>{reconciling ? '正在核对回执…' : '核对回执'}</Button> : <Button aria-describedby={submissionRequirementText ? submissionStatusId : undefined} aria-label={data?.batch.feishuRevision ? '重新提交原飞书审批' : '核对并提交飞书报销'} disabled={exportBlocked || receiptAccountMissing || feishuSubmitting || !workflowTarget.ready} icon={<Send size={15} />} variant="primary" onClick={() => void submitToFeishu()} loading={feishuSubmitting}>{data?.batch.feishuRevision ? '重新提交原审批' : '核对并提交'}</Button>}
          </div>
        </div>}
      </div>
      <div className="workbench-overview__context">
        <WorkbenchFeishuTarget batch={data?.batch} disabled={batchMutationsBlocked || detailDirty || uploading || uploadingItineraries || feishuReviewOpen} readOnly={Boolean(readOnlyApproval)} state={workflowTarget} onChange={targetSelection.select} />
        <div className="workbench-compact-strip">
          <section aria-label="批次摘要" className="workbench-metrics" role="group">
            <div className="workbench-metric" data-summary-id="invoice-count" data-summary-state={summaryState}>
              <span className="workbench-metric__label">发票</span>
              <strong className="workbench-metric__value">{summaryValueText(`${exportItems.length} 张`)}</strong>
            </div>
            <div className={summaryState === 'ready' && missingAmountItems.length ? 'workbench-metric workbench-metric--partial' : 'workbench-metric'} data-summary-id="reimbursement-total" data-summary-state={summaryState === 'ready' && missingAmountItems.length ? 'partial' : summaryState}>
              <span className="workbench-metric__label">报销金额</span>
              <strong className="workbench-metric__value">
                <span>{summaryValueText(formatAmount(totalAmount(exportItems)))}</span>
                {summaryState === 'ready' && missingAmountItems.length ? <small className="workbench-metric__note">{missingAmountItems.length} 张待补</small> : null}
              </strong>
            </div>
            {summaryState === 'ready' && reviewRequiredCount > 0 ? (
              <button className="workbench-metric workbench-metric--warning workbench-metric--interactive" data-summary-id="review-required" data-summary-state={summaryState} title={reviewRequiredLabel} type="button" onClick={focusReview}>
                <span className="workbench-metric__label">待处理</span>
                <strong className="workbench-metric__value">{reviewRequiredCount} 项</strong>
              </button>
            ) : (
              <div className="workbench-metric" data-summary-id="review-required" data-summary-state={summaryState}>
                <span className="workbench-metric__label">待处理</span>
                <strong className="workbench-metric__value">{summaryValueText(`${reviewRequiredCount} 项`)}</strong>
              </div>
            )}
            {summaryState === 'ready' ? (
              <button className="workbench-metric workbench-metric--interactive-neutral" data-summary-id="other-attachments" data-summary-state={summaryState} title="点击管理已上传的其他附件" type="button" onClick={() => setAttachmentsModalOpen(true)}>
                <span className="workbench-metric__label">其他附件</span>
                <strong className="workbench-metric__value">{attachments.length} 个</strong>
              </button>
            ) : (
              <div className="workbench-metric" data-summary-id="other-attachments" data-summary-state={summaryState}>
                <span className="workbench-metric__label">其他附件</span>
                <strong className="workbench-metric__value">{summaryValueText(`${attachments.length} 个`)}</strong>
              </div>
            )}
          </section>
          {readOnlyApproval ? (
            <div className="workbench-readonly-attachments">
              <span className="workbench-queue__status">这是已提交审批的文件快照，只能查看。</span>
              {attachments.length ? <Button icon={<Paperclip aria-hidden="true" size={14} />} onClick={() => setAttachmentsModalOpen(true)}>查看其他附件（{attachments.length}）</Button> : null}
            </div>
          ) : (
            <section
              aria-label="上传发票与其他附件"
              className={files.length || itineraryFiles.length
                ? 'workbench-upload-hub workbench-document-zone workbench-upload-hub--ready'
                : 'workbench-upload-hub workbench-document-zone'}
            >
              <div className="workbench-upload-hub__sections">
                <div
                  aria-label="发票上传"
                  className={files.length
                    ? 'workbench-upload-hub__section workbench-upload-hub__section--invoices workbench-upload-hub__section--ready'
                    : 'workbench-upload-hub__section workbench-upload-hub__section--invoices'}
                  role="region"
                >
                  <div className="workbench-compact-upload__head">
                    <span className={uploading || files.length || restoringBatch ? 'workbench-upload-micro-status workbench-upload-micro-status--brand' : 'workbench-upload-micro-status workbench-upload-micro-status--muted'}>
                      {uploading ? (
                        <><Loader2 aria-hidden="true" className="workbench-spin" size={13} /><span>正在识别并分类…</span></>
                      ) : files.length ? (
                        <><CheckCircle2 aria-hidden="true" size={13} /><span>已选 {files.length} 个</span></>
                      ) : restoringBatch ? (
                        <><Loader2 aria-hidden="true" className="workbench-spin" size={13} /><span>正在加载已有文件</span></>
                      ) : (
                        <><FileText aria-hidden="true" size={13} /><span>待选发票</span></>
                      )}
                    </span>
                  </div>
                  <div className="workbench-upload-hub__invoice-controls">
                    <div className="workbench-upload-trigger">
                      <FileInput accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" buttonLabel="上传发票" className="workbench-queue-file-input" disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked} files={files} instruction="上传发票" label="发票" multiple placeholder="" variant="compact" onFilesSelect={selectReimbursementFiles} />
                    </div>
                    <Button
                      className="workbench-upload-count-btn workbench-invoice-classify-btn"
                      onClick={() => setInvoiceClassifyModalOpen(true)}
                    >
                      <span className="workbench-upload-count-btn__label">发票分类</span>
                      <span className={files.length > 0 ? 'workbench-upload-count-btn__count workbench-upload-count-btn__count--active' : 'workbench-upload-count-btn__count'}>{files.length}</span>
                    </Button>
                  </div>
                </div>
                <div
                  aria-label="其他附件上传"
                  className={itineraryFiles.length
                    ? 'workbench-upload-hub__section workbench-upload-hub__section--attachments workbench-upload-hub__section--ready'
                    : 'workbench-upload-hub__section workbench-upload-hub__section--attachments'}
                  role="region"
                >
                  <div className="workbench-compact-upload__head">
                    <span className={uploadingItineraries ? 'workbench-upload-micro-status workbench-upload-micro-status--brand' : remainingAttachmentCount === 0 ? 'workbench-upload-micro-status workbench-upload-micro-status--warning' : 'workbench-upload-micro-status workbench-upload-micro-status--secondary'}>
                      {uploadingItineraries ? (
                        <><Loader2 aria-hidden="true" className="workbench-spin" size={13} /><span>正在上传 {itineraryFiles.length} 个附件…</span></>
                      ) : remainingAttachmentCount === 0 ? (
                        <><AlertCircle aria-hidden="true" size={13} /><span>已达上限（可加 0 个）</span></>
                      ) : (
                        <><CirclePlus aria-hidden="true" size={13} /><span>还可添加 {remainingAttachmentCount} 个</span></>
                      )}
                    </span>
                  </div>
                  <div className="workbench-upload-hub__attachment-controls">
                    <div className="workbench-upload-trigger">
                      <FileInput accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png" buttonLabel={uploadingItineraries ? '正在上传' : '上传附件'} className="workbench-itinerary-file-input" disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked || remainingAttachmentCount === 0} files={itineraryFiles} instruction={uploadingItineraries ? '正在上传' : '上传附件'} label="其他附件" multiple placeholder="" variant="compact" onFilesSelect={selectAndUploadItineraries} />
                    </div>
                    <Button
                      aria-label={attachments.length > 0 ? `管理已上传附件（${attachments.length} 个）` : '管理已上传附件'}
                      className="workbench-upload-count-btn workbench-attachment-manage-btn"
                      onClick={() => setAttachmentsModalOpen(true)}
                    >
                      <span className="workbench-upload-count-btn__label">管理附件</span>
                      <span className={attachments.length > 0 ? 'workbench-upload-count-btn__count workbench-upload-count-btn__count--active' : 'workbench-upload-count-btn__count'}>{attachments.length}</span>
                    </Button>
                  </div>
                </div>
              </div>
              <div className="workbench-upload-hub__foot">
                <span className="workbench-upload-hub__shared-formats" aria-label="支持的文件格式">
                  <span>支持</span>
                  <span className="workbench-upload-hub__formats-code">PDF / JPG / PNG</span>
                  <span>，点击、拖拽、粘贴上传文件</span>
                </span>
              </div>
            </section>
          )}
        </div>
      </div>
      {!readOnlyApproval && data?.batch.feishuRevision ? <div className="workbench-revision-banner" role="status"><strong>退回意见</strong><small>{data.batch.feishuRevision.returnReason || '请修改报销资料，核对后重新提交原审批。'}</small></div> : null}
    </section>
    {error ? <ErrorState message={error} action={authoritativeFetchFailed && data ? <Button onClick={() => void refreshBatch(data.batch.id)}>重试加载</Button> : <Button onClick={() => setError('')}>关闭</Button>} /> : null}
    <DndContext
      accessibility={{ screenReaderInstructions: { draggable: '按空格键拾取文件，再用方向键选择目标分类，按空格键放下。勾选多张发票后，拖动任意一张已选发票可批量移动或分组。也可以聚焦卡片后按 Shift 加 F10 打开分类菜单。' } }}
      collisionDetection={pointerFirstCollisionDetection}
      sensors={sensors}
      onDragCancel={() => setActiveDragItemId(null)}
      onDragEnd={onReviewDragEnd}
      onDragStart={onReviewDragStart}
    >
      <div className="workbench-flow" data-mobile-pane={mobilePane}>
        <div className="workbench-mobile-tabs" role="tablist" aria-label="工作台视图切换">
          <button aria-selected={mobilePane === 'categories'} className={mobilePane === 'categories' ? 'workbench-mobile-tab workbench-mobile-tab--active' : 'workbench-mobile-tab'} role="tab" type="button" onClick={() => setMobilePane('categories')}>报销类目{exportItems.length ? ` (${exportItems.length})` : ''}</button>
          <button aria-selected={mobilePane === 'review'} className={mobilePane === 'review' ? 'workbench-mobile-tab workbench-mobile-tab--active' : 'workbench-mobile-tab'} role="tab" type="button" onClick={() => setMobilePane('review')}>分类审核{reviewRequiredCount ? ` (${reviewRequiredCount})` : ''}</button>
          <button aria-selected={mobilePane === 'detail'} className={mobilePane === 'detail' ? 'workbench-mobile-tab workbench-mobile-tab--active' : 'workbench-mobile-tab'} role="tab" type="button" onClick={() => setMobilePane('detail')}>发票详情{selectedItem ? ' · 已选' : ''}</button>
        </div>
        <ScrollArea as="aside" className="workbench-categories-scroll-area" viewportClassName="workbench-categories" aria-label="报销类目导航" ref={categoriesRef}>
          <header><h3>报销类目</h3>{exportItems.length > 0 ? <span>{exportItems.length}</span> : null}</header>
          <div className="workbench-category-tabs" aria-label="报销类目" role="group">
            {showCategorySidebarItems || inboxItems.length > 0 ? (
              <>
                <InboxCategoryTab
                  active={focusedCategory === INBOX_CATEGORY_KEY}
                  amount={totalAmount(inboxItems)}
                  count={inboxItems.length}
                  onSelect={() => { focusCategory(INBOX_CATEGORY_KEY); setMobilePane('review') }}
                />
                <AllCategoriesTab
                  active={focusedCategory === ALL_CATEGORIES_KEY}
                  amount={totalAmount(exportItems)}
                  count={exportItems.length}
                  onSelect={() => { focusCategory(ALL_CATEGORIES_KEY); setMobilePane('review') }}
                />
                {categoryNames.map((category) => {
                  const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)
                  return <CategoryFocusTab active={focusedCategory === category} amount={totalAmount(categoryItems)} category={category} count={categoryItems.length} disabled={batchMutationsBlocked} key={category} onSelect={() => { focusCategory(category); setMobilePane('review') }} />
                })}
              </>
            ) : null}
          </div>
        </ScrollArea>
        <ScrollArea as="section" className="workbench-review-scroll-area" viewportClassName="workbench-review" aria-label="分类审核看板" ref={reviewRef} viewportProps={{ "tabIndex": -1 }}>
          <header className="workbench-review__header"><PageActions>{selectedItemIds.size ? <strong>{selectedItemIds.size} 张已选</strong> : null}<Button disabled={batchMutationsBlocked || reviewItems.length === 0} onClick={selectAllInvoices}>全选发票</Button><Button disabled={batchMutationsBlocked || selectedItemIds.size === 0} onClick={() => setSelectedItemIds(new Set())}>取消全选</Button><Button icon={<RotateCw size={14} />} disabled={!data || batchMutationsBlocked} onClick={() => { if (data) void refreshBatch(data.batch.id, { silent: true }); workflowTarget.reload() }}>刷新</Button></PageActions></header>
          {!readOnlyApproval && !targetSaving && !workflowTarget.loading && !workflowTarget.error && (workflowTarget.needsSync || (!data && !workflowTarget.connectionId)) ? <p role="status">{workflowTarget.needsSync ? '当前草稿尚未绑定报销流程，请先确认使用当前流程。' : '尚未配置可用的报销审批流程，请联系系统管理员。'}</p> : null}
          {!readOnlyApproval && expenseTypes?.error ? <p role="alert">{expenseTypes.error} <TextAction onClick={workflowTarget.reload}>重试</TextAction></p> : null}
          {!readOnlyApproval && expenseTypes && !expenseTypes.error && !selectableCategories.length ? <p role="status">当前飞书表单没有可选费用类型。</p> : null}
          {hasPendingWork ? <section aria-label="待处理 分类" className="workbench-exceptions"><header><strong>待处理</strong><span>{pendingWorkSummary}</span></header><p>疑似重复票据先每组只保留一张；其余票据可直接放大核对、单独确认分类，也可勾选后右键批量归类。</p>{duplicateGroups.length ? <div className="workbench-duplicate-warnings" role="alert"><header><div className="workbench-duplicate-warnings__heading"><strong><AlertTriangle aria-hidden="true" size={16} />疑似重复票据（{duplicateGroups.length} 组）</strong><Button disabled={batchMutationsBlocked || Boolean(deletingItemId)} icon={<Check aria-hidden="true" size={14} />} onClick={() => void keepFirstFromAllDuplicateGroups()}>自动保留每组首张重复票据</Button></div><p>自动处理会保留每组排序最前的一张（同序时保留最早上传的一张）；也可在下方逐组选择。</p></header><div className="workbench-duplicate-list">{duplicateGroups.map(({ id, members, reasons }) => <section aria-label={`重复票据只保留一张：${members.map((item) => item.original_filename).join(' 与 ')}`} className="workbench-duplicate-pair" key={id} role="group"><p>{reasons.join('；')}，{members.length === 2 ? '二选一' : `${members.length} 张中只保留一张`}</p><div>{members.map((item) => <DuplicateChoice disabled={batchMutationsBlocked || Boolean(deletingItemId)} item={item} key={item.id} onKeep={() => void keepOneDuplicate(item, members.filter((candidate) => candidate.id !== item.id))} />)}</div></section>)}</div></div> : null}{standaloneOpenExceptions.map((exception) => { const item = items.find((candidate) => candidate.id === exception.batch_item_id); return <ExceptionResolver categories={selectableCategories} defaultCategories={categories} checked={Boolean(item && selectedItemIds.has(item.id))} deleting={deletingItemId === exception.batch_item_id} exception={exception} item={item} key={exception.id} onDelete={(target) => void removeItem(target)} onOpenCategoryMenu={openCategoryMenu} onPreview={(itemId) => requestDetailSelection(itemId, () => setPreviewOpen(true))} onResolve={onResolve} onSelectItem={(itemId) => requestDetailSelection(itemId)} onToggle={toggleBatchSelection} resolving={batchMutationsBlocked || Boolean(deletingItemId) || resolvingId === exception.id} /> })}</section> : null}
          {hasPendingWork && data && !isInboxView ? <details className="workbench-classified-results"><summary>查看已分类结果（{reviewItems.length - pendingItems.length} 张）</summary>{classificationBoard}</details> : classificationBoard}
        </ScrollArea>
        <ScrollArea as="aside" className="workbench-detail-scroll-area" viewportClassName="workbench-detail" aria-label="发票详情" ref={detailRef}>
          <header><div><h3>发票详情</h3>{selectedItem ? <span>{exportItems.findIndex((item) => item.id === selectedItem.id) + 1} / {exportItems.length}</span> : null}<InlineStatus compact message={detailSaveStatus.message} status={detailSaveStatus.status} /></div>{selectedItem ? <PageActions><Button disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems[0]?.id === selectedItem.id} icon={<ArrowUp aria-hidden="true" size={14} />} onClick={() => void moveExportItem(selectedItem.id, -1)}>上移</Button><Button disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems.at(-1)?.id === selectedItem.id} icon={<ArrowDown aria-hidden="true" size={14} />} onClick={() => void moveExportItem(selectedItem.id, 1)}>下移</Button><Button aria-label="取消选择当前发票" icon={<X aria-hidden="true" size={15} />} onClick={() => requestDetailSelection(null)}>取消选择</Button></PageActions> : null}</header>
          {!data || !selectedItem ? <WorkbenchEmptyDetail categories={categoryNames} /> : <>
            {selectedItemDeleting || (selectedItem.requires_manual_review && !selectedItem.information_confirmed) ? <div className="workbench-detail__actions">{selectedItemDeleting ? <p>上次删除未完成，请点击删除按钮重试。</p> : null}{selectedItem.requires_manual_review && !selectedItem.information_confirmed ? <Button aria-label="确认票面信息" disabled={batchMutationsBlocked || selectedItemDeleting || savingDetail || Boolean(deletingItemId) || movingIds.has(selectedItem.id)} variant="primary" onClick={() => void saveDetail(true)} loading={savingDetail}>{savingDetail ? '正在保存…' : '确认票面信息'}</Button> : null}</div> : null}
            <div className="workbench-preview-shell">{selectedPreviewFailed ? <ErrorState className="workbench-preview-error" title="PDF 高清预览暂时失败" message="可以重试，或直接查看原 PDF 的全部页面。" action={<div className="workbench-preview-error__actions">{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}<Button onClick={() => { setPreviewRetryTokens((current) => ({ ...current, [selectedItem.id]: (current[selectedItem.id] ?? 0) + 1 })); setPreviewFailedIds((current) => { const next = new Set(current); next.delete(selectedItem.id); return next }) }}>重试高清预览</Button></div>} /> : <><img alt={`发票预览：${selectedItem.original_filename}`} className="workbench-preview workbench-preview--image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} /><button aria-label={`放大查看：${selectedItem.original_filename}`} type="button" onClick={() => setPreviewOpen(true)}><span><ZoomIn aria-hidden="true" size={14} />点击放大</span></button></>}</div>
            <div className="workbench-detail__filename"><strong title={selectedItem.original_filename}>{selectedItem.original_filename}</strong></div>
            {selectedItem.amount_verification_status === 'missing' ? <p className="workbench-recognition-warning">{selectedItem.matched_item_type_keys?.includes('铁路电子客票') ? '未识别到铁路电子客票票价，请手动填写金额。' : '未识别到经大写金额核对的“价税合计（小写）”，请手动填写金额。'}</p> : selectedItem.amount_verification_status === 'mismatch' ? <p className="workbench-recognition-warning">“价税合计”大写与小写金额不一致，请查看原票并手动填写正确金额。</p> : selectedItem.amount_verification_status === 'uppercase_verified' ? <p className="workbench-recognition-ok">金额已由通行费发票唯一的“价税合计（大写）”识别。</p> : selectedItem.amount_verification_status === 'verified' ? <p className="workbench-recognition-ok">{selectedItem.matched_item_type_keys?.includes('铁路电子客票') ? '金额已从铁路电子客票票价读取。' : '金额已由“价税合计（小写）”识别，并与左侧大写金额核对一致。'}</p> : null}
            <div className="workbench-detail__form">
              <SelectField ariaLabel="报销类目 *" disabled={!selectableCategories.length || batchMutationsBlocked || selectedItemDeleting} emptyLabel="请选择" label="报销类目 *" options={(readOnlyApproval ? categoryNames : selectableCategories).map((category) => ({ value: category, label: category }))} required sortOptions={false} value={categoryNames.includes(detailDraft.category) ? detailDraft.category : ''} onChange={(category) => setDetailDraft((current) => ({ ...current, category }))} />
              <NumericField allowNegative={false} disabled={batchMutationsBlocked || selectedItemDeleting} error={detailFieldErrors.amount} label="金额（元）*" placeholder="0.00" suffix="元" value={detailDraft.amount} onChange={(amount) => { setDetailFieldErrors((current) => ({ ...current, amount: undefined })); setDetailDraft((current) => ({ ...current, amount })) }} />
              <SelectField ariaLabel="发票类型 *" disabled={batchMutationsBlocked || selectedItemDeleting} label="发票类型 *" options={[{ value: '普通发票', label: '普通发票' }, { value: '增值税专用发票', label: '增值税专用发票' }]} required sortOptions={false} value={detailDraft.invoiceType} onChange={(invoiceType) => setDetailDraft((current) => ({ ...current, invoiceType: invoiceType as DetailDraft['invoiceType'], taxAmount: invoiceType === '普通发票' ? '' : current.taxAmount }))} />
              {detailDraft.invoiceType === '增值税专用发票' ? (
                <NumericField allowNegative={false} disabled={batchMutationsBlocked || selectedItemDeleting} error={detailFieldErrors.taxAmount} label="税额（元）*" placeholder="0.00" suffix="元" value={detailDraft.taxAmount} onChange={(taxAmount) => { setDetailFieldErrors((current) => ({ ...current, taxAmount: undefined })); setDetailDraft((current) => ({ ...current, taxAmount })) }} />
              ) : <small>普通发票无需识别或填写税额。</small>}
              <label><span>备注</span><TextAreaControl disabled={batchMutationsBlocked || selectedItemDeleting} maxLength={500} placeholder="填写报销用途或补充说明" rows={4} value={detailDraft.note} onChange={(event) => setDetailDraft((current) => ({ ...current, note: event.target.value }))} /><small>{detailDraft.note.length} / 500</small></label>
            </div>
            <footer className="workbench-detail__management"><div><strong>文件管理</strong><p>删除后将永久移除当前文件及其分类记录。</p></div><Button aria-label={`删除文件：${selectedItem.original_filename}`} disabled={Boolean(deletingItemId) || (batchMutationsBlocked && !selectedItemDeleting)} icon={<Trash2 aria-hidden="true" size={14} />} variant="danger-subtle" onClick={() => void removeItem(selectedItem)}>删除文件</Button></footer>
          </>}
        </ScrollArea>
      </div>
      <DragOverlay adjustScale={false} dropAnimation={null}>
        {activeDragItem ? <article className="workbench-item workbench-item--overlay" style={{ '--workbench-drag-width': `${activeDragWidth}px` } as CSSProperties}><div className="workbench-item__select"><ReviewItemContent item={activeDragItem} order={visibleItems(items).findIndex((item) => item.id === activeDragItem.id) + 1} overlay /></div>{activeDragItems.length > 1 ? <strong className="workbench-drag-count">{activeDragItems.length} 张一起移动</strong> : null}</article> : null}
      </DragOverlay>
    </DndContext>
    <CategoryContextMenu categories={selectableCategories} deleting={Boolean(deletingItemId)} initialFocus={Boolean(categoryMenu?.initialFocus)} items={categoryMenuItems} moving={categoryMenuItems.some((item) => movingIds.has(item.id))} open={Boolean(categoryMenu && categoryMenuItems.length)} point={categoryMenu?.point ?? { x: 0, y: 0 }} triggerRef={categoryMenuTriggerRef} onClose={closeCategoryMenu} onDelete={() => void removeSelectedItems(categoryMenuItems)} onSelect={reclassifySelection} />
    <Modal className="workbench-invoice-classify-modal" mobilePresentation="sheet" open={invoiceClassifyModalOpen && !readOnlyApproval} title={`发票分类（${files.length}）`} onClose={() => { if (!uploading) setInvoiceClassifyModalOpen(false) }}>
      <div className="workbench-invoice-classify-modal__body">
        <div className="workbench-invoice-classify-modal__category">
          <SelectField
            ariaLabel="本次文件分类"
            disabled={!selectableCategories.length || loading || uploading || uploadingItineraries || batchMutationsBlocked}
            emptyLabel="自动识别分类"
            label="归类方式"
            options={selectableCategories.map((category) => ({ value: category, label: category }))}
            sortOptions={false}
            value={currentUploadCategory}
            onChange={setUploadCategory}
          />
        </div>
        <div className="workbench-invoice-classify-modal__list-head">
          <strong>待上传发票（{files.length}）</strong>
          <div className="workbench-invoice-classify-modal__list-actions">
            <FileInput
              accept="application/pdf,image/jpeg,image/png,.pdf,.jpg,.jpeg,.png"
              buttonLabel="继续添加"
              className="workbench-modal-invoice-file-input"
              disabled={loading || uploading || uploadingItineraries || batchMutationsBlocked}
              instruction="继续添加"
              label="继续添加发票"
              multiple
              placeholder=""
              variant="compact"
              onFilesSelect={selectReimbursementFiles}
            />
            {files.length > 0 ? (
              <TextAction danger disabled={uploading || batchMutationsBlocked} onClick={clearFiles}>清空全部</TextAction>
            ) : null}
          </div>
        </div>
        {files.length > 0 ? (
          <ScrollArea className="workbench-pending-invoices-scroll" viewportClassName="workbench-pending-invoices-viewport">
            <ul aria-label="本次待导入发票" className="workbench-itinerary-list workbench-pending-invoices-list">
              {files.map((file) => (
                <li key={`${file.name}-${file.size}-${file.lastModified}`}>
                  <span className="workbench-pending-invoices-list__name" title={file.name}>{file.name}</span>
                  <small>{Math.max(1, Math.round(file.size / 1024))} KB</small>
                  <TextAction
                    aria-label={`移除待上传发票：${file.name}`}
                    danger
                    disabled={uploading || batchMutationsBlocked}
                    icon={<Trash2 aria-hidden="true" size={14} />}
                    onClick={() => removePendingFile(file)}
                  >
                    移除
                  </TextAction>
                </li>
              ))}
            </ul>
          </ScrollArea>
        ) : (
          <div className="workbench-attachments-modal__empty">暂无待上传发票，点击「继续添加」或在工作台上传区选择、拖拽或粘贴文件。</div>
        )}
      </div>
      <ModalActions align="end">
        <Button disabled={uploading} onClick={() => setInvoiceClassifyModalOpen(false)}>关闭</Button>
        <Button
          disabled={files.length === 0 || uploading || uploadingItineraries || loading || batchMutationsBlocked}
          loading={uploading}
          variant="primary"
          onClick={() => void upload()}
        >
          {currentUploadCategory
            ? data ? `追加并归入${currentUploadCategory}` : `创建批次并归入${currentUploadCategory}`
            : data ? '追加并自动分类' : '创建批次并自动分类'}
        </Button>
      </ModalActions>
    </Modal>
    <Modal className="workbench-attachments-modal" mobilePresentation="sheet" open={attachmentsModalOpen} title={readOnlyApproval ? `其他附件（${attachments.length}）` : `管理其他附件（${attachments.length} / ${MAX_OTHER_ATTACHMENTS}）`} onClose={() => setAttachmentsModalOpen(false)}>
      <p className="workbench-attachments-modal__hint">
        {readOnlyApproval
          ? '以下附件已随该报销审批一同提交，仅供查看。'
          : `行程单、付费截图等其他附件将随本批次一同提交飞书；当前还可添加 ${remainingAttachmentCount} 个。`}
      </p>
      {attachments.length > 0 ? (
        <ul aria-label={readOnlyApproval ? '随审批提交的其他附件' : '已上传的其他附件'} className="workbench-itinerary-list workbench-itinerary-list--modal">
          {attachments.map((attachment) => (
            <li key={attachment.id}>
              <a href={batchAttachmentFileUrl(data?.batch.id ?? '', attachment.id)} rel="noreferrer" target="_blank" title={attachment.original_filename}>{attachment.original_filename}</a>
              <small>{Math.max(1, Math.round(attachment.stored_size_bytes / 1024))} KB</small>
              {!readOnlyApproval ? (
                <TextAction aria-label={deletingAttachmentId === attachment.id ? `正在删除：${attachment.original_filename}` : `删除其他附件：${attachment.original_filename}`} danger disabled={batchMutationsBlocked || Boolean(deletingAttachmentId)} icon={<Trash2 aria-hidden="true" size={14} />} onClick={() => void removeAttachment(attachment)}>删除</TextAction>
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <div className="workbench-attachments-modal__empty">暂无已上传的其他附件，可在工作台上方点击「上传附件」添加。</div>
      )}
      <ModalActions align="end"><Button onClick={() => setAttachmentsModalOpen(false)}>关闭</Button></ModalActions>
    </Modal>
    <Modal className="workbench-preview-modal" mobilePresentation="sheet" open={previewOpen && Boolean(selectedItem && data)} title={selectedItem ? `查看发票：${selectedItem.original_filename}` : '查看发票'} onClose={() => setPreviewOpen(false)}>{selectedItem && data ? <div className="workbench-preview-modal__content">{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}{selectedPreviewFailed ? <ErrorState className="workbench-preview-error" title="PDF 高清预览暂时失败" message="可以重试，或直接查看上方原 PDF。" action={<Button onClick={() => { setPreviewRetryTokens((current) => ({ ...current, [selectedItem.id]: (current[selectedItem.id] ?? 0) + 1 })); setPreviewFailedIds((current) => { const next = new Set(current); next.delete(selectedItem.id); return next }) }}>重试高清预览</Button>} /> : <img alt={`放大发票预览：${selectedItem.original_filename}`} className="workbench-preview-modal__frame workbench-preview-modal__image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} />}</div> : null}</Modal>
    <Modal className="receipt-account-modal" mobilePresentation="sheet" open={receiptAccountOpen} title="收款账户" onClose={() => { if (!receiptAccountSaving) setReceiptAccountOpen(false) }}>
      <p className="receipt-account-modal__hint">该设置仅属于当前用户（也可在侧栏「偏好设置」中维护）。请完整保留三行格式，提交飞书审批时会自动填入“报销款收款账户”。</p>
      {receiptAccountError ? <ErrorState message={receiptAccountError} action={receiptAccountLoading ? undefined : <Button onClick={() => void openReceiptAccountSettings()}>重试</Button>} /> : null}
      {receiptAccountLoading ? <LoadingState motif="sync" message="正在加载收款账户…" /> : <TextAreaField id="receipt-account-value" label="报销款收款账户" maxLength={1000} rows={6} value={receiptAccountValue} onChange={setReceiptAccountValue} />}
      <ModalActions align="end"><Button disabled={receiptAccountLoading || receiptAccountSaving} icon={<Save size={15} />} variant="primary" onClick={() => void persistReceiptAccountSettings()} loading={receiptAccountSaving}>{'保存收款账户'}</Button><Button disabled={receiptAccountSaving} onClick={() => setReceiptAccountOpen(false)}>取消</Button></ModalActions>
    </Modal>
    {data && bindingGroup ? <InvoiceGroupApprovalModal key={`${data.batch.id}:${bindingGroup.id}`} batch={data.batch} group={bindingGroup} title={`关联审批，发票组 ${invoiceGroups.indexOf(bindingGroup) + 1}`} disabled={batchMutationsBlocked} saving={groupSaving} onChange={persistInvoiceGroups} onClose={() => setBindingGroupId(null)} /> : null}
    <SubmissionReviewModal batchId={data?.batch.id ?? ''} categories={selectableCategories} companyOptionId={feishuCompanyOptionId} connectSelections={feishuConnectSelections} reimbursementPurpose={feishuReimbursementPurpose} workflowValues={feishuWorkflowValues} connectionId={feishuConnectionId} targetLabel={workflowTarget.label} targetApprovalName={workflowTarget.target?.approvalName} error={feishuSubmitError} isRevision={Boolean(data?.batch.feishuRevision)} revision={data?.batch.feishuRevision} items={exportItems} loadingConnection={feishuPreviewLoading} onClearError={() => setFeishuSubmitError('')} onClose={closeSubmissionReview} onRetry={() => void submitToFeishu()} onCompanyOptionChange={setFeishuCompanyOptionId} onConnectSelectionChange={(selectionKey, value) => setFeishuConnectSelections((current) => ({ ...current, [selectionKey]: value }))} onReimbursementPurposeChange={setFeishuReimbursementPurpose} onWorkflowValueChange={(selectionKey, value) => setFeishuWorkflowValues((current) => ({ ...current, [selectionKey]: value }))} onOpenWorkflowDefaults={openWorkflowDefaultsSettings} onRerecognize={rerecognizeSubmissionReviewItem} onSaveItem={saveSubmissionReviewItem} onSubmit={(reviewedItemIds) => void confirmFeishuSubmission(reviewedItemIds)} open={feishuReviewOpen && Boolean(data)} preview={feishuPreview} submitting={feishuSubmitting} />
    {feishuPreview ? (
      <WorkflowDefaultsModal
        companyField={feishuPreview.companyField}
        connectionName={feishuPreview.connectionName}
        currentCompanyOptionId={feishuCompanyOptionId}
        currentWorkflowValues={feishuWorkflowValues}
        error={workflowDefaultsError}
        open={workflowDefaultsOpen}
        savedCompanyOptionId={feishuPreview.defaultCompanyOptionId ?? ''}
        savedWorkflowValues={feishuPreview.defaultWorkflowValues ?? {}}
        saving={workflowDefaultsSaving}
        workflowFields={(feishuPreview.workflowFields ?? []).filter((field) => field.placement === 'topLevel')}
        onClose={() => setWorkflowDefaultsOpen(false)}
        onSave={persistWorkflowDefaultsSettings}
      />
    ) : null}
    {confirmDialog}
  </div>
}
