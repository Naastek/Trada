import { InvoiceApprovalGroupRow, type CategoryConnectOptionsState } from './InvoiceApprovalGroupRow'
import { ScrollArea } from '@trada/ui/scrollArea'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { AlertTriangle, ArrowDown, ArrowUp, Check, ExternalLink, FileText, Paperclip, Pencil, RotateCw, Save, Send, Settings, Trash2, Upload, X, ZoomIn } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type CSSProperties, type SetStateAction } from 'react'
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
import { batchAttachmentFileUrl, batchItemFileUrl, batchItemReadablePreviewUrl, createBatch, deleteBatch, deleteBatchAttachment, deleteBatchItem, fetchBatch, fetchBatches, fetchInvoiceGroupOptions, fetchReceiptAccountSetting, isRuleWritePartialFailure, requestErrorStatus, previewFeishuSubmission, reconcileFeishuSubmission, recognizeMissingBatchItems, reclassifyItems, renameBatch, reorderItems, rerecognizeBatchItem, resolveException, saveFeishuWorkflowDefaults, saveReceiptAccountSetting, saveInvoiceGroups, type InvoiceGroupsChange, submitFeishuApproval, updateBatchItem, updateBatchItemsNote, uploadBatchAttachments, uploadBatchItemAttachments, uploadBatchItems, type BatchAttachment, type BatchItem, type BatchSummary, type Exception, type FeishuApprovalRecord, type FeishuPreview, type FeishuWorkflowDefaultsSetting, type ReceiptAccountSetting } from '../api/client'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { SubmissionReviewModal } from './SubmissionReviewModal'
import { WorkflowDefaultsModal } from './WorkflowDefaultsFields'
import { resolvePreviewWorkflowState } from './workflowDefaultsHelpers'
import { dispatchExpensesToast } from './toastEvents'
import { applyReclassificationResponse, dragSelectionItems, pointerFirstCollisionDetection, type WorkbenchBatchPayload } from './workbenchMove'
type BatchPayload = WorkbenchBatchPayload
import { AllCategoriesTab, BatchAttachmentsTab, CategoryContextMenu, CategoryFocusTab, CategoryGroup, DuplicateChoice, ExceptionResolver, InboxCategoryTab, InlineDropUploadSurface, NewInvoiceGroupDrop, ReviewItemContent } from './WorkbenchReviewComponents'
import { ATTACHMENT_FILE_ACCEPT, attachmentExtensionLabel, automaticDuplicateKeeper, buildDuplicateGroups, detailDraftAttemptKey, detailDraftFor, EMPTY_DETAIL_DRAFT, EMPTY_ITEMS, errorMessage, exportOrder, extractClipboardFiles, isEditableTarget, isLikelyItineraryFile, isPdfMergeableAttachmentMediaType, isSelectableCategory, mergeById, mergeFiles, noRefresh, noop, sameDetailDraft, totalAmount, usesReadablePdfPreview, visibleItems, withSortOrder, type DetailDraft } from './workbenchHelpers'
const MAX_USER_BATCH_COUNT = 6
const NEW_BATCH_TAB_VALUE = '__new_batch__'
const ALL_CATEGORIES_KEY = '__all__'
const INBOX_CATEGORY_KEY = '__inbox__'
const ATTACHMENTS_CATEGORY_KEY = '__attachments__'
const VIRTUAL_FIRST_GROUP_PREFIX = 'virtual-first:'
const virtualFirstGroupId = (category: string) => `${VIRTUAL_FIRST_GROUP_PREFIX}${category}`
const isVirtualFirstGroupId = (groupId: string) => groupId.startsWith(VIRTUAL_FIRST_GROUP_PREFIX)
const SUPPORTED_UPLOAD_EXT_RE = /\.(pdf|jpe?g|png)$/i
const SUPPORTED_UPLOAD_MIME_TYPES = new Set(['application/pdf', 'image/jpeg', 'image/png'])

function isSupportedUploadFile(file: File): boolean {
  return SUPPORTED_UPLOAD_MIME_TYPES.has(file.type) || SUPPORTED_UPLOAD_EXT_RE.test(file.name)
}

function findOldestBatch(batches: BatchSummary[]): BatchSummary | null {
  if (!batches.length) return null
  return [...batches].sort((left, right) => left.created_at.localeCompare(right.created_at)
    || left.updated_at.localeCompare(right.updated_at)
    || left.id.localeCompare(right.id))[0] ?? null
}

