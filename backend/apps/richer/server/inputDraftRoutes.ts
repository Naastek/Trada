import type { ProfileRepository } from './profileRepository.js'
import express from 'express'
import type { PoolClient } from 'pg'

import type {
  ContractEvidenceDocumentInput,
  CreateLegalContractInput,
  ExecutionBasisInput,
  RicherBusinessRepository,
} from './businessRepositoryTypes.js'
import { requireRicherActor, type RicherAuthenticatedRequest } from './auth.js'
import { CONTRACT_DOCUMENT_NATURES, TRADE_TERMS, tradeTermToPriceBasis, type FolioReferenceSnapshot, type RicherActor, type RicherDocument } from './domain.js'
import type { DocumentStorage } from './documentStorage.js'
import { HttpError } from './httpError.js'
import type { InputDraftRepository } from './inputDraftRepository.js'
import {
  INPUT_DRAFT_SCHEMA_VERSION,
  inputDraftFingerprint,
  inputDraftRequiredPermission,
  isInputDraftFormKind,
  publicInputDraft,
  publicInputDraftAttachment,
  type InputDraft,
  type InputDraftFormKind,
  type StoredInputDraftAttachment,
  validateInputDraftFields,
} from './inputDrafts.js'
import { hasRicherPermission } from './permissions.js'
import { dateString, decimalString, enumValue, integerValue, objectValue, stringArray, stringValue } from './validation.js'
import { FolioReferenceResolver, mergeFolioReferenceSnapshots, type FolioSourceRequest } from './folioReferenceResolver.js'

const attachmentRoles = ['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'] as const
const mimeTypes = ['application/pdf', 'image/png', 'image/jpeg'] as const
export const inputDraftSubmitActions = [
  'create_trade_deal', 'update_trade_deal',
  'create_legal_contract', 'update_legal_contract', 'revise_legal_contract',
  'create_execution_basis', 'update_execution_basis',
  'create_execution', 'create_freight',
  'create_other_cost', 'reconcile_other_cost',
  'create_settlement', 'confirm_settlement',
  'attach_documents',
] as const
export type InputDraftSubmitAction = (typeof inputDraftSubmitActions)[number]
type AttachmentBinding = { attachmentId: string; usage: 'primary_evidence' | 'formal_document' }

const actionsByKind: Record<InputDraftFormKind, readonly InputDraftSubmitAction[]> = {
  trade_deal: ['create_trade_deal', 'update_trade_deal'],
  legal_contract: ['create_legal_contract', 'update_legal_contract', 'revise_legal_contract'],
  execution_basis: ['create_execution_basis', 'update_execution_basis'],
  execution: ['create_execution'],
  freight: ['create_freight'],
  other_cost: ['create_other_cost', 'reconcile_other_cost'],
  settlement: ['create_settlement', 'confirm_settlement'],
  attachment_note: ['attach_documents'],
}

export type DraftRecognitionFileLoader = (
  actor: RicherActor,
  input: { draftId: string; attachmentId: string; dealId?: string },
) => Promise<{ fileName: string; mimeType: StoredInputDraftAttachment['mimeType']; base64: string }>

function requestInt(value: unknown, field: string, min = 1, max = Number.MAX_SAFE_INTEGER) {
  return integerValue(value, field, min, max)
}

function nullableId(value: unknown, field: string) {
  return stringValue(value, field, { required: false, max: 120 }) ?? null
}

function requireDraftPermission(actor: RicherActor, formKind: InputDraftFormKind) {
  const permission = inputDraftRequiredPermission[formKind]
  if (!hasRicherPermission(actor, permission)) throw new HttpError(403, '没有恢复或保存此类 Richer 草稿的权限')
}

async function assertDraftContext(repository: RicherBusinessRepository, actor: RicherActor, draft: Pick<InputDraft, 'formKind' | 'dealId' | 'targetId' | 'fields'>) {
  requireDraftPermission(actor, draft.formKind)
  const deal = draft.dealId ? await repository.getDeal(draft.dealId, actor) : null
  if (draft.dealId && !deal) throw new HttpError(404, '草稿关联业务不存在或无权访问')
  if (draft.formKind === 'execution' && (draft.fields.purchaseContractId || draft.fields.saleContractId)) {
    if (!deal) throw new HttpError(400, '关联合同的订单草稿必须选择业务')
    const contracts = await repository.listLegalContracts(actor, deal.id)
    for (const direction of ['purchase', 'sale'] as const) {
      const contractId = draft.fields[direction === 'purchase' ? 'purchaseContractId' : 'saleContractId']
      if (contractId && !contracts.some(contract => contract.id === contractId && contract.direction === direction)) {
        throw new HttpError(404, '草稿关联合同不存在或不属于关联业务')
      }
    }
  }
  if (draft.formKind === 'freight') {
    const executionIds = [draft.fields.executionIds, draft.fields.selectedExecutionIds]
      .flatMap(value => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && Boolean(item)) : [])
    if (executionIds.length) {
      const visible = new Map((await repository.listExecutions(actor)).map(execution => [execution.id, execution]))
      if (executionIds.some(executionId => !visible.has(executionId))) throw new HttpError(404, '运费草稿包含不存在或无权访问的订单')
      if (draft.dealId && executionIds.some(executionId => visible.get(executionId)?.dealId !== draft.dealId)) throw new HttpError(400, '运费草稿订单不属于关联业务')
    }
  }
  if (draft.formKind === 'attachment_note') {
    const linkedType = draft.fields.linkedType
    const linkedId = draft.fields.linkedId
    if (draft.targetId && linkedId !== draft.targetId) throw new HttpError(400, '附件说明草稿目标不一致')
    if (typeof linkedType === 'string' && linkedType && typeof linkedId === 'string' && linkedId) {
      await repository.assertDocumentTarget(enumValue(linkedType, 'fields.linkedType', ['party', 'trade_deal', 'execution', 'settlement_period', 'legal_contract'] as const), linkedId, actor)
    } else if (draft.targetId) {
      throw new HttpError(400, '附件说明草稿缺少有效目标')
    }
    return
  }
  if (!draft.targetId) return
  if (draft.formKind === 'legal_contract') {
    if (!(await repository.listLegalContracts(actor, draft.dealId ?? undefined)).some(item => item.id === draft.targetId)) throw new HttpError(404, '草稿目标合同不存在或无权访问')
    return
  }
  if (!draft.dealId) throw new HttpError(400, '已有对象草稿必须关联业务')
  if (draft.formKind === 'trade_deal') {
    if (draft.targetId !== draft.dealId) throw new HttpError(400, '业务草稿对象与关联业务不一致')
    return
  }
  if (draft.formKind === 'execution_basis') {
    const contracts = await repository.listLegalContracts(actor, draft.dealId!)
    if (!contracts.some(contract => contract.executionBases?.some(item => item.id === draft.targetId))) throw new HttpError(404, '草稿目标执行依据不存在或无权访问')
    return
  }
  if (draft.formKind === 'execution') {
    if (!(await repository.listExecutions(actor, draft.dealId!)).some(item => item.id === draft.targetId)) throw new HttpError(404, '草稿目标订单不存在或无权访问')
    return
  }
  if (draft.formKind === 'freight') {
    const dealExecutions = new Set((await repository.listExecutions(actor, draft.dealId!)).map(item => item.id))
    if (!(await repository.listFreight(actor)).some(item => item.id === draft.targetId && item.allocations.some(allocation => dealExecutions.has(allocation.executionId)))) throw new HttpError(404, '草稿目标运费不存在或无权访问')
    return
  }
  if (draft.formKind === 'other_cost') {
    if (!(await repository.listOtherCosts(actor, { dealId: draft.dealId! })).some(item => item.id === draft.targetId)) throw new HttpError(404, '草稿目标成本不存在或无权访问')
    return
  }
  if (draft.formKind === 'settlement') {
    if (!(await repository.listSettlementPeriods(actor)).some(item => item.id === draft.targetId && item.dealId === draft.dealId)) throw new HttpError(404, '草稿目标对账不存在或无权访问')
    return
  }
}

