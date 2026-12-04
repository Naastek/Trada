import type { QueryResultRow } from 'pg'
import {
  CONTRACT_HIERARCHY_MAX_DEPTH,
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
  FOLIO_TRADE_TERMS,
  folioTradeTermToPriceBasis,
  type CreateFolioContractInput,
  type FolioAddendumMode,
  type FolioCommercialTermsScope,
  type FolioContractKind,
  type FolioContractLiveStatus,
  type FolioContractProductQuotaInput,
  type FolioCurrency,
  type FolioDocumentNature,
  type FolioPriceBasis,
  type FolioPricingMode,
  type FolioTaxBasis,
  type FolioTradeTerm,
  type ParentTermsResolution,
  type UpdateFolioContractInput,
} from './contracts.js'
import {
  FOLIO_PAYMENT_ANCHORS,
  FOLIO_SETTLEMENT_CYCLES,
  type FolioPaymentAnchor,
  type FolioSettlementCycle,
} from './reconciliationSchedule.js'
import {
  extractFolioProductSpecification,
  folioEntityName,
  folioEntityRoles,
  folioEntityShortName,
  folioEntitySupplierSubtypes,
  folioGroupName,
  folioProductName,
  folioStringArray,
  folioText,
  isFolioRecordActive,
} from './folioFields.js'
import { previewNextFolioContractCode, type Queryable } from './sequences.js'

export interface ContractEditorEntityOption {
  id: string
  code: string | null
  name: string
  shortName: string
  taxId: string | null
  usage: string[]
  roles: string[]
  supplierSubtypes: string[]
  groupIds: string[]
}

export interface ContractEditorGroupOption {
  id: string
  code: string | null
  name: string
}

export interface ContractEditorProductOption {
  id: string
  code: string | null
  name: string
  specification: string
  packageUnit: string | null
  unitWeightKg: number | null
}

export interface ContractEditorParentOption {
  id: string
  code: string
  title: string
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  status: string
  parentContractId: string | null
  depth: number
  maxDepth: number
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
}

export interface ContractEditorCatalogData {
  nextCode: string
  nextSequence: number
  currencies: FolioCurrency[]
  groups: ContractEditorGroupOption[]
  entities: ContractEditorEntityOption[]
  products: ContractEditorProductOption[]
  parentContracts: ContractEditorParentOption[]
}

export interface ContractRecognitionStatus {
  available: boolean
  visionReady: boolean
  provider: 'qwen'
  model: string | null
}

export interface RecognizedField {
  value: string | null
  sourceText: string | null
  confidence: 'high' | 'medium' | 'low'
}

export interface ContractRecognitionPayload {
  fields: {
    contractTitle: RecognizedField
    contractNumber: RecognizedField
    orderReference: RecognizedField
    ownEntityName: RecognizedField
    ownEntityTaxId: RecognizedField
    counterpartyName: RecognizedField
    counterpartyTaxId: RecognizedField
    signedDate: RecognizedField
    effectiveDate: RecognizedField
    expiryDate: RecognizedField
    currency: RecognizedField
    quantity: RecognizedField
    quantityUnit: RecognizedField
    unitPrice: RecognizedField
    totalAmount: RecognizedField
    taxBasis: RecognizedField
    taxRate: RecognizedField
    priceBasis: RecognizedField
    paymentDays: RecognizedField
    executionStartDate: RecognizedField
    executionEndDate: RecognizedField
  }
  directCosts: Array<{ label: RecognizedField; amount: RecognizedField }>
  warnings: string[]
  provider: 'qwen'
  model: string
  input?: { method: 'provided_text' | 'qwen_vision'; pagesProcessed: number; pagesTotal: number }
}

export interface ContractRecognitionClient {
  getStatus(): Promise<ContractRecognitionStatus>
  recognize(input: {
    direction: 'purchase' | 'sale'
    documentType?: 'contract' | 'addendum' | 'quotation' | 'order'
    base64: string
    fileName: string
    mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
    ownEntityCandidates: Array<{ name: string; taxId: string | null }>
  }): Promise<ContractRecognitionPayload>
}

export class ContractEditorValidationError extends Error {
  readonly status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = 'ContractEditorValidationError'
    this.status = status
  }
}

const VALID_CONTRACT_KINDS: readonly FolioContractKind[] = ['purchase', 'sale', 'transport', 'tripartite', 'other']
const VALID_DOCUMENT_NATURES: readonly FolioDocumentNature[] = ['formal', 'framework', 'addendum', 'quotation', 'other']
const VALID_CURRENCIES: readonly FolioCurrency[] = ['CNY', 'USD', 'HKD', 'EUR']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function optionalString(value: unknown, maxLen = 500): string | null {
  if (value === null || value === undefined) return null
  if (typeof value !== 'string') throw new ContractEditorValidationError('字符串字段格式无效')
  const trimmed = value.trim()
  if (!trimmed) return null
  if (trimmed.length > maxLen) throw new ContractEditorValidationError(`文本长度不能超过 ${maxLen} 个字符`)
  return trimmed
}

