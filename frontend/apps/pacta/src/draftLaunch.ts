import {
  resolvePrintableContractRef,
  titleContainsContractToken,
} from '@trada/formdesk-domain/contractRef'
import {
  createBlankDraftValues,
  createEmptyLineItem,
  syncDraftFromLineItems,
} from '@trada/formdesk-domain/draftModel'
import type {
  DocumentBootstrapLike,
  DraftFormValues,
  DraftLineItem,
  MasterDataSet,
  SigningPresetRecord,
} from '@trada/formdesk-domain/types'
import { DOCUMENT_DETAIL_LINE_COUNT } from '@trada/formdesk-domain/documentLines'
import { formatTons, todayDateString } from './draftBuilder'
import type {
  CrossContractSplitPreview,
  PactaBootstrapResponse,
  PactaBusinessType,
  PactaCatalog,
  PactaContractSummary,
  PactaDispatchBatch,
} from './types'
import { formatBoxQty } from './utils/format'

export interface OrderEntryLaunch {
  mode: 'direct' | 'from_purchase' | 'from_sale' | 'from_batch'
  purchaseContractId?: string
  saleContractId?: string
  productId?: string
  batchId?: string
  mergeBatchIds?: string[]
  primaryAction?: 'dispatch' | 'order'
  nonce?: number
}

export function buildDocumentBootstrapFromPacta(
  bootstrap: PactaBootstrapResponse,
  contracts: PactaContractSummary[],
): DocumentBootstrapLike {
  const { catalog, actor, signingPresets, personalSignatures } = bootstrap
  const masterData: MasterDataSet = {
    customers: catalog.customers.map((c) => ({
      id: c.id,
      name: c.name,
      shortName: c.shortName,
    })),
    upstreamCompanies: catalog.upstreamCompanies.map((u) => ({
      id: u.id,
      name: u.name,
      shortName: u.shortName,
    })),
    serviceCompanies: catalog.serviceCompanies.map((s) => ({
      id: s.id,
      name: s.name,
      shortName: s.shortName,
    })),
    products: catalog.products.map((p) => ({
      id: p.id,
      officialName: p.officialName,
      aliasName: p.aliasName,
      specification: p.specification,
      unit: p.packageUnit,
      requiresContract: p.requiresContract,
    })),
    contracts: contracts.map((c) => ({
      id: c.contractId,
      customerId: c.counterpartyEntityIds[0] ?? '',
      contractNumber: resolvePrintableContractRef(c.title, c.code),
      contractType: c.contractKind === 'purchase' ? 'upstream' : 'downstream',
      addedDate: c.effectiveDate ?? todayDateString(),
      description: c.title,
      folioCode: c.code,
      customerGroupId: c.customerGroupId,
    })),
    warehouses: catalog.locations.map((l) => ({
      id: l.id,
      customerId: l.entityIds[0] ?? '',
      destinationName: l.region || l.name,
      warehouseName: l.name,
      receiverName: l.receiverName,
      receiverPhone: l.receiverPhone,
      receiverAddress: l.receiverAddress,
    })),
  }

  const normalizedPresets: SigningPresetRecord[] = signingPresets.map((p) => ({
    id: p.id,
    kind: p.kind,
    stampType: p.stampType as SigningPresetRecord['stampType'],
    name: p.name,
    imageData: p.imageData || `/trada/pacta/api/signing-assets/${encodeURIComponent(p.id)}/image`,
    userId: p.userId,
    serviceCompanyId: p.serviceCompanyId,
    isDefault: p.isDefault,
    documentSides: p.documentSides,
  }))

  const mySig =
    normalizedPresets.find((p) => p.kind === 'signature' && p.userId === actor.authUserId && p.isDefault) ??
    normalizedPresets.find((p) => p.kind === 'signature' && p.userId === actor.authUserId) ??
    (personalSignatures[0]
      ? {
          id: personalSignatures[0].id,
          kind: 'signature' as const,
          name: personalSignatures[0].name,
          imageData: personalSignatures[0].imageUrl,
          userId: actor.authUserId,
          isDefault: personalSignatures[0].isDefault,
        }
      : undefined)

  return {
    authUserId: actor.authUserId,
    currentUser: {
      id: actor.authUserId,
      username: actor.username,
      name: actor.displayName,
      signatureImage: mySig?.imageData,
    },
    masterData,
    documentDefaults: {
      operatorName: actor.displayName,
      operatorPhone: bootstrap.preferences?.phone || actor.phone || '',
    },
    signingPresets: normalizedPresets,
  }
}

export function formatContractRemaining(
  contract: PactaContractSummary,
  productId: string,
): string {
  const prod =
    (productId ? contract.productProgress.find((p) => p.productId === productId) : null) ??
    contract.productProgress[0]
  if (!prod) return '未绑产品'
  if (prod.isFrameworkUnlimited || prod.remainingAvailableQty == null) return '不限量'
  const unit = prod.agreedUnit || prod.packageUnit || '箱'
  return `余 ${formatBoxQty(prod.remainingAvailableQty, unit)}`
}

