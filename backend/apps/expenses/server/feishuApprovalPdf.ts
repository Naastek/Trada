import { PDFDocument, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type PDFFont, type PDFPage } from 'pdf-lib'
import { embedSubsettedAnnotationFont } from './pdfLosslessMerge.js'
import { formatShanghaiDateTime, loadPdfFontBundle, sanitizePdfText, wrapPdfMultilineText } from './pdfTextUtils.js'

export interface FeishuApprovalPdfInput {
  instance: Record<string, unknown>
  applicantDisplayName: string
  departmentDisplay: string
  printerDisplayName: string
  printedAt: Date | string
  resolveUserName: (userId: string, openId?: string) => string
  pdfFontPath: string
  readPdfFile?: (path: string) => Promise<Buffer>
}

interface FormRowSpec {
  kind: 'banner' | 'kv'
  label: string
  lines: string[]
}

const A4_WIDTH = 595.28
const A4_HEIGHT = 841.89
const MARGIN_X = 40
const MARGIN_TOP = 42
const MARGIN_BOTTOM = 38
const TABLE_WIDTH = A4_WIDTH - MARGIN_X * 2 // 515.28
const LABEL_COL_WIDTH = 92
const VALUE_COL_WIDTH = TABLE_WIDTH - LABEL_COL_WIDTH
const BASE_META_LEFT_LABEL = 82
const BASE_META_LEFT_VAL = 175.64
const BASE_META_RIGHT_LABEL = 82
const BASE_META_RIGHT_VAL = TABLE_WIDTH - BASE_META_LEFT_LABEL - BASE_META_LEFT_VAL - BASE_META_RIGHT_LABEL

const BORDER_COLOR = rgb(0.14, 0.16, 0.19)
const LABEL_BG = rgb(0.96, 0.965, 0.97)
const SECTION_BG = rgb(0.945, 0.95, 0.958)
const TEXT_COLOR = rgb(0.1, 0.12, 0.14)
const MUTED_COLOR = rgb(0.38, 0.41, 0.45)

const FONT_SIZE = 9
const LINE_HEIGHT = 12.6
const CELL_PAD_X = 7
const CELL_PAD_Y = 5.5

function asObject(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null
}

function asText(value: unknown): string {
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return ''
}

function approvalStatusLabel(rawStatus: string): string {
  switch (rawStatus.toUpperCase()) {
    case 'APPROVED':
      return '已通过'
    case 'REJECTED':
      return '已拒绝'
    case 'CANCELED':
    case 'CANCELLED':
      return '已撤回'
    case 'DELETED':
      return '已删除'
    case 'PENDING':
    default:
      return '审批中'
  }
}

function timelineActionLabel(rawType: string): string {
  switch (rawType.toUpperCase()) {
    case 'START':
      return '发起申请'
    case 'PASS':
      return '已同意'
    case 'AUTO_PASS':
      return '自动通过'
    case 'REMOVE_REPEAT':
      return '自动去重通过'
    case 'REJECT':
      return '已拒绝'
    case 'CANCEL':
      return '已撤回'
    case 'RETURN':
    case 'ROLLBACK':
      return '已退回'
    case 'CC':
      return '已抄送'
    case 'TRANSFER':
      return '已转交'
    case 'ADD_APPROVER_BEFORE':
    case 'ADD_APPROVER_AFTER':
    case 'ADD_APPROVER':
      return '加签'
    case 'COMMENT':
      return '评论'
    default:
      return rawType || '处理'
  }
}

function taskStatusLabel(rawStatus: string): string {
  switch (rawStatus.toUpperCase()) {
    case 'PENDING':
      return '审批中'
    case 'APPROVED':
      return '已同意'
    case 'REJECTED':
      return '已拒绝'
    case 'TRANSFERRED':
      return '已转交'
    case 'DONE':
      return '已处理'
    default:
      return rawStatus || '待处理'
  }
}

