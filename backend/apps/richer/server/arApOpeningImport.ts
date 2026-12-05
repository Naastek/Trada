import { createHash, randomUUID } from 'node:crypto'
import ExcelJS from 'exceljs'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { acquireAdvisoryXactLock } from '@trada/core-db/richer-finance'
import type { RicherActor } from './domain.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission } from './permissions.js'
import {
  absDecimal,
  parseMoney,
  roundToMoney,
  ZERO_DEC,
  type ArApCurrency,
  type ArApDirection,
  type ArApSourceType,
} from './arApLedgerMath.js'
import {
  ArApRepository,
  computeInvoiceUniqueKeys,
  normalizeInvoiceNumber,
} from './arApRepository.js'
import { getTableColumns } from './arApSourceValuation.js'
import { nextArApCode } from './arApSchemaBootstrap.js'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MULTI_INVOICE_SPLIT_RE = /[,，;；、\n\r/]+/

export interface OpeningImportManualMapping {
  erpDocNo: string
  executionId: string
  partyId?: string
}

export interface OpeningImportRequestInput {
  direction: ArApDirection
  ownEntityId: string
  currency: ArApCurrency
  cutoffDate: string
  fileName: string
  fileBuffer: Buffer
  manualMappings?: OpeningImportManualMapping[]
}

export interface ParsedErpRow {
  excelRowNumber: number
  seqNo: string | null
  docStatusText: string
  docDate: string | null
  erpDocNo: string
  partyName: string
  /** Raw parsed strings preserving blank cells as null (P1-2: never fabricate 0 in raw view) */
  settledPaidRaw: string | null
  unsettledRaw: string | null
  invoicedRaw: string | null
  uninvoicedRaw: string | null
  invoiceNumberRaw: string | null
  productCode: string | null
  productName: string | null
  relatedOrderNo: string | null
  relatedReturnNo: string | null
}

export interface OpeningPreviewRowResult {
  excelRowNumber: number
  erpDocNo: string
  lineKey: string
  identityKey: string
  partyName: string
  matchedPartyId: string | null
  matchedSourceType: ArApSourceType | null
  matchedSourceId: string | null
  matchedContractId: string | null
  invoiceNumber: string | null
  /** Preserved raw values (null = blank/unknown in Excel) */
  settledPaidRaw: string | null
  unsettledRaw: string | null
  invoicedRaw: string | null
  uninvoicedRaw: string | null
  effectiveDocTotal: string | null
  effectiveInvoiced: string | null
  effectiveSettled: string | null
  effectiveUnsettled: string | null
  errors: string[]
  warnings: string[]
}

export interface OpeningPreviewInvoiceGroup {
  invoiceNumber: string
  partyId: string | null
  partyName: string
  rowCount: number
  importedAllocatedSum: string
  issueDateStatus: 'pending_verification'
  totalAmountStatus: 'pending_verification'
  openingSettlementStatus: 'confirmed' | 'pending_verification'
  errors: string[]
}

export interface OpeningImportPreviewReport {
  fileSha256: string
  direction: ArApDirection
  ownEntityId: string
  currency: ArApCurrency
  cutoffDate: string
  canCommit: boolean
  blockingErrorCount: number
  warningCount: number
  totalRows: number
  matchedRows: number
  unmatchedRows: number
  invoiceGroups: OpeningPreviewInvoiceGroup[]
  rows: OpeningPreviewRowResult[]
  globalErrors: string[]
}

function cellText(cell: ExcelJS.Cell): string {
  const val = cell.value
  if (val === null || val === undefined) return ''
  if (typeof val === 'string') return val.trim()
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : ''
  if (val instanceof Date) return val.toISOString().slice(0, 10)
  if (typeof val === 'object') {
    if ('result' in val && val.result !== undefined && val.result !== null) {
      return val.result instanceof Date ? val.result.toISOString().slice(0, 10) : String(val.result).trim()
    }
    if ('richText' in val && Array.isArray(val.richText)) {
      return val.richText.map((r: { text?: string }) => r.text ?? '').join('').trim()
    }
    if ('text' in val && typeof val.text === 'string') return val.text.trim()
  }
  return String(val).trim()
}

function normalizeText(value: string): string {
  return value.normalize('NFKC').replace(/\s+/gu, '').toLowerCase()
}

function parseOptionalExcelMoney(raw: string): { raw: string | null; value: ReturnType<typeof parseMoney> | null; error?: string } {
  const cleaned = raw.normalize('NFKC').replace(/[,，\s]/gu, '').trim()
  if (!cleaned) return { raw: null, value: null }
  if (!/^-?\d+(?:\.\d{1,6})?$/.test(cleaned)) {
    return { raw: cleaned, value: null, error: `金额格式无效（${raw}）` }
  }
  const dec = roundToMoney(parseMoney(cleaned))
  return { raw: dec.toString(2), value: dec }
}

function normalizeExcelDate(raw: string): string | null {
  const s = raw.trim()
  if (!s) return null
  if (DATE_RE.test(s.slice(0, 10))) return s.slice(0, 10)
  const slash = /^(\d{4})[/.-](\d{1,2})[/.-](\d{1,2})$/.exec(s)
  if (slash) {
    return `${slash[1]}-${slash[2]!.padStart(2, '0')}-${slash[3]!.padStart(2, '0')}`
  }
  return null
}

/**
 * Parses an external ERP reconciliation workbook (such as `合同管理 财务需求(1).xlsx`)
 * into structured rows while preserving blank cells as `null`.
 */