export function resolveUniqueCommonProductId(
  purchaseContract: PactaContractSummary | null,
  saleContract: PactaContractSummary | null,
): string | null {
  if (purchaseContract && saleContract) {
    const saleProdIds = new Set(saleContract.productProgress.map((p) => p.productId).filter(Boolean))
    const common = purchaseContract.productProgress
      .map((p) => p.productId)
      .filter((id, idx, arr) => Boolean(id) && saleProdIds.has(id) && arr.indexOf(id) === idx)
    return common.length === 1 ? common[0]! : null
  }
  const single = purchaseContract ?? saleContract
  if (!single) return null
  const uniqueIds = [...new Set(single.productProgress.map((p) => p.productId).filter(Boolean))]
  return uniqueIds.length === 1 ? uniqueIds[0]! : null
}

export function resolveDefaultShipFromWarehouse(
  bootstrap: PactaBootstrapResponse,
  purchaseContract: PactaContractSummary | null,
) {
  const candidates = bootstrap.catalog.shipFromWarehouses
  if (candidates.length === 0) return null
  const supplierId = purchaseContract?.counterpartyEntityIds[0] ?? ''
  if (supplierId) {
    const bySupplier = candidates.filter((w) => w.entityIds.includes(supplierId))
    if (bySupplier.length === 1) return bySupplier[0]!
  }
  const favorites = new Set(bootstrap.preferences?.favoriteWarehouseIds ?? [])
  const favMatch = candidates.find((w) => favorites.has(w.id))
  if (favMatch) return favMatch
  return candidates.length === 1 ? candidates[0]! : null
}

export function resolveDefaultReceivingWarehouse(
  bootstrap: PactaBootstrapResponse,
  customerId: string,
) {
  const candidates = bootstrap.catalog.receivingWarehouses
  if (candidates.length === 0) return null
  const matched = customerId
    ? candidates.filter((w) => w.entityIds.includes(customerId))
    : []
  const pool = matched.length > 0 ? matched : candidates
  const favorites = new Set(bootstrap.preferences?.favoriteWarehouseIds ?? [])
  const favMatch = pool.find((w) => favorites.has(w.id))
  if (favMatch) return favMatch
  return pool.length === 1 ? pool[0]! : null
}

function resolveCompactEntityName(
  entityId: string | undefined,
  fallbackName: string | undefined,
  entityById: Map<string, { id: string; name: string; shortName?: string }>,
): string {
  const entity = entityId ? entityById.get(entityId) : undefined
  return (entity?.shortName || entity?.name || fallbackName || '').trim()
}

export function applyContractLockedFields(
  draft: DraftFormValues,
  input: {
    purchaseContract: PactaContractSummary | null
    saleContract: PactaContractSummary | null
    isSaleUnbound?: boolean
    catalog: PactaCatalog
  },
): DraftFormValues {
  const { purchaseContract, saleContract, isSaleUnbound = false, catalog } = input
  const effectiveSale = isSaleUnbound ? null : saleContract

  const upstreamEntityId = purchaseContract?.counterpartyEntityIds[0] ?? ''
  const upstreamEntity = upstreamEntityId
    ? catalog.entities.find((e) => e.id === upstreamEntityId)
    : null
  const upstreamCompanyName = purchaseContract
    ? upstreamEntity?.name || purchaseContract.counterpartyEntityNames[0] || ''
    : ''
  const pickupServiceCompanyId = purchaseContract?.ownEntityIds[0] || ''
  const upstreamContractNumber = purchaseContract
    ? resolvePrintableContractRef(purchaseContract.title, purchaseContract.code)
    : ''

  const deliveryServiceCompanyId = isSaleUnbound
    ? pickupServiceCompanyId
    : effectiveSale?.ownEntityIds[0] || ''
  const customerId = isSaleUnbound ? '' : effectiveSale?.counterpartyEntityIds[0] || ''
  const downstreamContractNumber = effectiveSale
    ? resolvePrintableContractRef(effectiveSale.title, effectiveSale.code)
    : ''
  const serviceCompanyId =
    pickupServiceCompanyId && deliveryServiceCompanyId ? deliveryServiceCompanyId : ''

  return {
    ...draft,
    serviceCompanyId,
    pickupServiceCompanyId,
    deliveryServiceCompanyId,
    upstreamCompanyName,
    customerId,
    upstreamContractNumber,
    downstreamContractNumber,
  }
}