export function createDraftRecognitionFileLoader(options: {
  repository: InputDraftRepository
  businessRepository: RicherBusinessRepository
  documentStorage: DocumentStorage
}): DraftRecognitionFileLoader {
  return async (actor, input) => {
    const draft = await options.repository.get(input.draftId, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    if (draft.status !== 'editing') throw new HttpError(409, '草稿当前不可识别附件')
    if (input.dealId && draft.dealId && draft.dealId !== input.dealId) throw new HttpError(409, '草稿关联业务与识别业务不一致')
    const attachment = await options.repository.getAttachment(draft.id, input.attachmentId, actor.authUserId)
    if (!attachment) throw new HttpError(404, '草稿附件不存在或无权访问')
    const file = await options.documentStorage.read(attachment.storageKey)
    return { fileName: attachment.fileName, mimeType: attachment.mimeType, base64: file.toString('base64') }
  }
}

function draftInput(body: Record<string, unknown>) {
  if (!isInputDraftFormKind(body.formKind)) throw new HttpError(400, 'formKind 无效')
  const schemaVersion = body.schemaVersion === undefined ? INPUT_DRAFT_SCHEMA_VERSION : requestInt(body.schemaVersion, 'schemaVersion')
  if (schemaVersion !== INPUT_DRAFT_SCHEMA_VERSION) throw new HttpError(409, '草稿 schemaVersion 不受支持')
  return {
    formKind: body.formKind,
    dealId: nullableId(body.dealId, 'dealId'),
    targetId: nullableId(body.targetId, 'targetId'),
    schemaVersion,
    baseVersion: stringValue(body.baseVersion, 'baseVersion', { required: false, max: 200 }) ?? null,
    fields: (() => { const fields = validateInputDraftFields(body.formKind, body.fields ?? {}); delete fields.folioReferences; return fields })(),
    idempotencyKey: stringValue(body.idempotencyKey, 'idempotencyKey', { max: 200 })!,
  }
}

function updateInput(formKind: InputDraftFormKind, body: Record<string, unknown>) {
  return {
    dealId: nullableId(body.dealId, 'dealId'),
    targetId: nullableId(body.targetId, 'targetId'),
    baseVersion: stringValue(body.baseVersion, 'baseVersion', { required: false, max: 200 }) ?? null,
    fields: (() => { const fields = validateInputDraftFields(formKind, body.fields ?? {}); delete fields.folioReferences; return fields })(),
    expectedVersion: requestInt(body.expectedVersion, 'expectedVersion'),
    idempotencyKey: stringValue(body.idempotencyKey, 'idempotencyKey', { max: 200 })!,
  }
}

function storedFolioReferences(fields: Record<string, unknown>) {
  const value = fields.folioReferences
  if (typeof value !== 'string' || !value) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    return Array.isArray(parsed) ? parsed as FolioReferenceSnapshot[] : undefined
  } catch { throw new HttpError(409, '草稿中的 Folio 版本证据损坏，请重新选择共同资料') }
}

async function draftFolioSources(repository: RicherBusinessRepository, actor: RicherActor, formKind: InputDraftFormKind, fields: Record<string, unknown>): Promise<FolioSourceRequest[]> {
  const id = (key: string) => typeof fields[key] === 'string' && fields[key] ? fields[key] as string : undefined
  if (formKind === 'trade_deal') {
    const productId = id('productId')
    const portfolioId = id('businessPortfolioId')
    let customerGroupId = id('customerGroupId')
    if (!customerGroupId && portfolioId) {
      const portfolio = (await repository.listBusinessPortfolios(actor)).find(row => row.id === portfolioId)
      if (!portfolio) throw new HttpError(409, '草稿选择的业务组已不存在')
      customerGroupId = portfolio.customerGroupId
    }
    return [
      ...(productId ? [{ sourceTable: 'products' as const, sourceRecordId: productId }] : []),
      ...(customerGroupId ? [{ sourceTable: 'customer_groups' as const, sourceRecordId: customerGroupId }] : []),
      ...(id('customerPartyId') ? [{ sourceTable: 'parties' as const, sourceRecordId: id('customerPartyId')! }] : []),
    ]
  }
  if (formKind === 'legal_contract') {
    const productIds = Array.isArray(fields.productIds) ? fields.productIds.filter((value): value is string => typeof value === 'string' && Boolean(value)) : []
    const portfolioId = fields.contractDealMode === 'new' ? id('businessPortfolioId') : undefined
    const portfolio = portfolioId ? (await repository.listBusinessPortfolios(actor)).find(row => row.id === portfolioId) : undefined
    if (portfolioId && !portfolio) throw new HttpError(409, '草稿选择的业务组已不存在')
    return [
      ...(portfolio ? [{ sourceTable: 'customer_groups' as const, sourceRecordId: portfolio.customerGroupId }] : []),
      ...(id('ownEntityId') ? [{ sourceTable: 'own_entities' as const, sourceRecordId: id('ownEntityId')! }] : []),
      ...(id('partyId') ?? id('contractPartyId') ? [{ sourceTable: 'parties' as const, sourceRecordId: (id('partyId') ?? id('contractPartyId'))! }] : []),
      ...productIds.map(sourceRecordId => ({ sourceTable: 'products' as const, sourceRecordId })),
    ]
  }
  if (formKind === 'freight' && id('carrierPartyId')) return [{ sourceTable: 'parties', sourceRecordId: id('carrierPartyId')! }]
  return []
}

async function freezeDraftFolioReferences(resolver: FolioReferenceResolver | undefined, repository: RicherBusinessRepository, actor: RicherActor, formKind: InputDraftFormKind, fields: Record<string, unknown>, previous?: Record<string, unknown>) {
  const prior = previous ? storedFolioReferences(previous) : undefined
  const sources = await draftFolioSources(repository, actor, formKind, fields)
  if (!sources.length || !resolver) return prior
  const sourceKey = (items: FolioSourceRequest[]) => items.map(item => `${item.sourceTable}:${item.sourceRecordId}`).sort().join('|')
  const priorKey = prior?.map(item => `${item.sourceTable}:${item.sourceRecordId}`).sort().join('|')
  if (prior && priorKey === sourceKey(sources)) return prior
  if (previous && !prior) {
    const previousSources = await draftFolioSources(repository, actor, formKind, previous)
    if (sourceKey(previousSources) === sourceKey(sources)) return undefined
  }
  return mergeFolioReferenceSnapshots(resolver, prior, sources, prior ? 'reselect' : 'initial', previous ? await draftFolioSources(repository, actor, formKind, previous) : [])
}

function attachmentBindings(value: unknown): AttachmentBinding[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) throw new HttpError(400, 'attachmentBindings 无效')
  const bindings = value.map((item, index) => {
    const body = objectValue(item, `attachmentBindings[${index}]`)
    return {
      attachmentId: stringValue(body.attachmentId, `attachmentBindings[${index}].attachmentId`, { max: 120 })!,
      usage: enumValue(body.usage, `attachmentBindings[${index}].usage`, ['primary_evidence', 'formal_document'] as const),
    }
  })
  if (new Set(bindings.map(item => item.attachmentId)).size !== bindings.length) throw new HttpError(400, 'attachmentBindings 不能重复引用附件')
  return bindings
}

