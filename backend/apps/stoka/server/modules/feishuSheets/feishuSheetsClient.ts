import { HttpError } from '../../shared/errors.js'

const DEFAULT_OPEN_API_BASE_URL = 'https://open.feishu.cn'
const REQUEST_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 10 * 1024 * 1024
const MAX_SHEETS = 30
const MAX_ROWS_PER_SHEET = 5_000
const MAX_COLUMNS_PER_SHEET = 256
const MAX_TOTAL_CELLS = 200_000
const RANGES_PER_REQUEST = 8

export type FeishuSheetsWorkbook = {
  spreadsheetToken: string
  title: string
  sourceUrl: string
  revision: number
  sheets: Array<{
    sheetId: string
    title: string
    index: number
    hidden: boolean
    rowCount: number
    columnCount: number
    values: unknown[][]
  }>
}

export type FeishuSheetsLocator = {
  kind: 'wiki' | 'sheets'
  token: string
  sourceUrl: string
}

export type FeishuSheetsClient = {
  readWorkbook(sourceUrl: string): Promise<FeishuSheetsWorkbook>
}

type TokenCache = {
  token: string
  expiresAtMs: number
}

type SheetDefinition = Omit<FeishuSheetsWorkbook['sheets'][number], 'values'>

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function requiredString(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(502, message)
  return value.trim()
}

function requiredText(value: unknown, message: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new HttpError(502, message)
  return value
}

function requiredInteger(value: unknown, message: string, minimum = 0): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) {
    throw new HttpError(502, message)
  }
  return value
}

function sourceFormatError(): never {
  throw new HttpError(502, '飞书电子表格响应格式异常，未读取任何数据；请检查文档后重试。')
}

function sourceChangedError(): never {
  throw new HttpError(409, '飞书电子表格在读取过程中已更新，未读取任何数据；请稍后重新读取。')
}

function limitError(message: string): never {
  throw new HttpError(413, message)
}

function normalizeOpenApiBaseUrl(value: string | undefined): string {
  const input = value?.trim() || DEFAULT_OPEN_API_BASE_URL
  let url: URL
  try {
    url = new URL(input)
  } catch {
    throw new HttpError(500, '飞书开放平台地址配置无效')
  }
  if (
    url.protocol !== 'https:'
    || url.hostname.toLowerCase() !== 'open.feishu.cn'
    || url.port
    || url.username
    || url.password
    || url.pathname.replace(/\/+$/, '') !== ''
    || url.search
    || url.hash
  ) {
    throw new HttpError(500, '飞书开放平台地址配置无效')
  }
  return DEFAULT_OPEN_API_BASE_URL
}

function isFeishuDocumentHost(hostname: string): boolean {
  return /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.feishu\.cn$/i.test(hostname)
}

function normalizeSheetParameter(url: URL): string | null {
  const sheet = url.searchParams.get('sheet')?.trim() || ''
  return /^[A-Za-z0-9_-]+$/.test(sheet) ? sheet : null
}

/** Parse only a complete Feishu wiki or Sheets URL; it never dereferences the user input. */
export function parseFeishuSheetsLocator(input: string): FeishuSheetsLocator {
  const value = input.trim()
  let url: URL
  try {
    url = new URL(value)
  } catch {
    throw new HttpError(400, '请输入完整的飞书电子表格或知识库链接（https://*.feishu.cn/wiki/... 或 /sheets/...）。')
  }
  if (
    url.protocol !== 'https:'
    || !isFeishuDocumentHost(url.hostname)
    || url.port
    || url.username
    || url.password
  ) {
    throw new HttpError(400, '请输入完整的飞书电子表格或知识库链接（https://*.feishu.cn/wiki/... 或 /sheets/...）。')
  }

  const path = url.pathname.match(/^\/(wiki|sheets)\/([A-Za-z0-9_-]+)\/?$/)
  if (!path) {
    throw new HttpError(400, '链接必须指向一个飞书知识库表格或电子表格，不能使用页面、文件夹或其他地址。')
  }

  const kind = path[1] as FeishuSheetsLocator['kind']
  const token = path[2]
  const sheet = normalizeSheetParameter(url)
  const sourceUrl = `https://${url.hostname.toLowerCase()}/${kind}/${token}${sheet ? `?sheet=${encodeURIComponent(sheet)}` : ''}`
  return { kind, token, sourceUrl }
}

