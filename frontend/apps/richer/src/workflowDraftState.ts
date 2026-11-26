import { ApiError, type Bootstrap, type RecognitionDocumentType } from './api'
import type { Selection } from './workflowTypes'
import type { InputDraft, InputDraftFormKind } from './inputDraftApi'
import { workflowDraftFieldKeys } from './workflowDraftFieldKeys'

const kinds: Partial<Record<NonNullable<Selection['kind']>, InputDraftFormKind>> = {
  deal: 'trade_deal', dealEdit: 'trade_deal', legalContract: 'legal_contract', contractRevision: 'legal_contract',
  executionBasis: 'execution_basis', execution: 'execution', freight: 'freight', otherCost: 'other_cost', otherCostReconcile: 'other_cost',
  settlement: 'settlement', confirm: 'settlement', document: 'attachment_note', contractFile: 'attachment_note',
}

export const workflowDraftKind = (selection: Selection) => {
  if (selection.kind === 'contractFile') return selection.document ? 'legal_contract' : 'attachment_note'
  return selection.kind ? kinds[selection.kind] ?? null : null
}

export function workflowDraftContext(selection: Selection, form: Record<string, string>, freightExecutionDealIds: string[] = []) {
  const formKind = workflowDraftKind(selection)
  const freightDealIds = [...new Set(freightExecutionDealIds.filter(Boolean))]
  const dealId = (selection.deal?.id ?? selection.contract?.dealId ?? selection.contractLink?.dealId ?? selection.otherCost?.dealId ?? selection.period?.dealId ?? (form.dealId || (selection.kind === 'freight' && freightDealIds.length === 1 ? freightDealIds[0] : ''))) || null
  const target = selection.kind === 'dealEdit' ? selection.deal : selection.kind === 'contractRevision' || selection.kind === 'contractFile' && selection.document ? selection.contract : selection.kind === 'otherCostReconcile' ? selection.otherCost : selection.kind === 'confirm' ? selection.period : undefined
  // A cross-business freight selection stays unscoped here. The service must validate every execution ID;
  // inventing one deal would hide an unauthorized allocation.
  return { formKind, dealId, targetId: target?.id ?? null, baseVersion: selection.inputDraftId ? selection.inputDraftBaseVersion ?? null : target?.updatedAt ?? null }
}

