import { describe, expect, it, vi } from 'vitest'
import { HttpError } from '../../shared/errors.js'
import { createLiveFeishuSheetsClient, parseFeishuSheetsLocator } from './feishuSheetsClient.js'

function response(payload: unknown, status = 200, headers?: HeadersInit): Response {
  return new Response(JSON.stringify(payload), { status, headers })
}

function authResponse(): Response {
  return response({ code: 0, tenant_access_token: 'tenant-token', expire: 3_600 })
}

function documentResponse(data: Record<string, unknown>): Response {
  return response({ code: 0, data })
}

function isPath(input: string | URL | Request, pathname: string): boolean {
  return new URL(String(input)).pathname === pathname
}

function normalWorkbookFetch(options: { finalRevision?: number, omitRange?: boolean, oversizedRows?: boolean } = {}) {
  return vi.fn(async (input: string | URL | Request) => {
    const url = new URL(String(input))
    if (isPath(input, '/open-apis/auth/v3/tenant_access_token/internal')) return authResponse()
    if (isPath(input, '/open-apis/wiki/v2/spaces/get_node')) {
      return documentResponse({ node: { obj_type: 'sheet', obj_token: 'shtFromWiki', title: '知识库表格' } })
    }
    if (isPath(input, '/open-apis/sheets/v3/spreadsheets/shtFromWiki')) {
      return documentResponse({ spreadsheet: { token: 'shtFromWiki', title: '采购计划', url: 'https://ignored.example' } })
    }
    if (isPath(input, '/open-apis/sheets/v3/spreadsheets/shtFromWiki/sheets/query')) {
      return documentResponse({
        sheets: [
          {
            sheet_id: 'sheetVisible', title: '计划', index: 0, hidden: false, resource_type: 'sheet',
            grid_properties: { row_count: 2, column_count: 2 },
          },
          {
            sheet_id: 'sheetHidden', title: '隐藏订单', index: 1, hidden: true, resource_type: 'sheet',
            grid_properties: { row_count: 3, column_count: 2 },
          },
        ],
      })
    }
    if (isPath(input, '/open-apis/sheets/v2/spreadsheets/shtFromWiki/values_batch_get')) {
      const ranges = url.searchParams.get('ranges')?.split(',') ?? []
      const isFinalRead = ranges.length === 1 && ranges[0] === 'sheetVisible!A1:A1'
      const revision = isFinalRead ? (options.finalRevision ?? 7) : 7
      const valueRanges = ranges.map((range) => {
        if (range === 'sheetVisible!A1:B2') {
          return { range, revision, values: options.oversizedRows ? [[1], [2], [3]] : [['客户', '数量'], ['客户 A', 12]] }
        }
        if (range === 'sheetHidden!A1:B3') {
          return { range, revision, values: [['订单'], [{ record: 'unchanged object' }]] }
        }
        return { range, revision, values: [['客户']] }
      })
      return documentResponse({
        revision,
        spreadsheetToken: 'shtFromWiki',
        totalCells: 10,
        valueRanges: options.omitRange ? valueRanges.slice(0, -1) : valueRanges,
      })
    }
    return response({ code: 1 }, 404)
  }) as unknown as typeof fetch
}

