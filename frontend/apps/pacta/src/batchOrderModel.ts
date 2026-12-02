import {
  resolvePrintableContractRef,
  titleContainsContractToken,
} from '@trada/formdesk-domain/contractRef'
import { todayDateString } from './draftBuilder'
import type {
  PactaCatalog,
  PactaCatalogEntity,
  PactaCatalogLocation,
  PactaCatalogProduct,
  PactaContractSummary,
} from './types'

export type BatchOrderColumnKey =
  | 'saleContract'
  | 'product'
  | 'orderedBoxQty'
  | 'shipFromWarehouse'
  | 'customerEntity'
  | 'shipToLocation'
  | 'arrivalDate'
  | 'notes'

export const BATCH_ORDER_STANDARD_COLUMNS: readonly BatchOrderColumnKey[] = [
  'saleContract',
  'product',
  'orderedBoxQty',
  'shipFromWarehouse',
  'customerEntity',
  'shipToLocation',
  'arrivalDate',
  'notes',
] as const

export const BATCH_ORDER_TEMPLATE_HEADERS: Record<BatchOrderColumnKey, string> = {
  saleContract: '销售合同号',
  product: '产品',
  orderedBoxQty: '订单箱数',
  shipFromWarehouse: '发货大仓',
  customerEntity: '收货客户',
  shipToLocation: '客户收货地点',
  arrivalDate: '预计到货日',
  notes: '备注',
}

export function buildExcelTemplateTsv(): string {
  return BATCH_ORDER_STANDARD_COLUMNS.map((key) => BATCH_ORDER_TEMPLATE_HEADERS[key]).join('\t')
}

/** Matches `@trada/core-db` `isTonUnit` verbatim. */
export function isTonUnit(unit: string | null | undefined): boolean {
  const normalized = (unit ?? '').trim().toLowerCase()
  return normalized === '吨' || normalized === 't' || normalized === 'ton' || normalized === 'tons' || normalized === 'mt'
}

export interface BatchOrderDraftRow {
  id: string
  saleContractId: string
  purchaseContractId: string
  productId: string
  orderedBoxQtyInput: string
  shipFromWarehouseId: string
  shipFromWarehouseRaw: string
  customerGroupId: string
  customerEntityId: string
  shipToLocationId: string
  shipToWarehouseRaw: string
  arrivalDate: string
  notes: string
  /** Raw pasted texts that could not be matched to master data, shown inline for quick resolution */
  unmatchedHints: Partial<Record<'saleContract' | 'product' | 'shipFromWarehouse' | 'customerEntity' | 'shipToLocation', string>>
}

export interface BatchOrderRowValidation {
  rowId: string
  rowNumber: number
  isBlank: boolean
  isValid: boolean
  errors: string[]
  warnings: string[]
  orderedBoxQty: number | null
  orderedQtyTon: number | null
  packageUnit: string
  attributionMode: 'matched' | 'pending_attribution'
  resolvedCustomerGroupId: string | null
  needsCustomerGroupSelection: boolean
  /** Positive number means over-dispatched beyond contract remaining quota */
  overQuotaBoxQty: number
  remainingAfterRow: number | null
}

export interface BatchOrderValidationSummary {
  rowsById: Map<string, BatchOrderRowValidation>
  nonBlankCount: number
  validCount: number
  errorRowCount: number
  warningRowCount: number
  pendingAttributionCount: number
  totalBoxQty: number
  totalTon: number
}

export interface ExcelPasteResult {
  rows: BatchOrderDraftRow[]
  detectedHeader: boolean
  matchedColumnCount: number
  skippedReceivedCount: number
  skippedSummaryCount: number
  unmatchedCellCount: number
}

let rowSeq = 0

export function createEmptyBatchOrderRow(defaults?: {
  saleContractId?: string
  purchaseContractId?: string
  productId?: string
  shipFromWarehouseId?: string
  customerGroupId?: string
  customerEntityId?: string
}): BatchOrderDraftRow {
  rowSeq += 1
  return {
    id: `batch-row-${Date.now()}-${rowSeq}`,
    saleContractId: defaults?.saleContractId ?? '',
    purchaseContractId: defaults?.purchaseContractId ?? '',
    productId: defaults?.productId ?? '',
    orderedBoxQtyInput: '',
    shipFromWarehouseId: defaults?.shipFromWarehouseId ?? '',
    shipFromWarehouseRaw: '',
    customerGroupId: defaults?.customerGroupId ?? '',
    customerEntityId: defaults?.customerEntityId ?? '',
    shipToLocationId: '',
    shipToWarehouseRaw: '',
    arrivalDate: '',
    notes: '',
    unmatchedHints: {},
  }
}

export function isRowBlank(row: BatchOrderDraftRow): boolean {
  return (
    !row.saleContractId &&
    !row.purchaseContractId &&
    !row.productId &&
    !row.orderedBoxQtyInput.trim() &&
    !row.shipFromWarehouseId &&
    !row.shipFromWarehouseRaw.trim() &&
    !row.customerGroupId &&
    !row.customerEntityId &&
    !row.shipToLocationId &&
    !row.shipToWarehouseRaw.trim() &&
    !row.arrivalDate.trim() &&
    !row.notes.trim() &&
    Object.keys(row.unmatchedHints).length === 0
  )
}

function normalizeToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[\s\-_()（）【】[\]·.,，。/\\]+/g, '')
}

