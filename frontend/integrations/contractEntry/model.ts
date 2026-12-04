import { formatMoney, type DecimalInput } from '@trada/ui/format'
import type {
  AddendumMode,
  CommercialTermsScope,
  ContractEditorContract,
  ContractEditorFileRecord,
  ContractEditorSavePayload,
  ContractKind,
  ContractRecognitionResponse,
  Currency,
  DocumentNature,
  ParentTermsResolution,
  PaymentAnchor,
  PriceBasis,
  PricingMode,
  SettlementCycle,
  TaxBasis,
  TradeTerm,
} from './api'

export const ADDENDUM_MODE_OPTIONS: Array<{ value: AddendumMode; label: string }> = [
  { value: 'incremental', label: '增量追加（累加量/额）' },
  { value: 'override', label: '修订覆盖（变更未执行条款/量/价）' },
]

export const SETTLEMENT_CYCLE_OPTIONS: Array<{ value: SettlementCycle; label: string }> = [
  { value: 'prepaid', label: '先款后货' },
  { value: 'per_order', label: '逐单结算' },
  { value: 'weekly', label: '周结' },
  { value: 'semi_monthly', label: '半月结' },
  { value: 'monthly', label: '月结' },
]

export const PAYMENT_ANCHOR_OPTIONS: Array<{ value: PaymentAnchor; label: string }> = [
  { value: 'outbound_date', label: '提货/出库日起算' },
  { value: 'received_date', label: '签收日起算' },
  { value: 'reconciliation_date', label: '对账确认日起算' },
  { value: 'invoice_date', label: '开票日起算' },
]

export const MONTH_DAY_OPTIONS: Array<{ value: string; label: string }> = [
  ...Array.from({ length: 30 }, (_, i) => ({ value: String(i + 1), label: `每月 ${i + 1} 日` })),
  { value: '31', label: '每月末（31日/当月最后一日）' },
]

export const WEEKDAY_DAY_OPTIONS: Array<{ value: string; label: string }> = [
  { value: '1', label: '每周一' },
  { value: '2', label: '每周二' },
  { value: '3', label: '每周三' },
  { value: '4', label: '每周四' },
  { value: '5', label: '每周五' },
  { value: '6', label: '每周六' },
  { value: '7', label: '每周日' },
]

export const CONTRACT_KIND_OPTIONS: Array<{ value: ContractKind; label: string }> = [
  { value: 'purchase', label: '采购合同' },
  { value: 'sale', label: '销售合同' },
  { value: 'transport', label: '运输合同' },
  { value: 'tripartite', label: '三方协议' },
  { value: 'other', label: '合作/其他协议' },
]

export const DOCUMENT_NATURE_OPTIONS: Array<{ value: DocumentNature; label: string }> = [
  { value: 'formal', label: '正式合同' },
  { value: 'framework', label: '框架合同' },
  { value: 'addendum', label: '补充协议' },
  { value: 'quotation', label: '报价单' },
  { value: 'other', label: '其他' },
]

export const TAX_OPTIONS: Array<{ value: TaxBasis; label: string }> = [
  { value: 'tax_inclusive', label: '报价已含税' },
  { value: 'tax_exclusive', label: '报价未含税' },
]

export const STANDARD_TAX_RATE_OPTIONS = ['0', '1', '3', '6', '9', '13'].map((value) => ({
  value,
  label: `${value}%`,
}))

export const PRICE_OPTIONS: Array<{ value: PriceBasis; label: string }> = [
  { value: 'delivered', label: '到货价（含送到约定地点）' },
  { value: 'ex_works', label: '出厂价（运费另计）' },
]

export const TRADE_TERM_OPTIONS: Array<{ value: TradeTerm; label: string }> = [
  { value: 'DDP', label: 'DDP（完税后交货）' },
  { value: 'DAP', label: 'DAP（目的地交货）' },
  { value: 'DPU', label: 'DPU（卸货地交货）' },
  { value: 'CIF', label: 'CIF（成本、保险费加运费）' },
  { value: 'CFR', label: 'CFR（成本加运费）' },
  { value: 'CIP', label: 'CIP（运费、保险费付至）' },
  { value: 'CPT', label: 'CPT（运费付至）' },
  { value: 'FOB', label: 'FOB（船上交货）' },
  { value: 'FCA', label: 'FCA（货交承运人）' },
  { value: 'FAS', label: 'FAS（船边交货）' },
  { value: 'EXW', label: 'EXW（工厂交货）' },
]

export const COMMERCIAL_TERMS_SCOPE_OPTIONS: Array<{ value: CommercialTermsScope; label: string }> = [
  { value: 'unified', label: '整份合同统一' },
  { value: 'per_product', label: '按产品分别设置' },
]