export function sortAndFormatPactaContractOptions(
  candidates: PactaContractSummary[],
  oppositeAnchor: PactaContractSummary | null,
  selectedProductId: string,
  entities: ReadonlyArray<{ id: string; name: string; shortName?: string }> = [],
): Array<{ value: string; label: string; isSameDeal: boolean; group?: string }> {
  const anchorDealId = oppositeAnchor?.dealId ?? null
  const anchorGroupId = oppositeAnchor?.customerGroupId ?? null
  const entityById = new Map(entities.map((e) => [e.id, e]))

  return [...candidates]
    .sort((a, b) => {
      const aSameDeal = Boolean(anchorDealId && a.dealId === anchorDealId)
      const bSameDeal = Boolean(anchorDealId && b.dealId === anchorDealId)
      if (aSameDeal !== bSameDeal) return aSameDeal ? -1 : 1

      const aMatchesProd = Boolean(
        selectedProductId && a.productProgress.some((p) => p.productId === selectedProductId),
      )
      const bMatchesProd = Boolean(
        selectedProductId && b.productProgress.some((p) => p.productId === selectedProductId),
      )
      if (aMatchesProd !== bMatchesProd) return aMatchesProd ? -1 : 1

      const aSameGroup = Boolean(anchorGroupId && a.customerGroupId === anchorGroupId)
      const bSameGroup = Boolean(anchorGroupId && b.customerGroupId === anchorGroupId)
      if (aSameGroup !== bSameGroup) return aSameGroup ? -1 : 1

      return (a.title || a.code).localeCompare(b.title || b.code)
    })
    .map((c) => {
      const isSameDeal = Boolean(anchorDealId && c.dealId === anchorDealId)
      const contractRef = (c.title || c.code || '').trim()
      const ownLabel = resolveCompactEntityName(c.ownEntityIds[0], c.ownEntityNames[0], entityById)
      const partyLabel = resolveCompactEntityName(
        c.counterpartyEntityIds[0],
        c.counterpartyEntityNames[0],
        entityById,
      )
      const parts: string[] = []
      if (contractRef) parts.push(contractRef)
      if (ownLabel && !parts.includes(ownLabel)) parts.push(ownLabel)
      if (partyLabel && !parts.includes(partyLabel)) parts.push(partyLabel)
      const label = parts.join(' · ')
      return {
        value: c.contractId,
        label,
        isSameDeal,
        ...(anchorDealId
          ? { group: isSameDeal ? '同业务归组合同' : '其他可执行合同' }
          : {}),
      }
    })
}

export function resolveInitialContractPair(
  launch: OrderEntryLaunch,
  contracts: PactaContractSummary[],
): {
  purchaseContract: PactaContractSummary | null
  saleContract: PactaContractSummary | null
  productId: string
  autoPairedOpposite: boolean
} {
  const activePurchaseContracts = contracts.filter((c) => c.contractKind === 'purchase' && c.status === 'active')
  const activeSaleContracts = contracts.filter((c) => c.contractKind === 'sale' && c.status === 'active')

  let purchaseContract = launch.purchaseContractId
    ? activePurchaseContracts.find((c) => c.contractId === launch.purchaseContractId) ?? null
    : null
  let saleContract = launch.saleContractId
    ? activeSaleContracts.find((c) => c.contractId === launch.saleContractId) ?? null
    : null
  let autoPairedOpposite = false

  // User confirmed rule: when launching from one side, if the contract's deal has
  // EXACTLY 1 active counterpart contract on the other side, auto-fill both sides.
  if (launch.mode === 'from_purchase' && purchaseContract && !saleContract && purchaseContract.dealId) {
    const sameDealSales = activeSaleContracts.filter((c) => c.dealId === purchaseContract!.dealId)
    if (sameDealSales.length === 1) {
      saleContract = sameDealSales[0]!
      autoPairedOpposite = true
    }
  } else if (launch.mode === 'from_sale' && saleContract && !purchaseContract && saleContract.dealId) {
    const sameDealPurchases = activePurchaseContracts.filter((c) => c.dealId === saleContract!.dealId)
    if (sameDealPurchases.length === 1) {
      purchaseContract = sameDealPurchases[0]!
      autoPairedOpposite = true
    }
  }

  let productId = launch.productId ?? ''
  if (!productId) {
    if (purchaseContract && saleContract) {
      const saleProdIds = new Set(saleContract.productProgress.map((p) => p.productId).filter(Boolean))
      const common = purchaseContract.productProgress.find((p) => p.productId && saleProdIds.has(p.productId))
      productId =
        common?.productId ??
        saleContract.productProgress[0]?.productId ??
        purchaseContract.productProgress[0]?.productId ??
        ''
    } else if (saleContract) {
      productId = saleContract.productProgress[0]?.productId ?? ''
    } else if (purchaseContract) {
      productId = purchaseContract.productProgress[0]?.productId ?? ''
    }
  }

  return { purchaseContract, saleContract, productId, autoPairedOpposite }
}

