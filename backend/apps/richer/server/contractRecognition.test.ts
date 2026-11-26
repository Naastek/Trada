import { describe, expect, it, vi } from 'vitest'

import { createQwenContractRecognizer } from './contractRecognition.js'

function field(value: string | null, sourceText: string | null = value) {
  return { value, sourceText, confidence: value ? 'high' : 'low' }
}

function responseContent(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    fields: {
      contractTitle: field('产品采购合同', '产品采购合同'),
      contractNumber: field('PO-2026-001', '合同编号：PO-2026-001'),
      orderReference: field(null, null),
      ownEntityName: field('我方贸易有限公司', '买方：我方贸易有限公司'),
      ownEntityTaxId: field(null, null),
      counterpartyName: field('上游供应商有限公司', '卖方：上游供应商有限公司'),
      counterpartyTaxId: field(null, null),
      signedDate: field('2026-08-12', '签署日期：2026年8月12日'),
      effectiveDate: field(null, null),
      expiryDate: field('2027-08-12', '合同里不存在的证据'),
      currency: field('CNY', '人民币'),
      quantity: field('100.000', '数量：100.000吨'),
      quantityUnit: field('吨', '100.000吨'),
      unitPrice: field('80.00', '单价：80.00元/吨'),
      totalAmount: field(null, null),
      taxBasis: field('tax_inclusive', '含税价'),
      taxRate: field('13', '税率13%'),
      priceBasis: field('ex_works', '出厂价'),
      paymentDays: field('30', '收到发票后30日内付款'),
      executionStartDate: field(null, null),
      executionEndDate: field(null, null),
      ...overrides,
    },
    directCosts: [],
    warnings: [],
  })
}

const contractText = '产品采购合同\n合同编号：PO-2026-001\n买方：我方贸易有限公司\n卖方：上游供应商有限公司\n签署日期：2026年8月12日\n人民币 含税价 税率13% 出厂价\n数量：100.000吨 单价：80.00元/吨\n收到发票后30日内付款'