export const DEFAULT_QUANTITY_UNIT_OPTIONS = ['吨', '千克', '箱', '桶', '瓶', '袋', '罐', '托盘', '车', '件'].map(
  (value) => ({ value, label: value }),
)

export const RECOGNITION_CONFIDENCE_LABELS: Record<'high' | 'medium' | 'low', string> = {
  high: '可信度高',
  medium: '建议复核',
  low: '重点复核',
}

export const RECOGNITION_FIELD_LABELS: Record<keyof ContractRecognitionResponse['recognition']['fields'], string> = {
  contractTitle: '合同名称',
  contractNumber: '合同编号',
  orderReference: '订单参考号',
  ownEntityName: '我方主体',
  ownEntityTaxId: '我方税号',
  counterpartyName: '签约相对方',
  counterpartyTaxId: '相对方税号',
  signedDate: '签署日期',
  effectiveDate: '生效日期',
  expiryDate: '到期日期',
  currency: '币种',
  quantity: '合同数量',
  quantityUnit: '数量单位',
  unitPrice: '合同单价',
  totalAmount: '合同总价',
  taxBasis: '当前报价是否含税',
  taxRate: '增值税率',
  priceBasis: '报价交付方式',
  paymentDays: '账期天数',
  executionStartDate: '履行开始日期',
  executionEndDate: '履行结束日期',
}

export const MAX_CONTRACT_FILE_BYTES = 10 * 1024 * 1024

export function tradeTermToPriceBasis(term: string): PriceBasis | null {
  if (!term) return null
  if (term === 'EXW' || term === 'FCA' || term === 'FAS' || term === 'FOB') return 'ex_works'
  return 'delivered'
}

export function counterpartyFieldLabel(kind: ContractKind): string {
  if (kind === 'purchase') return '供应商往来主体'
  if (kind === 'sale') return '客户往来主体'
  if (kind === 'transport') return '物流服务方'
  return '签约相对方'
}

export function paymentTermsLabel(kind: ContractKind): string {
  return kind === 'sale' ? '回款账期（天）' : '付款账期（天）'
}

export function formatContractEntryTabLabel(
  form: Pick<ContractFormState, 'title'>,
  options: {
    nextCode?: string | null
    sequence?: number
    fallbackPrefix?: string
  } = {},
): string {
  const title = form.title.trim()
  if (title) return title
  const nextCode = options.nextCode?.trim()
  const seq = options.sequence ?? 1
  if (nextCode) {
    return seq > 1 ? `${nextCode} #${seq}` : nextCode
  }
  const fallbackPrefix = options.fallbackPrefix ?? '新合同'
  return seq > 1 ? `${fallbackPrefix} #${seq}` : fallbackPrefix
}

export interface ContractLineDraft {
  key: string
  id?: string
  productId: string
  tierIndex: number
  tierLabel: string
  ratioPercent: string
  quantity: string
  quantityUnit: string
  unitWeightKg: string
  pricingMode: PricingMode
  unitPrice: string
  totalAmount: string
  taxRate: string
  taxBasis: string
  tradeTerm: string
  priceBasis: string
  paymentDays: string
}

export interface ContractFormState {
  title: string
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityId: string
  counterpartyEntityId: string
  customerGroupId: string
  parentContractId: string
  addendumMode: '' | AddendumMode
  effectiveBoundaryDate: string
  parentTermChoices: Record<string, 'parent' | 'self'>
  explicitTotalAmount: string
  amountDiscrepancyConfirmed: boolean
  amountDiscrepancyNote: string
  settlementCycle: '' | SettlementCycle
  reconciliationDay: string
  reconciliationDaySecondary: string
  paymentAnchor: '' | PaymentAnchor
  selectedRetroactiveExecutionIds: string[]
  signedDate: string
  effectiveDate: string
  expiryDate: string
  currency: '' | Currency
  commercialTermsScope: CommercialTermsScope
  taxBasis: string
  tradeTerm: string
  priceBasis: string
  paymentDays: string
  notes: string
  status: 'active' | 'archived'
  files: ContractEditorFileRecord[]
  lines: ContractLineDraft[]
}

let lineKeySeq = 1
export function createEmptyLine(defaults?: Partial<ContractLineDraft>): ContractLineDraft {
  return {
    key: `line-${lineKeySeq++}`,
    productId: '',
    tierIndex: 0,
    tierLabel: '',
    ratioPercent: '',
    quantity: '',
    quantityUnit: '箱',
    unitWeightKg: '',
    pricingMode: 'unit_price',
    unitPrice: '',
    totalAmount: '',
    taxRate: '',
    taxBasis: '',
    tradeTerm: '',
    priceBasis: '',
    paymentDays: '',
    ...defaults,
  }
}

