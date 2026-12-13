import { createHash } from 'node:crypto'
import { isGlobalReader } from './domain.js'
import express from 'express'

import type { RicherAuthenticatedRequest } from './auth.js'
import { requireRicherActor } from './auth.js'
import { etagMatchesHeader, sendConditionalJson } from './conditionalJson.js'
import { runWithRicherRequestSyncContext } from './postgresBusinessRepository.js'
import type {
  AllocateVehicleFreightInput,
  ConfirmSettlementInput,
  BusinessPortfolioInput,
  ContractLineInput,
  CreateContractAmountItemInput,
  CreateContractLegalEventInput,
  CreateExecutionInput,
  CreateFreightInput,
  CreateLegalContractInput,
  CreateOtherCostInput,
  CreatePartyInput,
  CreateSettlementPeriodInput,
  CreateTradeDealInput,
  CustomerGroupBusinessSettingsInput,
  CustomerGroupInput,
  ExecutionBasisInput,
  OwnEntityBusinessSettingsInput,
  PartyBusinessSettingsInput,
  ProductBusinessSettingsInput,
  ResolveVarianceSpecialLossInput,
  ReviseLegalContractInput,
  ReconcileOtherCostInput,
  RicherBusinessRepository,
  SyncPactaFulfillmentsInput,
  UpdateDraftLegalContractInput,
  UpdateBusinessPortfolioInput,
  UpdatePartyInput,
  UpdateTradeDealInput,
} from './businessRepositoryTypes.js'
import { CONTRACT_DOCUMENT_NATURES, OTHER_COST_TYPES, QUOTA_DEDUCTION_BASES, TRADE_TERMS, canManageMasterData, canSettle, tradeTermToPriceBasis } from './domain.js'
import type { CreateVerifiedProfitDeclarationInput, Currency, PartyRole, VerifiedProfitComponentDeclaration } from './domain.js'
import { validatedDocument, type DocumentStorage } from './documentStorage.js'
import { HttpError } from './httpError.js'
import { hasRicherPermission, type RicherPermissionKey } from './permissions.js'
import type { ProfileRepository } from './profileRepository.js'
import { dateString, decimalString, enumValue, integerValue, objectValue, stringArray, stringValue } from './validation.js'
import type { ContractRecognizer, RecognizedField } from './contractRecognition.js'
import type { ContractRecognitionDocumentType } from './contractRecognition.js'
import type { ContractVisionPreparer } from './contractVision.js'
import type { OwnEntity, Party } from './domain.js'
import type { ApiSettingsStore } from './apiSettings.js'
import { deriveContractClosureStatus, deriveContractClosureStatuses } from './contractClosureStatus.js'
import { runPendingDocumentCleanup } from './documentCleanup.js'
import { FolioReferenceResolver, mergeFolioReferenceSnapshots, type FolioSourceRequest } from './folioReferenceResolver.js'

const MAX_CONTRACT_RECOGNITION_FILE_BYTES = 10 * 1024 * 1024

function idempotencyKey(request: express.Request, body: Record<string, unknown>) {
  return request.get('Idempotency-Key')?.trim() || stringValue(body.idempotencyKey, 'idempotencyKey', { required: false, max: 160 }) || ''
}
function requirePermission(actor: ReturnType<typeof requireRicherActor>, key: RicherPermissionKey, message: string) { if (!hasRicherPermission(actor, key)) throw new HttpError(403, message) }
function requireMasterData(actor: ReturnType<typeof requireRicherActor>) { if (!canManageMasterData(actor)) throw new HttpError(403, '没有 Richer 基础资料维护权限') }
function requireSettlement(actor: ReturnType<typeof requireRicherActor>) { if (!canSettle(actor)) throw new HttpError(403, '没有 Richer 结算管理权限') }
function requiredString(value: unknown, field: string) { if (typeof value !== 'string' || !value.trim()) throw new HttpError(400, `${field} 不能为空`); return value.trim() }

function parseVerifiedProfitComponent(value: unknown, field: string, sources: readonly VerifiedProfitComponentDeclaration['source'][]): VerifiedProfitComponentDeclaration {
  const body = objectValue(value)
  return {
    state: enumValue(body.state, `${field}.state`, ['verified_complete', 'verified_zero', 'not_applicable'] as const),
    source: enumValue(body.source, `${field}.source`, sources),
    sourceIds: stringArray(body.sourceIds, `${field}.sourceIds`),
    verificationBasis: stringValue(body.verificationBasis, `${field}.verificationBasis`, { max: 500 })!,
    evidenceDocumentIds: stringArray(body.evidenceDocumentIds, `${field}.evidenceDocumentIds`),
  }
}

function parseVerifiedProfitDeclaration(request: express.Request): CreateVerifiedProfitDeclarationInput {
  const body = objectValue(request.body)
  const components = objectValue(body.components)
  const adjustmentsBody = objectValue(components.adjustments)
  if (!Array.isArray(adjustmentsBody.decisions)) throw new HttpError(400, 'components.adjustments.decisions 必须是数组')
  const decisions = adjustmentsBody.decisions.map((value, index) => {
    const decision = objectValue(value)
    return {
      itemId: stringValue(decision.itemId, `components.adjustments.decisions[${index}].itemId`, { max: 120 })!,
      treatment: enumValue(decision.treatment, `components.adjustments.decisions[${index}].treatment`, ['included_in_receivable', 'included_in_payable', 'sales_adjustment', 'purchase_adjustment', 'profit_increase', 'profit_decrease'] as const),
    }
  })
  return {
    month: stringValue(body.month, 'month', { max: 7 })!,
    currency: enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    baseRevision: integerValue(body.baseRevision, 'baseRevision', 0, 1_000_000),
    reason: stringValue(body.reason, 'reason', { max: 500 })!,
    evidenceDocumentIds: stringArray(body.evidenceDocumentIds, 'evidenceDocumentIds'),
    components: {
      freight: parseVerifiedProfitComponent(components.freight, 'components.freight', ['freight_orders', 'other_costs', 'none']),
      directCost: parseVerifiedProfitComponent(components.directCost, 'components.directCost', ['profit_snapshots', 'none']),
      otherCost: parseVerifiedProfitComponent(components.otherCost, 'components.otherCost', ['other_costs', 'none']),
      adjustments: { ...parseVerifiedProfitComponent(adjustmentsBody, 'components.adjustments', ['contract_amount_items', 'none']), decisions },
      specialLoss: parseVerifiedProfitComponent(components.specialLoss, 'components.specialLoss', ['none']),
    },
    idempotencyKey: idempotencyKey(request, body),
  }
}

function normalizedIdentity(value: string | null | undefined) {
  return value?.normalize('NFKC').replace(/[\s·•]/gu, '').toUpperCase() || ''
}

function exactIdentityMatch<T extends { id: string; name: string; taxId: string | null }>(name: RecognizedField, taxId: RecognizedField, candidates: T[]) {
  const recognizedTaxId = normalizedIdentity(taxId.value)
  const recognizedName = normalizedIdentity(name.value)
  const matches = candidates.filter((candidate) =>
    (recognizedTaxId && normalizedIdentity(candidate.taxId) === recognizedTaxId)
    || (recognizedName && normalizedIdentity(candidate.name) === recognizedName),
  )
  return matches.length === 1 ? matches[0] : null
}

function recognitionMatches(
  direction: 'purchase' | 'sale',
  fields: Awaited<ReturnType<ContractRecognizer['recognize']>>['fields'],
  ownEntities: OwnEntity[],
  parties: Party[],
) {
  const warnings: string[] = []
  const ownEntity = exactIdentityMatch(fields.ownEntityName, fields.ownEntityTaxId, ownEntities.filter((row) => row.status === 'active'))
  if ((fields.ownEntityName.value || fields.ownEntityTaxId.value) && !ownEntity) warnings.push('识别到的我方主体未能唯一匹配启用中的自有主体，请人工选择')
  const activeParties = parties.filter((row) => row.status === 'active')
  const hasRecognizedCounterparty = Boolean(fields.counterpartyName.value || fields.counterpartyTaxId.value)
  const counterparty = exactIdentityMatch(fields.counterpartyName, fields.counterpartyTaxId, activeParties)
  if (hasRecognizedCounterparty && !counterparty) {
    warnings.push(direction === 'sale'
      ? '识别到的客户未能唯一匹配启用中的往来主体，请人工选择'
      : '识别到的供应商未能唯一匹配启用中的往来主体，请人工选择或新增往来主体')
  }
  return {
    ownEntityId: ownEntity?.id ?? null,
    partyId: counterparty?.id ?? null,
    partyMatchStatus: counterparty ? 'matched' as const : 'unresolved' as const,
    warnings,
  }
}

function alignRecognitionWithOwnEntities(
  fields: Awaited<ReturnType<ContractRecognizer['recognize']>>['fields'],
  ownEntities: OwnEntity[],
) {
  const activeOwnEntities = ownEntities.filter((row) => row.status === 'active')
  const namedOwnEntity = exactIdentityMatch(fields.ownEntityName, fields.ownEntityTaxId, activeOwnEntities)
  const namedCounterpartyAsOwn = exactIdentityMatch(fields.counterpartyName, fields.counterpartyTaxId, activeOwnEntities)
  if (namedOwnEntity || !namedCounterpartyAsOwn) return { fields, corrected: false }
  return {
    corrected: true,
    fields: {
      ...fields,
      ownEntityName: fields.counterpartyName,
      ownEntityTaxId: fields.counterpartyTaxId,
      counterpartyName: fields.ownEntityName,
      counterpartyTaxId: fields.ownEntityTaxId,
    },
  }
}

function parseParty(value: unknown): CreatePartyInput {
  const body = objectValue(value)
  const roles = stringArray(body.roles, 'roles').map((role) => enumValue(role, 'roles', ['customer', 'supplier', 'carrier'] as const)) as PartyRole[]
  return { name: stringValue(body.name, 'name')!, taxId: stringValue(body.taxId, 'taxId', { required: false }), customerGroupId: stringValue(body.customerGroupId, 'customerGroupId', { required: false, max: 120 }), roles, contactName: stringValue(body.contactName, 'contactName', { required: false }), contactPhone: stringValue(body.contactPhone, 'contactPhone', { required: false }) }
}

export function parseCustomerGroup(value: unknown, requireStatus = false): CustomerGroupInput & { status?: 'active' | 'inactive' } {
  const body = objectValue(value)
  return { name: stringValue(body.name, 'name', { max: 200 })!, ...(requireStatus ? { status: enumValue(body.status, 'status', ['active', 'inactive'] as const) } : {}) }
}

