import type { ToastTone } from "@trada/ui/toast"
import { useState, type ReactNode } from "react"
import { recognizeDraftFromRawInput } from "../../../shared/autoFill"
import { DOCUMENT_DETAIL_LINE_COUNT } from "../../../shared/documentLines"
import { createBlankDraftValues,createEmptyLineItem,syncDraftFromLineItems,todayInputValue } from "../../../shared/draftModel"
import { createSignatureLayerFromPreset,getSigningPresetDefaultLayers } from "../../../shared/signingLayers"
import type { BootstrapPayload,ContractRecord,CreateRecordInputMap,DraftFormValues,DraftLineItem,ResolvedDocumentDraft,SignatureLayer,SignatureLayerState,SigningPresetKind,SigningPresetRecord } from "../../../shared/types"
import { downloadDocumentPdfs,requestErrorMessage,requestJson } from "../../api/client"
import { type PreviewEditableField } from "../../components/DocumentPreview"
import { type FolioViewResource } from "../../components/folioCatalog"
import { directFolioId } from "../../components/folioSelectionOptions"
import { signingKindLabel,sortContractsByAddedDateDesc,type DocumentSide } from "../../workspaceModel"
import { formatContractOptionLabel,formatUpstreamCompanyName,pickSigningPreset } from "./draftChoicePresentation"
import { retainFolioSnapshots } from "./draftFolioSnapshots"
import {
applyMultiLineRawInputTemplates,
applyVehicleKeys,
buildRawInputForRecognition,
CARGO_RAW_INPUT_TEMPLATE,
compactRecognizedRawInputs,
createEmptyRawInputs,
groupHasRecognitionContent,
lineHasCargoContent,
meaningfulRawInput,
mergeRawInputsFromMultiLine,
separateRawInputsForMultiLine,
VEHICLE_RAW_INPUT_TEMPLATE,
vehicleKeyForLine,
type RecognitionMode
} from "./rawInput"

function copyTextWithLegacyCommand(text: string): boolean {
  if (typeof document.execCommand !== 'function') {
    return false
  }
  const textArea = document.createElement('textarea')
  const selection = document.getSelection()
  const ranges = selection
    ? Array.from({ length: selection.rangeCount }, (_, index) => selection.getRangeAt(index))
    : []

  textArea.value = text
  textArea.setAttribute('readonly', '')
  textArea.style.position = 'fixed'
  textArea.style.left = '-9999px'
  textArea.style.top = '0'
  textArea.style.opacity = '0'
  document.body.appendChild(textArea)
  textArea.focus()
  textArea.select()
  textArea.setSelectionRange(0, text.length)

  try {
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    document.body.removeChild(textArea)
    if (selection) {
      selection.removeAllRanges()
      ranges.forEach((range) => selection.addRange(range))
    }
  }
}

async function copyTextToClipboard(text: string): Promise<void> {
  if (navigator.clipboard?.writeText && window.isSecureContext !== false) {
    try {
      await navigator.clipboard.writeText(text)
      return
    } catch {
      if (copyTextWithLegacyCommand(text)) {
        return
      }
      throw new Error('Clipboard write failed')
    }
  }

  if (copyTextWithLegacyCommand(text)) {
    return
  }

  throw new Error('Clipboard unavailable')
}

