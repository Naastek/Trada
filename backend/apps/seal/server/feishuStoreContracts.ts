import type { IdentityConnection, SharedIdentity } from '@trada/feishu-identity'
import type { FeishuApprovalBatch, FeishuBindingStatus, FeishuApprovalFieldMapping, FeishuCompanyOptionMapping, FeishuConnectionMapping, FeishuIdentityLink, FeishuImportFailure, FeishuStampOptionMapping, FeishuStampApprovalProof, SealCaseRecord } from '../shared/types.js'
import type { SealActor, StoredFileInput } from './repository.js'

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
}

export interface RecordUnboundFeishuApprovalInput {
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  companyName: string
  sealReason: string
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
  applySharedIdentity(connection:IdentityConnection, identity:SharedIdentity|null, actor:SealActor): void
  invalidateSharedIdentity(connection:IdentityConnection, userId:string): void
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
  recordUnboundApprovalIfNeeded(input: RecordUnboundFeishuApprovalInput): boolean
  importApproval(input: ImportFeishuApprovalInput): Promise<{ batch: FeishuApprovalBatch; cases: SealCaseRecord[] }>
  listTerminalImportFailures(actor: SealActor, options?: { includeAcknowledged?: boolean }): FeishuImportFailure[]
  acknowledgeImportFailure(batchId: string, actor: SealActor): { acknowledgedFailureId: string }
  retryImportFailure(failureId: string, expectedUpdatedAt: string, actor: SealActor): QueuedFeishuEvent & { retryCount: number }
  rememberApplicant(connectionId: string, instanceCode: string, applicantFeishuUserId: string): void
  queueEvent(input: QueueFeishuEventInput): QueuedFeishuEvent
  listRetryableEvents(): QueuedFeishuEvent[]
  claimEvent(id: string): boolean
  markEventResult(id: string, error?: unknown, options?: { retryable?: boolean }): void
  markEventSkipped(id: string, input: { connectionId: string; instanceCode: string; stampOptionIds: string[]; stampNames?: string[]; companyName?: string; sealReason?: string }): void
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