function parseBusinessPortfolio(value: unknown): BusinessPortfolioInput {
  const body = objectValue(value)
  return { customerGroupId: stringValue(body.customerGroupId, 'customerGroupId', { max: 120 })!, name: stringValue(body.name, 'name', { max: 200 })! }
}

function parseBusinessPortfolioUpdate(value: unknown): UpdateBusinessPortfolioInput {
  const body = objectValue(value)
  return { name: stringValue(body.name, 'name', { max: 200 })!, status: enumValue(body.status, 'status', ['active', 'archived'] as const) }
}

export function parsePartyUpdate(value: unknown): UpdatePartyInput {
  const body = objectValue(value)
  return { ...parseParty(body), status: enumValue(body.status, 'status', ['active', 'inactive'] as const) }
}

export function parseOwnEntity(value: unknown, requireStatus = false) {
  const body = objectValue(value)
  return { name: stringValue(body.name, 'name', { max: 200 })!, shortName: stringValue(body.shortName, 'shortName', { required: false, max: 120 }), taxId: stringValue(body.taxId, 'taxId', { required: false, max: 120 }), ...(requireStatus ? { status: enumValue(body.status, 'status', ['active', 'inactive'] as const) } : {}) }
}

export function parseProduct(value: unknown, requireStatus = false) {
  const body = objectValue(value)
  if (body.code !== undefined) throw new HttpError(400, '产品编号由系统自动生成，不能手动填写或修改')
  if (body.unit !== undefined) throw new HttpError(400, '产品不再维护计量单位，请在合同中填写')
  return { name: stringValue(body.name, 'name', { max: 200 })!, categoryId: stringValue(body.categoryId, 'categoryId', { max: 120 })!, specification: stringValue(body.specification, 'specification', { required: false, max: 200 }), ...(requireStatus ? { status: enumValue(body.status, 'status', ['active', 'inactive'] as const) } : {}) }
}

function parsePartyBusinessSettings(value: unknown): PartyBusinessSettingsInput {
  const body = objectValue(value)
  const result: PartyBusinessSettingsInput = {}
  if (body.roles !== undefined) result.roles = stringArray(body.roles, 'roles').map((role) => enumValue(role, 'roles', ['customer', 'supplier', 'carrier'] as const)) as PartyRole[]
  if (body.customerGroupId !== undefined) result.customerGroupId = body.customerGroupId === null || body.customerGroupId === '' ? null : stringValue(body.customerGroupId, 'customerGroupId', { max: 120 })!
  if (body.contactName !== undefined) result.contactName = body.contactName === null || body.contactName === '' ? null : stringValue(body.contactName, 'contactName', { required: false }) ?? null
  if (body.contactPhone !== undefined) result.contactPhone = body.contactPhone === null || body.contactPhone === '' ? null : stringValue(body.contactPhone, 'contactPhone', { required: false }) ?? null
  if (body.status !== undefined) result.status = enumValue(body.status, 'status', ['active', 'inactive'] as const)
  return result
}

function parseCustomerGroupBusinessSettings(value: unknown): CustomerGroupBusinessSettingsInput {
  const body = objectValue(value)
  return body.status === undefined ? {} : { status: enumValue(body.status, 'status', ['active', 'inactive'] as const) }
}

function parseOwnEntityBusinessSettings(value: unknown): OwnEntityBusinessSettingsInput {
  const body = objectValue(value)
  return body.status === undefined ? {} : { status: enumValue(body.status, 'status', ['active', 'inactive'] as const) }
}

function parseProductBusinessSettings(value: unknown): ProductBusinessSettingsInput {
  const body = objectValue(value)
  const result: ProductBusinessSettingsInput = {}
  if (body.categoryId !== undefined) result.categoryId = stringValue(body.categoryId, 'categoryId', { max: 120 })!
  if (body.status !== undefined) result.status = enumValue(body.status, 'status', ['active', 'inactive'] as const)
  return result
}