function parseAttachmentExtNames(rawExt: unknown): string[] {
  if (Array.isArray(rawExt)) {
    return rawExt
      .map((item) => {
        if (typeof item === 'string') return item.trim()
        const obj = asObject(item)
        return obj ? (asText(obj.name) || asText(obj.file_name) || asText(obj.original_name)) : ''
      })
      .filter(Boolean)
  }
  if (typeof rawExt === 'string') {
    const trimmed = rawExt.trim()
    if (!trimmed) return []
    if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
      try {
        return parseAttachmentExtNames(JSON.parse(trimmed))
      } catch {
        // Fall through to comma-separated parsing.
      }
    }
    return trimmed
      .split(/[,，\n]+/u)
      .map((part) => part.trim())
      .filter(Boolean)
  }
  const obj = asObject(rawExt)
  if (obj) {
    if (Array.isArray(obj.files)) return parseAttachmentExtNames(obj.files)
    if (Array.isArray(obj.names)) return parseAttachmentExtNames(obj.names)
    if (typeof obj.name === 'string') return parseAttachmentExtNames(obj.name)
    if (typeof obj.file_name === 'string') return parseAttachmentExtNames(obj.file_name)
  }
  return []
}

function isUrlLikeString(value: string): boolean {
  return /^(?:https?:\/\/|\/\/)/iu.test(value) || /[?&](?:x-signature|signature|lk3s|expires)=/iu.test(value)
}

function extractReadableFilenameFromUrl(rawUrl: string): string {
  try {
    const url = new URL(rawUrl)
    const rawSegment = url.pathname.split('/').filter(Boolean).pop() ?? ''
    const decoded = decodeURIComponent(rawSegment).trim()
    if (!decoded) return ''
    // Feishu signed attachment URLs often use random UUID stems like "9d1ff593-1ba9-4f41-8f21-afa4439320b5.xlsx".
    const uuidWithExt = decoded.match(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(\.[a-z0-9]{1,8})$/iu)
    if (uuidWithExt) return uuidWithExt[1]!.toLowerCase()
    if (/^[0-9a-f]{16,}(?:\.[a-z0-9]{1,8})?$/iu.test(decoded)) {
      const extMatch = decoded.match(/(\.[a-z0-9]{1,8})$/iu)
      return extMatch ? extMatch[1]!.toLowerCase() : ''
    }
    return decoded
  } catch {
    return ''
  }
}

function formatAttachmentDisplayName(entry: unknown, extName: string | undefined, idx: number): string {
  const cleanExtName = extName && !isUrlLikeString(extName) ? extName : ''
  if (typeof entry === 'string') {
    const trimmed = entry.trim()
    if (!trimmed) return ''
    if (isUrlLikeString(trimmed)) {
      if (cleanExtName) return `附件 ${idx + 1}：${cleanExtName}`
      const extracted = extractReadableFilenameFromUrl(trimmed)
      if (!extracted) return `附件 ${idx + 1}`
      return extracted.startsWith('.') ? `附件 ${idx + 1}（${extracted}）` : `附件 ${idx + 1}：${extracted}`
    }
    return `附件 ${idx + 1}：${trimmed}`
  }
  const obj = asObject(entry)
  if (!obj) return ''
  const rawName = asText(obj.name) || asText(obj.file_name) || asText(obj.original_name) || cleanExtName
  if (rawName && !isUrlLikeString(rawName)) {
    return `附件 ${idx + 1}：${rawName}`
  }
  const rawUrl = asText(obj.url) || asText(obj.download_url) || (rawName && isUrlLikeString(rawName) ? rawName : '')
  if (rawUrl) {
    const extracted = extractReadableFilenameFromUrl(rawUrl)
    if (extracted) {
      return extracted.startsWith('.') ? `附件 ${idx + 1}（${extracted}）` : `附件 ${idx + 1}：${extracted}`
    }
  }
  const code = asText(obj.code)
  return code && !isUrlLikeString(code) ? `附件 ${idx + 1}（${code}）` : `附件 ${idx + 1}`
}