describe('Feishu Sheets client', () => {
  it('reads all worksheets, including a hidden worksheet, from a wiki table with one cached tenant token', async () => {
    const fetchImpl = normalWorkbookFetch()
    const client = createLiveFeishuSheetsClient({ appId: 'cli_test', appSecret: 'secret-test', fetchImpl })

    const workbook = await client.readWorkbook('https://tenant.feishu.cn/wiki/wikiToken?sheet=sheetHidden&unused=yes#details')

    expect(workbook).toEqual({
      spreadsheetToken: 'shtFromWiki',
      title: '采购计划',
      sourceUrl: 'https://tenant.feishu.cn/wiki/wikiToken?sheet=sheetHidden',
      revision: 7,
      sheets: [
        { sheetId: 'sheetVisible', title: '计划', index: 0, hidden: false, rowCount: 2, columnCount: 2, values: [['客户', '数量'], ['客户 A', 12]] },
        { sheetId: 'sheetHidden', title: '隐藏订单', index: 1, hidden: true, rowCount: 3, columnCount: 2, values: [['订单'], [{ record: 'unchanged object' }]] },
      ],
    })
    await client.readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')
    expect(fetchImpl.mock.calls.filter(([url]) => isPath(url, '/open-apis/auth/v3/tenant_access_token/internal'))).toHaveLength(1)
    expect(fetchImpl.mock.calls.some(([url]) => String(url).includes('dateTimeRenderOption'))).toBe(false)
  })

  it('only accepts complete HTTPS Feishu wiki or sheets URLs and normalizes source links without dereferencing them', () => {
    expect(parseFeishuSheetsLocator('https://tenant.feishu.cn/sheets/sht_1?sheet=sheet_2&foo=bar#ignored')).toEqual({
      kind: 'sheets', token: 'sht_1', sourceUrl: 'https://tenant.feishu.cn/sheets/sht_1?sheet=sheet_2',
    })
    for (const value of [
      'http://tenant.feishu.cn/wiki/wikiToken',
      'https://feishu.cn/wiki/wikiToken',
      'https://tenant.feishu.cn.evil.example/wiki/wikiToken',
      'https://tenant.feishu.cn/wiki/wikiToken/child',
      'https://tenant.feishu.cn/base/baseToken',
      'wiki/wikiToken',
    ]) {
      expect(() => parseFeishuSheetsLocator(value)).toThrow(HttpError)
    }
  })

  it('returns actionable HttpError results for permission denial, timeout, and upstream failures', async () => {
    const permissionFetch = vi.fn(async (input: string | URL | Request) => {
      if (isPath(input, '/open-apis/auth/v3/tenant_access_token/internal')) return authResponse()
      return response({ code: 99991672 })
    }) as unknown as typeof fetch
    const timeoutFetch = vi.fn(async () => {
      throw new DOMException('slow', 'TimeoutError')
    }) as unknown as typeof fetch
    const failureFetch = vi.fn(async (input: string | URL | Request) => {
      if (isPath(input, '/open-apis/auth/v3/tenant_access_token/internal')) return authResponse()
      return response({ code: 90001 }, 500)
    }) as unknown as typeof fetch

    await expect(createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: permissionFetch })
      .readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')).rejects.toMatchObject({ status: 403, message: expect.stringMatching(/权限/) })
    await expect(createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: timeoutFetch })
      .readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')).rejects.toMatchObject({ status: 504 })
    await expect(createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: failureFetch })
      .readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')).rejects.toMatchObject({ status: 502 })
  })

  it('rejects a redirect response before reading it', async () => {
    const redirectedFetch = vi.fn(async () => {
      const body = new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant', expire: 3600 }))
      return {
        ok: true,
        status: 200,
        redirected: true,
        headers: new Headers(),
        body: body.body,
      } as Response
    }) as unknown as typeof fetch
    const client = createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: redirectedFetch })
    await expect(client.readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')).rejects.toMatchObject({ status: 502, message: expect.stringMatching(/跳转/) })
  })

  it('rejects a workbook whose revision changes before the final consistency read', async () => {
    const client = createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: normalWorkbookFetch({ finalRevision: 8 }) })
    await expect(client.readWorkbook('https://tenant.feishu.cn/wiki/wikiToken')).rejects.toMatchObject({ status: 409 })
  })

  it('fails closed if an expected range is missing or the returned values exceed the declared grid', async () => {
    const missingRangeClient = createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: normalWorkbookFetch({ omitRange: true }) })
    const oversizedClient = createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: normalWorkbookFetch({ oversizedRows: true }) })

    await expect(missingRangeClient.readWorkbook('https://tenant.feishu.cn/wiki/wikiToken')).rejects.toMatchObject({ status: 502 })
    await expect(oversizedClient.readWorkbook('https://tenant.feishu.cn/wiki/wikiToken')).rejects.toMatchObject({ status: 502 })
  })

  it('fails closed when the sheet list is absent instead of treating it as an empty workbook', async () => {
    const missingSheetListFetch = vi.fn(async (input: string | URL | Request) => {
      if (isPath(input, '/open-apis/auth/v3/tenant_access_token/internal')) return authResponse()
      if (isPath(input, '/open-apis/sheets/v3/spreadsheets/shtFromWiki')) {
        return documentResponse({ spreadsheet: { token: 'shtFromWiki', title: '采购计划' } })
      }
      if (isPath(input, '/open-apis/sheets/v3/spreadsheets/shtFromWiki/sheets/query')) return documentResponse({})
      return response({ code: 1 }, 404)
    }) as unknown as typeof fetch
    const client = createLiveFeishuSheetsClient({ appId: 'id', appSecret: 'secret', fetchImpl: missingSheetListFetch })
    await expect(client.readWorkbook('https://tenant.feishu.cn/sheets/shtFromWiki')).rejects.toMatchObject({ status: 502 })
  })
})