function parseDeal(value: unknown): CreateTradeDealInput {
  const body = objectValue(value)
  const name = stringValue(body.name, 'name', { required: false, max: 200 })
  const tradeType = body.tradeType === undefined || body.tradeType === null || body.tradeType === ''
    ? undefined
    : stringValue(body.tradeType, 'tradeType', { max: 60 })
  const contractIds = body.contractIds === undefined ? undefined : stringArray(body.contractIds, 'contractIds')
  if (contractIds !== undefined && contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
  const businessPortfolioId = stringValue(body.businessPortfolioId, 'businessPortfolioId', { required: false, max: 120 })
  const customerGroupId = stringValue(body.customerGroupId, 'customerGroupId', { required: false, max: 120 })
  const customerPartyId = stringValue(body.customerPartyId, 'customerPartyId', { required: false, max: 120 })
  const productId = stringValue(body.productId, 'productId', { required: false, max: 120 })
  if (!businessPortfolioId && !customerGroupId) throw new HttpError(400, '请选择往来集团')
  if (!productId && !name) throw new HttpError(400, '请填写合同归组名称')
  return { name, tradeType, ...(contractIds !== undefined ? { contractIds } : {}), productId, businessPortfolioId, customerGroupId, customerPartyId, ownerAuthUserId: stringValue(body.ownerAuthUserId, 'ownerAuthUserId', { required: false }) }
}

function parseDealUpdate(value: unknown): UpdateTradeDealInput {
  const body = objectValue(value)
  const result: UpdateTradeDealInput = {}
  if (body.name !== undefined) result.name = stringValue(body.name, 'name', { max: 200 })!
  if (body.tradeType !== undefined) result.tradeType = body.tradeType === null || body.tradeType === '' ? null : stringValue(body.tradeType, 'tradeType', { max: 60 })!
  if (body.contractIds !== undefined) {
    const contractIds = stringArray(body.contractIds, 'contractIds')
    if (contractIds.length === 0) throw new HttpError(400, '合同归组至少需要包含一份合同')
    result.contractIds = contractIds
  }
  if (body.businessPortfolioId !== undefined) result.businessPortfolioId = stringValue(body.businessPortfolioId, 'businessPortfolioId', { max: 120 })!
  if (body.customerGroupId !== undefined) result.customerGroupId = stringValue(body.customerGroupId, 'customerGroupId', { max: 120 })!
  if (body.customerPartyId !== undefined) result.customerPartyId = stringValue(body.customerPartyId, 'customerPartyId', { max: 120 })!
  if (body.productId !== undefined) result.productId = stringValue(body.productId, 'productId', { max: 120 })!
  if (body.ownerAuthUserId !== undefined) result.ownerAuthUserId = stringValue(body.ownerAuthUserId, 'ownerAuthUserId')!
  if (Object.keys(result).length === 0) throw new HttpError(400, '至少提供一个可编辑字段')
  return result
}

function parseContractLines(value: unknown): ContractLineInput[] {
  if (!Array.isArray(value)) throw new HttpError(400, 'lines 必须是数组')
  if (value.length > 100) throw new HttpError(400, '合同明细行不能超过 100 条')
  return value.map((entry, idx) => {
    const row = objectValue(entry, `lines[${idx}]`)
    const tradeTerm = row.tradeTerm === undefined || row.tradeTerm === null || row.tradeTerm === ''
      ? null
      : enumValue(row.tradeTerm, `lines[${idx}].tradeTerm`, TRADE_TERMS)
    const explicitPriceBasis = row.priceBasis === undefined || row.priceBasis === null || row.priceBasis === ''
      ? null
      : enumValue(row.priceBasis, `lines[${idx}].priceBasis`, ['delivered', 'ex_works'] as const)
    const priceBasis = explicitPriceBasis ?? (tradeTerm ? tradeTermToPriceBasis(tradeTerm) : null)
    const paymentDays = row.paymentDays === undefined || row.paymentDays === null || row.paymentDays === ''
      ? null
      : integerValue(typeof row.paymentDays === 'string' && /^\d+$/.test(row.paymentDays) ? Number(row.paymentDays) : row.paymentDays, `lines[${idx}].paymentDays`, 0, 3650)
    return {
      id: stringValue(row.id, `lines[${idx}].id`, { required: false, max: 120 }),
      productId: stringValue(row.productId, `lines[${idx}].productId`, { max: 120 })!,
      quantity: optionalDecimal(row.quantity, `lines[${idx}].quantity`, 3, true) ?? null,
      quantityUnit: stringValue(row.quantityUnit, `lines[${idx}].quantityUnit`, { required: false, max: 40 }) ?? null,
      unitWeightKg: optionalDecimal(row.unitWeightKg, `lines[${idx}].unitWeightKg`, 4, true) ?? null,
      pricingMode: row.pricingMode === undefined || row.pricingMode === '' ? 'unit_price' : enumValue(row.pricingMode, `lines[${idx}].pricingMode`, ['unit_price', 'total_amount'] as const),
      unitPrice: optionalDecimal(row.unitPrice, `lines[${idx}].unitPrice`, 6) ?? null,
      totalAmount: optionalDecimal(row.totalAmount, `lines[${idx}].totalAmount`, 2) ?? null,
      taxRate: optionalDecimal(row.taxRate, `lines[${idx}].taxRate`, 2) ?? null,
      taxBasis: row.taxBasis === undefined || row.taxBasis === null || row.taxBasis === '' ? null : enumValue(row.taxBasis, `lines[${idx}].taxBasis`, ['tax_inclusive', 'tax_exclusive'] as const),
      tradeTerm,
      priceBasis,
      paymentDays,
      validFrom: optionalDate(row.validFrom, `lines[${idx}].validFrom`) ?? null,
      validTo: optionalDate(row.validTo, `lines[${idx}].validTo`) ?? null,
      sourceFileId: stringValue(row.sourceFileId, `lines[${idx}].sourceFileId`, { required: false, max: 120 }) ?? null,
      changeReason: stringValue(row.changeReason, `lines[${idx}].changeReason`, { required: false, max: 500 }) ?? '',
    }
  })
}

function parseExecution(request: express.Request): CreateExecutionInput {
  const body = objectValue(request.body)
  return { dealId: stringValue(body.dealId, 'dealId')!, purchaseContractId: stringValue(body.purchaseContractId, 'purchaseContractId', { required: false }), saleContractId: stringValue(body.saleContractId, 'saleContractId', { required: false }), purchaseExecutionBasisId: stringValue(body.purchaseExecutionBasisId, 'purchaseExecutionBasisId', { required: false }), saleExecutionBasisId: stringValue(body.saleExecutionBasisId, 'saleExecutionBasisId', { required: false }), executionDate: dateString(body.executionDate, 'executionDate'), quantity: decimalString(body.quantity, 'quantity', 3, { positive: true }), reference: stringValue(body.reference, 'reference', { required: false, max: 200 }), idempotencyKey: idempotencyKey(request, body) }
}

function optionalDate(value: unknown, field: string) {
  return value === undefined || value === null || value === '' ? undefined : dateString(value, field)
}

function optionalDecimal(value: unknown, field: string, scale: number, positive = false) {
  return value === undefined || value === null || value === '' ? undefined : decimalString(value, field, scale, positive ? { positive: true } : { nonNegative: true })
}

function parseExecutionBasis(value: unknown): ExecutionBasisInput {
  const body = objectValue(value)
  if (body.saveAsDraft !== undefined && typeof body.saveAsDraft !== 'boolean') throw new HttpError(400, 'saveAsDraft 必须是布尔值')
  if (body.directCosts !== undefined) throw new HttpError(400, '其他成本不属于合同执行依据，请在背靠背关系中追加')
  return {
    basisNumber: stringValue(body.basisNumber, 'basisNumber', { max: 120 })!,
    sourceType: enumValue(body.sourceType, 'sourceType', ['contract', 'quotation', 'addendum', 'confirmed_order'] as const),
    purpose: body.purpose === undefined ? undefined : enumValue(body.purpose, 'purpose', ['independent', 'price_change'] as const),
    targetBasisId: stringValue(body.targetBasisId, 'targetBasisId', { required: false, max: 120 }),
    quantity: optionalDecimal(body.quantity, 'quantity', 3, true),
    quantityUnit: stringValue(body.quantityUnit, 'quantityUnit', { required: false, max: 40 }),
    validFrom: optionalDate(body.validFrom, 'validFrom'),
    validTo: optionalDate(body.validTo, 'validTo'),
    currency: body.currency === undefined || body.currency === null || body.currency === '' ? undefined : enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    pricingMode: body.pricingMode === undefined ? undefined : enumValue(body.pricingMode, 'pricingMode', ['unit_price', 'total_amount'] as const),
    unitPrice: optionalDecimal(body.unitPrice, 'unitPrice', 6),
    totalAmount: optionalDecimal(body.totalAmount, 'totalAmount', 2),
    taxBasis: body.taxBasis === undefined || body.taxBasis === null || body.taxBasis === '' ? undefined : enumValue(body.taxBasis, 'taxBasis', ['tax_inclusive', 'tax_exclusive'] as const),
    taxRate: optionalDecimal(body.taxRate, 'taxRate', 2),
    priceBasis: body.priceBasis === undefined || body.priceBasis === null || body.priceBasis === '' ? undefined : enumValue(body.priceBasis, 'priceBasis', ['delivered', 'ex_works'] as const),
    paymentDays: body.paymentDays === undefined || body.paymentDays === null || body.paymentDays === '' ? undefined : integerValue(body.paymentDays, 'paymentDays', 0, 3650),
    priceStartDate: optionalDate(body.priceStartDate, 'priceStartDate'),
    priceEndDate: optionalDate(body.priceEndDate, 'priceEndDate'),
    changeReason: stringValue(body.changeReason, 'changeReason', { required: false, max: 500 }),
    saveAsDraft: body.saveAsDraft as boolean | undefined,
  }
}

function parseContractLegalEvent(value: unknown): CreateContractLegalEventInput {
  const body = objectValue(value)
  return { eventType: enumValue(body.eventType, 'eventType', ['termination', 'rescission'] as const), lastExecutableDate: dateString(body.lastExecutableDate, 'lastExecutableDate'), reason: stringValue(body.reason, 'reason', { max: 500 })! }
}

function parseContractAmountItem(value: unknown): CreateContractAmountItemInput {
  const body = objectValue(value)
  return {
    legalEventId: stringValue(body.legalEventId, 'legalEventId', { required: false }),
    executionId: stringValue(body.executionId, 'executionId', { required: false }),
    settlementPeriodId: stringValue(body.settlementPeriodId, 'settlementPeriodId', { required: false }),
    amountType: enumValue(body.amountType, 'amountType', ['compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other'] as const),
    financialEffect: enumValue(body.financialEffect, 'financialEffect', ['increase_receivable', 'decrease_receivable', 'increase_payable', 'decrease_payable'] as const),
    amount: decimalString(body.amount, 'amount', 2, { positive: true }),
    currency: enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    occurredOn: dateString(body.occurredOn, 'occurredOn'),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate'),
    status: enumValue(body.status, 'status', ['expected', 'confirmed', 'received', 'paid'] as const),
    reason: stringValue(body.reason, 'reason', { max: 500 })!,
    notes: stringValue(body.notes, 'notes', { required: false, max: 1000 }),
  }
}

function parseFreight(request: express.Request): CreateFreightInput {
  const body = objectValue(request.body)
  return {
    carrierPartyId: stringValue(body.carrierPartyId, 'carrierPartyId')!,
    reference: stringValue(body.reference, 'reference', { max: 120 })!,
    amount: decimalString(body.amount, 'amount', 2, { positive: true }),
    currency: body.currency === undefined || body.currency === null || body.currency === '' ? undefined : enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate') ?? null,
    borneBy: body.borneBy === undefined ? undefined : enumValue(body.borneBy, 'borneBy', ['company', 'supplier', 'customer'] as const),
    executionIds: stringArray(body.executionIds, 'executionIds'),
    idempotencyKey: idempotencyKey(request, body),
  }
}

function parseVehicleFreight(request: express.Request, vehicleGroupId: string): AllocateVehicleFreightInput {
  const body = objectValue(request.body)
  if (body.includeExternalSharedTonnage !== undefined && typeof body.includeExternalSharedTonnage !== 'boolean') {
    throw new HttpError(400, 'includeExternalSharedTonnage 必须是布尔值')
  }
  if (body.recalculateExisting !== undefined && typeof body.recalculateExisting !== 'boolean') {
    throw new HttpError(400, 'recalculateExisting 必须是布尔值')
  }
  return {
    vehicleGroupId,
    carrierPartyId: stringValue(body.carrierPartyId, 'carrierPartyId')!,
    reference: stringValue(body.reference, 'reference', { max: 120 })!,
    grossVehicleAmount: decimalString(body.grossVehicleAmount ?? body.amount, 'grossVehicleAmount', 2, { positive: true }),
    currency: body.currency === undefined || body.currency === null || body.currency === '' ? undefined : enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    borneBy: body.borneBy === undefined ? undefined : enumValue(body.borneBy, 'borneBy', ['company', 'supplier', 'customer'] as const),
    allocationBasis: body.allocationBasis === undefined || body.allocationBasis === null || body.allocationBasis === '' ? undefined : enumValue(body.allocationBasis, 'allocationBasis', ['received_tonnage', 'dispatched_tonnage', 'quantity'] as const),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate') ?? null,
    includeExternalSharedTonnage: body.includeExternalSharedTonnage as boolean | undefined,
    externalSharedTonnageOverride: optionalDecimal(body.externalSharedTonnageOverride, 'externalSharedTonnageOverride', 4) ?? null,
    externalTonnageNote: stringValue(body.externalTonnageNote, 'externalTonnageNote', { required: false, max: 300 }) ?? null,
    recalculateExisting: body.recalculateExisting as boolean | undefined,
    idempotencyKey: idempotencyKey(request, body),
  }
}

function parseResolveVariance(value: unknown): ResolveVarianceSpecialLossInput {
  const body = objectValue(value)
  return {
    contractId: stringValue(body.contractId, 'contractId', { max: 120 })!,
    amountType: body.amountType === undefined ? 'compensation' : enumValue(body.amountType, 'amountType', ['compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other'] as const),
    financialEffect: enumValue(body.financialEffect, 'financialEffect', ['increase_receivable', 'decrease_receivable', 'increase_payable', 'decrease_payable'] as const),
    amount: decimalString(body.amount, 'amount', 2, { positive: true }),
    currency: enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    occurredOn: dateString(body.occurredOn, 'occurredOn'),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate') ?? null,
    status: enumValue(body.status, 'status', ['expected', 'confirmed', 'received', 'paid'] as const),
    reason: stringValue(body.reason, 'reason', { max: 500 })!,
    notes: stringValue(body.notes, 'notes', { required: false, max: 1000 }),
  }
}

function parseSettlementPeriod(value: unknown): CreateSettlementPeriodInput {
  const body = objectValue(value)
  return { dealId: stringValue(body.dealId, 'dealId')!, contractId: stringValue(body.contractId, 'contractId')!, direction: enumValue(body.direction, 'direction', ['receivable', 'payable'] as const), periodStart: dateString(body.periodStart, 'periodStart'), periodEnd: dateString(body.periodEnd, 'periodEnd') }
}

function parseLegalContract(value: unknown): CreateLegalContractInput {
  const body = objectValue(value)
  const contractStructure = body.contractStructure === undefined || body.contractStructure === null || body.contractStructure === ''
    ? undefined
    : enumValue(body.contractStructure, 'contractStructure', ['complete', 'framework'] as const)
  const documentNature = body.documentNature === undefined || body.documentNature === null || body.documentNature === ''
    ? undefined
    : enumValue(body.documentNature, 'documentNature', CONTRACT_DOCUMENT_NATURES)
  const title = stringValue(body.title ?? body.contractTitle, 'title', { required: false, max: 200 })
  const contractNumber = stringValue(body.contractNumber, 'contractNumber', { required: false, max: 120 }) ?? ''
  const folioContractId = stringValue(body.folioContractId, 'folioContractId', { required: false, max: 120 })
  const dealId = body.dealId === null ? null : (stringValue(body.dealId, 'dealId', { required: false, max: 120 }) ?? null)
  const lines = body.lines === undefined ? undefined : parseContractLines(body.lines)
  return { dealId, productIds: body.productIds === undefined ? undefined : stringArray(body.productIds, 'productIds'), ...(lines ? { lines } : {}), direction: enumValue(body.direction, 'direction', ['purchase', 'sale'] as const), ...(contractStructure ? { contractStructure } : {}), ...(documentNature ? { documentNature } : {}), ...(title ? { title } : {}), contractNumber, ...(folioContractId ? { folioContractId } : {}), ...parseContractCommercial(body, true), signedDate: body.signedDate === undefined || body.signedDate === null || body.signedDate === '' ? undefined : dateString(body.signedDate, 'signedDate'), effectiveDate: body.effectiveDate === undefined || body.effectiveDate === null || body.effectiveDate === '' ? undefined : dateString(body.effectiveDate, 'effectiveDate'), expiryDate: body.expiryDate === undefined || body.expiryDate === null || body.expiryDate === '' ? undefined : dateString(body.expiryDate, 'expiryDate') }
}

function parseDraftLegalContract(value: unknown): UpdateDraftLegalContractInput {
  const body = objectValue(value)
  const lines = body.lines === undefined ? undefined : parseContractLines(body.lines)
  const documentNature = body.documentNature === undefined || body.documentNature === null || body.documentNature === ''
    ? undefined
    : enumValue(body.documentNature, 'documentNature', CONTRACT_DOCUMENT_NATURES)
  const title = stringValue(body.title ?? body.contractTitle, 'title', { required: false, max: 200 })
  const dealId = body.dealId === undefined ? undefined : (body.dealId === null ? null : (stringValue(body.dealId, 'dealId', { required: false, max: 120 }) ?? null))
  return { ...(dealId !== undefined ? { dealId } : {}), productIds: body.productIds === undefined ? undefined : stringArray(body.productIds, 'productIds'), ...(lines ? { lines } : {}), ...(documentNature ? { documentNature } : {}), ...(title !== undefined ? { title } : {}), contractNumber: stringValue(body.contractNumber, 'contractNumber', { max: 120 })!, ...parseContractCommercial(body, true), signedDate: optionalDate(body.signedDate, 'signedDate'), effectiveDate: optionalDate(body.effectiveDate, 'effectiveDate'), expiryDate: optionalDate(body.expiryDate, 'expiryDate') }
}

function parseContractRevision(value: unknown): ReviseLegalContractInput {
  const body = objectValue(value)
  return { productIds: body.productIds === undefined ? undefined : stringArray(body.productIds, 'productIds'), amendmentType: enumValue(body.amendmentType, 'amendmentType', ['administrative', 'content_update', 'renewal', 'termination'] as const), changeReason: stringValue(body.changeReason, 'changeReason', { max: 500 })!, contractNumber: stringValue(body.contractNumber, 'contractNumber', { max: 120 })!, ...parseContractCommercial(body, false), signedDate: body.signedDate ? dateString(body.signedDate, 'signedDate') : undefined, effectiveDate: body.effectiveDate ? dateString(body.effectiveDate, 'effectiveDate') : undefined, expiryDate: body.expiryDate ? dateString(body.expiryDate, 'expiryDate') : undefined }
}

function parseContractCommercial(body: Record<string, unknown>, requiredFields: true): Pick<CreateLegalContractInput, 'ownEntityId' | 'partyId'> & Partial<Pick<CreateLegalContractInput, 'customerTitleId' | 'currency' | 'quantity' | 'quantityUnit' | 'pricingMode' | 'unitPrice' | 'totalAmount' | 'taxBasis' | 'taxRate' | 'priceBasis' | 'tradeTerm' | 'paymentDays' | 'executionStartDate' | 'executionEndDate' | 'directCosts'>>
function parseContractCommercial(body: Record<string, unknown>, requiredFields: false): Partial<Pick<CreateLegalContractInput, 'ownEntityId' | 'partyId' | 'customerTitleId' | 'currency' | 'quantity' | 'quantityUnit' | 'pricingMode' | 'unitPrice' | 'totalAmount' | 'taxBasis' | 'taxRate' | 'priceBasis' | 'tradeTerm' | 'paymentDays' | 'executionStartDate' | 'executionEndDate' | 'directCosts'>>
function parseContractCommercial(body: Record<string, unknown>, requiredFields: boolean) {
  const missing = (value: unknown) => value === undefined || value === null || value === ''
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
  const hasCommercialTerms = commercialFieldNames.some((field) => !missing(commercialFieldValues[field]))
  const hasLines = Array.isArray(body.lines) && body.lines.length > 0
  if (requiredFields && hasCommercialTerms && !hasLines && body.contractStructure === 'complete') {
    const missingField = commercialFieldNames.find((field) => missing(commercialFieldValues[field]))
    if (missingField) throw new HttpError(400, `${missingField} 不能为空`)
    if (pricingMode === 'unit_price' && missing(body.unitPrice)) throw new HttpError(400, 'unitPrice 不能为空')
    if (pricingMode === 'total_amount' && missing(body.totalAmount)) throw new HttpError(400, 'totalAmount 不能为空')
  }
  if (!missing(body.directCosts)) throw new HttpError(400, '其他成本不属于合同内容，请在背靠背关系中追加')
  const result: Record<string, unknown> = {}
  if (requiredFields || !missing(body.ownEntityId)) result.ownEntityId = stringValue(body.ownEntityId, 'ownEntityId')!
  if (requiredFields || !missing(body.partyId)) result.partyId = stringValue(body.partyId, 'partyId')!
  if (!missing(body.customerTitleId)) result.customerTitleId = stringValue(body.customerTitleId, 'customerTitleId')!
  if (!missing(body.currency)) result.currency = enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const) as Currency
  if (!missing(body.quantity)) result.quantity = decimalString(body.quantity, 'quantity', 3, { positive: true })
  if (!missing(body.quantityUnit)) result.quantityUnit = stringValue(body.quantityUnit, 'quantityUnit', { max: 40 })!
  if (hasCommercialTerms || !missing(body.pricingMode)) result.pricingMode = pricingMode
  if (!missing(body.unitPrice)) result.unitPrice = decimalString(body.unitPrice, 'unitPrice', 6, { nonNegative: true })
  if (!missing(body.totalAmount)) result.totalAmount = decimalString(body.totalAmount, 'totalAmount', 2, { nonNegative: true })
  if (!missing(body.taxBasis)) result.taxBasis = enumValue(body.taxBasis, 'taxBasis', ['tax_inclusive', 'tax_exclusive'] as const)
  if (!missing(body.taxRate)) result.taxRate = decimalString(body.taxRate, 'taxRate', 2, { nonNegative: true })
  if (!missing(body.tradeTerm)) {
    const term = enumValue(body.tradeTerm, 'tradeTerm', TRADE_TERMS)
    result.tradeTerm = term
    if (missing(body.priceBasis)) result.priceBasis = tradeTermToPriceBasis(term)
  }
  if (!missing(body.priceBasis)) result.priceBasis = enumValue(body.priceBasis, 'priceBasis', ['delivered', 'ex_works'] as const)
  if (!missing(body.paymentDays)) result.paymentDays = integerValue(body.paymentDays, 'paymentDays', 0, 3650)
  if (!missing(executionStartInput)) result.executionStartDate = dateString(executionStartInput, 'executionStartDate')
  if (!missing(executionEndInput)) result.executionEndDate = dateString(executionEndInput, 'executionEndDate')
  return result
}

