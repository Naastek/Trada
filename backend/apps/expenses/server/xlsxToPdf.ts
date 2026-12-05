import ExcelJS from 'exceljs'
import { PDFDocument, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { embedSubsettedAnnotationFont } from './pdfLosslessMerge.js'
import { formatShanghaiDateTime, loadPdfFontBundle, sanitizePdfText, wrapPdfMultilineText } from './pdfTextUtils.js'

export class XlsxConversionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'XlsxConversionError'
  }
}

export interface XlsxToPdfResult {
  pdfBuffer: Buffer
  pageCount: number
  orientations: Array<'portrait' | 'landscape'>
}

interface ParsedCell {
  col: number
  colSpan: number
  text: string
  align: 'left' | 'center' | 'right'
  isHeader: boolean
}

interface ParsedRow {
  rowNumber: number
  cells: ParsedCell[]
  isHeader: boolean
}

interface SheetPlan {
  name: string
  orientation: 'portrait' | 'landscape'
  pageWidth: number
  pageHeight: number
  marginX: number
  colWidths: number[]
  headerRows: ParsedRow[]
  dataRows: ParsedRow[]
  fontSize: number
  lineHeight: number
}

const PORTRAIT_A4 = { width: 595.28, height: 841.89 } as const
const LANDSCAPE_A4 = { width: 841.89, height: 595.28 } as const
// Portrait uses 36pt (~12.7mm) symmetric margins; landscape uses 56pt (~19.8mm) symmetric margins
// so the table right edge sits at 785.89pt — comfortable on standard A4 (841.89pt) and still fully
// inside US Letter landscape (792pt) even if Chrome prints at 100% default scale without shrinking.
export const XLSX_PORTRAIT_MARGIN_X_PT = 36
export const XLSX_LANDSCAPE_MARGIN_X_PT = 56
const MARGIN_TOP = 30
const MARGIN_BOTTOM = 28
const TITLE_HEIGHT = 18
const CELL_PAD_X = 4
const CELL_PAD_Y = 3.5

function parseCurrencyFromNumFmt(numFmt: string | undefined): { prefix: string; unsupported?: string } {
  const fmt = numFmt ?? ''
  if (!fmt) return { prefix: '' }
  const positiveSection = fmt.split(';')[0] ?? ''

  const bracketCurrencyMatch = positiveSection.match(/\[\$([^-\]]*)(?:-[^\]]+)?\]/u)
  if (bracketCurrencyMatch) {
    const rawSymbol = bracketCurrencyMatch[1] ?? ''
    if (!rawSymbol.trim()) {
      return { prefix: '', unsupported: positiveSection }
    }
    const normalized = rawSymbol.replace(/￥/gu, '¥')
    const prefix = /^[A-Z]{2,4}$/iu.test(normalized) ? `${normalized} ` : normalized
    return { prefix }
  }

  const withoutBrackets = positiveSection.replace(/\[[^\]]*\]/gu, '')
  const unquoted = withoutBrackets.replace(/"([^"]*)"/gu, '$1')
  const literalMatch = unquoted.match(/(HK\$|US\$|NT\$|[SA]\$|C\$|[$¥￥€£₩₹₽฿₫])/u)
  if (literalMatch) {
    return { prefix: literalMatch[1] === '￥' ? '¥' : literalMatch[1]! }
  }
  const isoMatch = withoutBrackets.match(/"\s*(CNY|RMB|USD|EUR|GBP|JPY|HKD|CHF)\s*"/iu)
  if (isoMatch) {
    return { prefix: `${isoMatch[1]!.toUpperCase()} ` }
  }
  return { prefix: '' }
}