function optionalDate(value: unknown, label: string): string | null {
  const text = optionalString(value, 32)
  if (!text) return null
  if (!DATE_RE.test(text)) throw new ContractEditorValidationError(`${label}格式必须为 YYYY-MM-DD`)
  const parsed = new Date(`${text}T00:00:00.000Z`)
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== text) {
    throw new ContractEditorValidationError(`${label}不是有效的日历日期`)
  }
  return text
}

function optionalNumber(
  value: unknown,
  label: string,
  options: { positive?: boolean; nonNegative?: boolean; max?: number; integer?: boolean; decimals?: number } = {},
): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value.trim()) : Number.NaN
  if (!Number.isFinite(num)) throw new ContractEditorValidationError(`${label}必须是有效数字`)
  if (options.integer && !Number.isInteger(num)) throw new ContractEditorValidationError(`${label}必须是整数`)
  if (options.positive && num <= 0) throw new ContractEditorValidationError(`${label}必须大于 0`)
  if (options.nonNegative && num < 0) throw new ContractEditorValidationError(`${label}不能为负数`)
  if (options.max !== undefined && num > options.max) {
    throw new ContractEditorValidationError(`${label}不能大于 ${options.max}`)
  }
  if (options.decimals !== undefined) {
    const factor = 10 ** options.decimals
    return Math.round((num + Number.EPSILON) * factor) / factor
  }
  return num
}

function stringIdArray(value: unknown, label: string): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw new ContractEditorValidationError(`${label}格式无效`)
  const ids: string[] = []
  for (const item of value) {
    if (typeof item !== 'string' || !item.trim()) continue
    const trimmed = item.trim()
    if (!ids.includes(trimmed)) ids.push(trimmed)
  }
  return ids
}

function consensusValue<T>(values: Array<T | null | undefined>): T | null {
  const nonNull = values.filter((v): v is T => v !== null && v !== undefined)
  if (!nonNull.length) return null
  const first = nonNull[0]!
  return nonNull.every((v) => v === first) ? first : null
}

function computeLineAmount(line: FolioContractProductQuotaInput): number | null {
  if (line.pricingMode === 'total_amount') {
    return line.lineTotalAmount ?? null
  }
  if (line.agreedQuantity != null && line.unitPrice != null && line.agreedQuantity > 0) {
    return Math.round((line.agreedQuantity * line.unitPrice + Number.EPSILON) * 100) / 100
  }
  return null
}

export interface NormalizedContractEditorPayload {
  title: string
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  ownEntityIds: string[]
  counterpartyEntityIds: string[]
  partyRolesSummary: string | null
  customerGroupId: string | null
  parentContractId: string | null
  addendumMode: FolioAddendumMode | null
  effectiveBoundaryDate: string | null
  parentTermsResolution: ParentTermsResolution | null
  amountDiscrepancyConfirmed: boolean
  amountDiscrepancyNote: string | null
  settlementCycle: FolioSettlementCycle | null
  reconciliationDay: number | null
  reconciliationDaySecondary: number | null
  paymentAnchor: FolioPaymentAnchor | null
  recalculateInTransitExecutionIds: string[]
  signedDate: string | null
  effectiveDate: string | null
  expiryDate: string | null
  currency: FolioCurrency | null
  totalAmount: number | null
  commercialTermsScope: FolioCommercialTermsScope
  taxBasis: FolioTaxBasis | null
  tradeTerm: FolioTradeTerm | null
  priceBasis: FolioPriceBasis | null
  paymentDays: number | null
  status: FolioContractLiveStatus
  notes: string | null
  fileIds: string[]
  productIds: string[]
  productQuotas: FolioContractProductQuotaInput[]
  draftId: string | null
  expectedVersion?: number
}

