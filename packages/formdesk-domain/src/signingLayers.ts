import type {
  DocumentBootstrapLike,
  DraftFormValues,
  SignatureLayer,
  SignatureLayerState,
  SigningLayerGeometry,
  SigningPresetDefaultLayers,
  SigningPresetRecord,
} from './documentTypes.js'

export type DocumentSide = 'pickup' | 'delivery'

const SERVICE_STAMP_LAYER_PREFIX = 'auto-service-stamp'
const USER_SIGNATURE_LAYER_PREFIX = 'auto-user-signature'

export const DEFAULT_LAYER_GEOMETRY = {
  pickup: {
    stamp: { x: 307, y: -21, width: 252, height: 156, rotation: -6 },
    signature: { x: 636, y: 37, width: 232, height: 84, rotation: -3 },
  },
  delivery: {
    stamp: { x: 257, y: -29, width: 252, height: 156, rotation: -6 },
    signature: { x: 577, y: 27, width: 232, height: 84, rotation: -3 },
  },
} satisfies Record<DocumentSide, Record<SigningPresetRecord['kind'], SigningLayerGeometry>>

export function getSigningPresetDefaultLayers(
  preset: Pick<SigningPresetRecord, 'kind' | 'defaultLayers'>,
): SigningPresetDefaultLayers {
  return {
    pickup: {
      ...DEFAULT_LAYER_GEOMETRY.pickup[preset.kind],
      ...(preset.defaultLayers?.pickup ?? {}),
    },
    delivery: {
      ...DEFAULT_LAYER_GEOMETRY.delivery[preset.kind],
      ...(preset.defaultLayers?.delivery ?? {}),
    },
  }
}

export function createEmptySignatureLayers(): SignatureLayerState {
  return { pickup: [], delivery: [] }
}