function columnName(columnCount: number): string {
  let remaining = columnCount
  let result = ''
  while (remaining > 0) {
    const modulo = (remaining - 1) % 26
    result = String.fromCharCode(65 + modulo) + result
    remaining = Math.floor((remaining - 1) / 26)
  }
  return result
}

function rangeForSheet(sheet: SheetDefinition): string {
  return `${sheet.sheetId}!A1:${columnName(sheet.columnCount)}${sheet.rowCount}`
}

function sameSheetStructure(left: SheetDefinition[], right: SheetDefinition[]): boolean {
  return left.length === right.length && left.every((sheet, index) => {
    const candidate = right[index]
    return candidate
      && sheet.sheetId === candidate.sheetId
      && sheet.title === candidate.title
      && sheet.index === candidate.index
      && sheet.hidden === candidate.hidden
      && sheet.rowCount === candidate.rowCount
      && sheet.columnCount === candidate.columnCount
  })
}

function isPermissionStatus(status: number): boolean {
  return status === 401 || status === 403
}

function apiError(kind: 'auth' | 'document', status: number, code: unknown): HttpError {
  if (kind === 'auth') {
    return new HttpError(502, '飞书应用鉴权失败，请检查 Stoka 的 appId 和 appSecret 后重试。')
  }
  if (isPermissionStatus(status) || code === 99991672) {
    return new HttpError(403, '飞书应用没有读取此电子表格的权限。请将 Stoka 应用添加到该文档并开通读取权限后重试。')
  }
  if (status === 404) {
    return new HttpError(404, '未找到该飞书电子表格。请确认链接仍有效，并确认应用已加入文档。')
  }
  if (status === 429) {
    return new HttpError(503, '飞书开放平台请求过于频繁，请稍后重试。')
  }
  return new HttpError(502, '飞书开放平台暂时无法读取该电子表格，请稍后重试。')
}

async function readBoundedJson(response: Response): Promise<Record<string, unknown>> {
  const contentLength = response.headers.get('content-length')
  if (contentLength !== null) {
    if (!/^\d+$/.test(contentLength) || Number(contentLength) > MAX_RESPONSE_BYTES) {
      limitError('飞书电子表格响应超过 10MB 限制，未读取任何数据；请缩小工作簿后重试。')
    }
  }
  if (!response.body) sourceFormatError()

  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let byteLength = 0
  try {
    while (true) {
      const next = await reader.read()
      if (next.done) break
      const chunk = next.value
      byteLength += chunk.byteLength
      if (byteLength > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined)
        limitError('飞书电子表格响应超过 10MB 限制，未读取任何数据；请缩小工作簿后重试。')
      }
      chunks.push(chunk)
    }
  } finally {
    reader.releaseLock()
  }

  const bytes = new Uint8Array(byteLength)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  try {
    const payload = JSON.parse(new TextDecoder().decode(bytes))
    const parsed = object(payload)
    if (!parsed) sourceFormatError()
    return parsed
  } catch (error) {
    if (error instanceof HttpError) throw error
    sourceFormatError()
  }
}