export function Workbench({ categories, authUserId = null, isActive = true, syncNonce = 0, activeBatchId = null, readOnlyApproval = null, onActiveBatchChange = noop, onCloseReadOnly = noop, onDirtyChange, onRefresh = noRefresh, onNavigateToHistory }: { categories: string[]; authUserId?: string | null; currentUserName?: string; isActive?: boolean; syncNonce?: number; activeBatchId?: string | null; readOnlyApproval?: FeishuApprovalRecord | null; onActiveBatchChange?: (batchId: string | null) => void; onCloseReadOnly?: () => void; onDirtyChange?: (dirty: boolean) => void; onRefresh?: () => Promise<void>; onNavigateToHistory?: (submissionId?: string | null) => void }) {
  const submissionStatusId = useId()
  const initialRequestedBatchId = readOnlyApproval?.batchId ?? activeBatchId
  const [initialBatchesCache] = useState(() =>
    authUserId ? readCachedExpensesEndpoint<{ batches: BatchSummary[] }>(authUserId, '/api/batches')?.data.batches ?? null : null,
  )
  const [initialBatchPayloadCache] = useState(() =>
    authUserId && initialRequestedBatchId
      ? readCachedExpensesEndpoint<BatchPayload>(authUserId, `/api/batches/${encodeURIComponent(initialRequestedBatchId)}`)?.data ?? null
      : null,
  )
  const batchCacheRef = useRef<Map<string, BatchPayload>>(
    new Map(initialBatchPayloadCache ? [[initialBatchPayloadCache.batch.id, initialBatchPayloadCache]] : []),
  )
  const readPersistedBatch = useCallback(
    (batchId: string | null | undefined): BatchPayload | null => {
      if (!batchId) return null
      const cachedInMemory = batchCacheRef.current.get(batchId)
      if (cachedInMemory) return cachedInMemory
      if (!authUserId) return null
      const persisted = readCachedExpensesEndpoint<BatchPayload>(authUserId, `/api/batches/${encodeURIComponent(batchId)}`)?.data ?? null
      if (persisted) batchCacheRef.current.set(batchId, persisted)
      return persisted
    },
    [authUserId],
  )
  const [data, setRawData] = useState<BatchPayload | null>(() => initialBatchPayloadCache)
  const setData = useCallback((update: SetStateAction<BatchPayload | null>) => {
    setRawData((current) => {
      const next = typeof update === 'function' ? update(current) : update
      if (next) batchCacheRef.current.set(next.batch.id, next)
      return next
    })
  }, [])
  const [groupSaving, setGroupSaving] = useState(false)
  const groupSaveInFlight = useRef(false)
  const [savingBindingGroupId, setSavingBindingGroupId] = useState<string | null>(null)
  const [groupBindingErrors, setGroupBindingErrors] = useState<Record<string, string>>({})
  const [categoryConnectOptions, setCategoryConnectOptions] = useState<Record<string, CategoryConnectOptionsState>>({})
  const categoryConnectRequestedRef = useRef<Set<string>>(new Set())
  const mountedRef = useRef(true)
  const [categoryConnectRetryNonce, setCategoryConnectRetryNonce] = useState(0)
  const [batches, setBatches] = useState<BatchSummary[]>(() => initialBatchesCache ?? [])
  const [batchesLoading, setBatchesLoading] = useState(() => !initialBatchesCache)
  const [batchesError, setBatchesError] = useState('')
  const [batchesLoaded, setBatchesLoaded] = useState(() => Boolean(initialBatchesCache))
  const batchesLoadedRef = useRef(Boolean(initialBatchesCache))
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
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null)
  const batchAttachmentInputRef = useRef<HTMLInputElement>(null)
  const [detailSaveStatus, setDetailSaveStatus] = useState<{ status: InlineStatusState; message?: string }>({ status: 'idle' })
  const [detailFieldErrors, setDetailFieldErrors] = useState<{ amount?: string; taxAmount?: string }>({})
  const [itineraryFiles, setItineraryFiles] = useState<File[]>([])
  const [uploading, setUploading] = useState(false)
  const [uploadingItineraries, setUploadingItineraries] = useState(false)
  const [uploadingItemAttachments, setUploadingItemAttachments] = useState(false)
  const [itemAttachmentDragOver, setItemAttachmentDragOver] = useState(false)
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
  const [submittedGuideOpen, setSubmittedGuideOpen] = useState(false)
  const [submittedGuideIsRevision, setSubmittedGuideIsRevision] = useState(false)
  const [submittedGuideSubmissionId, setSubmittedGuideSubmissionId] = useState<string | null>(null)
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
  const [selectionAnchorId, setSelectionAnchorId] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<'categories' | 'review' | 'detail'>('review')
  const [focusedCategoryName, setFocusedCategoryName] = useState(ALL_CATEGORIES_KEY)
  const [previewOpen, setPreviewOpen] = useState(false)
  const [previewFailedIds, setPreviewFailedIds] = useState<Set<string>>(new Set())
  const [previewRetryTokens, setPreviewRetryTokens] = useState<Record<string, number>>({})
  const [detailDraft, setDetailDraft] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [detailBaseline, setDetailBaseline] = useState<DetailDraft>(EMPTY_DETAIL_DRAFT)
  const [savingDetail, setSavingDetail] = useState(false)
  const [batchNoteDraft, setBatchNoteDraft] = useState('')
  const [batchNoteDirty, setBatchNoteDirty] = useState(false)
  const [savingBatchNote, setSavingBatchNote] = useState(false)
  const [batchNoteSaveStatus, setBatchNoteSaveStatus] = useState<{ status: InlineStatusState; message?: string }>({ status: 'idle' })
  const failedBatchNoteKeyRef = useRef('')
  const refreshSequence = useRef(0)
  const batchUploadInFlightRef = useRef(false)
  const failedDetailAutoSaveKeyRef = useRef('')
  const selectedItemIdRef = useRef<string | null>(null)
  const feishuPreviewRequestSequence = useRef(0)
  const feishuConnectionIdRef = useRef('')
  const requestedBatchId = readOnlyApproval?.batchId ?? activeBatchId
  const activeBatchIdRef = useRef(requestedBatchId)
  const [targetBatchId, setTargetBatchId] = useState(requestedBatchId)
  const [hasPresentedWorkbench, setHasPresentedWorkbench] = useState(() => Boolean(initialBatchPayloadCache))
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
      workflowTarget.reload(); closeSubmissionReview(); setFeishuCompanyOptionId(''); setFeishuConnectSelections({}); setFeishuWorkflowValues({}); categoryConnectRequestedRef.current.clear(); setCategoryConnectOptions({}); setGroupBindingErrors({}); void loadBatches(true)
    },
    onFailure: async (batch, created) => {
      if (created) { activeBatchIdRef.current = batch.id; setTargetBatchId(batch.id); onActiveBatchChange(batch.id) }
      await refreshBatch(batch.id)
    },
  })
  const targetSaving = targetSelection.saving
  const selectBatchTarget = targetSelection.select
  const autoSyncedDraftKeyRef = useRef('')
  const autoGroupedKeyRef = useRef('')
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor))
  const items = data ? data.items : EMPTY_ITEMS
  const invoiceGroups = useMemo(() => data?.batch.invoiceApprovalGroups ?? [], [data?.batch.invoiceApprovalGroups])
  const groupConnectionId = data?.batch.feishuRevision?.connectionId || data?.batch.feishu_target_connection_id || ''
  const attachments = useMemo(() => data?.attachments ?? [], [data?.attachments])
  const batchAttachments = useMemo(() => attachments.filter((attachment) => !attachment.batch_item_id), [attachments])
  const invoiceAttachmentsByItemId = useMemo(() => {
    const map = new Map<string, BatchAttachment[]>()
    for (const attachment of attachments) {
      if (!attachment.batch_item_id) continue
      const list = map.get(attachment.batch_item_id) ?? []
      list.push(attachment)
      map.set(attachment.batch_item_id, list)
    }
    return map
  }, [attachments])
  const attachmentCountByItemId = useMemo(
    () => new Map([...invoiceAttachmentsByItemId.entries()].map(([itemId, list]) => [itemId, list.length])),
    [invoiceAttachmentsByItemId],
  )
  const openExceptions = useMemo(() => data?.exceptions.filter((exception) => exception.status === 'open') ?? [], [data])
  const duplicateGroups = useMemo(() => buildDuplicateGroups(items), [items])
  const duplicateMemberIds = useMemo(() => new Set(duplicateGroups.flatMap((group) => group.members.map((item) => item.id))), [duplicateGroups])
  const standaloneOpenExceptions = useMemo(() => openExceptions.filter((exception) => !duplicateMemberIds.has(exception.batch_item_id)), [duplicateMemberIds, openExceptions])
  const reviewItems = useMemo(() => visibleItems(items), [items])
  const pendingItems = reviewItems.filter((item) => item.classification_status === 'exception')
  const expenseTypes = targetSaving ? undefined : workflowTarget.expenseTypes
  const expenseTypeOptionByLabel = useMemo(
    () => new Map((expenseTypes?.options ?? []).map((option) => [option.label, option])),
    [expenseTypes?.options],
  )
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
  const requiredConnectCategories = useMemo(
    () => new Set([...expenseTypeOptionByLabel.entries()].filter(([, option]) => Boolean(option.detailConnectRequired)).map(([label]) => label)),
    [expenseTypeOptionByLabel],
  )
  const occupiedCategoryNames = useMemo(() => boardCategoryNames.filter((category) => (
    reviewItems.some((item) => item.classification_status !== 'exception' && item.classification_category === category)
    || invoiceGroups.some((group) => group.category === category)
  )), [boardCategoryNames, invoiceGroups, reviewItems])
  const inboxItems = useMemo(() => reviewItems.filter((item) => (
    item.classification_status === 'exception'
    || !isSelectableCategory(item.classification_category ?? '')
    || ((readOnlyApproval || expenseTypesResolved) && !categoryNames.includes(item.classification_category ?? ''))
  )), [categoryNames, expenseTypesResolved, readOnlyApproval, reviewItems])
  const focusedCategory = focusedCategoryName === ALL_CATEGORIES_KEY || focusedCategoryName === INBOX_CATEGORY_KEY || focusedCategoryName === ATTACHMENTS_CATEGORY_KEY
    ? focusedCategoryName
    : categoryNames.includes(focusedCategoryName) ? focusedCategoryName : ALL_CATEGORIES_KEY
  const exportItems = useMemo(() => visibleItems(items), [items])
  const itemsForCategoryFocus = useCallback((categoryKey: string) => {
    if (categoryKey === ALL_CATEGORIES_KEY) return exportItems
    if (categoryKey === INBOX_CATEGORY_KEY) return inboxItems
    if (categoryKey === ATTACHMENTS_CATEGORY_KEY) return EMPTY_ITEMS
    return reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === categoryKey)
  }, [exportItems, inboxItems, reviewItems])
  const selectedBatchAttachment = selectedAttachmentId
    ? batchAttachments.find((attachment) => attachment.id === selectedAttachmentId) ?? null
    : null
  const scopedDetailItems = useMemo(() => itemsForCategoryFocus(focusedCategory), [focusedCategory, itemsForCategoryFocus])
  const unconfirmedItems = exportItems.filter((item) => item.requires_manual_review && !item.information_confirmed)
  const missingAmountItems = exportItems.filter((item) => item.amount_cents == null)
  const selectedItem = selectedItemId ? exportItems.find((item) => item.id === selectedItemId) ?? null : null
  const detailScopeIndex = selectedItem ? scopedDetailItems.findIndex((item) => item.id === selectedItem.id) : -1
  const detailCounterItems = detailScopeIndex >= 0 ? scopedDetailItems : exportItems
  const detailCounterIndex = detailScopeIndex >= 0 ? detailScopeIndex : (selectedItem ? exportItems.findIndex((item) => item.id === selectedItem.id) : -1)
  const prevPreviewItem = detailCounterIndex > 0 ? detailCounterItems[detailCounterIndex - 1] ?? null : null
  const nextPreviewItem = detailCounterIndex >= 0 && detailCounterIndex < detailCounterItems.length - 1 ? detailCounterItems[detailCounterIndex + 1] ?? null : null
  const checkedItems = useMemo(() => exportItems.filter((item) => selectedItemIds.has(item.id)), [exportItems, selectedItemIds])
  const checkedSelectionKey = useMemo(() => checkedItems.map((item) => item.id).sort().join(','), [checkedItems])
  const isMultiSelectDetail = !readOnlyApproval && checkedItems.length > 1
  const checkedNotesDistinct = useMemo(() => [...new Set(checkedItems.map((item) => (item.note ?? '').trim()))], [checkedItems])
  const batchNotesMixed = checkedItems.length > 1 && checkedNotesDistinct.length > 1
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
  const itineraryMutationPending = itineraryFiles.length > 0 || uploadingItineraries || uploadingItemAttachments || Boolean(deletingAttachmentId)
  const receiptPending = submissionUncertain || data?.batch.status === 'submit_unknown' || data?.batch.status === 'resubmit_unknown' || data?.batch.status === 'exporting'
  const submissionLocked = receiptPending || feishuSubmitting || reconciling
  const batchMutationsBlocked = groupSaving || targetSaving || Boolean(data) && (submissionLocked || Boolean(readOnlyApproval) || !batchAuthoritative || loading || uploading || uploadingItineraries || uploadingItemAttachments || hasPersistedDeletion || movingCurrentBatch || Boolean(deletingItemId) || Boolean(deletingAttachmentId))
  const selectedItemDeleting = selectedItem?.classification_status === 'deleting'
  const detailDirty = Boolean(selectedItem && !sameDetailDraft(detailDraft, detailBaseline))
  const exportBlocked = batchMutationsBlocked || detailDirty || itineraryMutationPending || uploading || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || pendingItems.length > 0 || openExceptions.length > 0 || duplicateGroups.length > 0 || unconfirmedItems.length > 0 || missingAmountItems.length > 0 || exportItems.length === 0

  function focusCategory(category: string) { setFocusedCategoryName(category) }
  function selectCategoryFocus(nextCategory: string) {
    if (nextCategory === ATTACHMENTS_CATEGORY_KEY) {
      requestDetailSelection(null, () => {
        setSelectedAttachmentId((current) => current && batchAttachments.some((attachment) => attachment.id === current) ? current : (batchAttachments[0]?.id ?? null))
        focusCategory(ATTACHMENTS_CATEGORY_KEY)
        setMobilePane('review')
      })
      return
    }
    const nextScopedItems = itemsForCategoryFocus(nextCategory)
    const keepCurrentSelection = !selectedItem || nextScopedItems.some((item) => item.id === selectedItem.id)
    if (keepCurrentSelection) {
      focusCategory(nextCategory)
      setMobilePane('review')
      return
    }
    const nextItemId = nextScopedItems[0]?.id ?? null
    requestDetailSelection(nextItemId, () => {
      focusCategory(nextCategory)
      setMobilePane('review')
    })
  }
  function clearBatchSelection() { setSelectionAnchorId(null); setSelectedItemIds(new Set()) }
  function setItems(update: SetStateAction<BatchItem[]>) { setData((current) => current ? { ...current, items: typeof update === 'function' ? update(current.items) : update } : current) }
  function clearItineraryFiles() { setItineraryFiles([]) }
  useEffect(() => {
    if (selectedAttachmentId && !selectedBatchAttachment) {
      setSelectedAttachmentId(batchAttachments[0]?.id ?? null)
    } else if (focusedCategoryName === ATTACHMENTS_CATEGORY_KEY && !selectedAttachmentId && batchAttachments.length > 0) {
      setSelectedAttachmentId(batchAttachments[0]!.id)
    }
  }, [batchAttachments, focusedCategoryName, selectedAttachmentId, selectedBatchAttachment])
  useEffect(() => {
    if (readOnlyApproval || !data?.batch || data.batch.feishuRevision || !workflowTarget.needsSync || !workflowTarget.fallbackTarget?.connectionId || targetSaving || !batchAuthoritative || batchMutationsBlocked || detailDirty || feishuReviewOpen) return
    const syncKey = `${data.batch.id}:${data.batch.updated_at}:${workflowTarget.fallbackTarget.connectionId}`
    if (autoSyncedDraftKeyRef.current === syncKey) return
    autoSyncedDraftKeyRef.current = syncKey
    void selectBatchTarget(workflowTarget.fallbackTarget.connectionId).catch((cause) => {
      setError(errorMessage(cause, '报销流程自动绑定失败，请刷新后重试。'))
    })
  }, [batchAuthoritative, batchMutationsBlocked, data?.batch, detailDirty, feishuReviewOpen, readOnlyApproval, selectBatchTarget, targetSaving, workflowTarget.fallbackTarget?.connectionId, workflowTarget.needsSync])
  useEffect(() => {
    if (selectedItemId && !selectedItem) setSelectedItemId(null)
  }, [selectedItem, selectedItemId])
  useEffect(() => {
    if (focusedCategoryName !== ALL_CATEGORIES_KEY && focusedCategoryName !== INBOX_CATEGORY_KEY && focusedCategoryName !== ATTACHMENTS_CATEGORY_KEY && !categoryNames.includes(focusedCategoryName)) setFocusedCategoryName(ALL_CATEGORIES_KEY)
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
      setDetailSaveStatus({ status: 'idle' })
      setDetailFieldErrors({})
      const item = itemId ? items.find((candidate) => candidate.id === itemId) : null
      if (item && item.kind === 'invoice' && item.classification_status !== 'deleting') setSelectionAnchorId(item.id)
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
  const previewNavigationRef = useRef<{ prev: () => void; next: () => void }>({ prev: noop, next: noop })
  previewNavigationRef.current = {
    prev: () => { if (prevPreviewItem) requestDetailSelection(prevPreviewItem.id) },
    next: () => { if (nextPreviewItem) requestDetailSelection(nextPreviewItem.id) },
  }
  useEffect(() => {
    if (!previewOpen || !selectedItem || !data) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowUp' || event.key === 'ArrowLeft') {
        event.preventDefault()
        previewNavigationRef.current.prev()
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowRight') {
        event.preventDefault()
        previewNavigationRef.current.next()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [data, previewOpen, selectedItem])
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
  const hydratedInitialBatchRef = useRef(Boolean(initialBatchPayloadCache))
  useEffect(() => {
    if (!hydratedInitialBatchRef.current || !initialRequestedBatchId) return
    hydratedInitialBatchRef.current = false
    void refreshBatch(initialRequestedBatchId, { silent: true })
  }, [initialRequestedBatchId, refreshBatch])
  useEffect(() => {
    if (!batchesLoaded || syncNonce !== syncedNonce) return
    if (!requestedBatchId || activeBatchIdRef.current !== requestedBatchId) return
    const openFromCacheOrFetch = (batchId: string) => {
      const cached = readPersistedBatch(batchId)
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
  }, [batches, batchesError, batchesLoaded, data?.batch.id, onActiveBatchChange, readOnlyApproval, readPersistedBatch, refreshBatch, requestedBatchId, syncNonce, syncedNonce])
  function openBatch(batchId: string) {
    if (targetSaving || submissionLocked || movingCurrentBatch || deletingItemId || deletingBatchId || uploading || uploadingItineraries || deletingAttachmentId) return
    discardPendingItinerariesBefore(() => discardDirtyDetailBefore(() => {
      setError('')
      if (batchId === activeBatchId && data?.batch.id === batchId) { void refreshBatch(batchId, { silent: true }); return }
      activeBatchIdRef.current = batchId
      setTargetBatchId(batchId)
      refreshSequence.current += 1
      const cached = readPersistedBatch(batchId)
      setSelectedItemId(null)
      setSelectedAttachmentId(null)
      clearBatchSelection()
      setPreviewOpen(false)
      setEditingTitle(false)
      setTitleDraft('')
      setPendingBatchTitle('')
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
    setSelectedAttachmentId(null)
    clearBatchSelection()
    setPreviewOpen(false)
    setEditingTitle(false)
    setTitleDraft('')
    setPendingBatchTitle('')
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
      setDetailSaveStatus({ status: 'idle' })
      return
    }
    if (parsedAmount === null) {
      setDetailFieldErrors({ amount: '请填写发票金额。' })
      setDetailSaveStatus({ status: 'idle' })
      return
    }
    if (!detailDraft.category || (detailDraft.category !== detailBaseline.category && !selectableCategories.includes(detailDraft.category))) { setError('请选择报销类目。'); return }
    if (detailDraft.invoiceType === '增值税专用发票' && (parsedTaxAmount === null || !Number.isFinite(parsedTaxAmount) || parsedTaxAmount < 0)) {
      setDetailFieldErrors({ taxAmount: parsedTaxAmount === null ? '请填写增值税专用发票税额。' : '请输入有效的税额。' })
      setDetailSaveStatus({ status: 'idle' })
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
    if (!isMultiSelectDetail) {
      setBatchNoteDirty(false)
      setBatchNoteSaveStatus({ status: 'idle' })
      failedBatchNoteKeyRef.current = ''
      return
    }
    const commonNote = checkedNotesDistinct.length === 1 ? (checkedNotesDistinct[0] ?? '') : ''
    setBatchNoteDraft(commonNote)
    setBatchNoteDirty(false)
    setBatchNoteSaveStatus({ status: 'idle' })
    failedBatchNoteKeyRef.current = ''
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [checkedSelectionKey, isMultiSelectDetail])
  const saveBatchNote = useCallback(async () => {
    if (!data || !isMultiSelectDetail || !batchNoteDirty || savingBatchNote || batchMutationsBlocked) return
    const batchId = data.batch.id
    const targetIds = checkedItems.map((item) => item.id)
    if (!targetIds.length) return
    const noteToSave = batchNoteDraft
    const attemptKey = `${targetIds.join(',')}::${noteToSave}`
    setSavingBatchNote(true)
    setError('')
    setBatchNoteSaveStatus({ status: 'saving', message: '正在批量保存备注…' })
    try {
      const response = await updateBatchItemsNote(batchId, targetIds, noteToSave)
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => current?.batch.id === batchId
        ? { ...response, attachments: response.attachments ?? current.attachments ?? [] }
        : current)
      const normalizedNote = noteToSave.trim()
      if (selectedItemIdRef.current && targetIds.includes(selectedItemIdRef.current)) {
        setDetailDraft((current) => ({ ...current, note: normalizedNote }))
        setDetailBaseline((current) => ({ ...current, note: normalizedNote }))
      }
      failedBatchNoteKeyRef.current = ''
      setBatchNoteDirty(false)
      setBatchNoteSaveStatus({ status: 'saved', message: `已同步到 ${targetIds.length} 张发票` })
    } catch (cause) {
      failedBatchNoteKeyRef.current = attemptKey
      const message = errorMessage(cause, '批量保存备注失败')
      setBatchNoteSaveStatus({ status: 'error', message })
    } finally {
      setSavingBatchNote(false)
    }
  }, [batchMutationsBlocked, batchNoteDirty, batchNoteDraft, checkedItems, data, isMultiSelectDetail, savingBatchNote, setData])
  useEffect(() => {
    if (!isMultiSelectDetail || !batchNoteDirty || savingBatchNote || batchMutationsBlocked) return
    const attemptKey = `${checkedItems.map((item) => item.id).join(',')}::${batchNoteDraft}`
    if (failedBatchNoteKeyRef.current === attemptKey) return
    const timer = window.setTimeout(() => { void saveBatchNote() }, 700)
    return () => window.clearTimeout(timer)
  }, [batchMutationsBlocked, batchNoteDirty, batchNoteDraft, checkedItems, isMultiSelectDetail, saveBatchNote, savingBatchNote])
  useEffect(() => {
    if (!detailDirty || savingDetail || batchMutationsBlocked || selectedItemDeleting || !selectedItem || failedDetailAutoSaveKeyRef.current === detailDraftAttemptKey(selectedItem.id, detailDraft)) return
    const timer = window.setTimeout(() => { void saveDetail(false) }, 700)
    return () => window.clearTimeout(timer)
  }, [batchMutationsBlocked, detailDirty, detailDraft, saveDetail, savingDetail, selectedItem, selectedItemDeleting])
  async function uploadFilesDirectly(droppedFiles: File[], targetCategory: string, targetGroupId?: string) {
    if (droppedFiles.length === 0 || readOnlyApproval || loading || uploading || uploadingItineraries || batchUploadInFlightRef.current || (data && batchMutationsBlocked)) return
    const supported = droppedFiles.filter(isSupportedUploadFile)
    if (supported.length === 0) {
      setError('仅支持上传 PDF、JPG 或 PNG 格式的发票文件。')
      return
    }
    const droppedItineraries = supported.filter(isLikelyItineraryFile)
    const droppedInvoices = supported.filter((file) => !isLikelyItineraryFile(file))
    if (droppedItineraries.length > 0 && droppedInvoices.length === 0) {
      selectAndUploadItineraries(mergeFiles(itineraryFiles, droppedItineraries))
      return
    }
    let batch = data?.batch
    if (!batch && !(await confirmAndEvictOldestBatchIfNeeded())) return
    let shouldUploadDroppedItineraries = false
    batchUploadInFlightRef.current = true
    setUploading(true)
    setError('')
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
      const resolvedCategory = selectableCategories.includes(targetCategory) ? targetCategory : ''
      const response = resolvedCategory
        ? await uploadBatchItems(originatingBatchId, droppedInvoices, resolvedCategory)
        : await uploadBatchItems(originatingBatchId, droppedInvoices)
      if (activeBatchIdRef.current !== originatingBatchId) return
      const detectedAttachments = response.attachments ?? []
      setData((current) => current?.batch.id === originatingBatchId ? { ...current, items: mergeById(current.items, response.items), attachments: mergeById(current.attachments ?? [], detectedAttachments), exceptions: mergeById(current.exceptions, response.exceptions) } : current)
      setBatchAuthoritative(false)
      let assignedGroupTitle = ''
      const shouldAssignGroup = Boolean(resolvedCategory && (targetGroupId || requiredConnectCategories.has(resolvedCategory)))
      if (shouldAssignGroup && resolvedCategory) {
        let latest = await fetchBatch(originatingBatchId)
        if (latest.items.some((item) => item.media_type === 'application/pdf' && item.recognition_method === 'none')) latest = await recognizeMissingBatchItems(originatingBatchId)
        if (activeBatchIdRef.current !== originatingBatchId) return
        batchCacheRef.current.set(originatingBatchId, latest)
        setRawData(latest)
        setBatchAuthoritative(true)
        const uploadedIds = new Set(response.items.map((item) => item.id))
        const eligibleNewIds = latest.items
          .filter((item) => uploadedIds.has(item.id) && item.kind === 'invoice' && item.classification_category === resolvedCategory && !item.paired_item_id && ['auto', 'confirmed'].includes(item.classification_status))
          .map((item) => item.id)
        const latestGroups = latest.batch.invoiceApprovalGroups ?? []
        const isVirtualOrDefault = !targetGroupId || isVirtualFirstGroupId(targetGroupId)
        const existingTarget = isVirtualOrDefault
          ? latestGroups.find((group) => group.category === resolvedCategory)
          : latestGroups.find((group) => group.id === targetGroupId && group.category === resolvedCategory)
        if (eligibleNewIds.length > 0 && (existingTarget || isVirtualOrDefault)) {
          const resolvedGroupId = existingTarget?.id ?? crypto.randomUUID()
          const nextGroups = existingTarget
            ? latestGroups.map((group) => ({
                id: group.id,
                category: group.category,
                itemIds: group.id === resolvedGroupId
                  ? [...new Set([...group.itemIds, ...eligibleNewIds])]
                  : group.itemIds.filter((id) => !eligibleNewIds.includes(id)),
              }))
            : [
                ...latestGroups.map((group) => ({
                  id: group.id,
                  category: group.category,
                  itemIds: group.itemIds.filter((id) => !eligibleNewIds.includes(id)),
                })),
                { id: resolvedGroupId, category: resolvedCategory, itemIds: eligibleNewIds },
              ]
          const saved = await saveInvoiceGroups(latest.batch, { groups: nextGroups })
          if (activeBatchIdRef.current !== originatingBatchId) return
          const updatedLatest = { ...latest, batch: { ...latest.batch, ...saved.batch, invoiceApprovalGroups: saved.batch.invoiceApprovalGroups } }
          batchCacheRef.current.set(originatingBatchId, updatedLatest)
          setRawData(updatedLatest)
          const categoryGroups = (saved.batch.invoiceApprovalGroups ?? []).filter((group) => group.category === resolvedCategory)
          const groupIndex = categoryGroups.findIndex((group) => group.id === resolvedGroupId)
          assignedGroupTitle = groupIndex >= 0 ? `组 ${groupIndex + 1}` : ''
        }
      } else {
        await refreshBatch(originatingBatchId)
      }
      const detectedHint = detectedAttachments.length ? `；另有 ${detectedAttachments.length} 个行程单已归入整单附件` : ''
      const toastMsg = assignedGroupTitle
        ? `已上传 ${response.items.length} 张发票到「${resolvedCategory} · ${assignedGroupTitle}」并完成自动识别${detectedHint}。`
        : resolvedCategory
          ? `已上传 ${response.items.length} 张发票到「${resolvedCategory}」并完成自动识别${detectedHint}。`
          : `已上传 ${response.items.length} 张发票并完成自动识别${detectedHint}。`
      dispatchExpensesToast(toastMsg, 'success')
      void loadBatches()
      if (droppedItineraries.length > 0) shouldUploadDroppedItineraries = true
    } catch (cause) {
      if (!batch || activeBatchIdRef.current === batch.id) setError(errorMessage(cause, '上传发票文件失败'))
    } finally {
      batchUploadInFlightRef.current = false
      setUploading(false)
    }
    if (shouldUploadDroppedItineraries) {
      selectAndUploadItineraries(mergeFiles(itineraryFiles, droppedItineraries))
    }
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
  async function uploadSelectedItemAttachments(itemId: string, filesToUpload: File[]) {
    if (!data || !filesToUpload.length || readOnlyApproval || uploading || uploadingItineraries || uploadingItemAttachments || batchUploadInFlightRef.current || batchMutationsBlocked) return
    const batchId = data.batch.id
    batchUploadInFlightRef.current = true
    setUploadingItemAttachments(true)
    setError('')
    try {
      const response = await uploadBatchItemAttachments(batchId, itemId, filesToUpload)
      if (activeBatchIdRef.current !== batchId) return
      setData((current) => current?.batch.id === batchId ? { ...current, attachments: mergeById(current.attachments ?? [], response.attachments) } : current)
      dispatchExpensesToast(`已为当前发票添加 ${response.attachments.length} 个附件。`, 'success')
      await refreshBatch(batchId)
      void loadBatches()
    } catch (cause) {
      if (activeBatchIdRef.current === batchId) {
        const refreshed = await refreshBatch(batchId)
        if (refreshed) setError(errorMessage(cause, '上传发票附件失败'))
      }
    } finally {
      batchUploadInFlightRef.current = false
      setUploadingItemAttachments(false)
    }
  }
  async function removeAttachment(attachment: BatchAttachment) {
    if (!data || deletingAttachmentId || batchMutationsBlocked) return
    const isInvoiceAttachment = Boolean(attachment.batch_item_id)
    const confirmed = await confirm({
      title: isInvoiceAttachment ? '删除发票附件' : '删除整单附件',
      message: `确定删除“${attachment.original_filename}”吗？`,
      impact: [isInvoiceAttachment ? '该文件将从当前发票移除，不会包含在导出的报销附件与飞书审批中。' : '该文件不会随飞书审批提交。'],
      confirmLabel: '删除附件',
    })
    if (!confirmed) return
    const batchId = data.batch.id
    setDeletingAttachmentId(attachment.id); setError('')
    try {
      await deleteBatchAttachment(batchId, attachment.id)
      setData((current) => current?.batch.id === batchId ? { ...current, attachments: (current.attachments ?? []).filter((entry) => entry.id !== attachment.id) } : current)
      dispatchExpensesToast(`已删除${isInvoiceAttachment ? '发票附件' : '整单附件'}“${attachment.original_filename}”。`, 'success')
    } catch (cause) { setError(errorMessage(cause, isInvoiceAttachment ? '删除发票附件失败' : '删除整单附件失败')) }
    finally { setDeletingAttachmentId('') }
  }
  const closeCategoryMenu = useCallback(() => setCategoryMenu(null), [])
  function moveItemsToCategory(itemsToMove: BatchItem[], category: unknown, focusItemId?: string) {
    if (batchMutationsBlocked || !data || typeof category !== 'string' || !selectableCategories.includes(category) || !itemsToMove.length) return
    const batchId = data.batch.id
    const itemIds = itemsToMove.filter((item) => (item.classification_category !== category || item.classification_status === 'exception') && item.classification_status !== 'deleting' && !movingIdsRef.current.has(item.id)).map((item) => item.id)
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
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const groupBatchId = data?.batch.id ?? ''
  const groupedCategoriesKey = useMemo(() => {
    const categoriesSet = new Set(invoiceGroups.map((group) => group.category))
    if (focusedCategory !== ALL_CATEGORIES_KEY && focusedCategory !== INBOX_CATEGORY_KEY && focusedCategory !== ATTACHMENTS_CATEGORY_KEY && requiredConnectCategories.has(focusedCategory)) {
      categoriesSet.add(focusedCategory)
    }
    if (focusedCategory === ALL_CATEGORIES_KEY) {
      for (const category of occupiedCategoryNames) {
        if (requiredConnectCategories.has(category)) categoriesSet.add(category)
      }
    }
    return [...categoriesSet].sort().join('\u0000')
  }, [focusedCategory, invoiceGroups, occupiedCategoryNames, requiredConnectCategories])
  useEffect(() => {
    if (readOnlyApproval || !groupBatchId || !groupConnectionId || !groupedCategoriesKey) return
    const categoriesToFetch = groupedCategoriesKey.split('\u0000').filter(Boolean)
    for (const category of categoriesToFetch) {
      const cacheKey = `${groupBatchId}\u0000${groupConnectionId}\u0000${category}`
      if (categoryConnectRequestedRef.current.has(cacheKey)) continue
      categoryConnectRequestedRef.current.add(cacheKey)
      setCategoryConnectOptions((current) => current[cacheKey]?.status === 'ready' ? current : { ...current, [cacheKey]: { status: 'loading', fields: [] } })
      void fetchInvoiceGroupOptions(groupBatchId, groupConnectionId, { category })
        .then((result) => {
          if (!mountedRef.current) return
          setCategoryConnectOptions((current) => ({ ...current, [cacheKey]: { status: 'ready', fields: result.connectFields } }))
        })
        .catch((cause) => {
          if (!mountedRef.current) return
          setCategoryConnectOptions((current) => ({ ...current, [cacheKey]: { status: 'error', fields: [], error: errorMessage(cause, '关联审批加载失败') } }))
        })
    }
  }, [categoryConnectRetryNonce, groupBatchId, groupConnectionId, groupedCategoriesKey, readOnlyApproval])

  useEffect(() => {
    if (readOnlyApproval || !data?.batch || !batchAuthoritative || batchMutationsBlocked || savingDetail || detailDirty || reordering || groupSaving || groupSaveInFlight.current || requiredConnectCategories.size === 0) return
    const groupedIds = new Set(invoiceGroups.flatMap((group) => group.itemIds))
    const ungroupedByCategory = new Map<string, string[]>()
    for (const item of reviewItems) {
      const category = item.classification_category
      if (!category || !requiredConnectCategories.has(category)) continue
      if (item.paired_item_id || !['auto', 'confirmed'].includes(item.classification_status)) continue
      if (groupedIds.has(item.id)) continue
      const list = ungroupedByCategory.get(category) ?? []
      list.push(item.id)
      ungroupedByCategory.set(category, list)
    }
    if (ungroupedByCategory.size === 0) return
    const autoKey = `${data.batch.id}:${data.batch.updated_at}:${[...ungroupedByCategory.entries()].map(([cat, ids]) => `${cat}=${ids.join(',')}`).sort().join('|')}`
    if (autoGroupedKeyRef.current === autoKey) return
    autoGroupedKeyRef.current = autoKey
    const nextGroups = invoiceGroups.map(({ id, category, itemIds }) => ({ id, category, itemIds: [...itemIds] }))
    for (const [category, itemIds] of ungroupedByCategory.entries()) {
      const firstGroup = nextGroups.find((group) => group.category === category)
      if (firstGroup) {
        firstGroup.itemIds = [...new Set([...firstGroup.itemIds, ...itemIds])]
      } else {
        nextGroups.push({ id: crypto.randomUUID(), category, itemIds })
      }
    }
    void persistInvoiceGroups({ groups: nextGroups }).catch(() => {
      if (autoGroupedKeyRef.current === autoKey) autoGroupedKeyRef.current = ''
    })
  }, [batchAuthoritative, batchMutationsBlocked, data?.batch, detailDirty, groupSaving, invoiceGroups, readOnlyApproval, reordering, requiredConnectCategories, reviewItems, savingDetail])

  function retryCategoryConnectOptions(category: string) {
    if (!groupBatchId || !groupConnectionId) return
    const cacheKey = `${groupBatchId}\u0000${groupConnectionId}\u0000${category}`
    categoryConnectRequestedRef.current.delete(cacheKey)
    setCategoryConnectOptions((current) => {
      const next = { ...current }
      delete next[cacheKey]
      return next
    })
    setCategoryConnectRetryNonce((value) => value + 1)
  }

  async function persistInvoiceGroups(change: InvoiceGroupsChange, batchOverride?: BatchPayload['batch']) {
    const batch = batchOverride ?? data?.batch
    if (!batch || (!batchOverride && (batchMutationsBlocked || savingDetail || reordering || movingIdsRef.current.size)) || groupSaveInFlight.current) return undefined
    groupSaveInFlight.current = true
    setGroupSaving(true)
    try {
      const result = await saveInvoiceGroups(batch, change)
      if (activeBatchIdRef.current !== batch.id) return undefined
      setData((current) => current?.batch.id === batch.id ? { ...current, batch: { ...current.batch, ...result.batch, invoiceApprovalGroups: result.batch.invoiceApprovalGroups } } : current)
      return result.batch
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
    const effectiveDestination = isVirtualFirstGroupId(destination) ? 'new' : destination
    const ids = new Set(invoices.map((item) => item.id))
    const groups = invoiceGroups.map((group) => ({
      ...group,
      itemIds: group.id === effectiveDestination ? [...new Set([...group.itemIds, ...ids])] : group.itemIds.filter((id) => !ids.has(id)),
    }))
    if (effectiveDestination === 'new') groups.push({ id: crypto.randomUUID(), category, itemIds: [...ids], bindings: {} })
    void persistInvoiceGroups({ groups: groups.map(({ id, category, itemIds }) => ({ id, category, itemIds })) }).then(() => setSelectedItemIds(new Set())).catch((cause) => setError(errorMessage(cause, '保存发票分组失败')))
  }

  async function ensureBatchForGroupAction() {
    let batch = data?.batch
    if (!batch) {
      if (!(await confirmAndEvictOldestBatchIfNeeded())) return null
      try {
        const createdBatch = (await createBatch(pendingBatchTitle || defaultBatchTitle())).batch
        batch = createdBatch
        setPendingBatchTitle('')
        activeBatchIdRef.current = createdBatch.id
        setTargetBatchId(createdBatch.id)
        setData({ batch: createdBatch, items: [], attachments: [], exceptions: [] })
        setBatchAuthoritative(true)
        setBatches((current) => [{ ...createdBatch, item_count: 0, attachment_count: 0 }, ...current.filter((entry) => entry.id !== createdBatch.id)])
        onActiveBatchChange(createdBatch.id)
      } catch (cause) {
        setError(errorMessage(cause, '创建批次失败'))
        return null
      }
    }
    return batch
  }

  async function createInvoiceGroup(category: string, invoices: BatchItem[]) {
    if (groupEditingBlocked) return
    if (invoices.length > 0) {
      groupInvoices(category, 'new', invoices)
      return
    }
    const batch = await ensureBatchForGroupAction()
    if (!batch) return
    const baseGroups = batch.invoiceApprovalGroups ?? []
    const nextGroups = [
      ...baseGroups.map(({ id, category: groupCategory, itemIds }) => ({ id, category: groupCategory, itemIds })),
      { id: crypto.randomUUID(), category, itemIds: [] },
    ]
    void persistInvoiceGroups({ groups: nextGroups }, batch).catch((cause) => setError(errorMessage(cause, '新建发票组失败')))
  }

  function dissolveInvoiceGroup(groupId: string) {
    if (groupEditingBlocked) return
    const remainingGroups = invoiceGroups
      .filter((group) => group.id !== groupId)
      .map(({ id, category, itemIds }) => ({ id, category, itemIds }))
    setGroupBindingErrors((current) => {
      if (!(groupId in current)) return current
      const next = { ...current }
      delete next[groupId]
      return next
    })
    void persistInvoiceGroups({ groups: remainingGroups }).catch((cause) => setError(errorMessage(cause, '解散发票组失败')))
  }

  async function selectGroupBinding(groupId: string, widgetId: string, instanceCode: string, virtualCategory?: string) {
    if (groupEditingBlocked) return
    setSavingBindingGroupId(groupId)
    setGroupBindingErrors((current) => {
      if (!current[groupId]) return current
      const next = { ...current }
      delete next[groupId]
      return next
    })
    try {
      if (isVirtualFirstGroupId(groupId) && virtualCategory) {
        const batch = await ensureBatchForGroupAction()
        if (!batch) return
        const baseGroups = batch.invoiceApprovalGroups ?? []
        const newGroupId = crypto.randomUUID()
        const savedBatch = await persistInvoiceGroups({
          groups: [
            ...baseGroups.map(({ id, category: groupCategory, itemIds }) => ({ id, category: groupCategory, itemIds })),
            { id: newGroupId, category: virtualCategory, itemIds: [] },
          ],
        }, batch)
        if (!savedBatch) return
        await persistInvoiceGroups({ selection: { groupId: newGroupId, widgetId, instanceCode } }, savedBatch)
        return
      }
      await persistInvoiceGroups({ selection: { groupId, widgetId, instanceCode } })
    } catch (cause) {
      setGroupBindingErrors((current) => ({ ...current, [groupId]: errorMessage(cause, '保存关联审批失败') }))
    } finally {
      setSavingBindingGroupId((current) => (current === groupId ? null : current))
    }
  }

  function onReviewDragEnd(event: DragEndEvent) {
    setActiveDragItemId(null)
    const itemId = event.active.data.current?.itemId
    const invoices = typeof itemId === 'string' ? dragSelectionItems(reviewItems, selectedItemIds, itemId) : []
    const target = event.over?.data.current
    if (target?.groupDrop && invoices.every((item) => item.classification_category === target.category && item.classification_status !== 'exception')) {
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
        setRawData(null); setSelectedAttachmentId(null); setBatchAuthoritative(false); setAuthoritativeFetchFailed(false); onActiveBatchChange(null)
      }
      dispatchExpensesToast('批次已删除，已释放对应的文件存储空间。', 'success')
    } catch (cause) { setError(errorMessage(cause, '删除批次失败')) }
    finally { setDeletingBatchId('') }
  }
  async function removeItem(item: BatchItem) {
    if (!data || deletingItemId || (batchMutationsBlocked && item.classification_status !== 'deleting')) return
    const typeLabel = item.kind === 'itinerary' ? '行程单' : '发票'
    const attachedCount = attachmentCountByItemId.get(item.id) ?? 0
    if (!(await confirm({
      title: `删除${typeLabel}`,
      message: `确定从当前批次删除“${item.original_filename}”吗？`,
      impact: [
        '将永久删除该文件及其分类记录；如有已关联行程单，会转为待重新关联。',
        ...(attachedCount > 0 ? [`将同时删除该发票挂载的 ${attachedCount} 个发票附件。`] : []),
      ],
      confirmLabel: `删除${typeLabel}`,
    }))) return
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
      setSubmittedGuideIsRevision(isRevision)
      setSubmittedGuideSubmissionId(result.submissionId ?? null)
      setSubmittedGuideOpen(true)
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
    setSelectedAttachmentId(null)
    clearBatchSelection()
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
        const isRevision = Boolean(data.batch.feishuRevision)
        finishSubmittedBatch(data.batch.id)
        setSubmittedGuideIsRevision(isRevision)
        setSubmittedGuideSubmissionId(result.submissionId ?? null)
        setSubmittedGuideOpen(true)
        dispatchExpensesToast(feishuSubmissionMessage({ ...result, instanceCode: result.instanceCode, localAuditPending: Boolean(result.localAuditPending) }, isRevision), 'success')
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
  const MAX_OTHER_ATTACHMENTS = 20
  const MAX_INVOICE_ATTACHMENTS = 10
  const remainingAttachmentCount = Math.max(0, MAX_OTHER_ATTACHMENTS - batchAttachments.length)
  const selectedItemAttachments = selectedItem ? (invoiceAttachmentsByItemId.get(selectedItem.id) ?? []) : []
  const remainingSelectedItemAttachments = Math.max(0, MAX_INVOICE_ATTACHMENTS - selectedItemAttachments.length)
  const batchOperationInProgress = loading || uploading || uploadingItineraries || uploadingItemAttachments || reordering || Boolean(resolvingId) || Boolean(deletingItemId) || Boolean(deletingAttachmentId) || hasPersistedDeletion || movingCurrentBatch
  const workbenchSubmitRequirements = [
    receiptAccountMissing ? '填写右上角「收款账户」' : '',
    itineraryFiles.length ? `上传 ${itineraryFiles.length} 个已选择的整单附件` : '',
    detailDirty ? '保存或撤销当前发票修改' : '',
    batchOperationInProgress ? '等待当前保存或上传操作完成' : '',
    data && !batchAuthoritative ? '等待完整批次校验完成' : '',
    exportItems.length === 0 ? '添加至少 1 张发票' : '',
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
  const submissionRequirementText = receiptPending
    ? '提交结果待确认，当前批次已锁定，请核对审批回执。'
    : !restoringBatch && (data || itineraryFiles.length || receiptAccountMissing) && workbenchSubmitRequirements.length
      ? `${workbenchSubmitRequirements.join('；')}。` : ''
  const groupEditingBlocked = batchMutationsBlocked || savingDetail || detailDirty || reordering || movingCurrentBatch
  const isAllCategoriesView = focusedCategory === ALL_CATEGORIES_KEY
  const isInboxView = focusedCategory === INBOX_CATEGORY_KEY
  const isAttachmentsView = focusedCategory === ATTACHMENTS_CATEGORY_KEY
  const selectedForGrouping = reviewItems.filter((item) => selectedItemIds.has(item.id))
  const uncategorizedItems = useMemo(() => reviewItems.filter((item) => (
    item.classification_status !== 'exception'
    && (!isSelectableCategory(item.classification_category ?? '')
      || ((readOnlyApproval || expenseTypesResolved) && !categoryNames.includes(item.classification_category ?? '')))
  )), [categoryNames, expenseTypesResolved, readOnlyApproval, reviewItems])
  function getOrderedSelectableItemIds(): string[] {
    const ordered: string[] = []
    const seen = new Set<string>()
    const pushIfSelectable = (item: BatchItem | undefined) => {
      if (!item || item.kind !== 'invoice' || item.classification_status === 'deleting' || seen.has(item.id)) return
      seen.add(item.id)
      ordered.push(item.id)
    }
    for (const exception of standaloneOpenExceptions) {
      pushIfSelectable(items.find((candidate) => candidate.id === exception.batch_item_id))
    }
    const pushCategoryItems = (category: string) => {
      const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)
      const categoryGroups = invoiceGroups.filter((group) => group.category === category)
      const groupedIds = new Set(categoryGroups.flatMap((group) => group.itemIds))
      for (const item of categoryItems) {
        if (!groupedIds.has(item.id)) pushIfSelectable(item)
      }
      for (const group of categoryGroups) {
        for (const item of categoryItems) {
          if (group.itemIds.includes(item.id)) pushIfSelectable(item)
        }
      }
    }
    if (isInboxView) {
      for (const item of uncategorizedItems) pushIfSelectable(item)
    } else if (isAllCategoriesView) {
      for (const category of occupiedCategoryNames) pushCategoryItems(category)
      for (const item of uncategorizedItems) pushIfSelectable(item)
    } else if (focusedCategory) {
      pushCategoryItems(focusedCategory)
    }
    return ordered
  }
  function toggleBatchSelection(itemId: string, shiftKey = false) {
    if (batchMutationsBlocked) return
    if (shiftKey) {
      const orderedIds = getOrderedSelectableItemIds()
      const targetIndex = orderedIds.indexOf(itemId)
      const anchorIndex = selectionAnchorId ? orderedIds.indexOf(selectionAnchorId) : -1
      if (anchorIndex >= 0 && targetIndex >= 0) {
        const rangeIds = orderedIds.slice(Math.min(anchorIndex, targetIndex), Math.max(anchorIndex, targetIndex) + 1)
        setSelectedItemIds((current) => {
          const next = new Set(current)
          const shouldUncheck = current.has(itemId) && rangeIds.every((id) => current.has(id))
          for (const id of rangeIds) {
            if (shouldUncheck) next.delete(id)
            else next.add(id)
          }
          return next
        })
        return
      }
      setSelectionAnchorId(itemId)
      setSelectedItemIds((current) => {
        const next = new Set(current)
        next.add(itemId)
        return next
      })
      return
    }
    setSelectionAnchorId(itemId)
    setSelectedItemIds((current) => {
      const next = new Set(current)
      if (next.has(itemId)) next.delete(itemId)
      else next.add(itemId)
      return next
    })
  }
  function renderCategorySection(category: string) {
    const option = expenseTypeOptionByLabel.get(category)
    const canGroupCategory = Boolean(option?.hasDetailConnect)
    const requiresGroupApproval = Boolean(option?.detailConnectRequired)
    const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)
    const categoryGroups = invoiceGroups.filter((group) => group.category === category)
    const showGroupUi = canGroupCategory || categoryGroups.length > 0
    const groupedIds = new Set(categoryGroups.flatMap((group) => group.itemIds))
    const ungroupedCategoryItems = categoryItems.filter((item) => !groupedIds.has(item.id))
    const hideUngroupedSection = requiresGroupApproval && (!readOnlyApproval || ungroupedCategoryItems.length === 0)
    const canGroupSelection = selectedForGrouping.length > 0 && selectedForGrouping.length === selectedItemIds.size
      && selectedForGrouping.every((item) => item.classification_category === category && !item.paired_item_id && ['auto', 'confirmed'].includes(item.classification_status))
    const hasIncompatibleSelection = selectedItemIds.size > 0 && !canGroupSelection
    const fileDropDisabled = Boolean(readOnlyApproval) || uploading || uploadingItineraries || loading || batchMutationsBlocked
    const categoryGroupProps = {
      allItems: items, attachmentCountByItemId, category, deletingItemId, disabled: batchMutationsBlocked,
      fileDropDisabled,
      movingIds,
      onDelete: (item: BatchItem) => void removeItem(item),
      onFileDrop: readOnlyApproval ? undefined : (droppedFiles: File[], targetCategory: string) => void uploadFilesDirectly(droppedFiles, targetCategory),
      onOpenCategoryMenu: openCategoryMenu,
      onSelect: requestDetailSelection, onToggle: toggleBatchSelection, selectedItemId: selectedItem?.id ?? null, selectedItemIds,
    }
    if (!showGroupUi) {
      return <div className="workbench-category-section" key={category}>
        <CategoryGroup {...categoryGroupProps} title={category} items={categoryItems} />
      </div>
    }
    const cacheKey = groupBatchId && groupConnectionId ? `${groupBatchId}\u0000${groupConnectionId}\u0000${category}` : ''
    const optionsState: CategoryConnectOptionsState = (cacheKey && categoryConnectOptions[cacheKey]) || { status: 'idle', fields: [] }
    const groupsToRender = hideUngroupedSection && categoryGroups.length === 0
      ? [{ id: virtualFirstGroupId(category), category, itemIds: ungroupedCategoryItems.map((item) => item.id), bindings: {} }]
      : categoryGroups
    return <div className="workbench-category-section" key={category}>
      {!hideUngroupedSection ? (
        <CategoryGroup
          {...categoryGroupProps}
          title={`${category} · 未分组`}
          groupDrop="ungrouped"
          items={ungroupedCategoryItems}
        />
      ) : null}
      {groupsToRender.map((group, groupIndex) => {
        const isVirtualGroup = isVirtualFirstGroupId(group.id)
        const groupItems = hideUngroupedSection && groupIndex === 0 && !isVirtualGroup && ungroupedCategoryItems.length > 0
          ? [...categoryItems.filter((item) => group.itemIds.includes(item.id)), ...ungroupedCategoryItems]
          : categoryItems.filter((item) => group.itemIds.includes(item.id))
        const title = `组 ${groupIndex + 1}`
        const canDissolveGroup = requiresGroupApproval
          ? !isVirtualGroup && categoryGroups.length > 1 && groupItems.length === 0
          : !isVirtualGroup
        return <InvoiceApprovalGroupRow
          key={group.id}
          allItems={items}
          attachmentCountByItemId={attachmentCountByItemId}
          canDissolve={canDissolveGroup}
          canGroupSelection={canGroupSelection}
          category={category}
          deletingItemId={deletingItemId}
          disabled={batchMutationsBlocked}
          dissolveLabel={requiresGroupApproval ? '删除空组' : '解散组'}
          fileDropDisabled={fileDropDisabled}
          group={group}
          groupEditingBlocked={groupEditingBlocked}
          hasBatch={Boolean(groupBatchId)}
          hasConnection={Boolean(groupConnectionId)}
          items={groupItems}
          movingIds={movingIds}
          optionsState={optionsState}
          readOnly={Boolean(readOnlyApproval)}
          saveError={groupBindingErrors[group.id] ?? ''}
          savingBinding={savingBindingGroupId === group.id}
          selectedItemId={selectedItem?.id ?? null}
          selectedItemIds={selectedItemIds}
          showCategoryPrefix={isAllCategoriesView && hideUngroupedSection}
          title={title}
          onAddSelected={() => groupInvoices(group.category, group.id, selectedForGrouping)}
          onDelete={(item) => void removeItem(item)}
          onDissolve={() => dissolveInvoiceGroup(group.id)}
          onFileDrop={(droppedFiles, targetCategory, targetGroupId) => void uploadFilesDirectly(droppedFiles, targetCategory, targetGroupId)}
          onOpenCategoryMenu={openCategoryMenu}
          onRetryOptions={() => retryCategoryConnectOptions(category)}
          onSelect={requestDetailSelection}
          onSelectBinding={(widgetId, instanceCode) => void selectGroupBinding(group.id, widgetId, instanceCode, isVirtualGroup ? category : undefined)}
          onToggle={toggleBatchSelection}
        />
      })}
      {!readOnlyApproval && canGroupCategory ? (
        <NewInvoiceGroupDrop
          canCreateFromSelection={canGroupSelection}
          category={category}
          disabled={groupEditingBlocked}
          hasIncompatibleSelection={hasIncompatibleSelection}
          selectedCount={selectedForGrouping.length}
          onCreate={() => void createInvoiceGroup(category, canGroupSelection ? selectedForGrouping : [])}
        />
      ) : null}
    </div>
  }
  const uncategorizedGroupProps = {
    allItems: items, attachmentCountByItemId, category: '', deletingItemId, disabled: batchMutationsBlocked,
    fileDropDisabled: Boolean(readOnlyApproval) || uploading || uploadingItineraries || loading || batchMutationsBlocked,
    movingIds,
    onDelete: (item: BatchItem) => void removeItem(item),
    onFileDrop: readOnlyApproval ? undefined : (droppedFiles: File[], targetCategory: string) => void uploadFilesDirectly(droppedFiles, targetCategory),
    onOpenCategoryMenu: openCategoryMenu,
    onSelect: requestDetailSelection, onToggle: toggleBatchSelection, selectedItemId: selectedItem?.id ?? null, selectedItemIds,
  }
  const boardUploadDisabled = Boolean(readOnlyApproval) || loading || uploading || uploadingItineraries || batchMutationsBlocked
  const batchAttachmentUploadDisabled = boardUploadDisabled || remainingAttachmentCount === 0
  function handleReviewPanePaste(event: ReactClipboardEvent<HTMLElement>) {
    if (isEditableTarget(event.target)) return
    const pastedFiles = extractClipboardFiles(event.clipboardData)
    if (pastedFiles.length === 0) return
    event.preventDefault()
    if (isAttachmentsView) {
      if (!batchAttachmentUploadDisabled) selectAndUploadItineraries(pastedFiles)
      return
    }
    if (boardUploadDisabled) return
    const targetCategory = !isAllCategoriesView && !isInboxView && selectableCategories.includes(focusedCategory)
      ? focusedCategory
      : ''
    const targetGroupId = targetCategory && requiredConnectCategories.has(targetCategory)
      ? (invoiceGroups.find((group) => group.category === targetCategory)?.id ?? virtualFirstGroupId(targetCategory))
      : undefined
    void uploadFilesDirectly(pastedFiles, targetCategory, targetGroupId)
  }
  const batchAttachmentsBoard = (
    <section aria-label="整单附件列表" className="workbench-category workbench-batch-attachments-board">
      <header>
        <strong>整单附件</strong>
        <span className="workbench-category__header-right">
          {!readOnlyApproval ? (
            <>
              <input
                accept={ATTACHMENT_FILE_ACCEPT}
                aria-label="上传整单附件"
                className="sr-only"
                disabled={batchAttachmentUploadDisabled}
                multiple
                ref={batchAttachmentInputRef}
                tabIndex={-1}
                type="file"
                onChange={(event) => {
                  const picked = Array.from(event.target.files ?? [])
                  event.target.value = ''
                  if (picked.length > 0) selectAndUploadItineraries(picked)
                }}
              />
              <TextAction
                aria-label="上传整单附件"
                disabled={batchAttachmentUploadDisabled}
                icon={<Upload aria-hidden="true" size={13} />}
                onClick={() => batchAttachmentInputRef.current?.click()}
              >
                {uploadingItineraries ? '正在上传…' : '上传附件'}
              </TextAction>
            </>
          ) : null}
          <span className="workbench-category__total">{batchAttachments.length} / {MAX_OTHER_ATTACHMENTS}</span>
        </span>
      </header>
      <p className="workbench-batch-attachments-board__hint">
        {readOnlyApproval
          ? '以下整单附件已随该报销审批一同提交，仅供查看。'
          : `行程单、整单说明等材料随本批次一同提交飞书（单张发票专属附件请在对应发票详情中上传）；支持 JPG/PNG/PDF/Word/Excel/CSV/TXT/ZIP，还可添加 ${remainingAttachmentCount} 个。`}
      </p>
      <div className="workbench-category__items">
        {batchAttachments.map((attachment, index) => {
          const isSelected = selectedAttachmentId === attachment.id
          const extLabel = attachmentExtensionLabel(attachment.original_filename)
          return (
            <article className={isSelected ? 'workbench-item workbench-item--selected workbench-attachment-card' : 'workbench-item workbench-attachment-card'} key={attachment.id}>
              <div className="workbench-item__row workbench-attachment-card__row">
                <button
                  className="workbench-attachment-card__select"
                  type="button"
                  onClick={() => {
                    setSelectedAttachmentId(attachment.id)
                    setMobilePane('detail')
                  }}
                >
                  <span className="workbench-item__number">{index + 1}</span>
                  <span className="workbench-item__main">
                    <span className="workbench-item__title-line">
                      <strong className="workbench-item__filename" title={attachment.original_filename}>{attachment.original_filename}</strong>
                      <span className="workbench-item__tag workbench-item__tag--attachment">{extLabel}</span>
                    </span>
                    <span className="workbench-item__note">整单附件 · 随审批独立上传</span>
                  </span>
                  <strong className="workbench-item__amount">{Math.max(1, Math.round(attachment.stored_size_bytes / 1024))} KB</strong>
                </button>
                <a
                  aria-label={`打开附件：${attachment.original_filename}`}
                  className="workbench-attachment-card__open"
                  href={batchAttachmentFileUrl(data?.batch.id ?? '', attachment.id)}
                  rel="noreferrer"
                  target="_blank"
                >
                  <ExternalLink aria-hidden="true" size={14} />
                </a>
                {!readOnlyApproval ? (
                  <TextAction
                    aria-label={deletingAttachmentId === attachment.id ? `正在删除：${attachment.original_filename}` : `删除整单附件：${attachment.original_filename}`}
                    className="workbench-item__delete"
                    danger
                    disabled={batchMutationsBlocked || Boolean(deletingAttachmentId)}
                    icon={<Trash2 aria-hidden="true" size={14} />}
                    onClick={() => void removeAttachment(attachment)}
                  >
                    删除
                  </TextAction>
                ) : null}
              </div>
            </article>
          )
        })}
        {!readOnlyApproval ? (
          <InlineDropUploadSurface
            accept={ATTACHMENT_FILE_ACCEPT}
            compact={batchAttachments.length > 0}
            disabled={batchAttachmentUploadDisabled}
            dropHint="松开即可上传整单附件"
            emptyTitle={batchAttachments.length === 0 ? '暂无整单附件' : undefined}
            hint={remainingAttachmentCount === 0
              ? `已达上限（最多 ${MAX_OTHER_ATTACHMENTS} 个整单附件）`
              : '点击选择、拖入或粘贴（Ctrl/Cmd + V）整单附件，支持 JPG/PNG/PDF/Word/Excel/CSV/TXT/ZIP'}
            label="上传整单附件"
            onFiles={selectAndUploadItineraries}
          />
        ) : batchAttachments.length === 0 ? (
          <div className="workbench-board-empty"><span>本次报销未附带整单附件。</span></div>
        ) : null}
      </div>
    </section>
  )
  const classificationBoard = restoringBatch ? <LoadingState motif="document" message="正在加载批次分类结果..." /> : (
    <div className="workbench-board">
      {isAttachmentsView ? (
        batchAttachmentsBoard
      ) : isInboxView ? (
        uncategorizedItems.length > 0
          ? <CategoryGroup {...uncategorizedGroupProps} title="inbox · 未分类" items={uncategorizedItems} dropDisabled />
          : readOnlyApproval
            ? <div className="workbench-board-empty"><span>inbox 暂无未分类发票。</span></div>
            : <InlineDropUploadSurface
                disabled={boardUploadDisabled}
                dropHint="松开即可上传发票并自动识别分类"
                emptyTitle="inbox 暂无未分类发票"
                hint="点击选择、拖入或粘贴（Ctrl/Cmd + V）本地发票（PDF / JPG / PNG），将自动识别并归入对应类目"
                label="上传发票并自动分类"
                onFiles={(picked) => void uploadFilesDirectly(picked, '')}
              />
      ) : isAllCategoriesView ? (
        <>
          {occupiedCategoryNames.length > 0
            ? occupiedCategoryNames.map(renderCategorySection)
            : !uncategorizedItems.length && !hasPendingWork
              ? (
                  readOnlyApproval
                    ? <div className="workbench-board-empty"><span>暂无发票。</span></div>
                    : <InlineDropUploadSurface
                        disabled={boardUploadDisabled}
                        dropHint="松开即可上传发票并自动识别分类"
                        emptyTitle="暂无发票"
                        hint="点击选择、拖入或粘贴（Ctrl/Cmd + V）本地发票（PDF / JPG / PNG），或从左侧选择类目直接上传"
                        label="上传发票并自动分类"
                        onFiles={(picked) => void uploadFilesDirectly(picked, '')}
                      />
                )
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
  const workbenchExportActions = (
    <div className="workbench-export-actions">
      <div className="workbench-export-actions__bar">
        <Button aria-label="收款账户" className={receiptAccountMissing ? 'workbench-receipt-account-btn--missing' : undefined} icon={receiptAccountMissing ? <AlertTriangle size={15} /> : <Settings size={15} />} title={receiptAccountMissing ? '收款账户未填写，填写后才可提交报销' : undefined} onClick={() => void openReceiptAccountSettings()}>收款账户{receiptAccountMissing ? <span className="workbench-receipt-account-badge">未填写</span> : null}</Button>
        {receiptPending ? <Button aria-describedby={submissionStatusId} disabled={reconciling || feishuSubmitting} icon={<RotateCw size={15} />} variant="primary" onClick={() => void checkSubmissionReceipt()}>{reconciling ? '正在核对回执…' : '核对回执'}</Button> : <Button aria-describedby={submissionRequirementText ? submissionStatusId : undefined} aria-label={data?.batch.feishuRevision ? '重新提交原飞书审批' : '核对并提交飞书报销'} disabled={exportBlocked || receiptAccountMissing || feishuSubmitting || !workflowTarget.ready} icon={<Send size={15} />} variant="primary" onClick={() => void submitToFeishu()} loading={feishuSubmitting}>{data?.batch.feishuRevision ? '重新提交原审批' : '核对并提交'}</Button>}
      </div>
    </div>
  )

  return <div className={readOnlyApproval ? 'workbench workbench--readonly' : 'workbench'}>
    <h2 className="sr-only">上传发票与其他附件</h2>
    <div className="workbench-topbar">
      {!readOnlyApproval ? (
        batchesError ? (
          <>
            <div className="workbench-topbar__tabs">
              <div className="workbench-batch-tabs-status" role="alert"><span>{batchesError}</span><TextAction onClick={() => void loadBatches()}>重试</TextAction></div>
            </div>
            <div className="workbench-topbar__actions">{workbenchExportActions}</div>
          </>
        ) : (
          <DocumentTabsBar
            actions={
              <>
                {batchesLoading && !batchesLoaded ? <span className="workbench-batch-tabs__loading">正在加载批次…</span> : null}
                {workbenchExportActions}
              </>
            }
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
        )
      ) : (
        <div className="workbench-readonly-banner" role="status"><span><strong>正在查看已提交报销</strong><small>审批状态：{{ pending: '审批中', approved: '已通过', rejected: '已拒绝', canceled: '已撤销', returned: '已退回' }[readOnlyApproval.status]}。此处仅供核对，不能修改或再次提交。</small></span><Button onClick={onCloseReadOnly}>返回报销历史</Button></div>
      )}
    </div>
    <div className="workbench-context-strip">
      <WorkbenchFeishuTarget batch={data?.batch} disabled={batchMutationsBlocked || detailDirty || uploading || uploadingItineraries || feishuReviewOpen} readOnly={Boolean(readOnlyApproval)} state={workflowTarget} onChange={targetSelection.select} />
      {!readOnlyApproval && data?.batch.feishuRevision ? <div className="workbench-revision-banner" role="status"><strong>退回意见</strong><small>{data.batch.feishuRevision.returnReason || '请修改报销资料，核对后重新提交原审批。'}</small></div> : null}
    </div>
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
          <button aria-selected={mobilePane === 'review'} className={mobilePane === 'review' ? 'workbench-mobile-tab workbench-mobile-tab--active' : 'workbench-mobile-tab'} role="tab" type="button" onClick={() => setMobilePane('review')}>{isAttachmentsView ? `整单附件 (${batchAttachments.length})` : `分类审核${reviewRequiredCount ? ` (${reviewRequiredCount})` : ''}`}</button>
          <button aria-selected={mobilePane === 'detail'} className={mobilePane === 'detail' ? 'workbench-mobile-tab workbench-mobile-tab--active' : 'workbench-mobile-tab'} role="tab" type="button" onClick={() => setMobilePane('detail')}>{isAttachmentsView ? `附件详情${selectedBatchAttachment ? ' · 已选' : ''}` : `发票详情${isMultiSelectDetail ? ` · 已选 ${checkedItems.length} 张` : selectedItem ? ' · 已选' : ''}`}</button>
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
                  onSelect={() => selectCategoryFocus(INBOX_CATEGORY_KEY)}
                />
                <AllCategoriesTab
                  active={focusedCategory === ALL_CATEGORIES_KEY}
                  amount={totalAmount(exportItems)}
                  count={exportItems.length}
                  onSelect={() => selectCategoryFocus(ALL_CATEGORIES_KEY)}
                />
                {categoryNames.map((category) => {
                  const categoryItems = reviewItems.filter((item) => item.classification_status !== 'exception' && item.classification_category === category)
                  return <CategoryFocusTab active={focusedCategory === category} amount={totalAmount(categoryItems)} category={category} count={categoryItems.length} disabled={batchMutationsBlocked} key={category} onSelect={() => selectCategoryFocus(category)} />
                })}
                <BatchAttachmentsTab
                  active={isAttachmentsView}
                  count={batchAttachments.length}
                  disabled={batchAttachmentUploadDisabled}
                  maxCount={MAX_OTHER_ATTACHMENTS}
                  onFileDrop={(dropped) => {
                    selectCategoryFocus(ATTACHMENTS_CATEGORY_KEY)
                    selectAndUploadItineraries(dropped)
                  }}
                  onSelect={() => selectCategoryFocus(ATTACHMENTS_CATEGORY_KEY)}
                />
              </>
            ) : batchAttachments.length > 0 ? (
              <BatchAttachmentsTab
                active={isAttachmentsView}
                count={batchAttachments.length}
                disabled={batchAttachmentUploadDisabled}
                maxCount={MAX_OTHER_ATTACHMENTS}
                onFileDrop={(dropped) => {
                  selectCategoryFocus(ATTACHMENTS_CATEGORY_KEY)
                  selectAndUploadItineraries(dropped)
                }}
                onSelect={() => selectCategoryFocus(ATTACHMENTS_CATEGORY_KEY)}
              />
            ) : null}
          </div>
        </ScrollArea>
        <section className="workbench-review-pane" aria-label="分类审核看板" onPaste={handleReviewPanePaste}>
          <header className="workbench-review__header">
            <div className="workbench-review__identity">
              {readOnlyApproval ? (
                <span className="workbench-review__status-meta">审批记录，只读</span>
              ) : data?.batch.feishuRevision ? (
                <span className="workbench-review__status-meta">退回修改{data.batch.feishuRevision.serialNumber ? <> · #{data.batch.feishuRevision.serialNumber} <CopyButton iconOnly label="复制审批编号" value={data.batch.feishuRevision.serialNumber} /></> : ''}</span>
              ) : null}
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
                <div className="workbench-review__title-row">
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
            {!editingTitle ? (
              <PageActions>
                {!isAttachmentsView ? (
                  <>
                    {selectedItemIds.size ? <strong>{selectedItemIds.size} 张已选</strong> : null}
                    <Button disabled={batchMutationsBlocked || reviewItems.length === 0} onClick={selectAllInvoices}>全选发票</Button>
                    <Button disabled={batchMutationsBlocked || selectedItemIds.size === 0} onClick={clearBatchSelection}>取消选择</Button>
                  </>
                ) : null}
                <Button icon={<RotateCw size={14} />} disabled={!data || batchMutationsBlocked} onClick={() => { if (data) void refreshBatch(data.batch.id, { silent: true }); workflowTarget.reload() }}>刷新</Button>
              </PageActions>
            ) : null}
          </header>
          {!readOnlyApproval && submissionRequirementText ? (
            <div className="workbench-review__status">
              <div aria-label={receiptPending ? '审批回执状态' : '提交前待完成事项'} className="workbench-submit-status" id={submissionStatusId} role={receiptPending ? 'status' : 'note'}>
                <span title={submissionRequirementText}>{submissionRequirementText}</span>
                {receiptAccountMissing && !receiptPending ? <button className="workbench-export-blocker" type="button" onClick={() => void openReceiptAccountSettings()}>
                  <AlertTriangle aria-hidden="true" size={14} />收款账户未填写，点击设置
                </button> : null}
                {reviewRequiredCount && !receiptPending ? <button className="workbench-export-blocker" type="button" onClick={focusReview}>
                  <AlertTriangle aria-hidden="true" size={14} />{reviewRequiredLabel}
                </button> : null}
              </div>
            </div>
          ) : null}
          <ScrollArea className="workbench-review-scroll-area" viewportClassName="workbench-review" ref={reviewRef} viewportProps={{ "tabIndex": -1 }}>
            {!readOnlyApproval && !targetSaving && !workflowTarget.loading && !workflowTarget.error && !data && !workflowTarget.connectionId ? <p role="status">尚未配置可用的报销审批流程，请联系系统管理员。</p> : null}
            {!readOnlyApproval && expenseTypes?.error ? <p role="alert">{expenseTypes.error} <TextAction onClick={workflowTarget.reload}>重试</TextAction></p> : null}
            {!readOnlyApproval && expenseTypes && !expenseTypes.error && !selectableCategories.length ? <p role="status">当前飞书表单没有可选费用类型。</p> : null}
            {hasPendingWork && !isAttachmentsView ? <section aria-label="待处理 分类" className="workbench-exceptions"><header><strong>待处理</strong><span>{pendingWorkSummary}</span></header>{duplicateGroups.length ? <div className="workbench-duplicate-warnings" role="alert"><header><div className="workbench-duplicate-warnings__heading"><strong><AlertTriangle aria-hidden="true" size={16} />疑似重复票据（{duplicateGroups.length} 组）</strong><Button disabled={batchMutationsBlocked || Boolean(deletingItemId)} icon={<Check aria-hidden="true" size={14} />} onClick={() => void keepFirstFromAllDuplicateGroups()}>自动保留每组首张重复票据</Button></div><p>自动处理会保留每组排序最前的一张（同序时保留最早上传的一张）；也可在下方逐组选择。</p></header><div className="workbench-duplicate-list">{duplicateGroups.map(({ id, members, reasons }) => <section aria-label={`重复票据只保留一张：${members.map((item) => item.original_filename).join(' 与 ')}`} className="workbench-duplicate-pair" key={id} role="group"><p>{reasons.join('；')}，{members.length === 2 ? '二选一' : `${members.length} 张中只保留一张`}</p><div>{members.map((item) => <DuplicateChoice disabled={batchMutationsBlocked || Boolean(deletingItemId)} item={item} key={item.id} onKeep={() => void keepOneDuplicate(item, members.filter((candidate) => candidate.id !== item.id))} />)}</div></section>)}</div></div> : null}{standaloneOpenExceptions.map((exception) => { const item = items.find((candidate) => candidate.id === exception.batch_item_id); return <ExceptionResolver categories={selectableCategories} defaultCategories={categories} checked={Boolean(item && selectedItemIds.has(item.id))} deleting={deletingItemId === exception.batch_item_id} exception={exception} item={item} key={exception.id} onDelete={(target) => void removeItem(target)} onOpenCategoryMenu={openCategoryMenu} onPreview={(itemId) => requestDetailSelection(itemId, () => setPreviewOpen(true))} onResolve={onResolve} onSelectItem={(itemId) => requestDetailSelection(itemId)} onToggle={toggleBatchSelection} resolving={batchMutationsBlocked || Boolean(deletingItemId) || resolvingId === exception.id} /> })}</section> : null}
            {hasPendingWork && data && !isInboxView && !isAttachmentsView ? <details className="workbench-classified-results"><summary>查看已分类结果（{reviewItems.length - pendingItems.length} 张）</summary>{classificationBoard}</details> : classificationBoard}
          </ScrollArea>
        </section>
        <ScrollArea as="aside" className="workbench-detail-scroll-area" viewportClassName="workbench-detail" aria-label={isAttachmentsView ? '附件详情' : '发票详情'} ref={detailRef}>
          {isAttachmentsView ? (
            <>
              <header>
                <div>
                  <h3>附件详情</h3>
                  {selectedBatchAttachment ? <span>{batchAttachments.findIndex((entry) => entry.id === selectedBatchAttachment.id) + 1} / {batchAttachments.length}</span> : null}
                </div>
                {selectedBatchAttachment ? (
                  <PageActions>
                    <Button aria-label="取消选择当前附件" icon={<X aria-hidden="true" size={15} />} onClick={() => setSelectedAttachmentId(null)}>取消选择</Button>
                  </PageActions>
                ) : null}
              </header>
              {!data || !selectedBatchAttachment ? (
                <div className="workbench-attachment-detail-empty">
                  <Paperclip aria-hidden="true" size={22} />
                  <strong>管理整单附件</strong>
                  <p>整单附件会随本报销批次一同提交飞书（不进入发票金额汇总）；点击左侧列表中的附件可在此预览、下载或删除。</p>
                </div>
              ) : (
                <div className="workbench-attachment-detail">
                  {selectedBatchAttachment.media_type === 'image/jpeg' || selectedBatchAttachment.media_type === 'image/png' ? (
                    <div className="workbench-preview-shell">
                      <img alt={`整单附件预览：${selectedBatchAttachment.original_filename}`} className="workbench-preview workbench-preview--image" src={batchAttachmentFileUrl(data.batch.id, selectedBatchAttachment.id)} />
                    </div>
                  ) : (
                    <div className="workbench-attachment-detail__card">
                      <FileText aria-hidden="true" size={26} />
                      <strong title={selectedBatchAttachment.original_filename}>{selectedBatchAttachment.original_filename}</strong>
                      <small>{attachmentExtensionLabel(selectedBatchAttachment.original_filename)} · {Math.max(1, Math.round(selectedBatchAttachment.stored_size_bytes / 1024))} KB</small>
                    </div>
                  )}
                  <dl className="workbench-attachment-detail__meta">
                    <div><dt>文件名</dt><dd>{selectedBatchAttachment.original_filename}</dd></div>
                    <div><dt>格式</dt><dd>{attachmentExtensionLabel(selectedBatchAttachment.original_filename)}</dd></div>
                    <div><dt>大小</dt><dd>{Math.max(1, Math.round(selectedBatchAttachment.stored_size_bytes / 1024))} KB</dd></div>
                    <div><dt>提交方式</dt><dd>作为整单附件随飞书审批独立上传</dd></div>
                  </dl>
                  <div className="workbench-attachment-detail__actions">
                    <a
                      className="workbench-attachment-detail__open-btn"
                      href={batchAttachmentFileUrl(data.batch.id, selectedBatchAttachment.id)}
                      rel="noreferrer"
                      target="_blank"
                    >
                      <ExternalLink aria-hidden="true" size={14} />
                      <span>{isPdfMergeableAttachmentMediaType(selectedBatchAttachment.media_type) ? '新窗口查看原件' : '下载附件'}</span>
                    </a>
                    {!readOnlyApproval ? (
                      <Button
                        disabled={batchMutationsBlocked || Boolean(deletingAttachmentId)}
                        icon={<Trash2 aria-hidden="true" size={14} />}
                        variant="danger"
                        onClick={() => void removeAttachment(selectedBatchAttachment)}
                      >
                        删除附件
                      </Button>
                    ) : null}
                  </div>
                </div>
              )}
            </>
          ) : isMultiSelectDetail && data ? <>
            <header>
              <div>
                <h3>发票详情</h3>
                <span>已选 {checkedItems.length} 张</span>
                <InlineStatus compact message={batchNoteSaveStatus.message} status={batchNoteSaveStatus.status} />
              </div>
              <PageActions>
                <Button aria-label="取消多选" icon={<X aria-hidden="true" size={15} />} onClick={clearBatchSelection}>取消选择</Button>
              </PageActions>
            </header>
            <div className="workbench-preview-stack" aria-label={`已选 ${checkedItems.length} 张发票堆叠预览`}>
              {checkedItems.slice(0, 3).reverse().map((item, reverseIndex, list) => {
                const layerIndex = list.length - 1 - reverseIndex
                const previewUrl = usesReadablePdfPreview(item)
                  ? batchItemReadablePreviewUrl(data.batch.id, item.id)
                  : batchItemFileUrl(data.batch.id, item.id)
                return (
                  <div className={`workbench-preview-stack__card workbench-preview-stack__card--layer-${layerIndex}`} key={item.id}>
                    <img alt={`堆叠预览：${item.original_filename}`} className="workbench-preview workbench-preview--image" src={previewUrl} />
                  </div>
                )
              })}
              <span className="workbench-preview-stack__badge">已选 {checkedItems.length} 张 · {formatAmount(totalAmount(checkedItems))}</span>
            </div>
            <div className="workbench-detail__batch-summary">
              <strong>批量编辑备注（{checkedItems.length} 张发票）</strong>
              <ul className="workbench-detail__batch-list" aria-label="已选发票列表">
                {checkedItems.slice(0, 5).map((item) => (
                  <li key={item.id} title={item.original_filename}>
                    <span>{item.original_filename}</span>
                    <b>{formatAmount(item.amount_cents)}</b>
                  </li>
                ))}
                {checkedItems.length > 5 ? <li className="workbench-detail__batch-more">其余 {checkedItems.length - 5} 张发票…</li> : null}
              </ul>
            </div>
            <div className="workbench-detail__form">
              <label>
                <span>批量备注</span>
                <TextAreaControl
                  aria-label="批量备注"
                  disabled={batchMutationsBlocked || savingBatchNote}
                  maxLength={500}
                  placeholder={batchNotesMixed ? '当前所选发票备注不一致，输入后将统一覆盖全部已选发票' : '填写报销用途或补充说明，将同步到全部已选发票'}
                  rows={4}
                  value={batchNoteDraft}
                  onChange={(event) => {
                    setBatchNoteDraft(event.target.value)
                    setBatchNoteDirty(true)
                    setBatchNoteSaveStatus({ status: 'idle' })
                  }}
                />
                <small>{batchNoteDraft.length} / 500 · 修改后将自动应用到全部 {checkedItems.length} 张已选发票</small>
              </label>
              <div className="workbench-detail__batch-actions">
                <Button
                  disabled={batchMutationsBlocked || savingBatchNote || !batchNoteDirty}
                  icon={<Save aria-hidden="true" size={14} />}
                  loading={savingBatchNote}
                  variant="primary"
                  onClick={() => void saveBatchNote()}
                >
                  {savingBatchNote ? '正在应用…' : `应用备注到 ${checkedItems.length} 张发票`}
                </Button>
              </div>
            </div>
          </> : <>
            <header><div><h3>发票详情</h3>{selectedItem && detailCounterIndex >= 0 ? <span>{detailCounterIndex + 1} / {detailCounterItems.length}</span> : null}<InlineStatus compact message={detailSaveStatus.message} status={detailSaveStatus.status} /></div>{selectedItem ? <PageActions><Button disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems[0]?.id === selectedItem.id} icon={<ArrowUp aria-hidden="true" size={14} />} onClick={() => void moveExportItem(selectedItem.id, -1)}>上移</Button><Button disabled={batchMutationsBlocked || reordering || Boolean(deletingItemId) || exportItems.at(-1)?.id === selectedItem.id} icon={<ArrowDown aria-hidden="true" size={14} />} onClick={() => void moveExportItem(selectedItem.id, 1)}>下移</Button><Button aria-label="取消选择当前发票" icon={<X aria-hidden="true" size={15} />} onClick={() => requestDetailSelection(null)}>取消选择</Button></PageActions> : null}</header>
            {!data || !selectedItem ? <WorkbenchEmptyDetail categories={categoryNames} /> : <>
            {selectedItemDeleting || (selectedItem.requires_manual_review && !selectedItem.information_confirmed) ? <div className="workbench-detail__actions">{selectedItemDeleting ? <p>上次删除未完成，请点击删除按钮重试。</p> : null}{selectedItem.requires_manual_review && !selectedItem.information_confirmed ? <Button aria-label="确认票面信息" disabled={batchMutationsBlocked || selectedItemDeleting || savingDetail || Boolean(deletingItemId) || movingIds.has(selectedItem.id)} variant="primary" onClick={() => void saveDetail(true)} loading={savingDetail}>{savingDetail ? '正在保存…' : '确认票面信息'}</Button> : null}</div> : null}
            <div className="workbench-preview-shell">{selectedPreviewFailed ? <ErrorState className="workbench-preview-error" title="PDF 高清预览暂时失败" message="可以重试，或直接查看原 PDF 的全部页面。" action={<div className="workbench-preview-error__actions">{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}<Button onClick={() => { setPreviewRetryTokens((current) => ({ ...current, [selectedItem.id]: (current[selectedItem.id] ?? 0) + 1 })); setPreviewFailedIds((current) => { const next = new Set(current); next.delete(selectedItem.id); return next }) }}>重试高清预览</Button></div>} /> : <><img alt={`发票预览：${selectedItem.original_filename}`} className="workbench-preview workbench-preview--image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} /><button aria-label={`放大查看：${selectedItem.original_filename}`} type="button" onClick={() => setPreviewOpen(true)}><span><ZoomIn aria-hidden="true" size={14} />点击放大</span></button></>}</div>
            {selectedItem.amount_verification_status === 'missing' ? <p className="workbench-recognition-warning">{selectedItem.matched_item_type_keys?.includes('铁路电子客票') ? '未识别到铁路电子客票票价，请手动填写金额。' : '未识别到经大写金额核对的“价税合计（小写）”，请手动填写金额。'}</p> : selectedItem.amount_verification_status === 'mismatch' ? <p className="workbench-recognition-warning">“价税合计”大写与小写金额不一致，请查看原票并手动填写正确金额。</p> : null}
            <div className="workbench-detail__form">
              <SelectField ariaLabel="报销类目 *" disabled={!selectableCategories.length || batchMutationsBlocked || selectedItemDeleting} emptyLabel="请选择" label="报销类目 *" options={(readOnlyApproval ? categoryNames : selectableCategories).map((category) => ({ value: category, label: category }))} required sortOptions={false} value={categoryNames.includes(detailDraft.category) ? detailDraft.category : ''} onChange={(category) => setDetailDraft((current) => ({ ...current, category }))} />
              <NumericField allowNegative={false} disabled={batchMutationsBlocked || selectedItemDeleting} error={detailFieldErrors.amount} label="金额（元）*" placeholder="0.00" suffix="元" value={detailDraft.amount} onChange={(amount) => { setDetailFieldErrors((current) => ({ ...current, amount: undefined })); setDetailDraft((current) => ({ ...current, amount })) }} />
              <SelectField ariaLabel="发票类型 *" disabled={batchMutationsBlocked || selectedItemDeleting} label="发票类型 *" options={[{ value: '普通发票', label: '普通发票' }, { value: '增值税专用发票', label: '增值税专用发票' }]} required sortOptions={false} value={detailDraft.invoiceType} onChange={(invoiceType) => { setDetailFieldErrors((current) => ({ ...current, taxAmount: undefined })); setDetailDraft((current) => ({ ...current, invoiceType: invoiceType as DetailDraft['invoiceType'], taxAmount: invoiceType === '普通发票' ? '' : current.taxAmount })) }} />
              {detailDraft.invoiceType === '增值税专用发票' ? (
                <NumericField allowNegative={false} disabled={batchMutationsBlocked || selectedItemDeleting} error={detailFieldErrors.taxAmount} label="税额（元）*" placeholder="0.00" suffix="元" value={detailDraft.taxAmount} onChange={(taxAmount) => { setDetailFieldErrors((current) => ({ ...current, taxAmount: undefined })); setDetailDraft((current) => ({ ...current, taxAmount })) }} />
              ) : <small>普通发票无需识别或填写税额。</small>}
              <label><span>备注</span><TextAreaControl disabled={batchMutationsBlocked || selectedItemDeleting} maxLength={500} placeholder="填写报销用途或补充说明" rows={4} value={detailDraft.note} onChange={(event) => setDetailDraft((current) => ({ ...current, note: event.target.value }))} /><small>{detailDraft.note.length} / 500</small></label>
            </div>
            <section
              aria-label="发票附件"
              className={itemAttachmentDragOver ? 'workbench-detail__attachments workbench-detail__attachments--drag-over' : 'workbench-detail__attachments'}
              onDragLeave={(event) => {
                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setItemAttachmentDragOver(false)
              }}
              onDragOver={(event) => {
                if (readOnlyApproval || batchMutationsBlocked || selectedItemDeleting || remainingSelectedItemAttachments === 0) return
                if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
                event.preventDefault()
                event.dataTransfer.dropEffect = 'copy'
                if (!itemAttachmentDragOver) setItemAttachmentDragOver(true)
              }}
              onDrop={(event) => {
                if (readOnlyApproval || batchMutationsBlocked || selectedItemDeleting || remainingSelectedItemAttachments === 0) return
                if (!Array.from(event.dataTransfer?.types ?? []).includes('Files')) return
                event.preventDefault()
                event.stopPropagation()
                setItemAttachmentDragOver(false)
                const droppedFiles = Array.from(event.dataTransfer.files ?? [])
                if (droppedFiles.length > 0) void uploadSelectedItemAttachments(selectedItem.id, droppedFiles)
              }}
            >
              <header className="workbench-detail__attachments-head">
                <div className="workbench-detail__attachments-title">
                  <Paperclip aria-hidden="true" size={14} />
                  <strong>{readOnlyApproval ? `发票附件（${selectedItemAttachments.length}）` : `发票附件（${selectedItemAttachments.length} / ${MAX_INVOICE_ATTACHMENTS}）`}</strong>
                </div>
                {!readOnlyApproval ? (
                  <FileInput
                    accept={ATTACHMENT_FILE_ACCEPT}
                    buttonLabel={uploadingItemAttachments ? '正在上传' : '上传附件'}
                    className="workbench-detail-attachment-input"
                    disabled={batchMutationsBlocked || selectedItemDeleting || uploadingItemAttachments || remainingSelectedItemAttachments === 0}
                    instruction={uploadingItemAttachments ? '正在上传' : '上传附件'}
                    label="上传发票附件"
                    multiple
                    placeholder=""
                    variant="compact"
                    onFilesSelect={(selectedFiles) => void uploadSelectedItemAttachments(selectedItem.id, selectedFiles)}
                  />
                ) : null}
              </header>
              <p className="workbench-detail__attachments-hint">
                {readOnlyApproval
                  ? '以下附件已随该发票一同提交，图片与 PDF 已合并进报销附件 PDF。'
                  : '支持 JPG/PNG/PDF 及 Word/Excel/CSV/TXT/ZIP；图片与 PDF 紧跟本发票合并进报销附件 PDF 并标注页码，其他文档随审批独立上传。'}
              </p>
              {selectedItemAttachments.length > 0 ? (
                <ul aria-label="当前发票已上传的附件" className="workbench-itinerary-list workbench-detail__attachments-list">
                  {selectedItemAttachments.map((attachment) => {
                    const mergeIntoPdf = isPdfMergeableAttachmentMediaType(attachment.media_type)
                    return (
                      <li key={attachment.id}>
                        <span className="workbench-detail__attachment-name">
                          <a href={batchAttachmentFileUrl(data.batch.id, attachment.id)} rel="noreferrer" target="_blank" title={attachment.original_filename}>{attachment.original_filename}</a>
                          <span className={mergeIntoPdf ? 'workbench-attachment-delivery workbench-attachment-delivery--pdf' : 'workbench-attachment-delivery'}>
                            {mergeIntoPdf ? '合并入PDF' : '独立提交'}
                          </span>
                        </span>
                        <small>{Math.max(1, Math.round(attachment.stored_size_bytes / 1024))} KB</small>
                        {!readOnlyApproval ? (
                          <TextAction
                            aria-label={deletingAttachmentId === attachment.id ? `正在删除：${attachment.original_filename}` : `删除发票附件：${attachment.original_filename}`}
                            danger
                            disabled={batchMutationsBlocked || Boolean(deletingAttachmentId)}
                            icon={<Trash2 aria-hidden="true" size={14} />}
                            onClick={() => void removeAttachment(attachment)}
                          >
                            删除
                          </TextAction>
                        ) : null}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="workbench-detail__attachments-empty">
                  {readOnlyApproval ? '该发票未附加其他证明材料。' : '暂无发票附件，点击「上传附件」或拖拽文件到此处添加。'}
                </div>
              )}
            </section>
            </>}
          </>}
        </ScrollArea>
      </div>
      <DragOverlay adjustScale={false} dropAnimation={null}>
        {activeDragItem ? <article className="workbench-item workbench-item--overlay" style={{ '--workbench-drag-width': `${activeDragWidth}px` } as CSSProperties}><div className="workbench-item__select"><ReviewItemContent item={activeDragItem} order={visibleItems(items).findIndex((item) => item.id === activeDragItem.id) + 1} overlay /></div>{activeDragItems.length > 1 ? <strong className="workbench-drag-count">{activeDragItems.length} 张一起移动</strong> : null}</article> : null}
      </DragOverlay>
    </DndContext>
    <CategoryContextMenu categories={selectableCategories} deleting={Boolean(deletingItemId)} initialFocus={Boolean(categoryMenu?.initialFocus)} items={categoryMenuItems} moving={categoryMenuItems.some((item) => movingIds.has(item.id))} open={Boolean(categoryMenu && categoryMenuItems.length)} point={categoryMenu?.point ?? { x: 0, y: 0 }} triggerRef={categoryMenuTriggerRef} onClose={closeCategoryMenu} onDelete={() => void removeSelectedItems(categoryMenuItems)} onSelect={reclassifySelection} />
    <Modal className="workbench-preview-modal" mobilePresentation="sheet" open={previewOpen && Boolean(selectedItem && data)} title={selectedItem ? `查看发票：${selectedItem.original_filename}` : '查看发票'} onClose={() => setPreviewOpen(false)}>{selectedItem && data ? <div className="workbench-preview-modal__content"><div className="workbench-preview-modal__bar"><div className="workbench-preview-modal__links">{usesReadablePdfPreview(selectedItem) ? <a href={batchItemFileUrl(data.batch.id, selectedItem.id)} rel="noreferrer" target="_blank">查看原 PDF（全部页）</a> : null}</div>{detailCounterItems.length > 1 ? <div className="workbench-preview-modal__nav"><Button disabled={!prevPreviewItem} onClick={() => { if (prevPreviewItem) requestDetailSelection(prevPreviewItem.id) }}>上一张</Button><span>{detailCounterIndex + 1} / {detailCounterItems.length}</span><Button disabled={!nextPreviewItem} onClick={() => { if (nextPreviewItem) requestDetailSelection(nextPreviewItem.id) }}>下一张</Button></div> : null}</div>{selectedPreviewFailed ? <ErrorState className="workbench-preview-error" title="PDF 高清预览暂时失败" message="可以重试，或直接查看上方原 PDF。" action={<Button onClick={() => { setPreviewRetryTokens((current) => ({ ...current, [selectedItem.id]: (current[selectedItem.id] ?? 0) + 1 })); setPreviewFailedIds((current) => { const next = new Set(current); next.delete(selectedItem.id); return next }) }}>重试高清预览</Button>} /> : <img alt={`放大发票预览：${selectedItem.original_filename}`} className="workbench-preview-modal__frame workbench-preview-modal__image" src={selectedPreviewUrl} onError={() => { if (usesReadablePdfPreview(selectedItem)) setPreviewFailedIds((current) => new Set(current).add(selectedItem.id)) }} />}</div> : null}</Modal>
    <Modal className="receipt-account-modal" mobilePresentation="sheet" open={receiptAccountOpen} title="收款账户" onClose={() => { if (!receiptAccountSaving) setReceiptAccountOpen(false) }}>
      <p className="receipt-account-modal__hint">该设置仅属于当前用户（也可在侧栏「偏好设置」中维护）。请完整保留三行格式，提交飞书审批时会自动填入“报销款收款账户”。</p>
      {receiptAccountError ? <ErrorState message={receiptAccountError} action={receiptAccountLoading ? undefined : <Button onClick={() => void openReceiptAccountSettings()}>重试</Button>} /> : null}
      {receiptAccountLoading ? <LoadingState motif="sync" message="正在加载收款账户…" /> : <TextAreaField id="receipt-account-value" label="报销款收款账户" maxLength={1000} rows={6} value={receiptAccountValue} onChange={setReceiptAccountValue} />}
      <ModalActions align="end"><Button disabled={receiptAccountLoading || receiptAccountSaving} icon={<Save size={15} />} variant="primary" onClick={() => void persistReceiptAccountSettings()} loading={receiptAccountSaving}>{'保存收款账户'}</Button><Button disabled={receiptAccountSaving} onClick={() => setReceiptAccountOpen(false)}>取消</Button></ModalActions>
    </Modal>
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
    <Modal
      open={submittedGuideOpen}
      title={submittedGuideIsRevision ? '报销已重新提交至飞书审批' : '报销已提交至飞书审批'}
      onClose={() => setSubmittedGuideOpen(false)}
    >
      <div className="workbench-guide-modal__body">
        <p>本次报销及全部附件已自动归档保存（每人保留最近 6 笔已提交报销的完整附件）。</p>
        <p>
          <strong>请等待飞书审批流程通过后</strong>，前往左侧菜单 <strong>「报销处理 → 报销历史」</strong> 找到本次报销记录，即可<strong>一键打印</strong>包含飞书审批单在内的全部附件。
        </p>
        <p className="workbench-guide-hint">
          审批中也可随时查看已归档附件；如需打印带有完整审批记录的报销单，建议待流程通过后再操作打印。
        </p>
      </div>
      <ModalActions align="end">
        {onNavigateToHistory ? (
          <Button
            variant="primary"
            onClick={() => {
              const focusSubmissionId = submittedGuideSubmissionId
              setSubmittedGuideOpen(false)
              onNavigateToHistory(focusSubmissionId)
            }}
          >
            前往报销历史
          </Button>
        ) : null}
        <Button onClick={() => setSubmittedGuideOpen(false)}>留在工作台</Button>
      </ModalActions>
    </Modal>
    {confirmDialog}
  </div>
}