function formatNumericCell(
  value: number,
  numFmt: string | undefined,
  options: { filename: string; hasGlyph?: (cp: number) => boolean },
): string {
  if (!Number.isFinite(value)) return ''
  const fmt = numFmt ?? ''
  if (fmt.includes('%')) {
    return `${(value * 100).toFixed(2)}%`
  }
  const currency = parseCurrencyFromNumFmt(fmt)
  if (currency.unsupported) {
    throw new XlsxConversionError(
      `表格包含无法可靠识别的币种格式（${currency.unsupported}），已跳过合并，请单独下载查看：${options.filename}`,
    )
  }
  const { prefix } = currency
  if (prefix && options.hasGlyph) {
    for (const ch of prefix) {
      const cp = ch.codePointAt(0)
      if (cp !== undefined && ch !== ' ' && !options.hasGlyph(cp)) {
        throw new XlsxConversionError(
          `表格包含当前 PDF 字体暂不支持的币种符号（${prefix.trim()}），无法可靠转换为 PDF，请单独下载查看：${options.filename}`,
        )
      }
    }
  }
  const cleanFmt = (fmt.split(';')[0] ?? '').replace(/\[[^\]]*\]/gu, '')
  const decimalsMatch = cleanFmt.match(/\.(0+)/u)
  if (prefix || cleanFmt.includes('#,##0') || decimalsMatch) {
    const fractionDigits = decimalsMatch ? decimalsMatch[1]!.length : 2
    const sign = value < 0 ? '-' : ''
    const formattedAbs = Math.abs(value).toLocaleString('en-US', {
      minimumFractionDigits: fractionDigits,
      maximumFractionDigits: fractionDigits,
    })
    return `${sign}${prefix}${formattedAbs}`
  }
  return String(value)
}

function extractCellText(
  cell: ExcelJS.Cell,
  options: { filename: string; hasGlyph?: (cp: number) => boolean },
): { text: string; isNumeric: boolean } {
  const value = cell.value
  if (value === null || value === undefined) return { text: '', isNumeric: false }
  if (value instanceof Date) {
    const fmt = (cell.numFmt ?? '').toLowerCase()
    const includeTime = fmt.includes('h') || fmt.includes('s')
    return { text: formatShanghaiDateTime(value, includeTime), isNumeric: false }
  }
  if (typeof value === 'number') {
    return { text: formatNumericCell(value, cell.numFmt, options), isNumeric: true }
  }
  if (typeof value === 'boolean') {
    return { text: value ? '是' : '否', isNumeric: false }
  }
  if (typeof value === 'string') {
    return { text: value, isNumeric: false }
  }
  if (typeof value === 'object') {
    if ('richText' in value && Array.isArray(value.richText)) {
      return {
        text: value.richText.map((part) => (typeof part?.text === 'string' ? part.text : '')).join(''),
        isNumeric: false,
      }
    }
    if ('formula' in value || 'sharedFormula' in value) {
      const result = 'result' in value ? value.result : undefined
      if (result === undefined) {
        throw new XlsxConversionError(`表格存在未缓存计算结果的公式，无法可靠转换为 PDF，请单独下载查看：${options.filename}`)
      }
      if (result === null) return { text: '', isNumeric: false }
      if (result instanceof Date) {
        const fmt = (cell.numFmt ?? '').toLowerCase()
        return { text: formatShanghaiDateTime(result, fmt.includes('h') || fmt.includes('s')), isNumeric: false }
      }
      if (typeof result === 'number') {
        return { text: formatNumericCell(result, cell.numFmt, options), isNumeric: true }
      }
      if (typeof result === 'object' && 'error' in result) {
        return { text: String(result.error ?? ''), isNumeric: false }
      }
      return { text: String(result), isNumeric: false }
    }
    if ('result' in value) {
      const result = value.result
      if (result === null || result === undefined) return { text: '', isNumeric: false }
      if (result instanceof Date) {
        const fmt = (cell.numFmt ?? '').toLowerCase()
        return { text: formatShanghaiDateTime(result, fmt.includes('h') || fmt.includes('s')), isNumeric: false }
      }
      if (typeof result === 'number') {
        return { text: formatNumericCell(result, cell.numFmt, options), isNumeric: true }
      }
      if (typeof result === 'object' && 'error' in result) {
        return { text: String(result.error ?? ''), isNumeric: false }
      }
      return { text: String(result), isNumeric: false }
    }
    if ('text' in value && typeof value.text === 'string') {
      return { text: value.text, isNumeric: false }
    }
    if ('hyperlink' in value && typeof value.hyperlink === 'string') {
      return { text: value.hyperlink, isNumeric: false }
    }
    if ('error' in value) {
      return { text: String(value.error ?? ''), isNumeric: false }
    }
  }
  return { text: String(cell.text ?? ''), isNumeric: false }
}