export function normalizeContractEditorPayload(
  rawBody: unknown,
  options: { requireVersion?: boolean } = {},
): NormalizedContractEditorPayload {
  if (!isPlainObject(rawBody)) {
    throw new ContractEditorValidationError('请求内容格式无效')
  }

  const contractKindRaw = optionalString(rawBody.contractKind, 40)
  if (!contractKindRaw || !VALID_CONTRACT_KINDS.includes(contractKindRaw as FolioContractKind)) {
    throw new ContractEditorValidationError('请选择有效的合同类型')
  }
  const contractKind = contractKindRaw as FolioContractKind

  const documentNatureRaw = optionalString(rawBody.documentNature, 40) ?? 'formal'
  if (!VALID_DOCUMENT_NATURES.includes(documentNatureRaw as FolioDocumentNature)) {
    throw new ContractEditorValidationError('请选择有效的合同种类')
  }
  const documentNature = documentNatureRaw as FolioDocumentNature

  const ownEntityIds = stringIdArray(
    rawBody.ownEntityIds ?? (typeof rawBody.ownEntityId === 'string' && rawBody.ownEntityId.trim() ? [rawBody.ownEntityId] : []),
    '我方签约主体',
  )
  const counterpartyEntityIds = stringIdArray(
    rawBody.counterpartyEntityIds ??
      (typeof rawBody.counterpartyEntityId === 'string' && rawBody.counterpartyEntityId.trim() ? [rawBody.counterpartyEntityId] : []),
    '签约相对方',
  )
  if (ownEntityIds.length === 0) throw new ContractEditorValidationError('请选择我方签约主体')
  if (counterpartyEntityIds.length === 0) throw new ContractEditorValidationError('请选择签约相对方')

  const rawTitle = optionalString(rawBody.title, 200)
  const fallbackTitle = `${contractKind === 'purchase' ? '采购' : contractKind === 'sale' ? '销售' : contractKind === 'transport' ? '运输' : contractKind === 'tripartite' ? '三方' : '其他'}合同`
  const title = rawTitle ?? fallbackTitle

  const signedDate = optionalDate(rawBody.signedDate, '签署日期')
  const effectiveDate = optionalDate(rawBody.effectiveDate, '生效日期')
  const expiryDate = optionalDate(rawBody.expiryDate, '到期日期')
  if (effectiveDate && expiryDate && expiryDate < effectiveDate) {
    throw new ContractEditorValidationError('到期日期不能早于生效日期')
  }

  const currencyRaw = optionalString(rawBody.currency, 16)
  if (currencyRaw && !VALID_CURRENCIES.includes(currencyRaw as FolioCurrency)) {
    throw new ContractEditorValidationError('不支持的币种')
  }
  // Never silently coerce missing currency to 'CNY' (TRADA-15 Rule 3.1: distinguish null from explicit values)
  const currency = (currencyRaw as FolioCurrency | null)

  const parentContractId = optionalString(rawBody.parentContractId, 120)
  const addendumModeRaw = optionalString(rawBody.addendumMode, 32)
  let addendumMode: FolioAddendumMode | null = null
  if (documentNature === 'addendum' && parentContractId) {
    if (addendumModeRaw !== 'incremental' && addendumModeRaw !== 'override') {
      throw new ContractEditorValidationError('补充协议关联前序合同时，必须明确选择「增量追加」或「修订覆盖」模式')
    }
    addendumMode = addendumModeRaw
  } else if (addendumModeRaw === 'incremental' || addendumModeRaw === 'override') {
    addendumMode = documentNature === 'addendum' ? addendumModeRaw : null
  }
  const effectiveBoundaryDate = optionalDate(rawBody.effectiveBoundaryDate, '修订生效边界日')

  // Validate optional Copy-on-Confirm parentTermsResolution audit snapshot
  let parentTermsResolution: ParentTermsResolution | null = null
  if (parentContractId && rawBody.parentTermsResolution !== null && rawBody.parentTermsResolution !== undefined) {
    if (!isPlainObject(rawBody.parentTermsResolution)) {
      throw new ContractEditorValidationError('父子条款冲突确认快照格式无效')
    }
    const rawRes = rawBody.parentTermsResolution
    const headerResolutions = isPlainObject(rawRes.headerResolutions) ? rawRes.headerResolutions : {}
    for (const [k, entry] of Object.entries(headerResolutions)) {
      if (!isPlainObject(entry) || (entry.source !== 'parent' && entry.source !== 'self')) {
        throw new ContractEditorValidationError(`父子条款差异项 ${k} 尚未确认选择「按父合同」或「按本单生效」`)
      }
    }
    const lineResolutions = Array.isArray(rawRes.lineResolutions) ? rawRes.lineResolutions : []
    for (const lineEntry of lineResolutions) {
      if (!isPlainObject(lineEntry) || !isPlainObject(lineEntry.fields)) continue
      for (const [fk, fv] of Object.entries(lineEntry.fields)) {
        if (!isPlainObject(fv) || (fv.source !== 'parent' && fv.source !== 'self')) {
          throw new ContractEditorValidationError(`货品行条款差异项 ${fk} 尚未确认选择「按父合同」或「按本单生效」`)
        }
      }
    }
    parentTermsResolution = {
      parentContractId: optionalString(rawRes.parentContractId, 120) ?? parentContractId,
      confirmedAt: optionalString(rawRes.confirmedAt, 64) ?? new Date().toISOString(),
      confirmedByUserId: optionalString(rawRes.confirmedByUserId, 120) ?? '',
      headerResolutions: headerResolutions as ParentTermsResolution['headerResolutions'],
      lineResolutions: lineResolutions as ParentTermsResolution['lineResolutions'],
    }
  }

  // Structured reconciliation schedule fields (Rule 5)
  const settlementCycleRaw = optionalString(rawBody.settlementCycle, 32)
  const settlementCycle: FolioSettlementCycle | null =
    settlementCycleRaw && (FOLIO_SETTLEMENT_CYCLES as readonly string[]).includes(settlementCycleRaw)
      ? (settlementCycleRaw as FolioSettlementCycle)
      : null
  if (settlementCycleRaw && !settlementCycle) {
    throw new ContractEditorValidationError('结算对账周期无效')
  }
  const reconciliationDay = optionalNumber(rawBody.reconciliationDay, '主对账日', {
    integer: true,
    positive: true,
    max: settlementCycle === 'weekly' ? 7 : 31,
  })
  const reconciliationDaySecondary =
    settlementCycle === 'semi_monthly'
      ? optionalNumber(rawBody.reconciliationDaySecondary, '次对账日', { integer: true, positive: true, max: 31 })
      : null
  const paymentAnchorRaw = optionalString(rawBody.paymentAnchor, 32)
  const paymentAnchor: FolioPaymentAnchor | null =
    paymentAnchorRaw && (FOLIO_PAYMENT_ANCHORS as readonly string[]).includes(paymentAnchorRaw)
      ? (paymentAnchorRaw as FolioPaymentAnchor)
      : null
  if (paymentAnchorRaw && !paymentAnchor) {
    throw new ContractEditorValidationError('账期起算基准点无效')
  }

  const recalculateInTransitExecutionIds = stringIdArray(
    rawBody.recalculateInTransitExecutionIds,
    '回溯重算在途批次',
  )

  const scopeRaw = optionalString(rawBody.commercialTermsScope, 32)
  const commercialTermsScope: FolioCommercialTermsScope = scopeRaw === 'per_product' ? 'per_product' : 'unified'

  const headerTaxBasisRaw = optionalString(rawBody.taxBasis, 32)
  const headerTaxBasis: FolioTaxBasis | null =
    headerTaxBasisRaw === 'tax_inclusive' || headerTaxBasisRaw === 'tax_exclusive' ? headerTaxBasisRaw : null
  if (headerTaxBasisRaw && !headerTaxBasis) throw new ContractEditorValidationError('含税口径无效')

  const headerTradeTermRaw = optionalString(rawBody.tradeTerm, 16)?.toUpperCase() ?? null
  const headerTradeTerm: FolioTradeTerm | null =
    headerTradeTermRaw && (FOLIO_TRADE_TERMS as readonly string[]).includes(headerTradeTermRaw)
      ? (headerTradeTermRaw as FolioTradeTerm)
      : null
  if (headerTradeTermRaw && !headerTradeTerm) throw new ContractEditorValidationError('贸易术语无效')

  const headerPriceBasisRaw = optionalString(rawBody.priceBasis, 32)
  const headerPriceBasisExplicit: FolioPriceBasis | null =
    headerPriceBasisRaw === 'delivered' || headerPriceBasisRaw === 'ex_works' ? headerPriceBasisRaw : null
  if (headerPriceBasisRaw && !headerPriceBasisExplicit) throw new ContractEditorValidationError('报价交付方式无效')
  const headerPriceBasis = headerPriceBasisExplicit ?? folioTradeTermToPriceBasis(headerTradeTerm)

  const headerPaymentDays = optionalNumber(rawBody.paymentDays, '账期天数', { integer: true, nonNegative: true, max: 3650 })

  const rawLines = Array.isArray(rawBody.lines)
    ? rawBody.lines
    : Array.isArray(rawBody.productQuotas)
      ? rawBody.productQuotas
      : []

  const productIds: string[] = []
  const productQuotas: FolioContractProductQuotaInput[] = []
  const seenProductTiers = new Set<string>()
  const nextTierByProduct = new Map<string, number>()

  for (const [idx, item] of rawLines.entries()) {
    if (!isPlainObject(item)) throw new ContractEditorValidationError(`第 ${idx + 1} 行产品明细格式无效`)
    const productId = optionalString(item.productId, 120)
    if (!productId) continue

    const explicitTierIndex = optionalNumber(item.tierIndex, `第 ${idx + 1} 行档位序号`, {
      integer: true,
      nonNegative: true,
      max: 99,
    })
    const tierIndex = explicitTierIndex ?? (nextTierByProduct.get(productId) ?? 0)
    const tierKey = `${productId}::${tierIndex}`
    if (seenProductTiers.has(tierKey)) {
      throw new ContractEditorValidationError('同一份合同的相同产品不能存在重复的价格档位序号')
    }
    seenProductTiers.add(tierKey)
    nextTierByProduct.set(productId, Math.max(nextTierByProduct.get(productId) ?? 0, tierIndex + 1))

    const tierLabel = optionalString(item.tierLabel, 80)
    const ratioPercent = optionalNumber(item.ratioPercent, `第 ${idx + 1} 行分配比例`, {
      positive: true,
      max: 100,
      decimals: 4,
    })
    const quotaId = optionalString(item.id, 120) ?? undefined

    const pricingModeRaw = optionalString(item.pricingMode, 32)
    const pricingMode: FolioPricingMode = pricingModeRaw === 'total_amount' ? 'total_amount' : 'unit_price'
    const agreedQuantity = optionalNumber(item.agreedQuantity ?? item.quantity, `第 ${idx + 1} 行数量`, {
      positive: true,
      decimals: 3,
    })
    const agreedUnit = optionalString(item.agreedUnit ?? item.quantityUnit, 40)
    const unitWeightKg = optionalNumber(item.unitWeightKg, `第 ${idx + 1} 行包装净重`, {
      positive: true,
      decimals: 4,
    })
    const unitPrice =
      pricingMode === 'unit_price'
        ? optionalNumber(item.unitPrice, `第 ${idx + 1} 行单价`, { nonNegative: true, decimals: 6 })
        : null
    const lineTotalAmount =
      pricingMode === 'total_amount'
        ? optionalNumber(item.lineTotalAmount ?? item.totalAmount, `第 ${idx + 1} 行总价`, {
            nonNegative: true,
            decimals: 2,
          })
        : null
    const taxRate = optionalNumber(item.taxRate, `第 ${idx + 1} 行增值税率`, {
      nonNegative: true,
      max: 100,
      decimals: 2,
    })

    const lineTaxBasisRaw = optionalString(item.taxBasis, 32)
    const lineTaxBasis: FolioTaxBasis | null =
      commercialTermsScope === 'per_product'
        ? lineTaxBasisRaw === 'tax_inclusive' || lineTaxBasisRaw === 'tax_exclusive'
          ? lineTaxBasisRaw
          : headerTaxBasis
        : headerTaxBasis

    const lineTradeTermRaw = optionalString(item.tradeTerm, 16)?.toUpperCase() ?? null
    const lineTradeTerm: FolioTradeTerm | null =
      commercialTermsScope === 'per_product'
        ? lineTradeTermRaw && (FOLIO_TRADE_TERMS as readonly string[]).includes(lineTradeTermRaw)
          ? (lineTradeTermRaw as FolioTradeTerm)
          : null
        : headerTradeTerm

    const linePriceBasisRaw = optionalString(item.priceBasis, 32)
    const linePriceBasisExplicit: FolioPriceBasis | null =
      linePriceBasisRaw === 'delivered' || linePriceBasisRaw === 'ex_works' ? linePriceBasisRaw : null
    const linePriceBasis: FolioPriceBasis | null =
      commercialTermsScope === 'per_product'
        ? (linePriceBasisExplicit ?? folioTradeTermToPriceBasis(lineTradeTerm) ?? headerPriceBasis)
        : headerPriceBasis

    const linePaymentDays =
      commercialTermsScope === 'per_product'
        ? optionalNumber(item.paymentDays, `第 ${idx + 1} 行账期天数`, { integer: true, nonNegative: true, max: 3650 })
        : headerPaymentDays

    const quotaDeductionBasis =
      item.quotaDeductionBasis === 'outbound' || item.quotaDeductionBasis === 'received'
        ? item.quotaDeductionBasis
        : 'auto_direction'

    if (!productIds.includes(productId)) productIds.push(productId)
    productQuotas.push({
      id: quotaId,
      productId,
      tierIndex,
      tierLabel,
      ratioPercent,
      agreedQuantity,
      agreedUnit,
      unitWeightKg,
      quotaDeductionBasis,
      pricingMode,
      unitPrice,
      lineTotalAmount,
      taxRate,
      taxBasis: lineTaxBasis,
      tradeTerm: lineTradeTerm,
      priceBasis: linePriceBasis,
      paymentDays: linePaymentDays,
    })
  }

  // Compute total amount from priced lines when not explicitly overridden, and enforce discrepancy confirmation (Rule 4.3)
  const explicitTotal = optionalNumber(rawBody.totalAmount, '合同约定金额', { nonNegative: true, decimals: 2 })
  let computedTotal = 0
  let pricedCount = 0
  for (const line of productQuotas) {
    const sub = computeLineAmount(line)
    if (sub !== null) {
      computedTotal += sub
      pricedCount += 1
    }
  }
  const roundedComputedTotal = pricedCount > 0 ? Math.round((computedTotal + Number.EPSILON) * 100) / 100 : null
  const amountDiscrepancyConfirmed = Boolean(rawBody.amountDiscrepancyConfirmed)
  const amountDiscrepancyNote = optionalString(rawBody.amountDiscrepancyNote, 300)
  if (
    explicitTotal !== null &&
    roundedComputedTotal !== null &&
    Math.abs(explicitTotal - roundedComputedTotal) > 0.01 &&
    !amountDiscrepancyConfirmed
  ) {
    const diff = Math.round((explicitTotal - roundedComputedTotal + Number.EPSILON) * 100) / 100
    throw new ContractEditorValidationError(
      `合同约定总额（${explicitTotal.toFixed(2)}）与货品明细合计（${roundedComputedTotal.toFixed(2)}）存在差额 ${diff >= 0 ? '+' : ''}${diff.toFixed(2)}，请按明细回填或勾选确认差额无误`,
    )
  }
  const totalAmount = explicitTotal ?? roundedComputedTotal

  const resolvedTaxBasis =
    commercialTermsScope === 'per_product' ? consensusValue(productQuotas.map((q) => q.taxBasis)) : headerTaxBasis
  const resolvedTradeTerm =
    commercialTermsScope === 'per_product' ? consensusValue(productQuotas.map((q) => q.tradeTerm)) : headerTradeTerm
  const resolvedPriceBasis =
    commercialTermsScope === 'per_product' ? consensusValue(productQuotas.map((q) => q.priceBasis)) : headerPriceBasis
  const resolvedPaymentDays =
    commercialTermsScope === 'per_product' ? consensusValue(productQuotas.map((q) => q.paymentDays)) : headerPaymentDays

  const statusRaw = optionalString(rawBody.status, 32)
  const status: FolioContractLiveStatus = statusRaw === 'archived' ? 'archived' : 'active'

  let expectedVersion: number | undefined
  if (options.requireVersion) {
    const versionNum = optionalNumber(rawBody.expectedVersion ?? rawBody.version, '版本号', { integer: true, positive: true })
    if (versionNum === null) throw new ContractEditorValidationError('缺少有效的合同版本号')
    expectedVersion = versionNum
  }

  return {
    title,
    contractKind,
    documentNature,
    ownEntityIds,
    counterpartyEntityIds,
    partyRolesSummary: optionalString(rawBody.partyRolesSummary, 500),
    customerGroupId: optionalString(rawBody.customerGroupId, 120),
    parentContractId,
    addendumMode,
    effectiveBoundaryDate,
    parentTermsResolution,
    amountDiscrepancyConfirmed,
    amountDiscrepancyNote,
    settlementCycle,
    reconciliationDay,
    reconciliationDaySecondary,
    paymentAnchor,
    recalculateInTransitExecutionIds,
    signedDate,
    effectiveDate,
    expiryDate,
    currency,
    totalAmount,
    commercialTermsScope,
    taxBasis: resolvedTaxBasis,
    tradeTerm: resolvedTradeTerm,
    priceBasis: resolvedPriceBasis,
    paymentDays: resolvedPaymentDays,
    status,
    notes: optionalString(rawBody.notes, 2000),
    fileIds: stringIdArray(rawBody.fileIds, '合同附件'),
    productIds,
    productQuotas,
    draftId: optionalString(rawBody.draftId, 120),
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  }
}