export function createEmptyContractForm(initialKind: ContractKind = 'purchase'): ContractFormState {
  return {
    title: '',
    contractKind: initialKind,
    documentNature: 'formal',
    ownEntityId: '',
    counterpartyEntityId: '',
    customerGroupId: '',
    parentContractId: '',
    addendumMode: '',
    effectiveBoundaryDate: '',
    parentTermChoices: {},
    explicitTotalAmount: '',
    amountDiscrepancyConfirmed: false,
    amountDiscrepancyNote: '',
    settlementCycle: '',
    reconciliationDay: '',
    reconciliationDaySecondary: '',
    paymentAnchor: '',
    selectedRetroactiveExecutionIds: [],
    signedDate: '',
    effectiveDate: '',
    expiryDate: '',
    currency: '',
    commercialTermsScope: 'unified',
    taxBasis: '',
    tradeTerm: '',
    priceBasis: '',
    paymentDays: '',
    notes: '',
    status: 'active',
    files: [],
    lines: [createEmptyLine()],
  }
}

export function formStateFromContract(contract: ContractEditorContract): ContractFormState {
  const lines: ContractLineDraft[] =
    contract.productQuotas.length > 0
      ? contract.productQuotas.map((q) => ({
          key: `line-${q.id || lineKeySeq++}`,
          id: q.id,
          productId: q.productId,
          tierIndex: q.tierIndex ?? 0,
          tierLabel: q.tierLabel ?? '',
          ratioPercent: q.ratioPercent != null ? String(q.ratioPercent) : '',
          quantity: q.agreedQuantity != null ? String(q.agreedQuantity) : '',
          quantityUnit: q.agreedUnit ?? '箱',
          unitWeightKg: q.unitWeightKg != null ? String(q.unitWeightKg) : '',
          pricingMode: q.pricingMode ?? 'unit_price',
          unitPrice: q.unitPrice != null ? String(q.unitPrice) : '',
          totalAmount: q.lineTotalAmount != null ? String(q.lineTotalAmount) : '',
          taxRate: q.taxRate != null ? String(q.taxRate) : '',
          taxBasis: q.taxBasis ?? contract.taxBasis ?? '',
          tradeTerm: q.tradeTerm ?? contract.tradeTerm ?? '',
          priceBasis: q.priceBasis ?? contract.priceBasis ?? '',
          paymentDays: q.paymentDays != null ? String(q.paymentDays) : contract.paymentDays != null ? String(contract.paymentDays) : '',
        }))
      : [createEmptyLine()]

  const parentTermChoices: Record<string, 'parent' | 'self'> = {}
  if (contract.parentTermsResolution?.headerResolutions) {
    for (const [k, v] of Object.entries(contract.parentTermsResolution.headerResolutions)) {
      if (v.source === 'parent' || v.source === 'self') parentTermChoices[`header:${k}`] = v.source
    }
  }

  return {
    title: contract.title ?? '',
    contractKind: contract.contractKind,
    documentNature: contract.documentNature,
    ownEntityId: contract.ownEntityIds[0] ?? '',
    counterpartyEntityId: contract.counterpartyEntityIds[0] ?? '',
    customerGroupId: contract.customerGroupId ?? '',
    parentContractId: contract.parentContractId ?? '',
    addendumMode: contract.addendumMode ?? '',
    effectiveBoundaryDate: contract.effectiveBoundaryDate ?? '',
    parentTermChoices,
    explicitTotalAmount: contract.totalAmount != null ? String(contract.totalAmount) : '',
    amountDiscrepancyConfirmed: Boolean(contract.amountDiscrepancyConfirmed),
    amountDiscrepancyNote: contract.amountDiscrepancyNote ?? '',
    settlementCycle: contract.settlementCycle ?? '',
    reconciliationDay: contract.reconciliationDay != null ? String(contract.reconciliationDay) : '',
    reconciliationDaySecondary:
      contract.reconciliationDaySecondary != null ? String(contract.reconciliationDaySecondary) : '',
    paymentAnchor: contract.paymentAnchor ?? '',
    selectedRetroactiveExecutionIds: [],
    signedDate: contract.signedDate ?? '',
    effectiveDate: contract.effectiveDate ?? '',
    expiryDate: contract.expiryDate ?? '',
    currency: contract.currency ?? '',
    commercialTermsScope: contract.commercialTermsScope ?? 'unified',
    taxBasis: contract.taxBasis ?? '',
    tradeTerm: contract.tradeTerm ?? '',
    priceBasis: contract.priceBasis ?? '',
    paymentDays: contract.paymentDays != null ? String(contract.paymentDays) : '',
    notes: contract.notes ?? '',
    status: contract.status === 'archived' || contract.preDeleteStatus === 'archived' ? 'archived' : 'active',
    files: contract.files ?? [],
    lines,
  }
}