function selectedAttachments(all: StoredInputDraftAttachment[], bindings: AttachmentBinding[]) {
  const byId = new Map(all.map(item => [item.id, item]))
  return bindings.map(binding => {
    const attachment = byId.get(binding.attachmentId)
    if (!attachment) throw new HttpError(409, '提交引用的附件版本已变化，请重新加载')
    return { ...binding, attachment }
  })
}

function evidenceDocument(attachment: StoredInputDraftAttachment): ContractEvidenceDocumentInput {
  const documentKind = attachment.role === 'reconciliation_statement' ? 'supporting' : attachment.role
  return { fileName: attachment.fileName, mimeType: attachment.mimeType, byteSize: attachment.byteSize, sha256: attachment.sha256, storageKey: attachment.storageKey, documentKind }
}

function revisionDocument(attachment: StoredInputDraftAttachment) {
  if (!['main_contract', 'quotation', 'addendum'].includes(attachment.role)) throw new HttpError(400, '合同修订主凭证类型无效')
  return { ...evidenceDocument(attachment), documentKind: attachment.role as 'main_contract' | 'quotation' | 'addendum' }
}

function fieldBody(draft: InputDraft) { return draft.fields }
function optionalDate(body: Record<string, unknown>, key: string) { return body[key] === undefined || body[key] === '' ? undefined : dateString(body[key], key) }
function optionalText(body: Record<string, unknown>, key: string, max = 200) { return stringValue(body[key], key, { required: false, max }) }
function optionalDecimal(body: Record<string, unknown>, key: string, scale: number, options: { positive?: boolean; nonNegative?: boolean } = {}) {
  return body[key] === undefined || body[key] === '' ? undefined : decimalString(body[key], key, scale, options)
}
function optionalInteger(body: Record<string, unknown>, key: string, min: number, max: number) {
  if (body[key] === undefined || body[key] === '') return undefined
  const numeric = typeof body[key] === 'string' && /^\d+$/.test(body[key]) ? Number(body[key]) : body[key]
  return integerValue(numeric, key, min, max)
}
function optionalStringArray(body: Record<string, unknown>, key: string) {
  return body[key] === undefined ? undefined : stringArray(body[key], key)
}
type ContractCommercialFields = Partial<Pick<CreateLegalContractInput,
  'ownEntityId' | 'partyId' | 'customerTitleId' | 'currency' | 'quantity' | 'quantityUnit' | 'pricingMode' |
  'unitPrice' | 'totalAmount' | 'taxBasis' | 'taxRate' | 'priceBasis' | 'tradeTerm' | 'paymentDays' | 'executionStartDate' | 'executionEndDate'
>>

function parseDraftContractLines(body: Record<string, unknown>) {
  if (!Array.isArray(body.contractLines)) return undefined
  const rows = body.contractLines
    .filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item))
    .filter((row) => typeof row.productId === 'string' && row.productId.trim().length > 0)
  if (rows.length === 0) return undefined
  const perProduct = body.commercialTermsScope === 'per_product'
  return rows.map((row, idx) => {
    const tradeTerm = perProduct && row.tradeTerm !== undefined && row.tradeTerm !== null && row.tradeTerm !== ''
      ? enumValue(row.tradeTerm, `contractLines[${idx}].tradeTerm`, TRADE_TERMS)
      : null
    const explicitPriceBasis = perProduct && row.priceBasis !== undefined && row.priceBasis !== null && row.priceBasis !== ''
      ? enumValue(row.priceBasis, `contractLines[${idx}].priceBasis`, ['delivered', 'ex_works'] as const)
      : null
    const priceBasis = explicitPriceBasis ?? (tradeTerm ? tradeTermToPriceBasis(tradeTerm) : null)
    return {
      id: optionalText(row, 'id', 120),
      productId: stringValue(row.productId, `contractLines[${idx}].productId`, { max: 120 })!,
      quantity: optionalDecimal(row, 'quantity', 3, { positive: true }) ?? null,
      quantityUnit: optionalText(row, 'quantityUnit', 40) ?? null,
      unitWeightKg: optionalDecimal(row, 'unitWeightKg', 4, { positive: true }) ?? null,
      pricingMode: row.pricingMode === undefined || row.pricingMode === '' ? 'unit_price' as const : enumValue(row.pricingMode, `contractLines[${idx}].pricingMode`, ['unit_price', 'total_amount'] as const),
      unitPrice: optionalDecimal(row, 'unitPrice', 6, { nonNegative: true }) ?? null,
      totalAmount: optionalDecimal(row, 'totalAmount', 2, { nonNegative: true }) ?? null,
      taxRate: optionalDecimal(row, 'taxRate', 2, { nonNegative: true }) ?? null,
      taxBasis: perProduct && row.taxBasis !== undefined && row.taxBasis !== null && row.taxBasis !== ''
        ? enumValue(row.taxBasis, `contractLines[${idx}].taxBasis`, ['tax_inclusive', 'tax_exclusive'] as const)
        : null,
      tradeTerm,
      priceBasis,
      paymentDays: perProduct ? (optionalInteger(row, 'paymentDays', 0, 3650) ?? null) : null,
      validFrom: optionalDate(row, 'validFrom') ?? null,
      validTo: optionalDate(row, 'validTo') ?? null,
      changeReason: optionalText(row, 'changeReason', 500) ?? '',
    }
  })
}

function commonLineValue<T>(values: Array<T | null | undefined>): T | undefined {
  if (!values.length) return undefined
  const first = values[0]
  if (first === null || first === undefined) return undefined
  return values.every(value => value === first) ? first : undefined
}

