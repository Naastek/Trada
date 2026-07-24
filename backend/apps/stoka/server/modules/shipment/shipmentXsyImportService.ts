import crypto from 'node:crypto'

import ExcelJS from 'exceljs'

import { badRequest, badRequestWithDetails, HttpError } from '../../shared/errors.js'
import { parseDateOnly } from '../../shared/dates.js'
import { createId } from '../../shared/ids.js'
import { isTransactionCapablePool, isTransactionClient } from '../../shared/transactions.js'
import { positiveNumeric12Scale3Number } from '../shared/inputValidation.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { createShipment, updateShipment } from './shipmentService.js'
import type { Queryable } from '../../shared/types.js'
import { isExplicitUnsupportedAdvisoryLockError } from '../shared/advisoryLocks.js'

export const XSY_SOURCE_KEY = 'xsy'
const XSY_SHEET_NORMALIZED = 'XSY2026'
const DIRECTORY_SHEET_NORMALIZED = 'DIRECTORY(2)'
const placeholderBookings = new Set(['', 'NEEDTOARRANGE', 'EXTRA'])
const MAX_PUBLIC_ISSUES = 100
const XSY_IDENTITY_VERSION = 2

export type XsyMappingKind = 'product' | 'port'
export type XsyResolution = 'mapped' | 'ignored' | 'unresolved' | 'stale'

type MappingRow = {
  kind: XsyMappingKind
  source_value: string
  normalized_value: string
  resolution: 'mapped' | 'ignored'
  target_id: string | null
  updated_at: string | Date
  target_label: string | null
  target_active: boolean | null
}

type RowIssue = { rowNumber: number; code: string; message: string }

type ParsedXsyRow = {
  rowNumber: number
  bookingNo: string
  productValue: string
  product2Value: string
  vesselName: string
  etd: string | null
  portValue: string
  eta: string | null
  fcls: number | null
  containerType: string
  quantityTon: number | null
  quantitySource: 'numeric' | 'recalculated' | 'missing'
  salesContractNo: string
  blNo: string
  aastarInvoiceNo: string
  shipmentRemarks: string
  sourceRowKey: string
  stableGroupKey: string
  exactFingerprint: string
  bookingAgnosticFingerprint: string
  existingShipmentId: string | null
  issues: RowIssue[]
  warnings: RowIssue[]
  productMapping: ResolvedMapping
  portMapping: ResolvedMapping
}

type ExistingXsyShipment = {
  id: string
  import_source_row_key: string
  import_source_metadata: unknown
  booking_no: string | null
  vessel_name: string | null
  etd: string | Date | null
  eta: string | Date | null
  quantity_ton: string | number | null
  remark: string | null
}

type ResolvedMapping = {
  kind: XsyMappingKind
  sourceValue: string
  normalizedValue: string
  resolution: XsyResolution
  targetId: string | null
  targetLabel: string | null
  updatedAt?: string | Date
}

type XsyParseResult = {
  source: {
    kind: 'xsy'
    sheetName: string
    mappingRevision: number
    businessDate: string
    formula: { recalculatedRows: number; validRows: number; missingRows: number }
    scope: { todayOrFutureRows: number; historicalRows: number; invalidEtaRows: number; blockingRows: number }
    productMappings: ResolvedMappingCandidate[]
    portMappings: ResolvedMappingCandidate[]
  }
  rows: ParsedXsyRow[]
  errors: RowIssue[]
  summary: {
    totalRows: number
    importRows: number
    createRows: number
    updateRows: number
    skippedRows: number
    errorRows: number
  }
}

export type ResolvedMappingCandidate = ResolvedMapping & { count: number }

function normalized(value: unknown): string {
  return String(value ?? '').replace(/\s+/g, ' ').trim().toUpperCase()
}

function text(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (value instanceof Date) return Number.isNaN(value.valueOf()) ? '' : value.toISOString().slice(0, 10)
  if (typeof value === 'object') {
    const cell = value as { text?: unknown; result?: unknown; richText?: Array<{ text?: unknown }> }
    if (typeof cell.text === 'string') return cell.text.trim()
    if (Array.isArray(cell.richText)) return cell.richText.map((part) => String(part.text ?? '')).join('').trim()
    if (cell.result !== undefined && cell.result !== null && !(cell.result instanceof Date && Number.isNaN(cell.result.valueOf()))) {
      return String(cell.result).trim()
    }
  }
  return String(value).trim()
}

function cellValue(cell: ExcelJS.Cell): unknown {
  const value = cell.value
  if (value && typeof value === 'object' && 'result' in value) return (value as { result?: unknown }).result
  return value
}

function cellDate(cell: ExcelJS.Cell): string | null {
  const value = cellValue(cell)
  const direct = parseDateOnly(value)
  if (direct) return direct
  if (typeof value === 'number' && Number.isFinite(value)) {
    // Excel's 1900 date system (with its documented leap-year compatibility offset).
    const epoch = Date.UTC(1899, 11, 30)
    return new Date(epoch + value * 86_400_000).toISOString().slice(0, 10)
  }
  return null
}

function numberValue(cell: ExcelJS.Cell): number | null {
  const value = cellValue(cell)
  if (typeof value === 'number' && Number.isFinite(value)) return value
  const raw = text(value).replace(/,/g, '')
  if (!raw || /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(raw)) return null
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : null
}