export function formStateFromDraftPayload(payload: Record<string, unknown>): ContractFormState {
  const base = createEmptyContractForm(
    payload.contractKind === 'sale' ||
      payload.contractKind === 'transport' ||
      payload.contractKind === 'tripartite' ||
      payload.contractKind === 'other'
      ? payload.contractKind
      : 'purchase',
  )
  const str = (key: string, fallback = '') => (typeof payload[key] === 'string' ? (payload[key] as string) : fallback)
  const rawLines = Array.isArray(payload.lines) ? payload.lines : []
  const lines = rawLines
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) =>
      createEmptyLine({
        productId: typeof item.productId === 'string' ? item.productId : '',
        quantity: typeof item.quantity === 'string' ? item.quantity : '',
        quantityUnit: typeof item.quantityUnit === 'string' ? item.quantityUnit : '箱',
        unitWeightKg: typeof item.unitWeightKg === 'string' ? item.unitWeightKg : '',
        pricingMode: item.pricingMode === 'total_amount' ? 'total_amount' : 'unit_price',
        unitPrice: typeof item.unitPrice === 'string' ? item.unitPrice : '',
        totalAmount: typeof item.totalAmount === 'string' ? item.totalAmount : '',
        taxRate: typeof item.taxRate === 'string' ? item.taxRate : '13',
        taxBasis: typeof item.taxBasis === 'string' ? item.taxBasis : 'tax_inclusive',
        tradeTerm: typeof item.tradeTerm === 'string' ? item.tradeTerm : '',
        priceBasis: typeof item.priceBasis === 'string' ? item.priceBasis : 'delivered',
        paymentDays: typeof item.paymentDays === 'string' ? item.paymentDays : '',
      }),
    )

  const files = Array.isArray(payload.files)
    ? payload.files.filter(
        (item): item is ContractEditorFileRecord =>
          Boolean(item && typeof item === 'object' && typeof (item as ContractEditorFileRecord).id === 'string'),
      )
    : []

  const legacyOrig = str('originalContractNumber').trim()
  const rawDraftTitle = str('title').trim()
  const mergedDraftTitle =
    legacyOrig && rawDraftTitle && !rawDraftTitle.toLowerCase().includes(legacyOrig.toLowerCase())
      ? `${rawDraftTitle} ${legacyOrig}`
      : rawDraftTitle || legacyOrig

  return {
    ...base,
    title: mergedDraftTitle,
    documentNature: (['formal', 'framework', 'addendum', 'quotation', 'other'].includes(str('documentNature'))
      ? str('documentNature')
      : 'formal') as DocumentNature,
    ownEntityId: str('ownEntityId'),
    counterpartyEntityId: str('counterpartyEntityId'),
    customerGroupId: str('customerGroupId'),
    signedDate: str('signedDate'),
    effectiveDate: str('effectiveDate'),
    expiryDate: str('expiryDate'),
    currency: (['CNY', 'USD', 'HKD', 'EUR'].includes(str('currency')) ? str('currency') : '') as '' | Currency,
    commercialTermsScope: str('commercialTermsScope') === 'per_product' ? 'per_product' : 'unified',
    taxBasis: str('taxBasis'),
    tradeTerm: str('tradeTerm'),
    priceBasis: str('priceBasis'),
    paymentDays: str('paymentDays'),
    parentContractId: str('parentContractId'),
    addendumMode: (str('addendumMode') === 'incremental' || str('addendumMode') === 'override'
      ? str('addendumMode')
      : '') as '' | AddendumMode,
    effectiveBoundaryDate: str('effectiveBoundaryDate'),
    settlementCycle: (['prepaid', 'per_order', 'weekly', 'semi_monthly', 'monthly'].includes(str('settlementCycle'))
      ? str('settlementCycle')
      : '') as '' | SettlementCycle,
    reconciliationDay: str('reconciliationDay'),
    reconciliationDaySecondary: str('reconciliationDaySecondary'),
    paymentAnchor: (['outbound_date', 'received_date', 'reconciliation_date', 'invoice_date'].includes(str('paymentAnchor'))
      ? str('paymentAnchor')
      : '') as '' | PaymentAnchor,
    explicitTotalAmount: str('explicitTotalAmount'),
    amountDiscrepancyConfirmed: Boolean(payload.amountDiscrepancyConfirmed),
    amountDiscrepancyNote: str('amountDiscrepancyNote'),
    notes: str('notes'),
    files,
    lines: lines.length ? lines : [createEmptyLine()],
  }
}

export function isContractFormMeaningful(form: ContractFormState): boolean {
  if (
    form.title.trim() ||
    form.ownEntityId ||
    form.counterpartyEntityId ||
    form.signedDate ||
    form.effectiveDate ||
    form.expiryDate ||
    form.notes.trim() ||
    form.files.length > 0
  ) {
    return true
  }
  return form.lines.some((line) => Boolean(line.productId || line.quantity.trim() || line.unitPrice.trim() || line.totalAmount.trim()))
}

