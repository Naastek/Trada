import { describe, expect, it } from 'vitest'

import { restoreWorkflowForm, selectionFromInputDraft, workflowDraftContext, workflowDraftFields, workflowDraftKind, workflowDraftSubmitAction } from './workflowDraftState'

const form = (extra: Record<string, string> = {}) => ({
  primaryAttachmentId: '', linkedType: 'trade_deal', linkedId: '', changeReason: '', amendmentType: 'content_update', revisionDocumentKind: 'addendum', contractDirection: 'purchase', commercialTermsMode: 'priced', start: '', end: '', directCosts: '', amount: '', settlementContractId: '', ...extra,
})
const input = (selection: object, values = form()) => ({
  selection: selection as never, form: values, productIds: ['product-1'], confirmedAmounts: {}, selectedExecutionIds: [], executionOrderDirection: 'sale' as const, documentType: 'contract' as const, recognizedFields: {}, recognitionAppliedFields: [], embeddedMasterData: [],
})

describe('workflow draft state contract', () => {
  it('maps a first formal contract upload to attachment_note, with its linked context and formal attachment slot', () => {
    const selection = { kind: 'contractFile', contract: { id: 'contract-1', dealId: 'deal-1' } }
    expect(workflowDraftKind(selection as never)).toBe('attachment_note')
    expect(workflowDraftContext(selection as never, form())).toMatchObject({ dealId: 'deal-1', targetId: null })
    expect(workflowDraftFields(input(selection, form({ primaryAttachmentId: 'attachment-1' })))).toMatchObject({ workflowKind: 'contractFile', linkedType: 'legal_contract', linkedId: 'contract-1', documentKind: 'main_contract', primaryAttachmentId: 'attachment-1' })
  })

  it('normalizes replacing a current formal document to the legal-contract revision path', () => {
    const selection = { kind: 'contractFile', contract: { id: 'contract-1', dealId: 'deal-1', updatedAt: 'v-current', status: 'draft' }, document: { id: 'document-1' } }
    const fields = workflowDraftFields(input(selection, form({ primaryAttachmentId: 'attachment-2', contractNumber: 'C-1' })))
    expect(workflowDraftKind(selection as never)).toBe('legal_contract')
    expect(workflowDraftContext(selection as never, form())).toMatchObject({ targetId: 'contract-1', baseVersion: 'v-current' })
    expect(fields).toMatchObject({ workflowKind: 'contractRevision', primaryAttachmentId: 'attachment-2', replacesDocumentId: 'document-1', amendmentType: 'administrative', revisionDocumentKind: 'main_contract' })
    expect(workflowDraftSubmitAction(selection as never)).toBe('revise_legal_contract')
  })

  it('derives a freight deal context only when all selected executions belong to one business', () => {
    const selection = { kind: 'freight' }
    expect(workflowDraftContext(selection as never, form(), ['deal-1', 'deal-1']).dealId).toBe('deal-1')
    expect(workflowDraftContext(selection as never, form(), ['deal-1', 'deal-2']).dealId).toBeNull()
  })

  it('keeps an explicit confirmation draft base version instead of replacing it with the latest period version', () => {
    const draft = {
      id: 'confirm-draft', formKind: 'settlement' as const, dealId: 'deal-1', targetId: 'period-1', schemaVersion: 1, version: 2, baseVersion: 'period-version-at-draft', status: 'editing' as const,
      fields: { workflowKind: 'confirm', confirmedAmounts: {} }, attachments: [], completedResourceType: null, completedResourceId: null, createdAt: '', updatedAt: '',
    }
    const selection = selectionFromInputDraft(draft, { deals: [{ id: 'deal-1' }], legalContracts: [], documents: [], settlementPeriods: [{ id: 'period-1', dealId: 'deal-1', updatedAt: 'newer-period-version' }], otherCosts: [], contractLinks: [], customerGroups: [], businessPortfolios: [] } as never)
    expect(workflowDraftContext(selection, form())).toMatchObject({ dealId: 'deal-1', targetId: 'period-1', baseVersion: 'period-version-at-draft' })
  })

  it('restores embedded unfinished product input and the linked contract document selection', () => {
    const draft = {
      id: 'draft-1', formKind: 'legal_contract' as const, dealId: 'deal-1', targetId: 'contract-1', schemaVersion: 1, version: 2, baseVersion: 'base', status: 'editing' as const,
      fields: { workflowKind: 'contractRevision', replacesDocumentId: 'document-1', embeddedMasterData: [{ kind: 'product', name: '待建产品', categoryId: 'category-1', specification: '规格 A' }] }, attachments: [], completedResourceType: null, completedResourceId: null, createdAt: '', updatedAt: '',
    }
    expect(restoreWorkflowForm(draft, form())).toMatchObject({ productName: '待建产品', productCategoryId: 'category-1', specification: '规格 A' })
    const selection = selectionFromInputDraft(draft, {
      deals: [{ id: 'deal-1' }], legalContracts: [{ id: 'contract-1', dealId: 'deal-1' }], documents: [{ id: 'document-1' }], settlementPeriods: [], otherCosts: [], contractLinks: [], customerGroups: [], businessPortfolios: [],
    } as never)
    expect(selection).toMatchObject({ kind: 'contractRevision', deal: { id: 'deal-1' }, contract: { id: 'contract-1' }, document: { id: 'document-1' }, inputDraftId: 'draft-1' })
  })
})