export function toCreateFolioContractInput(
  normalized: NormalizedContractEditorPayload,
  actor: { actorAuthUserId: string; actorDisplayName?: string | null; originApp: string },
): CreateFolioContractInput {
  return {
    title: normalized.title,
    contractKind: normalized.contractKind,
    documentNature: normalized.documentNature,
    ownEntityIds: normalized.ownEntityIds,
    counterpartyEntityIds: normalized.counterpartyEntityIds,
    partyRolesSummary: normalized.partyRolesSummary,
    customerGroupId: normalized.customerGroupId,
    parentContractId: normalized.parentContractId,
    addendumMode: normalized.addendumMode,
    effectiveBoundaryDate: normalized.effectiveBoundaryDate,
    parentTermsResolution: normalized.parentTermsResolution,
    amountDiscrepancyConfirmed: normalized.amountDiscrepancyConfirmed,
    amountDiscrepancyNote: normalized.amountDiscrepancyNote,
    settlementCycle: normalized.settlementCycle,
    reconciliationDay: normalized.reconciliationDay,
    reconciliationDaySecondary: normalized.reconciliationDaySecondary,
    paymentAnchor: normalized.paymentAnchor,
    productIds: normalized.productIds,
    productQuotas: normalized.productQuotas,
    signedDate: normalized.signedDate,
    effectiveDate: normalized.effectiveDate,
    expiryDate: normalized.expiryDate,
    currency: normalized.currency,
    totalAmount: normalized.totalAmount,
    commercialTermsScope: normalized.commercialTermsScope,
    taxBasis: normalized.taxBasis,
    tradeTerm: normalized.tradeTerm,
    priceBasis: normalized.priceBasis,
    paymentDays: normalized.paymentDays,
    status: normalized.status,
    notes: normalized.notes,
    fileIds: normalized.fileIds,
    actorAuthUserId: actor.actorAuthUserId,
    actorDisplayName: actor.actorDisplayName ?? null,
    originApp: actor.originApp,
  }
}