interface ParsedPositiveDecimal {
  digits: bigint
  scale: number
}

function parseUnsignedDecimal(raw: string): ParsedPositiveDecimal | null {
  const trimmed = raw.trim()
  const match = /^(\d+)(?:\.(\d+))?$/.exec(trimmed)
  if (!match) return null
  const frac = match[2] ?? ''
  return {
    digits: BigInt(match[1] + frac),
    scale: frac.length,
  }
}

function roundRationalToNearest(numerator: bigint, denominator: bigint): bigint {
  return (numerator * 2n + denominator) / (2n * denominator)
}

function minorUnitsToNumber(minor: bigint): number {
  const negative = minor < 0n
  const abs = (negative ? -minor : minor).toString().padStart(3, '0')
  const whole = abs.slice(0, -2)
  const frac = abs.slice(-2)
  return Number(`${negative ? '-' : ''}${whole}.${frac}`)
}

function computeContractLineSubtotalMinor(line: {
  quantity: string
  pricingMode: PricingMode
  unitPrice: string
  totalAmount: string
}): bigint | null {
  if (line.pricingMode === 'total_amount') {
    const parsed = parseUnsignedDecimal(line.totalAmount)
    if (!parsed) return null
    return roundRationalToNearest(parsed.digits * 100n, 10n ** BigInt(parsed.scale))
  }
  const qty = parseUnsignedDecimal(line.quantity)
  const price = parseUnsignedDecimal(line.unitPrice)
  if (!qty || !price || qty.digits <= 0n) return null
  return roundRationalToNearest(
    qty.digits * price.digits * 100n,
    10n ** BigInt(qty.scale + price.scale),
  )
}

export function computeContractLineSubtotal(line: {
  quantity: string
  pricingMode: PricingMode
  unitPrice: string
  totalAmount: string
}): number | null {
  const minor = computeContractLineSubtotalMinor(line)
  return minor === null ? null : minorUnitsToNumber(minor)
}

export function computeContractLinesTaxSummary(
  lines: Array<{
    quantity: string
    pricingMode: PricingMode
    unitPrice: string
    totalAmount: string
    taxRate?: string
    taxBasis?: string
  }>,
  fallbackTaxBasis: string,
  perProduct: boolean,
): {
  total: number | null
  taxInclusiveTotal: number | null
  taxExclusiveTotal: number | null
  taxBasis: 'tax_inclusive' | 'tax_exclusive' | 'mixed'
  pricedLineCount: number
} {
  const defaultBasis = fallbackTaxBasis === 'tax_exclusive' ? ('tax_exclusive' as const) : ('tax_inclusive' as const)
  let rawMinorSum = 0n
  let inclNum = 0n
  let inclDen = 1n
  let exclNum = 0n
  let exclDen = 1n
  let pricedLineCount = 0
  let missingRateForIncl = false
  let missingRateForExcl = false
  const bases = new Set<'tax_inclusive' | 'tax_exclusive'>()

  const addFraction = (aNum: bigint, aDen: bigint, bNum: bigint, bDen: bigint): [bigint, bigint] => [
    aNum * bDen + bNum * aDen,
    aDen * bDen,
  ]

  for (const line of lines) {
    const subtotalMinor = computeContractLineSubtotalMinor(line)
    if (subtotalMinor === null) continue
    pricedLineCount += 1
    rawMinorSum += subtotalMinor
    const effectiveBasis =
      (perProduct ? line.taxBasis || defaultBasis : defaultBasis) === 'tax_exclusive'
        ? ('tax_exclusive' as const)
        : ('tax_inclusive' as const)
    bases.add(effectiveBasis)

    const parsedRate = parseUnsignedDecimal(line.taxRate ?? '')
    const rateTenPow = parsedRate ? 10n ** BigInt(parsedRate.scale) : 1n
    const validRate = parsedRate && parsedRate.digits <= 100n * rateTenPow ? parsedRate : null

    if (effectiveBasis === 'tax_inclusive') {
      ;[inclNum, inclDen] = addFraction(inclNum, inclDen, subtotalMinor, 1n)
      if (validRate !== null) {
        const base = 100n * rateTenPow
        ;[exclNum, exclDen] = addFraction(exclNum, exclDen, subtotalMinor * base, base + validRate.digits)
      } else {
        missingRateForExcl = true
      }
    } else {
      ;[exclNum, exclDen] = addFraction(exclNum, exclDen, subtotalMinor, 1n)
      if (validRate !== null) {
        const base = 100n * rateTenPow
        ;[inclNum, inclDen] = addFraction(inclNum, inclDen, subtotalMinor * (base + validRate.digits), base)
      } else {
        missingRateForIncl = true
      }
    }
  }

  if (pricedLineCount === 0) {
    return {
      total: null,
      taxInclusiveTotal: null,
      taxExclusiveTotal: null,
      taxBasis: defaultBasis,
      pricedLineCount: 0,
    }
  }

  const taxInclusiveTotal = missingRateForIncl
    ? null
    : minorUnitsToNumber(roundRationalToNearest(inclNum, inclDen))
  const taxExclusiveTotal = missingRateForExcl
    ? null
    : minorUnitsToNumber(roundRationalToNearest(exclNum, exclDen))

  if (bases.size > 1) {
    return {
      total: taxInclusiveTotal,
      taxInclusiveTotal,
      taxExclusiveTotal,
      taxBasis: 'mixed',
      pricedLineCount,
    }
  }

  return {
    total: minorUnitsToNumber(rawMinorSum),
    taxInclusiveTotal,
    taxExclusiveTotal,
    taxBasis: [...bases][0]!,
    pricedLineCount,
  }
}