/**
 * Parse TSV/Excel clipboard text into a 2D matrix, handling quoted multi-line cells.
 */
export function parseTsvMatrix(raw: string): string[][] {
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
  const rows: string[][] = []
  let currentRow: string[] = []
  let currentCell = ''
  let inQuotes = false

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          currentCell += '"'
          i += 1
        } else {
          inQuotes = false
        }
      } else {
        currentCell += ch
      }
      continue
    }

    if (ch === '"' && currentCell.length === 0) {
      inQuotes = true
      continue
    }
    if (ch === '\t') {
      currentRow.push(currentCell.trim())
      currentCell = ''
      continue
    }
    if (ch === '\n') {
      currentRow.push(currentCell.trim())
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow)
      }
      currentRow = []
      currentCell = ''
      continue
    }
    currentCell += ch
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell.trim())
    if (currentRow.some((cell) => cell.length > 0)) {
      rows.push(currentRow)
    }
  }

  return rows
}

/**
 * Strictly parses a positive integer quantity.
 * Accepts plain integers (`200`, `200.0`, `200箱`) or standard thousands-grouped integers (`1,200`, `1,200箱`).
 * Rejects malformed groupings like `1,2` or `1 2`.
 */
export function parsePositiveIntQty(raw: string): number | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const withoutUnit = trimmed
    .replace(/\s*(?:箱|件|桶|袋|盒|包|pcs|ctn|ctns|box|boxes)$/i, '')
    .trim()
  if (!withoutUnit) return null

  const isPlainInt = /^\d+(?:\.0+)?$/.test(withoutUnit)
  const isGroupedInt = /^\d{1,3}(?:[,，]\d{3})+(?:\.0+)?$/.test(withoutUnit)
  if (!isPlainInt && !isGroupedInt) return null

  const normalized = withoutUnit.replace(/[,，]/g, '')
  const num = Number.parseInt(normalized, 10)
  return Number.isInteger(num) && num > 0 ? num : null
}

function hasFilledReceivedQty(raw: string): boolean {
  const trimmed = raw.trim()
  if (!trimmed || trimmed === '-' || trimmed === '—' || trimmed === '/' || trimmed === '0') {
    return false
  }
  const qty = parsePositiveIntQty(trimmed)
  if (qty !== null && qty > 0) return true
  const withoutUnit = trimmed.replace(/\s*(?:箱|件|桶|袋|盒|包|吨|t|mt)$/i, '').trim()
  if (/^\d+(?:\.\d+)?$/.test(withoutUnit) || /^\d{1,3}(?:[,，]\d{3})+(?:\.\d+)?$/.test(withoutUnit)) {
    const num = Number.parseFloat(withoutUnit.replace(/[,，]/g, ''))
    return Number.isFinite(num) && num > 0
  }
  return false
}

function pad2(n: number): string {
  return String(n).padStart(2, '0')
}

function isValidYmd(year: number, month: number, day: number): boolean {
  if (year < 2000 || year > 2100 || month < 1 || month > 12 || day < 1 || day > 31) return false
  const date = new Date(Date.UTC(year, month - 1, day))
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day
  )
}

export function isStrictValidIsoDate(raw: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim())
  if (!match) return false
  return isValidYmd(Number(match[1]), Number(match[2]), Number(match[3]))
}

export function parseExcelDate(raw: string, referenceYear = new Date().getFullYear()): string | null {
  const text = raw.trim()
  if (!text) return null

  // ISO or YYYY/M/D or YYYY.M.D or YYYY年M月D日
  const fullMatch = /^(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})日?(?:\s.*)?$/.exec(text)
  if (fullMatch) {
    const y = Number(fullMatch[1])
    const m = Number(fullMatch[2])
    const d = Number(fullMatch[3])
    return isValidYmd(y, m, d) ? `${y}-${pad2(m)}-${pad2(d)}` : null
  }

  // M/D, M-D, M.D, M月D日
  const mdMatch = /^(\d{1,2})[-/.月](\d{1,2})日?(?:\s.*)?$/.exec(text)
  if (mdMatch) {
    const m = Number(mdMatch[1])
    const d = Number(mdMatch[2])
    return isValidYmd(referenceYear, m, d) ? `${referenceYear}-${pad2(m)}-${pad2(d)}` : null
  }

  // Excel serial date number (e.g. 46160 -> 2026-05-18)
  if (/^\d{5}$/.test(text)) {
    const serial = Number(text)
    if (serial >= 40000 && serial <= 60000) {
      const epoch = Date.UTC(1899, 11, 30)
      const date = new Date(epoch + serial * 86_400_000)
      const y = date.getUTCFullYear()
      const m = date.getUTCMonth() + 1
      const d = date.getUTCDate()
      if (isValidYmd(y, m, d)) {
        return `${y}-${pad2(m)}-${pad2(d)}`
      }
    }
  }

  return null
}

type DetectedHeaderField = BatchOrderColumnKey | 'receivedQty'