export function buildPrefilledDraftFromContracts(input: {
  docBootstrap: DocumentBootstrapLike
  bootstrap: PactaBootstrapResponse
  purchaseContract: PactaContractSummary | null
  saleContract: PactaContractSummary | null
  productId: string
  isSaleUnbound?: boolean
}): DraftFormValues {
  const { docBootstrap, bootstrap, purchaseContract, saleContract, productId, isSaleUnbound = false } = input
  const blank = createBlankDraftValues(docBootstrap)
  const effectiveSale = isSaleUnbound ? null : saleContract
  const customerId = effectiveSale?.counterpartyEntityIds[0] ?? ''

  const defaultShipFrom = purchaseContract ? resolveDefaultShipFromWarehouse(bootstrap, purchaseContract) : null
  const defaultReceiving = customerId ? resolveDefaultReceivingWarehouse(bootstrap, customerId) : null

  const lineItems = blank.lineItems.map((item, idx) =>
    idx === 0
      ? {
          ...item,
          vehicleKey: 'vehicle-1',
          productId: productId || '',
          ...(defaultReceiving
            ? {
                receiverWarehouseId: defaultReceiving.id,
                receiverWarehouseName: defaultReceiving.name,
                destinationName: defaultReceiving.region || defaultReceiving.name,
                receiverName: defaultReceiving.receiverName || '',
                receiverPhone: defaultReceiving.receiverPhone || '',
                receiverAddress: defaultReceiving.receiverAddress || '',
              }
            : {}),
        }
      : item,
  )

  const withLockedHeaders = applyContractLockedFields(
    {
      ...blank,
      productId: productId || '',
      ...(defaultShipFrom
        ? {
            pickupWarehouseName: defaultShipFrom.name,
            originName: defaultShipFrom.region || defaultShipFrom.name,
          }
        : {}),
      ...(defaultReceiving
        ? {
            receiverWarehouseId: defaultReceiving.id,
            receiverWarehouseName: defaultReceiving.name,
            destinationName: defaultReceiving.region || defaultReceiving.name,
            receiverName: defaultReceiving.receiverName || '',
            receiverPhone: defaultReceiving.receiverPhone || '',
            receiverAddress: defaultReceiving.receiverAddress || '',
          }
        : {}),
      lineItems,
    },
    {
      purchaseContract,
      saleContract,
      isSaleUnbound,
      catalog: bootstrap.catalog,
    },
  )

  return syncDraftFromLineItems(withLockedHeaders, docBootstrap)
}