export function formatMoneyAmount(
  amount: DecimalInput,
  currency: Currency | string | null | undefined,
): string {
  return formatMoney(amount, { currency })
}

function parseOptionalNumber(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const num = Number(trimmed)
  return Number.isFinite(num) ? num : null
}

export interface ParentTermDiffRow {
  key: string
  fieldKey: string
  label: string
  parentRaw: string | null
  parentDisplay: string
  selfRaw: string | null
  selfDisplay: string
  /** True when both parent and self have explicit values that differ -> MUST be manually resolved before submit. */
  isConflict: boolean
  /** True when self is empty and parent has a value -> defaults to inheriting parent unless user switches to self. */
  isInheritable: boolean
  choice: 'parent' | 'self' | null
}

function formatTermDisplay(fieldKey: string, value: string | null): string {
  if (value === null || value === '') return '未约定'
  if (fieldKey === 'taxBasis') return value === 'tax_inclusive' ? '含税' : '未税'
  if (fieldKey === 'priceBasis') return value === 'delivered' ? '到货价' : '出厂价'
  if (fieldKey === 'paymentDays') return value === '0' ? '0 天（现结）' : `${value} 天`
  if (fieldKey === 'settlementCycle') {
    return SETTLEMENT_CYCLE_OPTIONS.find((o) => o.value === value)?.label ?? value
  }
  if (fieldKey === 'paymentAnchor') {
    return PAYMENT_ANCHOR_OPTIONS.find((o) => o.value === value)?.label ?? value
  }
  if (fieldKey === 'reconciliationDay' || fieldKey === 'reconciliationDaySecondary') {
    return value === '31' ? '月末' : `${value} 日`
  }
  return value
}

export function computeParentTermDiffs(
  form: ContractFormState,
  parent: ContractEditorContract | null,
): ParentTermDiffRow[] {
  if (!parent) return []
  const specs: Array<{ fieldKey: string; label: string; parentRaw: string | null; selfRaw: string | null }> = [
    { fieldKey: 'currency', label: '结算币种', parentRaw: parent.currency ?? null, selfRaw: form.currency || null },
    { fieldKey: 'taxBasis', label: '含税口径', parentRaw: parent.taxBasis ?? null, selfRaw: form.taxBasis || null },
    { fieldKey: 'tradeTerm', label: '贸易术语', parentRaw: parent.tradeTerm ?? null, selfRaw: form.tradeTerm || null },
    { fieldKey: 'priceBasis', label: '交付价格基准', parentRaw: parent.priceBasis ?? null, selfRaw: form.priceBasis || null },
    {
      fieldKey: 'paymentDays',
      label: '账期天数',
      parentRaw: parent.paymentDays !== null && parent.paymentDays !== undefined ? String(parent.paymentDays) : null,
      selfRaw: form.paymentDays.trim() !== '' ? form.paymentDays.trim() : null,
    },
    {
      fieldKey: 'settlementCycle',
      label: '结算对账周期',
      parentRaw: parent.settlementCycle ?? null,
      selfRaw: form.settlementCycle || null,
    },
    {
      fieldKey: 'reconciliationDay',
      label: '主对账日',
      parentRaw: parent.reconciliationDay !== null && parent.reconciliationDay !== undefined ? String(parent.reconciliationDay) : null,
      selfRaw: form.reconciliationDay.trim() !== '' ? form.reconciliationDay.trim() : null,
    },
    {
      fieldKey: 'paymentAnchor',
      label: '账期起算点',
      parentRaw: parent.paymentAnchor ?? null,
      selfRaw: form.paymentAnchor || null,
    },
  ]

  const rows: ParentTermDiffRow[] = []
  for (const s of specs) {
    if (s.parentRaw === null && s.selfRaw === null) continue
    if (s.parentRaw === s.selfRaw) continue
    const key = `header:${s.fieldKey}`
    const isInheritable = s.selfRaw === null && s.parentRaw !== null
    const isConflict = s.selfRaw !== null && s.parentRaw !== null && s.selfRaw !== s.parentRaw
    if (!isInheritable && !isConflict) continue
    const savedChoice = form.parentTermChoices[key] ?? null
    rows.push({
      key,
      fieldKey: s.fieldKey,
      label: s.label,
      parentRaw: s.parentRaw,
      parentDisplay: formatTermDisplay(s.fieldKey, s.parentRaw),
      selfRaw: s.selfRaw,
      selfDisplay: formatTermDisplay(s.fieldKey, s.selfRaw),
      isConflict,
      isInheritable,
      choice: savedChoice ?? (isInheritable ? 'parent' : null),
    })
  }
  return rows
}