function isFormulaCell(cell: ExcelJS.Cell): boolean {
  const value = cell.value
  return Boolean(value && typeof value === 'object' && 'formula' in value && typeof (value as { formula?: unknown }).formula === 'string')
}

function isExcelErrorCell(cell: ExcelJS.Cell): boolean {
  return /^#(N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)/i.test(text(cellValue(cell)))
}

function roundedQuantity(value: number): number {
  // Directory weights are stored to three decimals. Preserve that business
  // precision before validating so binary floating-point tails never turn a
  // valid `FCL × MT/CTR` value into a false six-decimal error.
  return Math.round((value + Number.EPSILON) * 1000) / 1000
}

function hash(parts: string[]) {
  return crypto.createHash('sha256').update(parts.join('\u001f')).digest('hex')
}

function isPlaceholderBooking(bookingNo: string) {
  return placeholderBookings.has(normalized(bookingNo).replace(/\s/g, ''))
}

export function xsyBusinessDate(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]))
  return `${values.year}-${values.month}-${values.day}`
}

type XsyIdentityInput = {
  bookingNo: string
  product2Value: string
  productValue: string
  portValue: string
  etd: string | null
  eta: string | null
  vesselName: string
  salesContractNo: string
  blNo: string
  aastarInvoiceNo: string
  fcls: number | null
  containerType: string
  quantityTon: number | null
  shipmentRemarks: string
}

function stableGroupKey(input: Pick<XsyIdentityInput, 'salesContractNo' | 'productValue' | 'portValue'>) {
  // The group is the durable supplier line family. Booking numbers mature from
  // placeholders and operational fields are revised, so none of those values
  // may define the persistent identity group.
  return hash([
    normalized(input.salesContractNo),
    normalized(input.productValue),
    normalized(input.portValue),
  ])
}

function exactFingerprint(input: XsyIdentityInput) {
  return hash([
    stableGroupKey(input),
    normalized(input.bookingNo),
    normalized(input.product2Value),
    normalized(input.vesselName),
    input.etd ?? '',
    input.eta ?? '',
    normalized(input.blNo),
    normalized(input.aastarInvoiceNo),
    input.fcls === null ? '' : String(input.fcls),
    normalized(input.containerType),
    input.quantityTon === null ? '' : input.quantityTon.toFixed(3),
    normalized(input.shipmentRemarks),
  ])
}

function bookingAgnosticFingerprint(input: XsyIdentityInput) {
  return hash([
    stableGroupKey(input),
    normalized(input.product2Value),
    normalized(input.vesselName),
    input.etd ?? '',
    input.eta ?? '',
    normalized(input.blNo),
    normalized(input.aastarInvoiceNo),
    input.fcls === null ? '' : String(input.fcls),
    normalized(input.containerType),
    input.quantityTon === null ? '' : input.quantityTon.toFixed(3),
    normalized(input.shipmentRemarks),
  ])
}

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

async function lockXsySource(client: Queryable, mode: 'shared' | 'exclusive') {
  if (!isTransactionClient(client)) return
  const lockFunction = mode === 'shared' ? 'pg_advisory_xact_lock_shared' : 'pg_advisory_xact_lock'
  try {
    await client.query(
      `select ${lockFunction}(hashtext($1::text), hashtext($2::text))`,
      ['shipment_import_mapping', XSY_SOURCE_KEY],
    )
  } catch (error) {
    // pg-mem and narrow fake clients do not implement PostgreSQL advisory
    // locks. Only that explicit adapter limitation may use the test fallback.
    if (isExplicitUnsupportedAdvisoryLockError(error)) return
    throw error
  }
}

function findWorksheet(workbook: ExcelJS.Workbook, name: string): ExcelJS.Worksheet | undefined {
  const key = normalized(name).replace(/\s/g, '')
  return workbook.worksheets.find((sheet) => normalized(sheet.name).replace(/\s/g, '') === key)
}

export async function isXsyWorkbook(buffer: Buffer): Promise<boolean> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  return Boolean(findWorksheet(workbook, XSY_SHEET_NORMALIZED))
}

function headerMap(sheet: ExcelJS.Worksheet): Map<string, number> {
  const map = new Map<string, number>()
  sheet.getRow(1).eachCell((cell, column) => {
    const value = normalized(text(cellValue(cell)))
    if (value) map.set(value, column)
  })
  return map
}

function requiredColumn(map: Map<string, number>, name: string): number {
  const column = map.get(normalized(name))
  if (!column) badRequestWithDetails('XSY 2026 工作表缺少必要列', { code: 'XSY_MISSING_HEADER', header: name })
  return column
}

function lookupDirectory(workbook: ExcelJS.Workbook): Map<string, number> {
  const sheet = findWorksheet(workbook, DIRECTORY_SHEET_NORMALIZED)
  if (!sheet) return new Map()
  const headers = headerMap(sheet)
  const productColumn = headers.get('PRODUCT') ?? headers.get('PRODUCT 2')
  const containerColumn = headers.get('CONTAINER TYPE')
  const mtColumn = headers.get('MT PER CTR') ?? headers.get('MT/CTR')
  if (!productColumn || !containerColumn || !mtColumn) return new Map()
  const lookup = new Map<string, number>()
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const product = normalized(text(cellValue(row.getCell(productColumn))))
    const container = normalized(text(cellValue(row.getCell(containerColumn))))
    const mt = numberValue(row.getCell(mtColumn))
    if (product && container && mt !== null && mt > 0) lookup.set(`${product}|${container}`, mt)
  }
  return lookup
}