export function hydrateDraftFromBatch(input: {
  batch: PactaDispatchBatch
  extraBatches?: PactaDispatchBatch[]
  docBootstrap: DocumentBootstrapLike
  catalog: PactaCatalog
  contracts: PactaContractSummary[]
}): {
  draft: DraftFormValues
  purchaseContractId: string
  saleContractId: string
  recognitionMode: 'single' | 'multi'
  isMultiLineMode: boolean
  businessType: PactaBusinessType
} {
  const { batch, extraBatches = [], docBootstrap, catalog, contracts } = input
  const blank = createBlankDraftValues(docBootstrap)
  const combinedLines = [...batch.lines, ...extraBatches.flatMap((b) => b.lines)]

  // Find primary purchase & sale contract IDs from allocations or raw contract numbers
  let purchaseContractId = ''
  let saleContractId = ''
  for (const line of combinedLines) {
    for (const alloc of line.allocations) {
      if (alloc.contractDirection === 'purchase' && !purchaseContractId && alloc.folioContractId) {
        purchaseContractId = alloc.folioContractId
      }
      if (alloc.contractDirection === 'sale' && !saleContractId && alloc.folioContractId) {
        saleContractId = alloc.folioContractId
      }
    }
  }
  if (!purchaseContractId && batch.rawUpstreamContractNumber) {
    const rawUp = batch.rawUpstreamContractNumber
    const matched = contracts.find(
      (c) =>
        c.contractKind === 'purchase' &&
        (c.code === rawUp || c.title === rawUp || titleContainsContractToken(c.title, rawUp)),
    )
    if (matched) purchaseContractId = matched.contractId
  }
  if (!saleContractId && batch.rawDownstreamContractNumber) {
    const rawDown = batch.rawDownstreamContractNumber
    const matched = contracts.find(
      (c) =>
        c.contractKind === 'sale' &&
        (c.code === rawDown || c.title === rawDown || titleContainsContractToken(c.title, rawDown)),
    )
    if (matched) saleContractId = matched.contractId
  }

  const purchaseContract = contracts.find((c) => c.contractId === purchaseContractId) ?? null
  const saleContract = contracts.find((c) => c.contractId === saleContractId) ?? null

  const shipFromLoc = batch.shipFromWarehouseId
    ? catalog.locations.find((l) => l.id === batch.shipFromWarehouseId)
    : null
  const shipToLoc = batch.shipToLocationId
    ? catalog.locations.find((l) => l.id === batch.shipToLocationId)
    : null
  const upstreamEntity = batch.upstreamEntityId
    ? catalog.entities.find((e) => e.id === batch.upstreamEntityId)
    : null

  const pickupWarehouseName = shipFromLoc?.name || batch.shipFromWarehouseRaw || batch.shipFromWarehouseName || ''
  const originName = shipFromLoc?.region || pickupWarehouseName
  const receiverWarehouseName = shipToLoc?.name || batch.shipToWarehouseRaw || batch.shipToLocationName || ''
  const destinationName = batch.destinationCity || shipToLoc?.region || ''

  const vehicleById = new Map(batch.vehicles.map((v, idx) => [v.id, { v, key: v.vehicleKey || `vehicle-${idx + 1}` }]))
  const distinctVehicleKeys = new Set<string>()

  const populatedLines: DraftLineItem[] = combinedLines.slice(0, DOCUMENT_DETAIL_LINE_COUNT).map((line) => {
    const vEntry = line.vehicleGroupId ? vehicleById.get(line.vehicleGroupId) : undefined
    const vKey = vEntry?.key || 'vehicle-1'
    distinctVehicleKeys.add(vKey)
    const qty = line.pickupBoxQty ?? line.orderedBoxQty
    const tons = formatTons(qty, line.unitWeightKg)
    return {
      ...createEmptyLineItem(),
      vehicleKey: vKey,
      productId: line.productId,
      receiverWarehouseId: batch.shipToLocationId || undefined,
      destinationName,
      receiverWarehouseName,
      receiverName: batch.receiverName || '',
      receiverPhone: batch.receiverPhone || '',
      receiverAddress: batch.receiverAddress || '',
      customerReceivingTime: batch.customerReceivingTime || '',
      vehicleNumber: vEntry?.v.vehicleNumber || line.vehicleNumber || '',
      vehicleType: vEntry?.v.vehicleType || '',
      driverName: vEntry?.v.driverName || '',
      driverPhone: vEntry?.v.driverPhone || '',
      driverIdCard: vEntry?.v.driverIdCard || '',
      pickupTonnage: tons,
      deliveryTonnage: tons,
      pickupQuantity: String(qty),
      deliveryQuantity: String(qty),
      shipmentQuantity: String(qty),
      batch: line.batchText || '',
      pickupNotes: line.pickupNotes || '',
      deliveryNotes: line.deliveryNotes || '',
    }
  })

  const paddedLineItems: DraftLineItem[] = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, (_, idx) => {
    return populatedLines[idx] ?? createEmptyLineItem()
  })

  const first = paddedLineItems[0]
  const isSaleUnbound = batch.businessType === 'stockpile' || batch.businessType === 'transfer'
  const pickupServiceCompanyId =
    purchaseContract?.ownEntityIds[0] || batch.pickupServiceEntityId || batch.deliveryServiceEntityId || ''
  const deliveryServiceCompanyId = isSaleUnbound
    ? pickupServiceCompanyId
    : saleContract?.ownEntityIds[0] || batch.deliveryServiceEntityId || batch.pickupServiceEntityId || ''
  const purchaseUpstreamEntityId = purchaseContract?.counterpartyEntityIds[0] ?? ''
  const purchaseUpstreamEntity = purchaseUpstreamEntityId
    ? catalog.entities.find((e) => e.id === purchaseUpstreamEntityId)
    : null
  const upstreamContractNumber =
    (purchaseContract ? resolvePrintableContractRef(purchaseContract.title, purchaseContract.code) : '') ||
    batch.rawUpstreamContractNumber ||
    ''
  const downstreamContractNumber = isSaleUnbound
    ? ''
    : (saleContract ? resolvePrintableContractRef(saleContract.title, saleContract.code) : '') ||
      batch.rawDownstreamContractNumber ||
      ''

  const draft = syncDraftFromLineItems(
    {
      ...blank,
      dispatchSessionId: batch.id,
      serviceCompanyId: pickupServiceCompanyId && deliveryServiceCompanyId ? deliveryServiceCompanyId : '',
      pickupServiceCompanyId,
      deliveryServiceCompanyId,
      customerId: isSaleUnbound
        ? ''
        : saleContract?.counterpartyEntityIds[0] || batch.customerEntityId || '',
      productId: first?.productId || '',
      upstreamCompanyName:
        purchaseUpstreamEntity?.name ||
        purchaseContract?.counterpartyEntityNames[0] ||
        upstreamEntity?.name ||
        batch.upstreamEntityName ||
        '',
      pickupWarehouseName,
      originName,
      destinationName,
      receiverWarehouseId: batch.shipToLocationId || undefined,
      receiverWarehouseName,
      receiverName: batch.receiverName || '',
      receiverPhone: batch.receiverPhone || '',
      receiverAddress: batch.receiverAddress || '',
      customerReceivingTime: batch.customerReceivingTime || '',
      fillDate: batch.fillDate || todayDateString(),
      pickupDate: batch.pickupDate || '',
      shippingDate: batch.shippingDate || '',
      arrivalDate: batch.arrivalDate || '',
      upstreamContractNumber,
      downstreamContractNumber,
      lineItems: paddedLineItems,
    },
    docBootstrap,
  )

  const recognitionMode: 'single' | 'multi' = distinctVehicleKeys.size > 1 ? 'multi' : 'single'
  const isMultiLineMode = populatedLines.length > 1 && distinctVehicleKeys.size === 1

  return {
    draft,
    purchaseContractId,
    saleContractId,
    recognitionMode,
    isMultiLineMode,
    businessType: batch.businessType ?? 'normal_trade',
  }
}

