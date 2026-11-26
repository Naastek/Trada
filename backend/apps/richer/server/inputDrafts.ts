import { createHash } from 'node:crypto'

import type { RicherPermissionKey } from './permissions.js'
import { HttpError } from './httpError.js'

export const INPUT_DRAFT_SCHEMA_VERSION = 1
export const MAX_INPUT_DRAFT_FIELDS_BYTES = 128 * 1024
export const MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER = 100
export const MAX_INPUT_DRAFT_ATTACHMENT_BYTES_PER_OWNER = 250 * 1024 * 1024

export const inputDraftFormKinds = [
  'trade_deal',
  'legal_contract',
  'execution_basis',
  'execution',
  'freight',
  'other_cost',
  'settlement',
  'attachment_note',
] as const

export type InputDraftFormKind = (typeof inputDraftFormKinds)[number]
export type InputDraftStatus = 'editing' | 'submitting' | 'completed' | 'archived'
export type InputDraftAttachmentRole = 'main_contract' | 'quotation' | 'addendum' | 'order' | 'supporting' | 'reconciliation_statement'

export type InputDraftAttachment = {
  id: string
  rootAttachmentId: string
  generation: number
  role: InputDraftAttachmentRole
  fileName: string
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  byteSize: number
  sha256?: string
  isCurrent: boolean
  createdAt: string
}

export type StoredInputDraftAttachment = InputDraftAttachment & {
  draftId: string
  ownerAuthUserId: string
  sha256: string
  storageKey: string
  removedAt: string | null
}

export type InputDraft = {
  id: string
  ownerAuthUserId: string
  formKind: InputDraftFormKind
  dealId: string | null
  targetId: string | null
  schemaVersion: number
  version: number
  baseVersion: string | null
  status: InputDraftStatus
  fields: Record<string, unknown>
  attachments: InputDraftAttachment[]
  completedResourceType: string | null
  completedResourceId: string | null
  createdAt: string
  updatedAt: string
}

type FieldRule =
  | { type: 'string'; max: number }
  | { type: 'boolean' }
  | { type: 'stringArray'; maxItems: number; itemMax: number }
  | { type: 'stringMap'; maxItems: number; itemMax: number }
  | { type: 'objectArray'; maxItems: number; fields: Record<string, FieldRule> }

const id = (): FieldRule => ({ type: 'string', max: 120 })
const text = (max = 2_000): FieldRule => ({ type: 'string', max })
const ids = (maxItems = 100): FieldRule => ({ type: 'stringArray', maxItems, itemMax: 120 })
const directCosts: FieldRule = {
  type: 'objectArray', maxItems: 100,
  fields: { label: text(80), amount: text(80) },
}
const contractLines: FieldRule = {
  type: 'objectArray', maxItems: 100,
  fields: {
    id: id(), productId: id(), quantity: text(80), quantityUnit: text(40), unitWeightKg: text(80),
    pricingMode: text(40), unitPrice: text(80), totalAmount: text(80), taxRate: text(80),
    taxBasis: text(40), tradeTerm: text(20), priceBasis: text(40), paymentDays: text(20),
    validFrom: text(20), validTo: text(20), changeReason: text(500),
  },
}
const recognizedFields: FieldRule = {
  type: 'objectArray', maxItems: 100,
  fields: { field: text(120), value: text(2_000), evidence: text(500), confidence: text(40), applied: { type: 'boolean' } },
}
const embeddedMasterData: FieldRule = {
  type: 'objectArray', maxItems: 20,
  fields: {
    kind: text(40), name: text(200), taxId: text(120), customerGroupId: id(),
    contactName: text(120), contactPhone: text(80), shortName: text(120),
    categoryId: id(), specification: text(500), role: text(40),
  },
}

// Set only by the server after resolving Folio; keeping it in the draft makes
// an interrupted workflow retain the exact version it originally selected.
const common = { workflowKind: text(60), notes: text(5_000), primaryAttachmentId: id(), folioReferences: text(120_000) }
const commercial = {
  ownEntityId: id(), partyId: id(), contractPartyId: id(), customerTitleId: id(), currency: text(10),
  quantity: text(80), quantityUnit: text(40), pricingMode: text(40), unitPrice: text(80), totalAmount: text(80),
  taxBasis: text(40), taxRate: text(80), priceBasis: text(40), tradeTerm: text(20), paymentDays: text(20),
  executionStartDate: text(20), executionEndDate: text(20), directCostsText: text(10_000), directCosts,
}

