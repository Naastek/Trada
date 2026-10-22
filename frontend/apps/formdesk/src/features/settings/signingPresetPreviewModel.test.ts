import { describe, expect, it } from 'vitest'
import type { SigningPresetRecord, UserRecord } from '../../../shared/types'
import { DOCUMENT_DETAIL_LINE_COUNT } from '../../../shared/documentLines'
import {
  BLANK_PREVIEW_FIELD_VALUES,
  createBlankSigningPreviewDraft,
  createEmptySigningPresetForm,
  createSigningPresetPreviewLayers,
  signingPresetOwnerLabel,
  signingPresetToForm,
  updateSigningDefaultLayer,
} from './signingPresetPreviewModel'

const currentUser: UserRecord = {
  id: 'current', username: 'current-user', name: '', role: 'user', phone: '', createdAt: '', updatedAt: '',
}
const preset: SigningPresetRecord = {
  id: 'preset', kind: 'signature', name: '示例签名', imageData: 'data:image/png;base64,fixture', isDefault: false,
}

describe('signing preset preview model', () => {
  it('creates isolated empty forms with kind-specific ownership and geometry', () => {
    const signature = createEmptySigningPresetForm('signature', currentUser)
    const stamp = createEmptySigningPresetForm('stamp', currentUser)
    expect(signature).toMatchObject({ userId: 'current', name: '', imageData: '', isDefault: false, documentSides: ['pickup', 'delivery'] })
    expect(stamp.userId).toBe('')
    expect(createEmptySigningPresetForm().userId).toBe('')
    signature.defaultLayers!.pickup.x = 999
    signature.documentSides!.pop()
    expect(createEmptySigningPresetForm('signature', currentUser)).toMatchObject({
      documentSides: ['pickup', 'delivery'], defaultLayers: { pickup: { x: 636 } },
    })
    expect(stamp.defaultLayers?.pickup.x).toBe(307)
  })

  it('preserves supplied empty sides and text while filling only missing form values', () => {
    const input = { ...preset, name: '名称\r\n第二行', documentSides: [] }
    const form = signingPresetToForm(input)
    expect(form).toMatchObject({ name: '名称\r\n第二行', userId: '', serviceCompanyId: '', documentSides: [] })
    expect(signingPresetToForm(preset).documentSides).toEqual(['pickup', 'delivery'])
    expect(input).toEqual({ ...preset, name: '名称\r\n第二行', documentSides: [] })
  })

  it.each([
    ['', 0], ['NaN', 0], ['Infinity', 0], ['-12', -12], ['12.9', 12], [' 17px\r\n', 17], ['0', 0],
  ])('keeps the existing integer conversion for %j', (value, expected) => {
    const current = createEmptySigningPresetForm('stamp').defaultLayers!
    const before = structuredClone(current)
    const next = updateSigningDefaultLayer(current, 'stamp', 'pickup', 'width', value)
    expect(next.pickup.width).toBe(expected)
    expect(current).toEqual(before)
    expect(next).not.toBe(current)
    expect(next.pickup).not.toBe(current.pickup)
    expect(next.delivery).toBe(current.delivery)
    expect(next.pickup.x).toBe(before.pickup.x)
  })

  it('uses defaults when geometry is absent without changing the other side', () => {
    expect(updateSigningDefaultLayer(undefined, 'signature', 'delivery', 'rotation', '-9')).toMatchObject({
      pickup: { rotation: -3, x: 636 }, delivery: { rotation: -9, x: 577 },
    })
  })

  it('produces fresh empty layers without an image and honors stamp side selection', () => {
    const empty = createEmptySigningPresetForm('stamp')
    expect(createSigningPresetPreviewLayers(empty)).toEqual({ pickup: [], delivery: [] })
    const form = { ...empty, imageData: preset.imageData, name: ' \r\n ', documentSides: ['delivery', 'delivery'] as const }
    const layers = createSigningPresetPreviewLayers({ ...form, documentSides: [...form.documentSides] })
    expect(layers.pickup).toEqual([])
    expect(layers.delivery).toHaveLength(1)
    expect(layers.delivery[0]).toMatchObject({ id: 'signing-default-preview-delivery', kind: 'stamp', name: '图章', imageUrl: preset.imageData })
    expect(createSigningPresetPreviewLayers({ ...empty, imageData: preset.imageData, documentSides: [] })).toEqual({ pickup: [], delivery: [] })
    expect(createSigningPresetPreviewLayers({ ...empty, imageData: preset.imageData, documentSides: undefined }).pickup).toHaveLength(1)
  })

  it('keeps signatures on both previews and preserves geometry and internal line breaks', () => {
    const form = { ...createEmptySigningPresetForm(), name: '  第一行\r\n第二行  ', imageData: preset.imageData, documentSides: [] }
    const before = structuredClone(form)
    const layers = createSigningPresetPreviewLayers(form)
    expect(layers.pickup[0]).toMatchObject({ ...form.defaultLayers!.pickup, name: '第一行\r\n第二行', id: 'signing-default-preview-pickup' })
    expect(layers.delivery[0]).toMatchObject({ ...form.defaultLayers!.delivery, id: 'signing-default-preview-delivery' })
    expect(form).toEqual(before)
  })

  it('keeps blank preview rows distinct, row order and the shared document references intact', () => {
    const layers = createSigningPresetPreviewLayers({ ...createEmptySigningPresetForm(), imageData: preset.imageData })
    const draft = createBlankSigningPreviewDraft(layers)
    const rows = draft.pickupDocument.lineItems!
    expect(rows).toHaveLength(DOCUMENT_DETAIL_LINE_COUNT)
    expect(new Set(rows).size).toBe(DOCUMENT_DETAIL_LINE_COUNT)
    expect(Object.values(rows[0])).toEqual(Array(Object.keys(rows[0]).length).fill('\u200b'))
    expect(draft.deliveryDocument.lineItems).toBe(rows)
    expect(draft.deliveryDocuments?.[0]).toBe(draft.deliveryDocument)
    expect(draft.pickupDocument.signatureLayers).toBe(layers)
    expect(draft.deliveryDocument.signatureLayers).toBe(layers)
    expect(draft.pickupDocument.contractRequired).toBe(true)
    expect(Object.values(BLANK_PREVIEW_FIELD_VALUES).every((value) => value === '')).toBe(true)
    const next = createBlankSigningPreviewDraft(layers)
    expect(next.pickupDocument.lineItems?.[0]).not.toBe(rows[0])
  })

  it('uses the first matching owner and explicit fallbacks without inferring permission', () => {
    const first = { ...currentUser, name: '列表中的名称' }
    expect(signingPresetOwnerLabel({ ...preset, userId: currentUser.id }, [first, { ...first, name: '重复项' }], currentUser)).toBe('列表中的名称')
    expect(signingPresetOwnerLabel({ ...preset, userId: currentUser.id }, [], currentUser)).toBe('current-user')
    expect(signingPresetOwnerLabel({ ...preset, userId: 'missing' }, [], currentUser)).toBe('未知用户')
    expect(signingPresetOwnerLabel(preset, [], currentUser)).toBe('未关联用户')
    expect(signingPresetOwnerLabel({ ...preset, kind: 'stamp', userId: currentUser.id }, [first], currentUser)).toBe('')
  })
})