function formatWidgetValue(widget: Record<string, unknown>): string {
  const type = asText(widget.type).toLowerCase()
  const value = widget.value
  const ext = asObject(widget.ext)

  if (value === null || value === undefined || value === '') {
    return asText(ext?.text) || asText(ext?.label) || ''
  }

  if (type === 'date' || type === 'datetime') {
    const raw = asText(value)
    if (!raw) return ''
    return formatShanghaiDateTime(raw, type === 'datetime' || /t\d{2}:\d{2}/iu.test(raw) && !raw.includes('T00:00:00'))
  }

  if (type === 'amount' || type === 'money') {
    const num = typeof value === 'number' ? value : Number(value)
    if (Number.isFinite(num)) {
      const currency = asText(widget.currency) || asText(ext?.currency) || 'CNY'
      const symbol = currency === 'CNY' || currency === 'RMB' ? '¥' : `${currency} `
      return `${symbol}${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
    }
  }

  if (type === 'attachment' || type === 'attachmentv2') {
    const items = Array.isArray(value) ? value : [value]
    const extNames = parseAttachmentExtNames(widget.ext)
    const names = items
      .map((entry, idx) => formatAttachmentDisplayName(entry, extNames[idx], idx))
      .filter(Boolean)
    return names.join('\n')
  }

  if (type === 'connect') {
    const items = Array.isArray(value) ? value : [value]
    const labels = items
      .map((entry) => {
        if (typeof entry === 'string') return entry
        const obj = asObject(entry)
        if (!obj) return ''
        const title = asText(obj.title) || asText(obj.approval_name)
        const serial = asText(obj.serial_id) || asText(obj.serial_number) || asText(obj.code) || asText(obj.instance_code)
        return [title, serial].filter(Boolean).join(' · ')
      })
      .filter(Boolean)
    return labels.join('\n')
  }

  if (Array.isArray(value)) {
    const parts = value.map((entry) => {
      if (typeof entry === 'string' || typeof entry === 'number') return String(entry)
      const obj = asObject(entry)
      if (!obj) return ''
      return asText(obj.text) || asText(obj.label) || asText(obj.name) || asText(obj.value)
    }).filter(Boolean)
    return parts.join('、')
  }

  const obj = asObject(value)
  if (obj) {
    return asText(obj.text) || asText(obj.label) || asText(obj.name) || asText(obj.value) || JSON.stringify(obj)
  }

  return asText(value)
}

function parseFormWidgets(rawForm: unknown): Array<Record<string, unknown>> {
  if (Array.isArray(rawForm)) return rawForm.map(asObject).filter((v): v is Record<string, unknown> => Boolean(v))
  if (typeof rawForm === 'string' && rawForm.trim()) {
    try {
      const parsed = JSON.parse(rawForm) as unknown
      if (Array.isArray(parsed)) return parsed.map(asObject).filter((v): v is Record<string, unknown> => Boolean(v))
    } catch {
      return []
    }
  }
  return []
}

function buildDetailRows(widgets: Array<Record<string, unknown>>): FormRowSpec[] {
  const rows: FormRowSpec[] = []

  for (const widget of widgets) {
    const type = asText(widget.type).toLowerCase()
    const name = asText(widget.name) || asText(widget.id) || '字段'

    if (type === 'fieldlist' && Array.isArray(widget.value)) {
      const entries = widget.value
      const detailLines: string[] = []
      entries.forEach((rawRow, idx) => {
        if (!Array.isArray(rawRow)) return
        if (idx > 0) detailLines.push('')
        detailLines.push(`【明细 ${idx + 1}】`)
        for (const rawSub of rawRow) {
          const sub = asObject(rawSub)
          if (!sub) continue
          const subName = asText(sub.name) || asText(sub.id)
          const subValue = formatWidgetValue(sub)
          if (!subValue) continue
          detailLines.push(`${subName ? `${subName}：` : ''}${subValue.replace(/\n+/gu, '；')}`)
        }
      })
      if (detailLines.length) {
        rows.push({ kind: 'kv', label: name, lines: detailLines })
      }
      continue
    }

    const formattedValue = formatWidgetValue(widget)
    const isBannerNotice =
      type === 'text' ||
      type === 'description' ||
      (!formattedValue && name.length > 24)

    if (isBannerNotice) {
      const text = formattedValue || name
      if (text) rows.push({ kind: 'banner', label: '', lines: text.split('\n') })
      continue
    }

    rows.push({
      kind: 'kv',
      label: name,
      lines: (formattedValue || '—').split('\n'),
    })
  }

  return rows
}

function buildWorkflowRows(
  instance: Record<string, unknown>,
  resolveUserName: (userId: string, openId?: string) => string,
): FormRowSpec[] {
  const taskList = Array.isArray(instance.task_list)
    ? instance.task_list.map(asObject).filter((v): v is Record<string, unknown> => Boolean(v))
    : []
  const timelineList = Array.isArray(instance.timeline)
    ? instance.timeline.map(asObject).filter((v): v is Record<string, unknown> => Boolean(v))
    : []

  const taskById = new Map<string, Record<string, unknown>>()
  const taskByNodeKey = new Map<string, Record<string, unknown>>()
  for (const task of taskList) {
    const id = asText(task.id)
    const nodeId = asText(task.node_id) || asText(task.custom_node_id)
    if (id) taskById.set(id, task)
    if (nodeId) taskByNodeKey.set(nodeId, task)
  }

  const rows: FormRowSpec[] = []
  const handledTaskIds = new Set<string>()

  for (const item of timelineList) {
    const type = asText(item.type)
    const taskId = asText(item.task_id)
    if (taskId) handledTaskIds.add(taskId)
    const matchedTask = (taskId ? taskById.get(taskId) : undefined) ?? taskByNodeKey.get(asText(item.node_key))
    const nodeName =
      asText(matchedTask?.node_name) ||
      (type.toUpperCase() === 'START' ? '发起申请' : type.toUpperCase() === 'CC' ? '抄送' : '审批节点')
    const userId = asText(item.user_id)
    const openId = asText(item.open_id)
    const person = userId || openId ? resolveUserName(userId, openId) : '系统'
    const action = timelineActionLabel(type)
    const time = formatShanghaiDateTime(asText(item.create_time), true)
    const comment = asText(item.comment)
    const lines = [`${person} · ${action} · ${time}`]
    if (comment) lines.push(`审批意见：${comment}`)
    rows.push({ kind: 'kv', label: nodeName, lines })
  }

  for (const task of taskList) {
    const id = asText(task.id)
    const status = asText(task.status).toUpperCase()
    if (id && handledTaskIds.has(id) && status !== 'PENDING') continue
    if (status !== 'PENDING' && timelineList.length > 0) continue
    const nodeName = asText(task.node_name) || '审批节点'
    const userId = asText(task.user_id)
    const openId = asText(task.open_id)
    const person = userId || openId ? resolveUserName(userId, openId) : '待分配处理人'
    const time = asText(task.end_time) || asText(task.start_time)
    const timeSuffix = time ? ` · ${formatShanghaiDateTime(time, true)}` : ''
    rows.push({
      kind: 'kv',
      label: nodeName,
      lines: [`${person} · ${taskStatusLabel(status)}${timeSuffix}`],
    })
  }

  if (!rows.length) {
    rows.push({ kind: 'kv', label: '审批流程', lines: ['暂无审批流程节点记录'] })
  }
  return rows
}

function drawCellBox(
  page: PDFPage,
  x: number,
  topY: number,
  width: number,
  height: number,
  fillColor?: ReturnType<typeof rgb>,
) {
  page.drawRectangle({
    x,
    y: topY - height,
    width,
    height,
    ...(fillColor ? { color: fillColor } : {}),
    borderColor: BORDER_COLOR,
    borderWidth: 0.6,
  })
}

function drawLinesInCell(
  page: PDFPage,
  font: PDFFont,
  lines: string[],
  x: number,
  topY: number,
  fontSize = FONT_SIZE,
  lineHeight = LINE_HEIGHT,
  color = TEXT_COLOR,
  align: 'left' | 'center' = 'left',
  cellWidth = 0,
  cellHeight = 0,
) {
  const shouldClip = cellWidth > 2 && cellHeight > 2
  if (shouldClip) {
    page.pushOperators(
      pushGraphicsState(),
      rectangle(x + 1, topY - cellHeight + 0.5, cellWidth - 2, cellHeight - 1),
      clip(),
      endPath(),
    )
  }
  let y = topY - CELL_PAD_Y - fontSize
  for (const line of lines) {
    if (line) {
      const drawX =
        align === 'center' && cellWidth > 0
          ? x + Math.max(CELL_PAD_X, (cellWidth - font.widthOfTextAtSize(line, fontSize)) / 2)
          : x + CELL_PAD_X
      page.drawText(line, { x: drawX, y, size: fontSize, font, color })
    }
    y -= lineHeight
  }
  if (shouldClip) {
    page.pushOperators(popGraphicsState())
  }
}

export async function buildFeishuApprovalFormPdf(input: FeishuApprovalPdfInput): Promise<Buffer> {
  const { fontBytes, measureFont, hasGlyph } = await loadPdfFontBundle(input.pdfFontPath, input.readPdfFile)
  const inst = input.instance
  const title = sanitizePdfText(asText(inst.approval_name) || '费用报销', hasGlyph).trim() || '费用报销'
  const serialNumber = sanitizePdfText(asText(inst.serial_number) || asText(inst.instance_code) || '—', hasGlyph)
  const applicantName = sanitizePdfText(input.applicantDisplayName || '—', hasGlyph)
  const applyDate = sanitizePdfText(formatShanghaiDateTime(asText(inst.start_time), false), hasGlyph)
  const department = sanitizePdfText(input.departmentDisplay || '—', hasGlyph)
  const statusCn = approvalStatusLabel(asText(inst.status))
  const printerName = sanitizePdfText(input.printerDisplayName || '—', hasGlyph)
  const printTime = sanitizePdfText(formatShanghaiDateTime(input.printedAt, true), hasGlyph)

  const detailRows = buildDetailRows(parseFormWidgets(inst.form))
  const workflowRows = buildWorkflowRows(inst, input.resolveUserName)

  const wrappedRows = (rows: FormRowSpec[]) =>
    rows.map((row) => {
      if (row.kind === 'banner') {
        const innerWidth = TABLE_WIDTH - CELL_PAD_X * 2
        const lines = wrapPdfMultilineText(row.lines.join('\n'), measureFont, FONT_SIZE, innerWidth, hasGlyph)
        return { kind: 'banner' as const, labelLines: [] as string[], valueLines: lines, labelText: '' }
      }
      const labelLines = wrapPdfMultilineText(row.label, measureFont, FONT_SIZE, LABEL_COL_WIDTH - CELL_PAD_X * 2, hasGlyph)
      const valueLines = wrapPdfMultilineText(row.lines.join('\n'), measureFont, FONT_SIZE, VALUE_COL_WIDTH - CELL_PAD_X * 2, hasGlyph)
      return { kind: 'kv' as const, labelLines, valueLines, labelText: sanitizePdfText(row.label, hasGlyph) }
    })

  const preparedDetails = wrappedRows(detailRows)
  const preparedWorkflow = wrappedRows(workflowRows)

  const allSamples: string[] = [
    title,
    `申请编号: ${serialNumber}`,
    `打印人员: ${printerName}`,
    `打印时间: ${printTime}`,
    '申请人', applicantName, '申请时间', applyDate,
    '所属部门', department, '审批状态', statusCn,
    '审批详情', '审批流程', '（续）',
    '第 / 页 0123456789',
  ]
  for (const row of [...preparedDetails, ...preparedWorkflow]) {
    allSamples.push(row.labelText, ...row.labelLines, ...row.valueLines)
  }

  const doc = await PDFDocument.create()
  const font = await embedSubsettedAnnotationFont(doc, fontBytes, allSamples)
  const pages: PDFPage[] = []

  const addNewPage = (isFirstPage: boolean): { page: PDFPage; cursorY: number } => {
    const page = doc.addPage([A4_WIDTH, A4_HEIGHT])
    pages.push(page)
    let cursorY = A4_HEIGHT - MARGIN_TOP
    if (!isFirstPage) return { page, cursorY }

    // 1. Centered form title
    const titleSize = 17
    const titleWidth = font.widthOfTextAtSize(title, titleSize)
    page.drawText(title, {
      x: (A4_WIDTH - titleWidth) / 2,
      y: cursorY - titleSize,
      size: titleSize,
      font,
      color: TEXT_COLOR,
    })
    cursorY -= titleSize + 14

    // 2. Meta info row
    const metaSize = 8.5
    const leftMeta = `申请编号: ${serialNumber}`
    const rightMeta1 = `打印人员: ${printerName}`
    const rightMeta2 = `打印时间: ${printTime}`
    page.drawText(rightMeta1, {
      x: MARGIN_X + TABLE_WIDTH - font.widthOfTextAtSize(rightMeta1, metaSize),
      y: cursorY,
      size: metaSize,
      font,
      color: MUTED_COLOR,
    })
    cursorY -= 12
    page.drawText(leftMeta, {
      x: MARGIN_X,
      y: cursorY,
      size: metaSize,
      font,
      color: MUTED_COLOR,
    })
    page.drawText(rightMeta2, {
      x: MARGIN_X + TABLE_WIDTH - font.widthOfTextAtSize(rightMeta2, metaSize),
      y: cursorY,
      size: metaSize,
      font,
      color: MUTED_COLOR,
    })
    cursorY -= 10

    // 3. Base 4-column info grid
    const metaGridRows: Array<[string, string, string, string]> = [
      ['申请人', applicantName, '申请时间', applyDate],
      ['所属部门', department, '审批状态', statusCn],
    ]
    for (const [l1, v1, l2, v2] of metaGridRows) {
      const v1Lines = wrapPdfMultilineText(v1, measureFont, FONT_SIZE, BASE_META_LEFT_VAL - CELL_PAD_X * 2, hasGlyph)
      const v2Lines = wrapPdfMultilineText(v2, measureFont, FONT_SIZE, BASE_META_RIGHT_VAL - CELL_PAD_X * 2, hasGlyph)
      const rowHeight = Math.max(24, Math.max(v1Lines.length, v2Lines.length) * LINE_HEIGHT + CELL_PAD_Y * 2)

      let x = MARGIN_X
      drawCellBox(page, x, cursorY, BASE_META_LEFT_LABEL, rowHeight, LABEL_BG)
      drawLinesInCell(page, font, [l1], x, cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', BASE_META_LEFT_LABEL, rowHeight)
      x += BASE_META_LEFT_LABEL

      drawCellBox(page, x, cursorY, BASE_META_LEFT_VAL, rowHeight)
      drawLinesInCell(page, font, v1Lines, x, cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', BASE_META_LEFT_VAL, rowHeight)
      x += BASE_META_LEFT_VAL

      drawCellBox(page, x, cursorY, BASE_META_RIGHT_LABEL, rowHeight, LABEL_BG)
      drawLinesInCell(page, font, [l2], x, cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', BASE_META_RIGHT_LABEL, rowHeight)
      x += BASE_META_RIGHT_LABEL

      drawCellBox(page, x, cursorY, BASE_META_RIGHT_VAL, rowHeight)
      drawLinesInCell(page, font, v2Lines, x, cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', BASE_META_RIGHT_VAL, rowHeight)

      cursorY -= rowHeight
    }

    return { page, cursorY }
  }

  let current = addNewPage(true)

  const ensureSpace = (neededHeight: number) => {
    if (current.cursorY - neededHeight < MARGIN_BOTTOM) {
      current = addNewPage(false)
    }
  }

  const drawSectionHeader = (label: string) => {
    const height = 23
    ensureSpace(height + 24)
    drawCellBox(current.page, MARGIN_X, current.cursorY, TABLE_WIDTH, height, SECTION_BG)
    drawLinesInCell(current.page, font, [label], MARGIN_X, current.cursorY, 9.5, LINE_HEIGHT, TEXT_COLOR, 'center', TABLE_WIDTH, height)
    current.cursorY -= height
  }

  const drawFlowRow = (row: ReturnType<typeof wrappedRows>[number]) => {
    if (row.kind === 'banner') {
      let remaining = [...row.valueLines]
      while (remaining.length) {
        const available = current.cursorY - MARGIN_BOTTOM
        const maxLines = Math.floor((available - CELL_PAD_Y * 2) / LINE_HEIGHT)
        if (maxLines < 1) {
          current = addNewPage(false)
          continue
        }
        const slice = remaining.slice(0, maxLines)
        remaining = remaining.slice(maxLines)
        const height = Math.max(22, slice.length * LINE_HEIGHT + CELL_PAD_Y * 2)
        drawCellBox(current.page, MARGIN_X, current.cursorY, TABLE_WIDTH, height)
        drawLinesInCell(current.page, font, slice, MARGIN_X, current.cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', TABLE_WIDTH, height)
        current.cursorY -= height
        if (remaining.length) current = addNewPage(false)
      }
      return
    }

    let remainingValues = [...row.valueLines]
    let continued = false
    while (remainingValues.length) {
      const labelLines = continued
        ? wrapPdfMultilineText(`${row.labelText}（续）`, measureFont, FONT_SIZE, LABEL_COL_WIDTH - CELL_PAD_X * 2, hasGlyph)
        : row.labelLines
      const minLabelHeight = labelLines.length * LINE_HEIGHT + CELL_PAD_Y * 2
      const available = current.cursorY - MARGIN_BOTTOM
      const maxLines = Math.floor((available - CELL_PAD_Y * 2) / LINE_HEIGHT)
      if (maxLines < 1 || available < minLabelHeight) {
        current = addNewPage(false)
        continue
      }
      const slice = remainingValues.slice(0, maxLines)
      remainingValues = remainingValues.slice(maxLines)
      const rowHeight = Math.max(24, Math.max(labelLines.length, slice.length) * LINE_HEIGHT + CELL_PAD_Y * 2)
      drawCellBox(current.page, MARGIN_X, current.cursorY, LABEL_COL_WIDTH, rowHeight, LABEL_BG)
      drawLinesInCell(current.page, font, labelLines, MARGIN_X, current.cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', LABEL_COL_WIDTH, rowHeight)
      drawCellBox(current.page, MARGIN_X + LABEL_COL_WIDTH, current.cursorY, VALUE_COL_WIDTH, rowHeight)
      drawLinesInCell(current.page, font, slice, MARGIN_X + LABEL_COL_WIDTH, current.cursorY, FONT_SIZE, LINE_HEIGHT, TEXT_COLOR, 'left', VALUE_COL_WIDTH, rowHeight)
      current.cursorY -= rowHeight
      continued = true
      if (remainingValues.length) current = addNewPage(false)
    }
  }

  drawSectionHeader('审批详情')
  for (const row of preparedDetails) drawFlowRow(row)

  drawSectionHeader('审批流程')
  for (const row of preparedWorkflow) drawFlowRow(row)

  const totalPages = pages.length
  for (let i = 0; i < totalPages; i += 1) {
    const page = pages[i]!
    const footer = `第 ${i + 1} / ${totalPages} 页`
    const width = font.widthOfTextAtSize(footer, 8)
    page.drawText(footer, {
      x: (A4_WIDTH - width) / 2,
      y: 16,
      size: 8,
      font,
      color: MUTED_COLOR,
    })
  }

  return Buffer.from(await doc.save({ updateFieldAppearances: false }))
}