const HEADER_RULES: Array<{ field: DetectedHeaderField; patterns: RegExp[] }> = [
  {
    field: 'receivedQty',
    patterns: [/实收/, /签收数/, /到货实收/, /实际收货/],
  },
  {
    field: 'saleContract',
    patterns: [/合同号/, /销售合同/, /合同编号/, /合同/],
  },
  {
    field: 'product',
    patterns: [/产品/, /品名/, /商品/, /货品/, /油品/, /型号/, /物料/],
  },
  {
    field: 'orderedBoxQty',
    patterns: [/订单箱数/, /订货箱数/, /下单箱数/, /计划箱数/, /要货箱数/, /要货数/, /箱数/, /件数/, /订单数/, /数量/],
  },
  {
    field: 'shipFromWarehouse',
    patterns: [/发货大仓/, /发货仓/, /提货仓/, /出库仓/, /始发仓/, /大仓/, /起运仓/],
  },
  {
    field: 'customerEntity',
    patterns: [/收货公司/, /收货主体/, /客户名称/, /客户主体/, /收货单位/, /客户/],
  },
  {
    field: 'shipToLocation',
    patterns: [/收货地点/, /收货仓/, /收货库/, /送货地址/, /收货地址/, /客户地点/, /目的地/, /收货地/, /仓库地址/],
  },
  {
    field: 'arrivalDate',
    patterns: [/预计到货/, /要求到货/, /计划到货/, /到货日/, /到货时间/, /交货日/, /排期日/, /送货日/, /日期/],
  },
  {
    field: 'notes',
    patterns: [/备注/, /说明/, /要求/, /附注/, /note/i, /remark/i],
  },
]

function detectHeaderColumnMap(headerRow: string[]): Map<number, DetectedHeaderField> {
  const map = new Map<number, DetectedHeaderField>()
  const used = new Set<DetectedHeaderField>()

  headerRow.forEach((cell, colIdx) => {
    const cleaned = cell.trim()
    if (!cleaned) return
    for (const rule of HEADER_RULES) {
      if (used.has(rule.field)) continue
      if (rule.patterns.some((pattern) => pattern.test(cleaned))) {
        map.set(colIdx, rule.field)
        used.add(rule.field)
        break
      }
    }
  })

  return map
}

export function matchSaleContractByText(
  raw: string,
  contracts: PactaContractSummary[],
): PactaContractSummary | null {
  const token = normalizeToken(raw)
  if (!token) return null
  const sales = contracts.filter((c) => c.contractKind === 'sale' && c.status === 'active')
  const exactMatches = sales.filter(
    (c) =>
      normalizeToken(c.code) === token ||
      normalizeToken(c.title) === token,
  )
  if (exactMatches.length === 1) return exactMatches[0]!
  if (exactMatches.length > 1) return null

  const tokenMatches = sales.filter((c) => titleContainsContractToken(c.title, raw))
  if (tokenMatches.length === 1) return tokenMatches[0]!
  if (tokenMatches.length > 1) return null

  const fuzzyMatches = sales.filter(
    (c) =>
      normalizeToken(c.title).includes(token) ||
      normalizeToken(c.code).includes(token),
  )
  return fuzzyMatches.length === 1 ? fuzzyMatches[0]! : null
}

export function matchProductByText(raw: string, products: PactaCatalogProduct[]): PactaCatalogProduct | null {
  const token = normalizeToken(raw)
  if (!token) return null
  const exactMatches = products.filter(
    (p) =>
      normalizeToken(p.officialName) === token ||
      normalizeToken(p.aliasName) === token ||
      normalizeToken(p.code ?? '') === token ||
      normalizeToken(`${p.officialName}${p.specification}`) === token,
  )
  if (exactMatches.length === 1) return exactMatches[0]!
  if (exactMatches.length > 1) return null

  let bestScore = 0
  let bestMatches: PactaCatalogProduct[] = []
  for (const p of products) {
    const candidates = [p.officialName, p.aliasName, p.code ?? ''].map(normalizeToken).filter(Boolean)
    let prodBest = 0
    for (const cand of candidates) {
      if (cand.includes(token) || token.includes(cand)) {
        prodBest = Math.max(prodBest, Math.min(cand.length, token.length))
      }
    }
    if (prodBest > bestScore) {
      bestScore = prodBest
      bestMatches = [p]
    } else if (prodBest > 0 && prodBest === bestScore) {
      bestMatches.push(p)
    }
  }
  return bestMatches.length === 1 ? bestMatches[0]! : null
}

/**
 * Matches a ship-from inventory warehouse strictly within `warehouses` (`catalog.shipFromWarehouses`).
 * Returns a match ONLY when unambiguous (unique candidate); multiple candidates return null so the user picks explicitly.
 */
export function matchShipFromWarehouseByText(
  raw: string,
  warehouses: PactaCatalogLocation[],
): PactaCatalogLocation | null {
  const token = normalizeToken(raw)
  if (!token || warehouses.length === 0) return null

  // 1. Exact name or code match (must be unique)
  const exactNameCode = warehouses.filter(
    (w) => normalizeToken(w.name) === token || normalizeToken(w.code ?? '') === token,
  )
  if (exactNameCode.length === 1) return exactNameCode[0]!
  if (exactNameCode.length > 1) return null

  // 2. Exact region match (must be unique — multiple warehouses in same city/region must not auto-pick)
  const exactRegion = warehouses.filter((w) => normalizeToken(w.region) === token)
  if (exactRegion.length === 1) return exactRegion[0]!
  if (exactRegion.length > 1) return null

  // 3. Substring match on name/code/region — only accept a single unique highest-scoring winner
  let bestScore = 0
  let bestMatches: PactaCatalogLocation[] = []
  for (const w of warehouses) {
    const candidates = [w.name, w.region, w.code ?? ''].map(normalizeToken).filter(Boolean)
    let whBest = 0
    for (const cand of candidates) {
      if (cand.length >= 2 && (cand.includes(token) || token.includes(cand))) {
        whBest = Math.max(whBest, Math.min(cand.length, token.length))
      }
    }
    if (whBest > bestScore) {
      bestScore = whBest
      bestMatches = [w]
    } else if (whBest > 0 && whBest === bestScore) {
      bestMatches.push(w)
    }
  }
  return bestMatches.length === 1 ? bestMatches[0]! : null
}