async function mappingRevision(pool: Queryable): Promise<number> {
  const result = await pool.query<{ revision: number | string }>(
    'select revision from shipment_import_mapping_revisions where source_key = $1',
    [XSY_SOURCE_KEY],
  )
  return Number(result.rows[0]?.revision ?? 0)
}

async function listResolvedMappings(pool: Queryable): Promise<Map<string, ResolvedMapping>> {
  const result = await pool.query<MappingRow>(
    `select m.kind, m.source_value, m.normalized_value, m.resolution, m.target_id, m.updated_at,
            case when m.kind = 'product' then p.product_name else w.warehouse_name end as target_label,
            case when m.kind = 'product' then p.status = 'active' else w.status = 'active' end as target_active
       from shipment_import_mappings m
       left join products p on m.kind = 'product' and p.id = m.target_id
       left join warehouses w on m.kind = 'port' and w.id = m.target_id
      where m.source_key = $1`,
    [XSY_SOURCE_KEY],
  )
  const mappings = new Map<string, ResolvedMapping>()
  for (const row of result.rows) {
    const stale = row.resolution === 'mapped' && (!row.target_id || !row.target_label || row.target_active !== true)
    mappings.set(`${row.kind}:${row.normalized_value}`, {
      kind: row.kind,
      sourceValue: row.source_value,
      normalizedValue: row.normalized_value,
      resolution: stale ? 'stale' : row.resolution,
      targetId: stale ? null : row.target_id,
      targetLabel: stale ? null : row.target_label,
      updatedAt: row.updated_at,
    })
  }
  return mappings
}

async function readMappingSnapshot(pool: Queryable) {
  // Keep these reads sequential on one transaction snapshot. The source lock
  // prevents a PUT from committing between the mapping rows and their revision.
  const mappings = await listResolvedMappings(pool)
  const revision = await mappingRevision(pool)
  return { mappings, revision }
}

function resolveMapping(
  mappings: Map<string, ResolvedMapping>,
  kind: XsyMappingKind,
  sourceValue: string,
): ResolvedMapping {
  const normalizedValue = normalized(sourceValue)
  return mappings.get(`${kind}:${normalizedValue}`) ?? {
    kind,
    sourceValue,
    normalizedValue,
    resolution: 'unresolved',
    targetId: null,
    targetLabel: null,
  }
}

function candidates(rows: ParsedXsyRow[], kind: XsyMappingKind): ResolvedMappingCandidate[] {
  const grouped = new Map<string, ResolvedMappingCandidate>()
  for (const row of rows) {
    const mapping = kind === 'product' ? row.productMapping : row.portMapping
    if (!mapping.normalizedValue) continue
    const key = `${mapping.kind}:${mapping.normalizedValue}`
    const current = grouped.get(key)
    if (current) current.count += 1
    else grouped.set(key, { ...mapping, count: 1 })
  }
  return [...grouped.values()].sort((a, b) => b.count - a.count || a.sourceValue.localeCompare(b.sourceValue))
}

function metadataObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string') {
    try {
      const parsed = JSON.parse(value)
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? parsed as Record<string, unknown>
        : {}
    } catch {
      return {}
    }
  }
  return {}
}

function existingIdentity(row: ExistingXsyShipment) {
  const metadata = metadataObject(row.import_source_metadata)
  const storedGroup = typeof metadata.stableGroupKey === 'string' ? metadata.stableGroupKey : ''
  const storedFingerprint = typeof metadata.exactFingerprint === 'string' ? metadata.exactFingerprint : ''
  const storedBookingAgnosticFingerprint = typeof metadata.bookingAgnosticFingerprint === 'string'
    ? metadata.bookingAgnosticFingerprint
    : ''
  const bookingNo = text(row.booking_no)
  const productValue = text(metadata.product)
  const portValue = text(metadata.portOfDischarge)
  const salesContractNo = text(metadata.salesContractNo)
  const quantity = Number(row.quantity_ton)
  const identityInput: XsyIdentityInput = {
    bookingNo,
    product2Value: text(metadata.product2),
    productValue,
    portValue,
    eta: parseDateOnly(row.eta),
    etd: parseDateOnly(row.etd),
    vesselName: text(row.vessel_name),
    salesContractNo,
    blNo: text(metadata.blNo),
    aastarInvoiceNo: text(metadata.aastarInvoiceNo),
    fcls: Number.isFinite(Number(metadata.fcls)) ? Number(metadata.fcls) : null,
    containerType: text(metadata.containerType),
    quantityTon: Number.isFinite(quantity) ? quantity : null,
    shipmentRemarks: text(row.remark),
  }
  return {
    stableGroupKey: storedGroup || stableGroupKey(identityInput),
    exactFingerprint: storedFingerprint || exactFingerprint(identityInput),
    bookingAgnosticFingerprint: storedBookingAgnosticFingerprint || bookingAgnosticFingerprint(identityInput),
    normalizedBookingNo: typeof metadata.normalizedBookingNo === 'string'
      ? metadata.normalizedBookingNo
      : normalized(bookingNo),
  }
}

function sortExistingRows(rows: ExistingXsyShipment[]) {
  return [...rows].sort((a, b) =>
    a.import_source_row_key.localeCompare(b.import_source_row_key) || a.id.localeCompare(b.id))
}

function queueBy<T>(values: T[], keyOf: (value: T) => string) {
  const result = new Map<string, T[]>()
  for (const value of values) {
    const key = keyOf(value)
    const queue = result.get(key)
    if (queue) queue.push(value)
    else result.set(key, [value])
  }
  return result
}