export function parsePositiveBoxQtyFromText(
  text: string | null | undefined,
  unitWeightKg?: number | null,
): number | null {
  const trimmed = text?.trim()
  if (!trimmed) return null
  const numMatch = /(\d+(?:\.\d+)?)/.exec(trimmed)
  if (!numMatch) return null
  const numeric = Number(numMatch[1])
  if (!Number.isFinite(numeric) || numeric <= 0) return null
  if (/(?:吨|t|kg)/i.test(trimmed) && !/(?:箱|件|袋|桶|包|瓶|罐)/.test(trimmed)) {
    if (/(?:kg)/i.test(trimmed) && unitWeightKg && unitWeightKg > 0) {
      const boxes = Math.round(numeric / unitWeightKg)
      return boxes > 0 ? boxes : null
    }
    if (unitWeightKg && unitWeightKg > 0) {
      const boxes = Math.round((numeric * 1000) / unitWeightKg)
      return boxes > 0 ? boxes : null
    }
    return null
  }
  const boxes = Math.round(numeric)
  return boxes > 0 ? boxes : null
}

function buildSideAllocationsForLine(
  direction: 'purchase' | 'sale',
  contract: PactaContractSummary,
  lineQty: number,
  splitPreview: CrossContractSplitPreview | null,
  useSplitPreview: boolean,
): Array<Record<string, unknown>> {
  if (useSplitPreview && splitPreview && splitPreview.needsSplit && splitPreview.allocations.length > 0) {
    return splitPreview.allocations
      .filter((part) => Boolean(part.folioContractId))
      .map((part) => ({
        contractDirection: direction,
        folioContractId: part.folioContractId,
        allocatedOrderedBoxQty: part.allocatedBoxQty,
        allocationMode: part.allocationMode,
        splitSequence: part.splitSequence,
        allocationStatus: part.allocationStatus,
      }))
  }
  return [
    {
      contractDirection: direction,
      folioContractId: contract.contractId,
      allocatedOrderedBoxQty: lineQty,
      allocationMode: 'single',
      splitSequence: 0,
      allocationStatus: 'confirmed',
    },
  ]
}

export function extractActiveDraftLines(
  draft: DraftFormValues,
  catalog: PactaCatalog,
): Array<{
  lineIndex: number
  vehicleKey: string
  item: DraftLineItem
  productId: string
  packageUnit: string
  unitWeightKg: number | null
  orderedBoxQty: number
  pickupBoxQty: number
}> {
  const result: Array<{
    lineIndex: number
    vehicleKey: string
    item: DraftLineItem
    productId: string
    packageUnit: string
    unitWeightKg: number | null
    orderedBoxQty: number
    pickupBoxQty: number
  }> = []

  draft.lineItems.forEach((item, lineIndex) => {
    const productId = item.productId || (lineIndex === 0 ? draft.productId : '')
    if (!productId) return
    const prod = catalog.products.find((p) => p.id === productId)
    const unitWeightKg = prod?.unitWeightKg ?? null
    const orderedBoxQty =
      parsePositiveBoxQtyFromText(item.deliveryQuantity || (lineIndex === 0 ? draft.deliveryQuantity : ''), unitWeightKg) ??
      parsePositiveBoxQtyFromText(item.pickupQuantity || (lineIndex === 0 ? draft.pickupQuantity : ''), unitWeightKg) ??
      parsePositiveBoxQtyFromText(item.shipmentQuantity || (lineIndex === 0 ? draft.shipmentQuantity : ''), unitWeightKg) ??
      parsePositiveBoxQtyFromText(item.deliveryTonnage || (lineIndex === 0 ? draft.deliveryTonnage : ''), unitWeightKg) ??
      parsePositiveBoxQtyFromText(item.pickupTonnage || (lineIndex === 0 ? draft.pickupTonnage : ''), unitWeightKg)

    if (!orderedBoxQty || orderedBoxQty <= 0) return
    const pickupBoxQty =
      parsePositiveBoxQtyFromText(item.pickupQuantity || (lineIndex === 0 ? draft.pickupQuantity : ''), unitWeightKg) ??
      orderedBoxQty

    result.push({
      lineIndex,
      vehicleKey: item.vehicleKey?.trim() || 'vehicle-1',
      item,
      productId,
      packageUnit: prod?.packageUnit || '箱',
      unitWeightKg,
      orderedBoxQty,
      pickupBoxQty,
    })
  })

  return result
}

