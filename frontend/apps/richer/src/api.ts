import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'

export type RicherRole = 'admin' | 'finance' | 'sales'
export type PartyRole = 'customer' | 'supplier' | 'carrier'
export type LinkedType = 'party' | 'trade_deal' | 'execution' | 'settlement_period' | 'legal_contract'

export type Actor = { authUserId: string; username: string; displayName: string; role: RicherRole; isPlatformAdmin: boolean }
export type Capabilities = { manageMasterData: boolean; createDeals: boolean; assignDealOwners: boolean; recordExecutions: boolean; recordFreight: boolean; manageContracts: boolean; uploadDocuments: boolean; settle: boolean; rebuildReporting: boolean; viewAudit: boolean; globalReporting: boolean }
export type OwnerProfile = { authUserId: string; displayName: string; role: RicherRole }
export type Party = { id: string; name: string; taxId: string | null; roles: PartyRole[]; contactName: string | null; contactPhone: string | null; status: 'active' | 'inactive'; createdAt: string; updatedAt: string }
export type DealTerms = { version: number; taxBasis: 'tax_inclusive' | 'tax_exclusive'; purchasePartyId: string; salePartyId: string; purchaseUnitPrice: string; saleUnitPrice: string; purchasePriceBasis: 'delivered' | 'ex_works'; salePriceBasis: 'delivered' | 'ex_works'; purchasePaymentDays: number; salePaymentDays: number; directCosts: Array<{ id: string; label: string; amount: string; allocationPolicy: 'quantity' }>; createdAt: string }
export type TradeDeal = { id: string; code: string; category: string; ownerAuthUserId: string; committedQuantity: string; executionStartDate: string; executionEndDate: string; currency: 'CNY'; status: 'draft' | 'active' | 'closed'; currentTermsVersion: number; terms: DealTerms[]; createdAt: string; updatedAt: string }
export type ContractStatus = 'draft' | 'effective' | 'terminated' | 'expired' | 'archived'
export type ContractAmendmentType = 'initial' | 'administrative' | 'content_update' | 'renewal' | 'termination'
export type LegalContractRevision = { id: string; contractId: string; revisionNumber: number; amendmentType: ContractAmendmentType; changeReason: string; contractNumber: string; signedDate: string | null; effectiveDate: string | null; expiryDate: string | null; status: ContractStatus; createdByAuthUserId: string; createdAt: string }
export type LegalContract = { id: string; dealId: string; direction: 'purchase' | 'sale'; partyId: string; contractNumber: string; signedDate: string | null; effectiveDate: string | null; expiryDate: string | null; status: ContractStatus; currentRevision: number; revisions: LegalContractRevision[]; createdAt: string; updatedAt: string }
export type ProfitSnapshot = { id: string; executionId: string; dealId: string; termsVersion: number; revision: number; policyVersion: string; taxBasis: 'tax_inclusive' | 'tax_exclusive'; quantity: string; revenueAmount: string; purchaseCostAmount: string; freightCostAmount: string; allocatedDirectCostAmount: string; contributionMarginAmount: string; contributionMarginRate: string; inputHash: string; createdAt: string }
export type Execution = { id: string; dealId: string; termsVersion: number; executionDate: string; quantity: string; reference: string; status: 'posted'; createdByAuthUserId: string; createdAt: string; profitSnapshot: ProfitSnapshot }
export type FreightOrder = { id: string; carrierPartyId: string; reference: string; amount: string; borneBy: 'company' | 'supplier' | 'customer'; allocations: Array<{ id: string; executionId: string; amount: string; basis: 'quantity' }>; status: 'allocated'; createdAt: string }
export type SettlementRevision = { id: string; revisionNumber: number; status: 'confirmed'; totalConfirmedAmount: string; confirmedByAuthUserId: string; confirmedAt: string; lines: Array<{ id: string; executionId: string; estimatedAmount: string; confirmedAmount: string; adjustmentAmount: string }> }
export type SettlementPeriod = { id: string; dealId: string; partyId: string; direction: 'receivable' | 'payable'; periodStart: string; periodEnd: string; status: 'open' | 'under_review' | 'confirmed' | 'reopened'; currentRevision: number; revisions: SettlementRevision[]; adjustments: Array<{ id: string; executionId: string; amount: string; reason: string; createdAt: string }>; createdAt: string; updatedAt: string }
export type DocumentKind = 'main_contract' | 'addendum' | 'supporting'
export type BusinessDocument = { id: string; fileName: string; mimeType: string; byteSize: number; sha256: string; storageKey: string; linkedType: LinkedType; linkedId: string; ownerAuthUserId: string; rootDocumentId: string; version: number; isCurrent: boolean; documentKind: DocumentKind; changeReason: string; createdAt: string }
export type ReportingSummary = { scope: 'global' | 'owner'; estimatedRevenueAmount: string; estimatedPurchaseCostAmount: string; estimatedFreightCostAmount: string; estimatedDirectCostAmount: string; estimatedContributionMarginAmount: string; estimatedNetReceivablePosition: string; executionCount: number; generatedAt: string }
export type AuditEvent = { id: string; action: string; actorAuthUserId: string; targetType: string; targetId: string; reason: string; createdAt: string }
export type DealTermsInput = { taxBasis: 'tax_inclusive' | 'tax_exclusive'; purchasePartyId: string; salePartyId: string; purchaseUnitPrice: string; saleUnitPrice: string; purchasePriceBasis: 'delivered' | 'ex_works'; salePriceBasis: 'delivered' | 'ex_works'; purchasePaymentDays?: number; salePaymentDays?: number; directCosts?: Array<{ label: string; amount: string }> }

