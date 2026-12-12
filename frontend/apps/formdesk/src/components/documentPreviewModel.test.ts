import { describe, expect, it } from 'vitest'
import { createBlankSigningPreviewDraft } from '../../tests/fixtures/blankSigningPreviewDraft'
import {
  cornerLabel, createEmptyResolvedLineItem, deliveryPreviewContext, displayDate, documentSideLabel,
  isPreviewDateValue, isPreviewMissing, missingLabelForPreviewField, slash,
} from '../../../../integrations/logisticsDocumentPreview/documentPreviewModel'

describe('document preview presentation model', () => {
  it('retains placeholders and embedded CRLF without normalizing nonempty text', () => {
    expect(slash(' \r\n ')).toBe('/')
    expect(slash(' A\r\nB ')).toBe('A\r\nB')
    expect(slash('\u200b')).toBe('\u200b')
    expect(displayDate(' 2026-01-02\r\n')).toBe('2026/01/02')
    expect(displayDate('2026-1-2')).toBe('2026-1-2')
    expect(displayDate('')).toBe('/')
  })

  it.each([
    ['', true], [' \r\n ', true], ['2024-02-29', true], ['2026-02-29', false],
    ['2026-04-31', false], ['2026-13-01', false], ['2026-00-01', false], ['2026-01-00', false],
    ['2026-1-02', false], ['2026/01/02', false], [' 2026-01-02\r\n', true], ['0099-01-01', false],
  ])('validates the existing local calendar semantics for %j', (input, expected) => {
    expect(isPreviewDateValue(input)).toBe(expected)
  })

  it('keeps display labels and required/optional state separate from presence', () => {
    expect(missingLabelForPreviewField('originName')).toBe('发货仓库')
    expect(missingLabelForPreviewField('shippingDate')).toBe('提货日期')
    expect(missingLabelForPreviewField('pickupNotes')).toBeNull()
    const missing = ['产品', '产品', '收货仓库']
    const required = ['产品']
    expect(isPreviewMissing('productId', ' /\r\n ', true, missing, required)).toBe('required')
    expect(isPreviewMissing('destinationName', '', true, missing, required)).toBe('optional')
    expect(isPreviewMissing('productId', '0', true, missing, required)).toBe(false)
    expect(isPreviewMissing('productId', '\u200b', true, missing, required)).toBe(false)
    expect(isPreviewMissing('productId', '', false, missing, required)).toBe(false)
    expect(isPreviewMissing('productId', '', true, [], required)).toBe(false)
    expect(isPreviewMissing('pickupNotes', '', true, ['备注'], ['备注'])).toBe(false)
    expect(missing).toEqual(['产品', '产品', '收货仓库'])
  })

  it('creates independent padding rows without inventing product ids or quantities', () => {
    const first = createEmptyResolvedLineItem()
    const next = createEmptyResolvedLineItem()
    expect(first).toMatchObject({ productId: '', productName: '/', productUnit: '/', vehicleNumber: '/', pickupQuantity: '', deliveryQuantity: '', shipmentQuantity: '', batch: '', pickupNotes: '', deliveryNotes: '' })
    expect(next).toEqual(first)
    expect(next).not.toBe(first)
    first.productName = 'changed'
    expect(next.productName).toBe('/')
    expect(first).not.toHaveProperty('sourceLineIndex')
  })

  it('labels multi-delivery previews by input index and first usable destination without sorting', () => {
    const draft = createBlankSigningPreviewDraft({ pickup: [], delivery: [] }).deliveryDocument
    const withDestination = { ...draft, receiverWarehouseName: ' 仓库\r\n一区 ', destinationName: '备用城市' }
    expect(deliveryPreviewContext(withDestination, 2, 3)).toBe('第3份，仓库\r\n一区')
    expect(deliveryPreviewContext(withDestination, 2, 1)).toBe('')
    expect(deliveryPreviewContext({ ...draft, receiverWarehouseName: ' / ', destinationName: ' 城市 ' }, 0, 2)).toBe('第1份，城市')
    expect(deliveryPreviewContext({ ...draft, receiverWarehouseName: '', destinationName: '/' }, 1, 2)).toBe('第2份')
    expect(withDestination.receiverWarehouseName).toBe(' 仓库\r\n一区 ')
  })

  it('retains document-side and corner labels used by keyboard-accessible controls', () => {
    expect([documentSideLabel('pickup'), documentSideLabel('delivery')]).toEqual(['提货单', '送货单'])
    expect((['nw', 'ne', 'sw', 'se'] as const).map(cornerLabel)).toEqual(['左上角', '右上角', '左下角', '右下角'])
  })
})
