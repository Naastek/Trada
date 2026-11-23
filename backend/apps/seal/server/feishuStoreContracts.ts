import type { IdentityConnection, SharedIdentity } from '@trada/feishu-identity'
import type { FeishuApprovalBatch, FeishuBindingStatus, FeishuApprovalFieldMapping, FeishuCompanyOptionMapping, FeishuConnectionMapping, FeishuIdentityLink, FeishuImportFailure, FeishuStampOptionMapping, FeishuStampApprovalProof, SealCaseRecord } from '../shared/types.js'
import type { SealActor, StoredFileInput } from './repository.js'
import type { InstanceSource, NativeInstanceResult, Owner, ProviderCredential, UnknownEvent } from './sealFeishuCredentialDao.js'

export interface UpsertFeishuIdentityLinkInput {
  connectionId: string
  feishuUserId: string
  feishuUserName?: string
  authUserId: string
}

export interface StoredFeishuConnection {
  id: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
  createdAt: string
  updatedAt: string
}

export interface SaveFeishuConnectionInput {
  id: string
  expectedUpdatedAt: string
  name: string
  appId: string
  appSecret?: string
  verificationToken?: string
  tenantKey?: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
  consumeDraft?: boolean
}

export interface FeishuConnectionDraftInput {
  id: string
  name: string
  appId: string
  appSecret?: string
  verificationToken?: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
}

export interface StoredFeishuConnectionDraft extends FeishuConnectionDraftInput {
  appSecret: string
  verificationToken: string
  updatedAt: string
}

export interface ImportFeishuApprovalInput {
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  companyName: string
  companyFolderId: string
  title: string
  sealReason: string
  allowedStampAssetIds: string[]
  stampApprovalProof?: FeishuStampApprovalProof
  offlineStampOptionIds?: string[]
  attachments: StoredFileInput[]
  pdfConverter: (buffer: Buffer, fileName: string, mimeType?: string) => Promise<Buffer>
  previewPdfRenderer: (pdfBytes: Buffer) => Promise<Buffer>
  validateCurrentSource?: () => void
  validateLegacyRecipient?: () => Promise<void>
  validateSharedRecipient?: () => Promise<void>
  legacyApplicantProof?: LegacyApplicantProof
}

export interface LegacyApplicantProof {
  connectionId: string
  instanceCode: string
  tenantKey: string
  userId: string
  authUserId: string
  linkId: string
  linkUpdatedAt: string
  credentialVersionId: string
}

export interface RecordUnboundFeishuApprovalInput {
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  companyName: string
  sealReason: string
  legacyApplicantProof?: LegacyApplicantProof
}

export interface StampVerificationContext {
  caseId: string
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  bindingAuthUserId: string
  records: SealCaseRecord[]
}

type StampVerificationSelection = Pick<ImportFeishuApprovalInput, 'connectionId' | 'approvalCode' | 'instanceCode' | 'applicantFeishuUserId' | 'companyName' | 'companyFolderId' | 'allowedStampAssetIds' | 'stampApprovalProof' | 'validateCurrentSource'>