export function matchCustomerByText(raw: string, customers: PactaCatalogEntity[]): PactaCatalogEntity | null {
  const token = normalizeToken(raw)
  if (!token) return null
  const exactMatches = customers.filter(
    (c) =>
      normalizeToken(c.name) === token ||
      normalizeToken(c.shortName) === token ||
      normalizeToken(c.code ?? '') === token,
  )
  if (exactMatches.length === 1) return exactMatches[0]!
  if (exactMatches.length > 1) return null

  let bestScore = 0
  let bestMatches: PactaCatalogEntity[] = []
  for (const c of customers) {
    const candidates = [c.name, c.shortName, c.code ?? ''].map(normalizeToken).filter(Boolean)
    let custBest = 0
    for (const cand of candidates) {
      if (cand.includes(token) || token.includes(cand)) {
        custBest = Math.max(custBest, Math.min(cand.length, token.length))
      }
    }
    if (custBest > bestScore) {
      bestScore = custBest
      bestMatches = [c]
    } else if (custBest > 0 && custBest === bestScore) {
      bestMatches.push(c)
    }
  }
  return bestMatches.length === 1 ? bestMatches[0]! : null
}

/**
 * Matches a customer receiving location strictly within `receivingWarehouses`.
 * Returns a match ONLY when unambiguous; multiple tied candidates return null.
 */
export function matchShipToLocationByText(
  raw: string,
  receivingWarehouses: PactaCatalogLocation[],
  preferredCustomerId?: string,
  preferredGroupId?: string | null,
): PactaCatalogLocation | null {
  const token = normalizeToken(raw)
  if (!token || receivingWarehouses.length === 0) return null

  const narrowByScope = (list: PactaCatalogLocation[]): PactaCatalogLocation | null => {
    if (list.length === 0) return null
    if (list.length === 1) return list[0]!
    if (preferredCustomerId) {
      const custScoped = list.filter((l) => l.entityIds.includes(preferredCustomerId))
      if (custScoped.length === 1) return custScoped[0]!
      if (custScoped.length > 1) return null
    }
    if (preferredGroupId) {
      const groupScoped = list.filter((l) => l.groupIds.includes(preferredGroupId))
      if (groupScoped.length === 1) return groupScoped[0]!
      if (groupScoped.length > 1) return null
    }
    return null
  }

  const exactMatches = receivingWarehouses.filter(
    (l) =>
      normalizeToken(l.name) === token ||
      normalizeToken(l.code ?? '') === token ||
      normalizeToken(l.address) === token ||
      normalizeToken(l.receiverAddress) === token,
  )
  if (exactMatches.length > 0) {
    return narrowByScope(exactMatches)
  }

  let bestScore = 0
  let bestMatches: PactaCatalogLocation[] = []
  for (const l of receivingWarehouses) {
    const candidates = [l.name, l.region, l.address, l.receiverAddress, l.code ?? '']
      .map(normalizeToken)
      .filter(Boolean)
    let locBest = 0
    for (const cand of candidates) {
      if (cand.length >= 2 && (cand.includes(token) || token.includes(cand))) {
        locBest = Math.max(locBest, Math.min(cand.length, token.length))
      }
    }
    if (locBest > bestScore) {
      bestScore = locBest
      bestMatches = [l]
    } else if (locBest > 0 && locBest === bestScore) {
      bestMatches.push(l)
    }
  }
  return narrowByScope(bestMatches)
}

/**
 * Find the single paired active purchase contract in the same deal, if unambiguous.
 */
export function resolveAutoPairedPurchaseContractId(
  saleContract: PactaContractSummary | null,
  contracts: PactaContractSummary[],
): string {
  if (!saleContract?.dealId) return ''
  const sameDealPurchases = contracts.filter(
    (c) => c.contractKind === 'purchase' && c.status === 'active' && c.dealId === saleContract.dealId,
  )
  return sameDealPurchases.length === 1 ? sameDealPurchases[0]!.contractId : ''
}

export function resolveRowCustomerGroup(
  row: BatchOrderDraftRow,
  contractById: Map<string, PactaContractSummary>,
  entityById: Map<string, PactaCatalogEntity>,
  locationById: Map<string, PactaCatalogLocation>,
): { groupId: string | null; ambiguous: boolean } {
  const saleContract = row.saleContractId ? contractById.get(row.saleContractId) ?? null : null
  const purchaseContract = row.purchaseContractId ? contractById.get(row.purchaseContractId) ?? null : null
  if (saleContract?.customerGroupId) {
    return { groupId: saleContract.customerGroupId, ambiguous: false }
  }
  if (purchaseContract?.customerGroupId) {
    return { groupId: purchaseContract.customerGroupId, ambiguous: false }
  }
  if (row.customerGroupId) {
    return { groupId: row.customerGroupId, ambiguous: false }
  }

  const customerEntity = row.customerEntityId ? entityById.get(row.customerEntityId) ?? null : null
  if (customerEntity) {
    if (customerEntity.groupIds.length === 1) {
      return { groupId: customerEntity.groupIds[0]!, ambiguous: false }
    }
    if (customerEntity.groupIds.length > 1) {
      return { groupId: null, ambiguous: true }
    }
  }

  const shipTo = row.shipToLocationId ? locationById.get(row.shipToLocationId) ?? null : null
  if (shipTo) {
    if (shipTo.groupIds.length === 1) {
      return { groupId: shipTo.groupIds[0]!, ambiguous: false }
    }
    if (shipTo.groupIds.length > 1) {
      return { groupId: null, ambiguous: true }
    }
  }

  return { groupId: null, ambiguous: false }
}