export async function parseErpOpeningWorkbook(buffer: Buffer): Promise<ParsedErpRow[]> {
  const wb = new ExcelJS.Workbook()
  try {
    await wb.xlsx.load(buffer as unknown as Parameters<ExcelJS.Workbook['xlsx']['load']>[0])
  } catch {
    throw new HttpError(400, '无法解析上传的 Excel（.xlsx）文件，请确认文件未损坏')
  }

  const sheet = wb.worksheets.find((ws) => ws.actualRowCount > 0)
  if (!sheet) throw new HttpError(400, 'Excel 文件中未找到包含数据的工作表')

  // Locate header row (first non-empty row containing 单据编号)
  let headerRowIdx = -1
  const colIndex = new Map<string, number>()

  for (let r = 1; r <= Math.min(10, sheet.rowCount); r += 1) {
    const row = sheet.getRow(r)
    const map = new Map<string, number>()
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const text = cellText(cell).replace(/\s+/gu, '')
      if (text) map.set(text, col)
    })
    if (map.has('单据编号') && (map.has('开票金额') || map.has('未核销收款') || map.has('未核销付款'))) {
      headerRowIdx = r
      for (const [k, v] of map.entries()) colIndex.set(k, v)
      break
    }
  }

  if (headerRowIdx < 0) {
    throw new HttpError(400, '未识别到标准 ERP 对账表头（须包含「单据编号」「开票金额」「未核销收款/付款」等列）')
  }

  const findCol = (...names: string[]) => {
    for (const n of names) {
      const idx = colIndex.get(n)
      if (idx) return idx
    }
    return null
  }

  const cSeq = findCol('序号')
  const cStatus = findCol('单据状态')
  const cDate = findCol('单据日期')
  const cDocNo = findCol('单据编号')!
  const cParty = findCol('客户', '供应商', '往来单位')
  const cSettled = findCol('已核销收款', '已核销付款', '已收款', '已付款')
  const cUnsettled = findCol('未核销收款', '未核销付款', '未收款', '未付款')
  const cInvoiced = findCol('开票金额', '已开票金额')
  const cUninvoiced = findCol('未开票金额')
  const cInvoiceNo = findCol('发票号码', '发票号')
  const cProdCode = findCol('商品编码', '产品编码')
  const cProdName = findCol('商品名称', '产品名称')
  const cOrderNo = findCol('关联销售订单号', '关联采购订单号', '关联订单号')
  const cReturnNo = findCol('关联销售退货单号', '关联采购退货单号', '关联退货单号')

  const parsedRows: ParsedErpRow[] = []
  for (let r = headerRowIdx + 1; r <= sheet.rowCount; r += 1) {
    const row = sheet.getRow(r)
    const docNo = cellText(row.getCell(cDocNo))
    const partyName = cParty ? cellText(row.getCell(cParty)) : ''
    const invoiceRaw = cInvoiceNo ? cellText(row.getCell(cInvoiceNo)) : ''
    const settledStr = cSettled ? cellText(row.getCell(cSettled)) : ''
    const unsettledStr = cUnsettled ? cellText(row.getCell(cUnsettled)) : ''
    const invoicedStr = cInvoiced ? cellText(row.getCell(cInvoiced)) : ''
    const uninvoicedStr = cUninvoiced ? cellText(row.getCell(cUninvoiced)) : ''

    // Skip completely empty trailing rows
    if (!docNo && !partyName && !invoiceRaw && !settledStr && !unsettledStr && !invoicedStr && !uninvoicedStr) {
      continue
    }

    parsedRows.push({
      excelRowNumber: r,
      seqNo: cSeq ? cellText(row.getCell(cSeq)) || null : null,
      docStatusText: cStatus ? cellText(row.getCell(cStatus)) : '',
      docDate: cDate ? normalizeExcelDate(cellText(row.getCell(cDate))) : null,
      erpDocNo: docNo,
      partyName,
      settledPaidRaw: settledStr || null,
      unsettledRaw: unsettledStr || null,
      invoicedRaw: invoicedStr || null,
      uninvoicedRaw: uninvoicedStr || null,
      invoiceNumberRaw: invoiceRaw || null,
      productCode: cProdCode ? cellText(row.getCell(cProdCode)) || null : null,
      productName: cProdName ? cellText(row.getCell(cProdName)) || null : null,
      relatedOrderNo: cOrderNo ? cellText(row.getCell(cOrderNo)) || null : null,
      relatedReturnNo: cReturnNo ? cellText(row.getCell(cReturnNo)) || null : null,
    })
  }

  return parsedRows
}

export class ArApOpeningImportService {
  constructor(
    private readonly pool: Pick<Pool, 'query' | 'connect'>,
    private readonly repo: ArApRepository,
  ) {}

  private assertPermission(actor: RicherActor) {
    if (!actor.isPlatformAdmin && !hasRicherPermission(actor, 'settlements.manage')) {
      throw new HttpError(403, '没有历史期初导入权限（settlements.manage）')
    }
  }

  /**
   * Dry-run preview (zero DB writes) enforcing:
   * - 3B: Mandatory matching against existing historical contracts & orders (blocks orphan rows)
   * - P1-2: Strict F+G = H+I equation check preserving blank cells as unknown, multi-order invoice grouping,
   *   pending_verification for unknown issue dates / whole-invoice totals / split payments,
   *   and stable ERP identity duplicate detection.
   */
  async previewImport(actor: RicherActor, input: OpeningImportRequestInput): Promise<OpeningImportPreviewReport> {
    this.assertPermission(actor)
    return this.buildPreview(this.pool, input)
  }