export function createSignatureLayerFromPreset(
  preset: SigningPresetRecord,
  side: DocumentSide,
  offsetIndex: number,
  id = `${preset.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
): SignatureLayer {
  const base = getSigningPresetDefaultLayers(preset)[side]

  return {
    id,
    presetId: preset.id,
    kind: preset.kind,
    name: preset.name,
    imageUrl: preset.imageData,
    x: base.x + offsetIndex * 10,
    y: base.y + offsetIndex * 8,
    width: base.width,
    height: base.height,
    rotation: base.rotation,
  }
}

function serviceStampLayerId(side: DocumentSide, presetId: string): string {
  return `${SERVICE_STAMP_LAYER_PREFIX}-${side}-${presetId}`
}

function userSignatureLayerId(side: DocumentSide, userId: string): string {
  return `${USER_SIGNATURE_LAYER_PREFIX}-${side}-${userId}`
}

function isUserSignatureLayer(layer: SignatureLayer): boolean {
  return layer.id.startsWith(`${USER_SIGNATURE_LAYER_PREFIX}-`)
}

function applySideServiceStamp(
  layers: SignatureLayer[],
  preset: SigningPresetRecord | null,
  side: DocumentSide,
  enabled: boolean,
): SignatureLayer[] {
  if (!enabled) {
    return layers.filter((layer) => !layer.id.startsWith(`${SERVICE_STAMP_LAYER_PREFIX}-`))
  }

  const expectedLayerId = preset ? serviceStampLayerId(side, preset.id) : ''
  const expectedPresetId = preset?.id ?? ''
  const preservedLayers = layers.flatMap((layer) => {
    if (layer.kind !== 'stamp') {
      return [layer]
    }

    if (!preset || layer.presetId !== expectedPresetId) {
      return []
    }

    return [{
      ...layer,
      presetId: preset.id,
      kind: 'stamp' as const,
      name: preset.name,
      imageUrl: preset.imageData,
    }]
  })
  const hasExpectedStamp = preservedLayers.some(
    (layer) => layer.kind === 'stamp' && layer.presetId === expectedPresetId,
  )

  if (!preset || hasExpectedStamp) {
    return preservedLayers
  }

  return [
    ...preservedLayers,
    createSignatureLayerFromPreset(preset, side, 0, expectedLayerId),
  ]
}

export function isFormDeskShippingStamp(preset: SigningPresetRecord): boolean {
  if (preset.kind !== 'stamp') return false
  if (!preset.serviceCompanyId?.trim()) return false
  if (preset.stampType) return preset.stampType === 'shipping'
  return !/公章|合同|财务|发票/.test(preset.name)
}

function normalizeServiceCompanyName(value: string | null | undefined): string {
  return (value ?? '')
    .normalize('NFKC')
    .replace(/[（）()]/g, '')
    .replace(/\s+/g, '')
    .trim()
}

function pickServiceCompanyStampPreset(
  presets: SigningPresetRecord[],
  serviceCompanyId: string | undefined,
  serviceCompanies: Array<{ id: string; name: string }> = [],
): SigningPresetRecord | null {
  if (!serviceCompanyId) return null
  const directCandidates = presets.filter(
    (record) =>
      isFormDeskShippingStamp(record) &&
      record.serviceCompanyId === serviceCompanyId,
  )
  if (directCandidates.length > 0) {
    return directCandidates.find((record) => record.isDefault) ?? directCandidates[0] ?? null
  }

  const targetCompany = serviceCompanies.find((company) => company.id === serviceCompanyId)
  const targetName = normalizeServiceCompanyName(targetCompany?.name)
  if (!targetName) return null

  const sameNameCompanyIds = new Set(
    serviceCompanies
      .filter((company) => company.id !== serviceCompanyId && normalizeServiceCompanyName(company.name) === targetName)
      .map((company) => company.id),
  )
  if (sameNameCompanyIds.size === 0) return null

  const fallbackCandidates = presets.filter(
    (record) =>
      isFormDeskShippingStamp(record) &&
      Boolean(record.serviceCompanyId) &&
      sameNameCompanyIds.has(record.serviceCompanyId!),
  )
  return fallbackCandidates.find((record) => record.isDefault) ?? fallbackCandidates[0] ?? null
}

export function applyServiceCompanyStampLayers(
  bootstrap: DocumentBootstrapLike,
  draft: Pick<DraftFormValues, 'serviceCompanyId' | 'pickupServiceCompanyId' | 'deliveryServiceCompanyId' | 'pickupStampEnabled' | 'deliveryStampEnabled'>,
  signatureLayers: SignatureLayerState = createEmptySignatureLayers(),
): SignatureLayerState {
  const serviceCompanies = bootstrap.masterData?.serviceCompanies ?? []
  const pickupPreset = pickServiceCompanyStampPreset(
    bootstrap.signingPresets,
    draft.pickupServiceCompanyId || draft.serviceCompanyId,
    serviceCompanies,
  )
  const deliveryPreset = pickServiceCompanyStampPreset(
    bootstrap.signingPresets,
    draft.deliveryServiceCompanyId || draft.serviceCompanyId,
    serviceCompanies,
  )
  const next: SignatureLayerState = {
    pickup: applySideServiceStamp(signatureLayers.pickup ?? [], pickupPreset, 'pickup', draft.pickupStampEnabled !== false),
    delivery: applySideServiceStamp(signatureLayers.delivery ?? [], deliveryPreset, 'delivery', draft.deliveryStampEnabled !== false),
  }

  if (next.pickup === signatureLayers.pickup && next.delivery === signatureLayers.delivery) {
    return signatureLayers
  }

  return next
}

function applySideUserSignature(
  layers: SignatureLayer[],
  preset: SigningPresetRecord | null,
  side: DocumentSide,
  userId: string,
): SignatureLayer[] {
  const expectedLayerId = side === 'pickup' && preset ? userSignatureLayerId(side, userId) : ''
  const preservedLayers = layers.flatMap((layer) => {
    if (!isUserSignatureLayer(layer)) {
      return [layer]
    }

    if (layer.id !== expectedLayerId || !preset) {
      return []
    }

    return [{
      ...layer,
      presetId: preset.id,
      name: preset.name,
      imageUrl: preset.imageData,
    }]
  })

  if (side !== 'pickup' || !preset || preservedLayers.some((layer) => layer.id === expectedLayerId)) {
    return preservedLayers
  }

  return [
    ...preservedLayers,
    createSignatureLayerFromPreset(preset, side, 0, expectedLayerId),
  ]
}

export function applyUserSignatureLayers(
  bootstrap: DocumentBootstrapLike,
  signatureLayers: SignatureLayerState = createEmptySignatureLayers(),
): SignatureLayerState {
  const signatureImage = bootstrap.currentUser.signatureImage?.trim() ?? ''
  const ownedPresets = bootstrap.signingPresets.filter(
    (record) => record.kind === 'signature' && record.userId === bootstrap.currentUser.id,
  )
  const preset: SigningPresetRecord | null =
    ownedPresets.find((record) => record.isDefault) ??
    ownedPresets[0] ??
    (signatureImage
      ? {
          id: `user-signature-${bootstrap.currentUser.id}`,
          kind: 'signature',
          name: `${bootstrap.currentUser.name || bootstrap.currentUser.username}签名`,
          imageData: signatureImage,
          userId: bootstrap.currentUser.id,
          isDefault: false,
        }
      : null)
  const next: SignatureLayerState = {
    pickup: applySideUserSignature(
      signatureLayers.pickup ?? [],
      preset,
      'pickup',
      bootstrap.currentUser.id,
    ),
    delivery: applySideUserSignature(
      signatureLayers.delivery ?? [],
      preset,
      'delivery',
      bootstrap.currentUser.id,
    ),
  }

  if (next.pickup === signatureLayers.pickup && next.delivery === signatureLayers.delivery) {
    return signatureLayers
  }

  return next
}

export function applyAutomaticSigningLayers(
  bootstrap: DocumentBootstrapLike,
  draft: Pick<DraftFormValues, 'serviceCompanyId' | 'pickupServiceCompanyId' | 'deliveryServiceCompanyId' | 'pickupStampEnabled' | 'deliveryStampEnabled'>,
  signatureLayers: SignatureLayerState = createEmptySignatureLayers(),
): SignatureLayerState {
  return applyUserSignatureLayers(
    bootstrap,
    applyServiceCompanyStampLayers(bootstrap, draft, signatureLayers),
  )
}
