import { describe, expect, it } from 'vitest'
import { recognizeInvoiceTax } from './invoiceTax.js'

describe('invoice tax recognition', () => {
  it('recognizes the special VAT invoice layout and cross-checks its tax against the total', () => {
    const text = `
      电子发票（增值税专用发票）
      项目名称 金额 税率/征收率 税额
      *信息系统增值服务*微信认证服务费 283.02 6% 16.98
      合计 ¥283.02 ¥16.98
      价税合计（大写）叁佰元整（小写）¥300.00
    `

    expect(recognizeInvoiceTax(text, 30_000)).toEqual({
      invoiceType: '增值税专用发票',
      taxAmountCents: 1_698,
    })
  })

  it('recognizes tax when a PDF emits both total labels before the visible values', () => {
    const text = [
      '电子发票（增值税专用发票）',
      '规格型号 单位 数量 单价 金额 税率/征收率 税额',
      '合 计',
      '价税合计（大写）（小写）',
      '*信息系统增值服务*微信认证服务费',
      '服务费 项 1 283.02 283.02 6% 16.98',
      '283.02 ¥ 16.98 ¥',
      '叁佰元整 ¥300.00',
    ].join('\n')

    expect(recognizeInvoiceTax(text, 30_000)).toEqual({
      invoiceType: '增值税专用发票',
      taxAmountCents: 1_698,
    })
  })

  it('recognizes a sub-yuan total and tax without confusing item values', () => {
    const text = [
      '电子发票（增值税专用发票）',
      '合计',
      '价税合计（大写）（小写）',
      '服务费 项 1 .11 .11 9% .01',
      '.11 ¥ .01 ¥',
      '壹角贰分 ¥.12',
    ].join('\n')

    expect(recognizeInvoiceTax(text, 12)).toEqual({
      invoiceType: '增值税专用发票',
      taxAmountCents: 1,
    })
  })

  it('does not recognize or retain tax for an ordinary invoice', () => {
    const text = '电子发票（普通发票） 合计 ¥94.34 ¥5.66 价税合计（小写）¥100.00'
    expect(recognizeInvoiceTax(text, 10_000)).toEqual({
      invoiceType: '普通发票',
      taxAmountCents: null,
    })
  })

  it('fails closed when the special-invoice tax cannot be cross-checked', () => {
    const text = '电子发票（增值税专用发票） 合计 ¥283.02 ¥15.00 价税合计（小写）¥300.00'
    expect(recognizeInvoiceTax(text, 30_000)).toEqual({
      invoiceType: '增值税专用发票',
      taxAmountCents: null,
    })
    const ambiguousObjectOrder = '电子发票（增值税专用发票） 合计 价税合计（大写）（小写） 283.02¥16.98¥250.00¥50.00¥叁佰元整 300.00¥'
    expect(recognizeInvoiceTax(ambiguousObjectOrder, 30_000)).toEqual({
      invoiceType: '增值税专用发票',
      taxAmountCents: null,
    })
  })
})