  private async buildPreview(
    client: Pick<Pool | PoolClient, 'query'>,
    input: OpeningImportRequestInput,
  ): Promise<OpeningImportPreviewReport> {
    if (input.direction !== 'receivable' && input.direction !== 'payable') {
      throw new HttpError(400, 'direction 必须是 receivable 或 payable')
    }
    if (!['CNY', 'USD', 'HKD', 'EUR'].includes(input.currency)) {
      throw new HttpError(400, 'currency 必须是 CNY、USD、HKD 或 EUR（禁止静默猜测币种）')
    }
    if (!DATE_RE.test(input.cutoffDate)) {
      throw new HttpError(400, 'cutoffDate 必须是 YYYY-MM-DD 格式')
    }

    const fileSha256 = createHash('sha256').update(input.fileBuffer).digest('hex')
    const parsedRows = await parseErpOpeningWorkbook(input.fileBuffer)
    const globalErrors: string[] = []

    // Verify own entity exists & active
    const ownEntity = (
      await client.query<QueryResultRow>(`SELECT id, name, status FROM own_entities WHERE id = $1`, [input.ownEntityId])
    ).rows[0]
    if (!ownEntity) {
      globalErrors.push('所选我方主体不存在')
    }

    // Check closed period for cutoffDate
    try {
      await this.repo.assertBusinessDateNotInClosedPeriod(client, {
        effectiveDate: input.cutoffDate,
        direction: input.direction,
        ownEntityId: input.ownEntityId,
        currency: input.currency,
        actionLabel: '期初导入',
      })
    } catch (err) {
      globalErrors.push(err instanceof Error ? err.message : '期初截止日落入已关账期间')
    }

    if (parsedRows.length === 0) {
      globalErrors.push('Excel 中没有有效数据行')
    }

    // Load parties & customer titles for matching
    const parties = (
      await client.query<QueryResultRow & { id: string; name: string }>(`SELECT id, name FROM parties`)
    ).rows
    const partyByNormName = new Map(parties.map((p) => [normalizeText(p.name), p]))

    // Load candidate historical executions with mandatory contract in matching direction (3B!)
    const sourceType: ArApSourceType = input.direction === 'receivable' ? 'execution_sale' : 'execution_purchase'
    const contractCol = input.direction === 'receivable' ? 'sale_contract_id' : 'purchase_contract_id'
    const execCols = await getTableColumns(client, 'public', 'executions')
    const hasSoftDeleteExec = execCols.has('deleted_at')

    const execCandidates = (
      await client.query<
        QueryResultRow & {
          id: string
          reference: string
          pacta_batch_code: string | null
          contract_id: string
          own_entity_id: string | null
          party_id: string
          currency: string | null
          folio_contract_code: string | null
        }
      >(
        `SELECT e.id, e.reference, e.pacta_batch_code, lc.id AS contract_id,
                lc.own_entity_id, lc.party_id, lc.currency, fc.code AS folio_contract_code
         FROM executions e
         JOIN legal_contracts lc ON lc.id = e.${contractCol}
         LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
         WHERE lc.own_entity_id = $1 AND lc.currency = $2
           ${hasSoftDeleteExec ? 'AND e.deleted_at IS NULL' : ''}`,
        [input.ownEntityId, input.currency],
      )
    ).rows

    // Also load active ERP row identities already committed to DB (P1-2 cross-batch / reorder / page-overlap protection)
    const existingIdentities = new Set(
      (
        await client.query<QueryResultRow & { identity_key: string }>(
          `SELECT identity_key FROM ar_ap_import_row_identities WHERE is_active = true`,
        )
      ).rows.map((r) => r.identity_key),
    )

    const manualMap = new Map(
      (input.manualMappings ?? []).map((m) => [normalizeText(m.erpDocNo), m]),
    )

    const rowResults: OpeningPreviewRowResult[] = []
    const seenIdentityInFile = new Set<string>()
    const invoiceGroupMap = new Map<
      string,
      {
        invoiceNumber: string
        partyIds: Set<string>
        partyNames: Set<string>
        rows: OpeningPreviewRowResult[]
        allocatedSum: ReturnType<typeof parseMoney>
        hasSettledPaid: boolean
        errors: string[]
      }
    >()

    for (const r of parsedRows) {
      const errors: string[] = []
      const warnings: string[] = []

      if (!r.erpDocNo) {
        errors.push(`第 ${r.excelRowNumber} 行缺少「单据编号」`)
      }

      // Parse F, G, H, I preserving blank cells as null (P1-2)
      const fParsed = parseOptionalExcelMoney(r.settledPaidRaw ?? '')
      const gParsed = parseOptionalExcelMoney(r.unsettledRaw ?? '')
      const hParsed = parseOptionalExcelMoney(r.invoicedRaw ?? '')
      const iParsed = parseOptionalExcelMoney(r.uninvoicedRaw ?? '')

      if (fParsed.error) errors.push(`第 ${r.excelRowNumber} 行已核销收付款${fParsed.error}`)
      if (gParsed.error) errors.push(`第 ${r.excelRowNumber} 行未核销收付款${gParsed.error}`)
      if (hParsed.error) errors.push(`第 ${r.excelRowNumber} 行开票金额${hParsed.error}`)
      if (iParsed.error) errors.push(`第 ${r.excelRowNumber} 行未开票金额${iParsed.error}`)

      // P1-2: Blank cells stay unknown (`null`); NEVER silently coerce blank cells to 0!
      // Require explicit numeric values (explicit `0` / `0.00` is valid and passes normally) so F+G = H+I has complete evidence.
      const missingCols: string[] = []
      if (fParsed.value === null && !fParsed.error) missingCols.push(input.direction === 'receivable' ? '已核销收款' : '已核销付款')
      if (gParsed.value === null && !gParsed.error) missingCols.push(input.direction === 'receivable' ? '未核销收款' : '未核销付款')
      if (hParsed.value === null && !hParsed.error) missingCols.push('开票金额')
      if (iParsed.value === null && !iParsed.error) missingCols.push('未开票金额')
      if (missingCols.length > 0) {
        errors.push(
          `第 ${r.excelRowNumber} 行金额列存在空白（${missingCols.join('、')}），空白单元格保持未知且横向勾稽证据不足，请补齐显式数值（确为零请明确填 0）`,
        )
      }

      let effectiveDocTotal: string | null = null
      let effectiveInvoiced: string | null = null
      let effectiveSettled: string | null = null
      let effectiveUnsettled: string | null = null

      if (missingCols.length === 0 && !fParsed.error && !gParsed.error && !hParsed.error && !iParsed.error) {
        const fVal = fParsed.value!
        const gVal = gParsed.value!
        const hVal = hParsed.value!
        const iVal = iParsed.value!

        const fgSum = fVal.add(gVal)
        const hiSum = hVal.add(iVal)

        // P1-2: Strict horizontal identity F + G = H + I
        if (fgSum.units !== hiSum.units) {
          errors.push(
            `第 ${r.excelRowNumber} 行横向勾稽不平：已核销+未核销(${fgSum.toString(2)}) ≠ 开票+未开票(${hiSum.toString(2)})`,
          )
        } else {
          effectiveDocTotal = fgSum.toString(2)
          effectiveSettled = fVal.toString(2)
          effectiveUnsettled = gVal.toString(2)
          effectiveInvoiced = hVal.toString(2)
        }

        // Cross-check status text vs numbers
        if (r.docStatusText.includes('未收款') && fVal.units > 0n) {
          warnings.push(`第 ${r.excelRowNumber} 行单据状态写「${r.docStatusText}」，但已核销收款为 ${fVal.toString(2)}，请复核`)
        }
        if (r.docStatusText.includes('全部开票') && iVal.units > 0n) {
          warnings.push(`第 ${r.excelRowNumber} 行单据状态写「${r.docStatusText}」，但未开票金额为 ${iVal.toString(2)}，请复核`)
        }
      }

      // Invoice number check (forbid multi-invoice single cell)
      let normalizedInvNo: string | null = null
      if (r.invoiceNumberRaw) {
        const parts = r.invoiceNumberRaw
          .split(MULTI_INVOICE_SPLIT_RE)
          .map((s) => normalizeInvoiceNumber(s))
          .filter(Boolean)
        if (parts.length > 1) {
          errors.push(`第 ${r.excelRowNumber} 行含多个发票号（${parts.join('、')}），请拆分为每票一行并填明对应开票金额后再导入`)
        } else if (parts.length === 1) {
          normalizedInvNo = parts[0]!
        }
      }
      if (effectiveInvoiced && parseMoney(effectiveInvoiced).units !== 0n && !normalizedInvNo) {
        errors.push(`第 ${r.excelRowNumber} 行存在开票金额（${effectiveInvoiced}）但缺少发票号码`)
      }

      // Party matching
      const manual = r.erpDocNo ? manualMap.get(normalizeText(r.erpDocNo)) : undefined
      let matchedPartyId: string | null = manual?.partyId ?? null
      if (!matchedPartyId && r.partyName) {
        matchedPartyId = partyByNormName.get(normalizeText(r.partyName))?.id ?? null
      }
      if (!matchedPartyId) {
        errors.push(`第 ${r.excelRowNumber} 行往来主体「${r.partyName || '(空)'}」未在系统中匹配到启用的客户/供应商主体`)
      }

      // 3B: Mandatory matching against existing historical contract & order (execution)!
      let matchedSourceId: string | null = null
      let matchedContractId: string | null = null

      if (manual?.executionId) {
        const found = execCandidates.find((e) => e.id === manual.executionId)
        if (!found) {
          errors.push(`第 ${r.excelRowNumber} 行手工映射的历史订单 ${manual.executionId} 不存在，或其合同的我方主体/币种不匹配`)
        } else if (matchedPartyId && found.party_id !== matchedPartyId) {
          errors.push(`第 ${r.excelRowNumber} 行手工映射的历史订单往来主体与 Excel 客户/供应商不一致`)
        } else {
          matchedSourceId = found.id
          matchedContractId = found.contract_id
        }
      } else if (r.erpDocNo || r.relatedOrderNo) {
        const searchTokens = [r.relatedOrderNo, r.erpDocNo]
          .filter((t): t is string => Boolean(t && t.trim()))
          .map((t) => normalizeText(t))

        const matches = execCandidates.filter((e) => {
          if (matchedPartyId && e.party_id !== matchedPartyId) return false
          const refNorm = normalizeText(e.reference || '')
          const batchNorm = normalizeText(e.pacta_batch_code || '')
          const idNorm = normalizeText(e.id)
          // 3B strict exact normalized doc-number matching only (NEVER substring match like SO-10 -> SO-100!)
          return searchTokens.some(
            (tok) =>
              Boolean(tok) &&
              ((refNorm !== '' && tok === refNorm) ||
                (batchNorm !== '' && tok === batchNorm) ||
                tok === idNorm),
          )
        })

        if (matches.length === 1) {
          matchedSourceId = matches[0]!.id
          matchedContractId = matches[0]!.contract_id
        } else if (matches.length === 0) {
          errors.push(
            `第 ${r.excelRowNumber} 行单据编号「${r.erpDocNo}」${r.relatedOrderNo ? `（关联订单 ${r.relatedOrderNo}）` : ''}未在系统中匹配到已补录的历史订单与合同，请先补录历史合同与订单后再导入`,
          )
        } else {
          errors.push(
            `第 ${r.excelRowNumber} 行单据编号「${r.erpDocNo}」命中了 ${matches.length} 笔历史订单，存在歧义，请在预检向导中明确指定对应历史订单`,
          )
        }
      }

      // P1-2: Stable ERP row identity key independent of row ordering!
      const lineKey = [
        normalizeText(r.productCode || ''),
        normalizeText(r.productName || ''),
        normalizeText(r.seqNo || ''),
      ]
        .filter(Boolean)
        .join('#') || 'default'
      const identityKey = [
        input.ownEntityId,
        input.direction,
        normalizeText(r.erpDocNo || `row${r.excelRowNumber}`),
        lineKey,
        normalizeText(normalizedInvNo || ''),
      ].join('|')

      if (seenIdentityInFile.has(identityKey)) {
        errors.push(`第 ${r.excelRowNumber} 行与本文件其他行存在重复的 ERP 单据/行/发票身份（${r.erpDocNo}）`)
      } else {
        seenIdentityInFile.add(identityKey)
      }
      if (existingIdentities.has(identityKey)) {
        errors.push(`第 ${r.excelRowNumber} 行（${r.erpDocNo}）已在历史期初导入批次中导入，禁止重复建账`)
      }

      const rowResult: OpeningPreviewRowResult = {
        excelRowNumber: r.excelRowNumber,
        erpDocNo: r.erpDocNo,
        lineKey,
        identityKey,
        partyName: r.partyName,
        matchedPartyId,
        matchedSourceType: matchedSourceId ? sourceType : null,
        matchedSourceId,
        matchedContractId,
        invoiceNumber: normalizedInvNo,
        settledPaidRaw: fParsed.raw,
        unsettledRaw: gParsed.raw,
        invoicedRaw: hParsed.raw,
        uninvoicedRaw: iParsed.raw,
        effectiveDocTotal,
        effectiveInvoiced,
        effectiveSettled,
        effectiveUnsettled,
        errors,
        warnings,
      }
      rowResults.push(rowResult)

      if (normalizedInvNo && effectiveInvoiced && parseMoney(effectiveInvoiced).units !== 0n) {
        let group = invoiceGroupMap.get(normalizedInvNo)
        if (!group) {
          group = {
            invoiceNumber: normalizedInvNo,
            partyIds: new Set(),
            partyNames: new Set(),
            rows: [],
            allocatedSum: ZERO_DEC,
            hasSettledPaid: false,
            errors: [],
          }
          invoiceGroupMap.set(normalizedInvNo, group)
        }
        if (matchedPartyId) group.partyIds.add(matchedPartyId)
        if (r.partyName) group.partyNames.add(r.partyName)
        group.rows.push(rowResult)
        group.allocatedSum = group.allocatedSum.add(parseMoney(effectiveInvoiced))
        if (effectiveSettled && parseMoney(effectiveSettled).units > 0n) {
          group.hasSettledPaid = true
        }
      }
    }

    // Cross-row invoice grouping validation (same invoice number across different counterparties = block!)
    const invoiceGroups: OpeningPreviewInvoiceGroup[] = []
    for (const g of invoiceGroupMap.values()) {
      if (g.partyIds.size > 1 || (g.partyIds.size === 0 && g.partyNames.size > 1)) {
        const msg = `发票号 ${g.invoiceNumber} 同时出现在多个不同的往来主体（${[...g.partyNames].join('、')}）下，预检阻断`
        g.errors.push(msg)
        globalErrors.push(msg)
      }
      // Check live invoice collision in DB
      const domesticKey = computeInvoiceUniqueKeys({
        isLive: true,
        invoiceKind: /^\d{20}$/.test(g.invoiceNumber) ? 'vat_digital_special' : 'other',
        invoiceCode: null,
        invoiceNumber: g.invoiceNumber,
        partyId: [...g.partyIds][0] ?? '',
      }).domesticUniqueKey
      if (domesticKey) {
        const existingInv = await client.query(
          `SELECT code FROM ar_ap_invoices WHERE domestic_unique_key = $1 LIMIT 1`,
          [domesticKey],
        )
        if (existingInv.rowCount) {
          const msg = `发票号 ${g.invoiceNumber} 已在系统中存在有效发票记录（${existingInv.rows[0]!.code}），禁止重复导入`
          g.errors.push(msg)
          globalErrors.push(msg)
        }
      }

      invoiceGroups.push({
        invoiceNumber: g.invoiceNumber,
        partyId: g.partyIds.size === 1 ? [...g.partyIds][0]! : null,
        partyName: [...g.partyNames].join(' / '),
        rowCount: g.rows.length,
        importedAllocatedSum: g.allocatedSum.toString(2),
        // P1-2: Never fabricate invoice issue date or whole-invoice face total from ERP excerpts!
        issueDateStatus: 'pending_verification',
        totalAmountStatus: 'pending_verification',
        openingSettlementStatus: g.hasSettledPaid ? 'pending_verification' : 'confirmed',
        errors: g.errors,
      })
    }

    const blockingErrorCount =
      globalErrors.length + rowResults.reduce((s, r) => s + r.errors.length, 0)
    const warningCount = rowResults.reduce((s, r) => s + r.warnings.length, 0)
    const matchedRows = rowResults.filter((r) => Boolean(r.matchedSourceId)).length

    return {
      fileSha256,
      direction: input.direction,
      ownEntityId: input.ownEntityId,
      currency: input.currency,
      cutoffDate: input.cutoffDate,
      canCommit: blockingErrorCount === 0 && rowResults.length > 0,
      blockingErrorCount,
      warningCount,
      totalRows: rowResults.length,
      matchedRows,
      unmatchedRows: rowResults.length - matchedRows,
      invoiceGroups,
      rows: rowResults,
      globalErrors,
    }
  }