export function toUpdateFolioContractInput(
  normalized: NormalizedContractEditorPayload,
  actor: { actorAuthUserId: string; actorDisplayName?: string | null; originApp: string },
): UpdateFolioContractInput {
  return {
    expectedVersion: normalized.expectedVersion!,
    title: normalized.title,
    contractKind: normalized.contractKind,
    documentNature: normalized.documentNature,
    ownEntityIds: normalized.ownEntityIds,
    counterpartyEntityIds: normalized.counterpartyEntityIds,
    partyRolesSummary: normalized.partyRolesSummary,
    customerGroupId: normalized.customerGroupId,
    parentContractId: normalized.parentContractId,
    addendumMode: normalized.addendumMode,
    effectiveBoundaryDate: normalized.effectiveBoundaryDate,
    parentTermsResolution: normalized.parentTermsResolution,
    amountDiscrepancyConfirmed: normalized.amountDiscrepancyConfirmed,
    amountDiscrepancyNote: normalized.amountDiscrepancyNote,
    settlementCycle: normalized.settlementCycle,
    reconciliationDay: normalized.reconciliationDay,
    reconciliationDaySecondary: normalized.reconciliationDaySecondary,
    paymentAnchor: normalized.paymentAnchor,
    productIds: normalized.productIds,
    productQuotas: normalized.productQuotas,
    signedDate: normalized.signedDate,
    effectiveDate: normalized.effectiveDate,
    expiryDate: normalized.expiryDate,
    currency: normalized.currency,
    totalAmount: normalized.totalAmount,
    commercialTermsScope: normalized.commercialTermsScope,
    taxBasis: normalized.taxBasis,
    tradeTerm: normalized.tradeTerm,
    priceBasis: normalized.priceBasis,
    paymentDays: normalized.paymentDays,
    status: normalized.status,
    notes: normalized.notes,
    fileIds: normalized.fileIds,
    actorAuthUserId: actor.actorAuthUserId,
    actorDisplayName: actor.actorDisplayName ?? null,
    originApp: actor.originApp,
  }
}