export type Bootstrap = { actor: Actor; capabilities: Capabilities; currency: 'CNY'; taxBasisRequired: true; profiles: OwnerProfile[]; parties: Party[]; deals: TradeDeal[]; legalContracts: LegalContract[]; executions: Execution[]; freightOrders: FreightOrder[]; settlementPeriods: SettlementPeriod[]; documents: BusinessDocument[]; reporting: ReportingSummary; audit: AuditEvent[] }

export class ApiError extends Error {
  constructor(message: string, readonly status: number) { super(message); this.name = 'ApiError' }
}

export const RICHER_API_ROOT = (import.meta.env.VITE_API_BASE_PATH?.trim() || TRADA_API_BASE_PATHS.richer).replace(/\/$/, '')

function isRecord(value: unknown): value is Record<string, unknown> { return typeof value === 'object' && value !== null }
function requiredRecord(value: unknown, label: string): Record<string, unknown> { if (!isRecord(value)) throw new ApiError(`Richer API 返回的 ${label} 格式无效`, 502); return value }
function requiredArray<T>(value: unknown, label: string): T[] { if (!Array.isArray(value)) throw new ApiError(`Richer API 返回的 ${label} 格式无效`, 502); return value as T[] }
function requiredValue<T>(value: unknown, label: string): T { if (value === undefined || value === null) throw new ApiError(`Richer API 返回的 ${label} 缺失`, 502); return value as T }

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers)
  if (init.body && !headers.has('content-type')) headers.set('content-type', 'application/json')
  const response = await fetch(`${RICHER_API_ROOT}${path}`, { ...init, credentials: 'include', headers })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    const message = isRecord(body) && typeof body.message === 'string' ? body.message : `请求失败（${response.status}）`
    throw new ApiError(message, response.status)
  }
  if (response.status === 204) return undefined as T
  return response.json() as Promise<T>
}

function key(): string { return globalThis.crypto?.randomUUID?.() ?? `richer-${Date.now()}-${Math.random().toString(36).slice(2)}` }
function idempotent(body: Record<string, unknown>, idempotencyKey = key()) { return { body: JSON.stringify({ ...body, idempotencyKey }), headers: { 'Idempotency-Key': idempotencyKey } } }