function parseOtherCost(request: express.Request): CreateOtherCostInput {
  const body = objectValue(request.body)
  return {
    costType: enumValue(body.costType, 'costType', OTHER_COST_TYPES),
    label: stringValue(body.label, 'label', { max: 120 })!,
    currency: enumValue(body.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    entryType: enumValue(body.entryType, 'entryType', ['estimate', 'actual'] as const),
    amount: decimalString(body.amount, 'amount', 2, { nonNegative: true }),
    occurredOn: dateString(body.occurredOn, 'occurredOn'),
    periodStart: optionalDate(body.periodStart, 'periodStart'),
    periodEnd: optionalDate(body.periodEnd, 'periodEnd'),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate'),
    notes: stringValue(body.notes, 'notes', { required: false, max: 1000 }),
    idempotencyKey: idempotencyKey(request, body),
  }
}

function parseOtherCostReconciliation(request: express.Request): ReconcileOtherCostInput {
  const body = objectValue(request.body)
  return {
    actualAmount: decimalString(body.actualAmount, 'actualAmount', 2, { nonNegative: true }),
    occurredOn: dateString(body.occurredOn, 'occurredOn'),
    expectedPaymentDate: optionalDate(body.expectedPaymentDate, 'expectedPaymentDate'),
    notes: stringValue(body.notes, 'notes', { required: false, max: 1000 }),
    idempotencyKey: idempotencyKey(request, body),
  }
}

function parseConfirm(request: express.Request): ConfirmSettlementInput {
  const body = objectValue(request.body)
  let lines: ConfirmSettlementInput['lines']
  if (body.lines !== undefined) {
    if (!Array.isArray(body.lines)) throw new HttpError(400, 'lines 必须是数组')
    lines = body.lines.map((entry) => { const line = objectValue(entry, 'lines[]'); return { executionId: stringValue(line.executionId, 'lines.executionId')!, confirmedAmount: decimalString(line.confirmedAmount, 'lines.confirmedAmount', 2, { nonNegative: true }) } })
    if (new Set(lines.map((line) => line.executionId)).size !== lines.length) throw new HttpError(400, 'lines 不能包含重复执行记录')
  }
  return { idempotencyKey: idempotencyKey(request, body), lines }
}

function parseApiSettingsUpdate(value: unknown) {
  const body = objectValue(value)
  if (typeof body.enabled !== 'boolean') throw new HttpError(400, 'enabled 必须是布尔值')
  return {
    enabled: body.enabled,
    apiKey: stringValue(body.apiKey, 'apiKey', { required: false, max: 500 }),
    baseUrl: stringValue(body.baseUrl, 'baseUrl', { max: 500 })!,
    model: stringValue(body.model, 'model', { max: 100 })!,
    timeoutMs: integerValue(body.timeoutMs, 'timeoutMs', 1_000, 120_000),
  }
}

type ConfigurableContractRecognizer = ContractRecognizer & { isConfigured?: () => Promise<boolean> }
export type DraftRecognitionFileLoader = (
  actor: ReturnType<typeof requireRicherActor>,
  input: { draftId: string; attachmentId: string; dealId?: string },
) => Promise<{ fileName: string; mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'; base64: string }>

async function recognitionIsConfigured(contractRecognizer?: ConfigurableContractRecognizer) {
  if (!contractRecognizer) return false
  return contractRecognizer.isConfigured ? contractRecognizer.isConfigured() : true
}

export function createBusinessRouter(repository: RicherBusinessRepository, storage: DocumentStorage, profiles?: ProfileRepository, contractRecognizer?: ConfigurableContractRecognizer, contractVisionPreparer?: ContractVisionPreparer, apiSettingsStore?: ApiSettingsStore, loadDraftRecognitionFile?: DraftRecognitionFileLoader, folioReferences?: FolioReferenceResolver) {
  const router = express.Router()
  router.use((_request, _response, next) => {
    runWithRicherRequestSyncContext(() => next())
  })
  async function resolveFolioReferences(sources: FolioSourceRequest[], mode: 'initial' | 'reselect') {
    return folioReferences ? folioReferences.resolve(sources, mode) : []
  }
  async function dealReferenceSources(actor: ReturnType<typeof requireRicherActor>, productId: string | undefined | null, portfolioId: string | undefined | null, customerGroupId?: string | null, customerPartyId?: string | null) {
    let resolvedGroupId = customerGroupId ?? null
    if (portfolioId) {
      const portfolio = (await repository.listBusinessPortfolios(actor)).find(row => row.id === portfolioId)
      if (!portfolio) throw new HttpError(400, '请选择启用的业务组')
      resolvedGroupId = portfolio.customerGroupId
    }
    return [
      ...(productId ? [{ sourceTable: 'products' as const, sourceRecordId: productId }] : []),
      ...(resolvedGroupId ? [{ sourceTable: 'customer_groups' as const, sourceRecordId: resolvedGroupId }] : []),
      ...(customerPartyId ? [{ sourceTable: 'parties' as const, sourceRecordId: customerPartyId }] : []),
    ]
  }
  function contractReferenceSources(input: { ownEntityId?: string | null; partyId?: string | null; productIds?: string[] }) {
    return [
      ...(input.ownEntityId ? [{ sourceTable: 'own_entities' as const, sourceRecordId: input.ownEntityId }] : []),
      ...(input.partyId ? [{ sourceTable: 'parties' as const, sourceRecordId: input.partyId }] : []),
      ...(input.productIds ?? []).map(sourceRecordId => ({ sourceTable: 'products' as const, sourceRecordId })),
    ]
  }
  function localSettings(value: unknown, allowed: readonly string[]) {
    const body = objectValue(value)
    if (!Object.keys(body).length) throw new HttpError(400, '请至少提供一项业务配置')
    if (Object.keys(body).some(key => !allowed.includes(key))) throw new HttpError(400, '只能修改本地业务配置字段')
    return body
  }
  router.get('/bootstrap', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const manageMasterData = canManageMasterData(actor)
    const settle = canSettle(actor)
    const [recognizeContracts, recognitionSettings] = await Promise.all([
      request.readonlyPreview ? false : recognitionIsConfigured(contractRecognizer),
      request.readonlyPreview ? undefined : apiSettingsStore?.getStatus(),
    ])
    let bootstrapEtag: string | undefined
    if (!request.readonlyPreview && typeof repository.getBootstrapWatermark === 'function') {
      const watermark = await repository.getBootstrapWatermark()
      bootstrapEtag = `W/"${createHash('sha256')
        .update(JSON.stringify([
          actor,
          recognizeContracts,
          recognitionSettings ? { provider: recognitionSettings.provider, model: recognitionSettings.model } : null,
          watermark,
        ]))
        .digest('base64url')
        .slice(0, 27)}"`
      if (etagMatchesHeader(request.get('if-none-match'), bootstrapEtag)) {
        response.setHeader('Cache-Control', 'private, no-cache')
        response.vary('Cookie')
        response.setHeader('ETag', bootstrapEtag)
        response.status(304).end()
        return
      }
    }
    if (!request.readonlyPreview) {
      await repository.ensureExternalDataSynced?.({ scope: 'all' })
    }
    const [businessPortfolios, reminderSettlements] = await Promise.all([
      repository.listBusinessPortfolios(actor, { readonlyPreview: request.readonlyPreview }),
      repository.listReminderSettlements(actor),
    ])
    const manageContracts = hasRicherPermission(actor, 'contracts.manage')
    const createBusinessPortfolios = hasRicherPermission(actor, 'deals.manage')
    const assignDealOwners = hasRicherPermission(actor, 'deals.assign_owner')
    const manageApiSettings = hasRicherPermission(actor, 'system.api_settings.manage')
    const viewAudit = hasRicherPermission(actor, 'system.audit.read')
    const globalReporting = isGlobalReader(actor)
    sendConditionalJson(request, response, { actor, capabilities: { manageMasterData, createCustomers: hasRicherPermission(actor, 'master_data.customer_groups.create'), createParties: hasRicherPermission(actor, 'master_data.parties.create'), createProducts: hasRicherPermission(actor, 'master_data.products.create'), createDeals: hasRicherPermission(actor, 'deals.manage'), createBusinessPortfolios, manageBusinessPortfolios: createBusinessPortfolios && assignDealOwners, assignDealOwners, recordExecutions: hasRicherPermission(actor, 'executions.record'), recordFreight: hasRicherPermission(actor, 'freight.record'), manageContracts, manageApiSettings, contractVisionInput: Boolean(contractVisionPreparer), recognizeContracts: Boolean(manageContracts && recognizeContracts), recognizeContractFiles: Boolean(manageContracts && recognizeContracts && contractVisionPreparer), uploadDocuments: hasRicherPermission(actor, 'documents.upload'), settle, rebuildReporting: hasRicherPermission(actor, 'reporting.rebuild'), viewAudit, globalReporting }, businessPortfolios, reminderSettlements, contractRecognition: recognitionSettings ? { provider: recognitionSettings.provider, model: recognitionSettings.model } : null, currencies: ['CNY', 'USD', 'HKD', 'EUR'], taxBasisRequired: true }, { readonlyPreview: request.readonlyPreview, etag: bootstrapEtag })
  })
  router.get('/settings/api', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'system.api_settings.manage')) throw new HttpError(403, '只有 Richer 管理员可以查看 API 设置')
    if (!apiSettingsStore) throw new HttpError(503, 'Richer API 设置暂不可用')
    response.json({ apiSettings: await apiSettingsStore.getStatus() })
  })
  router.patch('/settings/api/qwen', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'system.api_settings.manage')) throw new HttpError(403, '只有 Richer 管理员可以修改 API 设置')
    if (!apiSettingsStore) throw new HttpError(503, 'Richer API 设置暂不可用')
    const apiSettings = await apiSettingsStore.updateQwen(parseApiSettingsUpdate(request.body), actor.authUserId)
    await repository.recordAudit('api_settings.updated', 'system_setting', 'qwen', actor)
    response.json({ apiSettings })
  })
  router.post('/settings/api/qwen/test', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'system.api_settings.manage')) throw new HttpError(403, '只有 Richer 管理员可以测试 API 设置')
    if (!apiSettingsStore) throw new HttpError(503, 'Richer API 设置暂不可用')
    response.json({ connection: await apiSettingsStore.testQwen(parseApiSettingsUpdate(request.body)) })
  })
  router.get('/profiles', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '业务负责人分配仅限 Richer 管理员或财务')
    if (!profiles) throw new HttpError(503, 'Richer 负责人目录暂不可用')
    sendConditionalJson(request, response, { profiles: (await profiles.listActive()).filter(({ role }) => role === 'sales').map(({ authUserId, displayName, role }) => ({ authUserId, displayName, role })) }, { readonlyPreview: request.readonlyPreview })
  })
  router.get('/parties', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { parties: await repository.listParties(requireRicherActor(request), { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/parties', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料') })
  router.patch('/parties/:id/business-settings', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const id = requiredString(request.params.id, 'id'); const body = localSettings(request.body, ['roles', 'customerGroupId', 'contactName', 'contactPhone', 'status']); response.json({ party: await repository.updatePartyBusinessSettings(id, parsePartyBusinessSettings(body), actor) }) })
  router.patch('/parties/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改') })
  router.delete('/parties/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，不能在 Richer 删除') })
  router.get('/customer-titles', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); sendConditionalJson(request, response, { customerTitles: (await repository.listCustomerTitles(actor)).map(({ id, customerPartyId, name, status }) => ({ id, customerPartyId, name, status })) }, { readonlyPreview: request.readonlyPreview }) })
  router.delete('/customer-titles/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); await repository.deleteCustomerTitle(requiredString(request.params.id, 'id'), actor); response.status(204).end() })
  router.get('/customer-groups', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { customerGroups: await repository.listCustomerGroups(requireRicherActor(request), { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/customer-groups', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料') })
  router.patch('/customer-groups/:id/business-settings', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const id = requiredString(request.params.id, 'id'); const body = localSettings(request.body, ['status']); response.json({ customerGroup: await repository.updateCustomerGroupBusinessSettings(id, parseCustomerGroupBusinessSettings(body), actor) }) })
  router.patch('/customer-groups/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改') })
  router.delete('/customer-groups/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，不能在 Richer 删除') })
  router.get('/business-portfolios', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { businessPortfolios: await repository.listBusinessPortfolios(requireRicherActor(request), { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/business-portfolios', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限'); response.status(201).json({ businessPortfolio: await repository.createBusinessPortfolio(parseBusinessPortfolio(request.body), actor) }) })
  router.patch('/business-portfolios/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限'); if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '只有 Richer 管理员或财务可以管理业务组'); response.json({ businessPortfolio: await repository.updateBusinessPortfolio(requiredString(request.params.id, 'id'), parseBusinessPortfolioUpdate(request.body), actor) }) })
  router.delete('/business-portfolios/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限'); if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '只有 Richer 管理员或财务可以管理业务组'); await repository.deleteBusinessPortfolio(requiredString(request.params.id, 'id'), actor); response.status(204).end() })
  router.get('/categories', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { categories: await repository.listCategories(requireRicherActor(request)) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/categories', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const body = objectValue(request.body); response.status(201).json({ category: await repository.createCategory(stringValue(body.name, 'name', { max: 120 })!, actor) }) })
  router.patch('/categories/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const body = objectValue(request.body); response.json({ category: await repository.updateCategory(requiredString(request.params.id, 'id'), stringValue(body.name, 'name', { max: 120 })!, enumValue(body.status, 'status', ['active', 'inactive'] as const), actor) }) })
  router.delete('/categories/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); await repository.deleteCategory(requiredString(request.params.id, 'id'), actor); response.status(204).end() })
  router.get('/own-entities', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { ownEntities: await repository.listOwnEntities(requireRicherActor(request), { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/own-entities', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料') })
  router.patch('/own-entities/:id/business-settings', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const id = requiredString(request.params.id, 'id'); const body = localSettings(request.body, ['status']); response.json({ ownEntity: await repository.updateOwnEntityBusinessSettings(id, parseOwnEntityBusinessSettings(body), actor) }) })
  router.patch('/own-entities/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改') })
  router.delete('/own-entities/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，不能在 Richer 删除') })
  router.get('/products', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { products: await repository.listProducts(requireRicherActor(request), { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/products', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请先在资料中心新增，再配置 Richer 业务资料') })
  router.patch('/products/:id/business-settings', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireMasterData(actor); const id = requiredString(request.params.id, 'id'); const body = localSettings(request.body, ['categoryId', 'status']); response.json({ product: await repository.updateProductBusinessSettings(id, parseProductBusinessSettings(body), actor) }) })
  router.patch('/products/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，请在资料中心修改') })
  router.delete('/products/:id', async () => { throw new HttpError(409, '共同资料已由 Folio 维护，不能在 Richer 删除') })
  router.get('/trade-deals', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const [tradeDeals, legalContracts, contractLinks] = await Promise.all([
      repository.listDeals(actor),
      repository.listLegalContracts(actor, undefined, { readonlyPreview: request.readonlyPreview }),
      repository.listContractLinks(actor),
    ])
    const closureStatuses = deriveContractClosureStatuses(tradeDeals.map(deal => deal.id), legalContracts, contractLinks)
    sendConditionalJson(request, response, {
      tradeDeals: tradeDeals.map((tradeDeal) => ({
        ...tradeDeal,
        contractClosureStatus: closureStatuses.get(tradeDeal.id)!,
      })),
    }, { readonlyPreview: request.readonlyPreview })
  })
  router.get('/trade-deals/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const id = requiredString(request.params.id, 'id')
    const [tradeDeal, legalContracts, contractLinks] = await Promise.all([
      repository.getDeal(id, actor),
      repository.listLegalContracts(actor, id, { readonlyPreview: request.readonlyPreview }),
      repository.listContractLinks(actor, id),
    ])
    if (!tradeDeal) throw new HttpError(404, '业务不存在')
    sendConditionalJson(request, response, { tradeDeal: { ...tradeDeal, contractClosureStatus: deriveContractClosureStatus(id, legalContracts, contractLinks) } }, { readonlyPreview: request.readonlyPreview })
  })
  router.post('/trade-deals', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限')
    const input = parseDeal(request.body)
    if (hasRicherPermission(actor, 'deals.assign_owner')) {
      if (!input.ownerAuthUserId) throw new HttpError(400, '管理员或财务创建业务时必须指定业务负责人')
      if (!profiles) throw new HttpError(503, 'Richer 负责人目录暂不可用')
      const owner = await profiles.getByAuthUserId(input.ownerAuthUserId)
      if (!owner || owner.status !== 'active' || owner.role !== 'sales') throw new HttpError(400, '业务负责人必须是启用的 Richer 业务员')
    }
    input.folioReferences = await mergeFolioReferenceSnapshots(folioReferences, undefined, await dealReferenceSources(actor, input.productId, input.businessPortfolioId, input.customerGroupId, input.customerPartyId), 'initial')
    response.status(201).json({ tradeDeal: await repository.createDeal(input, actor) })
  })
  router.patch('/trade-deals/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限')
    const input = parseDealUpdate(request.body)
    if (input.ownerAuthUserId !== undefined) {
      if (!hasRicherPermission(actor, 'deals.assign_owner')) throw new HttpError(403, '业务负责人变更仅限 Richer 管理员或财务')
      if (!profiles) throw new HttpError(503, 'Richer 负责人目录暂不可用')
      const owner = await profiles.getByAuthUserId(input.ownerAuthUserId)
      if (!owner || owner.status !== 'active' || owner.role !== 'sales') throw new HttpError(400, '业务负责人必须是启用的 Richer 业务员')
    }
    const id = requiredString(request.params.id, 'id')
    const current = await repository.getDeal(id, actor)
    if (!current) throw new HttpError(404, '业务不存在')
    const productChanged = input.productId !== undefined && input.productId !== current.productId
    const nextPortfolio = input.businessPortfolioId === undefined ? undefined : (await repository.listBusinessPortfolios(actor)).find(item => item.id === input.businessPortfolioId)
    if (nextPortfolio && current.customerGroupId && nextPortfolio.customerGroupId !== current.customerGroupId) throw new HttpError(409, '业务只能移动到同一客户集团的业务组')
    const customerGroupChanged = Boolean((nextPortfolio && nextPortfolio.customerGroupId !== current.customerGroupId) || (input.customerGroupId && input.customerGroupId !== current.customerGroupId))
    const partyChanged = input.customerPartyId !== undefined && input.customerPartyId !== current.customerPartyId
    if (productChanged || customerGroupChanged || partyChanged) {
      const productId = input.productId ?? current.productId
      const portfolioId = input.businessPortfolioId ?? current.businessPortfolioId
      const groupId = nextPortfolio?.customerGroupId ?? input.customerGroupId ?? current.customerGroupId
      const customerPartyId = input.customerPartyId === undefined ? current.customerPartyId : input.customerPartyId
      input.folioReferences = await mergeFolioReferenceSnapshots(folioReferences, current.folioReferences, await dealReferenceSources(actor, productId, portfolioId, groupId, customerPartyId), 'reselect', await dealReferenceSources(actor, current.productId, current.businessPortfolioId, current.customerGroupId, current.customerPartyId))
    }
    response.json({ tradeDeal: await repository.updateDeal(id, input, actor) })
  })
  router.delete('/trade-deals/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限')
    await repository.deleteDeal(requiredString(request.params.id, 'id'), actor)
    response.status(204).end()
  })
  router.post('/trade-deals/:id/archive', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'deals.manage', '没有 Richer 业务维护权限')
    response.json({ tradeDeal: await repository.archiveDeal(requiredString(request.params.id, 'id'), actor) })
  })
  router.get('/executions', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { executions: await repository.listExecutions(requireRicherActor(request), typeof request.query.dealId === 'string' ? request.query.dealId : undefined, { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/executions', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'executions.record', '没有 Richer 订单登记权限'); response.status(201).json({ execution: await repository.createExecution(parseExecution(request), actor) }) })
  router.get('/freight-orders', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { freightOrders: await repository.listFreight(requireRicherActor(request)) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/freight-orders', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'freight.record', '没有 Richer 运费登记权限'); const input = parseFreight(request); input.folioReferences = await resolveFolioReferences([{ sourceTable: 'parties', sourceRecordId: input.carrierPartyId }], 'initial'); response.status(201).json({ freightOrder: await repository.createFreight(input, actor) }) })
  router.get('/fulfillment/overview', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    sendConditionalJson(request, response, { overview: await repository.getFulfillmentOverview(actor, { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview })
  })
  router.post('/fulfillment/sync', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'executions.record') && !hasRicherPermission(actor, 'contracts.manage')) {
      throw new HttpError(403, '没有 Richer 履约同步与计价权限')
    }
    const body = request.body && typeof request.body === 'object' ? (request.body as Record<string, unknown>) : {}
    const input: SyncPactaFulfillmentsInput = {
      folioContractId: stringValue(body.folioContractId, 'folioContractId', { required: false, max: 120 }),
      vehicleGroupId: stringValue(body.vehicleGroupId, 'vehicleGroupId', { required: false, max: 120 }),
    }
    const result = await repository.syncPactaFulfillments(input, actor)
    response.json({ result })
  })
  router.post('/fulfillment/vehicle-groups/:vehicleGroupId/freight', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'freight.record', '没有 Richer 运费登记权限')
    const vehicleGroupId = requiredString(request.params.vehicleGroupId, 'vehicleGroupId')
    const input = parseVehicleFreight(request, vehicleGroupId)
    input.folioReferences = await resolveFolioReferences([{ sourceTable: 'parties', sourceRecordId: input.carrierPartyId }], 'initial')
    response.status(201).json({ freightOrder: await repository.allocateVehicleGroupFreight(input, actor) })
  })
  router.post('/fulfillment/executions/:id/resolve-variance', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (!hasRicherPermission(actor, 'contracts.manage') && !canSettle(actor)) {
      throw new HttpError(403, '没有 Richer 途损特殊单登记权限')
    }
    const body = objectValue(request.body)
    const input = parseResolveVariance(body)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: 'supporting' as const,
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const resolved = await repository.resolveExecutionVariance(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      response.status(201).json(resolved)
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.patch('/legal-contracts/:id/quota-deduction-basis', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const quotaDeductionBasis = enumValue(body.quotaDeductionBasis, 'quotaDeductionBasis', QUOTA_DEDUCTION_BASES)
    response.json({ legalContract: await repository.updateContractQuotaDeductionBasis(requiredString(request.params.id, 'id'), quotaDeductionBasis, actor) })
  })
  router.get('/legal-contracts', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { legalContracts: await repository.listLegalContracts(requireRicherActor(request), typeof request.query.dealId === 'string' ? request.query.dealId : undefined, { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview }))
  router.get('/contract-links', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { contractLinks: await repository.listContractLinks(requireRicherActor(request), typeof request.query.dealId === 'string' ? request.query.dealId : undefined) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/contract-links', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    response.status(201).json({ contractLink: await repository.createContractLink({ purchaseContractId: stringValue(body.purchaseContractId, 'purchaseContractId')!, saleContractId: stringValue(body.saleContractId, 'saleContractId')! }, actor) })
  })
  router.delete('/contract-links/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    await repository.deleteContractLink(requiredString(request.params.id, 'id'), actor)
    response.status(204).end()
  })
  router.get('/other-costs', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { otherCosts: await repository.listOtherCosts(requireRicherActor(request), {
    dealId: typeof request.query.dealId === 'string' ? request.query.dealId : undefined,
    contractId: typeof request.query.contractId === 'string' ? request.query.contractId : undefined,
    contractLinkId: typeof request.query.contractLinkId === 'string' ? request.query.contractLinkId : undefined,
  }) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/contract-links/:id/other-costs', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseOtherCost(request)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    if (input.entryType === 'actual' && !base64) throw new HttpError(400, '登记实际成本必须上传对账单或费用凭证')
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: 'supporting' as const,
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const result = await repository.createOtherCost(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      if (result.replayed && stored) {
        await storage.remove(stored.storageKey)
        stored = undefined
      }
      response.status(201).json({ otherCost: result.otherCost })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/other-costs/:id/reconcile', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseOtherCostReconciliation(request)
    const base64 = stringValue(body.base64, 'base64', { max: 14_000_000 })!
    const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!
    const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined = await storage.save({ base64, mimeType })
    try {
      const result = await repository.reconcileOtherCost(requiredString(request.params.id, 'id'), input, actor, { fileName, mimeType, documentKind: 'supporting', ...stored })
      if (result.replayed) {
        await storage.remove(stored.storageKey)
        stored = undefined
      }
      response.json({ otherCost: result.otherCost })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/trade-deals/:id/other-costs', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseOtherCost(request)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    if (input.entryType === 'actual' && !base64) throw new HttpError(400, '登记实际成本必须上传对账单或费用凭证')
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: 'supporting' as const,
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const result = await repository.createDealOtherCost(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      if (result.replayed && stored) {
        await storage.remove(stored.storageKey)
        stored = undefined
      }
      response.status(201).json({ otherCost: result.otherCost })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/legal-contracts/:id/other-costs', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseOtherCost(request)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    if (input.entryType === 'actual' && !base64) throw new HttpError(400, '登记实际成本必须上传对账单或费用凭证')
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: 'supporting' as const,
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const result = await repository.createContractOtherCost(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      if (result.replayed && stored) {
        await storage.remove(stored.storageKey)
        stored = undefined
      }
      response.status(201).json({ otherCost: result.otherCost })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.patch('/legal-contracts/:id/deal', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const dealId = body.dealId === null || body.dealId === '' || body.dealId === undefined
      ? null
      : stringValue(body.dealId, 'dealId', { max: 120 })!
    response.json({ legalContract: await repository.assignLegalContractDeal(requiredString(request.params.id, 'id'), dealId, actor) })
  })
  router.get('/legal-contracts/by-sha256/:sha256', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const sha256 = requiredString(request.params.sha256, 'sha256')
    response.json({ duplicate: await repository.findContractByFileSha256(sha256, actor) })
  })
  router.put('/legal-contracts/:id/lines', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const lines = parseContractLines(body.lines)
    const mode = body.mode === undefined ? 'quote_update' : enumValue(body.mode, 'mode', ['replace', 'quote_update'] as const)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: (body.documentKind === undefined ? 'quotation' : enumValue(body.documentKind, 'documentKind', ['quotation', 'addendum', 'main_contract', 'supporting'] as const)) as 'quotation' | 'addendum' | 'main_contract' | 'supporting',
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const legalContract = await repository.upsertContractLines(requiredString(request.params.id, 'id'), lines, actor, {
        mode,
        sourceDocument: document && stored ? { ...document, ...stored } : undefined,
      })
      if (stored) await storage.mirrorToFolio?.(stored.storageKey)
      response.json({ legalContract })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/contract-recognitions', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    if (!await recognitionIsConfigured(contractRecognizer)) throw new HttpError(503, '千问合同识别尚未配置')
    if (!contractRecognizer) throw new HttpError(503, '千问合同识别尚未配置')
    const body = objectValue(request.body)
    const dealId = stringValue(body.dealId, 'dealId', { required: false, max: 120 })
    const direction = enumValue(body.direction, 'direction', ['purchase', 'sale'] as const)
    const documentType = (body.documentType === undefined ? 'contract' : enumValue(body.documentType, 'documentType', ['contract', 'addendum', 'quotation', 'order'] as const)) as ContractRecognitionDocumentType
    const providedText = stringValue(body.contractText, 'contractText', { required: false, max: 60_000 })
    let base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    let fileName = stringValue(body.fileName, 'fileName', { required: false, max: 255 })
    let mimeType = body.mimeType === undefined ? undefined : enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
    const draftId = stringValue(body.draftId, 'draftId', { required: false, max: 120 })
    const attachmentId = stringValue(body.attachmentId, 'attachmentId', { required: false, max: 120 })
    if (Boolean(draftId) !== Boolean(attachmentId)) throw new HttpError(400, 'draftId 与 attachmentId 必须同时提供')
    const inputCount = Number(Boolean(providedText)) + Number(Boolean(base64)) + Number(Boolean(draftId))
    if (inputCount !== 1) throw new HttpError(400, '请使用草稿附件、上传一个合同文件，或粘贴合同文字三者之一')
    if (dealId) {
      const deal = await repository.getDeal(dealId, actor)
      if (!deal) throw new HttpError(404, '业务不存在')
      if (direction === 'sale' && !deal.customerGroupId && !deal.customerPartyId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能识别销售合同')
    }
    if (providedText && providedText.length < 20) throw new HttpError(400, 'contractText 至少需要 20 个字符')
    if (draftId && attachmentId) {
      if (!loadDraftRecognitionFile) throw new HttpError(503, '草稿附件识别暂不可用')
      const loaded = await loadDraftRecognitionFile(actor, { draftId, attachmentId, dealId })
      base64 = loaded.base64
      fileName = loaded.fileName
      mimeType = loaded.mimeType
    }
    let documentImages: Awaited<ReturnType<ContractVisionPreparer['prepare']>>['images'] | undefined
    let input: { method: 'provided_text' | 'qwen_vision'; pagesProcessed: number; pagesTotal: number } = { method: 'provided_text', pagesProcessed: 0, pagesTotal: 0 }
    if (base64) {
      if (!contractVisionPreparer) throw new HttpError(503, '合同视觉输入尚未配置')
      if (!fileName || !mimeType) throw new HttpError(400, '合同文件名和类型不能为空')
      if (Buffer.byteLength(base64, 'base64') > MAX_CONTRACT_RECOGNITION_FILE_BYTES) throw new HttpError(413, '合同识别文件不能超过 10 MB')
      const file = validatedDocument({ base64, mimeType })
      const visual = await contractVisionPreparer.prepare({ data: file, mimeType, fileName })
      documentImages = visual.images
      input = { method: 'qwen_vision', pagesProcessed: visual.pagesProcessed, pagesTotal: visual.pagesTotal }
    }
    const [ownEntities, parties, visibleDeals] = await Promise.all([repository.listOwnEntities(actor), repository.listParties(actor), repository.listDeals(actor)])
    const recognition = await contractRecognizer.recognize({
      direction,
      documentType,
      contractText: providedText,
      documentImages,
      ownEntityCandidates: ownEntities.filter((row) => row.status === 'active').map((row) => ({ name: row.name, taxId: row.taxId })),
    })
    const aligned = alignRecognitionWithOwnEntities(recognition.fields, ownEntities)
    const matches = recognitionMatches(direction, aligned.fields, ownEntities, parties)
    const matchedParty = matches.partyId ? parties.find(p => p.id === matches.partyId) : undefined
    const suggestedDealIds = matchedParty?.customerGroupId
      ? visibleDeals.filter(d => d.status === 'active' && d.customerGroupId === matchedParty.customerGroupId).map(d => d.id)
      : []
    response.json({ recognition: { ...recognition, fields: aligned.fields, dealId: dealId ?? null, direction, documentType, input, matches: { ownEntityId: matches.ownEntityId, partyId: matches.partyId, partyMatchStatus: matches.partyMatchStatus, suggestedDealIds }, warnings: [...new Set([...recognition.warnings, ...(documentImages ? ['视觉模型证据来自合同页面，回填前请对照原件核对'] : []), ...(aligned.corrected ? ['已根据自有主体资料校正签约双方'] : []), ...matches.warnings])] } })
  })
  router.post('/legal-contracts', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限'); const input = parseLegalContract(request.body); input.folioReferences = await resolveFolioReferences(contractReferenceSources(input), 'initial'); response.status(201).json({ legalContract: await repository.createLegalContract(input, actor) }) })
  router.patch('/legal-contracts/:id', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限'); const id = requiredString(request.params.id, 'id'); const input = parseDraftLegalContract(request.body); const current = (await repository.listLegalContracts(actor)).find(row => row.id === id); if (!current) throw new HttpError(404, '法律合同不存在'); const revision = current.revisions.find(row => row.revisionNumber === current.currentRevision); const changed = (input.ownEntityId !== undefined && input.ownEntityId !== current.ownEntityId) || (input.partyId !== undefined && input.partyId !== current.partyId) || (input.productIds !== undefined && JSON.stringify(input.productIds) !== JSON.stringify(current.productIds)); input.folioReferences = changed ? await mergeFolioReferenceSnapshots(folioReferences, revision?.folioReferences, contractReferenceSources({ ownEntityId: input.ownEntityId ?? current.ownEntityId, partyId: input.partyId ?? current.partyId, productIds: input.productIds ?? current.productIds }), 'reselect', contractReferenceSources({ ownEntityId: current.ownEntityId, partyId: current.partyId, productIds: current.productIds })) : revision?.folioReferences; response.json({ legalContract: await repository.updateDraftLegalContract(id, input, actor) }) })
  router.post('/legal-contracts/:id/revisions', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限'); const body = objectValue(request.body); const input = parseContractRevision(body); if (input.amendmentType === 'termination') requireSettlement(actor)
    const contractId = requiredString(request.params.id, 'id')
    const current = (await repository.listLegalContracts(actor)).find(row => row.id === contractId)
    if (!current) throw new HttpError(404, '法律合同不存在')
    const currentRevision = current.revisions.find(row => row.revisionNumber === current.currentRevision)
    const changed = (input.ownEntityId !== undefined && input.ownEntityId !== current.ownEntityId) || (input.partyId !== undefined && input.partyId !== current.partyId) || (input.productIds !== undefined && JSON.stringify(input.productIds) !== JSON.stringify(current.productIds))
    input.folioReferences = changed ? await mergeFolioReferenceSnapshots(folioReferences, currentRevision?.folioReferences, contractReferenceSources({ ownEntityId: input.ownEntityId ?? current.ownEntityId, partyId: input.partyId ?? current.partyId, productIds: input.productIds ?? current.productIds }), 'reselect', contractReferenceSources({ ownEntityId: current.ownEntityId, partyId: current.partyId, productIds: current.productIds })) : currentRevision?.folioReferences
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    const documentKind = body.documentKind === undefined ? 'main_contract' : enumValue(body.documentKind, 'documentKind', ['main_contract', 'quotation', 'addendum'] as const)
    if (input.amendmentType === 'content_update' && !base64) throw new HttpError(400, '内容变更必须上传报价单、补充协议或新版合同主件')
    if (!base64) { response.status(201).json({ legalContract: await repository.reviseLegalContract(contractId, input, actor) }); return }
    const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!; const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
    const stored = await storage.save({ base64, mimeType })
    try {
      const legalContract = await repository.reviseLegalContract(contractId, input, actor, { fileName, mimeType, documentKind, ...stored })
      await storage.mirrorToFolio?.(stored.storageKey)
      response.status(201).json({ legalContract })
    } catch (error) {
      await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/legal-contracts/:id/execution-bases', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseExecutionBasis(body)
    const base64 = stringValue(body.base64, 'base64', { max: 14_000_000 })!
    const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!
    const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
    const documentKind = input.sourceType === 'contract' ? 'main_contract' : input.sourceType === 'confirmed_order' ? 'order' : input.sourceType
    const stored = await storage.save({ base64, mimeType })
    try {
      const executionBasis = await repository.createExecutionBasis(requiredString(request.params.id, 'id'), input, actor, { fileName, mimeType, documentKind, ...stored })
      response.status(201).json({ executionBasis })
    } catch (error) {
      await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.patch('/execution-bases/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    const body = objectValue(request.body)
    const input = parseExecutionBasis(body)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? (() => {
        const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!
        const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
        return { fileName, mimeType, documentKind: input.sourceType === 'contract' ? 'main_contract' as const : input.sourceType === 'confirmed_order' ? 'order' as const : input.sourceType }
      })() : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const executionBasis = await repository.updateExecutionBasis(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      response.json({ executionBasis })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/legal-contracts/:id/legal-events', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requireSettlement(actor)
    const body = objectValue(request.body)
    const input = parseContractLegalEvent(body)
    const base64 = stringValue(body.base64, 'base64', { max: 14_000_000 })!
    const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!
    const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const)
    const stored = await storage.save({ base64, mimeType })
    try {
      const legalEvent = await repository.createContractLegalEvent(requiredString(request.params.id, 'id'), input, actor, { fileName, mimeType, documentKind: 'supporting', ...stored })
      response.status(201).json({ legalEvent })
    } catch (error) {
      await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/legal-contracts/:id/amount-items', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requireSettlement(actor)
    const body = objectValue(request.body)
    const input = parseContractAmountItem(body)
    const base64 = stringValue(body.base64, 'base64', { required: false, max: 14_000_000 })
    let stored: Awaited<ReturnType<DocumentStorage['save']>> | undefined
    try {
      const document = base64 ? {
        fileName: stringValue(body.fileName, 'fileName', { max: 255 })!,
        mimeType: enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const),
        documentKind: 'supporting' as const,
      } : undefined
      if (base64 && document) stored = await storage.save({ base64, mimeType: document.mimeType })
      const amountItem = await repository.createContractAmountItem(requiredString(request.params.id, 'id'), input, actor, document && stored ? { ...document, ...stored } : undefined)
      response.status(201).json({ amountItem })
    } catch (error) {
      if (stored) await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.post('/legal-contracts/:id/activate', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); response.json({ legalContract: await repository.activateLegalContract(requiredString(request.params.id, 'id'), actor) }) })
  router.post('/legal-contracts/:id/deactivate', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); response.json({ legalContract: await repository.deactivateLegalContract(requiredString(request.params.id, 'id'), actor) }) })
  router.delete('/legal-contracts/:id', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requirePermission(actor, 'contracts.manage', '没有 Richer 合同维护权限')
    await repository.deleteLegalContract(requiredString(request.params.id, 'id'), actor)
    await runPendingDocumentCleanup(repository, storage)
    response.status(204).end()
  })
  router.get('/settlement-periods', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { settlementPeriods: await repository.listSettlementPeriods(requireRicherActor(request)) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/settlement-periods', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); response.status(201).json({ settlementPeriod: await repository.createSettlementPeriod(parseSettlementPeriod(request.body), actor) }) })
  router.post('/settlement-periods/:id/review', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); response.json({ settlementPeriod: await repository.markSettlementUnderReview(requiredString(request.params.id, 'id'), actor) }) })
  router.post('/settlement-periods/:id/confirm', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); response.json({ settlementPeriod: await repository.confirmSettlement(requiredString(request.params.id, 'id'), parseConfirm(request), actor) }) })
  router.post('/settlement-periods/:id/reopen', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); const body = objectValue(request.body); response.json({ settlementPeriod: await repository.reopenSettlement(requiredString(request.params.id, 'id'), stringValue(body.reason, 'reason', { max: 500 })!, actor) }) })
  router.post('/settlement-periods/:id/adjustments', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requireSettlement(actor); const body = objectValue(request.body); response.status(201).json({ settlementPeriod: await repository.addAdjustment(requiredString(request.params.id, 'id'), { executionId: stringValue(body.executionId, 'executionId')!, amount: decimalString(body.amount, 'amount', 2), reason: stringValue(body.reason, 'reason', { max: 500 })! }, actor) }) })
  router.get('/trade-deals/:id/verified-profit-declarations', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    const month = typeof request.query.month === 'string' ? request.query.month : undefined
    const currency = request.query.currency === undefined ? undefined : enumValue(request.query.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const)
    response.json({ declarations: await repository.listVerifiedProfitDeclarations(actor, { dealId: requiredString(request.params.id, 'id'), month, currency }) })
  })
  router.get('/trade-deals/:id/verified-profit-review', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requireSettlement(actor)
    response.json({ review: await repository.verifiedProfitReview(requiredString(request.params.id, 'id'), {
      month: requiredString(request.query.month, 'month'),
      currency: enumValue(request.query.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
    }, actor) })
  })
  router.post('/trade-deals/:id/verified-profit-declarations', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    requireSettlement(actor)
    response.status(201).json({ declaration: await repository.createVerifiedProfitDeclaration(requiredString(request.params.id, 'id'), parseVerifiedProfitDeclaration(request), actor) })
  })
  router.get('/documents', async (request: RicherAuthenticatedRequest, response) => sendConditionalJson(request, response, { documents: await repository.listDocuments(requireRicherActor(request)) }, { readonlyPreview: request.readonlyPreview }))
  router.post('/documents', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request); const body = objectValue(request.body)
    requirePermission(actor, 'documents.upload', '没有 Richer 附件上传权限')
    const fileName = stringValue(body.fileName, 'fileName', { max: 255 })!; const mimeType = enumValue(body.mimeType, 'mimeType', ['application/pdf', 'image/png', 'image/jpeg'] as const); const base64 = stringValue(body.base64, 'base64', { max: 14_000_000 })!; const linkedType = enumValue(body.linkedType, 'linkedType', ['party', 'trade_deal', 'execution', 'settlement_period', 'legal_contract'] as const); const linkedId = stringValue(body.linkedId, 'linkedId')!; const documentKind = body.documentKind === undefined ? undefined : enumValue(body.documentKind, 'documentKind', ['main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement'] as const); const replacesDocumentId = stringValue(body.replacesDocumentId, 'replacesDocumentId', { required: false }); const changeReason = stringValue(body.changeReason, 'changeReason', { required: false, max: 500 })
    await repository.assertDocumentTarget(linkedType, linkedId, actor)
    const stored = await storage.save({ base64, mimeType })
    try {
      const document = await repository.insertDocument({ fileName, mimeType, linkedType, linkedId, ownerAuthUserId: actor.authUserId, documentKind, replacesDocumentId, changeReason, ...stored }, actor)
      if (linkedType === 'legal_contract') await storage.mirrorToFolio?.(stored.storageKey)
      response.status(201).json({ document })
    } catch (error) {
      await storage.remove(stored.storageKey).catch(() => undefined)
      throw error
    }
  })
  router.get('/documents/:id/download', async (request: RicherAuthenticatedRequest, response) => {
    const document = await repository.getDocument(requiredString(request.params.id, 'id'), requireRicherActor(request)); if (!document) throw new HttpError(404, '文件不存在或无权访问')
    const file = await storage.read(document.storageKey); response.type(document.mimeType); response.setHeader('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(document.fileName)}`); response.send(file)
  })
  router.get('/reporting/summary', async (request: RicherAuthenticatedRequest, response) => {
    const filters = {
      customerGroupId: typeof request.query.customerGroupId === 'string' ? request.query.customerGroupId : undefined,
      businessPortfolioId: typeof request.query.businessPortfolioId === 'string' ? request.query.businessPortfolioId : undefined,
      dealId: typeof request.query.dealId === 'string' ? request.query.dealId : undefined,
      customerPartyId: typeof request.query.customerPartyId === 'string' ? request.query.customerPartyId : undefined,
      productId: typeof request.query.productId === 'string' ? request.query.productId : undefined,
      tradeType: typeof request.query.tradeType === 'string' ? request.query.tradeType : undefined,
      month: typeof request.query.month === 'string' ? request.query.month : undefined,
    }
    sendConditionalJson(request, response, { summary: await repository.reportingSummary(requireRicherActor(request), filters, { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview })
  })
  router.get('/reporting/contributions', async (request: RicherAuthenticatedRequest, response) => {
    const filters = {
      mode: enumValue(request.query.mode, 'mode', ['estimated', 'verified'] as const),
      dimension: enumValue(request.query.dimension, 'dimension', ['customer_group', 'business_portfolio', 'trade_deal'] as const),
      month: requiredString(request.query.month, 'month'),
      currency: request.query.currency === undefined ? undefined : enumValue(request.query.currency, 'currency', ['CNY', 'USD', 'HKD', 'EUR'] as const),
      customerGroupId: typeof request.query.customerGroupId === 'string' ? request.query.customerGroupId : undefined,
      businessPortfolioId: typeof request.query.businessPortfolioId === 'string' ? request.query.businessPortfolioId : undefined,
      dealId: typeof request.query.dealId === 'string' ? request.query.dealId : undefined,
      customerPartyId: typeof request.query.customerPartyId === 'string' ? request.query.customerPartyId : undefined,
      productId: typeof request.query.productId === 'string' ? request.query.productId : undefined,
    }
    sendConditionalJson(request, response, { report: await repository.contributionReport(requireRicherActor(request), filters, { readonlyPreview: request.readonlyPreview }) }, { readonlyPreview: request.readonlyPreview })
  })
  router.post('/reporting/rebuild', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); requirePermission(actor, 'reporting.rebuild', '没有 Richer 经营报表重建权限'); response.json({ summary: await repository.rebuildReporting(actor) }) })
  router.get('/finance-reminders/settlements', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    sendConditionalJson(request, response, { settlements: await repository.listReminderSettlements(actor) }, { readonlyPreview: request.readonlyPreview })
  })
  router.post('/finance-reminders/settle', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (request.readonlyPreview) throw new HttpError(403, '只读预览模式不能核销收付款提醒')
    requireSettlement(actor)
    const body = objectValue(request.body)
    const reminderKey = stringValue(body.reminderKey, 'reminderKey', { max: 200 })!
    const direction = enumValue(body.direction, 'direction', ['payable', 'receivable'] as const)
    const note = stringValue(body.note, 'note', { required: false, max: 500 }) ?? ''
    const settlement = await repository.settleReminder({ reminderKey, direction, note }, actor)
    response.status(201).json({ settlement })
  })
  router.post('/finance-reminders/unsettle', async (request: RicherAuthenticatedRequest, response) => {
    const actor = requireRicherActor(request)
    if (request.readonlyPreview) throw new HttpError(403, '只读预览模式不能撤回收付款核销')
    requireSettlement(actor)
    const body = objectValue(request.body)
    const reminderKey = stringValue(body.reminderKey, 'reminderKey', { max: 200 })!
    await repository.unsettleReminder(reminderKey, actor)
    response.status(204).end()
  })
  router.get('/audit', async (request: RicherAuthenticatedRequest, response) => { const actor = requireRicherActor(request); if (!hasRicherPermission(actor, 'system.audit.read')) throw new HttpError(403, '只有 Richer 管理员可以查看审计'); sendConditionalJson(request, response, { auditEvents: await repository.listAudit(actor) }, { readonlyPreview: request.readonlyPreview }) })
  return router
}