export async function loadContractEditorCatalogData(client: Queryable): Promise<ContractEditorCatalogData> {
  const [nextPreview, recordsRes, contractRowsRes, partyRowsRes] = await Promise.all([
    previewNextFolioContractCode(client),
    client.query<QueryResultRow & {
      id: string
      kind: string
      code: string | null
      fields: Record<string, unknown> | null
      availability: string | null
    }>(
      `SELECT id, kind, code, fields, availability
       FROM folio.records
       WHERE kind IN ('groups', 'entities', 'products')
       ORDER BY code ASC NULLS LAST, id ASC`,
    ),
    client
      .query<QueryResultRow & {
        id: string
        code: string
        title: string
        contract_kind: FolioContractKind
        document_nature: FolioDocumentNature
        status: string
        parent_contract_id: string | null
      }>(
        `SELECT id, code, title, contract_kind, document_nature, status, parent_contract_id
         FROM folio.contracts
         WHERE status <> 'deleted'
         ORDER BY updated_at DESC, code DESC`,
      )
      .catch(() => ({ rows: [] as Array<QueryResultRow & { id: string; code: string; title: string; contract_kind: FolioContractKind; document_nature: FolioDocumentNature; status: string; parent_contract_id: string | null }> })),
    client
      .query<QueryResultRow & { contract_id: string; entity_id: string; party_side: 'own' | 'counterparty' }>(
        `SELECT contract_id, entity_id, party_side FROM folio.contract_parties ORDER BY sort_order ASC`,
      )
      .catch(() => ({ rows: [] as Array<QueryResultRow & { contract_id: string; entity_id: string; party_side: 'own' | 'counterparty' }> })),
  ])

  const groups: ContractEditorGroupOption[] = []
  const entities: ContractEditorEntityOption[] = []
  const products: ContractEditorProductOption[] = []

  for (const row of recordsRes.rows) {
    const fields = (row.fields ?? {}) as Record<string, unknown>
    if (!isFolioRecordActive({ availability: row.availability ?? 'available', fields })) continue

    if (row.kind === 'groups') {
      const name = folioGroupName(fields)
      if (!name) continue
      groups.push({ id: row.id, code: row.code, name })
    } else if (row.kind === 'entities') {
      const name = folioEntityName(fields)
      if (!name) continue
      const roles = folioEntityRoles(fields)
      const supplierSubtypes = folioEntitySupplierSubtypes(fields)
      const compatUsage: string[] = []
      if (roles.includes('我方')) compatUsage.push('我方主体')
      if (roles.includes('客户') || roles.includes('供应商')) compatUsage.push('往来主体')
      entities.push({
        id: row.id,
        code: row.code,
        name,
        shortName: folioEntityShortName(fields),
        taxId: folioText(fields['税号']) || null,
        usage: compatUsage,
        roles,
        supplierSubtypes,
        groupIds: folioStringArray(fields['所属集团']),
      })
    } else if (row.kind === 'products') {
      const name = folioProductName(fields)
      if (!name) continue
      products.push({
        id: row.id,
        code: row.code,
        name,
        specification: extractFolioProductSpecification(fields),
        packageUnit: extractProductPackageUnitFromFields(fields),
        unitWeightKg: extractProductUnitWeightKgFromFields(fields),
      })
    }
  }

  const parentById = new Map(contractRowsRes.rows.map((r) => [r.id, r.parent_contract_id]))
  const depthOf = (id: string): number => {
    let depth = 1
    let curr = parentById.get(id) ?? null
    const seen = new Set<string>([id])
    while (curr && !seen.has(curr) && depth <= 10) {
      seen.add(curr)
      depth += 1
      curr = parentById.get(curr) ?? null
    }
    return depth
  }
  const ownByContract = new Map<string, string[]>()
  const cpByContract = new Map<string, string[]>()
  for (const pr of partyRowsRes.rows) {
    const targetMap = pr.party_side === 'own' ? ownByContract : cpByContract
    const list = targetMap.get(pr.contract_id) ?? []
    list.push(pr.entity_id)
    targetMap.set(pr.contract_id, list)
  }
  const parentContracts: ContractEditorParentOption[] = contractRowsRes.rows.map((r) => ({
    id: r.id,
    code: r.code,
    title: r.title,
    contractKind: r.contract_kind,
    documentNature: r.document_nature,
    status: r.status,
    parentContractId: r.parent_contract_id,
    depth: depthOf(r.id),
    maxDepth: CONTRACT_HIERARCHY_MAX_DEPTH,
    ownEntityIds: ownByContract.get(r.id) ?? [],
    counterpartyEntityIds: cpByContract.get(r.id) ?? [],
  }))

  return {
    nextCode: nextPreview.nextCode,
    nextSequence: nextPreview.nextSequence,
    currencies: ['CNY', 'USD', 'HKD', 'EUR'],
    groups,
    entities,
    products,
    parentContracts,
  }
}