function assignPersistentIdentities(rows: ParsedXsyRow[], existingRows: ExistingXsyShipment[]) {
  const existingByGroup = queueBy(existingRows, (row) => existingIdentity(row).stableGroupKey)
  const rowsByGroup = queueBy(rows, (row) => row.stableGroupKey)
  const allExistingKeys = new Set(existingRows.map((row) => row.import_source_row_key))

  for (const [groupKey, groupRows] of rowsByGroup) {
    const available = sortExistingRows(existingByGroup.get(groupKey) ?? [])
    const matchedExisting = new Set<string>()
    const match = (row: ParsedXsyRow, existing: ExistingXsyShipment) => {
      row.sourceRowKey = existing.import_source_row_key
      row.existingShipmentId = existing.id
      matchedExisting.add(existing.id)
    }

    const exactQueues = queueBy(available, (row) => existingIdentity(row).exactFingerprint)
    for (const row of [...groupRows].sort((a, b) => a.rowNumber - b.rowNumber)) {
      const exact = exactQueues.get(row.exactFingerprint)?.find((candidate) => !matchedExisting.has(candidate.id))
      if (exact) match(row, exact)
    }

    const bookingQueues = queueBy(
      available.filter((row) => !matchedExisting.has(row.id)),
      (row) => existingIdentity(row).normalizedBookingNo,
    )
    for (const row of groupRows.filter((candidate) => !candidate.existingShipmentId)) {
      const booking = normalized(row.bookingNo)
      if (isPlaceholderBooking(booking)) continue
      const existing = bookingQueues.get(booking)?.find((candidate) => !matchedExisting.has(candidate.id))
      if (existing) match(row, existing)
    }

    const remainingPlaceholderExisting = available.filter((row) =>
      !matchedExisting.has(row.id) && isPlaceholderBooking(existingIdentity(row).normalizedBookingNo))
    const placeholderExistingByContinuity = queueBy(
      remainingPlaceholderExisting,
      (row) => existingIdentity(row).bookingAgnosticFingerprint,
    )
    const unmatchedRowsByContinuity = queueBy(
      groupRows.filter((row) => !row.existingShipmentId),
      (row) => row.bookingAgnosticFingerprint,
    )
    for (const [continuityFingerprint, candidateRows] of unmatchedRowsByContinuity) {
      const placeholderCandidates = placeholderExistingByContinuity.get(continuityFingerprint) ?? []
      if (candidateRows.length === 1 && placeholderCandidates.length === 1) {
        match(candidateRows[0], placeholderCandidates[0])
      }
    }

    const remainingRows = groupRows
      .filter((row) => !row.existingShipmentId)
      .sort((a, b) => a.exactFingerprint.localeCompare(b.exactFingerprint) || a.rowNumber - b.rowNumber)
    const remainingExisting = available
      .filter((row) => !matchedExisting.has(row.id))
      .sort((a, b) => {
        const fingerprintOrder = existingIdentity(a).exactFingerprint.localeCompare(existingIdentity(b).exactFingerprint)
        return fingerprintOrder || a.import_source_row_key.localeCompare(b.import_source_row_key) || a.id.localeCompare(b.id)
      })

    // A fallback is safe only when this workbook contains exactly one
    // remaining row for every remaining persisted row in the stable group.
    // This covers placeholder-to-booking and single-row revisions without
    // guessing when rows were inserted or removed.
    if (remainingRows.length > 0 && remainingRows.length === remainingExisting.length) {
      remainingRows.forEach((row, index) => match(row, remainingExisting[index]))
    }

    const newRows = groupRows
      .filter((row) => !row.existingShipmentId)
      .sort((a, b) => a.exactFingerprint.localeCompare(b.exactFingerprint) || a.rowNumber - b.rowNumber)
    let ordinal = 1
    for (const row of newRows) {
      let candidate = `group:${groupKey}:${ordinal}`
      while (allExistingKeys.has(candidate)) {
        ordinal += 1
        candidate = `group:${groupKey}:${ordinal}`
      }
      row.sourceRowKey = candidate
      allExistingKeys.add(candidate)
      ordinal += 1
    }
  }
}

async function loadExistingXsyShipments(pool: Queryable, forUpdate: boolean): Promise<ExistingXsyShipment[]> {
  const result = await pool.query<ExistingXsyShipment>(
    `select id, import_source_row_key, import_source_metadata, booking_no, vessel_name,
            etd, eta, quantity_ton, remark
       from shipments where import_source_key = $1 and import_source_row_key is not null
      order by import_source_row_key, id${forUpdate ? '\n      for update' : ''}`,
    [XSY_SOURCE_KEY],
  )
  return result.rows
}