function unwrap<T>(payload: unknown, field: string): T { return requiredValue<T>(requiredRecord(payload, '响应')[field], field) }
function listEnvelope<T>(payload: unknown, field: string): T[] { return requiredArray<T>(unwrap(payload, field), field) }

export async function fileToBase64(file: File, maxBytes = 8 * 1024 * 1024) {
  if (file.size > maxBytes) throw new ApiError('文件不能超过 8 MB', 400)
  const bytes = new Uint8Array(await file.arrayBuffer())
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export const richerApi = {
  async bootstrap(): Promise<Bootstrap> {
    const raw = requiredRecord(await request<unknown>('/bootstrap'), 'bootstrap')
    const actor = requiredValue<Actor>(raw.actor, 'actor')
    const capabilities = requiredValue<Capabilities>(raw.capabilities, 'capabilities')
    const [profiles, parties, deals, legalContracts, executions, freightOrders, settlementPeriods, documents, reporting, audit] = await Promise.all([
      capabilities.assignDealOwners ? this.profiles() : Promise.resolve([]), this.parties(), this.deals(), this.legalContracts(), this.executions(), this.freightOrders(), this.settlementPeriods(), this.documents(), this.reporting(),
      this.audit().catch((error: unknown) => {
        if (actor.role !== 'admin' && error instanceof ApiError && error.status === 403) return []
        throw error
      }),
    ])
    return { actor, capabilities, currency: requiredValue<'CNY'>(raw.currency, 'currency'), taxBasisRequired: requiredValue<true>(raw.taxBasisRequired, 'taxBasisRequired'), profiles, parties, deals, legalContracts, executions, freightOrders, settlementPeriods, documents, reporting, audit }
  },
  profiles: async () => listEnvelope<OwnerProfile>(await request<unknown>('/profiles'), 'profiles'),
  parties: async () => listEnvelope<Party>(await request<unknown>('/parties'), 'parties'),
  createParty: async (payload: { name: string; taxId?: string; roles: PartyRole[]; contactName?: string; contactPhone?: string }) => unwrap<Party>(await request<unknown>('/parties', { method: 'POST', body: JSON.stringify(payload) }), 'party'),
  updateParty: async (id: string, payload: { name: string; taxId?: string; roles: PartyRole[]; contactName?: string; contactPhone?: string; status: Party['status'] }) => unwrap<Party>(await request<unknown>(`/parties/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(payload) }), 'party'),
  deals: async () => listEnvelope<TradeDeal>(await request<unknown>('/trade-deals'), 'tradeDeals'),
  createDeal: async (payload: { code: string; category: string; ownerAuthUserId?: string; committedQuantity: string; executionStartDate: string; executionEndDate: string; terms: DealTermsInput }) => unwrap<TradeDeal>(await request<unknown>('/trade-deals', { method: 'POST', body: JSON.stringify(payload) }), 'tradeDeal'),
  addDealTerms: async (dealId: string, payload: DealTermsInput) => unwrap<TradeDeal>(await request<unknown>(`/trade-deals/${encodeURIComponent(dealId)}/terms`, { method: 'POST', body: JSON.stringify(payload) }), 'tradeDeal'),
  legalContracts: async () => listEnvelope<LegalContract>(await request<unknown>('/legal-contracts'), 'legalContracts'),
  createLegalContract: async (payload: { dealId: string; direction: 'purchase' | 'sale'; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string }) => unwrap<LegalContract>(await request<unknown>('/legal-contracts', { method: 'POST', body: JSON.stringify(payload) }), 'legalContract'),
  reviseLegalContract: async (id: string, payload: { amendmentType: Exclude<ContractAmendmentType, 'initial'>; changeReason: string; contractNumber: string; signedDate?: string; effectiveDate?: string; expiryDate?: string; fileName?: string; mimeType?: string; base64?: string }) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/revisions`, { method: 'POST', body: JSON.stringify(payload) }), 'legalContract'),
  activateLegalContract: async (id: string) => unwrap<LegalContract>(await request<unknown>(`/legal-contracts/${encodeURIComponent(id)}/activate`, { method: 'POST' }), 'legalContract'),
  executions: async () => listEnvelope<Execution>(await request<unknown>('/executions'), 'executions'),
  createExecution: async (payload: { dealId: string; executionDate: string; quantity: string; reference?: string }, idempotencyKey?: string) => unwrap<Execution>(await request<unknown>('/executions', { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'execution'),
  freightOrders: async () => listEnvelope<FreightOrder>(await request<unknown>('/freight-orders'), 'freightOrders'),
  createFreightOrder: async (payload: { carrierPartyId: string; reference: string; amount: string; borneBy?: 'company' | 'supplier' | 'customer'; executionIds: string[] }, idempotencyKey?: string) => unwrap<FreightOrder>(await request<unknown>('/freight-orders', { method: 'POST', ...idempotent(payload, idempotencyKey) }), 'freightOrder'),
  settlementPeriods: async () => listEnvelope<SettlementPeriod>(await request<unknown>('/settlement-periods'), 'settlementPeriods'),
  createSettlementPeriod: async (payload: { dealId: string; direction: 'receivable' | 'payable'; periodStart: string; periodEnd: string }) => unwrap<SettlementPeriod>(await request<unknown>('/settlement-periods', { method: 'POST', body: JSON.stringify(payload) }), 'settlementPeriod'),
  markSettlementUnderReview: async (periodId: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/review`, { method: 'POST' }), 'settlementPeriod'),
  confirmSettlement: async (periodId: string, lines: Array<{ executionId: string; confirmedAmount: string }>, idempotencyKey?: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/confirm`, { method: 'POST', ...idempotent({ lines }, idempotencyKey) }), 'settlementPeriod'),
  reopenSettlement: async (periodId: string, reason: string) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/reopen`, { method: 'POST', body: JSON.stringify({ reason }) }), 'settlementPeriod'),
  addAdjustment: async (periodId: string, payload: { executionId: string; amount: string; reason: string }) => unwrap<SettlementPeriod>(await request<unknown>(`/settlement-periods/${encodeURIComponent(periodId)}/adjustments`, { method: 'POST', body: JSON.stringify(payload) }), 'settlementPeriod'),
  documents: async () => listEnvelope<BusinessDocument>(await request<unknown>('/documents'), 'documents'),
  uploadDocument: async (payload: { fileName: string; mimeType: string; base64: string; linkedType: LinkedType; linkedId: string; documentKind?: DocumentKind; replacesDocumentId?: string; changeReason?: string }) => unwrap<BusinessDocument>(await request<unknown>('/documents', { method: 'POST', body: JSON.stringify(payload) }), 'document'),
  downloadDocument: async (id: string) => {
    const response = await fetch(`${RICHER_API_ROOT}/documents/${encodeURIComponent(id)}/download`, { credentials: 'include' })
    if (!response.ok) { const body = await response.json().catch(() => null); throw new ApiError(isRecord(body) && typeof body.message === 'string' ? body.message : '文件下载失败', response.status) }
    return response.blob()
  },
  reporting: async () => unwrap<ReportingSummary>(await request<unknown>('/reporting/summary'), 'summary'),
  rebuildReporting: async () => unwrap<ReportingSummary>(await request<unknown>('/reporting/rebuild', { method: 'POST' }), 'summary'),
  audit: async () => listEnvelope<AuditEvent>(await request<unknown>('/audit'), 'auditEvents'),
  async logout() {
    const response = await fetch(`${TRADA_API_BASE_PATHS.passauth}/auth/logout`, { method: 'POST', credentials: 'include' })
    if (!response.ok) { const body = await response.json().catch(() => null); throw new ApiError(isRecord(body) && typeof body.message === 'string' ? body.message : 'PassAuth 退出失败', response.status) }
  },
}
