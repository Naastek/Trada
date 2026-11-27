import { useEffect, useMemo, useState } from 'react'
import { Lock, Unlock } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, NumericField, SelectField, TextAreaField } from '@trada/ui/form'
import { InlineStatus, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { api, ApiError, toast } from '../api'
import { formatTons, todayDateString } from '../draftBuilder'
import type {
  CrossContractSplitPreview,
  PactaBusinessType,
  PactaCatalog,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaUserProfile,
} from '../types'

export interface OrderEntryLaunch {
  mode: 'direct' | 'from_purchase' | 'from_sale'
  purchaseContractId?: string
  saleContractId?: string
  productId?: string
  primaryAction?: 'dispatch' | 'order'
}

const BUSINESS_TYPE_OPTIONS: Array<{ value: PactaBusinessType; label: string }> = [
  { value: 'normal_trade', label: '普通采销' },
  { value: 'stockpile', label: '囤货' },
  { value: 'transfer', label: '调货' },
  { value: 'sample', label: '样品' },
]

function formatContractRemaining(
  contract: PactaContractSummary,
  productId: string,
): string {
  const prod =
    (productId ? contract.productProgress.find((p) => p.productId === productId) : null) ??
    contract.productProgress[0]
  if (!prod) return '未绑产品'
  if (prod.isFrameworkUnlimited || prod.remainingAvailableQty == null) return '不限量'
  const unit = prod.agreedUnit || prod.packageUnit || '箱'
  return `余 ${prod.remainingAvailableQty.toLocaleString('zh-CN')} ${unit}`
}

function sortAndFormatContractOptions(
  candidates: PactaContractSummary[],
  oppositeAnchor: PactaContractSummary | null,
  selectedProductId: string,
): Array<{ value: string; label: string; isSameDeal: boolean }> {
  const anchorDealId = oppositeAnchor?.dealId ?? null
  const anchorGroupId = oppositeAnchor?.customerGroupId ?? null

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

      return (a.originalContractNumber || a.code).localeCompare(b.originalContractNumber || b.code)
    })
    .map((c) => {
      const isSameDeal = Boolean(anchorDealId && c.dealId === anchorDealId)
      const prefix = isSameDeal ? `★ 同归组 · ` : ''
      const numberLabel = c.originalContractNumber || c.code
      const party = c.counterpartyEntityNames[0] || c.title
      const rem = formatContractRemaining(c, selectedProductId)
      return {
        value: c.contractId,
        label: `${prefix}${numberLabel} · ${party}（${rem}）`,
        isSameDeal,
      }
    })
}

function buildSideAllocations(
  direction: 'purchase' | 'sale',
  contract: PactaContractSummary,
  qty: number,
  splitPreview: CrossContractSplitPreview | null,
): Array<Record<string, unknown>> {
  if (splitPreview && splitPreview.needsSplit && splitPreview.allocations.length > 0) {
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
      allocatedOrderedBoxQty: qty,
      allocationMode: 'single',
      splitSequence: 0,
      allocationStatus: 'confirmed',
    },
  ]
}

function resolveContractNumbers(
  contract: PactaContractSummary | null,
  splitPreview: CrossContractSplitPreview | null,
): string | null {
  if (!contract) return null
  if (splitPreview && splitPreview.needsSplit && splitPreview.allocations.length > 0) {
    const joined = splitPreview.allocations
      .map((a) => a.originalContractNumber || a.contractCode)
      .filter(Boolean)
      .join(' / ')
    if (joined) return joined
  }
  return contract.originalContractNumber || contract.code
}