export function parseExcelPasteToBatchRows(
  rawText: string,
  options: {
    catalog: PactaCatalog
    contracts: PactaContractSummary[]
    defaults?: {
      purchaseContractId?: string
      saleContractId?: string
      shipFromWarehouseId?: string
    }
    skipReceivedRows?: boolean
    startColIndex?: number
    referenceYear?: number
  },
): ExcelPasteResult {
  const {
    catalog,
    contracts,
    defaults,
    skipReceivedRows = true,
    startColIndex = 0,
    referenceYear = new Date().getFullYear(),
  } = options

  const matrix = parseTsvMatrix(rawText)
  if (matrix.length === 0) {
    return {
      rows: [],
      detectedHeader: false,
      matchedColumnCount: 0,
      skippedReceivedCount: 0,
      skippedSummaryCount: 0,
      unmatchedCellCount: 0,
    }
  }

  const firstRowMap = detectHeaderColumnMap(matrix[0]!)
  const detectedHeader = firstRowMap.size >= 2
  const dataRows = detectedHeader ? matrix.slice(1) : matrix

  const columnMap = new Map<number, DetectedHeaderField>()
  if (detectedHeader) {
    for (const [colIdx, field] of firstRowMap.entries()) {
      columnMap.set(colIdx, field)
    }
  } else {
    const maxCols = Math.max(...dataRows.map((r) => r.length))
    for (let i = 0; i < maxCols; i += 1) {
      const target = BATCH_ORDER_STANDARD_COLUMNS[startColIndex + i]
      if (target) {
        columnMap.set(i, target)
      }
    }
  }

  const defaultSaleContract = defaults?.saleContractId
    ? contracts.find((c) => c.contractId === defaults.saleContractId) ?? null
    : null
  // Strictly use customer receiving locations without falling back to inventory warehouses
  const receivingPool = catalog.receivingWarehouses

  const rows: BatchOrderDraftRow[] = []
  let skippedReceivedCount = 0
  let skippedSummaryCount = 0
  let unmatchedCellCount = 0

  for (const rawRow of dataRows) {
    const getField = (field: DetectedHeaderField): string => {
      for (const [colIdx, mappedField] of columnMap.entries()) {
        if (mappedField === field) {
          return (rawRow[colIdx] ?? '').trim()
        }
      }
      return ''
    }

    const joinedText = rawRow.join(' ')
    if (/^(合计|总计|小计|汇总)\b/.test(joinedText.trim()) || rawRow.some((c) => /^(合计|总计|小计)$/.test(c.trim()))) {
      skippedSummaryCount += 1
      continue
    }

    const receivedRaw = getField('receivedQty')
    if (skipReceivedRows && receivedRaw && hasFilledReceivedQty(receivedRaw)) {
      skippedReceivedCount += 1
      continue
    }

    const row = createEmptyBatchOrderRow()

    // 1. Sale contract: apply default ONLY when the cell is empty; explicit unmatched text clears inherited contract/customer
    const contractRaw = getField('saleContract')
    let activeSaleContract: PactaContractSummary | null = null
    if (contractRaw) {
      const matchedContract = matchSaleContractByText(contractRaw, contracts)
      if (matchedContract) {
        activeSaleContract = matchedContract
        row.saleContractId = matchedContract.contractId
        row.purchaseContractId =
          resolveAutoPairedPurchaseContractId(matchedContract, contracts) || defaults?.purchaseContractId || ''
        row.customerGroupId = matchedContract.customerGroupId ?? ''
        row.customerEntityId = matchedContract.counterpartyEntityIds[0] ?? ''
      } else {
        row.saleContractId = ''
        row.purchaseContractId = ''
        row.customerGroupId = ''
        row.customerEntityId = ''
        row.unmatchedHints.saleContract = contractRaw
        unmatchedCellCount += 1
      }
    } else if (defaultSaleContract) {
      activeSaleContract = defaultSaleContract
      row.saleContractId = defaultSaleContract.contractId
      row.purchaseContractId =
        resolveAutoPairedPurchaseContractId(defaultSaleContract, contracts) || defaults?.purchaseContractId || ''
      row.customerGroupId = defaultSaleContract.customerGroupId ?? ''
      row.customerEntityId = defaultSaleContract.counterpartyEntityIds[0] ?? ''
    } else if (defaults?.purchaseContractId) {
      row.purchaseContractId = defaults.purchaseContractId
      const defaultPurchaseContract =
        contracts.find((c) => c.contractId === defaults.purchaseContractId) ?? null
      if (!row.customerGroupId && defaultPurchaseContract?.customerGroupId) {
        row.customerGroupId = defaultPurchaseContract.customerGroupId
      }
    }

    // 2. Product
    const productRaw = getField('product')
    if (productRaw) {
      const matchedProd = matchProductByText(productRaw, catalog.products)
      if (matchedProd) {
        row.productId = matchedProd.id
      } else {
        row.unmatchedHints.product = productRaw
        unmatchedCellCount += 1
      }
    } else if (activeSaleContract && activeSaleContract.productProgress.length === 1) {
      row.productId = activeSaleContract.productProgress[0]!.productId
    }

    // 3. Ordered box qty
    const qtyRaw = getField('orderedBoxQty')
    if (qtyRaw) {
      const parsedQty = parsePositiveIntQty(qtyRaw)
      row.orderedBoxQtyInput = parsedQty !== null ? String(parsedQty) : qtyRaw
    }

    // 4. Ship-from warehouse: apply default ONLY when cell is empty
    const shipFromRaw = getField('shipFromWarehouse')
    if (shipFromRaw) {
      const matchedWh = matchShipFromWarehouseByText(shipFromRaw, catalog.shipFromWarehouses)
      if (matchedWh) {
        row.shipFromWarehouseId = matchedWh.id
        row.shipFromWarehouseRaw = matchedWh.name
      } else {
        row.shipFromWarehouseId = ''
        row.shipFromWarehouseRaw = shipFromRaw
        row.unmatchedHints.shipFromWarehouse = shipFromRaw
        unmatchedCellCount += 1
      }
    } else if (defaults?.shipFromWarehouseId) {
      row.shipFromWarehouseId = defaults.shipFromWarehouseId
    }

    // 5. Customer entity: explicit unmatched text clears inherited default customer
    const customerRaw = getField('customerEntity')
    if (customerRaw) {
      const matchedCust = matchCustomerByText(customerRaw, catalog.customers)
      if (matchedCust) {
        row.customerEntityId = matchedCust.id
        if (!row.customerGroupId && matchedCust.groupIds.length === 1) {
          row.customerGroupId = matchedCust.groupIds[0]!
        }
      } else {
        row.customerEntityId = ''
        row.unmatchedHints.customerEntity = customerRaw
        unmatchedCellCount += 1
      }
    }

    // 6. Ship-to location (strictly customer receiving locations)
    const shipToRaw = getField('shipToLocation')
    if (shipToRaw) {
      const matchedLoc = matchShipToLocationByText(
        shipToRaw,
        receivingPool,
        row.customerEntityId || undefined,
        activeSaleContract?.customerGroupId ?? (row.customerGroupId || null),
      )
      if (matchedLoc) {
        row.shipToLocationId = matchedLoc.id
        row.shipToWarehouseRaw = matchedLoc.name
        if (!row.customerEntityId && !row.unmatchedHints.customerEntity && matchedLoc.entityIds.length === 1) {
          row.customerEntityId = matchedLoc.entityIds[0]!
        }
        if (!row.customerGroupId && matchedLoc.groupIds.length === 1) {
          row.customerGroupId = matchedLoc.groupIds[0]!
        }
      } else {
        row.shipToLocationId = ''
        row.shipToWarehouseRaw = shipToRaw
        row.unmatchedHints.shipToLocation = shipToRaw
        unmatchedCellCount += 1
      }
    }

    // 7. Arrival date
    const arrivalRaw = getField('arrivalDate')
    if (arrivalRaw) {
      const parsedDate = parseExcelDate(arrivalRaw, referenceYear)
      row.arrivalDate = parsedDate ?? arrivalRaw
    }

    // 8. Notes
    const notesRaw = getField('notes')
    if (notesRaw) {
      row.notes = notesRaw
    }

    if (!isRowBlank(row)) {
      rows.push(row)
    }
  }

  return {
    rows,
    detectedHeader,
    matchedColumnCount: columnMap.size,
    skippedReceivedCount,
    skippedSummaryCount,
    unmatchedCellCount,
  }
}