export function formatFormScheduleSummary(form: Pick<ContractFormState, 'settlementCycle' | 'reconciliationDay' | 'reconciliationDaySecondary' | 'paymentAnchor' | 'paymentDays'>): string | null {
  const parts: string[] = []
  if (form.settlementCycle) {
    const cycleLabel = SETTLEMENT_CYCLE_OPTIONS.find((o) => o.value === form.settlementCycle)?.label ?? form.settlementCycle
    parts.push(cycleLabel)
    if (form.settlementCycle === 'monthly' && form.reconciliationDay) {
      parts.push(form.reconciliationDay === '31' ? '每月末对账' : `每月 ${form.reconciliationDay} 日对账`)
    } else if (form.settlementCycle === 'semi_monthly' && form.reconciliationDay) {
      const d1 = form.reconciliationDay === '31' ? '月末' : `${form.reconciliationDay} 日`
      const d2 = form.reconciliationDaySecondary ? (form.reconciliationDaySecondary === '31' ? '月末' : `${form.reconciliationDaySecondary} 日`) : null
      parts.push(d2 ? `每月 ${d1} / ${d2} 对账` : `每月 ${d1} 对账`)
    } else if (form.settlementCycle === 'weekly' && form.reconciliationDay) {
      const wd = WEEKDAY_DAY_OPTIONS.find((o) => o.value === form.reconciliationDay)?.label ?? `周${form.reconciliationDay}`
      parts.push(`${wd}对账`)
    }
  }
  if (form.paymentDays.trim() !== '') {
    const anchorPrefix = form.paymentAnchor
      ? { outbound_date: '提货后', received_date: '签收后', reconciliation_date: '对账后', invoice_date: '开票后' }[form.paymentAnchor]
      : ''
    parts.push(form.paymentDays.trim() === '0' ? `${anchorPrefix}当日现结` : `${anchorPrefix} ${form.paymentDays.trim()} 天结款`.trim())
  }
  return parts.length > 0 ? parts.join(' · ') : null
}

