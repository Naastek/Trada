import { formatMoney, type DecimalInput } from '@trada/ui/format'
import type {
  CommercialTermsScope,
  ContractEditorContract,
  ContractEditorFileRecord,
  ContractEditorSavePayload,
  ContractKind,
  ContractRecognitionResponse,
  Currency,
  DocumentNature,
  PriceBasis,
  PricingMode,
  TaxBasis,
  TradeTerm,
} from './api'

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
  contractNumber: '合同原编号',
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
  form: Pick<ContractFormState, 'title' | 'originalContractNumber'>,
  options: {
    nextCode?: string | null
    sequence?: number
    fallbackPrefix?: string
  } = {},
): string {
  const title = form.title.trim()
  if (title) return title
  const originalNo = form.originalContractNumber.trim()
  if (originalNo) return originalNo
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
  productId: string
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
  originalContractNumber: string
  contractKind: ContractKind
  documentNature: DocumentNature
  ownEntityId: string
  counterpartyEntityId: string
  customerGroupId: string
  signedDate: string
  effectiveDate: string
  expiryDate: string
  currency: Currency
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
    quantity: '',
    quantityUnit: '箱',
    unitWeightKg: '',
    pricingMode: 'unit_price',
    unitPrice: '',
    totalAmount: '',
    taxRate: '13',
    taxBasis: 'tax_inclusive',
    tradeTerm: '',
    priceBasis: 'delivered',
    paymentDays: '',
    ...defaults,
  }
}

export function createEmptyContractForm(initialKind: ContractKind = 'purchase'): ContractFormState {
  return {
    title: '',
    originalContractNumber: '',
    contractKind: initialKind,
    documentNature: 'formal',
    ownEntityId: '',
    counterpartyEntityId: '',
    customerGroupId: '',
    signedDate: '',
    effectiveDate: '',
    expiryDate: '',
    currency: 'CNY',
    commercialTermsScope: 'unified',
    taxBasis: 'tax_inclusive',
    tradeTerm: '',
    priceBasis: 'delivered',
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
          productId: q.productId,
          quantity: q.agreedQuantity != null ? String(q.agreedQuantity) : '',
          quantityUnit: q.agreedUnit ?? '箱',
          unitWeightKg: q.unitWeightKg != null ? String(q.unitWeightKg) : '',
          pricingMode: q.pricingMode ?? 'unit_price',
          unitPrice: q.unitPrice != null ? String(q.unitPrice) : '',
          totalAmount: q.lineTotalAmount != null ? String(q.lineTotalAmount) : '',
          taxRate: q.taxRate != null ? String(q.taxRate) : '',
          taxBasis: q.taxBasis ?? contract.taxBasis ?? 'tax_inclusive',
          tradeTerm: q.tradeTerm ?? contract.tradeTerm ?? '',
          priceBasis: q.priceBasis ?? contract.priceBasis ?? 'delivered',
          paymentDays: q.paymentDays != null ? String(q.paymentDays) : contract.paymentDays != null ? String(contract.paymentDays) : '',
        }))
      : [createEmptyLine()]

  return {
    title: contract.title ?? '',
    originalContractNumber: contract.originalContractNumber ?? '',
    contractKind: contract.contractKind,
    documentNature: contract.documentNature,
    ownEntityId: contract.ownEntityIds[0] ?? '',
    counterpartyEntityId: contract.counterpartyEntityIds[0] ?? '',
    customerGroupId: contract.customerGroupId ?? '',
    signedDate: contract.signedDate ?? '',
    effectiveDate: contract.effectiveDate ?? '',
    expiryDate: contract.expiryDate ?? '',
    currency: contract.currency ?? 'CNY',
    commercialTermsScope: contract.commercialTermsScope ?? 'unified',
    taxBasis: contract.taxBasis ?? 'tax_inclusive',
    tradeTerm: contract.tradeTerm ?? '',
    priceBasis: contract.priceBasis ?? 'delivered',
    paymentDays: contract.paymentDays != null ? String(contract.paymentDays) : '',
    notes: contract.notes ?? '',
    status: contract.status,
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

  return {
    ...base,
    title: str('title'),
    originalContractNumber: str('originalContractNumber'),
    documentNature: (['formal', 'framework', 'addendum', 'quotation', 'other'].includes(str('documentNature'))
      ? str('documentNature')
      : 'formal') as DocumentNature,
    ownEntityId: str('ownEntityId'),
    counterpartyEntityId: str('counterpartyEntityId'),
    customerGroupId: str('customerGroupId'),
    signedDate: str('signedDate'),
    effectiveDate: str('effectiveDate'),
    expiryDate: str('expiryDate'),
    currency: (['CNY', 'USD', 'HKD', 'EUR'].includes(str('currency')) ? str('currency') : 'CNY') as Currency,
    commercialTermsScope: str('commercialTermsScope') === 'per_product' ? 'per_product' : 'unified',
    taxBasis: str('taxBasis', 'tax_inclusive'),
    tradeTerm: str('tradeTerm'),
    priceBasis: str('priceBasis', 'delivered'),
    paymentDays: str('paymentDays'),
    notes: str('notes'),
    files,
    lines: lines.length ? lines : [createEmptyLine()],
  }
}