async function parseXsyShipmentImport(
  pool: Queryable,
  buffer: Buffer,
  businessDate: string,
  forUpdate: boolean,
): Promise<XsyParseResult> {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  const sheet = findWorksheet(workbook, XSY_SHEET_NORMALIZED)
  if (!sheet) badRequest('未找到 XSY 2026 工作表')
  const headers = headerMap(sheet)
  const columns = {
    bookingNo: requiredColumn(headers, 'BC NO'),
    product: requiredColumn(headers, 'PRODUCT'),
    product2: requiredColumn(headers, 'PRODUCT 2'),
    vesselName: requiredColumn(headers, 'Vessel Name'),
    etd: requiredColumn(headers, 'ETD POL'),
    port: requiredColumn(headers, 'Port of Discharge'),
    eta: requiredColumn(headers, 'ETA POD'),
    fcls: requiredColumn(headers, 'No. of FCLs'),
    quantity: requiredColumn(headers, 'Quantity (MT)'),
    containerType: requiredColumn(headers, 'CONTAINER TYPE'),
    salesContractNo: requiredColumn(headers, 'Sales Contract No'),
    blNo: requiredColumn(headers, 'BL NO.'),
    aastarInvoiceNo: requiredColumn(headers, 'AASTAR Invoice No'),
    shipmentRemarks: requiredColumn(headers, 'Shipment Remarks'),
  }
  const { mappings, revision } = await readMappingSnapshot(pool)
  const directory = lookupDirectory(workbook)
  const rows: ParsedXsyRow[] = []
  const errors: RowIssue[] = []
  let skippedRows = 0
  let recalculatedRows = 0
  let validRows = 0
  let missingRows = 0
  let todayOrFutureRows = 0
  let historicalRows = 0
  let invalidEtaRows = 0
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    const bookingNo = text(cellValue(row.getCell(columns.bookingNo)))
    const productValue = text(cellValue(row.getCell(columns.product)))
    const product2Value = text(cellValue(row.getCell(columns.product2)))
    const portValue = text(cellValue(row.getCell(columns.port)))
    const vesselName = text(cellValue(row.getCell(columns.vesselName)))
    const etd = cellDate(row.getCell(columns.etd))
    const eta = cellDate(row.getCell(columns.eta))
    const fcls = numberValue(row.getCell(columns.fcls))
    const containerType = text(cellValue(row.getCell(columns.containerType)))
    const salesContractNo = text(cellValue(row.getCell(columns.salesContractNo)))
    const blNo = text(cellValue(row.getCell(columns.blNo)))
    const aastarInvoiceNo = text(cellValue(row.getCell(columns.aastarInvoiceNo)))
    const shipmentRemarks = text(cellValue(row.getCell(columns.shipmentRemarks)))
    if (!bookingNo && !productValue && !product2Value && !portValue && !eta && !salesContractNo) {
      skippedRows += 1
      continue
    }
    const issues: RowIssue[] = []
    const warnings: RowIssue[] = []
    const quantityCell = row.getCell(columns.quantity)
    const cachedQuantity = numberValue(quantityCell)
    const mustRecalculateQuantity = isFormulaCell(quantityCell) || isExcelErrorCell(quantityCell) || cachedQuantity === null
    let quantityTon = mustRecalculateQuantity ? null : cachedQuantity
    let quantitySource: ParsedXsyRow['quantitySource'] = quantityTon === null ? 'missing' : 'numeric'
    if (mustRecalculateQuantity) {
      const perContainer = directory.get(`${normalized(product2Value)}|${normalized(containerType)}`)
      if (fcls !== null && fcls > 0 && perContainer !== undefined) {
        quantityTon = roundedQuantity(fcls * perContainer)
        quantitySource = 'recalculated'
        recalculatedRows += 1
        if (cachedQuantity !== null && Math.abs(cachedQuantity - quantityTon) > 0.001) {
          warnings.push({ rowNumber, code: 'XSY_QUANTITY_CACHE_MISMATCH', message: 'Quantity (MT) 的 Excel 缓存值与 Directory (2) 回算结果不一致，已采用回算结果' })
        }
      } else {
        missingRows += 1
        issues.push({ rowNumber, code: 'XSY_QUANTITY_LOOKUP_MISSING', message: 'Quantity (MT) 无法从 Directory (2) 回算，请补齐 PRODUCT 2、CONTAINER TYPE、No. of FCLs 或目录配置' })
      }
    }
    if (quantityTon !== null) {
      try {
        positiveNumeric12Scale3Number(quantityTon, 'Quantity (MT)')
        validRows += 1
      } catch {
        issues.push({ rowNumber, code: 'XSY_QUANTITY_INVALID', message: 'Quantity (MT) 必须是大于 0 的有效数值' })
      }
    }
    if (!mustRecalculateQuantity && cachedQuantity !== null && fcls !== null && fcls > 0) {
      const perContainer = directory.get(`${normalized(product2Value)}|${normalized(containerType)}`)
      if (perContainer !== undefined && Math.abs(cachedQuantity - roundedQuantity(fcls * perContainer)) > 0.001) {
        warnings.push({ rowNumber, code: 'XSY_QUANTITY_LOOKUP_MISMATCH', message: 'Quantity (MT) 与 Directory (2) 回算结果不一致，已保留表中数值，请核对源表' })
      }
    }
    if (!eta) {
      invalidEtaRows += 1
      issues.push({ rowNumber, code: 'XSY_ETA_POD_INVALID', message: 'ETA POD 必须是有效日期' })
    } else if (eta >= businessDate) todayOrFutureRows += 1
    else historicalRows += 1
    const productMapping = resolveMapping(mappings, 'product', productValue)
    const portMapping = resolveMapping(mappings, 'port', portValue)
    if (!productValue) issues.push({ rowNumber, code: 'XSY_PRODUCT_EMPTY', message: 'PRODUCT 不能为空' })
    else if (productMapping.resolution === 'unresolved') issues.push({ rowNumber, code: 'XSY_PRODUCT_UNMAPPED', message: `PRODUCT「${productValue}」尚未映射到 Stoka 产品，也未标记为不导入` })
    else if (productMapping.resolution === 'stale') issues.push({ rowNumber, code: 'XSY_PRODUCT_MAPPING_STALE', message: `PRODUCT「${productValue}」映射的 Stoka 产品已停用或不存在` })
    if (!portValue) issues.push({ rowNumber, code: 'XSY_PORT_EMPTY', message: 'Port of Discharge 不能为空' })
    else if (portMapping.resolution === 'unresolved') issues.push({ rowNumber, code: 'XSY_PORT_UNMAPPED', message: `Port of Discharge「${portValue}」尚未映射到 Stoka 仓库，也未标记为不导入` })
    else if (portMapping.resolution === 'stale') issues.push({ rowNumber, code: 'XSY_PORT_MAPPING_STALE', message: `Port of Discharge「${portValue}」映射的 Stoka 仓库已停用或不存在` })
    const identityInput = { bookingNo, product2Value, productValue, portValue, eta, vesselName, etd, salesContractNo, blNo, aastarInvoiceNo, fcls, containerType, quantityTon, shipmentRemarks }
    const parsed: ParsedXsyRow = {
      rowNumber,
      bookingNo,
      productValue,
      product2Value,
      vesselName,
      etd,
      portValue,
      eta,
      fcls,
      containerType,
      quantityTon,
      quantitySource,
      salesContractNo,
      blNo,
      aastarInvoiceNo,
      shipmentRemarks,
      sourceRowKey: '',
      stableGroupKey: stableGroupKey(identityInput),
      exactFingerprint: exactFingerprint(identityInput),
      bookingAgnosticFingerprint: bookingAgnosticFingerprint(identityInput),
      existingShipmentId: null,
      issues,
      warnings,
      productMapping,
      portMapping,
    }
    rows.push(parsed)
    if (!isIgnoredRow(parsed)) errors.push(...issues)
  }
  const existingRows = rows.length ? await loadExistingXsyShipments(pool, forUpdate) : []
  assignPersistentIdentities(rows, existingRows)
  const importRows = rows.filter((row) => row.productMapping.resolution !== 'ignored' && row.portMapping.resolution !== 'ignored' && row.issues.length === 0)
  const defaultBlockingRows = rows.filter((row) =>
    !isIgnoredRow(row) && row.eta !== null && row.eta >= businessDate && row.issues.length > 0).length
  return {
    source: { kind: 'xsy', sheetName: sheet.name, mappingRevision: revision, businessDate, formula: { recalculatedRows, validRows, missingRows }, scope: { todayOrFutureRows, historicalRows, invalidEtaRows, blockingRows: defaultBlockingRows }, productMappings: candidates(rows, 'product'), portMappings: candidates(rows, 'port') },
    rows,
    errors,
    summary: { totalRows: rows.length, importRows: importRows.length, createRows: importRows.filter((row) => !row.existingShipmentId).length, updateRows: importRows.filter((row) => row.existingShipmentId).length, skippedRows, errorRows: new Set(errors.map((issue) => issue.rowNumber)).size },
  }
}