describe('Qwen contract recognition', () => {
  it('requests and parses an order reference without treating it as a contract number', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const requestBody = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
      expect(requestBody.messages[0]?.content).toContain('"orderReference"')
      expect(requestBody.messages[1]?.content).toContain('以下订单')
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent({ contractNumber: field(null), orderReference: field('CUS-ORDER-001', '客户订单号：CUS-ORDER-001') }) } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'sale', documentType: 'order', contractText: '客户订单号：CUS-ORDER-001' })

    expect(result.fields.contractNumber.value).toBeNull()
    expect(result.fields.orderReference).toEqual({ value: 'CUS-ORDER-001', sourceText: '客户订单号：CUS-ORDER-001', confidence: 'high' })
  })

  it('sends all 50 contract pages as ordered Qwen image inputs and accepts bounded visual evidence', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: unknown }> }
      const content = body.messages[1]?.content as Array<{ type: string; image_url?: { url: string }; text?: string }>
      expect(content).toHaveLength(51)
      expect(content[0]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,page-1' } })
      expect(content[49]).toEqual({ type: 'image_url', image_url: { url: 'data:image/jpeg;base64,page-50' } })
      expect(content[50]?.text).toContain('按页码顺序完整检查')
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-flash', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({
      direction: 'purchase',
      documentImages: Array.from({ length: 50 }, (_, index) => ({ mimeType: 'image/jpeg' as const, base64: `page-${index + 1}`, pageNumber: index + 1 })),
    })

    expect(result.fields.contractNumber).toEqual({ value: 'PO-2026-001', sourceText: '合同编号：PO-2026-001', confidence: 'high' })
    expect(result.model).toBe('qwen3-vl-flash')
  })

  it('rejects visual input beyond the 50-page safety boundary before calling Qwen', async () => {
    const fetchImpl = vi.fn()
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-flash', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({
      direction: 'purchase',
      documentImages: Array.from({ length: 51 }, (_, index) => ({ mimeType: 'image/jpeg' as const, base64: `page-${index + 1}`, pageNumber: index + 1 })),
    })).rejects.toMatchObject({ status: 422 })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('rejects an oversized Base64 data URI before calling Qwen', async () => {
    const fetchImpl = vi.fn()
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-vl-flash', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({
      direction: 'purchase',
      documentImages: [{ mimeType: 'image/jpeg', base64: 'a'.repeat(10 * 1024 * 1024), pageNumber: 1 }],
    })).rejects.toMatchObject({ status: 422 })
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('uses server-side authentication and returns only source-supported structured fields', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: 'Bearer secret-key', 'content-type': 'application/json' })
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> } & Record<string, unknown>
      expect(body).toMatchObject({ model: 'qwen3.7-plus', response_format: { type: 'json_object' }, enable_thinking: false })
      expect(body.messages[0]?.content).toContain('报价单、价格表、附件和附表')
      expect(body.messages[1]?.content).toContain(contractText)
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'secret-key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText })

    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(result.fields.contractTitle).toMatchObject({ value: '产品采购合同', confidence: 'high' })
    expect(result.fields.contractNumber).toMatchObject({ value: 'PO-2026-001', confidence: 'high' })
    expect(result.fields.expiryDate).toEqual({ value: null, sourceText: null, confidence: 'low' })
    expect(result.warnings).toContain('expiryDate 缺少可核对的原文证据，已留空')
  })

  it('grounds party roles in the uploader perspective and adapts the prompt to quotations', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
      expect(body.messages[0]?.content).toContain('不得根据文件标题中的“采购合同”')
      expect(body.messages[0]?.content).toContain('不得把正文引用的原合同签署日期当作当前文件日期')
      expect(body.messages[1]?.content).toContain('以下报价单')
      expect(body.messages[1]?.content).toContain('业务方向是销售')
      expect(body.messages[1]?.content).toContain('我方贸易有限公司')
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await recognizer.recognize({
      direction: 'sale',
      documentType: 'quotation',
      contractText,
      ownEntityCandidates: [{ name: '我方贸易有限公司', taxId: null }],
    })
  })

  it('names an explicitly selected supplemental agreement in the extraction prompt', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> }
      expect(body.messages[1]?.content).toContain('以下补充协议')
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await recognizer.recognize({ direction: 'purchase', documentType: 'addendum', contractText })
  })

  it('repairs numeric evidence to an exact token from PDF text instead of discarding a valid value', async () => {
    const tableText = `${contractText}\n含税单价（元） 148.45 供应数量（件） 156,907 件`
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: responseContent({
        quantity: field('156907', '供应数量 156907 件'),
        unitPrice: field('148.45', '含税单价 148.45 元'),
      }) } }],
    }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'sale', documentType: 'quotation', contractText: tableText })

    expect(result.fields.quantity).toMatchObject({ value: '156907', sourceText: '156,907' })
    expect(result.fields.unitPrice).toMatchObject({ value: '148.45', sourceText: '148.45' })
  })

  it('does not reuse a quantity token as evidence for a hallucinated unit price', async () => {
    const quantityOnlyText = '本订单数量为 100 吨，价格另行协商。'
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: responseContent({
        quantity: field('100', '数量为 100 吨'),
        unitPrice: field('100', '数量为 100 吨'),
      }) } }],
    }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText: quantityOnlyText })

    expect(result.fields.quantity).toMatchObject({ value: '100' })
    expect(result.fields.unitPrice).toEqual({ value: null, sourceText: null, confidence: 'low' })
    expect(result.warnings).toContain('unitPrice 缺少可核对的原文证据，已留空')
  })

  it('keeps an explicit contract total and rejects it as unit-price evidence', async () => {
    const totalOnlyText = '合同数量 300 箱，价税合计 14040000 元。'
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: responseContent({
        quantity: field('300', '合同数量 300 箱'),
        quantityUnit: field('箱', '300 箱'),
        unitPrice: field('46800', '总价 14040000 元'),
        totalAmount: field('14040000', '总价 14040000 元'),
      }) } }],
    }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText: totalOnlyText })

    expect(result.fields.quantityUnit.value).toBe('箱')
    expect(result.fields.totalAmount.value).toBe('14040000')
    expect(result.fields.unitPrice.value).toBeNull()
    expect(result.warnings).toContain('unitPrice 的证据是总价，已留空并等待人工选择计价方式')
  })

  it('maps empty, malformed, and rate-limited provider responses to actionable errors', async () => {
    const recognizeWith = (response: Response) => createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl: async () => response }).recognize({ direction: 'sale', contractText })
    await expect(recognizeWith(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }), { status: 200 }))).rejects.toMatchObject({ status: 502 })
    await expect(recognizeWith(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'not-json' } }] }), { status: 200 }))).rejects.toMatchObject({ status: 502 })
    await expect(recognizeWith(new Response('{}', { status: 429 }))).rejects.toMatchObject({ status: 503 })
  })

  it('retries an invalid successful HTTP response without logging its body or contract content', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('<html>gateway-body</html>', { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'secret-key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).resolves.toMatchObject({
      fields: { contractNumber: { value: 'PO-2026-001' } },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledWith('[richer-contract-recognition]', {
      event: 'invalid_provider_response',
      attempt: 1,
      status: 200,
      contentType: 'text/html',
      bodyLength: 25,
      kind: 'html',
    })
    expect(JSON.stringify(warn.mock.calls)).not.toContain('gateway-body')
    expect(JSON.stringify(warn.mock.calls)).not.toContain(contractText)
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-key')
    warn.mockRestore()
  })

  it('stops after one retry when successful HTTP responses remain invalid', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const fetchImpl = vi.fn()
      .mockResolvedValueOnce(new Response('', { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response('{"choices":', { status: 200, headers: { 'content-type': 'application/json' } }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).rejects.toMatchObject({
      status: 502,
      message: '千问连续返回了无法解析的响应，请稍后重试',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(warn).toHaveBeenCalledTimes(2)
    expect(warn.mock.calls.map((call) => call[1])).toEqual([
      expect.objectContaining({ attempt: 1, kind: 'empty', bodyLength: 0 }),
      expect.objectContaining({ attempt: 2, kind: 'invalid_json', bodyLength: 11 }),
    ])
    warn.mockRestore()
  })

  it('reports the overall timeout when reading a successful response body is aborted', async () => {
    const response = new Response('', { status: 200, headers: { 'content-type': 'application/json' } })
    vi.spyOn(response, 'text').mockRejectedValue(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' }))
    const fetchImpl = vi.fn(async () => response)
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).rejects.toMatchObject({
      status: 504,
      message: '千问合同识别超时，请稍后重试',
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('reserves the supported output budget for a complete structured contract result', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { max_tokens?: number }
      return body.max_tokens === 8_192
        ? new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
        : new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"fields":{' } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).resolves.toMatchObject({
      fields: { contractNumber: { value: 'PO-2026-001' } },
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('disables Qwen thinking mode for the recommended deterministic extraction model', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { enable_thinking?: boolean }
      if (body.enable_thinking === false) {
        return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
      }
      return await new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(Object.assign(new Error('The operation was aborted'), { name: 'AbortError' })), { once: true })
      })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 20, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).resolves.toMatchObject({
      fields: { contractNumber: { value: 'PO-2026-001' } },
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })

  it('retries one truncated response with stricter compact-output instructions', async () => {
    const requestBodies: Array<{ messages: Array<{ role: string; content: string }>; max_tokens: number }> = []
    const requestSignals: Array<AbortSignal | null | undefined> = []
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      requestBodies.push(JSON.parse(String(init?.body)))
      requestSignals.push(init?.signal)
      return requestBodies.length === 1
        ? new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"fields":{' } }] }), { status: 200 })
        : new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
    })
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).resolves.toMatchObject({
      fields: { contractNumber: { value: 'PO-2026-001' } },
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
    expect(requestBodies[0]?.messages[0]?.content).toContain('sourceText 不得超过 120 个字符')
    expect(requestBodies[1]?.messages.at(-1)?.content).toContain('上一次输出被截断')
    expect(requestBodies.every((body) => body.max_tokens === 8_192)).toBe(true)
    expect(requestSignals[0]).not.toBe(requestSignals[1])
  })

  it('stops after one compact retry when Qwen keeps truncating', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"fields":{' } }] }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'sale', contractText })).rejects.toMatchObject({
      status: 502,
      message: '千问合同识别结果连续被截断，请稍后重试',
    })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('rejects overlong source evidence even when it exists in the contract', async () => {
    const overlongSource = `合同编号：PO-2026-001${'，补充协议原文'.repeat(20)}`
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: responseContent({ contractNumber: field('PO-2026-001', overlongSource) }) } }],
    }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText: overlongSource })

    expect(result.fields.contractNumber).toEqual({ value: null, sourceText: null, confidence: 'low' })
    expect(result.warnings).toContain('contractNumber 的原文证据过长，已留空')
  })

  it('caps the final warning list after server-side field validation', async () => {
    const invalidFields = Object.fromEntries([
      'contractNumber', 'orderReference', 'ownEntityName', 'ownEntityTaxId', 'counterpartyName', 'counterpartyTaxId',
      'signedDate', 'effectiveDate', 'expiryDate', 'currency', 'quantity', 'unitPrice', 'taxBasis',
      'taxRate', 'priceBasis', 'paymentDays', 'executionStartDate', 'executionEndDate',
    ].map((name) => [name, field(`invalid-${name}`, `不存在的证据-${name}`)]))
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent(invalidFields) } }] }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText })

    expect(result.warnings).toHaveLength(10)
    expect(new Set(result.warnings).size).toBe(10)
  })

  it('accepts sales collection wording as evidence for the collection term', async () => {
    const salesText = '销售合同\n回款期限 30 天\n客户应在30天内回款'
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      choices: [{ finish_reason: 'stop', message: { content: responseContent({ paymentDays: field('30', '回款期限 30 天') }) } }],
    }), { status: 200 }))
    const recognizer = createQwenContractRecognizer({ apiKey: 'key', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'sale', contractText: salesText })

    expect(result.fields.paymentDays).toEqual({ value: '30', sourceText: '30', confidence: 'high' })
  })
})