function contractCommercial(body: Record<string, unknown>, requiredFields = true): ContractCommercialFields {
  const missing = (value: unknown) => value === undefined || value === null || value === ''
  const partyId = body.partyId ?? body.contractPartyId
  const pricingMode = missing(body.pricingMode) ? 'unit_price' : enumValue(body.pricingMode, 'pricingMode', ['unit_price', 'total_amount'] as const)
  const commercialFieldNames = ['currency', 'quantity', 'quantityUnit', 'taxBasis', 'taxRate', 'priceBasis', 'paymentDays', 'executionStartDate', 'executionEndDate'] as const
  const executionStartInput = !missing(body.executionStartDate) ? body.executionStartDate : body.effectiveDate
  const executionEndInput = !missing(body.executionEndDate) ? body.executionEndDate : body.expiryDate
  const commercialFieldValues: Record<typeof commercialFieldNames[number], unknown> = {
    currency: body.currency,
    quantity: body.quantity,
    quantityUnit: body.quantityUnit,
    taxBasis: body.taxBasis,
    taxRate: body.taxRate,
    priceBasis: body.priceBasis,
    paymentDays: body.paymentDays,
    executionStartDate: executionStartInput,
    executionEndDate: executionEndInput,
  }
  const hasCommercialTerms = commercialFieldNames.some(field => !missing(commercialFieldValues[field]))
  const hasLines = Array.isArray(body.contractLines) && body.contractLines.some(item => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).productId === 'string' && ((item as Record<string, unknown>).productId as string).trim().length > 0)
  if (requiredFields && hasCommercialTerms && !hasLines && body.contractStructure === 'complete') {
    const missingField = commercialFieldNames.find(field => missing(commercialFieldValues[field]))
    if (missingField) throw new HttpError(400, `${missingField} 不能为空`)
    if (pricingMode === 'unit_price' && missing(body.unitPrice)) throw new HttpError(400, 'unitPrice 不能为空')
    if (pricingMode === 'total_amount' && missing(body.totalAmount)) throw new HttpError(400, 'totalAmount 不能为空')
  }
  const result: ContractCommercialFields = {}
  if (requiredFields || !missing(body.ownEntityId)) result.ownEntityId = stringValue(body.ownEntityId, 'ownEntityId', { max: 120 })!
  if (requiredFields || !missing(partyId)) result.partyId = stringValue(partyId, 'partyId', { max: 120 })!
  if (!missing(body.customerTitleId)) result.customerTitleId = stringValue(body.customerTitleId, 'customerTitleId', { max: 120 })!
  if (!missing(body.currency)) result.currency = enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const)
  if (!missing(body.quantity)) result.quantity = decimalString(body.quantity, 'quantity', 3, { positive: true })
  if (!missing(body.quantityUnit)) result.quantityUnit = stringValue(body.quantityUnit, 'quantityUnit', { max: 40 })!
  if (hasCommercialTerms || !missing(body.pricingMode)) result.pricingMode = pricingMode
  if (!missing(body.unitPrice)) result.unitPrice = decimalString(body.unitPrice, 'unitPrice', 6, { nonNegative: true })
  if (!missing(body.totalAmount)) result.totalAmount = decimalString(body.totalAmount, 'totalAmount', 2, { nonNegative: true })
  if (body.commercialTermsScope === 'per_product') {
    const parsedLines = parseDraftContractLines(body)
    if (parsedLines?.length) {
      const commonTaxBasis = commonLineValue(parsedLines.map(line => line.taxBasis))
      const commonTradeTerm = commonLineValue(parsedLines.map(line => line.tradeTerm))
      const commonPriceBasis = commonLineValue(parsedLines.map(line => line.priceBasis))
      const commonPaymentDays = commonLineValue(parsedLines.map(line => line.paymentDays))
      if (commonTaxBasis !== undefined) result.taxBasis = commonTaxBasis
      if (commonTradeTerm !== undefined) result.tradeTerm = commonTradeTerm
      if (commonPriceBasis !== undefined) result.priceBasis = commonPriceBasis
      if (commonPaymentDays !== undefined) result.paymentDays = commonPaymentDays
    }
  } else {
    if (!missing(body.taxBasis)) result.taxBasis = enumValue(body.taxBasis, 'taxBasis', ['tax_inclusive', 'tax_exclusive'] as const)
    if (!missing(body.tradeTerm)) {
      const term = enumValue(body.tradeTerm, 'tradeTerm', TRADE_TERMS)
      result.tradeTerm = term
      if (missing(body.priceBasis)) result.priceBasis = tradeTermToPriceBasis(term)
    }
    if (!missing(body.priceBasis)) result.priceBasis = enumValue(body.priceBasis, 'priceBasis', ['delivered', 'ex_works'] as const)
    if (!missing(body.paymentDays)) result.paymentDays = optionalInteger(body, 'paymentDays', 0, 3650)
  }
  if (!missing(body.taxRate)) result.taxRate = decimalString(body.taxRate, 'taxRate', 2, { nonNegative: true })
  if (!missing(executionStartInput)) result.executionStartDate = dateString(executionStartInput, 'executionStartDate')
  if (!missing(executionEndInput)) result.executionEndDate = dateString(executionEndInput, 'executionEndDate')
  return result
}

function requiredContractCommercial(body: Record<string, unknown>) {
  const hasLines = Array.isArray(body.contractLines) && body.contractLines.some(item => item && typeof item === 'object' && !Array.isArray(item) && typeof (item as Record<string, unknown>).productId === 'string' && ((item as Record<string, unknown>).productId as string).trim().length > 0)
  if (body.contractStructure === 'framework' && !hasLines) {
    return {
      ownEntityId: stringValue(body.ownEntityId, 'ownEntityId', { max: 120 })!,
      partyId: stringValue(body.partyId ?? body.contractPartyId, 'partyId', { max: 120 })!,
      ...(body.customerTitleId ? { customerTitleId: stringValue(body.customerTitleId, 'customerTitleId', { max: 120 })! } : {}),
    }
  }
  return contractCommercial(body, true) as ContractCommercialFields & Pick<CreateLegalContractInput, 'ownEntityId' | 'partyId'>
}

function revisionContractCommercial(body: Record<string, unknown>) {
  return body.contractStructure === 'framework' ? {} : contractCommercial(body, false)
}

function executionBasisInput(body: Record<string, unknown>): ExecutionBasisInput {
  return {
    basisNumber: stringValue(body.basisNumber, 'basisNumber', { max: 120 })!,
    sourceType: enumValue(body.sourceType ?? body.basisSourceType, 'sourceType', ['contract', 'quotation', 'addendum', 'confirmed_order'] as const),
    purpose: body.purpose === undefined && body.basisPurpose === undefined ? undefined : enumValue(body.purpose ?? body.basisPurpose, 'purpose', ['independent', 'price_change'] as const),
    targetBasisId: optionalText(body, 'targetBasisId', 120),
    quantity: optionalDecimal(body, 'quantity', 3, { positive: true }),
    quantityUnit: optionalText(body, 'quantityUnit', 40),
    validFrom: optionalDate(body, 'validFrom'), validTo: optionalDate(body, 'validTo'),
    currency: body.currency === undefined || body.currency === '' ? undefined : enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    pricingMode: body.pricingMode === undefined || body.pricingMode === '' ? undefined : enumValue(body.pricingMode, 'pricingMode', ['unit_price', 'total_amount'] as const),
    unitPrice: optionalDecimal(body, 'unitPrice', 6, { nonNegative: true }), totalAmount: optionalDecimal(body, 'totalAmount', 2, { nonNegative: true }),
    taxBasis: body.taxBasis === undefined || body.taxBasis === '' ? undefined : enumValue(body.taxBasis, 'taxBasis', ['tax_inclusive', 'tax_exclusive'] as const),
    taxRate: optionalDecimal(body, 'taxRate', 2, { nonNegative: true }),
    priceBasis: body.priceBasis === undefined || body.priceBasis === '' ? undefined : enumValue(body.priceBasis, 'priceBasis', ['delivered', 'ex_works'] as const),
    paymentDays: optionalInteger(body, 'paymentDays', 0, 3650),
    priceStartDate: optionalDate(body, 'priceStartDate'), priceEndDate: optionalDate(body, 'priceEndDate'),
    changeReason: optionalText(body, 'changeReason', 500),
    saveAsDraft: body.saveAsDraft === undefined ? body.basisSaveMode === 'draft' : body.saveAsDraft === true,
  }
}

async function addFormalDocuments(
  repository: RicherBusinessRepository,
  actor: RicherActor,
  selected: ReturnType<typeof selectedAttachments>,
  target: { linkedType: RicherDocument['linkedType']; linkedId: string } | null,
  replacement?: { replacesDocumentId?: string; changeReason?: string; documentKind?: RicherDocument['documentKind'] },
) {
  const formal = selected.filter(item => item.usage === 'formal_document')
  if (formal.length && !target) throw new HttpError(400, '当前提交动作不支持普通附件关联')
  if (replacement?.replacesDocumentId && formal.length !== 1) throw new HttpError(400, '替换正式资料时必须且只能选择一份附件')
  for (const { attachment } of formal) {
    await repository.insertDocument({
      fileName: attachment.fileName, mimeType: attachment.mimeType, byteSize: attachment.byteSize, sha256: attachment.sha256,
      storageKey: attachment.storageKey, linkedType: target!.linkedType, linkedId: target!.linkedId,
      ownerAuthUserId: actor.authUserId, documentKind: replacement?.documentKind ?? attachment.role,
      replacesDocumentId: replacement?.replacesDocumentId, changeReason: replacement?.changeReason,
    }, actor)
  }
}