function parseMergeRanges(sheet: ExcelJS.Worksheet): Map<string, number> {
  const spanMap = new Map<string, number>()
  const merges = (sheet.model as { merges?: string[] } | undefined)?.merges ?? []
  for (const range of merges) {
    const match = range.match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/iu)
    if (!match) continue
    const startCol = columnLettersToNumber(match[1]!)
    const startRow = Number.parseInt(match[2]!, 10)
    const endCol = columnLettersToNumber(match[3]!)
    if (endCol > startCol) {
      spanMap.set(`${startRow}:${startCol}`, endCol - startCol + 1)
    }
  }
  return spanMap
}

function columnLettersToNumber(letters: string): number {
  let num = 0
  for (const ch of letters.toUpperCase()) {
    num = num * 26 + (ch.charCodeAt(0) - 64)
  }
  return num
}

function detectHeaderRowCount(sheet: ExcelJS.Worksheet, nonEmptyRows: number[]): number {
  if (!nonEmptyRows.length) return 0
  const firstRow = nonEmptyRows[0]!
  const views = sheet.views as Array<{ state?: string; ySplit?: number }> | undefined
  const frozen = views?.find((view) => view?.state === 'frozen' && typeof view.ySplit === 'number' && view.ySplit > 0)
  if (frozen && frozen.ySplit) {
    return Math.min(3, Math.max(1, frozen.ySplit))
  }
  return firstRow === 1 ? 1 : 0
}

function allocateColumnWidths(naturalWidths: number[], availableWidth: number): number[] {
  const colCount = naturalWidths.length
  if (!colCount) return []
  const minColWidth = Math.min(28, availableWidth / colCount)
  const totalNatural = naturalWidths.reduce((sum, w) => sum + w, 0)
  if (totalNatural <= 0) {
    return naturalWidths.map(() => availableWidth / colCount)
  }

  const base = naturalWidths.map(() => minColWidth)
  const remainingWidth = Math.max(0, availableWidth - minColWidth * colCount)
  const excess = naturalWidths.map((w) => Math.max(1, w - minColWidth * 0.5))
  const totalExcess = excess.reduce((sum, w) => sum + w, 0)
  const widths = base.map((width, index) => width + (remainingWidth * excess[index]!) / totalExcess)
  const sum = widths.reduce((acc, w) => acc + w, 0)
  if (sum > availableWidth && widths.length > 0) {
    const scale = availableWidth / sum
    for (let i = 0; i < widths.length; i += 1) {
      widths[i] = widths[i]! * scale
    }
  }
  return widths
}

