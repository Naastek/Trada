import { describe, expect, it } from 'vitest'

import {
  applyAutomaticSigningLayers,
  createEmptySignatureLayers,
  createSignatureLayerFromPreset,
} from './signingLayers'
import type { BootstrapPayload, SigningPresetRecord } from './types'

const signaturePreset: SigningPresetRecord = {
  id: 'preset-signature',
  kind: 'signature',
  name: '默认签名',
  imageData: 'data:image/png;base64,signature',
  isDefault: true,
}

const stampPreset: SigningPresetRecord = {
  id: 'preset-stamp',
  kind: 'stamp',
  name: '默认图章',
  imageData: 'data:image/png;base64,stamp',
  serviceCompanyId: 'service-company-giverny',
  isDefault: true,
}

const bootstrap = {
  currentUser: {
    id: 'user-jessie',
    username: 'jessie',
    role: 'user',
    name: 'Jessie',
    phone: '',
    signatureImage: 'data:image/png;base64,user-signature',
    customerIds: [],
    createdAt: '2026-04-27T00:00:00.000Z',
    updatedAt: '2026-04-27T00:00:00.000Z',
  },
  masterData: {
    customers: [],
    upstreamCompanies: [],
    serviceCompanies: [],
    products: [],
    contracts: [],
    warehouses: [],
  },
  documentDefaults: { operatorName: 'Jessie', operatorPhone: '' },
  signingPresets: [signaturePreset, stampPreset],
} as BootstrapPayload

