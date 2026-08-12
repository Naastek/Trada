import { describe, expect, it, vi } from 'vitest'

import { createDeepSeekContractRecognizer } from './contractRecognition.js'

function field(value: string | null, sourceText: string | null = value) {
  return { value, sourceText, confidence: value ? 'high' : 'low' }
}

function responseContent(overrides: Record<string, unknown> = {}) {
  return JSON.stringify({
    fields: {
      contractNumber: field('PO-2026-001', '合同编号：PO-2026-001'),
      ownEntityName: field('我方贸易有限公司', '买方：我方贸易有限公司'),
      ownEntityTaxId: field(null, null),
      counterpartyName: field('上游供应商有限公司', '卖方：上游供应商有限公司'),
      counterpartyTaxId: field(null, null),
      signedDate: field('2026-08-12', '签署日期：2026年8月12日'),
      effectiveDate: field(null, null),
      expiryDate: field('2027-08-12', '合同里不存在的证据'),
      currency: field('CNY', '人民币'),
      quantity: field('100.000', '数量：100.000吨'),
      unitPrice: field('80.00', '单价：80.00元/吨'),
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

const contractText = '合同编号：PO-2026-001\n买方：我方贸易有限公司\n卖方：上游供应商有限公司\n签署日期：2026年8月12日\n人民币 含税价 税率13% 出厂价\n数量：100.000吨 单价：80.00元/吨\n收到发票后30日内付款'

describe('DeepSeek contract recognition', () => {
  it('uses server-side authentication and returns only source-supported structured fields', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      expect(init?.headers).toMatchObject({ authorization: 'Bearer secret-key', 'content-type': 'application/json' })
      const body = JSON.parse(String(init?.body)) as { messages: Array<{ content: string }> } & Record<string, unknown>
      expect(body).toMatchObject({ model: 'deepseek-v4-flash', response_format: { type: 'json_object' }, temperature: 0 })
      expect(body.messages[1]?.content).toContain(contractText)
      return new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    const recognizer = createDeepSeekContractRecognizer({ apiKey: 'secret-key', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 5_000, fetchImpl })

    const result = await recognizer.recognize({ direction: 'purchase', contractText })

    expect(fetchImpl).toHaveBeenCalledOnce()
    expect(result.fields.contractNumber).toMatchObject({ value: 'PO-2026-001', confidence: 'high' })
    expect(result.fields.expiryDate).toEqual({ value: null, sourceText: null, confidence: 'low' })
    expect(result.warnings).toContain('expiryDate 缺少可核对的原文证据，已留空')
  })

  it('maps empty, malformed, and rate-limited provider responses to actionable errors', async () => {
    const recognizeWith = (response: Response) => createDeepSeekContractRecognizer({ apiKey: 'key', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 5_000, fetchImpl: async () => response }).recognize({ direction: 'sale', contractText })
    await expect(recognizeWith(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: '' } }] }), { status: 200 }))).rejects.toMatchObject({ status: 502 })
    await expect(recognizeWith(new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: 'not-json' } }] }), { status: 200 }))).rejects.toMatchObject({ status: 502 })
    await expect(recognizeWith(new Response('{}', { status: 429 }))).rejects.toMatchObject({ status: 503 })
  })

  it('reserves the supported output budget for a complete structured contract result', async () => {
    const fetchImpl = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body)) as { max_tokens?: number }
      return body.max_tokens === 8_192
        ? new Response(JSON.stringify({ choices: [{ finish_reason: 'stop', message: { content: responseContent() } }] }), { status: 200 })
        : new Response(JSON.stringify({ choices: [{ finish_reason: 'length', message: { content: '{"fields":{' } }] }), { status: 200 })
    })
    const recognizer = createDeepSeekContractRecognizer({ apiKey: 'key', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 5_000, fetchImpl })

    await expect(recognizer.recognize({ direction: 'purchase', contractText })).resolves.toMatchObject({
      fields: { contractNumber: { value: 'PO-2026-001' } },
    })
    expect(fetchImpl).toHaveBeenCalledOnce()
  })
})