function buildSheetPlan(
  sheet: ExcelJS.Worksheet,
  measureFont: PDFFont,
  hasGlyph: (cp: number) => boolean,
  filename: string,
): SheetPlan | null {
  const mergeColSpans = parseMergeRanges(sheet)
  const rowIndices: number[] = []
  let maxCol = 0

  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    let rowHasValue = false
    row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
      if (cell.isMerged && cell.master && cell.master !== cell) return
      const { text } = extractCellText(cell, { filename, hasGlyph })
      if (sanitizePdfText(text, hasGlyph).trim()) {
        rowHasValue = true
        const span = mergeColSpans.get(`${rowNumber}:${colNumber}`) ?? 1
        maxCol = Math.max(maxCol, colNumber + span - 1)
      }
    })
    if (rowHasValue) rowIndices.push(rowNumber)
  })

  if (!rowIndices.length || maxCol === 0) return null

  const headerRowLimit = detectHeaderRowCount(sheet, rowIndices)
  const fontSize = maxCol >= 10 ? 7.5 : 8
  const lineHeight = fontSize + 2.6

  const naturalWidths = Array.from({ length: maxCol }, (_, idx) => {
    const colWidth = sheet.getColumn(idx + 1)?.width
    return typeof colWidth === 'number' && Number.isFinite(colWidth) && colWidth > 0
      ? Math.min(200, Math.max(26, colWidth * 4.8))
      : 42
  })

  const parsedRows: ParsedRow[] = []
  for (let i = 0; i < rowIndices.length; i += 1) {
    const rowNumber = rowIndices[i]!
    const row = sheet.getRow(rowNumber)
    const isHeader = i < headerRowLimit
    const cells: ParsedCell[] = []
    let col = 1
    while (col <= maxCol) {
      const cell = row.getCell(col)
      if (cell.isMerged && cell.master && cell.master !== cell && Number(cell.master.row) === rowNumber) {
        col += 1
        continue
      }
      const span = Math.min(maxCol - col + 1, mergeColSpans.get(`${rowNumber}:${col}`) ?? 1)
      const isSecondaryMergedRow = cell.isMerged && cell.master && Number(cell.master.row) !== rowNumber
      const extracted = isSecondaryMergedRow ? { text: '', isNumeric: false } : extractCellText(cell, { filename, hasGlyph })
      const safeText = sanitizePdfText(extracted.text, hasGlyph).trim()
      const explicitAlign = cell.alignment?.horizontal
      const align: 'left' | 'center' | 'right' =
        explicitAlign === 'center' || explicitAlign === 'right' || explicitAlign === 'left'
          ? explicitAlign
          : extracted.isNumeric
            ? 'right'
            : isHeader
              ? 'center'
              : 'left'

      if (safeText && i < 150 && span === 1) {
        const longestLine = safeText.split('\n').reduce((best, line) => Math.max(best, measureFont.widthOfTextAtSize(line, fontSize)), 0)
        const measured = Math.min(210, Math.max(26, longestLine + CELL_PAD_X * 2 + 4))
        if (measured > naturalWidths[col - 1]!) {
          naturalWidths[col - 1] = measured
        }
      }

      cells.push({ col, colSpan: span, text: safeText, align, isHeader })
      col += span
    }
    parsedRows.push({ rowNumber, cells, isHeader })
  }

  const totalNaturalWidth = naturalWidths.reduce((sum, w) => sum + w, 0)
  const explicitOrientation = sheet.pageSetup?.orientation
  const portraitContentWidth = PORTRAIT_A4.width - XLSX_PORTRAIT_MARGIN_X_PT * 2
  const orientation: 'portrait' | 'landscape' =
    explicitOrientation === 'landscape'
      ? 'landscape'
      : explicitOrientation === 'portrait' && maxCol <= 6
        ? 'portrait'
        : maxCol >= 7 || totalNaturalWidth > portraitContentWidth
          ? 'landscape'
          : 'portrait'

  const dimensions = orientation === 'landscape' ? LANDSCAPE_A4 : PORTRAIT_A4
  const marginX = orientation === 'landscape' ? XLSX_LANDSCAPE_MARGIN_X_PT : XLSX_PORTRAIT_MARGIN_X_PT
  const contentWidth = dimensions.width - marginX * 2
  const colWidths = allocateColumnWidths(naturalWidths, contentWidth)

  return {
    name: sanitizePdfText(sheet.name || '工作表', hasGlyph).trim() || '工作表',
    orientation,
    pageWidth: dimensions.width,
    pageHeight: dimensions.height,
    marginX,
    colWidths,
    headerRows: parsedRows.filter((row) => row.isHeader),
    dataRows: parsedRows.filter((row) => !row.isHeader),
    fontSize,
    lineHeight,
  }
}

interface LayoutRow {
  isHeader: boolean
  height: number
  cells: Array<{
    xOffset: number
    width: number
    lines: string[]
    align: 'left' | 'center' | 'right'
  }>
}

function layoutRow(
  row: ParsedRow,
  plan: SheetPlan,
  measureFont: PDFFont,
  hasGlyph: (cp: number) => boolean,
): LayoutRow {
  let xOffset = 0
  let maxLines = 1
  const cells: LayoutRow['cells'] = []

  for (const cell of row.cells) {
    let width = 0
    for (let k = 0; k < cell.colSpan; k += 1) {
      width += plan.colWidths[cell.col - 1 + k] ?? 0
    }
    const innerWidth = Math.max(plan.fontSize, width - CELL_PAD_X * 2)
    const lines = cell.text
      ? wrapPdfMultilineText(cell.text, measureFont, plan.fontSize, innerWidth, hasGlyph)
      : ['']
    maxLines = Math.max(maxLines, lines.length)
    cells.push({ xOffset, width, lines, align: cell.align })
    xOffset += width
  }

  return {
    isHeader: row.isHeader,
    height: Math.max(16, maxLines * plan.lineHeight + CELL_PAD_Y * 2),
    cells,
  }
}