export async function previewXsyShipmentImport(pool: Queryable, buffer: Buffer): Promise<XsyParseResult> {
  return withTransaction(pool, async (client) => {
    await lockXsySource(client, 'shared')
    return parseXsyShipmentImport(client, buffer, xsyBusinessDate(), false)
  })
}

function isIgnoredRow(row: ParsedXsyRow) {
  return row.productMapping.resolution === 'ignored' || row.portMapping.resolution === 'ignored'
}

function dispositionFor(
  row: ParsedXsyRow,
  scope: 'today_and_future' | 'all',
  businessDate: string,
) {
  if (row.productMapping.resolution === 'ignored' && row.portMapping.resolution === 'ignored') {
    return { disposition: 'ignored', reason: 'product_and_port_mapping_ignored' }
  }
  if (row.productMapping.resolution === 'ignored') {
    return { disposition: 'ignored', reason: 'product_mapping_ignored' }
  }
  if (row.portMapping.resolution === 'ignored') {
    return { disposition: 'ignored', reason: 'port_mapping_ignored' }
  }
  if (!row.eta) return { disposition: 'out_of_scope', reason: 'invalid_eta' }
  if (scope === 'today_and_future' && row.eta < businessDate) {
    return { disposition: 'out_of_scope', reason: 'historical_eta' }
  }
  if (row.issues.length > 0) return { disposition: 'blocked', reason: 'row_validation_failed' }
  return row.existingShipmentId
    ? { disposition: 'update', reason: 'matched_existing_import' }
    : { disposition: 'create', reason: 'new_import_row' }
}

function publicRow(
  row: ParsedXsyRow,
  scope: 'today_and_future' | 'all',
  businessDate: string,
) {
  const disposition = dispositionFor(row, scope, businessDate)
  return {
    rowNumber: row.rowNumber,
    sourceRow: row.rowNumber,
    mode: disposition.disposition === 'create' || disposition.disposition === 'update'
      ? disposition.disposition
      : 'skip',
    disposition: disposition.disposition,
    reason: disposition.reason,
    bookingNo: row.bookingNo,
    productValue: row.productValue,
    product2Value: row.product2Value,
    portOfDischarge: row.portValue,
    vesselName: row.vesselName,
    warehouseName: row.portMapping.targetLabel ?? row.portValue,
    productName: row.productMapping.targetLabel ?? row.productValue,
    etd: row.etd,
    eta: row.eta ?? '',
    quantityTon: row.quantityTon === null ? '' : row.quantityTon.toFixed(3),
    issueCodes: row.issues.map((issue) => issue.code),
    warningCodes: row.warnings.map((warning) => warning.code),
  }
}