  /**
   * Commits an ERP opening balance Excel import inside ONE atomic PostgreSQL transaction.
   * Any validation error, unmatched historical order/contract (3B), or stable ERP identity conflict (P1-2)
   * rolls back the entire batch cleanly.
   */
  async commitImport(
    actor: RicherActor,
    input: OpeningImportRequestInput & { idempotencyKey: string },
  ) {
    this.assertPermission(actor)

    return this.repo.withTransaction(async (client) => {
      return this.repo.runIdempotent(
        client,
        'ar_ap:opening_import:commit',
        input.idempotencyKey,
        actor,
        {
          direction: input.direction,
          ownEntityId: input.ownEntityId,
          currency: input.currency,
          cutoffDate: input.cutoffDate,
          fileSha256: createHash('sha256').update(input.fileBuffer).digest('hex'),
          manualMappings: input.manualMappings ?? [],
        },
        async () => {
          await acquireAdvisoryXactLock(client, `ar_ap:opening_import:${input.ownEntityId}:${input.direction}:${input.currency}`)

          // Re-run full validation inside transaction under lock!
          const preview = await this.buildPreview(client, input)
          if (!preview.canCommit) {
            const firstErrors = [
              ...preview.globalErrors,
              ...preview.rows.flatMap((r) => r.errors),
            ].slice(0, 5)
            throw new HttpError(409, `期初导入预检未通过（共 ${preview.blockingErrorCount} 项阻断错误）：${firstErrors.join('；')}`)
          }

          const batchId = randomUUID()
          const batchCode = await nextArApCode(client, 'importBatch')

          // Create import batch record first (referenced by invoices/allocations/payments/identities)
          await client.query(
            `INSERT INTO ar_ap_import_batches (
               id, code, direction, own_entity_id, currency, cutoff_date, file_name, file_sha256,
               status, summary, idempotency_key, created_by_auth_user_id
             ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'committed',$9::jsonb,$10,$11)`,
            [
              batchId,
              batchCode,
              input.direction,
              input.ownEntityId,
              input.currency,
              input.cutoffDate,
              input.fileName,
              preview.fileSha256,
              JSON.stringify({
                totalRows: preview.totalRows,
                invoiceCount: preview.invoiceGroups.length,
              }),
              input.idempotencyKey,
              actor.authUserId,
            ],
          )

          // Insert stable ERP row identities (P1-2: DB unique index rejects any cross-batch / reordered overlap!)
          for (const row of preview.rows) {
            try {
              await client.query(
                `INSERT INTO ar_ap_import_row_identities (
                   id, batch_id, identity_key, erp_doc_no, line_key, invoice_number, source_type, source_id, is_active
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)`,
                [
                  randomUUID(),
                  batchId,
                  row.identityKey,
                  row.erpDocNo,
                  row.lineKey,
                  row.invoiceNumber,
                  row.matchedSourceType!,
                  row.matchedSourceId!,
                ],
              )
            } catch {
              throw new HttpError(409, `期初导入冲突：ERP 单据「${row.erpDocNo}」已存在活跃期初记录，整批已回滚`)
            }
          }

          // Create grouped opening invoices (preserving unknown issue_date & whole-invoice total_amount as NULL / pending_verification!)
          const invoiceIdByNumber = new Map<string, string>()
          let createdInvoiceCount = 0
          let createdAllocationCount = 0
          let createdOpeningPaymentCount = 0

          for (const group of preview.invoiceGroups) {
            const groupRows = preview.rows.filter((r) => r.invoiceNumber === group.invoiceNumber)
            const invId = randomUUID()
            const invCode = await nextArApCode(client, 'invoice')
            const invoiceKind = /^\d{20}$/.test(group.invoiceNumber) ? 'vat_digital_special' : 'other'
            const isNegative = parseMoney(group.importedAllocatedSum).units < 0n
            const uniqueKeys = computeInvoiceUniqueKeys({
              isLive: true,
              invoiceKind,
              invoiceCode: null,
              invoiceNumber: group.invoiceNumber,
              partyId: group.partyId!,
            })

            // P1-2: issue_date = NULL ('pending_verification'), total_amount = NULL ('pending_verification'),
            // imported_allocated_sum = exact sum of imported row allocations (never claims to be whole invoice face total!)
            await client.query(
              `INSERT INTO ar_ap_invoices (
                 id, code, direction, invoice_nature, invoice_kind, invoice_code, invoice_number,
                 domestic_unique_key, overseas_unique_key,
                 issue_date, issue_date_status, own_entity_id, party_id, currency,
                 tax_exclusive_amount, tax_amount, total_amount, total_amount_status, imported_allocated_sum,
                 allocated_amount, settled_amount, status, is_live, source_channel, opening_batch_id,
                 notes, idempotency_key, created_by_auth_user_id
               ) VALUES (
                 $1,$2,$3,$4,$5,NULL,$6,$7,$8,
                 NULL,'pending_verification',$9,$10,$11,
                 NULL,NULL,NULL,'pending_verification',$12,
                 $12,'0.00','posted',true,'erp_opening_import',$13,
                 $14,$15,$16
               )`,
              [
                invId,
                invCode,
                input.direction,
                isNegative ? 'red_credit' : 'normal',
                invoiceKind,
                group.invoiceNumber,
                uniqueKeys.domesticUniqueKey,
                uniqueKeys.overseasUniqueKey,
                input.ownEntityId,
                group.partyId!,
                input.currency,
                group.importedAllocatedSum,
                batchId,
                `期初导入批次 ${batchCode}（票面开票日与整票总额待财务核实）`,
                `${input.idempotencyKey}:inv:${group.invoiceNumber}`,
                actor.authUserId,
              ],
            )
            invoiceIdByNumber.set(group.invoiceNumber, invId)
            createdInvoiceCount += 1

            for (const row of groupRows) {
              if (!row.effectiveInvoiced || parseMoney(row.effectiveInvoiced).units === 0n) continue
              await client.query(
                `INSERT INTO ar_ap_invoice_allocations (
                   id, invoice_id, allocation_mode, source_type, source_id, legal_contract_id,
                   allocated_amount, is_active, opening_batch_id, created_by_auth_user_id
                 ) VALUES ($1,$2,'direct_source',$3,$4,$5,$6,true,$7,$8)`,
                [
                  randomUUID(),
                  invId,
                  row.matchedSourceType!,
                  row.matchedSourceId!,
                  row.matchedContractId,
                  row.effectiveInvoiced,
                  batchId,
                  actor.authUserId,
                ],
              )
              createdAllocationCount += 1
            }
          }

          // P1-2: Carry forward historical already-settled amounts (F > 0) as opening carry-forward entries
          // excluded from current bank cashflow (`source_channel = 'erp_opening_import'`) and never touching profit_snapshots!
          for (const row of preview.rows) {
            const settledDec = row.effectiveSettled ? parseMoney(row.effectiveSettled) : ZERO_DEC
            if (settledDec.units <= 0n) continue

            const payId = randomUUID()
            const payCode = await nextArApCode(client, 'payment')
            const linkedInvId = row.invoiceNumber ? invoiceIdByNumber.get(row.invoiceNumber) ?? null : null
            const invoicedDec = row.effectiveInvoiced ? absDecimal(parseMoney(row.effectiveInvoiced)) : ZERO_DEC
            const invPortion = linkedInvId && invoicedDec.units > 0n
              ? (settledDec.units <= invoicedDec.units ? settledDec : invoicedDec)
              : ZERO_DEC
            const directPortion = settledDec.subtract(invPortion)

            await client.query(
              `INSERT INTO ar_ap_payments (
                 id, code, direction, payment_kind, payment_date, own_entity_id, party_id, currency,
                 total_amount, allocated_amount, payment_method, status, source_channel, opening_batch_id,
                 notes, idempotency_key, created_by_auth_user_id
               ) VALUES ($1,$2,$3,'regular',$4,$5,$6,$7,$8,$8,'other','allocated','erp_opening_import',$9,$10,$11,$12)`,
              [
                payId,
                payCode,
                input.direction,
                input.cutoffDate,
                input.ownEntityId,
                row.matchedPartyId!,
                input.currency,
                settledDec.toString(2),
                batchId,
                `期初已核销结转（批次 ${batchCode} · 单据 ${row.erpDocNo}，不计入当期银行流水）`,
                `${input.idempotencyKey}:pay:${row.identityKey}`,
                actor.authUserId,
              ],
            )
            createdOpeningPaymentCount += 1

            if (linkedInvId && invPortion.units > 0n) {
              await client.query(
                `INSERT INTO ar_ap_payment_allocations (
                   id, payment_id, target_kind, entry_kind, invoice_id, source_type, source_id,
                   explicit_source_breakdown, opening_settlement_status, allocated_amount, effective_date,
                   is_active, opening_batch_id, allocated_by_auth_user_id
                 ) VALUES ($1,$2,'invoice','settlement',$3,$4,$5,$6::jsonb,'pending_verification',$7,$8,true,$9,$10)`,
                [
                  randomUUID(),
                  payId,
                  linkedInvId,
                  row.matchedSourceType!,
                  row.matchedSourceId!,
                  JSON.stringify([
                    { sourceType: row.matchedSourceType!, sourceId: row.matchedSourceId!, amount: invPortion.toString(2) },
                  ]),
                  invPortion.toString(2),
                  input.cutoffDate,
                  batchId,
                  actor.authUserId,
                ],
              )
              await this.repo.recomputeInvoiceStatus(client, linkedInvId)
            }

            if (directPortion.units > 0n) {
              await client.query(
                `INSERT INTO ar_ap_payment_allocations (
                   id, payment_id, target_kind, entry_kind, source_type, source_id,
                   opening_settlement_status, allocated_amount, effective_date,
                   is_active, opening_batch_id, allocated_by_auth_user_id
                 ) VALUES ($1,$2,'source_direct','settlement',$3,$4,'pending_verification',$5,$6,true,$7,$8)`,
                [
                  randomUUID(),
                  payId,
                  row.matchedSourceType!,
                  row.matchedSourceId!,
                  directPortion.toString(2),
                  input.cutoffDate,
                  batchId,
                  actor.authUserId,
                ],
              )
            }
          }

          // Update Pacta zero-amount micro-status projections in the same transaction
          await this.repo.syncPactaProjectionsForSources(
            client,
            preview.rows.map((r) => ({ sourceType: r.matchedSourceType!, sourceId: r.matchedSourceId! })),
          )

          const summary = {
            totalRows: preview.totalRows,
            createdInvoiceCount,
            createdAllocationCount,
            createdOpeningPaymentCount,
          }
          await client.query(
            `UPDATE ar_ap_import_batches SET summary = $2::jsonb, updated_at = now() WHERE id = $1`,
            [batchId, JSON.stringify(summary)],
          )
          await client
            .query(
              `INSERT INTO audit_events (id, action, actor_auth_user_id, target_type, target_id, reason)
               VALUES ($1,'ar_ap.opening_import.committed',$2,'ar_ap_import_batch',$3,$4)`,
              [randomUUID(), actor.authUserId, batchId, batchCode],
            )
            .catch(() => {})

          return {
            batchId,
            batchCode,
            status: 'committed' as const,
            summary,
          }
        },
      )
    })
  }