async function assertSubmissionBaseVersion(action: InputDraftSubmitAction, draft: InputDraft, repository: RicherBusinessRepository, actor: RicherActor) {
  if (!['update_trade_deal', 'update_legal_contract', 'revise_legal_contract', 'update_execution_basis', 'reconcile_other_cost', 'confirm_settlement'].includes(action)) return
  if (!draft.targetId || !draft.baseVersion) throw new HttpError(409, '编辑已有记录的草稿缺少基础版本，请重新打开表单')
  let currentUpdatedAt: string | undefined
  if (draft.formKind === 'trade_deal') currentUpdatedAt = (await repository.getDeal(draft.targetId, actor))?.updatedAt
  else if (draft.formKind === 'legal_contract') currentUpdatedAt = (await repository.listLegalContracts(actor, draft.dealId ?? undefined)).find(item => item.id === draft.targetId)?.updatedAt
  else if (draft.formKind === 'execution_basis') currentUpdatedAt = (await repository.listLegalContracts(actor, draft.dealId ?? undefined)).flatMap(item => item.executionBases ?? []).find(item => item.id === draft.targetId)?.updatedAt
  else if (draft.formKind === 'other_cost') currentUpdatedAt = (await repository.listOtherCosts(actor, draft.dealId ? { dealId: draft.dealId } : undefined)).find(item => item.id === draft.targetId)?.updatedAt
  else if (draft.formKind === 'settlement') currentUpdatedAt = (await repository.listSettlementPeriods(actor)).find(item => item.id === draft.targetId)?.updatedAt
  if (!currentUpdatedAt) throw new HttpError(404, '草稿基础记录不存在或无权访问')
  if (currentUpdatedAt !== draft.baseVersion) throw new HttpError(409, '草稿基础记录已变化，请比较后重新提交')
}