function normalizeIdentityText(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .replace(/[\s()（）\-_.,，。]/gu, '')
    .toLowerCase()
}

function matchesEntityCandidate(
  entity: ContractEditorEntityOption,
  name: string | null | undefined,
  taxId: string | null | undefined,
): boolean {
  const normTax = normalizeIdentityText(taxId)
  if (normTax && entity.taxId && normalizeIdentityText(entity.taxId) === normTax) return true
  const normName = normalizeIdentityText(name)
  if (!normName) return false
  return normalizeIdentityText(entity.name) === normName || (Boolean(entity.shortName) && normalizeIdentityText(entity.shortName) === normName)
}

export function matchRecognizedContractEntities(
  recognition: ContractRecognitionPayload,
  entities: ContractEditorEntityOption[],
): {
  fields: ContractRecognitionPayload['fields']
  ownEntityId: string | null
  counterpartyEntityId: string | null
  customerGroupId: string | null
  swapped: boolean
} {
  const ownEntities = entities.filter((e) => e.usage.includes('我方主体'))
  const fields = { ...recognition.fields }
  let swapped = false

  const ownMatchesDirect = ownEntities.find((e) =>
    matchesEntityCandidate(e, fields.ownEntityName.value, fields.ownEntityTaxId.value),
  )
  const ownMatchesCounterparty = !ownMatchesDirect
    ? ownEntities.find((e) =>
        matchesEntityCandidate(e, fields.counterpartyName.value, fields.counterpartyTaxId.value),
      )
    : undefined

  if (!ownMatchesDirect && ownMatchesCounterparty) {
    swapped = true
    const origOwnName = fields.ownEntityName
    const origOwnTax = fields.ownEntityTaxId
    fields.ownEntityName = fields.counterpartyName
    fields.ownEntityTaxId = fields.counterpartyTaxId
    fields.counterpartyName = origOwnName
    fields.counterpartyTaxId = origOwnTax
  }

  const matchedOwn =
    ownMatchesDirect ??
    ownMatchesCounterparty ??
    entities.find((e) => matchesEntityCandidate(e, fields.ownEntityName.value, fields.ownEntityTaxId.value)) ??
    null

  const matchedCounterparty =
    entities.find(
      (e) =>
        e.id !== matchedOwn?.id &&
        matchesEntityCandidate(e, fields.counterpartyName.value, fields.counterpartyTaxId.value),
    ) ?? null

  return {
    fields,
    ownEntityId: matchedOwn?.id ?? null,
    counterpartyEntityId: matchedCounterparty?.id ?? null,
    customerGroupId: matchedCounterparty?.groupIds[0] ?? null,
    swapped,
  }
}