export function workflowDraftFields(input: {
  selection: Selection
  form: Record<string, string>
  productIds: string[]
  selectedGroupContractIds?: string[]
  contractLines?: Array<Record<string, string>>
  confirmedAmounts?: Record<string, string>
  selectedExecutionIds: string[]
  executionOrderDirection: 'purchase' | 'sale'
  documentType: RecognitionDocumentType
  recognizedFields: Record<string, string>
  recognitionAppliedFields: string[]
  embeddedMasterData: Array<Record<string, string>>
}) {
  const kind = workflowDraftKind(input.selection)
  if (!kind) return {}
  const hasPricedLine = Boolean(input.contractLines?.some((line) =>
    line.pricingMode === 'total_amount' ? Boolean(line.totalAmount?.trim()) : Boolean(line.unitPrice?.trim()),
  ))
  const derivedStructure = input.form.documentNature === 'framework'
    ? 'framework'
    : input.contractLines
      ? (hasPricedLine ? 'complete' : 'framework')
      : (input.form.commercialTermsMode === 'framework' ? 'framework' : 'complete')
  const values: Record<string, unknown> = {
    ...input.form,
    workflowKind: input.selection.kind === 'contractFile' && input.selection.document ? 'contractRevision' : input.selection.kind,
    direction: kind === 'legal_contract' ? input.form.contractDirection : input.form.direction,
    productIds: input.productIds,
    ...(input.contractLines ? { contractLines: input.contractLines } : {}),
    contractStructure: derivedStructure,
    executionStartDate: kind === 'legal_contract' ? (input.form.effectiveDate || input.form.start) : input.form.start,
    executionEndDate: kind === 'legal_contract' ? (input.form.expiryDate || input.form.end) : input.form.end,
    validFrom: input.form.start,
    validTo: input.form.end,
    label: input.form.name,
    tradeType: input.form.tradeType === '__custom__' ? (input.form.tradeTypeCustom?.trim() ?? '') : (input.form.tradeType?.trim() ?? ''),
    ...(input.selectedGroupContractIds ? { contractIds: input.selectedGroupContractIds } : {}),
    actualAmount: input.form.amount,
    contractId: input.selection.contract?.id ?? (input.form.settlementContractId || undefined),
    contractLinkId: input.selection.contractLink?.id ?? input.selection.otherCost?.contractLinkId ?? undefined,
    dealId: input.selection.deal?.id ?? input.selection.contract?.dealId ?? input.selection.contractLink?.dealId ?? input.selection.otherCost?.dealId ?? input.form.dealId,
    folioContractId: input.form.folioContractId || undefined,
    otherCostId: input.selection.otherCost?.id,
    directCostsText: input.form.directCosts,
    directCosts: (input.form.directCosts ?? '').split('\n').filter(line => line.trim()).map(line => {
      const separator = line.indexOf('=')
      return { label: separator < 0 ? line : line.slice(0, separator), amount: separator < 0 ? '' : line.slice(separator + 1) }
    }),
    confirmedAmounts: input.confirmedAmounts ?? {},
    selectedExecutionIds: input.selectedExecutionIds,
    executionIds: input.selectedExecutionIds,
    executionOrderDirection: input.executionOrderDirection,
    recognitionDocumentType: input.documentType,
    recognizedFields: Object.entries(input.recognizedFields).map(([field, value]) => ({ field, value })),
    recognitionAppliedFields: input.recognitionAppliedFields,
    embeddedMasterData: input.embeddedMasterData,
    primaryAttachmentId: input.form.primaryAttachmentId,
    linkedType: input.selection.kind === 'contractFile' ? 'legal_contract' : input.form.linkedType,
    linkedId: input.selection.kind === 'contractFile' ? input.selection.contract?.id ?? '' : input.form.linkedId,
    documentKind: input.selection.kind === 'contractFile' ? 'main_contract' : input.form.linkedType === 'settlement_period' ? 'reconciliation_statement' : 'supporting',
    replacesDocumentId: input.selection.document?.id ?? input.form.replacesDocumentId ?? '',
    amendmentType: (input.selection.kind === 'contractFile' || input.selection.kind === 'contractRevision') && input.selection.document ? 'administrative' : input.form.amendmentType,
    revisionDocumentKind: (input.selection.kind === 'contractFile' || input.selection.kind === 'contractRevision') && input.selection.document ? 'main_contract' : input.form.revisionDocumentKind,
  }
  // Drafts accept unfinished strings; only the final submission parses money and dates.
  return Object.fromEntries(workflowDraftFieldKeys[kind].filter(key => values[key] !== undefined).map(key => [key, values[key]]))
}