function splitOversizedRow(row: LayoutRow, maxPageBodyHeight: number, lineHeight: number): LayoutRow[] {
  if (row.height <= maxPageBodyHeight) return [row]
  const maxLinesPerSlice = Math.max(1, Math.floor((maxPageBodyHeight - CELL_PAD_Y * 2) / lineHeight))
  const totalLines = row.cells.reduce((best, cell) => Math.max(best, cell.lines.length), 1)
  const slices: LayoutRow[] = []
  for (let start = 0; start < totalLines; start += maxLinesPerSlice) {
    const end = start + maxLinesPerSlice
    const sliceCells = row.cells.map((cell) => {
      const part = cell.lines.slice(start, end)
      return { ...cell, lines: part.length ? part : [''] }
    })
    const maxSliceLines = sliceCells.reduce((best, cell) => Math.max(best, cell.lines.length), 1)
    slices.push({
      isHeader: row.isHeader,
      height: Math.max(16, maxSliceLines * lineHeight + CELL_PAD_Y * 2),
      cells: sliceCells,
    })
  }
  return slices
}

function drawLayoutRow(
  page: PDFPage,
  font: PDFFont,
  row: LayoutRow,
  topY: number,
  tableLeft: number,
  tableWidth: number,
  fontSize: number,
  lineHeight: number,
) {
  const bottomY = topY - row.height
  if (row.isHeader) {
    page.drawRectangle({
      x: tableLeft,
      y: bottomY,
      width: tableWidth,
      height: row.height,
      color: rgb(0.945, 0.953, 0.962),
    })
  }
  page.drawRectangle({
    x: tableLeft,
    y: bottomY,
    width: tableWidth,
    height: row.height,
    borderColor: rgb(0.72, 0.75, 0.79),
    borderWidth: row.isHeader ? 0.75 : 0.45,
  })

  for (const cell of row.cells) {
    const cellX = tableLeft + cell.xOffset
    if (cell.xOffset > 0) {
      page.drawLine({
        start: { x: cellX, y: topY },
        end: { x: cellX, y: bottomY },
        thickness: 0.45,
        color: rgb(0.78, 0.8, 0.84),
      })
    }
    let textY = topY - CELL_PAD_Y - fontSize
    const clipX = cellX + 1
    const clipWidth = Math.max(1, cell.width - 2)
    page.pushOperators(
      pushGraphicsState(),
      rectangle(clipX, bottomY + 0.5, clipWidth, Math.max(1, row.height - 1)),
      clip(),
      endPath(),
    )
    for (const line of cell.lines) {
      if (line) {
        const textWidth = font.widthOfTextAtSize(line, fontSize)
        const x =
          cell.align === 'right'
            ? Math.max(cellX + CELL_PAD_X, cellX + cell.width - CELL_PAD_X - textWidth)
            : cell.align === 'center'
              ? Math.max(cellX + CELL_PAD_X, cellX + (cell.width - textWidth) / 2)
              : cellX + CELL_PAD_X
        page.drawText(line, {
          x,
          y: textY,
          size: fontSize,
          font,
          color: row.isHeader ? rgb(0.08, 0.1, 0.12) : rgb(0.15, 0.17, 0.2),
        })
      }
      textY -= lineHeight
    }
    page.pushOperators(popGraphicsState())
  }
}

async function prepareXlsxSheetPlans(input: {
  buffer: Buffer
  filename: string
  pdfFontPath: string
  readPdfFile?: (path: string) => Promise<Buffer>
}) {
  const workbook = new ExcelJS.Workbook()
  try {
    // @ts-expect-error ExcelJS load accepts Node Buffer at runtime despite strict ArrayBuffer typedefs
    await workbook.xlsx.load(input.buffer)
  } catch (error) {
    const message = error instanceof Error ? error.message : '无法解析表格'
    if (/password|encrypt|decrypt|corrupt|zip|central directory|signature/iu.test(message)) {
      throw new XlsxConversionError(`表格文件已加密或损坏，无法转换为 PDF：${input.filename}`)
    }
    throw new XlsxConversionError(`表格文件格式不受支持或已损坏，无法转换为 PDF：${input.filename}`)
  }

  const visibleSheets = workbook.worksheets.filter((sheet) => sheet.state !== 'hidden' && sheet.state !== 'veryHidden')
  if (!visibleSheets.length) {
    throw new XlsxConversionError(`表格文件缺少可打印工作表：${input.filename}`)
  }

  const fontBundle = await loadPdfFontBundle(input.pdfFontPath, input.readPdfFile)
  const plans = visibleSheets
    .map((sheet) => buildSheetPlan(sheet, fontBundle.measureFont, fontBundle.hasGlyph, input.filename))
    .filter((plan): plan is SheetPlan => Boolean(plan))

  if (!plans.length) {
    throw new XlsxConversionError(`表格文件内容为空，无法转换为打印 PDF：${input.filename}`)
  }

  return { plans, ...fontBundle }
}