export function isContractFormMeaningful(form: ContractFormState): boolean {
  if (
    form.title.trim() ||
    form.originalContractNumber.trim() ||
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

export function buildSavePayload(
  form: ContractFormState,
  options: { draftId?: string | null; expectedVersion?: number; includeStatus?: boolean } = {},
): ContractEditorSavePayload {
  const isPerProduct = form.commercialTermsScope === 'per_product'
  const validLines = form.lines.filter((line) => Boolean(line.productId.trim()))

  return {
    title: form.title.trim(),
    originalContractNumber: form.originalContractNumber.trim() || null,
    contractKind: form.contractKind,
    documentNature: form.documentNature,
    ownEntityIds: form.ownEntityId ? [form.ownEntityId] : [],
    counterpartyEntityIds: form.counterpartyEntityId ? [form.counterpartyEntityId] : [],
    customerGroupId: form.customerGroupId || null,
    signedDate: form.signedDate || null,
    effectiveDate: form.effectiveDate || null,
    expiryDate: form.expiryDate || null,
    currency: form.currency,
    commercialTermsScope: form.commercialTermsScope,
    taxBasis: (form.taxBasis === 'tax_inclusive' || form.taxBasis === 'tax_exclusive' ? form.taxBasis : null),
    tradeTerm: (form.tradeTerm ? (form.tradeTerm as TradeTerm) : null),
    priceBasis: (form.priceBasis === 'delivered' || form.priceBasis === 'ex_works' ? form.priceBasis : null),
    paymentDays: parseOptionalNumber(form.paymentDays),
    ...(options.includeStatus ? { status: form.status } : {}),
    notes: form.notes.trim() || null,
    fileIds: form.files.map((f) => f.id),
    ...(options.draftId ? { draftId: options.draftId } : {}),
    ...(options.expectedVersion !== undefined ? { expectedVersion: options.expectedVersion } : {}),
    lines: validLines.map((line) => ({
      productId: line.productId,
      agreedQuantity: parseOptionalNumber(line.quantity),
      agreedUnit: line.quantityUnit.trim() || null,
      unitWeightKg: parseOptionalNumber(line.unitWeightKg),
      pricingMode: line.pricingMode,
      unitPrice: line.pricingMode === 'unit_price' ? parseOptionalNumber(line.unitPrice) : null,
      lineTotalAmount: line.pricingMode === 'total_amount' ? parseOptionalNumber(line.totalAmount) : null,
      taxRate: parseOptionalNumber(line.taxRate),
      taxBasis: isPerProduct
        ? (line.taxBasis === 'tax_inclusive' || line.taxBasis === 'tax_exclusive' ? line.taxBasis : null)
        : (form.taxBasis === 'tax_inclusive' || form.taxBasis === 'tax_exclusive' ? form.taxBasis : null),
      tradeTerm: isPerProduct
        ? (line.tradeTerm ? (line.tradeTerm as TradeTerm) : null)
        : (form.tradeTerm ? (form.tradeTerm as TradeTerm) : null),
      priceBasis: isPerProduct
        ? (line.priceBasis === 'delivered' || line.priceBasis === 'ex_works' ? line.priceBasis : null)
        : (form.priceBasis === 'delivered' || form.priceBasis === 'ex_works' ? form.priceBasis : null),
      paymentDays: isPerProduct ? parseOptionalNumber(line.paymentDays) : parseOptionalNumber(form.paymentDays),
    })),
  }
}