function SplitPreviewBlock({
  sideLabel,
  preview,
}: {
  sideLabel: string
  preview: CrossContractSplitPreview
}) {
  return (
    <div className="pacta-split-preview" role="status">
      <div className="pacta-split-preview__title">
        {sideLabel}尾量不足（可用 {preview.primaryAvailableBoxQty ?? 0} 箱），已自动生成跨合同顺延拆分方案：
      </div>
      <div className="pacta-split-list">
        {preview.allocations.map((alloc) => (
          <div key={`${alloc.folioContractId}-${alloc.splitSequence}`} className="pacta-split-item">
            <span>
              {alloc.splitSequence === 0 ? '① 结清旧合同' : '② 顺延新合同'}：
              <strong>{alloc.originalContractNumber || alloc.contractCode}</strong>
            </span>
            <span>
              {alloc.allocatedBoxQty} 箱{alloc.allocatedTon != null ? `（${alloc.allocatedTon} 吨）` : ''}
            </span>
          </div>
        ))}
        {preview.overflowPendingBoxQty > 0 ? (
          <div className="pacta-split-item pacta-remaining-over">
            <span>无可用续签合同，超出部分将进入「待归属单据」</span>
            <span>{preview.overflowPendingBoxQty} 箱</span>
          </div>
        ) : null}
      </div>
    </div>
  )
}