describe('signing layers', () => {
  it('creates stamp layers at twice the previous default size with a slight angle', () => {
    const pickupStamp = createSignatureLayerFromPreset(stampPreset, 'pickup', 0)
    const deliveryStamp = createSignatureLayerFromPreset(stampPreset, 'delivery', 0)

    expect(pickupStamp).toEqual(expect.objectContaining({
      y: -21,
      width: 252,
      height: 156,
      rotation: -6,
    }))
    expect(deliveryStamp).toEqual(expect.objectContaining({
      y: -29,
      width: 252,
      height: 156,
      rotation: -6,
    }))
  })

  it('uses the same enlarged and angled defaults for automatic account signatures and linked service stamps', () => {
    const manualSignature = createSignatureLayerFromPreset(signaturePreset, 'pickup', 0)
    const automaticLayers = applyAutomaticSigningLayers(
      bootstrap,
      { serviceCompanyId: 'service-company-giverny' },
      createEmptySignatureLayers(),
    )

    expect(manualSignature).toEqual(expect.objectContaining({
      width: 232,
      height: 84,
      rotation: -3,
    }))
    expect(automaticLayers.pickup).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'signature',
          name: 'Jessie签名',
          width: 232,
          height: 84,
          rotation: -3,
        }),
      ]),
    )
    expect(automaticLayers.delivery).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'stamp',
          width: 252,
          height: 156,
          rotation: -6,
        }),
      ]),
    )
  })

  it('uses saved per-document defaults from a signing preset when creating layers', () => {
    const customizedPreset = {
      ...stampPreset,
      defaultLayers: {
        pickup: { x: 111, y: 22, width: 188, height: 99, rotation: 12 },
        delivery: { x: 222, y: 33, width: 199, height: 88, rotation: -9 },
      },
    } as SigningPresetRecord

    expect(createSignatureLayerFromPreset(customizedPreset, 'pickup', 0)).toEqual(
      expect.objectContaining({
        x: 111,
        y: 22,
        width: 188,
        height: 99,
        rotation: 12,
      }),
    )
    expect(createSignatureLayerFromPreset(customizedPreset, 'delivery', 0)).toEqual(
      expect.objectContaining({
        x: 222,
        y: 33,
        width: 199,
        height: 88,
        rotation: -9,
      }),
    )
  })

  it('adds the logged-in account signature automatically', () => {
    const automaticLayers = applyAutomaticSigningLayers(
      bootstrap,
      { serviceCompanyId: '' },
      createEmptySignatureLayers(),
    )

    expect(automaticLayers.pickup).toEqual([
      expect.objectContaining({
        kind: 'signature',
        name: 'Jessie签名',
        imageUrl: 'data:image/png;base64,user-signature',
      }),
    ])
    expect(automaticLayers.delivery).toHaveLength(0)
  })

  it('uses the owner signature preset defaults for automatic account signatures', () => {
    const userSignaturePreset = {
      ...signaturePreset,
      id: 'preset-jessie-signature',
      name: 'Jessie工作签名',
      imageData: 'data:image/png;base64,saved-signature',
      userId: 'user-jessie',
      defaultLayers: {
        pickup: { x: 88, y: 44, width: 188, height: 66, rotation: 11 },
        delivery: { x: 99, y: 55, width: 199, height: 77, rotation: -9 },
      },
    } as SigningPresetRecord
    const automaticLayers = applyAutomaticSigningLayers(
      {
        ...bootstrap,
        signingPresets: [userSignaturePreset],
      },
      { serviceCompanyId: '' },
      createEmptySignatureLayers(),
    )

    expect(automaticLayers.pickup).toEqual([
      expect.objectContaining({
        presetId: 'preset-jessie-signature',
        name: 'Jessie工作签名',
        imageUrl: 'data:image/png;base64,saved-signature',
        x: 88,
        y: 44,
        width: 188,
        height: 66,
        rotation: 11,
      }),
    ])
  })

  it('replaces stamps that do not belong to the selected service company', () => {
    const otherStampPreset = {
      ...stampPreset,
      id: 'preset-stamp-other',
      name: '其他主体业务章',
      serviceCompanyId: 'service-company-other',
    }
    const wrongStampLayer = createSignatureLayerFromPreset(otherStampPreset, 'pickup', 0, 'manual-wrong-stamp')
    const automaticLayers = applyAutomaticSigningLayers(
      { ...bootstrap, signingPresets: [signaturePreset, stampPreset, otherStampPreset] },
      {
        serviceCompanyId: 'service-company-giverny',
        pickupServiceCompanyId: 'service-company-giverny',
        deliveryServiceCompanyId: 'service-company-other',
      },
      { pickup: [wrongStampLayer], delivery: [] },
    )

    expect(automaticLayers.pickup.filter((layer) => layer.kind === 'stamp')).toEqual([
      expect.objectContaining({ presetId: stampPreset.id, name: stampPreset.name }),
    ])
    expect(automaticLayers.delivery.filter((layer) => layer.kind === 'stamp')).toEqual([
      expect.objectContaining({ presetId: otherStampPreset.id, name: otherStampPreset.name }),
    ])
    expect(automaticLayers.pickup).not.toContainEqual(
      expect.objectContaining({ presetId: otherStampPreset.id }),
    )
  })

  it('defaults linked stamps to every document regardless of legacy preset side settings', () => {
    const pickupOnlyStamp = { ...stampPreset, documentSides: ['pickup'] } as SigningPresetRecord
    const automaticLayers = applyAutomaticSigningLayers(
      { ...bootstrap, signingPresets: [signaturePreset, pickupOnlyStamp] },
      { serviceCompanyId: 'service-company-giverny' },
      createEmptySignatureLayers(),
    )

    expect(automaticLayers.pickup).toContainEqual(expect.objectContaining({ kind: 'stamp' }))
    expect(automaticLayers.delivery).toContainEqual(expect.objectContaining({ kind: 'stamp' }))
    expect(applyAutomaticSigningLayers(bootstrap, { serviceCompanyId: 'service-company-giverny' }).delivery)
      .toContainEqual(expect.objectContaining({ kind: 'stamp' }))
  })

  it('lets the current draft disable either automatic stamp without blocking a manual stamp', () => {
    const manualStamp = createSignatureLayerFromPreset(stampPreset, 'pickup', 0, 'manual-stamp')
    const automaticLayers = applyAutomaticSigningLayers(
      bootstrap,
      {
        serviceCompanyId: 'service-company-giverny',
        pickupStampEnabled: false,
        deliveryStampEnabled: true,
      },
      { pickup: [manualStamp], delivery: [] },
    )

    expect(automaticLayers.pickup.filter((layer) => layer.kind === 'stamp')).toEqual([manualStamp])
    expect(automaticLayers.delivery).toContainEqual(expect.objectContaining({ kind: 'stamp' }))
  })
})