export const inputDraftFieldRules: Record<InputDraftFormKind, Record<string, FieldRule>> = {
  trade_deal: {
    ...common, name: text(200), tradeType: text(60), contractIds: ids(200), productId: id(), businessPortfolioId: id(), customerGroupId: id(), customerPartyId: id(), ownerAuthUserId: id(),
    embeddedMasterData,
  },
  legal_contract: {
    ...common, ...commercial, dealId: id(), name: text(200), contractTitle: text(200), documentNature: text(40), customerGroupId: id(), folioContractId: id(), contractDealMode: text(20), businessPortfolioId: id(), ownerAuthUserId: id(), productIds: ids(50), contractLines, direction: text(20), contractDirection: text(20),
    contractStructure: text(40), contractNumber: text(120), signedDate: text(20), effectiveDate: text(20), expiryDate: text(20),
    commercialTermsMode: text(40), commercialTermsScope: text(40), amendmentType: text(40), revisionDocumentKind: text(40), replacesDocumentId: id(), changeReason: text(500),
    recognitionDocumentType: text(40), recognizedFields, recognitionAppliedFields: ids(100), embeddedMasterData,
  },
  execution_basis: {
    ...common, ...commercial, dealId: id(), contractId: id(), basisNumber: text(120), sourceType: text(40), basisSourceType: text(40),
    purpose: text(40), basisPurpose: text(40), targetBasisId: id(), validFrom: text(20), validTo: text(20),
    priceStartDate: text(20), priceEndDate: text(20), changeReason: text(500), basisSaveMode: text(40), saveAsDraft: { type: 'boolean' },
  },
  execution: {
    ...common, dealId: id(), purchaseContractId: id(), saleContractId: id(), purchaseExecutionBasisId: id(), saleExecutionBasisId: id(),
    executionDate: text(20), quantity: text(80), reference: text(200), executionOrderDirection: text(20),
    recognizedFields, recognitionAppliedFields: ids(100), embeddedMasterData,
  },
  freight: {
    ...common, carrierPartyId: id(), reference: text(120), amount: text(80), borneBy: text(40), executionIds: ids(500), selectedExecutionIds: ids(500), embeddedMasterData,
  },
  other_cost: {
    ...common, dealId: id(), contractId: id(), contractLinkId: id(), otherCostId: id(), costType: text(40), label: text(120), currency: text(10),
    entryType: text(40), costEntryType: text(40), amount: text(80), actualAmount: text(80), occurredOn: text(20),
    periodStart: text(20), periodEnd: text(20), expectedPaymentDate: text(20),
  },
  settlement: {
    ...common, dealId: id(), contractId: id(), settlementContractId: id(), direction: text(20),
    periodStart: text(20), periodEnd: text(20), confirmedAmounts: { type: 'stringMap', maxItems: 500, itemMax: 80 },
  },
  attachment_note: {
    ...common, linkedType: text(40), linkedId: id(), documentKind: text(40), replacesDocumentId: id(), changeReason: text(500),
  },
}

export const inputDraftRequiredPermission: Record<InputDraftFormKind, RicherPermissionKey> = {
  trade_deal: 'deals.manage',
  legal_contract: 'contracts.manage',
  execution_basis: 'contracts.manage',
  execution: 'executions.record',
  freight: 'freight.record',
  other_cost: 'contracts.manage',
  settlement: 'settlements.manage',
  attachment_note: 'documents.upload',
}

function assertRule(value: unknown, rule: FieldRule, path: string) {
  if (rule.type === 'string') {
    if (typeof value !== 'string') throw new HttpError(400, `${path} 必须是字符串`)
    if (value.length > rule.max) throw new HttpError(400, `${path} 过长`)
    return
  }
  if (rule.type === 'boolean') {
    if (typeof value !== 'boolean') throw new HttpError(400, `${path} 必须是布尔值`)
    return
  }
  if (rule.type === 'stringArray') {
    if (!Array.isArray(value) || value.length > rule.maxItems || value.some((item) => typeof item !== 'string' || item.length > rule.itemMax)) {
      throw new HttpError(400, `${path} 必须是受限字符串数组`)
    }
    return
  }
  if (rule.type === 'stringMap') {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, `${path} 必须是对象`)
    const entries = Object.entries(value)
    if (entries.length > rule.maxItems || entries.some(([key, item]) => key.length > 120 || typeof item !== 'string' || item.length > rule.itemMax)) {
      throw new HttpError(400, `${path} 包含无效项目`)
    }
    return
  }
  if (!Array.isArray(value) || value.length > rule.maxItems) throw new HttpError(400, `${path} 必须是受限对象数组`)
  for (const [index, item] of value.entries()) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new HttpError(400, `${path}[${index}] 必须是对象`)
    for (const [key, fieldValue] of Object.entries(item)) {
      const childRule = rule.fields[key]
      if (!childRule) throw new HttpError(400, `${path}[${index}].${key} 不允许保存`)
      assertRule(fieldValue, childRule, `${path}[${index}].${key}`)
    }
  }
}

export function isInputDraftFormKind(value: unknown): value is InputDraftFormKind {
  return typeof value === 'string' && (inputDraftFormKinds as readonly string[]).includes(value)
}

export function validateInputDraftFields(formKind: InputDraftFormKind, value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(400, 'fields 必须是对象')
  const rules = inputDraftFieldRules[formKind]
  for (const [key, fieldValue] of Object.entries(value)) {
    const rule = rules[key]
    if (!rule) throw new HttpError(400, `${formKind}.${key} 不允许保存`)
    assertRule(fieldValue, rule, `fields.${key}`)
  }
  const serialized = JSON.stringify(value)
  if (Buffer.byteLength(serialized, 'utf8') > MAX_INPUT_DRAFT_FIELDS_BYTES) throw new HttpError(413, '草稿字段不能超过 128 KiB')
  return structuredClone(value as Record<string, unknown>)
}

function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, item]) => [key, canonicalJson(item)]))
  }
  return value
}

export function inputDraftFingerprint(value: unknown) {
  return createHash('sha256').update(JSON.stringify(canonicalJson(value))).digest('hex')
}

export function publicInputDraft(draft: InputDraft): Omit<InputDraft, 'ownerAuthUserId'> {
  const safe = structuredClone(draft) as Partial<InputDraft>
  delete safe.ownerAuthUserId
  return safe as Omit<InputDraft, 'ownerAuthUserId'>
}

export function publicInputDraftAttachment(item: StoredInputDraftAttachment): InputDraftAttachment {
  return {
    id: item.id, rootAttachmentId: item.rootAttachmentId, generation: item.generation, role: item.role,
    fileName: item.fileName, mimeType: item.mimeType, byteSize: item.byteSize, sha256: item.sha256, isCurrent: item.isCurrent, createdAt: item.createdAt,
  }
}