export function DualContractOrderModal({
  launch,
  catalog,
  preferences,
  onClose,
  onCreated,
}: {
  launch: OrderEntryLaunch | null
  catalog: PactaCatalog
  preferences: PactaUserProfile | null
  onClose: () => void
  onCreated: (result: { dispatchBatchId: string; batchCode: string; jumpToDispatch: boolean }) => void
}) {
  const [contracts, setContracts] = useState<PactaContractSummary[]>([])
  const [loadingContracts, setLoadingContracts] = useState(false)
  const [loadError, setLoadError] = useState('')

  const [purchaseContractId, setPurchaseContractId] = useState('')
  const [saleContractId, setSaleContractId] = useState('')
  const [lockedSide, setLockedSide] = useState<'purchase' | 'sale' | null>(null)
  const [selectedProductId, setSelectedProductId] = useState('')
  const [orderedBoxQty, setOrderedBoxQty] = useState('')
  const [businessType, setBusinessType] = useState<PactaBusinessType>('normal_trade')
  const [receivingCompanyName, setReceivingCompanyName] = useState('')
  const [shipFromWarehouseId, setShipFromWarehouseId] = useState('')
  const [shipToLocationId, setShipToLocationId] = useState('')
  const [destinationCity, setDestinationCity] = useState('')
  const [orderDate, setOrderDate] = useState(todayDateString())
  const [arrivalDate, setArrivalDate] = useState('')
  const [orderNotes, setOrderNotes] = useState('')

  const [purchaseSplitPreview, setPurchaseSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [saleSplitPreview, setSaleSplitPreview] = useState<CrossContractSplitPreview | null>(null)
  const [splitLoading, setSplitLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [submitError, setSubmitError] = useState('')

  useEffect(() => {
    if (!launch) return
    let cancelled = false
    setLoadingContracts(true)
    setLoadError('')
    setSubmitError('')
    setPurchaseSplitPreview(null)
    setSaleSplitPreview(null)
    setOrderedBoxQty('')
    setBusinessType('normal_trade')
    setShipFromWarehouseId(preferences?.favoriteWarehouseIds?.[0] ?? catalog.shipFromWarehouses[0]?.id ?? '')
    setShipToLocationId('')
    setDestinationCity('')
    setOrderDate(todayDateString())
    setArrivalDate('')
    setOrderNotes('')
    setLockedSide(
      launch.mode === 'from_purchase' ? 'purchase' : launch.mode === 'from_sale' ? 'sale' : null,
    )

    void api
      .listContracts({ kind: 'all', status: 'active' })
      .then((res) => {
        if (cancelled) return
        setContracts(res.contracts)

        const initPurchase = launch.purchaseContractId
          ? res.contracts.find((c) => c.contractId === launch.purchaseContractId && c.contractKind === 'purchase') ?? null
          : null
        const initSale = launch.saleContractId
          ? res.contracts.find((c) => c.contractId === launch.saleContractId && c.contractKind === 'sale') ?? null
          : null

        setPurchaseContractId(initPurchase?.contractId ?? '')
        setSaleContractId(initSale?.contractId ?? '')

        // Resolve initial product
        let resolvedProdId = launch.productId ?? ''
        if (!resolvedProdId) {
          if (initPurchase && initSale) {
            const saleProdIds = new Set(initSale.productProgress.map((p) => p.productId).filter(Boolean))
            const common = initPurchase.productProgress.find((p) => p.productId && saleProdIds.has(p.productId))
            resolvedProdId =
              common?.productId ??
              initSale.productProgress[0]?.productId ??
              initPurchase.productProgress[0]?.productId ??
              ''
          } else if (initSale) {
            resolvedProdId = initSale.productProgress[0]?.productId ?? ''
          } else if (initPurchase) {
            resolvedProdId = initPurchase.productProgress[0]?.productId ?? ''
          }
        }
        setSelectedProductId(resolvedProdId)
        setReceivingCompanyName(initSale?.counterpartyEntityNames[0] ?? '')
      })
      .catch((cause) => {
        if (!cancelled) {
          setLoadError(cause instanceof ApiError ? cause.message : '加载有效合同列表失败')
        }
      })
      .finally(() => {
        if (!cancelled) setLoadingContracts(false)
      })

    return () => {
      cancelled = true
    }
  }, [launch, preferences, catalog.shipFromWarehouses])

  const purchaseContracts = useMemo(
    () => contracts.filter((c) => c.contractKind === 'purchase'),
    [contracts],
  )
  const saleContracts = useMemo(
    () => contracts.filter((c) => c.contractKind === 'sale'),
    [contracts],
  )

  const purchaseContract = useMemo(
    () => purchaseContracts.find((c) => c.contractId === purchaseContractId) ?? null,
    [purchaseContracts, purchaseContractId],
  )
  const saleContract = useMemo(
    () => saleContracts.find((c) => c.contractId === saleContractId) ?? null,
    [saleContracts, saleContractId],
  )

  const purchaseOptions = useMemo(
    () => sortAndFormatContractOptions(purchaseContracts, saleContract, selectedProductId),
    [purchaseContracts, saleContract, selectedProductId],
  )
  const saleOptions = useMemo(
    () => sortAndFormatContractOptions(saleContracts, purchaseContract, selectedProductId),
    [saleContracts, purchaseContract, selectedProductId],
  )

  // Same-deal opposite-side recommendations for one-click pairing
  const recommendedSaleContracts = useMemo(() => {
    if (!purchaseContract?.dealId || saleContractId) return []
    return saleContracts.filter(
      (c) =>
        c.dealId === purchaseContract.dealId &&
        (!selectedProductId || c.productProgress.some((p) => p.productId === selectedProductId)),
    )
  }, [purchaseContract, saleContractId, saleContracts, selectedProductId])

  const recommendedPurchaseContracts = useMemo(() => {
    if (!saleContract?.dealId || purchaseContractId) return []
    return purchaseContracts.filter(
      (c) =>
        c.dealId === saleContract.dealId &&
        (!selectedProductId || c.productProgress.some((p) => p.productId === selectedProductId)),
    )
  }, [saleContract, purchaseContractId, purchaseContracts, selectedProductId])

  // Available product choices derived from selected contract(s)
  const productChoices = useMemo(() => {
    const map = new Map<string, PactaContractProductProgress>()
    if (purchaseContract && saleContract) {
      const saleIds = new Set(saleContract.productProgress.map((p) => p.productId).filter(Boolean))
      const common = purchaseContract.productProgress.filter((p) => p.productId && saleIds.has(p.productId))
      const source =
        common.length > 0
          ? common
          : [...saleContract.productProgress, ...purchaseContract.productProgress]
      for (const p of source) {
        if (p.productId && !map.has(p.productId)) map.set(p.productId, p)
      }
      return {
        items: [...map.values()],
        hasOverlapMismatch: common.length === 0 && purchaseContract.productProgress.length > 0 && saleContract.productProgress.length > 0,
      }
    }
    const single = saleContract ?? purchaseContract
    if (single) {
      for (const p of single.productProgress) {
        if (p.productId && !map.has(p.productId)) map.set(p.productId, p)
      }
    }
    return { items: [...map.values()], hasOverlapMismatch: false }
  }, [purchaseContract, saleContract])

  // Keep selectedProductId valid when contracts change
  useEffect(() => {
    if (!launch) return
    if (productChoices.items.length === 0) {
      if (selectedProductId) setSelectedProductId('')
      return
    }
    if (!selectedProductId || !productChoices.items.some((p) => p.productId === selectedProductId)) {
      setSelectedProductId(productChoices.items[0]!.productId)
    }
  }, [launch, productChoices.items, selectedProductId])

  const purchaseProduct = useMemo(
    () => purchaseContract?.productProgress.find((p) => p.productId === selectedProductId) ?? null,
    [purchaseContract, selectedProductId],
  )
  const saleProduct = useMemo(
    () => saleContract?.productProgress.find((p) => p.productId === selectedProductId) ?? null,
    [saleContract, selectedProductId],
  )
  const activeProduct = saleProduct ?? purchaseProduct ?? productChoices.items[0] ?? null

  // Dual-side independent live cross-contract split previews
  useEffect(() => {
    if (!launch || !selectedProductId) {
      setPurchaseSplitPreview(null)
      setSaleSplitPreview(null)
      return
    }
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setPurchaseSplitPreview(null)
      setSaleSplitPreview(null)
      return
    }

    const needPurchaseSplit = Boolean(
      purchaseContract &&
        purchaseProduct &&
        !purchaseProduct.isFrameworkUnlimited &&
        purchaseProduct.remainingAvailableQty != null &&
        purchaseProduct.remainingAvailableQty < qty,
    )
    const needSaleSplit = Boolean(
      saleContract &&
        saleProduct &&
        !saleProduct.isFrameworkUnlimited &&
        saleProduct.remainingAvailableQty != null &&
        saleProduct.remainingAvailableQty < qty,
    )

    if (!needPurchaseSplit) setPurchaseSplitPreview(null)
    if (!needSaleSplit) setSaleSplitPreview(null)
    if (!needPurchaseSplit && !needSaleSplit) return

    let cancelled = false
    setSplitLoading(true)
    const timer = window.setTimeout(() => {
      const tasks: Promise<void>[] = []
      if (needPurchaseSplit && purchaseContract && purchaseProduct) {
        tasks.push(
          api
            .previewSplit({
              primaryContractId: purchaseContract.contractId,
              productId: selectedProductId,
              requestedBoxQty: qty,
              unitWeightKg: purchaseProduct.unitWeightKg,
            })
            .then((res) => {
              if (!cancelled) setPurchaseSplitPreview(res.preview)
            })
            .catch(() => {
              if (!cancelled) setPurchaseSplitPreview(null)
            }),
        )
      }
      if (needSaleSplit && saleContract && saleProduct) {
        tasks.push(
          api
            .previewSplit({
              primaryContractId: saleContract.contractId,
              productId: selectedProductId,
              requestedBoxQty: qty,
              unitWeightKg: saleProduct.unitWeightKg,
            })
            .then((res) => {
              if (!cancelled) setSaleSplitPreview(res.preview)
            })
            .catch(() => {
              if (!cancelled) setSaleSplitPreview(null)
            }),
        )
      }
      void Promise.all(tasks).finally(() => {
        if (!cancelled) setSplitLoading(false)
      })
    }, 180)

    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [launch, purchaseContract, purchaseProduct, saleContract, saleProduct, selectedProductId, orderedBoxQty])

  const handleSelectPurchase = (nextId: string) => {
    setPurchaseContractId(nextId)
    setSubmitError('')
    const next = purchaseContracts.find((c) => c.contractId === nextId) ?? null
    if (next && !saleContractId && !selectedProductId) {
      setSelectedProductId(next.productProgress[0]?.productId ?? '')
    }
  }

  const handleSelectSale = (nextId: string) => {
    setSaleContractId(nextId)
    setSubmitError('')
    const next = saleContracts.find((c) => c.contractId === nextId) ?? null
    if (next) {
      setReceivingCompanyName(next.counterpartyEntityNames[0] ?? '')
      if (!selectedProductId) {
        setSelectedProductId(next.productProgress[0]?.productId ?? '')
      }
    }
  }

  const handleSubmit = async (jumpToDispatch: boolean) => {
    if (!purchaseContract && !saleContract) {
      setSubmitError('请至少选择一份上游采购合同或下游销售合同')
      return
    }
    if (!selectedProductId || !activeProduct) {
      setSubmitError('请选择订单产品（若合同尚未绑定产品，请先在合同台账维护合同产品）')
      return
    }
    const qty = Number.parseInt(orderedBoxQty, 10)
    if (!Number.isInteger(qty) || qty <= 0) {
      setSubmitError('请输入正整数订单箱数')
      return
    }

    setSubmitting(true)
    setSubmitError('')
    try {
      const allocations: Array<Record<string, unknown>> = []
      if (purchaseContract) {
        allocations.push(...buildSideAllocations('purchase', purchaseContract, qty, purchaseSplitPreview))
      }
      if (saleContract) {
        allocations.push(...buildSideAllocations('sale', saleContract, qty, saleSplitPreview))
      }

      const shipTo = catalog.locations.find((l) => l.id === shipToLocationId)
      const customerEntityId = saleContract?.counterpartyEntityIds[0] ?? null
      const headerDefaults =
        customerEntityId && preferences?.customerHeaderDefaults?.[customerEntityId]
          ? preferences.customerHeaderDefaults[customerEntityId]
          : null
      const defaultServiceId =
        saleContract?.ownEntityIds[0] ||
        purchaseContract?.ownEntityIds[0] ||
        catalog.serviceCompanies[0]?.id ||
        null

      const overflowReasons: string[] = []
      if (purchaseSplitPreview && purchaseSplitPreview.overflowPendingBoxQty > 0) {
        overflowReasons.push(`上游采购合同尾量超出 ${purchaseSplitPreview.overflowPendingBoxQty} 箱`)
      }
      if (saleSplitPreview && saleSplitPreview.overflowPendingBoxQty > 0) {
        overflowReasons.push(`下游销售合同尾量超出 ${saleSplitPreview.overflowPendingBoxQty} 箱`)
      }
      const hasOverflowPending = overflowReasons.length > 0

      const created = await api.createOrder({
        businessType,
        attributionStatus: hasOverflowPending ? 'pending_attribution' : 'matched',
        attributionReason: hasOverflowPending
          ? `${overflowReasons.join('；')}，待续签新合同建档后归属`
          : null,
        customerGroupId: saleContract?.customerGroupId ?? purchaseContract?.customerGroupId ?? null,
        customerEntityId,
        receivingCompanyName: receivingCompanyName.trim() || null,
        upstreamEntityId: purchaseContract?.counterpartyEntityIds[0] ?? null,
        pickupServiceEntityId: headerDefaults?.pickupServiceEntityId || defaultServiceId,
        deliveryServiceEntityId: headerDefaults?.deliveryServiceEntityId || defaultServiceId,
        shipFromWarehouseId: shipFromWarehouseId || null,
        shipToLocationId: shipToLocationId || null,
        destinationCity: destinationCity.trim() || shipTo?.region || null,
        receiverName: shipTo?.receiverName || null,
        receiverPhone: shipTo?.receiverPhone || null,
        receiverAddress: shipTo?.receiverAddress || null,
        orderDate: orderDate || todayDateString(),
        arrivalDate: arrivalDate || null,
        rawUpstreamContractNumber: resolveContractNumbers(purchaseContract, purchaseSplitPreview),
        rawDownstreamContractNumber: resolveContractNumbers(saleContract, saleSplitPreview),
        notes: orderNotes.trim() || null,
        lines: [
          {
            productId: selectedProductId,
            packageUnit: activeProduct.packageUnit || '箱',
            unitWeightKg: activeProduct.unitWeightKg,
            orderedBoxQty: qty,
            allocations,
          },
        ],
      })

      const splitNotice =
        purchaseSplitPreview?.needsSplit || saleSplitPreview?.needsSplit ? '（含跨合同顺延拆分）' : ''
      const modeLabel =
        purchaseContract && saleContract
          ? '双合同额度已同步扣减'
          : purchaseContract
            ? '上游采购合同额度已扣减'
            : '下游销售合同额度已扣减'
      toast(`已建单 ${created.batchCode}，${modeLabel}${splitNotice}`)
      onCreated({
        dispatchBatchId: created.dispatchBatchId,
        batchCode: created.batchCode,
        jumpToDispatch,
      })
    } catch (cause) {
      setSubmitError(cause instanceof ApiError ? cause.message : '建单失败，请检查输入')
    } finally {
      setSubmitting(false)
    }
  }

  const parsedQty = Number.parseInt(orderedBoxQty, 10)
  const validQty = Number.isInteger(parsedQty) && parsedQty > 0 ? parsedQty : 0

  const modalTitle = useMemo(() => {
    if (!launch) return '开始制单'
    if (launch.mode === 'from_purchase') {
      const code = purchaseContract?.originalContractNumber || purchaseContract?.code
      return code ? `上游采购合同制单 · ${code}` : '上游采购合同制单'
    }
    if (launch.mode === 'from_sale') {
      const code = saleContract?.originalContractNumber || saleContract?.code
      return code ? `下游销售合同制单 · ${code}` : '下游销售合同制单'
    }
    return launch.primaryAction === 'order' ? '录入订单' : '开始制单'
  }, [launch, purchaseContract, saleContract])

  const deductionModeBadge =
    purchaseContract && saleContract
      ? '双边扣减（采 + 销）'
      : purchaseContract
        ? '仅扣上游采购（囤货入仓）'
        : saleContract
          ? '仅扣下游销售（现货直发）'
          : '待选择扣减合同'

  const primaryIsDispatch = launch?.primaryAction !== 'order'

  return (
    <Modal
      open={Boolean(launch)}
      onClose={onClose}
      title={modalTitle}
      mobilePresentation="sheet"
    >
      {loadingContracts ? (
        <LoadingState message="正在加载有效采销合同与可用余量..." />
      ) : (
        <div className="pacta-form-stack">
          {loadError ? <InlineStatus status="error" message={loadError} /> : null}
          {submitError ? <InlineStatus status="error" message={submitError} /> : null}

          <div className="pacta-dual-slots">
            <div className="pacta-dual-slots__head">
              <span className="pacta-badge pacta-badge--sale">{deductionModeBadge}</span>
              {lockedSide ? (
                <TextAction
                  icon={<Unlock size={13} aria-hidden="true" />}
                  onClick={() => setLockedSide(null)}
                >
                  解锁切换{lockedSide === 'purchase' ? '采购' : '销售'}合同
                </TextAction>
              ) : null}
            </div>

            <FormGrid>
              <SelectField
                label={lockedSide === 'purchase' ? '上游采购合同（已锁定）' : '上游采购合同（可选）'}
                value={purchaseContractId}
                onChange={handleSelectPurchase}
                disabled={lockedSide === 'purchase'}
                options={purchaseOptions.map((o) => ({ value: o.value, label: o.label }))}
                emptyLabel="不扣减采购合同（大仓现货直发）"
              />
              <SelectField
                label={lockedSide === 'sale' ? '下游销售合同（已锁定）' : '下游销售合同（可选）'}
                value={saleContractId}
                onChange={handleSelectSale}
                disabled={lockedSide === 'sale'}
                options={saleOptions.map((o) => ({ value: o.value, label: o.label }))}
                emptyLabel="不扣减销售合同（囤货入仓）"
              />
            </FormGrid>

            {recommendedSaleContracts.length > 0 ? (
              <div className="pacta-deal-rec-strip" role="status">
                <span>
                  同归组「{purchaseContract?.dealName || purchaseContract?.dealCode}」推荐下游销售合同：
                </span>
                <div className="pacta-inline-actions">
                  {recommendedSaleContracts.map((c) => (
                    <TextAction
                      key={c.contractId}
                      onClick={() => handleSelectSale(c.contractId)}
                    >
                      选用 {c.originalContractNumber || c.code}（{c.counterpartyEntityNames[0] || c.title}）
                    </TextAction>
                  ))}
                </div>
              </div>
            ) : null}

            {recommendedPurchaseContracts.length > 0 ? (
              <div className="pacta-deal-rec-strip" role="status">
                <span>
                  同归组「{saleContract?.dealName || saleContract?.dealCode}」推荐上游采购合同：
                </span>
                <div className="pacta-inline-actions">
                  {recommendedPurchaseContracts.map((c) => (
                    <TextAction
                      key={c.contractId}
                      onClick={() => handleSelectPurchase(c.contractId)}
                    >
                      选用 {c.originalContractNumber || c.code}（{c.counterpartyEntityNames[0] || c.title}）
                    </TextAction>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {productChoices.hasOverlapMismatch ? (
            <InlineStatus
              status="error"
              message="所选上游采购合同与下游销售合同暂无重合产品，请核对两份合同的产品条目。"
            />
          ) : null}

          <FormGrid>
            <SelectField
              label="发货产品"
              value={selectedProductId}
              onChange={setSelectedProductId}
              options={productChoices.items.map((p) => ({
                value: p.productId,
                label: `${p.productName}${p.productSpec ? ` (${p.productSpec})` : ''}`,
              }))}
              emptyLabel={purchaseContract || saleContract ? '该合同暂无产品' : '请先选择上游或下游合同'}
              disabled={!purchaseContract && !saleContract}
              required
            />
            <NumericField
              label={`订单数量（${activeProduct?.packageUnit || '箱'}）`}
              value={orderedBoxQty}
              onChange={setOrderedBoxQty}
              required
              placeholder="输入箱数"
              description={
                validQty > 0 && activeProduct?.unitWeightKg
                  ? `折合 ${formatTons(validQty, activeProduct.unitWeightKg) || '0'} 吨`
                  : undefined
              }
            />
          </FormGrid>

          {(purchaseProduct || saleProduct) ? (
            <div className="pacta-summary-strip">
              {purchaseContract ? (
                <div className="pacta-summary-metric">
                  <span>
                    上游采购可用{lockedSide === 'purchase' ? ' ' : ''}
                    {lockedSide === 'purchase' ? <Lock size={11} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> : null}
                  </span>
                  <strong
                    className={
                      purchaseProduct &&
                      purchaseProduct.remainingAvailableQty != null &&
                      (purchaseProduct.remainingAvailableQty < 0 ||
                        (validQty > 0 && purchaseProduct.remainingAvailableQty < validQty))
                        ? 'pacta-remaining-warn'
                        : undefined
                    }
                  >
                    {!purchaseProduct
                      ? '未绑此产品'
                      : purchaseProduct.isFrameworkUnlimited || purchaseProduct.remainingAvailableQty == null
                        ? '框架不限量'
                        : `${purchaseProduct.remainingAvailableQty.toLocaleString('zh-CN')} ${purchaseProduct.agreedUnit || '箱'}`}
                  </strong>
                  {purchaseProduct &&
                  !purchaseProduct.isFrameworkUnlimited &&
                  purchaseProduct.remainingAvailableQty != null &&
                  validQty > 0 ? (
                    <span className="pacta-cell-secondary">
                      {purchaseProduct.remainingAvailableQty >= validQty
                        ? `扣减后余 ${(purchaseProduct.remainingAvailableQty - validQty).toLocaleString('zh-CN')} ${purchaseProduct.agreedUnit || '箱'}`
                        : '超出余量，将顺延拆单'}
                    </span>
                  ) : null}
                </div>
              ) : null}

              {saleContract ? (
                <div className="pacta-summary-metric">
                  <span>
                    下游销售可用{lockedSide === 'sale' ? ' ' : ''}
                    {lockedSide === 'sale' ? <Lock size={11} aria-hidden="true" style={{ verticalAlign: 'middle' }} /> : null}
                  </span>
                  <strong
                    className={
                      saleProduct &&
                      saleProduct.remainingAvailableQty != null &&
                      (saleProduct.remainingAvailableQty < 0 ||
                        (validQty > 0 && saleProduct.remainingAvailableQty < validQty))
                        ? 'pacta-remaining-warn'
                        : undefined
                    }
                  >
                    {!saleProduct
                      ? '未绑此产品'
                      : saleProduct.isFrameworkUnlimited || saleProduct.remainingAvailableQty == null
                        ? '框架不限量'
                        : `${saleProduct.remainingAvailableQty.toLocaleString('zh-CN')} ${saleProduct.agreedUnit || '箱'}`}
                  </strong>
                  {saleProduct &&
                  !saleProduct.isFrameworkUnlimited &&
                  saleProduct.remainingAvailableQty != null &&
                  validQty > 0 ? (
                    <span className="pacta-cell-secondary">
                      {saleProduct.remainingAvailableQty >= validQty
                        ? `扣减后余 ${(saleProduct.remainingAvailableQty - validQty).toLocaleString('zh-CN')} ${saleProduct.agreedUnit || '箱'}`
                        : '超出余量，将顺延拆单'}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          ) : null}

          {splitLoading ? <InlineStatus status="saving" message="正在测算跨合同尾量顺延拆分..." /> : null}
          {purchaseSplitPreview && purchaseSplitPreview.needsSplit ? (
            <SplitPreviewBlock sideLabel="上游采购合同" preview={purchaseSplitPreview} />
          ) : null}
          {saleSplitPreview && saleSplitPreview.needsSplit ? (
            <SplitPreviewBlock sideLabel="下游销售合同" preview={saleSplitPreview} />
          ) : null}

          <FormGrid>
            <SelectField
              label="业务性质"
              value={businessType}
              onChange={(v) => setBusinessType((v as PactaBusinessType) || 'normal_trade')}
              options={BUSINESS_TYPE_OPTIONS}
              showEmptyOption={false}
            />
            <Field
              label="实际收货公司抬头"
              value={receivingCompanyName}
              onChange={setReceivingCompanyName}
              placeholder="如集团下属分子公司名称"
            />
            <SelectField
              label="计划发货大仓"
              value={shipFromWarehouseId}
              onChange={setShipFromWarehouseId}
              options={catalog.shipFromWarehouses.map((w) => ({
                value: w.id,
                label: `${w.name}${w.locationKind === 'xsy_port_warehouse' ? '（港口大仓）' : ''}`,
              }))}
              emptyLabel="排车时再定"
            />
            <SelectField
              label="客户收货仓 / DC"
              value={shipToLocationId}
              onChange={(v) => {
                setShipToLocationId(v)
                const loc = catalog.locations.find((l) => l.id === v)
                if (loc?.region && !destinationCity) setDestinationCity(loc.region)
              }}
              options={catalog.receivingWarehouses.map((w) => ({
                value: w.id,
                label: `${w.name}${w.region ? ` · ${w.region}` : ''}`,
              }))}
              emptyLabel="请选择收货仓"
            />
            <Field label="送达城市" value={destinationCity} onChange={setDestinationCity} placeholder="如：江苏昆山" />
            <Field label="下单日期" type="date" value={orderDate} onChange={setOrderDate} />
            <Field label="要求到货日期" type="date" value={arrivalDate} onChange={setArrivalDate} />
          </FormGrid>

          <TextAreaField
            label="订单备注"
            value={orderNotes}
            onChange={setOrderNotes}
            rows={2}
            placeholder="可选填写交货批次要求或特殊说明"
          />

          <ModalActions>
            <Button onClick={onClose}>取消</Button>
            <Button
              variant={primaryIsDispatch ? 'secondary' : 'primary'}
              loading={submitting}
              onClick={() => void handleSubmit(false)}
            >
              仅保存待排车订单
            </Button>
            <Button
              variant={primaryIsDispatch ? 'primary' : 'secondary'}
              loading={submitting}
              onClick={() => void handleSubmit(true)}
            >
              建单并排车制单
            </Button>
          </ModalActions>
        </div>
      )}
    </Modal>
  )
}