export async function validateXlsxWorkbookForPdf(input: {
  buffer: Buffer
  filename: string
  pdfFontPath: string
  readPdfFile?: (path: string) => Promise<Buffer>
}): Promise<void> {
  await prepareXlsxSheetPlans(input)
}

export async function convertXlsxToPdf(input: {
  buffer: Buffer
  filename: string
  pdfFontPath: string
  readPdfFile?: (path: string) => Promise<Buffer>
}): Promise<XlsxToPdfResult> {
  const { plans, fontBytes, measureFont, hasGlyph } = await prepareXlsxSheetPlans(input)

  const safeFilename = sanitizePdfText(input.filename, hasGlyph).trim() || '表格附件.xlsx'
  const textSamples: string[] = [safeFilename, '第 / 页 共 0123456789']
  for (const plan of plans) {
    textSamples.push(plan.name)
    for (const row of [...plan.headerRows, ...plan.dataRows]) {
      for (const cell of row.cells) {
        if (cell.text) textSamples.push(cell.text)
      }
    }
  }

  const doc = await PDFDocument.create()
  const font = await embedSubsettedAnnotationFont(doc, fontBytes, textSamples)
  const pageDescriptors: Array<{ page: PDFPage; width: number }> = []
  const orientations: Array<'portrait' | 'landscape'> = []

  for (const plan of plans) {
    orientations.push(plan.orientation)
    const tableWidth = plan.colWidths.reduce((sum, w) => sum + w, 0)
    const headerLayoutRows = plan.headerRows.map((row) => layoutRow(row, plan, measureFont, hasGlyph))
    const headerHeight = headerLayoutRows.reduce((sum, row) => sum + row.height, 0)
    const bodyTopY = plan.pageHeight - MARGIN_TOP - TITLE_HEIGHT
    const bodyBottomY = MARGIN_BOTTOM
    const maxBodyHeight = Math.max(48, bodyTopY - bodyBottomY - headerHeight)

    const preparedDataRows = plan.dataRows.flatMap((row) =>
      splitOversizedRow(layoutRow(row, plan, measureFont, hasGlyph), maxBodyHeight, plan.lineHeight),
    )

    const startPage = () => {
      const page = doc.addPage([plan.pageWidth, plan.pageHeight])
      pageDescriptors.push({ page, width: plan.pageWidth })
      const titleText = `${safeFilename} · ${plan.name}`
      page.pushOperators(
        pushGraphicsState(),
        rectangle(plan.marginX, plan.pageHeight - MARGIN_TOP - 4, tableWidth, TITLE_HEIGHT + 4),
        clip(),
        endPath(),
      )
      page.drawText(titleText, {
        x: plan.marginX,
        y: plan.pageHeight - MARGIN_TOP,
        size: 9.5,
        font,
        color: rgb(0.18, 0.21, 0.25),
      })
      page.pushOperators(popGraphicsState())
      let cursorY = bodyTopY
      for (const headerRow of headerLayoutRows) {
        drawLayoutRow(page, font, headerRow, cursorY, plan.marginX, tableWidth, plan.fontSize, plan.lineHeight)
        cursorY -= headerRow.height
      }
      return { page, cursorY }
    }

    let current = startPage()
    for (const row of preparedDataRows) {
      if (current.cursorY - row.height < bodyBottomY) {
        current = startPage()
      }
      drawLayoutRow(current.page, font, row, current.cursorY, plan.marginX, tableWidth, plan.fontSize, plan.lineHeight)
      current.cursorY -= row.height
    }
  }

  const totalPages = pageDescriptors.length
  for (let idx = 0; idx < totalPages; idx += 1) {
    const { page, width } = pageDescriptors[idx]!
    const label = `第 ${idx + 1} / ${totalPages} 页`
    const labelWidth = font.widthOfTextAtSize(label, 8)
    page.drawText(label, {
      x: (width - labelWidth) / 2,
      y: 12,
      size: 8,
      font,
      color: rgb(0.42, 0.45, 0.49),
    })
  }

  return {
    pdfBuffer: Buffer.from(await doc.save({ updateFieldAppearances: false })),
    pageCount: totalPages,
    orientations,
  }
}