export function validateBatchOrderRows(
  rows: BatchOrderDraftRow[],
  contracts: PactaContractSummary[],
  catalog: PactaCatalog,
): BatchOrderValidationSummary {
  const contractById = new Map(contracts.map((c) => [c.contractId, c]))
  const productById = new Map(catalog.products.map((p) => [p.id, p]))
  const entityById = new Map(catalog.entities.map((e) => [e.id, e]))
  const locationById = new Map(catalog.locations.map((l) => [l.id, l]))
  const rowsById = new Map<string, BatchOrderRowValidation>()

  // Track cumulative ordered boxes per (saleContractId:productId) in this batch
  const cumulativeByContractProduct = new Map<string, number>()

  let nonBlankCount = 0
  let validCount = 0
  let errorRowCount = 0
  let warningRowCount = 0
  const pendingAttributionCount = 0
  let totalBoxQty = 0
  let totalTon = 0

  rows.forEach((row, idx) => {
    const rowNumber = idx + 1
    if (isRowBlank(row)) {
      rowsById.set(row.id, {
        rowId: row.id,
        rowNumber,
        isBlank: true,
        isValid: false,
        errors: [],
        warnings: [],
        orderedBoxQty: null,
        orderedQtyTon: null,
        packageUnit: '箱',
        attributionMode: 'pending_attribution',
        resolvedCustomerGroupId: null,
        needsCustomerGroupSelection: false,
        overQuotaBoxQty: 0,
        remainingAfterRow: null,
      })
      return
    }

    nonBlankCount += 1
    const errors: string[] = []
    const warnings: string[] = []

    const product = row.productId ? productById.get(row.productId) ?? null : null
    if (!product) {
      errors.push(
        row.unmatchedHints.product
          ? `未匹配到产品「${row.unmatchedHints.product}」，请手动选择`
          : '请选择产品',
      )
    }

    const orderedBoxQty = parsePositiveIntQty(row.orderedBoxQtyInput)
    if (orderedBoxQty === null) {
      errors.push(
        row.orderedBoxQtyInput.trim()
          ? `订单箱数「${row.orderedBoxQtyInput.trim()}」格式无效，须为正整数`
          : '订单箱数须为正整数',
      )
    }

    if (row.arrivalDate.trim() && !isStrictValidIsoDate(row.arrivalDate.trim())) {
      errors.push(`预计到货日「${row.arrivalDate.trim()}」不是有效日期，请用 YYYY-MM-DD`)
    }

    const saleContract = row.saleContractId ? contractById.get(row.saleContractId) ?? null : null
    const purchaseContract = row.purchaseContractId ? contractById.get(row.purchaseContractId) ?? null : null
    if (!purchaseContract) {
      errors.push('请选择上游采购合同')
    }
    const attributionMode: 'matched' | 'pending_attribution' = 'matched'

    const { groupId: resolvedCustomerGroupId, ambiguous: groupAmbiguous } = resolveRowCustomerGroup(
      row,
      contractById,
      entityById,
      locationById,
    )
    const shipFrom = row.shipFromWarehouseId ? locationById.get(row.shipFromWarehouseId) ?? null : null
    const isXsyPortWarehouse = shipFrom?.locationKind === 'xsy_port_warehouse'
    const needsCustomerGroupSelection = Boolean(isXsyPortWarehouse && !resolvedCustomerGroupId)

    if (needsCustomerGroupSelection) {
      errors.push(
        groupAmbiguous
          ? '所选客户属于多个集团，自有大仓订单请明确指定客户集团以同步 Stoka 预测'
          : '自有大仓订单须确定客户集团（请选择合同、收货客户或手动指定集团）以同步 Stoka 预测',
      )
    }

    if (row.unmatchedHints.saleContract && !row.saleContractId) {
      warnings.push(`销售合同「${row.unmatchedHints.saleContract}」未匹配，已暂按不绑销售合同处理`)
    }
    if (row.unmatchedHints.shipFromWarehouse && !row.shipFromWarehouseId) {
      warnings.push(`发货大仓「${row.unmatchedHints.shipFromWarehouse}」未唯一匹配，请手动选定大仓`)
    } else if (!row.shipFromWarehouseId) {
      warnings.push('未选发货大仓（将按外部仓处理，不扣减大仓预测库存）')
    }
    if (row.unmatchedHints.customerEntity && !row.customerEntityId) {
      warnings.push(`客户「${row.unmatchedHints.customerEntity}」未匹配，请手动核对`)
    }
    if (row.unmatchedHints.shipToLocation && !row.shipToLocationId) {
      warnings.push(`收货地点「${row.unmatchedHints.shipToLocation}」未唯一匹配，已保留原始文本`)
    }

    let overQuotaBoxQty = 0
    let remainingAfterRow: number | null = null
    const quotaCheckContract = purchaseContract ?? saleContract
    if (quotaCheckContract && product && orderedBoxQty !== null) {
      const progress = quotaCheckContract.productProgress.find((p) => p.productId === product.id)
      const contractLabel = quotaCheckContract.contractKind === 'purchase' ? '采购合同' : '销售合同'
      if (!progress) {
        warnings.push(`所选${contractLabel}未约定该产品，请确认合同归属`)
      } else if (!progress.isFrameworkUnlimited && progress.remainingAvailableQty != null) {
        const tonContract = isTonUnit(progress.agreedUnit)
        const effectiveUnitWeightKg = product.unitWeightKg ?? progress.unitWeightKg
        if (tonContract && (!effectiveUnitWeightKg || effectiveUnitWeightKg <= 0)) {
          warnings.push('吨位合同缺少单箱净重，无法换算箱数余量')
        } else {
          const key = `${quotaCheckContract.contractId}:${product.id}`
          const usedBefore = cumulativeByContractProduct.get(key) ?? 0
          const nextUsed = usedBefore + orderedBoxQty
          cumulativeByContractProduct.set(key, nextUsed)

          const availableBoxes = tonContract
            ? Math.floor((progress.remainingAvailableQty * 1000) / effectiveUnitWeightKg!)
            : Math.floor(progress.remainingAvailableQty)

          remainingAfterRow = availableBoxes - nextUsed
          if (remainingAfterRow < 0) {
            overQuotaBoxQty = Math.abs(remainingAfterRow)
            warnings.push(`${contractLabel}超发 ${overQuotaBoxQty} ${product.packageUnit || '箱'}`)
          }
        }
      }
    }

    const orderedQtyTon =
      orderedBoxQty !== null && product?.unitWeightKg && product.unitWeightKg > 0
        ? Math.round(((orderedBoxQty * product.unitWeightKg) / 1000) * 1000) / 1000
        : null

    const isValid = errors.length === 0
    if (isValid) {
      validCount += 1
      if (orderedBoxQty !== null) {
        totalBoxQty += orderedBoxQty
      }
      if (orderedQtyTon !== null) {
        totalTon = Math.round((totalTon + orderedQtyTon) * 1000) / 1000
      }
    } else {
      errorRowCount += 1
    }
    if (warnings.length > 0) {
      warningRowCount += 1
    }

    rowsById.set(row.id, {
      rowId: row.id,
      rowNumber,
      isBlank: false,
      isValid,
      errors,
      warnings,
      orderedBoxQty,
      orderedQtyTon,
      packageUnit: product?.packageUnit || '箱',
      attributionMode,
      resolvedCustomerGroupId,
      needsCustomerGroupSelection,
      overQuotaBoxQty,
      remainingAfterRow,
    })
  })

  return {
    rowsById,
    nonBlankCount,
    validCount,
    errorRowCount,
    warningRowCount,
    pendingAttributionCount,
    totalBoxQty,
    totalTon,
  }
}