export function buildSavePayload(
  form: ContractFormState,
  options: {
    draftId?: string | null
    expectedVersion?: number
    includeStatus?: boolean
    parentContract?: ContractEditorContract | null
  } = {},
): ContractEditorSavePayload {
  const isPerProduct = form.commercialTermsScope === 'per_product'
  const validLines = form.lines.filter((line) => Boolean(line.productId.trim()))

  // Apply Copy-on-Confirm parent term resolution so chosen parent values materialize directly onto child columns
  const parent = form.parentContractId ? (options.parentContract ?? null) : null
  const diffs = computeParentTermDiffs(form, parent)
  const resolvedHeader: Record<string, string | null> = {
    currency: form.currency || null,
    taxBasis: form.taxBasis || null,
    tradeTerm: form.tradeTerm || null,
    priceBasis: form.priceBasis || null,
    paymentDays: form.paymentDays.trim() !== '' ? form.paymentDays.trim() : null,
    settlementCycle: form.settlementCycle || null,
    reconciliationDay: form.reconciliationDay.trim() !== '' ? form.reconciliationDay.trim() : null,
    reconciliationDaySecondary: form.reconciliationDaySecondary.trim() !== '' ? form.reconciliationDaySecondary.trim() : null,
    paymentAnchor: form.paymentAnchor || null,
  }
  let parentTermsResolution: ParentTermsResolution | null = null
  if (parent && diffs.length > 0) {
    const headerResolutions: ParentTermsResolution['headerResolutions'] = {}
    for (const d of diffs) {
      const chosen = d.choice ?? (d.isInheritable ? 'parent' : 'self')
      const eff = chosen === 'parent' ? d.parentRaw : d.selfRaw
      resolvedHeader[d.fieldKey] = eff
      headerResolutions[d.fieldKey] = {
        source: chosen,
        parentValue: d.parentRaw,
        selfDraftValue: d.selfRaw,
        effectiveValue: eff,
      }
    }
    parentTermsResolution = {
      parentContractId: parent.id,
      confirmedAt: new Date().toISOString(),
      confirmedByUserId: '',
      headerResolutions,
      lineResolutions: [],
    }
  }

  const effCurrency = (resolvedHeader.currency as Currency | null) ?? null
  const effTaxBasis =
    resolvedHeader.taxBasis === 'tax_inclusive' || resolvedHeader.taxBasis === 'tax_exclusive'
      ? (resolvedHeader.taxBasis as TaxBasis)
      : null
  const effTradeTerm = resolvedHeader.tradeTerm ? (resolvedHeader.tradeTerm as TradeTerm) : null
  const effPriceBasis =
    resolvedHeader.priceBasis === 'delivered' || resolvedHeader.priceBasis === 'ex_works'
      ? (resolvedHeader.priceBasis as PriceBasis)
      : null
  const effPaymentDays = resolvedHeader.paymentDays !== null ? parseOptionalNumber(resolvedHeader.paymentDays) : null
  const effSettlementCycle = (resolvedHeader.settlementCycle as SettlementCycle | null) ?? null
  const effReconciliationDay =
    resolvedHeader.reconciliationDay !== null ? parseOptionalNumber(resolvedHeader.reconciliationDay) : null
  const effReconciliationDaySecondary =
    effSettlementCycle === 'semi_monthly' && resolvedHeader.reconciliationDaySecondary !== null
      ? parseOptionalNumber(resolvedHeader.reconciliationDaySecondary)
      : null
  const effPaymentAnchor = (resolvedHeader.paymentAnchor as PaymentAnchor | null) ?? null

  return {
    title: form.title.trim(),
    contractKind: form.contractKind,
    documentNature: form.documentNature,
    ownEntityIds: form.ownEntityId ? [form.ownEntityId] : [],
    counterpartyEntityIds: form.counterpartyEntityId ? [form.counterpartyEntityId] : [],
    customerGroupId: form.customerGroupId || null,
    parentContractId: form.parentContractId || null,
    addendumMode: form.documentNature === 'addendum' && form.addendumMode ? form.addendumMode : null,
    effectiveBoundaryDate: form.effectiveBoundaryDate || null,
    parentTermsResolution,
    totalAmount: parseOptionalNumber(form.explicitTotalAmount),
    amountDiscrepancyConfirmed: form.amountDiscrepancyConfirmed,
    amountDiscrepancyNote: form.amountDiscrepancyNote.trim() || null,
    settlementCycle: effSettlementCycle,
    reconciliationDay: effReconciliationDay,
    reconciliationDaySecondary: effReconciliationDaySecondary,
    paymentAnchor: effPaymentAnchor,
    recalculateInTransitExecutionIds: form.selectedRetroactiveExecutionIds,
    signedDate: form.signedDate || null,
    effectiveDate: form.effectiveDate || null,
    expiryDate: form.expiryDate || null,
    currency: effCurrency,
    commercialTermsScope: form.commercialTermsScope,
    taxBasis: effTaxBasis,
    tradeTerm: effTradeTerm,
    priceBasis: effPriceBasis,
    paymentDays: effPaymentDays,
    ...(options.includeStatus ? { status: form.status } : {}),
    notes: form.notes.trim() || null,
    fileIds: form.files.map((f) => f.id),
    ...(options.draftId ? { draftId: options.draftId } : {}),
    ...(options.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {}),
    lines: validLines.map((line) => ({
      ...(line.id ? { id: line.id } : {}),
      productId: line.productId,
      tierIndex: line.tierIndex,
      tierLabel: line.tierLabel.trim() || null,
      ratioPercent: parseOptionalNumber(line.ratioPercent),
      agreedQuantity: parseOptionalNumber(line.quantity),
      agreedUnit: line.quantityUnit.trim() || null,
      unitWeightKg: parseOptionalNumber(line.unitWeightKg),
      pricingMode: line.pricingMode,
      unitPrice: line.pricingMode === 'unit_price' ? parseOptionalNumber(line.unitPrice) : null,
      lineTotalAmount: line.pricingMode === 'total_amount' ? parseOptionalNumber(line.totalAmount) : null,
      taxRate: parseOptionalNumber(line.taxRate),
      taxBasis: isPerProduct
        ? (line.taxBasis === 'tax_inclusive' || line.taxBasis === 'tax_exclusive' ? line.taxBasis : null)
        : effTaxBasis,
      tradeTerm: isPerProduct
        ? (line.tradeTerm ? (line.tradeTerm as TradeTerm) : null)
        : effTradeTerm,
      priceBasis: isPerProduct
        ? (line.priceBasis === 'delivered' || line.priceBasis === 'ex_works' ? line.priceBasis : null)
        : effPriceBasis,
      paymentDays: isPerProduct ? parseOptionalNumber(line.paymentDays) : effPaymentDays,
    })),
  }
}