async function executeSubmit(
  action: InputDraftSubmitAction,
  draft: InputDraft,
  attachments: StoredInputDraftAttachment[],
  bindings: AttachmentBinding[],
  repository: RicherBusinessRepository,
  actor: RicherActor,
  idempotencyKey: string,
  transactional: boolean,
  profiles?: ProfileRepository,
) {
  if (!actionsByKind[draft.formKind].includes(action)) throw new HttpError(400, 'action 与草稿类型不匹配')
  await assertSubmissionBaseVersion(action, draft, repository, actor)
  const body = fieldBody(draft)
  const folioReferences = storedFolioReferences(body)
  const selected = selectedAttachments(attachments, bindings)
  const primary = selected.filter(item => item.usage === 'primary_evidence')
  if (primary.length > 1) throw new HttpError(400, '一个提交动作只能指定一份主凭证')
  if (primary.length && !['revise_legal_contract', 'create_execution_basis', 'update_execution_basis', 'create_other_cost', 'reconcile_other_cost'].includes(action)) {
    throw new HttpError(400, '当前提交动作不接受主凭证绑定')
  }
  const evidence = primary[0] ? evidenceDocument(primary[0].attachment) : undefined
  let resourceType: string
  let resourceId: string
  let documentTarget: { linkedType: RicherDocument['linkedType']; linkedId: string } | null = null
  let documentReplacement: { replacesDocumentId?: string; changeReason?: string; documentKind?: RicherDocument['documentKind'] } | undefined

  if (action === 'create_trade_deal') {
    const contractIds = optionalStringArray(body, 'contractIds')
    if (contractIds !== undefined && contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
    const result = await repository.createDeal({
      name: optionalText(body, 'name', 200),
      tradeType: optionalText(body, 'tradeType', 60) ?? null,
      ...(contractIds ? { contractIds } : {}),
      productId: optionalText(body, 'productId', 120),
      businessPortfolioId: optionalText(body, 'businessPortfolioId', 120),
      customerGroupId: optionalText(body, 'customerGroupId', 120), customerPartyId: optionalText(body, 'customerPartyId', 120), ownerAuthUserId: optionalText(body, 'ownerAuthUserId', 120), folioReferences,
    }, actor)
    resourceType = 'trade_deal'; resourceId = result.id; documentTarget = { linkedType: 'trade_deal', linkedId: result.id }
  } else if (action === 'update_trade_deal') {
    if (!draft.targetId) throw new HttpError(400, '编辑业务草稿缺少 targetId')
    const contractIds = optionalStringArray(body, 'contractIds')
    if (contractIds !== undefined && contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
    const result = await repository.updateDeal(draft.targetId, {
      name: optionalText(body, 'name', 200),
      ...(body.tradeType !== undefined ? { tradeType: optionalText(body, 'tradeType', 60) ?? null } : {}),
      ...(contractIds ? { contractIds } : {}),
      productId: optionalText(body, 'productId', 120), businessPortfolioId: optionalText(body, 'businessPortfolioId', 120), customerGroupId: optionalText(body, 'customerGroupId', 120),
      customerPartyId: optionalText(body, 'customerPartyId', 120), ownerAuthUserId: optionalText(body, 'ownerAuthUserId', 120), folioReferences,
    }, actor)
    resourceType = 'trade_deal'; resourceId = result.id; documentTarget = { linkedType: 'trade_deal', linkedId: result.id }
  } else if (action === 'create_legal_contract') {
    const productIds = optionalStringArray(body, 'productIds')
    const lines = parseDraftContractLines(body)
    const newDeal = body.contractDealMode === 'new'
    const mainAttachment = selected.find(item => item.attachment.role === 'main_contract')
      ?? selected.find(item => item.attachment.role === 'addendum' || item.attachment.role === 'quotation')
      ?? selected[0]
    const contractStructure = body.contractStructure === undefined || body.contractStructure === null || body.contractStructure === ''
      ? undefined
      : enumValue(body.contractStructure, 'contractStructure', ['complete', 'framework'] as const)
    const documentNature = body.documentNature === undefined || body.documentNature === null || body.documentNature === ''
      ? undefined
      : enumValue(body.documentNature, 'documentNature', CONTRACT_DOCUMENT_NATURES)
    const contractTitle = optionalText(body, 'contractTitle', 200)
    const rawNumber = optionalText(body, 'contractNumber', 120) ?? ''
    const folioContractId = optionalText(body, 'folioContractId', 120)
    const resolvedDealId = newDeal ? '' : (draft.dealId ?? optionalText(body, 'dealId', 120) ?? null)
    const input: CreateLegalContractInput = {
      ...requiredContractCommercial(body), dealId: resolvedDealId,
      productIds, ...(lines ? { lines } : {}), direction: enumValue(body.direction ?? body.contractDirection, 'direction', ['purchase', 'sale'] as const),
      ...(contractStructure ? { contractStructure } : {}),
      ...(documentNature ? { documentNature } : {}),
      ...(contractTitle ? { title: contractTitle } : {}),
      contractNumber: rawNumber,
      ...(folioContractId ? { folioContractId } : {}),
      ...(mainAttachment ? { mainDocument: { fileName: mainAttachment.attachment.fileName, mimeType: mainAttachment.attachment.mimeType, byteSize: mainAttachment.attachment.byteSize, sha256: mainAttachment.attachment.sha256, storageKey: mainAttachment.attachment.storageKey, documentKind: mainAttachment.attachment.role === 'quotation' || mainAttachment.attachment.role === 'addendum' ? mainAttachment.attachment.role : 'main_contract' as const } } : {}),
      signedDate: optionalDate(body, 'signedDate'), effectiveDate: optionalDate(body, 'effectiveDate'), expiryDate: optionalDate(body, 'expiryDate'), folioReferences,
    }
    if ((newDeal || body.contractDealMode === 'existing') && !mainAttachment && !folioContractId) {
      throw new HttpError(400, '请上传正式合同文件（主件）')
    }
    if (newDeal) {
      if (draft.dealId || body.dealId) throw new HttpError(400, '请选择已有业务或新建业务')
      if (!hasRicherPermission(actor, 'deals.manage')) throw new HttpError(403, '没有 Richer 新建业务权限')
      if (!transactional) throw new HttpError(503, '当前环境无法同时保存业务和合同')
      const businessPortfolioId = optionalText(body, 'businessPortfolioId', 120)
      const customerGroupId = optionalText(body, 'customerGroupId', 120)
      const portfolio = businessPortfolioId ? (await repository.listBusinessPortfolios(actor)).find(row => row.id === businessPortfolioId && row.status === 'active') : undefined
      if (businessPortfolioId && !portfolio) throw new HttpError(400, '请选择可访问的启用业务组')
      const productId = optionalText(body, 'productId', 120) ?? productIds?.[0]
      const ownerAuthUserId = optionalText(body, 'ownerAuthUserId', 120)
      if (hasRicherPermission(actor, 'deals.assign_owner')) {
        if (!ownerAuthUserId) throw new HttpError(400, '管理员或财务创建业务时必须指定业务负责人')
        if (!profiles) throw new HttpError(503, 'Richer 负责人目录暂不可用')
        const owner = await profiles.getByAuthUserId(ownerAuthUserId)
        if (!owner || owner.status !== 'active' || owner.role !== 'sales') throw new HttpError(400, '业务负责人必须是启用的 Richer 业务员')
      }
      const result = await repository.createDeal({
        name: optionalText(body, 'name', 200),
        businessPortfolioId, customerGroupId: portfolio?.customerGroupId ?? customerGroupId, productId, ownerAuthUserId,
        folioReferences: folioReferences?.filter(ref =>
          ref.sourceTable === 'products' && ref.sourceRecordId === productId
          || ref.sourceTable === 'customer_groups' && ref.sourceRecordId === (portfolio?.customerGroupId ?? customerGroupId)),
      }, actor)
      input.dealId = result.id
      input.folioReferences = folioReferences?.filter(ref => ref.sourceTable !== 'customer_groups')
    }
    const result = await repository.createLegalContract(input, actor)
    resourceType = 'legal_contract'; resourceId = result.id; documentTarget = { linkedType: 'legal_contract', linkedId: result.id }
    // Avoid duplicating the main_contract already inserted via createLegalContract(mainDocument)
    if (mainAttachment) {
      const idx = selected.indexOf(mainAttachment)
      if (idx >= 0) selected.splice(idx, 1)
    }
  } else if (action === 'update_legal_contract' || action === 'revise_legal_contract') {
    if (!draft.targetId) throw new HttpError(400, '合同草稿缺少 targetId')
    const contractNumber = stringValue(body.contractNumber, 'contractNumber', { max: 120 })!
    const replacesDocumentId = optionalText(body, 'replacesDocumentId', 120)
    if (replacesDocumentId && action !== 'revise_legal_contract') throw new HttpError(400, '合同主件替换必须通过合同修订提交')
    if (replacesDocumentId) {
      const prior = await repository.getDocument(replacesDocumentId, actor)
      if (!prior || prior.linkedType !== 'legal_contract' || prior.linkedId !== draft.targetId || prior.documentKind !== 'main_contract' || !prior.isCurrent) {
        throw new HttpError(409, '被替换的合同主件版本已变化，请重新加载')
      }
      if (primary[0]?.attachment.role !== 'main_contract') throw new HttpError(400, '合同主件替换必须选择一份新版合同主件')
    }
    const draftLines = parseDraftContractLines(body)
    const documentNature = body.documentNature === undefined || body.documentNature === null || body.documentNature === ''
      ? undefined
      : enumValue(body.documentNature, 'documentNature', CONTRACT_DOCUMENT_NATURES)
    const contractTitle = optionalText(body, 'contractTitle', 200)
    const result = action === 'update_legal_contract'
      ? await repository.updateDraftLegalContract(draft.targetId, { ...requiredContractCommercial(body), ...(draft.dealId !== undefined ? { dealId: draft.dealId ?? optionalText(body, 'dealId', 120) ?? null } : {}), productIds: optionalStringArray(body, 'productIds'), ...(draftLines ? { lines: draftLines } : {}), ...(documentNature ? { documentNature } : {}), ...(contractTitle !== undefined ? { title: contractTitle } : {}), contractNumber, signedDate: optionalDate(body, 'signedDate'), effectiveDate: optionalDate(body, 'effectiveDate'), expiryDate: optionalDate(body, 'expiryDate'), folioReferences }, actor)
      : await repository.reviseLegalContract(draft.targetId, { ...revisionContractCommercial(body), productIds: optionalStringArray(body, 'productIds'), amendmentType: enumValue(body.amendmentType, 'amendmentType', ['administrative', 'content_update', 'renewal', 'termination'] as const), changeReason: stringValue(body.changeReason, 'changeReason', { max: 500 })!, contractNumber, signedDate: optionalDate(body, 'signedDate'), effectiveDate: optionalDate(body, 'effectiveDate'), expiryDate: optionalDate(body, 'expiryDate'), folioReferences }, actor, primary[0] ? revisionDocument(primary[0].attachment) : undefined)
    resourceType = 'legal_contract'; resourceId = result.id; documentTarget = { linkedType: 'legal_contract', linkedId: result.id }
  } else if (action === 'create_execution_basis' || action === 'update_execution_basis') {
    if (!evidence && action === 'create_execution_basis') throw new HttpError(400, '新增执行依据必须选择一份主凭证')
    const input = executionBasisInput(body)
    const result = action === 'create_execution_basis'
      ? await repository.createExecutionBasis(stringValue(body.contractId, 'contractId', { max: 120 })!, input, actor, evidence!)
      : await repository.updateExecutionBasis(draft.targetId ?? stringValue(body.targetBasisId, 'targetId', { max: 120 })!, input, actor, evidence)
    resourceType = 'execution_basis'; resourceId = result.id
    documentTarget = { linkedType: 'legal_contract', linkedId: result.contractId }
  } else if (action === 'create_execution') {
    const result = await repository.createExecution({
      dealId: draft.dealId ?? stringValue(body.dealId, 'dealId', { max: 120 })!, purchaseContractId: optionalText(body, 'purchaseContractId', 120), saleContractId: optionalText(body, 'saleContractId', 120),
      purchaseExecutionBasisId: optionalText(body, 'purchaseExecutionBasisId', 120), saleExecutionBasisId: optionalText(body, 'saleExecutionBasisId', 120),
      executionDate: dateString(body.executionDate, 'executionDate'), quantity: decimalString(body.quantity, 'quantity', 3, { positive: true }), reference: optionalText(body, 'reference', 200), idempotencyKey,
    }, actor)
    resourceType = 'execution'; resourceId = result.id; documentTarget = { linkedType: 'execution', linkedId: result.id }
  } else if (action === 'create_freight') {
    const result = await repository.createFreight({
      carrierPartyId: stringValue(body.carrierPartyId, 'carrierPartyId', { max: 120 })!, reference: stringValue(body.reference, 'reference', { max: 120 })!,
      amount: decimalString(body.amount, 'amount', 2, { positive: true }), borneBy: body.borneBy === undefined || body.borneBy === '' ? undefined : enumValue(body.borneBy, 'borneBy', ['company', 'supplier', 'customer'] as const), folioReferences,
      executionIds: stringArray(body.executionIds ?? body.selectedExecutionIds, 'executionIds'), idempotencyKey,
    }, actor)
    resourceType = 'freight_order'; resourceId = result.id
    if (draft.dealId) documentTarget = { linkedType: 'trade_deal', linkedId: draft.dealId }
  } else if (action === 'create_other_cost') {
    const entryType = enumValue(body.entryType ?? body.costEntryType, 'entryType', ['estimate', 'actual'] as const)
    if (entryType === 'actual' && !evidence) throw new HttpError(400, '登记实际成本必须选择一份主凭证')
    const costPayload = {
      costType: enumValue(body.costType, 'costType', ['freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'sample', 'other'] as const),
      label: stringValue(body.label, 'label', { max: 120 })!, currency: enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const), entryType,
      amount: decimalString(body.amount, 'amount', 2, { positive: true }), occurredOn: dateString(body.occurredOn, 'occurredOn'),
      periodStart: optionalDate(body, 'periodStart'), periodEnd: optionalDate(body, 'periodEnd'), expectedPaymentDate: optionalDate(body, 'expectedPaymentDate'), notes: optionalText(body, 'notes', 2_000), idempotencyKey,
    }
    const contractLinkId = optionalText(body, 'contractLinkId', 120)
    const contractId = optionalText(body, 'contractId', 120)
    const result = contractLinkId
      ? await repository.createOtherCost(contractLinkId, costPayload, actor, evidence)
      : contractId
        ? await repository.createContractOtherCost(contractId, costPayload, actor, evidence)
        : await repository.createDealOtherCost(draft.dealId ?? stringValue(body.dealId, 'dealId', { max: 120 })!, costPayload, actor, evidence)
    resourceType = 'other_cost'; resourceId = result.otherCost.id
    if (draft.dealId) documentTarget = { linkedType: 'trade_deal', linkedId: draft.dealId }
  } else if (action === 'reconcile_other_cost') {
    if (!draft.targetId || !evidence) throw new HttpError(400, '成本对账草稿必须有关联成本和主凭证')
    const result = await repository.reconcileOtherCost(draft.targetId, {
      actualAmount: decimalString(body.actualAmount, 'actualAmount', 2, { positive: true }), occurredOn: dateString(body.occurredOn, 'occurredOn'), expectedPaymentDate: optionalDate(body, 'expectedPaymentDate'), notes: optionalText(body, 'notes', 2_000), idempotencyKey,
    }, actor, evidence)
    resourceType = 'other_cost'; resourceId = result.otherCost.id
    if (draft.dealId) documentTarget = { linkedType: 'trade_deal', linkedId: draft.dealId }
  } else if (action === 'create_settlement') {
    const result = await repository.createSettlementPeriod({
      dealId: draft.dealId ?? stringValue(body.dealId, 'dealId', { max: 120 })!, contractId: stringValue(body.contractId ?? body.settlementContractId, 'contractId', { max: 120 })!,
      direction: enumValue(body.direction, 'direction', ['receivable', 'payable'] as const), periodStart: dateString(body.periodStart, 'periodStart'), periodEnd: dateString(body.periodEnd, 'periodEnd'),
    }, actor)
    resourceType = 'settlement_period'; resourceId = result.id; documentTarget = { linkedType: 'settlement_period', linkedId: result.id }
  } else if (action === 'confirm_settlement') {
    if (!draft.targetId) throw new HttpError(400, '对账确认草稿缺少 targetId')
    const values = body.confirmedAmounts
    if (!values || typeof values !== 'object' || Array.isArray(values)) throw new HttpError(400, 'confirmedAmounts 必须是对象')
    const lines = Object.entries(values).map(([executionId, amount]) => ({ executionId, confirmedAmount: decimalString(amount, `confirmedAmounts.${executionId}`, 2, { nonNegative: true }) }))
    const result = await repository.confirmSettlement(draft.targetId, { idempotencyKey, lines }, actor)
    resourceType = 'settlement_period'; resourceId = result.id; documentTarget = { linkedType: 'settlement_period', linkedId: result.id }
  } else {
    const linkedType = enumValue(body.linkedType, 'linkedType', ['party', 'trade_deal', 'execution', 'settlement_period', 'legal_contract'] as const)
    const linkedId = stringValue(body.linkedId, 'linkedId', { max: 120 })!
    await repository.assertDocumentTarget(linkedType, linkedId, actor)
    documentTarget = { linkedType, linkedId }
    if (!selected.length) throw new HttpError(400, '附件说明草稿至少需要选择一份附件')
    if (selected.some(item => item.usage !== 'formal_document')) throw new HttpError(400, '附件说明草稿不接受主凭证用法')
    const replacesDocumentId = optionalText(body, 'replacesDocumentId', 120)
    const changeReason = optionalText(body, 'changeReason', 500)
    const documentKind = body.documentKind === undefined || body.documentKind === ''
      ? undefined
      : enumValue(body.documentKind, 'documentKind', ['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'] as const)
    documentReplacement = { replacesDocumentId, changeReason, documentKind }
    resourceType = linkedType; resourceId = linkedId
  }
  await addFormalDocuments(repository, actor, selected, documentTarget, documentReplacement)
  return { resourceType, resourceId }
}

export function createInputDraftRouter(options: {
  repository: InputDraftRepository
  businessRepository: RicherBusinessRepository
  documentStorage: DocumentStorage
  createBusinessRepositoryForTransaction?: (client: PoolClient) => RicherBusinessRepository
  folioReferences?: FolioReferenceResolver
  profiles?: ProfileRepository
}) {
  const router = express.Router()

  async function discardFiles(storageKeys: string[] | undefined) {
    await Promise.all((storageKeys ?? []).map(async storageKey => {
      try {
        await options.documentStorage.remove(storageKey)
        await options.businessRepository.completeDocumentCleanup(storageKey)
      } catch (error) {
        const message = error instanceof Error ? error.message : '草稿附件清理失败'
        await options.businessRepository.failDocumentCleanup(storageKey, message).catch(() => undefined)
      }
    }))
  }

  router.get('/input-drafts', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const formKind = request.query.formKind === undefined ? undefined : request.query.formKind
    if (formKind !== undefined && !isInputDraftFormKind(formKind)) throw new HttpError(400, 'formKind 无效')
    const dealId = typeof request.query.dealId === 'string' ? stringValue(request.query.dealId, 'dealId', { max: 120 }) : undefined
    const includeCompleted = request.query.includeCompleted === 'true'
    const rows = await options.repository.list(actor.authUserId, { formKind, dealId, includeCompleted })
    const visible: InputDraft[] = []
    for (const draft of rows) {
      try { await assertDraftContext(options.businessRepository, actor, draft); visible.push(draft) }
      catch (error) { if (!(error instanceof HttpError) || ![403, 404].includes(error.status)) throw error }
    }
    response.json({ drafts: visible.map(publicInputDraft) })
  })

  router.get('/input-drafts/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const draft = await options.repository.get(stringValue(request.params.id, 'id', { max: 120 })!, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    response.json({ draft: publicInputDraft(draft) })
  })

  router.post('/input-drafts', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const body = objectValue(request.body); const input = draftInput(body)
    const requestFingerprint = inputDraftFingerprint(input)
    const folioReferences = await freezeDraftFolioReferences(options.folioReferences, options.businessRepository, actor, input.formKind, input.fields)
    if (folioReferences) input.fields.folioReferences = JSON.stringify(folioReferences)
    await assertDraftContext(options.businessRepository, actor, input)
    const result = await options.repository.create({ ...input, requestFingerprint }, actor.authUserId)
    response.status(result.replayed ? 200 : 201).json({ draft: publicInputDraft(result.draft), replayed: result.replayed })
  })

  router.patch('/input-drafts/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!
    const existing = await options.repository.get(id, actor.authUserId)
    if (!existing) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, existing)
    const input = updateInput(existing.formKind, objectValue(request.body))
    const requestFingerprint = inputDraftFingerprint(input)
    const folioReferences = await freezeDraftFolioReferences(options.folioReferences, options.businessRepository, actor, existing.formKind, input.fields, existing.fields)
    if (folioReferences) input.fields.folioReferences = JSON.stringify(folioReferences)
    await assertDraftContext(options.businessRepository, actor, { ...existing, ...input })
    const result = await options.repository.update(id, { ...input, requestFingerprint }, actor.authUserId)
    response.json({ draft: publicInputDraft(result.draft), replayed: result.replayed })
  })

  router.post('/input-drafts/:id/archive', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!
    const draft = await options.repository.get(id, actor.authUserId, { includeArchived: true })
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    const body = objectValue(request.body)
    const input = { expectedVersion: requestInt(body.expectedVersion, 'expectedVersion'), idempotencyKey: stringValue(body.idempotencyKey, 'idempotencyKey', { max: 200 })! }
    const result = await options.repository.archive(id, { ...input, requestFingerprint: inputDraftFingerprint(input) }, actor.authUserId)
    await discardFiles(result.discardedStorageKeys)
    response.json({ draft: publicInputDraft(result.draft), replayed: result.replayed })
  })

  router.post('/input-drafts/:id/attachments', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!
    const draft = await options.repository.get(id, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    if (!hasRicherPermission(actor, 'documents.upload')) throw new HttpError(403, '没有 Richer 附件上传权限')
    const body = objectValue(request.body)
    const metadata = {
      expectedVersion: requestInt(body.expectedVersion, 'expectedVersion'), idempotencyKey: stringValue(body.idempotencyKey, 'idempotencyKey', { max: 200 })!,
      fileName: stringValue(body.fileName, 'fileName', { max: 255 })!, mimeType: enumValue(body.mimeType, 'mimeType', mimeTypes), role: enumValue(body.role, 'role', attachmentRoles),
      replacesAttachmentId: nullableId(body.replacesAttachmentId, 'replacesAttachmentId'),
    }
    const base64 = stringValue(body.base64, 'base64', { max: 14_000_000 })!
    const stored = await options.documentStorage.save({ base64, mimeType: metadata.mimeType })
    try {
      const requestFingerprint = inputDraftFingerprint({ ...metadata, byteSize: stored.byteSize, sha256: stored.sha256 })
      const result = await options.repository.addAttachment(id, { ...metadata, ...stored, requestFingerprint }, actor.authUserId)
      if (result.replayed) await options.documentStorage.remove(stored.storageKey)
      await discardFiles(result.discardedStorageKeys)
      response.status(result.replayed ? 200 : 201).json({ draft: publicInputDraft(result.draft), attachment: publicInputDraftAttachment(result.attachment), replayed: result.replayed })
    } catch (error) {
      await options.documentStorage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })

  const handleRemoveAttachment = async (request: RicherAuthenticatedRequest, response: express.Response) => {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!; const attachmentId = stringValue(request.params.attachmentId, 'attachmentId', { max: 120 })!
    const draft = await options.repository.get(id, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    if (!hasRicherPermission(actor, 'documents.upload')) throw new HttpError(403, '没有 Richer 附件上传权限')
    const rawBody = request.body && typeof request.body === 'object' && !Array.isArray(request.body) ? request.body as Record<string, unknown> : {}
    const expectedVersionSource = rawBody.expectedVersion !== undefined
      ? rawBody.expectedVersion
      : typeof request.query.expectedVersion === 'string' && /^\d+$/.test(request.query.expectedVersion)
        ? Number(request.query.expectedVersion)
        : undefined
    const idempotencyKeySource = rawBody.idempotencyKey !== undefined
      ? rawBody.idempotencyKey
      : typeof request.query.idempotencyKey === 'string'
        ? request.query.idempotencyKey
        : undefined
    const input = { attachmentId, expectedVersion: requestInt(expectedVersionSource, 'expectedVersion'), idempotencyKey: stringValue(idempotencyKeySource, 'idempotencyKey', { max: 200 })! }
    const result = await options.repository.removeAttachment(id, { ...input, requestFingerprint: inputDraftFingerprint(input) }, actor.authUserId)
    await discardFiles(result.discardedStorageKeys)
    response.json({ draft: publicInputDraft(result.draft), replayed: result.replayed })
  }
  router.delete('/input-drafts/:id/attachments/:attachmentId', handleRemoveAttachment)
  router.post('/input-drafts/:id/attachments/:attachmentId/remove', handleRemoveAttachment)

  async function sendAttachment(request: RicherAuthenticatedRequest, response: express.Response, disposition: 'inline' | 'attachment') {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!; const attachmentId = stringValue(request.params.attachmentId, 'attachmentId', { max: 120 })!
    const draft = await options.repository.get(id, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    const attachment = await options.repository.getAttachment(id, attachmentId, actor.authUserId)
    if (!attachment) throw new HttpError(404, '草稿附件不存在或无权访问')
    const file = await options.documentStorage.read(attachment.storageKey)
    response.type(attachment.mimeType)
    response.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(attachment.fileName)}`)
    response.send(file)
  }
  router.get('/input-drafts/:id/attachments/:attachmentId/preview', (request: RicherAuthenticatedRequest, response, next) => { void sendAttachment(request, response, 'inline').catch(next) })
  router.get('/input-drafts/:id/attachments/:attachmentId/download', (request: RicherAuthenticatedRequest, response, next) => { void sendAttachment(request, response, 'attachment').catch(next) })

  router.post('/input-drafts/:id/submit', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const id = stringValue(request.params.id, 'id', { max: 120 })!
    const draft = await options.repository.get(id, actor.authUserId)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    await assertDraftContext(options.businessRepository, actor, draft)
    const body = objectValue(request.body)
    const action = enumValue(body.action, 'action', inputDraftSubmitActions)
    if (!actionsByKind[draft.formKind].includes(action)) throw new HttpError(400, 'action 与草稿类型不匹配')
    const bindings = attachmentBindings(body.attachmentBindings)
    const input = { action, expectedVersion: requestInt(body.expectedVersion, 'expectedVersion'), idempotencyKey: stringValue(body.idempotencyKey, 'idempotencyKey', { max: 200 })!, attachmentBindings: bindings }
    const mirroredStorageKeys: string[] = []
    const result = await options.repository.submit(id, { ...input, consumedAttachmentIds: bindings.map(binding => binding.attachmentId), requestFingerprint: inputDraftFingerprint(input) }, actor.authUserId, async context => {
      const scoped = context.transactionClient && options.createBusinessRepositoryForTransaction
        ? options.createBusinessRepositoryForTransaction(context.transactionClient)
        : options.businessRepository
      if (['create_legal_contract', 'update_legal_contract', 'revise_legal_contract'].includes(action)) {
        const consumedSet = new Set(bindings.map(binding => binding.attachmentId))
        for (const attachment of context.attachments) {
          if (consumedSet.has(attachment.id)) mirroredStorageKeys.push(attachment.storageKey)
        }
      }
      return executeSubmit(action, context.draft, context.attachments, bindings, scoped, actor, input.idempotencyKey, Boolean(context.transactionClient && options.createBusinessRepositoryForTransaction), options.profiles)
    })
    for (const storageKey of mirroredStorageKeys) {
      await options.documentStorage.mirrorToFolio?.(storageKey)
    }
    response.json({ draft: publicInputDraft(result.draft), replayed: result.replayed, result: { resourceType: result.completedResourceType, resourceId: result.completedResourceId } })
  })

  return router
}
