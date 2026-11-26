import { createBlankDraftValues, normalizeLineItems, syncDraftFromLineItems } from '../../../shared/draftModel'
import { createEmptySignatureLayers } from '../../../shared/signingLayers'
import type { BootstrapPayload, DraftFormValues, SignatureLayer, SignatureLayerState } from '../../../shared/types'
import { createEmptyRawInputs, type RecognitionMode } from './rawInput'

const DRAFT_SESSION_PREFIX = 'formdesk:draft-session:'

export function createDispatchSessionId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID()
  }
  return `fd-sess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

export function ensureDraftDispatchSessionId(draft: DraftFormValues): DraftFormValues {
  if (draft.dispatchSessionId?.trim()) {
    return draft
  }
  return {
    ...draft,
    dispatchSessionId: createDispatchSessionId(),
  }
}

export interface DraftInputSessionState {
  rawInputs: string[]
  vehicleRawInputs: string[]
  recognitionMode: RecognitionMode
  isMultiLineMode: boolean
}

export interface PersistedDraftSession extends DraftInputSessionState {
  version: 1
  draft: DraftFormValues
  signatureLayers: SignatureLayerState
}

export function createEmptyDraftInputSession(): DraftInputSessionState {
  return {
    rawInputs: createEmptyRawInputs(),
    vehicleRawInputs: createEmptyRawInputs(),
    recognitionMode: 'single',
    isMultiLineMode: false,
  }
}

export function draftSessionStorageKey(userId: string, previewId = ''): string {
  const normalizedUserId = userId.trim() || 'anonymous'
  const normalizedPreviewId = previewId.trim()
  return normalizedPreviewId
    ? `${DRAFT_SESSION_PREFIX}${normalizedUserId}:preview:${normalizedPreviewId}`
    : `${DRAFT_SESSION_PREFIX}${normalizedUserId}`
}

function normalizeRawInputArray(value: unknown): string[] {
  const fallback = createEmptyRawInputs()
  if (!Array.isArray(value)) {
    return fallback
  }

  return fallback.map((_, index) => (typeof value[index] === 'string' ? value[index] : ''))
}

function normalizeSignatureLayerList(value: unknown): SignatureLayer[] {
  if (!Array.isArray(value)) {
    return []
  }

  return value.filter((item): item is SignatureLayer => (
    Boolean(item) &&
    typeof item === 'object' &&
    typeof (item as SignatureLayer).id === 'string' &&
    ((item as SignatureLayer).kind === 'signature' || (item as SignatureLayer).kind === 'stamp')
  ))
}

function normalizeSignatureLayers(value: unknown): SignatureLayerState {
  if (!value || typeof value !== 'object') {
    return createEmptySignatureLayers()
  }

  const candidate = value as Partial<SignatureLayerState>
  return {
    pickup: normalizeSignatureLayerList(candidate.pickup),
    delivery: normalizeSignatureLayerList(candidate.delivery),
  }
}

export function loadDraftSession(
  storageKey: string,
  bootstrap: BootstrapPayload,
): PersistedDraftSession | null {
  if (typeof window === 'undefined') {
    return null
  }

  try {
    const raw = window.sessionStorage.getItem(storageKey)
    if (!raw) {
      return null
    }

    const parsed = JSON.parse(raw) as Partial<PersistedDraftSession> | null
    if (!parsed || parsed.version !== 1 || !parsed.draft || typeof parsed.draft !== 'object') {
      return null
    }

    const blank = createBlankDraftValues(bootstrap)
    const mergedDraft: DraftFormValues = ensureDraftDispatchSessionId({
      ...blank,
      ...parsed.draft,
      lineItems: normalizeLineItems(bootstrap, parsed.draft),
    })

    return {
      version: 1,
      draft: syncDraftFromLineItems(mergedDraft, bootstrap),
      rawInputs: normalizeRawInputArray(parsed.rawInputs),
      vehicleRawInputs: normalizeRawInputArray(parsed.vehicleRawInputs),
      recognitionMode: parsed.recognitionMode === 'multi' ? 'multi' : 'single',
      isMultiLineMode: Boolean(parsed.isMultiLineMode),
      signatureLayers: normalizeSignatureLayers(parsed.signatureLayers),
    }
  } catch {
    return null
  }
}

export function saveDraftSession(
  storageKey: string,
  session: Omit<PersistedDraftSession, 'version'>,
): void {
  if (typeof window === 'undefined') {
    return
  }

  try {
    const payload: PersistedDraftSession = {
      version: 1,
      ...session,
    }
    window.sessionStorage.setItem(storageKey, JSON.stringify(payload))
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}

export function clearDraftSession(storageKey: string): void {
  if (typeof window === 'undefined') {
    return
  }

  try {
    window.sessionStorage.removeItem(storageKey)
  } catch {
    // Ignore storage access failures.
  }
}