/**
 * Server-to-server HTTP relay client that calls Richer's internal contract-recognition
 * endpoint using `x-trada-internal-token`. Qwen API keys never leave Richer's process.
 */
export function createRicherContractRecognitionClient(options: {
  internalBaseUrl?: string | null
  internalToken?: string | null
  fetchImpl?: typeof fetch
  timeoutMs?: number
}): ContractRecognitionClient {
  const baseUrl = options.internalBaseUrl?.trim().replace(/\/+$/, '') || ''
  const token = options.internalToken?.trim() || ''
  const fetchImpl = options.fetchImpl ?? fetch
  const timeoutMs = options.timeoutMs ?? 120_000

  return {
    async getStatus(): Promise<ContractRecognitionStatus> {
      if (!baseUrl || !token) {
        return { available: false, visionReady: false, provider: 'qwen', model: null }
      }
      try {
        const res = await fetchImpl(`${baseUrl}/contract-recognition/status`, {
          method: 'GET',
          headers: { 'x-trada-internal-token': token, accept: 'application/json' },
          signal: AbortSignal.timeout(3_000),
        })
        if (!res.ok) {
          return { available: false, visionReady: false, provider: 'qwen', model: null }
        }
        const data = (await res.json()) as Partial<ContractRecognitionStatus>
        return {
          available: Boolean(data.available),
          visionReady: Boolean(data.visionReady),
          provider: 'qwen',
          model: typeof data.model === 'string' ? data.model : null,
        }
      } catch {
        return { available: false, visionReady: false, provider: 'qwen', model: null }
      }
    },

    async recognize(input): Promise<ContractRecognitionPayload> {
      if (!baseUrl || !token) {
        throw new ContractEditorValidationError('千问合同识别服务尚未配置', 503)
      }
      let response: Response
      try {
        response = await fetchImpl(`${baseUrl}/contract-recognition/recognize`, {
          method: 'POST',
          headers: {
            'x-trada-internal-token': token,
            'content-type': 'application/json',
            accept: 'application/json',
          },
          body: JSON.stringify(input),
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch {
        throw new ContractEditorValidationError('无法连接合同识别服务，请确认 Richer 服务可用或稍后重试', 503)
      }
      if (!response.ok) {
        let message = '合同识别失败，请稍后重试'
        try {
          const errBody = (await response.json()) as { message?: string }
          if (typeof errBody.message === 'string' && errBody.message.trim()) message = errBody.message
        } catch {
          // ignore
        }
        throw new ContractEditorValidationError(message, response.status >= 400 && response.status < 600 ? response.status : 502)
      }
      const data = (await response.json()) as { recognition?: ContractRecognitionPayload }
      if (!data.recognition) {
        throw new ContractEditorValidationError('合同识别服务未返回有效结果', 502)
      }
      return data.recognition
    },
  }
}