  async listImportBatches(actor: RicherActor) {
    this.assertPermission(actor)
    const rows = (
      await this.pool.query<QueryResultRow>(
        `SELECT * FROM ar_ap_import_batches ORDER BY created_at DESC LIMIT 100`,
      )
    ).rows
    return rows.map((r) => ({
      id: String(r.id),
      code: String(r.code),
      direction: r.direction as ArApDirection,
      ownEntityId: String(r.own_entity_id),
      currency: r.currency as ArApCurrency,
      cutoffDate: r.cutoff_date instanceof Date ? r.cutoff_date.toISOString().slice(0, 10) : String(r.cutoff_date).slice(0, 10),
      fileName: String(r.file_name),
      fileSha256: String(r.file_sha256),
      status: String(r.status),
      summary: r.summary ?? {},
      createdByAuthUserId: String(r.created_by_auth_user_id),
      revertedByAuthUserId: r.reverted_by_auth_user_id ? String(r.reverted_by_auth_user_id) : null,
      revertedAt: r.reverted_at ? (r.reverted_at instanceof Date ? r.reverted_at.toISOString() : String(r.reverted_at)) : null,
      revertReason: r.revert_reason ? String(r.revert_reason) : null,
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }))
  }

  /**
   * P1-2: Reversible full-batch rollback.
   * Atomically voids opening invoices, deactivates allocations, voids opening carry-forward payments,
   * releases stable ERP row identities (allowing correction & re-import), and refreshes Pacta projections.
   */
  async revertImportBatch(actor: RicherActor, batchId: string, reason: string) {
    this.assertPermission(actor)
    const cleanReason = reason.trim()
    if (!cleanReason) throw new HttpError(400, '撤销期初导入批次必须填写原因')

    return this.repo.withTransaction(async (client) => {
      const batch = (
        await client.query<QueryResultRow>(`SELECT * FROM ar_ap_import_batches WHERE id = $1 FOR UPDATE`, [batchId])
      ).rows[0]
      if (!batch) throw new HttpError(404, '期初导入批次不存在')
      if (batch.status === 'reverted') {
        return { batchId, batchCode: String(batch.code), status: 'reverted' as const }
      }

      const cutoffDate = batch.cutoff_date instanceof Date ? batch.cutoff_date.toISOString().slice(0, 10) : String(batch.cutoff_date).slice(0, 10)
      await this.repo.assertBusinessDateNotInClosedPeriod(client, {
        effectiveDate: cutoffDate,
        direction: batch.direction as ArApDirection,
        ownEntityId: String(batch.own_entity_id),
        currency: batch.currency as ArApCurrency,
        actionLabel: '期初导入撤批',
      })

      // Block revert if subsequent manual payments or red credit invoices were posted against any opening invoice in this batch
      const batchInvoices = (
        await client.query<QueryResultRow & { id: string }>(
          `SELECT id FROM ar_ap_invoices WHERE opening_batch_id = $1 FOR UPDATE`,
          [batchId],
        )
      ).rows
      const batchInvoiceIds = batchInvoices.map((i) => i.id)
      if (batchInvoiceIds.length > 0) {
        const ph = batchInvoiceIds.map((_, idx) => `$${idx + 1}`).join(', ')
        const manualPayRef = await client.query(
          `SELECT 1 FROM ar_ap_payment_allocations
           WHERE invoice_id IN (${ph}) AND is_active = true AND (opening_batch_id IS NULL OR opening_batch_id <> $${batchInvoiceIds.length + 1})
           LIMIT 1`,
          [...batchInvoiceIds, batchId],
        )
        if (manualPayRef.rowCount) {
          throw new HttpError(409, '该期初导入批次的发票已发生后续人工收付款核销，请先反核销后再撤批')
        }
        const redRef = await client.query(
          `SELECT 1 FROM ar_ap_invoices WHERE original_invoice_id IN (${ph}) AND status <> 'voided' LIMIT 1`,
          batchInvoiceIds,
        )
        if (redRef.rowCount) {
          throw new HttpError(409, '该期初导入批次的发票已关联有效红字发票，请先作废红字发票后再撤批')
        }
      }

      // Collect affected sources before reversing
      const identities = (
        await client.query<QueryResultRow & { source_type: ArApSourceType; source_id: string }>(
          `SELECT source_type, source_id FROM ar_ap_import_row_identities WHERE batch_id = $1`,
          [batchId],
        )
      ).rows

      // Reverse opening payment allocations & payments
      await client.query(
        `UPDATE ar_ap_payment_allocations
         SET is_active = false, void_reason = $2, voided_at = now(), voided_by_auth_user_id = $3
         WHERE opening_batch_id = $1 AND is_active = true`,
        [batchId, `期初撤批：${cleanReason}`, actor.authUserId],
      )
      await client.query(
        `UPDATE ar_ap_payments
         SET status = 'voided', allocated_amount = '0.00', void_reason = $2, voided_at = now(), voided_by_auth_user_id = $3, updated_at = now()
         WHERE opening_batch_id = $1`,
        [batchId, `期初撤批：${cleanReason}`, actor.authUserId],
      )

      // Reverse opening invoice allocations & invoices (release domestic/overseas unique keys so re-import works!)
      await client.query(
        `UPDATE ar_ap_invoice_allocations
         SET is_active = false, voided_at = now()
         WHERE opening_batch_id = $1 AND is_active = true`,
        [batchId],
      )
      await client.query(
        `UPDATE ar_ap_invoices
         SET status = 'voided', is_live = false, domestic_unique_key = NULL, overseas_unique_key = NULL,
             allocated_amount = '0.00', settled_amount = '0.00',
             void_reason = $2, voided_at = now(), voided_by_auth_user_id = $3, updated_at = now()
         WHERE opening_batch_id = $1`,
        [batchId, `期初撤批：${cleanReason}`, actor.authUserId],
      )

      // Release ERP row identities so corrected Excel can be re-imported cleanly
      await client.query(
        `UPDATE ar_ap_import_row_identities SET is_active = false WHERE batch_id = $1`,
        [batchId],
      )

      await client.query(
        `UPDATE ar_ap_import_batches
         SET status = 'reverted', reverted_by_auth_user_id = $2, reverted_at = now(), revert_reason = $3, updated_at = now()
         WHERE id = $1`,
        [batchId, actor.authUserId, cleanReason],
      )

      // Refresh Pacta zero-amount projections atomically
      await this.repo.syncPactaProjectionsForSources(
        client,
        identities.map((idRow) => ({ sourceType: idRow.source_type, sourceId: idRow.source_id })),
      )

      await client
        .query(
          `INSERT INTO audit_events (id, action, actor_auth_user_id, target_type, target_id, reason)
           VALUES ($1,'ar_ap.opening_import.reverted',$2,'ar_ap_import_batch',$3,$4)`,
          [randomUUID(), actor.authUserId, batchId, cleanReason.slice(0, 200)],
        )
        .catch(() => {})

      return { batchId, batchCode: String(batch.code), status: 'reverted' as const }
    })
  }
}