export async function previewXsyShipmentImportResponse(pool: Queryable, buffer: Buffer, options: { scope?: unknown } = {}) {
  const parsed = await previewXsyShipmentImport(pool, buffer)
  const scope = options.scope === 'all' ? 'all' : 'today_and_future'
  const businessDate = parsed.source.businessDate
  const selectedRows = parsed.rows.filter((row) => isInImportScope(row, scope, businessDate))
  const importRows = selectedRows.filter((row) => shouldImport(row, scope, businessDate))
  const blockingRows = selectedRows.filter((row) => !isIgnoredRow(row) && row.issues.length > 0)
  const blockingIssues = blockingRows.flatMap((row) => row.issues)
  const nonBlockingIssues = parsed.rows
    .filter((row) => isIgnoredRow(row) || !isInImportScope(row, scope, businessDate))
    .flatMap((row) => row.issues)
  const warnings = [...parsed.rows.flatMap((row) => row.warnings), ...nonBlockingIssues]
  return {
    summary: {
      ...parsed.summary,
      importRows: importRows.length,
      createRows: importRows.filter((row) => !row.existingShipmentId).length,
      updateRows: importRows.filter((row) => row.existingShipmentId).length,
      skippedRows: parsed.rows.length - importRows.length,
      errorRows: blockingRows.length,
    },
    scope,
    businessDate,
    blockingRows: blockingRows.length,
    errorCount: blockingIssues.length,
    warningCount: warnings.length,
    errors: blockingIssues.slice(0, MAX_PUBLIC_ISSUES),
    warnings: warnings.slice(0, MAX_PUBLIC_ISSUES),
    rows: parsed.rows.map((row) => publicRow(row, scope, businessDate)),
    source: parsed.source,
  }
}

async function xsyMappingsResponse(pool: Queryable) {
  const { mappings, revision } = await readMappingSnapshot(pool)
  return {
    sourceKey: XSY_SOURCE_KEY,
    mappingRevision: revision,
    mappings: [...mappings.values()].map((mapping) => ({ ...mapping, updatedAt: mapping.updatedAt ?? null })),
  }
}

export async function getXsyMappings(pool: Queryable) {
  return withTransaction(pool, async (client) => {
    await lockXsySource(client, 'shared')
    return xsyMappingsResponse(client)
  })
}

async function assertMappingTarget(pool: Queryable, kind: XsyMappingKind, targetId: string | undefined) {
  if (!targetId) badRequest('映射到 Stoka 数据时必须选择目标')
  const table = kind === 'product' ? 'products' : 'warehouses'
  const result = await pool.query<{ id: string }>(`select id from ${table} where id = $1 and status = 'active'`, [targetId])
  if (!result.rows[0]) badRequest(kind === 'product' ? '目标产品不存在或已停用' : '目标仓库不存在或已停用')
}

export async function putXsyMappings(
  pool: Queryable,
  userId: string | undefined,
  input: unknown,
) {
  const body = input as { sourceKey?: unknown; mappings?: unknown }
  if (body.sourceKey !== XSY_SOURCE_KEY || !Array.isArray(body.mappings) || body.mappings.length === 0) {
    badRequest('请提交 XSY 产品或港口映射')
  }
  const clean: Array<{ kind: XsyMappingKind; sourceValue: string; normalizedValue: string; resolution: 'mapped' | 'ignored'; targetId?: string }> = body.mappings.map((raw) => {
    const value = raw as { kind?: unknown; sourceValue?: unknown; resolution?: unknown; targetId?: unknown }
    const kind = value.kind === 'product' || value.kind === 'port' ? value.kind : null
    const sourceValue = text(value.sourceValue)
    const resolution = value.resolution === 'mapped' || value.resolution === 'ignored' ? value.resolution : null
    if (!kind || !sourceValue || !resolution) badRequest('映射字段不正确')
    return { kind, sourceValue, normalizedValue: normalized(sourceValue), resolution, targetId: value.targetId ? String(value.targetId).trim() : undefined }
  })
  return withTransaction(pool, async (client) => {
    await lockXsySource(client, 'exclusive')
    for (const mapping of clean) if (mapping.resolution === 'mapped') await assertMappingTarget(client, mapping.kind, mapping.targetId)
    for (const mapping of clean) if (mapping.resolution === 'ignored' && mapping.targetId) badRequest('不导入映射不能设置目标')
    for (const mapping of clean) {
      await client.query(
      `insert into shipment_import_mappings (id, source_key, kind, source_value, normalized_value, resolution, target_id, updated_at, updated_by)
       values ($1, $2, $3, $4, $5, $6, $7, now(), $8)
       on conflict (source_key, kind, normalized_value) do update
         set source_value = excluded.source_value, resolution = excluded.resolution, target_id = excluded.target_id,
             updated_at = now(), updated_by = excluded.updated_by`,
      [createId('SIMAP'), XSY_SOURCE_KEY, mapping.kind, mapping.sourceValue, mapping.normalizedValue, mapping.resolution, mapping.resolution === 'mapped' ? mapping.targetId ?? null : null, userId ?? null],
      )
    }
    const revision = await client.query<{ revision: number | string }>(
    `insert into shipment_import_mapping_revisions (source_key, revision, updated_at) values ($1, 1, now())
     on conflict (source_key) do update set revision = shipment_import_mapping_revisions.revision + 1, updated_at = now()
     returning revision`,
    [XSY_SOURCE_KEY],
    )
    await logOperation(client, { userId, actionType: 'update_import_mapping', objectType: 'shipment_import_mapping', objectId: XSY_SOURCE_KEY, newValue: clean.map(({ targetId, ...mapping }) => ({ ...mapping, targetId: targetId ?? null })) })
    const result = await xsyMappingsResponse(client)
    return { ...result, mappingRevision: Number(revision.rows[0]?.revision ?? result.mappingRevision) }
  })
}