export function restoreWorkflowForm(draft: InputDraft, current: Record<string, string>) {
  const form = { ...current }
  for (const [key, value] of Object.entries(draft.fields)) if (typeof value === 'string' && key in current) form[key] = value
  const text = (key: string) => typeof draft.fields[key] === 'string' ? draft.fields[key] as string : ''
  if (draft.formKind === 'legal_contract' || draft.formKind === 'execution_basis') {
    form.start = text('executionStartDate') || text('validFrom')
    form.end = text('executionEndDate') || text('validTo')
    if (draft.formKind === 'legal_contract') {
      if (!form.effectiveDate && form.start) form.effectiveDate = form.start
      if (!form.expiryDate && form.end) form.expiryDate = form.end
    }
    form.directCosts = text('directCostsText')
    form.contractPartyId = text('contractPartyId') || text('partyId')
  }
  if (draft.formKind === 'other_cost') { form.name = text('label'); form.amount = text('amount') || text('actualAmount') }
  const embeddedProduct = Array.isArray(draft.fields.embeddedMasterData)
    ? draft.fields.embeddedMasterData.find((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object' && !Array.isArray(item) && (item as Record<string, unknown>).kind === 'product')
    : undefined
  if (embeddedProduct) {
    if (typeof embeddedProduct.name === 'string') form.productName = embeddedProduct.name
    if (typeof embeddedProduct.categoryId === 'string') form.productCategoryId = embeddedProduct.categoryId
    if (typeof embeddedProduct.specification === 'string') form.specification = embeddedProduct.specification
  }
  return form
}

export function selectionFromInputDraft(draft: InputDraft, boot: Bootstrap): Selection {
  const kind = draft.fields.workflowKind as Selection['kind']
  if (!kind || kinds[kind] !== draft.formKind) throw new ApiError('此草稿的录入类型已变化，请联系管理员核对。', 409)
  if (draft.status !== 'editing') throw new ApiError('这份草稿已进入提交流程，请先查询提交结果。', 409)
  const deal = draft.dealId ? boot.deals.find(row => row.id === draft.dealId) : undefined
  if (draft.dealId && !deal) throw new ApiError('草稿关联业务不存在或已无权访问。', 403)
  const string = (key: string) => typeof draft.fields[key] === 'string' ? draft.fields[key] as string : undefined
  const linkedType = string('linkedType')
  const linkedId = string('linkedId')
  const linkedContract = linkedType === 'legal_contract' ? boot.legalContracts.find(row => row.id === linkedId) : undefined
  const linkedPeriod = linkedType === 'settlement_period' ? boot.settlementPeriods.find(row => row.id === linkedId) : undefined
  const contract = boot.legalContracts.find(row => row.id === (kind === 'contractRevision' ? draft.targetId : string('contractId'))) ?? linkedContract
  const period = kind === 'confirm' ? boot.settlementPeriods.find(row => row.id === draft.targetId) : linkedPeriod
  const otherCost = kind === 'otherCostReconcile' ? boot.otherCosts.find(row => row.id === draft.targetId) : undefined
  const contractLink = boot.contractLinks.find(row => row.id === string('contractLinkId'))
  if ((kind === 'contractRevision' || kind === 'executionBasis' || kind === 'contractFile') && !contract || kind === 'confirm' && !period || kind === 'otherCostReconcile' && !otherCost || kind === 'otherCost' && !contractLink && !deal && !contract || kind === 'document' && linkedType === 'settlement_period' && !period || kind === 'document' && linkedType === 'legal_contract' && !contract) throw new ApiError('草稿对应的业务依据已不可用，请刷新后核对。', 409)
  const document = (kind === 'contractFile' || kind === 'contractRevision') && string('replacesDocumentId') ? boot.documents.find(row => row.id === string('replacesDocumentId')) : undefined
  return {
    kind, deal: (string("contractDealMode") === "existing" || string("contractDealMode") === "new" ? undefined : deal) ?? (linkedType === 'trade_deal' ? boot.deals.find(row => row.id === linkedId) : undefined), contract, period, otherCost, contractLink, document,
    contractDirection: string('contractDirection') === 'sale' ? 'sale' : 'purchase',
    customerGroup: boot.customerGroups.find(row => row.id === string('customerGroupId')),
    businessPortfolio: boot.businessPortfolios.find(row => row.id === string('businessPortfolioId')),
    inputDraftId: draft.id,
    inputDraftBaseVersion: draft.baseVersion,
  }
}

export function workflowDraftSubmitAction(selection: Selection) {
  switch (selection.kind) {
    case 'deal': return 'create_trade_deal'
    case 'dealEdit': return 'update_trade_deal'
    case 'legalContract': return 'create_legal_contract'
    case 'contractFile': return selection.document ? 'revise_legal_contract' : 'attach_documents'
    case 'contractRevision': return selection.contract?.status === 'draft' && !selection.document ? 'update_legal_contract' : 'revise_legal_contract'
    case 'executionBasis': return 'create_execution_basis'
    case 'execution': return 'create_execution'
    case 'freight': return 'create_freight'
    case 'otherCost': return 'create_other_cost'
    case 'otherCostReconcile': return 'reconcile_other_cost'
    case 'settlement': return 'create_settlement'
    case 'confirm': return 'confirm_settlement'
    case 'document': return 'attach_documents'
    default: throw new ApiError('此操作不支持通过录入草稿提交。', 400)
  }
}