import { useDraftWorkbenchBase } from './useDraftWorkbenchBase'
export function useDraftWorkbench({
  notices,
  bootstrap: liveBootstrap,
  draft,
  resolved: liveResolved,
  signatureLayers,
  onDraftChange,
  onBootstrapChange,
  onDraftReset,
  onRawInputDirtyChange,
  onSignatureLayersChange,
  onToast,
}: {
  notices?: ReactNode
  bootstrap: BootstrapPayload
  draft: DraftFormValues
  resolved: ResolvedDocumentDraft
  signatureLayers: SignatureLayerState
  onDraftChange: (draft: DraftFormValues) => void
  onBootstrapChange: (bootstrap: BootstrapPayload) => void
  onDraftReset: () => void
  onRawInputDirtyChange: (dirty: boolean) => void
  onSignatureLayersChange: (layers: SignatureLayerState) => void
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const {
    confirmDialog, bootstrapWithPreferences,
    isReadOnly, vehicleGroups, recognitionSlotGroups, rawInputs,
    vehicleRawInputs, isMultiLineMode, recognitionVehicleGroups, createVehicleKey,
    bootstrap, setRawInputs, setVehicleRawInputs, setIsMultiLineMode,
    setExpandedLineItems, recognitionMode, upstreamCompanySelectValue, visibleLocal,
    bindFolioRecord, latestDraftRef, syncRawInputProduct, setFolioSnapshots,
    captureFolioSnapshot, selectFolioProduct, selectFolioCustomer, selectFolioPrimaryServiceCompany,
    updateVehicleFields, updateLineItem, updateDraft, setUnrecognizedItems,
    setRecognitionMode, signaturePresets, stampPresets, selectedSignaturePresetId,
    selectedStampPresetId, signingTargetSide, setSelectedSignatureLayer, selectedSignatureLayer,
    selectedLayer, canExport, exportBlockers, missingFields, resolved,
    folioSnapshots, setFolioSnapshotErrors, firstIncompleteField, hasLineMissing,
    bindingFolioResource, selectableProductOptions, selectableWarehouseOptions, directFolioOptions, hasMissingField,
    setProductSelectionScope, productSelectionScope, expandedLineItems, unrecognizedItems,
    directFolioResources, folioCatalogErrors, isSummaryOpen, summaryTriggerRef,
    setSummaryInitialFocus, setIsSummaryOpen, isSigningOpen, setIsSigningOpen,
    summaryInitialFocus, attentionMissingFields, draftCompletionPercent, draftInfoPanelClassName,
    highlightMissing, selectFolioServiceCompany, selectFolioUpstreamCompany, contractRequired,
    upstreamContracts, customerIdentityCatalog, customerIdentityError, legacyGroupCustomer,
    legacyCustomerName, selectFolioWarehouse, downstreamContracts, arrivalOffsetInput,
    updateArrivalOffsetInput, applyArrivalOffsetDays, arrivalOffsetDays, setSigningTargetSide,
    setSelectedSignaturePresetId, setSelectedStampPresetId, activePreviewField, previewFieldOptions,
    previewFieldValues, setActivePreviewField,
  } = useDraftWorkbenchBase({ notices, bootstrap: liveBootstrap, draft, resolved: liveResolved, signatureLayers, onDraftChange, onBootstrapChange, onDraftReset, onRawInputDirtyChange, onSignatureLayersChange, onToast })
  function addCargoToVehicle(vehicleKey: string, primaryIndexOverride?: number) {
    if (isReadOnly) return
    const group = vehicleGroups.find((candidate) => candidate.key === vehicleKey)
    const targetSlotGroup = recognitionSlotGroups.find((candidate) => (
      group
        ? candidate.key === group.key
        : candidate.key === vehicleKey && candidate.lineIndexes[0] === primaryIndexOverride
    ))

    if (!targetSlotGroup) {
      return
    }

    const targetGroupOffset = recognitionSlotGroups.indexOf(targetSlotGroup)
    const availableSlotGroups = recognitionSlotGroups
      .map((candidate, index) => ({ candidate, index }))
      .filter(({ candidate }) => {
        if (!candidate.isPlaceholder || candidate.key === targetSlotGroup.key) {
          return false
        }

        const lineIndex = candidate.lineIndexes[0] ?? -1
        const item = draft.lineItems[lineIndex] ?? createEmptyLineItem()

        return !item.vehicleKey &&
          !lineHasCargoContent(item) &&
          !item.vehicleNumber &&
          !item.driverName &&
          !meaningfulRawInput(rawInputs[lineIndex] ?? '', CARGO_RAW_INPUT_TEMPLATE) &&
          !meaningfulRawInput(vehicleRawInputs[lineIndex] ?? '', VEHICLE_RAW_INPUT_TEMPLATE)
      })
    const availableSlotGroup = availableSlotGroups.find(({ index }) => index > targetGroupOffset)?.candidate
      ?? availableSlotGroups[0]?.candidate

    if (!availableSlotGroup) {
      onToast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物，请先删除不需要的货物。`, 'error')
      return
    }

    const cargoRawInputs = isMultiLineMode
      ? { rawInputs, vehicleRawInputs }
      : separateRawInputsForMultiLine(rawInputs, recognitionVehicleGroups)
    const resolvedVehicleKey = group?.key ?? createVehicleKey()
    const primaryIndex = targetSlotGroup.lineIndexes[0] ?? 0
    const primary = draft.lineItems[primaryIndex] ?? createEmptyLineItem()
    const addedCargo: DraftLineItem = {
      ...createEmptyLineItem(),
      vehicleKey: resolvedVehicleKey,
      vehicleNumber: primary.vehicleNumber,
      vehicleType: primary.vehicleType,
      driverName: primary.driverName,
      driverPhone: primary.driverPhone,
      driverIdCard: primary.driverIdCard,
      destinationName: primary.destinationName,
      receiverWarehouseName: primary.receiverWarehouseName,
      receiverName: primary.receiverName,
      receiverPhone: primary.receiverPhone,
      receiverAddress: primary.receiverAddress,
      customerReceivingTime: primary.customerReceivingTime,
      pickupNotes: primary.pickupNotes,
      deliveryNotes: primary.deliveryNotes,
    }
    const targetEntries = [
      ...targetSlotGroup.lineIndexes.map((lineIndex) => ({
        item: { ...(draft.lineItems[lineIndex] ?? createEmptyLineItem()), vehicleKey: resolvedVehicleKey },
        rawInput: cargoRawInputs.rawInputs[lineIndex] ?? '',
        vehicleRawInput: lineIndex === primaryIndex ? cargoRawInputs.vehicleRawInputs[lineIndex] ?? '' : '',
      })),
      { item: addedCargo, rawInput: CARGO_RAW_INPUT_TEMPLATE, vehicleRawInput: '' },
    ]
    const nextEntries = recognitionSlotGroups.flatMap((candidate) => {
      if (candidate.key === availableSlotGroup.key) {
        return []
      }

      if (candidate.key === targetSlotGroup.key) {
        return targetEntries
      }

      return candidate.lineIndexes.map((lineIndex, cargoIndex) => ({
        item: draft.lineItems[lineIndex] ?? createEmptyLineItem(),
        rawInput: cargoRawInputs.rawInputs[lineIndex] ?? '',
        vehicleRawInput: cargoIndex === 0 ? cargoRawInputs.vehicleRawInputs[lineIndex] ?? '' : '',
      }))
    })
    const nextLineItems = nextEntries.map(({ item }) => item)
    const nextRawInputs = nextEntries.map(({ rawInput }) => rawInput)
    const nextVehicleRawInputs = nextEntries.map(({ vehicleRawInput }) => vehicleRawInput)

    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs(nextRawInputs)
    setVehicleRawInputs(nextVehicleRawInputs)
    setIsMultiLineMode(true)
    setExpandedLineItems((current) => {
      const expandedVehicleKeys = new Set(
        vehicleGroups
          .filter((candidate) => current.has(candidate.lineIndexes[0] ?? -1))
          .map((candidate) => candidate.key),
      )
      expandedVehicleKeys.add(resolvedVehicleKey)
      const next = new Set<number>()
      const seenVehicleKeys = new Set<string>()

      nextLineItems.forEach((item, index) => {
        const key = vehicleKeyForLine(item, index, recognitionMode)

        if (!key || seenVehicleKeys.has(key)) {
          return
        }

        seenVehicleKeys.add(key)
        if (expandedVehicleKeys.has(key)) {
          next.add(index)
        }
      })

      return next
    })
  }

  function removeCargoFromVehicle(vehicleKey: string, index: number) {
    const group = vehicleGroups.find((candidate) => candidate.key === vehicleKey)
    if (!group || group.lineIndexes.length <= 1) {
      onToast('每辆车至少保留一条货物；如不需要该车，请删除车辆。', 'error')
      return
    }
    const nextLineItems = [...draft.lineItems]
    const primaryIndex = group.lineIndexes[0] ?? index
    const replacementIndex = index === primaryIndex ? group.lineIndexes[1] : undefined
    const emptiedIndex = replacementIndex ?? index

    if (replacementIndex !== undefined) {
      nextLineItems[primaryIndex] = {
        ...(draft.lineItems[replacementIndex] ?? createEmptyLineItem()),
        vehicleKey,
      }
    }
    nextLineItems[emptiedIndex] = createEmptyLineItem()
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs((current) => {
      const next = [...current]
      if (replacementIndex !== undefined) {
        next[primaryIndex] = current[replacementIndex] ?? ''
      }
      next[emptiedIndex] = ''
      return next
    })
    setVehicleRawInputs((current) => {
      const next = [...current]
      next[emptiedIndex] = ''
      return next
    })
  }

  function addVehicle() {
    const availableIndex = draft.lineItems.findIndex((item, index) =>
      !item.vehicleKey && index !== 0 && !lineHasCargoContent(item) && !item.vehicleNumber && !item.driverName,
    )
    if (availableIndex < 0) {
      onToast(`最多可维护 ${DOCUMENT_DETAIL_LINE_COUNT} 条货物，请先删除不需要的货物。`, 'error')
      return
    }
    const nextLineItems = [...draft.lineItems]
    nextLineItems[availableIndex] = { ...createEmptyLineItem(), vehicleKey: createVehicleKey() }
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setExpandedLineItems((current) => new Set([...current, availableIndex]))
  }

  function removeVehicle(vehicleKey: string) {
    const removedLineIndexes = draft.lineItems.flatMap((item, index) =>
      vehicleKeyForLine(item, index, recognitionMode) === vehicleKey ? [index] : [],
    )
    const nextLineItems = draft.lineItems.map((item, index) =>
      vehicleKeyForLine(item, index, recognitionMode) === vehicleKey ? createEmptyLineItem() : item,
    )
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
    setRawInputs((current) => {
      const next = [...current]
      removedLineIndexes.forEach((index) => {
        next[index] = ''
      })
      return next
    })
    setVehicleRawInputs((current) => {
      const next = [...current]
      removedLineIndexes.forEach((index) => {
        next[index] = ''
      })
      return next
    })
  }

  function commitLineItem(index: number, field: keyof DraftLineItem) {
    if (isReadOnly) {
      return
    }

    const currentItem = draft.lineItems[index] ?? createEmptyLineItem()
    const value = currentItem[field]

    if (typeof value !== 'string' || value.trim()) {
      return
    }

    const nextLineItems = [...draft.lineItems]
    const manualFlags: Partial<DraftLineItem> =
      field === 'deliveryTonnage'
        ? { isDeliveryTonnageManual: false }
        : field === 'deliveryQuantity'
          ? { isDeliveryQuantityManual: false }
          : {}

    if (Object.keys(manualFlags).length === 0) {
      return
    }

    nextLineItems[index] = {
      ...currentItem,
      ...manualFlags,
    }
    onDraftChange(syncDraftFromLineItems({ ...draft, lineItems: nextLineItems }, bootstrap))
  }

  function updateRawInput(index: number, value: string) {
    setRawInputs((current) => {
      const next = [...current]
      next[index] = value
      return next
    })
  }

  function updateVehicleRawInput(index: number, value: string) {
    setVehicleRawInputs((current) => {
      const next = [...current]
      next[index] = value
      return next
    })
  }

  function contractOptions(contracts: ContractRecord[], currentValue: string) {
    const hasCurrent = currentValue && contracts.some((contract) => contract.contractNumber === currentValue)

    return [
      ...(!hasCurrent && currentValue ? [{ value: currentValue, label: currentValue }] : []),
      ...contracts.map((contract) => ({ value: contract.contractNumber, label: formatContractOptionLabel(contract) })),
    ]
  }

  function upstreamCompanyOptions() {
    return [
      ...(upstreamCompanySelectValue === '__current__' ? [{ value: '__current__', label: draft.upstreamCompanyName }] : []),
      ...visibleLocal('upstreamCompanies').map((company) => ({ value: company.name, label: formatUpstreamCompanyName(company) })),
    ]
  }

  async function syncPreviewContractToMasterData(field: PreviewEditableField, value: string) {
    if (isReadOnly) {
      return
    }

    if (field !== 'upstreamContractNumber') {
      return
    }

    const contractNumber = value.trim()

    if (!contractNumber || !draft.customerId) {
      return
    }

    const exists = bootstrap.masterData.contracts.some(
      (contract) => contract.contractNumber.trim().toLowerCase() === contractNumber.toLowerCase(),
    )

    if (exists) {
      return
    }

    try {
      const saved = await requestJson<ContractRecord>('/api/master-data/contracts', {
        method: 'POST',
        body: JSON.stringify({
          customerId: draft.customerId,
          contractNumber,
          contractType: 'upstream',
          addedDate: todayInputValue(),
          description: '',
        } satisfies CreateRecordInputMap['contracts']),
      })

      onBootstrapChange({
        ...bootstrap,
        masterData: {
          ...bootstrap.masterData,
          contracts: sortContractsByAddedDateDesc([...bootstrap.masterData.contracts, saved]),
        },
      })
      onToast('合同已同步到合同资料。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '合同同步失败。'), 'error')
    }
  }

  async function updatePreviewField(
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction: 'change' | 'commit' = 'change',
  ) {
    if (isReadOnly) {
      return
    }

    const lineMatch = slot?.match(/(?:pickup|delivery)-row-(\d+)-/)

    const directResource: FolioViewResource | null =
      field === 'productId'
        ? 'products'
        : field === 'customerId'
          ? 'customers'
          : field === 'serviceCompanyId'
            ? 'serviceCompanies'
            : null
    if (directResource && directFolioId(directResource, value)) {
      if (directResource === 'products' && lineMatch) {
        const index = Number.parseInt(lineMatch[1], 10) - 1
        void bindFolioRecord('products', value).then((bound) => {
          if (!bound) return
          const currentDraft = latestDraftRef.current
          if (index < 0 || index >= currentDraft.lineItems.length) return
          syncRawInputProduct(index, bound.record.id, bound.bootstrap)
          const lineItems = [...currentDraft.lineItems]
          lineItems[index] = { ...(lineItems[index] ?? createEmptyLineItem()), productId: bound.record.id }
          const next = syncDraftFromLineItems({ ...currentDraft, lineItems }, bound.bootstrap)
          latestDraftRef.current = next
          setFolioSnapshots(current => retainFolioSnapshots(current, next))
          onDraftChange(next)
          void captureFolioSnapshot('products', bound.record.id, next)
        })
      } else if (directResource === 'products') {
        selectFolioProduct(value)
      } else if (directResource === 'customers') {
        selectFolioCustomer(value)
      } else {
        selectFolioPrimaryServiceCompany(value)
      }
      return
    }

    if (lineMatch) {
      const index = Number.parseInt(lineMatch[1], 10) - 1
      const lineFields: Partial<Record<PreviewEditableField, keyof DraftLineItem>> = {
        productId: 'productId',
        vehicleNumber: 'vehicleNumber',
        vehicleType: 'vehicleType',
        driverName: 'driverName',
        driverPhone: 'driverPhone',
        driverIdCard: 'driverIdCard',
        pickupTonnage: 'pickupTonnage',
        deliveryTonnage: 'deliveryTonnage',
        pickupQuantity: 'pickupQuantity',
        deliveryQuantity: 'deliveryQuantity',
        shipmentQuantity: 'shipmentQuantity',
        batch: 'batch',
        pickupNotes: 'pickupNotes',
        deliveryNotes: 'deliveryNotes',
        destinationName: 'destinationName',
        receiverWarehouseName: 'receiverWarehouseName',
        receiverName: 'receiverName',
        receiverPhone: 'receiverPhone',
        receiverAddress: 'receiverAddress',
        customerReceivingTime: 'customerReceivingTime',
      }
      const lineField = lineFields[field]

      if (lineField) {
        if ([
          'vehicleNumber',
          'vehicleType',
          'driverName',
          'driverPhone',
          'driverIdCard',
          'pickupNotes',
          'deliveryNotes',
          'destinationName',
          'receiverWarehouseName',
          'receiverName',
          'receiverPhone',
          'receiverAddress',
          'customerReceivingTime',
        ].includes(lineField)) {
          updateVehicleFields(index, lineField, value)
        } else {
        const next = updateLineItem(index, lineField, value)
        if (lineField === 'productId' && next) void captureFolioSnapshot('products', value, next)
        }
        if (interaction === 'commit') {
          commitLineItem(index, lineField)
        }
        return
      }
    }

    const draftFields: Partial<Record<PreviewEditableField, keyof DraftFormValues>> = {
      serviceCompanyId: 'serviceCompanyId',
      customerId: 'customerId',
      productId: 'productId',
      upstreamCompanyName: 'upstreamCompanyName',
      pickupWarehouseName: 'pickupWarehouseName',
      originName: 'originName',
      destinationName: 'destinationName',
      receiverWarehouseName: 'receiverWarehouseName',
      receiverName: 'receiverName',
      receiverPhone: 'receiverPhone',
      receiverAddress: 'receiverAddress',
      pickupDate: 'pickupDate',
      shippingDate: 'shippingDate',
      arrivalDate: 'arrivalDate',
      fillDate: 'fillDate',
      pickupTonnage: 'pickupTonnage',
      deliveryTonnage: 'deliveryTonnage',
      pickupQuantity: 'pickupQuantity',
      deliveryQuantity: 'deliveryQuantity',
      shipmentQuantity: 'shipmentQuantity',
      batch: 'batch',
      upstreamContractNumber: 'upstreamContractNumber',
      downstreamContractNumber: 'downstreamContractNumber',
      customerReceivingTime: 'customerReceivingTime',
      vehicleNumber: 'vehicleNumber',
      vehicleType: 'vehicleType',
      driverName: 'driverName',
      driverPhone: 'driverPhone',
      driverIdCard: 'driverIdCard',
      pickupNotes: 'pickupNotes',
      deliveryNotes: 'deliveryNotes',
    }
    const draftField = draftFields[field]

    if (draftField) {
      updateDraft(draftField, value)
      if (interaction === 'commit') {
        await syncPreviewContractToMasterData(field, value)
      }
    }
  }

  function createRecognitionBaseDraft(): DraftFormValues {
    if (recognitionMode === 'multi' || vehicleGroups.some((group) => group.lineIndexes.length > 1)) {
      return draft
    }

    const blankDraft = createBlankDraftValues(bootstrap)

    return {
      ...blankDraft,
      manualHeaderFields: draft.manualHeaderFields,
      receiverManualFields: draft.receiverManualFields,
      receiverName: draft.receiverManualFields?.includes('receiverName') ? draft.receiverName : '',
      receiverPhone: draft.receiverManualFields?.includes('receiverPhone') ? draft.receiverPhone : '',
      receiverAddress: draft.receiverManualFields?.includes('receiverAddress') ? draft.receiverAddress : '',
      customerReceivingTime: draft.customerReceivingTime,
      serviceCompanyId: draft.serviceCompanyId,
      pickupServiceCompanyId: draft.pickupServiceCompanyId,
      deliveryServiceCompanyId: draft.deliveryServiceCompanyId,
      pickupStampEnabled: draft.pickupStampEnabled,
      deliveryStampEnabled: draft.deliveryStampEnabled,
      customerId: draft.customerId,
      productId: draft.productId,
      upstreamCompanyName: draft.upstreamCompanyName,
      upstreamContractNumber: draft.upstreamContractNumber,
      downstreamContractNumber: draft.downstreamContractNumber,
      lineItems: blankDraft.lineItems.map((item, index) => ({
        ...item,
        productId: index === 0 ? draft.productId : '',
      })),
    }
  }

  const [recognitionAttempted, setRecognitionAttempted] = useState(false)

  async function handleRecognize() {
    if (isReadOnly) {
      return
    }

    const sourceRawInput = buildRawInputForRecognition(
      rawInputs,
      vehicleRawInputs,
      recognitionVehicleGroups,
      recognitionMode,
      isMultiLineMode,
    )

    if (!sourceRawInput.trim()) {
      onToast('请先粘贴原始信息。', 'error')
      return
    }

    setRecognitionAttempted(true)
    const result = recognizeDraftFromRawInput(bootstrapWithPreferences(), createRecognitionBaseDraft(), sourceRawInput)
    onDraftChange(syncDraftFromLineItems(applyVehicleKeys(result.draftValues, recognitionMode), bootstrap))
    const compactedRawInputs = compactRecognizedRawInputs(
      rawInputs,
      vehicleRawInputs,
      recognitionVehicleGroups,
    )
    setRawInputs(compactedRawInputs.rawInputs)
    setVehicleRawInputs(compactedRawInputs.vehicleRawInputs)
    setUnrecognizedItems(result.warnings)
    const totalCount = result.stats.recognizedCount
    const unmatchedCount = Math.max(totalCount - result.stats.matchedCount, 0)
    onToast(
      `识别填入 ${result.stats.matchedCount}/${totalCount} 项，还有 ${unmatchedCount} 项未填入。`,
      'success',
    )
  }

  function handleMultiLineModeToggle() {
    if (isReadOnly) {
      return
    }

    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      return
    }

    const separatedRawInputs = separateRawInputsForMultiLine(rawInputs, recognitionVehicleGroups)
    const templatedRawInputs = applyMultiLineRawInputTemplates(
      separatedRawInputs.rawInputs,
      separatedRawInputs.vehicleRawInputs,
      recognitionVehicleGroups,
    )
    setRawInputs(templatedRawInputs.rawInputs)
    setVehicleRawInputs(templatedRawInputs.vehicleRawInputs)
    setIsMultiLineMode(true)
  }

  function handleRecognitionModeChange(nextMode: RecognitionMode) {
    if (isReadOnly || nextMode === recognitionMode) {
      return
    }

    const hasAdditionalRecognitionVehicleContent = recognitionVehicleGroups
      .slice(1)
      .some((group) => groupHasRecognitionContent(rawInputs, group, vehicleRawInputs))

    if (nextMode === 'single' && (vehicleGroups.length > 1 || hasAdditionalRecognitionVehicleContent)) {
      onToast('当前已有多辆车，请先删除多余车辆后再切换单车模式。', 'error')
      return
    }

    if (isMultiLineMode) {
      setRawInputs(mergeRawInputsFromMultiLine(rawInputs, vehicleRawInputs, recognitionVehicleGroups))
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
    }
    setRecognitionMode(nextMode)
    if (nextMode === 'multi') onDraftChange(syncDraftFromLineItems(applyVehicleKeys(draft, nextMode), bootstrap))
  }

  async function handleCopyRawInputTemplate(template: string) {
    if (isReadOnly) {
      return
    }

    try {
      await copyTextToClipboard(template)
      onToast('模板已复制。', 'success')
    } catch {
      onToast('复制失败，请手动复制模板。', 'error')
    }
  }

  function toggleLineItemExpanded(index: number) {
    setExpandedLineItems((current) => {
      const next = new Set(current)
      if (next.has(index)) {
        next.delete(index)
      } else {
        next.add(index)
      }
      return next
    })
  }

  function addSignatureLayer(kind: SigningPresetKind) {
    if (isReadOnly) {
      return
    }

    const preset = pickSigningPreset(
      kind === 'signature' ? signaturePresets : stampPresets,
      kind,
      kind === 'signature' ? selectedSignaturePresetId : selectedStampPresetId,
    )

    if (!preset) {
      onToast(
        kind === 'stamp'
          ? '当前主体未绑定图章，请先在资料设置中完成绑定。'
          : `请先在资料设置里添加${signingKindLabel(kind)}素材。`,
        'error',
      )
      return
    }

    const nextLayer = createSignatureLayerFromPreset(
      preset,
      signingTargetSide,
      signatureLayers[signingTargetSide].length,
    )
    const nextLayers = {
      ...signatureLayers,
      [signingTargetSide]: [...signatureLayers[signingTargetSide], nextLayer],
    }

    onSignatureLayersChange(nextLayers)
    setSelectedSignatureLayer({ side: signingTargetSide, id: nextLayer.id })
  }

  function removeSignatureLayer(side: DocumentSide, id: string) {
    if (isReadOnly) {
      return
    }

    onSignatureLayersChange({
      ...signatureLayers,
      [side]: signatureLayers[side].filter((layer) => layer.id !== id),
    })
    setSelectedSignatureLayer((current) => (current?.id === id ? null : current))
  }

  function updateSignatureLayerValues(
    side: DocumentSide,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    if (isReadOnly) {
      return
    }

    onSignatureLayersChange({
      ...signatureLayers,
      [side]: signatureLayers[side].map((layer) =>
        layer.id === id ? { ...layer, ...patch } : layer,
      ),
    })
  }

  function updateSignatureLayer(field: 'x' | 'y' | 'width' | 'height' | 'rotation', value: string) {
    if (!selectedSignatureLayer) {
      return
    }

    const numericValue = Number.parseInt(value, 10)
    const nextValue = Number.isFinite(numericValue) ? numericValue : 0

    updateSignatureLayerValues(selectedSignatureLayer.side, selectedSignatureLayer.id, { [field]: nextValue })
  }

  async function saveSelectedSignatureLayerAsPresetDefault() {
    if (isReadOnly) {
      return
    }

    if (!selectedSignatureLayer || !selectedLayer?.presetId) {
      onToast('当前图层没有关联签章素材，无法保存默认参数。', 'error')
      return
    }

    const preset = bootstrap.signingPresets.find((record) => record.id === selectedLayer.presetId)

    if (!preset) {
      onToast('未找到关联签章素材。', 'error')
      return
    }

    try {
      const defaultLayers = getSigningPresetDefaultLayers(preset)
      const saved = await requestJson<SigningPresetRecord>(`/api/signing-presets/${preset.id}`, {
        method: 'PUT',
        body: JSON.stringify({
          ...preset,
          defaultLayers: {
            ...defaultLayers,
            [selectedSignatureLayer.side]: {
              x: selectedLayer.x,
              y: selectedLayer.y,
              width: selectedLayer.width,
              height: selectedLayer.height,
              rotation: selectedLayer.rotation,
            },
          },
        }),
      })

      onBootstrapChange({
        ...bootstrap,
        signingPresets: bootstrap.signingPresets.map((record) =>
          record.id === saved.id ? saved : record,
        ),
      })
      onToast('签章默认参数已保存。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '签章默认参数保存失败。'), 'error')
    }
  }

  async function handleExport() {
    if (!canExport) {
      onToast([...exportBlockers, ...(missingFields.length ? [`请先补全：${missingFields.join('、')}`] : [])].join('；'), 'error')
      return
    }

    try {
      const deliveryCount = Math.max(resolved.deliveryDocuments.length, 1)
      const exportId = globalThis.crypto.randomUUID()
      const references = folioSnapshots.map(({ sourceTable, sourceRecordId, fieldRefs }) => ({ sourceTable, sourceRecordId, fieldRefs }))
      await downloadDocumentPdfs([
        { draft, exportId, folioSnapshots: references, side: 'pickup', signatureLayers },
        ...Array.from({ length: deliveryCount }, (_, deliveryIndex) => ({
          ...(deliveryCount > 1 ? { deliveryIndex } : {}),
          draft,
          exportId,
          folioSnapshots: references,
          side: 'delivery' as const,
          signatureLayers,
        })),
      ])
      setRecognitionAttempted(false)
      setRawInputs(createEmptyRawInputs())
      setVehicleRawInputs(createEmptyRawInputs())
      setIsMultiLineMode(false)
      setUnrecognizedItems([])
      setFolioSnapshots([])
      setFolioSnapshotErrors(new Set())
      onDraftReset()
      onRawInputDirtyChange(false)
      onToast(`${deliveryCount + 1} 份 PDF 已导出，已开始下一单并沿用公司选择。`, 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, 'PDF 导出失败。'), 'error')
    }
  }

  function focusFirstIncompleteField() {
    focusIncompleteField(firstIncompleteField)
  }

  function focusIncompleteField(field: string | null) {
    if (!field) {
      return
    }

    const controls = Array.from(
      document.querySelectorAll<HTMLElement>(
        '.draft-info-panel input, .draft-info-panel textarea, .draft-info-panel .choice-select-trigger, .draft-lines-panel input, .draft-lines-panel textarea, .draft-lines-panel .choice-select-trigger',
      ),
    )
    const target = controls.find((control) => {
      if (control.getAttribute('aria-label') === field) {
        return true
      }
      if (control.getAttribute('placeholder') === (field === '车牌号' ? '车号' : field)) {
        return true
      }

      const fieldLabel = control.closest('.field')
      const fieldLabelText = fieldLabel
        ? Array.from(fieldLabel.children)
            .find((child) => child.tagName === 'SPAN')
            ?.textContent
            ?.trim()
        : ''

      return fieldLabelText === field
    })

    target?.focus({ preventScroll: true })
    if (typeof target?.scrollIntoView === 'function') {
      target.scrollIntoView({ block: 'center', behavior: 'smooth' })
    }
  }

  return {
    confirmDialog,
    hasLineMissing, isReadOnly, isMultiLineMode, handleMultiLineModeToggle,
    recognitionMode, bindingFolioResource, selectableProductOptions, selectableWarehouseOptions, directFolioOptions,
    selectFolioProduct, hasMissingField, setProductSelectionScope, productSelectionScope,
    vehicleGroups, expandedLineItems, toggleLineItemExpanded, updateVehicleFields,
    updateLineItem, captureFolioSnapshot, bindFolioRecord, syncRawInputProduct,
    latestDraftRef, setFolioSnapshots, commitLineItem, removeCargoFromVehicle,
    addCargoToVehicle, removeVehicle, addVehicle, unrecognizedItems,
    setUnrecognizedItems, directFolioResources, folioCatalogErrors, isSummaryOpen,
    missingFields, summaryTriggerRef, setSummaryInitialFocus, setIsSummaryOpen,
    isSigningOpen, setIsSigningOpen, canExport, exportBlockers, handleExport,
    summaryInitialFocus, attentionMissingFields, draftCompletionPercent, firstIncompleteField,
    focusFirstIncompleteField, focusIncompleteField, handleRecognitionModeChange, handleCopyRawInputTemplate, handleRecognize, recognitionAttempted,
    recognitionVehicleGroups, vehicleRawInputs, updateVehicleRawInput, rawInputs,
    updateRawInput, draftInfoPanelClassName, highlightMissing, visibleLocal,
    selectFolioServiceCompany, upstreamCompanyOptions, upstreamCompanySelectValue, selectFolioUpstreamCompany,
    contractRequired, contractOptions, upstreamContracts, updateDraft,
    bootstrap: bootstrapWithPreferences(), customerIdentityCatalog, customerIdentityError, legacyGroupCustomer,
    legacyCustomerName, selectFolioCustomer, selectFolioWarehouse, downstreamContracts,
    arrivalOffsetInput, updateArrivalOffsetInput, applyArrivalOffsetDays, arrivalOffsetDays,
    signingTargetSide, setSigningTargetSide, signaturePresets, selectedSignaturePresetId,
    setSelectedSignaturePresetId, addSignatureLayer, stampPresets, selectedStampPresetId,
    setSelectedStampPresetId, selectedSignatureLayer, setSelectedSignatureLayer, removeSignatureLayer,
    selectedLayer, updateSignatureLayer, saveSelectedSignatureLayerAsPresetDefault, resolved,
    activePreviewField, previewFieldOptions, previewFieldValues, setActivePreviewField,
    updatePreviewField, updateSignatureLayerValues,
  }
}