export function buildPactaOrderPayloadFromDraft(input: {
  draft: DraftFormValues
  catalog: PactaCatalog
  purchaseContract: PactaContractSummary | null
  saleContract: PactaContractSummary | null
  purchaseSplitPreview: CrossContractSplitPreview | null
  saleSplitPreview: CrossContractSplitPreview | null
  includeVehicles: boolean
  mergeBatchIds?: string[]
  businessType?: PactaBusinessType
}): { payload: Record<string, unknown> | null; error: string | null } {
  const {
    draft,
    catalog,
    purchaseContract,
    saleContract,
    purchaseSplitPreview,
    saleSplitPreview,
    includeVehicles,
    mergeBatchIds,
    businessType = 'normal_trade',
  } = input

  const activeLines = extractActiveDraftLines(draft, catalog)
  if (activeLines.length === 0) {
    return { payload: null, error: '请至少选择产品并填写正整数件数/箱数' }
  }
  if (!purchaseContract) {
    return { payload: null, error: '请先选择上游采购合同' }
  }
  if (businessType === 'normal_trade' && !saleContract) {
    return { payload: null, error: '请先选择下游销售合同' }
  }

  const shipFromName = draft.pickupWarehouseName.trim()
  const matchedShipFrom = shipFromName
    ? catalog.shipFromWarehouses.find((w) => w.name === shipFromName) ??
      catalog.locations.find((l) => l.name === shipFromName) ??
      null
    : null
  const matchedShipTo = draft.receiverWarehouseId
    ? catalog.locations.find((l) => l.id === draft.receiverWarehouseId) ?? null
    : draft.receiverWarehouseName.trim()
      ? catalog.locations.find((l) => l.name === draft.receiverWarehouseName.trim()) ?? null
      : null

  const lockedCustomerId = saleContract?.counterpartyEntityIds[0] || draft.customerId
  const customerEntity = lockedCustomerId
    ? catalog.customers.find((c) => c.id === lockedCustomerId) ??
      catalog.entities.find((e) => e.id === lockedCustomerId) ??
      null
    : null
  const lockedUpstreamId = purchaseContract.counterpartyEntityIds[0] ?? ''
  const upstreamEntity = lockedUpstreamId
    ? catalog.upstreamCompanies.find((u) => u.id === lockedUpstreamId) ??
      catalog.entities.find((e) => e.id === lockedUpstreamId) ??
      null
    : draft.upstreamCompanyName.trim()
      ? catalog.upstreamCompanies.find((u) => u.name === draft.upstreamCompanyName.trim()) ??
        catalog.entities.find((e) => e.name === draft.upstreamCompanyName.trim()) ??
        null
      : null

  const useSingleLineSplit = activeLines.length === 1
  const lines = activeLines.map((line) => {
    const allocations: Array<Record<string, unknown>> = []
    if (purchaseContract) {
      allocations.push(
        ...buildSideAllocationsForLine(
          'purchase',
          purchaseContract,
          line.orderedBoxQty,
          purchaseSplitPreview,
          useSingleLineSplit,
        ),
      )
    }
    if (saleContract) {
      allocations.push(
        ...buildSideAllocationsForLine(
          'sale',
          saleContract,
          line.orderedBoxQty,
          saleSplitPreview,
          useSingleLineSplit,
        ),
      )
    }
    return {
      productId: line.productId,
      packageUnit: line.packageUnit,
      unitWeightKg: line.unitWeightKg,
      orderedBoxQty: line.orderedBoxQty,
      batchText: line.item.batch?.trim() || null,
      pickupNotes: line.item.pickupNotes?.trim() || null,
      deliveryNotes: line.item.deliveryNotes?.trim() || null,
      allocations,
    }
  })

  if (useSingleLineSplit && purchaseSplitPreview && purchaseSplitPreview.overflowPendingBoxQty > 0) {
    return {
      payload: null,
      error: `上游采购合同余量不足（超出 ${purchaseSplitPreview.overflowPendingBoxQty} 箱），请先补充或续签采购合同，或调减发运数量`,
    }
  }
  const attributionStatus = 'matched'
  const attributionReason = null

  const customerGroupId =
    saleContract?.customerGroupId ??
    purchaseContract?.customerGroupId ??
    customerEntity?.groupIds[0] ??
    null

  const payload: Record<string, unknown> = {
    businessType,
    attributionStatus,
    attributionReason,
    customerGroupId,
    customerEntityId: saleContract ? (saleContract.counterpartyEntityIds[0] ?? customerEntity?.id ?? null) : null,
    receivingCompanyName: saleContract ? (customerEntity?.name ?? saleContract.counterpartyEntityNames[0] ?? null) : null,
    upstreamEntityId: purchaseContract.counterpartyEntityIds[0] ?? upstreamEntity?.id ?? null,
    pickupServiceEntityId:
      purchaseContract.ownEntityIds[0] || draft.pickupServiceCompanyId || draft.serviceCompanyId || null,
    deliveryServiceEntityId: saleContract
      ? saleContract.ownEntityIds[0] || draft.deliveryServiceCompanyId || draft.serviceCompanyId || null
      : purchaseContract.ownEntityIds[0] || draft.deliveryServiceCompanyId || draft.serviceCompanyId || null,
    shipFromWarehouseId: matchedShipFrom?.id ?? null,
    shipFromWarehouseKind: matchedShipFrom?.locationKind ?? 'external_other',
    shipFromWarehouseRaw: shipFromName || null,
    shipToLocationId: matchedShipTo?.id ?? null,
    shipToWarehouseRaw: draft.receiverWarehouseName.trim() || null,
    destinationCity: draft.destinationName.trim() || matchedShipTo?.region || null,
    receiverName: draft.receiverName.trim() || null,
    receiverPhone: draft.receiverPhone.trim() || null,
    receiverAddress: draft.receiverAddress.trim() || null,
    customerReceivingTime: draft.customerReceivingTime.trim() || null,
    orderDate: draft.fillDate || todayDateString(),
    fillDate: draft.fillDate || todayDateString(),
    pickupDate: draft.pickupDate || null,
    shippingDate: draft.shippingDate || null,
    arrivalDate: draft.arrivalDate || null,
    rawUpstreamContractNumber: draft.upstreamContractNumber.trim() || null,
    rawDownstreamContractNumber: draft.downstreamContractNumber.trim() || null,
    notes: draft.pickupNotes.trim() || draft.deliveryNotes.trim() || null,
    lines,
    ...(mergeBatchIds && mergeBatchIds.length > 0 ? { mergeBatchIds } : {}),
  }

  if (includeVehicles) {
    const vehicleMap = new Map<
      string,
      {
        vehicleKey: string
        vehicleNumber: string | null
        vehicleType: string | null
        driverName: string | null
        driverPhone: string | null
        driverIdCard: string | null
        lineIndexes: number[]
      }
    >()
    activeLines.forEach((line, idx) => {
      const existing = vehicleMap.get(line.vehicleKey)
      if (existing) {
        existing.lineIndexes.push(idx)
      } else {
        vehicleMap.set(line.vehicleKey, {
          vehicleKey: line.vehicleKey,
          vehicleNumber: line.item.vehicleNumber?.trim() || draft.vehicleNumber?.trim() || null,
          vehicleType: line.item.vehicleType?.trim() || draft.vehicleType?.trim() || null,
          driverName: line.item.driverName?.trim() || draft.driverName?.trim() || null,
          driverPhone: line.item.driverPhone?.trim() || draft.driverPhone?.trim() || null,
          driverIdCard: line.item.driverIdCard?.trim() || draft.driverIdCard?.trim() || null,
          lineIndexes: [idx],
        })
      }
    })

    payload.quickDispatch = {
      fillDate: draft.fillDate || todayDateString(),
      pickupDate: draft.pickupDate || todayDateString(),
      shippingDate: draft.shippingDate || draft.pickupDate || todayDateString(),
      arrivalDate: draft.arrivalDate || null,
      shipFromWarehouseId: matchedShipFrom?.id ?? null,
      shipFromWarehouseKind: matchedShipFrom?.locationKind ?? 'external_other',
      shipFromWarehouseRaw: shipFromName || null,
      shipToLocationId: matchedShipTo?.id ?? null,
      shipToWarehouseRaw: draft.receiverWarehouseName.trim() || null,
      destinationCity: draft.destinationName.trim() || matchedShipTo?.region || null,
      receiverName: draft.receiverName.trim() || null,
      receiverPhone: draft.receiverPhone.trim() || null,
      receiverAddress: draft.receiverAddress.trim() || null,
      customerReceivingTime: draft.customerReceivingTime.trim() || null,
      vehicles: [...vehicleMap.values()].map((v) => ({
        vehicleKey: v.vehicleKey,
        vehicleNumber: v.vehicleNumber,
        vehicleType: v.vehicleType,
        driverName: v.driverName,
        driverPhone: v.driverPhone,
        driverIdCard: v.driverIdCard,
        lineUpdates: [],
        lineIndexes: v.lineIndexes,
      })),
    }
  }

  return { payload, error: null }
}