export function createLiveFeishuSheetsClient(options: {
  appId: string
  appSecret: string
  openApiBaseUrl?: string
  fetchImpl?: typeof fetch
}): FeishuSheetsClient {
  const appId = options.appId.trim()
  const appSecret = options.appSecret.trim()
  if (!appId || !appSecret) throw new HttpError(500, 'Stoka 飞书应用凭据未配置')

  const baseUrl = normalizeOpenApiBaseUrl(options.openApiBaseUrl)
  const fetchImpl = options.fetchImpl ?? fetch
  let tokenCache: TokenCache | null = null
  let tokenRequest: Promise<string> | null = null

  async function request(path: string, init: RequestInit, kind: 'auth' | 'document'): Promise<Record<string, unknown>> {
    const signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)
    let response: Response
    try {
      response = await fetchImpl(`${baseUrl}${path}`, { ...init, redirect: 'error', signal })
    } catch (error) {
      if (error instanceof HttpError) throw error
      if (signal.aborted || (error instanceof Error && (error.name === 'AbortError' || error.name === 'TimeoutError'))) {
        throw new HttpError(504, '读取飞书电子表格超时，请稍后重试。')
      }
      throw new HttpError(502, '无法连接飞书开放平台，请确认网络可用后重试。')
    }
    if (response.redirected) {
      throw new HttpError(502, '飞书开放平台返回了不安全的跳转，未读取任何数据。')
    }

    let payload: Record<string, unknown>
    try {
      payload = await readBoundedJson(response)
    } catch (error) {
      if (error instanceof HttpError) throw error
      sourceFormatError()
    }
    if (!response.ok || payload.code !== 0) {
      throw apiError(kind, response.status, payload.code)
    }
    return payload
  }

  async function tenantAccessToken(): Promise<string> {
    if (tokenCache && tokenCache.expiresAtMs > Date.now() + 30_000) return tokenCache.token
    if (tokenRequest) return tokenRequest
    tokenRequest = (async () => {
      const data = await request('/open-apis/auth/v3/tenant_access_token/internal', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ app_id: appId, app_secret: appSecret }),
      }, 'auth')
      const token = requiredString(data.tenant_access_token, '飞书应用鉴权响应不完整，请检查 Stoka 应用配置后重试。')
      const expiresInSeconds = requiredInteger(
        data.expire,
        '飞书应用鉴权响应不完整，请检查 Stoka 应用配置后重试。',
        1,
      )
      tokenCache = { token, expiresAtMs: Date.now() + expiresInSeconds * 1_000 }
      return token
    })()
    try {
      return await tokenRequest
    } finally {
      tokenRequest = null
    }
  }

  async function feishuGet(path: string): Promise<Record<string, unknown>> {
    const token = await tenantAccessToken()
    const payload = await request(path, { headers: { Authorization: `Bearer ${token}` } }, 'document')
    const data = object(payload.data)
    if (!data) sourceFormatError()
    return data
  }

  async function resolveSpreadsheetToken(locator: FeishuSheetsLocator): Promise<string> {
    if (locator.kind === 'sheets') return locator.token
    const data = await feishuGet(`/open-apis/wiki/v2/spaces/get_node?token=${encodeURIComponent(locator.token)}`)
    const node = object(data.node)
    if (!node) sourceFormatError()
    if (node.obj_type !== 'sheet') {
      throw new HttpError(400, '该知识库链接不是电子表格。请打开具体的飞书电子表格后重新复制链接。')
    }
    return requiredString(node.obj_token, '飞书知识库表格信息不完整，请稍后重试。')
  }

  async function loadSpreadsheet(spreadsheetToken: string): Promise<{ title: string }> {
    const data = await feishuGet(`/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}`)
    const spreadsheet = object(data.spreadsheet)
    if (!spreadsheet) sourceFormatError()
    const token = requiredString(spreadsheet.token, '飞书电子表格信息不完整，请稍后重试。')
    if (token !== spreadsheetToken) sourceFormatError()
    return {
      title: requiredText(spreadsheet.title, '飞书电子表格标题缺失，请检查文档后重试。'),
    }
  }

  async function listSheets(spreadsheetToken: string): Promise<SheetDefinition[]> {
    const data = await feishuGet(`/open-apis/sheets/v3/spreadsheets/${encodeURIComponent(spreadsheetToken)}/sheets/query`)
    if (!Array.isArray(data.sheets)) sourceFormatError()
    if (data.sheets.length === 0) sourceFormatError()
    if (data.sheets.length > MAX_SHEETS) {
      limitError(`飞书电子表格最多支持读取 ${MAX_SHEETS} 个工作表，当前工作簿未读取任何数据。`)
    }

    let totalCells = 0
    const ids = new Set<string>()
    const indexes = new Set<number>()
    return data.sheets.map((value) => {
      const sheet = object(value)
      if (!sheet || sheet.resource_type !== 'sheet') sourceFormatError()
      const sheetId = requiredString(sheet.sheet_id, '飞书工作表信息不完整，请检查文档后重试。')
      if (ids.has(sheetId)) sourceFormatError()
      ids.add(sheetId)
      const title = requiredText(sheet.title, '飞书工作表信息不完整，请检查文档后重试。')
      const index = requiredInteger(sheet.index, '飞书工作表信息不完整，请检查文档后重试。')
      if (indexes.has(index)) sourceFormatError()
      indexes.add(index)
      if (typeof sheet.hidden !== 'boolean') sourceFormatError()
      const gridProperties = object(sheet.grid_properties)
      if (!gridProperties) sourceFormatError()
      const rowCount = requiredInteger(gridProperties.row_count, '飞书工作表尺寸信息不完整，请检查文档后重试。', 1)
      const columnCount = requiredInteger(gridProperties.column_count, '飞书工作表尺寸信息不完整，请检查文档后重试。', 1)
      if (rowCount > MAX_ROWS_PER_SHEET || columnCount > MAX_COLUMNS_PER_SHEET) {
        limitError(`飞书工作表超过 ${MAX_ROWS_PER_SHEET} 行或 ${MAX_COLUMNS_PER_SHEET} 列限制，未读取任何数据。`)
      }
      totalCells += rowCount * columnCount
      if (totalCells > MAX_TOTAL_CELLS) {
        limitError(`飞书电子表格最多支持读取 ${MAX_TOTAL_CELLS} 个单元格，当前工作簿未读取任何数据。`)
      }
      return { sheetId, title, index, hidden: sheet.hidden, rowCount, columnCount }
    })
  }

  async function readValueRanges(spreadsheetToken: string, ranges: string[]): Promise<{ revision: number, values: Map<string, unknown[][]> }> {
    const query = new URLSearchParams({ ranges: ranges.join(','), valueRenderOption: 'UnformattedValue' })
    const data = await feishuGet(`/open-apis/sheets/v2/spreadsheets/${encodeURIComponent(spreadsheetToken)}/values_batch_get?${query.toString()}`)
    const token = requiredString(data.spreadsheetToken, '飞书电子表格读取结果不完整，未读取任何数据。')
    if (token !== spreadsheetToken) sourceFormatError()
    const revision = requiredInteger(data.revision, '飞书电子表格读取结果缺少版本号，未读取任何数据。')
    if (!Array.isArray(data.valueRanges) || data.valueRanges.length !== ranges.length) sourceFormatError()

    const values = new Map<string, unknown[][]>()
    for (const value of data.valueRanges) {
      const range = object(value)
      if (!range) sourceFormatError()
      const actualRange = requiredString(range.range, '飞书电子表格读取结果不完整，未读取任何数据。')
      const rangeRevision = requiredInteger(range.revision, '飞书电子表格读取结果缺少版本号，未读取任何数据。')
      if (rangeRevision !== revision) sourceChangedError()
      if (!ranges.includes(actualRange) || values.has(actualRange)) sourceFormatError()
      if (!Array.isArray(range.values)) sourceFormatError()
      const rows: unknown[][] = range.values.map((row) => {
        if (!Array.isArray(row)) sourceFormatError()
        return row
      })
      values.set(actualRange, rows)
    }
    if (values.size !== ranges.length || ranges.some((range) => !values.has(range))) sourceFormatError()
    return { revision, values }
  }

  function validateValuesWithinSheet(sheet: SheetDefinition, values: unknown[][]): void {
    if (values.length > sheet.rowCount || values.some((row) => row.length > sheet.columnCount)) {
      sourceFormatError()
    }
  }

  return {
    async readWorkbook(sourceUrl) {
      const locator = parseFeishuSheetsLocator(sourceUrl)
      const spreadsheetToken = await resolveSpreadsheetToken(locator)
      const spreadsheet = await loadSpreadsheet(spreadsheetToken)
      const initialSheets = await listSheets(spreadsheetToken)
      const valuesBySheetId = new Map<string, unknown[][]>()
      let revision: number | null = null

      for (let start = 0; start < initialSheets.length; start += RANGES_PER_REQUEST) {
        const batch = initialSheets.slice(start, start + RANGES_PER_REQUEST)
        const ranges = batch.map(rangeForSheet)
        const result = await readValueRanges(spreadsheetToken, ranges)
        if (revision !== null && revision !== result.revision) sourceChangedError()
        revision = result.revision
        for (const sheet of batch) {
          const values = result.values.get(rangeForSheet(sheet))
          if (!values) sourceFormatError()
          validateValuesWithinSheet(sheet, values)
          valuesBySheetId.set(sheet.sheetId, values)
        }
      }

      if (revision === null) sourceFormatError()
      const finalSheets = await listSheets(spreadsheetToken)
      if (!sameSheetStructure(initialSheets, finalSheets)) sourceChangedError()

      const lastRange = `${initialSheets[0].sheetId}!A1:A1`
      const finalRead = await readValueRanges(spreadsheetToken, [lastRange])
      if (finalRead.revision !== revision) sourceChangedError()
      validateValuesWithinSheet(initialSheets[0], finalRead.values.get(lastRange) ?? sourceFormatError())

      return {
        spreadsheetToken,
        title: spreadsheet.title,
        sourceUrl: locator.sourceUrl,
        revision,
        sheets: initialSheets.map((sheet) => ({
          ...sheet,
          values: valuesBySheetId.get(sheet.sheetId) ?? sourceFormatError(),
        })),
      }
    },
  }
}