export function buildBatchOrderPayloads(input: {
  rows: BatchOrderDraftRow[]
  contracts: PactaContractSummary[]
  catalog: PactaCatalog
  orderDate?: string
}): Array<Record<string, unknown>> {
  const { rows, contracts, catalog, orderDate } = input
  const effectiveOrderDate = orderDate?.trim() || todayDateString()
  const contractById = new Map(contracts.map((c) => [c.contractId, c]))
  const productById = new Map(catalog.products.map((p) => [p.id, p]))
  const locationById = new Map(catalog.locations.map((l) => [l.id, l]))
  const entityById = new Map(catalog.entities.map((e) => [e.id, e]))

  const payloads: Array<Record<string, unknown>> = []

  for (const row of rows) {
    if (isRowBlank(row)) continue
    const product = row.productId ? productById.get(row.productId) ?? null : null
    const orderedBoxQty = parsePositiveIntQty(row.orderedBoxQtyInput)
    if (!product || orderedBoxQty === null) continue
    if (row.arrivalDate.trim() && !isStrictValidIsoDate(row.arrivalDate.trim())) continue

    const saleContract = row.saleContractId ? contractById.get(row.saleContractId) ?? null : null
    const purchaseContract = row.purchaseContractId ? contractById.get(row.purchaseContractId) ?? null : null
    if (!purchaseContract) continue
    const shipFrom = row.shipFromWarehouseId ? locationById.get(row.shipFromWarehouseId) ?? null : null
    const shipTo = row.shipToLocationId ? locationById.get(row.shipToLocationId) ?? null : null

    const customerEntityId =
      row.customerEntityId ||
      saleContract?.counterpartyEntityIds[0] ||
      (shipTo?.entityIds.length === 1 ? shipTo.entityIds[0] : null) ||
      null
    const customerEntity = customerEntityId ? entityById.get(customerEntityId) ?? null : null
    const { groupId: customerGroupId } = resolveRowCustomerGroup(row, contractById, entityById, locationById)

    const allocations: Array<Record<string, unknown>> = []
    if (purchaseContract) {
      allocations.push({
        contractDirection: 'purchase',
        folioContractId: purchaseContract.contractId,
        allocatedOrderedBoxQty: orderedBoxQty,
        allocationMode: 'single',
        splitSequence: 0,
        allocationStatus: 'confirmed',
      })
    }
    if (saleContract) {
      allocations.push({
        contractDirection: 'sale',
        folioContractId: saleContract.contractId,
        allocatedOrderedBoxQty: orderedBoxQty,
        allocationMode: 'single',
        splitSequence: 0,
        allocationStatus: 'confirmed',
      })
    }

    const hasContracts = allocations.length > 0
    payloads.push({
      businessType: 'normal_trade',
      attributionStatus: hasContracts ? 'matched' : 'pending_attribution',
      attributionReason: hasContracts ? null : '批量录单未绑定采销合同，待人工归属',
      customerGroupId,
      customerEntityId,
      receivingCompanyName: customerEntity?.name ?? saleContract?.counterpartyEntityNames[0] ?? null,
      upstreamEntityId: purchaseContract?.counterpartyEntityIds[0] ?? null,
      pickupServiceEntityId: purchaseContract?.ownEntityIds[0] ?? saleContract?.ownEntityIds[0] ?? null,
      deliveryServiceEntityId: saleContract?.ownEntityIds[0] ?? purchaseContract?.ownEntityIds[0] ?? null,
      shipFromWarehouseId: shipFrom?.id ?? null,
      shipFromWarehouseKind: shipFrom?.locationKind ?? 'external_other',
      shipFromWarehouseRaw: shipFrom?.name ?? (row.shipFromWarehouseRaw.trim() || null),
      shipToLocationId: shipTo?.id ?? null,
      shipToWarehouseRaw: shipTo?.name ?? (row.shipToWarehouseRaw.trim() || null),
      destinationCity: shipTo?.region || null,
      receiverName: shipTo?.receiverName || null,
      receiverPhone: shipTo?.receiverPhone || null,
      receiverAddress: shipTo?.receiverAddress || shipTo?.address || null,
      orderDate: effectiveOrderDate,
      arrivalDate: row.arrivalDate.trim() || null,
      rawUpstreamContractNumber: purchaseContract ? resolvePrintableContractRef(purchaseContract.title, purchaseContract.code) : null,
      rawDownstreamContractNumber: saleContract
        ? resolvePrintableContractRef(saleContract.title, saleContract.code)
        : row.unmatchedHints.saleContract?.trim() || null,
      notes: row.notes.trim() || null,
      lines: [
        {
          productId: product.id,
          packageUnit: product.packageUnit || '箱',
          unitWeightKg: product.unitWeightKg,
          orderedBoxQty,
          allocations,
        },
      ],
    })
  }

  return payloads
}