export interface FeishuStore {
  credentialForNew(connectionId: string, purpose: 'create' | 'oauth' | 'definition'): ProviderCredential | null
  credentialForInstance(source: InstanceSource, purpose: 'instance' | 'attachment' | 'batch-task' | 'event'): ProviderCredential | null
  instanceOwner(source: InstanceSource): Owner | null
  hasVerifiedReceipt(source: InstanceSource, appId: string): boolean
  legacyWebhookCredential(connectionId: string): ProviderCredential | null
  canonicalTenantName(connectionId: string): string
  canonicalEventTargets(): Array<{ connectionId: string; appId: string; tenantKey: string; approvalCode: string; mode: 'receive'; configRevision: string }>
  claimUnknownEvent(event: UnknownEvent, nativeGetInstance: (credential: ProviderCredential, instanceCode: string) => Promise<NativeInstanceResult>): Promise<Owner>
  queueVerifiedEvent(input: VerifiedSealEvent): QueuedFeishuEvent | null
  verifiedInboxItem(idempotencyKey: string): VerifiedSealInboxItem | null
  listPendingVerifiedInbox(): VerifiedSealInboxItem[]
  claimVerifiedInbox(idempotencyKey: string): boolean
  dispatchVerifiedInbox(idempotencyKey: string): QueuedFeishuEvent | null
  markVerifiedInboxError(idempotencyKey: string, error: unknown, terminal: boolean): void
  canonicalPromotionPlan(connectionId: string): { connectionId: string; legacyAppId: string; configuredTenantKey: string; approvalCode: string; knownBatches: number; knownEvents: number; knownCases: number; alreadyVersioned: boolean }
  promoteCanonical(input: CanonicalSealPromotionInput): { connectionId: string; canonicalAppId: string; backfilledInstances: number }
  applySharedIdentity(connection:IdentityConnection, identity:SharedIdentity|null, actor:SealActor): void
  invalidateSharedIdentity(connection:IdentityConnection, userId:string): void
  hasVerifiedApplicant(connectionId: string, approvalCode: string, instanceCode: string, userId: string): boolean
  legacyApplicantCandidate(connectionId: string, instanceCode: string, userId: string): LegacyApplicantProof | null
  close(): void
  stampVerificationContext(caseId: string, actor: SealActor): StampVerificationContext
  confirmStampRequirements(context: StampVerificationContext, selection: StampVerificationSelection, actor: SealActor): { case: SealCaseRecord; cases: SealCaseRecord[] }
  listConnectionConfigs(): StoredFeishuConnection[]
  getConnectionConfig(id: string): StoredFeishuConnection | null
  saveConnectionConfig(input: SaveFeishuConnectionInput, actor: SealActor): StoredFeishuConnection
  getConnectionDraft(actor: SealActor): StoredFeishuConnectionDraft | null
  saveConnectionDraft(input: FeishuConnectionDraftInput, actor: SealActor): StoredFeishuConnectionDraft
  deleteConnectionDraft(actor: SealActor): void
  upsertIdentityLink(input: UpsertFeishuIdentityLinkInput, actor: SealActor, options?: { selfService?: boolean }): FeishuIdentityLink
  listIdentityLinks(actor: SealActor): FeishuIdentityLink[]
  listBindingStatuses(connections: Array<{ id: string; name: string }>, actor: SealActor): FeishuBindingStatus[]
  skipIdentityBinding(connectionId: string, actor: SealActor): FeishuBindingStatus
  deleteIdentityLink(id: string, actor: SealActor): { deletedLinkId: string }
  getConnectionMapping(connectionId: string): FeishuConnectionMapping | null
  saveConnectionMapping(input: {
    connectionId: string
    expectedUpdatedAt: string
    fields: FeishuApprovalFieldMapping
    companyOptions: Record<string, FeishuCompanyOptionMapping>
    stampMappings: Record<string, Record<string, FeishuStampOptionMapping>>
    ignoredStampOptionIds?: string[]
    ignoredStampOptionLabels?: Record<string, string>
  }, actor: SealActor): FeishuConnectionMapping
  recordUnboundApprovalIfNeeded(input: RecordUnboundFeishuApprovalInput): string | false
  importApproval(input: ImportFeishuApprovalInput): Promise<{ batch: FeishuApprovalBatch; cases: SealCaseRecord[] }>
  listTerminalImportFailures(actor: SealActor, options?: { includeAcknowledged?: boolean; legacyOfflineCandidates?: boolean }): FeishuImportFailure[]
  legacyOfflineNotice(failureId: string, authUserId: string): {tenantKey:string;userId:string;authUserId:string} | null
  listBlockedVerifiedFailures(actor: SealActor, options?: { includeAcknowledged?: boolean }): FeishuImportFailure[]
  retryBlockedVerifiedFailure(failureId: string, expectedUpdatedAt: string, actor: SealActor): { failureId: string; status: 'queued'; attempts: number; retryCount: number; updatedAt: string } | null
  acknowledgeBlockedVerifiedFailure(failureId: string, actor: SealActor): { acknowledgedFailureId: string } | null
  acknowledgeImportFailure(batchId: string, actor: SealActor, verifiedLegacyOffline?: boolean): { acknowledgedFailureId: string }
  cutoverFailureRecovery(failureId: string, expectedUpdatedAt: string, actor: SealActor): QueuedFeishuEvent | null
  retryImportFailure(failureId: string, expectedUpdatedAt: string, actor: SealActor, verifiedApplicant?: string): QueuedFeishuEvent & { retryCount: number }
  rememberApplicant(connectionId: string, instanceCode: string, applicantFeishuUserId: string): void
  queueEvent(input: QueueFeishuEventInput): QueuedFeishuEvent
  listRetryableEvents(): QueuedFeishuEvent[]
  claimEvent(id: string): boolean
  markEventResult(id: string, error?: unknown, options?: { retryable?: boolean }): void
  markEventSkipped(id: string, input: { connectionId: string; instanceCode: string; stampOptionIds: string[]; stampNames?: string[]; companyName?: string; sealReason?: string }): void
}

export interface CanonicalSealPromotionInput {
  connectionId: string
  expectedLegacyAppId: string
  verifiedScopeTenantKey: string
  verifiedTenantName: string
  canonicalAppId: string
  canonicalAppSecret: string
  canonicalVerificationToken: string
  approvalCode: string
  cutoverAtMs: number
  scopeProof: { method: 'native-tenant-query'; appId: string; tenantKey: string; tenantName: string; verifiedAt: string }
}

export interface VerifiedSealEvent {
  schemaVersion: 1
  orgAlias: string
  business: 'seal'
  appId: string
  tenantKey: string
  connectionId: string
  configRevision: string
  eventVersion: '1.0' | '2.0'
  eventId: string
  eventType: 'approval_instance'
  approvalCode: string
  instanceCode: string
  idempotencyKey: string
  event: Record<string, unknown>
}

export interface VerifiedSealInboxItem {
  idempotencyKey: string
  connectionId: string
  appId: string
  tenantKey: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  eventStatus: string
  status: 'pending_owner' | 'processing' | 'queued' | 'retry' | 'blocked' | 'ignored'
  attempts: number
}

export interface QueueFeishuEventInput {
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
}

export interface QueuedFeishuEvent extends QueueFeishuEventInput {
  id: string
  attempts: number
  status: 'pending' | 'processing' | 'complete' | 'failed' | 'terminal'
  errorMessage: string
  createdAt: string
  updatedAt: string
}