function isInImportScope(
  row: ParsedXsyRow,
  scope: 'today_and_future' | 'all',
  businessDate: string,
) {
  return row.eta !== null && (scope === 'all' || row.eta >= businessDate)
}

function shouldImport(
  row: ParsedXsyRow,
  scope: 'today_and_future' | 'all',
  businessDate: string,
) {
  return isInImportScope(row, scope, businessDate) &&
    row.issues.length === 0 &&
    !isIgnoredRow(row)
}

export async function confirmXsyShipmentImport(
  pool: Queryable,
  userId: string | undefined,
  buffer: Buffer,
  options: { mappingRevision?: unknown; scope?: unknown },
) {
  if (options.mappingRevision === undefined || String(options.mappingRevision).trim() === '') {
    badRequest('请先完成预检并提交当前映射版本')
  }
  return withTransaction(pool, async (client) => {
    await lockXsySource(client, 'exclusive')
    const businessDate = xsyBusinessDate()
    const parsed = await parseXsyShipmentImport(client, buffer, businessDate, true)
    if (!Number.isInteger(Number(options.mappingRevision)) || Number(options.mappingRevision) !== parsed.source.mappingRevision) {
      throw new HttpError(409, '映射已更新，请重新预检文件', { code: 'XSY_MAPPING_REVISION_STALE', mappingRevision: parsed.source.mappingRevision })
    }
    const scope = options.scope === 'all' ? 'all' : 'today_and_future'
    const selectedRows = parsed.rows.filter((row) => isInImportScope(row, scope, businessDate))
    const blockingRows = selectedRows.filter((row) => !isIgnoredRow(row) && row.issues.length > 0)
    const blocking = blockingRows.flatMap((row) => row.issues)
    if (blocking.length) {
      badRequestWithDetails('XSY 船期文件存在阻断问题，请处理后重新导入', {
        summary: {
          ...parsed.summary,
          scope,
          selectedRows: selectedRows.length,
          skippedRows: parsed.rows.length - selectedRows.length,
          errorRows: blockingRows.length,
        },
        blockingRows: blockingRows.length,
        errorCount: blocking.length,
        errors: blocking.slice(0, MAX_PUBLIC_ISSUES),
      })
    }
    const importRows = parsed.rows.filter((row) => shouldImport(row, scope, businessDate))
    let created = 0
    let updated = 0
    for (const row of importRows) {
      const input = {
        productId: row.productMapping.targetId,
        targetWarehouseId: row.portMapping.targetId,
        quantityTon: row.quantityTon,
        eta: row.eta,
        remark: row.shipmentRemarks || undefined,
      }
      const sourceFields = {
        etd: row.etd,
        ...(row.bookingNo ? { bookingNo: row.bookingNo } : {}),
        ...(row.vesselName ? { vesselName: row.vesselName } : {}),
      }
      const saved = row.existingShipmentId
        ? await updateShipment(client, userId, row.existingShipmentId, input, { sourceFields })
        : await createShipment(client, userId, input, { sourceFields })
      if (row.existingShipmentId) updated += 1
      else created += 1
      await client.query(
        `update shipments set import_source_key = $2, import_source_row_key = $3,
            import_source_metadata = $4::jsonb, updated_at = now() where id = $1`,
        [
          saved.id,
          XSY_SOURCE_KEY,
          row.sourceRowKey,
          JSON.stringify({
            identityVersion: XSY_IDENTITY_VERSION,
            stableGroupKey: row.stableGroupKey,
            exactFingerprint: row.exactFingerprint,
            bookingAgnosticFingerprint: row.bookingAgnosticFingerprint,
            normalizedBookingNo: normalized(row.bookingNo),
            sourceRow: row.rowNumber,
            product: row.productValue,
            product2: row.product2Value,
            portOfDischarge: row.portValue,
            salesContractNo: row.salesContractNo,
            blNo: row.blNo,
            aastarInvoiceNo: row.aastarInvoiceNo,
            containerType: row.containerType,
            fcls: row.fcls,
            quantitySource: row.quantitySource,
          }),
        ],
      )
    }
    await logOperation(client, { userId, actionType: 'import_xsy_shipments', objectType: 'shipment_import', objectId: XSY_SOURCE_KEY, newValue: { scope, created, updated, sourceRows: importRows.length, mappingRevision: parsed.source.mappingRevision } })
    return {
      summary: {
        ...parsed.summary,
        totalRows: parsed.rows.length,
        importRows: importRows.length,
        createRows: created,
        updateRows: updated,
        skippedRows: parsed.rows.length - importRows.length,
        errorRows: 0,
      },
      rows: importRows.map((row) => publicRow(row, scope, businessDate)),
      source: parsed.source,
      scope,
      businessDate,
    }
  })
}
