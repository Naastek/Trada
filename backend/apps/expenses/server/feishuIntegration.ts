import type { IdentityBridge,IdentityConnection } from '@trada/feishu-identity'
import { createCipheriv,createDecipheriv,createHash,randomBytes,randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import type { DatabaseSync } from 'node:sqlite'
import { createExpensesFeishuApi,errorText,FeishuCreateRejected,type FeishuApi } from './feishuApi.js'
import { buildConnectFields } from './feishuConnectFields.js'
import { validateDefinition } from './feishuDefinitionValidation.js'
import { activityMetadata,activityTypeMatchesCategory,approvalDefinitionFingerprint,assertOneToOneCategoryOptions,assertSupportedAccountWidget,connectionDraftInput,connectRequirements,detailRowConnectCapability,formFingerprint,normalizedReceiptAccount,pickTopLevelWidget,pickWidget,receiptAccountIsVisible,receiptAccountRequirement,returnedTaskSnapshot,stableConnectionId,workflowFieldValue } from './feishuFormHelpers.js'
import { invoiceGroupLabel } from './invoiceApprovalGroups.js'
import { previewFromItems } from './feishuPreviewSummary.js'
import { assertRevisionSourceFile, createRevisionWorker, failRevisionPreparation, revisionDirectory } from './feishuRevision.js'
import { recoverFeishuState } from './feishuStartupRecovery.js'
import { initializeFeishuStorage } from './feishuStorageSchema.js'
import type { ConnectionDraftRow,ConnectionRow,EventRow,IdentityRow,InboxRow,ReceiptAccountRow,RevisionRow,SubmissionRow } from './feishuTypes.js'
export { createExpensesFeishuApi,FeishuCreateRejected } from './feishuApi.js'
export type { FeishuApprovalRecord,FeishuConnection,FeishuConnectionDraft,FeishuConnectionInput,FeishuFieldMapping,FeishuIdentityLink,FeishuReceiptAccountRequirement,FeishuStateRefreshSource,FeishuWorkflowField } from './feishuTypes.js'

import type { ExpensesActor } from './auth.js'
import { assertBatchInformationConfirmed,assertNoDuplicateInvoices,assertNoOpenBatchExceptions,buildExpenseWorkbook,buildFeishuExpensePdf,isPdfMergeableMediaType,planExpensePdfPagination,planStandaloneInvoiceAttachments,reimbursementDate,resolveDefaultPdfFontPath } from './createApp.js'
import { cachedActivityMetadata } from './feishuActivityMetadataCache.js'
import { defaultBatchTarget,listFeishuTargets,resolveDefaultFeishuConnection,selectBatchTarget,systemDefaultFeishuConnection } from './feishuBatchTarget.js'
import { planCanonicalPromotion,promoteCanonicalConnection,promoteCanonicalCredentials,type SystemPromotionAuthority } from './feishuCanonicalPromotion.js'
import {
archiveConnectionRevision,canonicalTenantName,decideAdminManagedOAuthProof,
resolveUnknownRecoveryOwner,
type CredentialScope,
} from './feishuCredentialVersions.js'
import {
activeWorkflowFields,
approvalDefinitionName,
categoryOptionMap,
definitionFormWidgets,
hasTopLevelWidgetType,
hasWidgetType,
object,
text,
widgetById,
widgetOptionChoices,workflowFields
} from './feishuDefinitionModel.js'
import { processQueuedEvent,refreshSubmittedStatuses,resumeQueuedEvents,verifiedNativeOwner } from './feishuEventMaintenance.js'
import { connectionForScope,revisionReader,submittedReader } from './feishuHistoricalReader.js'
import { creationIdentity,selfBindingCapability } from './feishuIdentityAvailability.js'
import { queueLegacyEvent,verifyLegacyEvent } from './feishuLegacyEvent.js'
import { issueExpensesOauthState,verifyExpensesOauthState,type ExpensesOauthPurpose } from './feishuOauthState.js'
import { canonicalEventTargets,queueOwnedEvent,queueVerifiedEvent } from './feishuVerifiedEventInbox.js'
import { resolve } from 'node:path'
import { HttpError } from './httpError.js'
import type { PdfExportSettings,Repository } from './repository.js'
import { SubmissionHistoryService } from './submissionHistory.js'

const CONNECTION_ID = 'primary'
export const RECEIPT_ACCOUNT_TEMPLATE = '户名：\n收款人账号：\n收款人账号开户行：'
import type { FeishuApprovalRecord,FeishuConnection,FeishuConnectionDraft,FeishuConnectionInput,FeishuFieldMapping,FeishuIdentityLink,FeishuWorkflowField } from './feishuTypes.js'

export { createFeishuStateRefresher } from './feishuStateRefresher.js'
export class ExpensesFeishuIntegration {
  private sharedProjectionReady = false
  private sharedIdentityValidated = false
  private readonly db: DatabaseSync
  private readonly ownsConnection: boolean
  private readonly encryptionKey: Buffer
  private readonly activityMetadataCache = new Map<string, { expiresAt: number; value?: ReturnType<typeof activityMetadata>; inFlight?: Promise<ReturnType<typeof activityMetadata>> }>()
  private runtimeStorageDir?: string
  private runtimePdfFontPath?: string
  private runtimeReadPdfFile?: (path: string) => Promise<Buffer>
  private historyService?: SubmissionHistoryService
  constructor(
    sqlitePathOrDb: string | DatabaseSync,
    private readonly repository: Repository,
    encryptionSecret: string,
    private readonly api: FeishuApi = createExpensesFeishuApi(),
    private readonly options: { now?: () => Date; pdfFontPath?: string; readPdfFile?: (path: string) => Promise<Buffer>; connectMetadataBudgetMs?: number; storageDir?: string } = {},
  ) {
    this.ownsConnection = typeof sqlitePathOrDb === 'string'
    this.db = typeof sqlitePathOrDb === 'string' ? openTradaSqlite(sqlitePathOrDb) : sqlitePathOrDb
    this.sharedProjectionReady = Boolean(this.db.prepare("select 1 from sqlite_master where name='expenses_shared_identity_projection' and type='table'").get())
    this.encryptionKey = createHash('sha256').update(encryptionSecret).digest()
    initializeFeishuStorage(this.db)
    recoverFeishuState(this.db, this.repository, () => this.timestamp(), (submission, actor) => this.completeSubmissionAudit(submission, actor))
    if (this.options.storageDir) {
      void this.history().recoverInterruptedPrunes().catch((error) => {
        console.error('expenses.archive_prune_startup_recovery_failed', errorText(error))
      })
    }
  }
  configureHistoryRuntime(runtime: { storageDir?: string; pdfFontPath?: string; readPdfFile?: (path: string) => Promise<Buffer> }) {
    if (runtime.storageDir && !this.options.storageDir) this.runtimeStorageDir = runtime.storageDir
    if (runtime.pdfFontPath && !this.options.pdfFontPath) this.runtimePdfFontPath = runtime.pdfFontPath
    if (runtime.readPdfFile && !this.options.readPdfFile) this.runtimeReadPdfFile = runtime.readPdfFile
    this.historyService = undefined
    if (this.hasArchiveStorage()) {
      void this.history().recoverInterruptedPrunes().catch((error) => {
        console.error('expenses.archive_prune_runtime_recovery_failed', errorText(error))
      })
    }
  }
  private hasArchiveStorage() {
    return Boolean(this.options.storageDir ?? this.runtimeStorageDir)
  }
  history(): SubmissionHistoryService {
    if (!this.historyService) {
      this.historyService = new SubmissionHistoryService({
        db: this.db,
        repository: this.repository,
        api: this.api,
        storageDir: this.options.storageDir ?? this.runtimeStorageDir ?? resolve(process.cwd(), 'data/uploads'),
        pdfFontPath: this.options.pdfFontPath ?? this.runtimePdfFontPath ?? resolveDefaultPdfFontPath(),
        readPdfFile: this.options.readPdfFile ?? this.runtimeReadPdfFile,
        now: () => this.options.now?.() ?? new Date(),
        submittedReader: (submission, requireOriginalWorkflow) => this.submittedReader(submission, requireOriginalWorkflow),
        verifyInstanceOwnership: (scope, instance) => verifiedNativeOwner(scope, instance, this.eventMaintenanceHost()),
        identity: (userId, connectionId) => this.identity(userId, connectionId),
      })
    }
    return this.historyService
  }

  close() { if (this.ownsConnection) this.db.close() }
  private timestamp() { return (this.options.now?.() ?? new Date()).toISOString() }
  private writeAudit(actor: ExpensesActor, action: string, summary: string) {
    this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, null, ?, ?)')
      .run(randomUUID(), actor.authUserId, actor.displayName, action, summary, this.timestamp())
  }
  private revisionForBatch(batchId: string, actor: ExpensesActor) {
    return this.db.prepare('select * from expenses_feishu_revisions where batch_id = ? and owner_auth_user_id = ?').get(batchId, actor.authUserId) as unknown as RevisionRow | undefined
  }
  private assertReturnedRevision(instance: Record<string, unknown>, revision: Pick<RevisionRow, 'approval_code' | 'instance_code' | 'task_id' | 'feishu_user_id'>) {
    if (text(instance.instance_code) && text(instance.instance_code) !== revision.instance_code) throw new HttpError(409, '飞书返回的审批实例不匹配')
    if (text(instance.approval_code) && text(instance.approval_code) !== revision.approval_code) throw new HttpError(409, '飞书审批定义不匹配')
    const returned = returnedTaskSnapshot(instance, revision.feishu_user_id)
    if (!returned || !returned.taskId || returned.taskId !== revision.task_id) throw new HttpError(409, '该审批已不处于退回本人修改状态，请刷新审批进展')
    return returned
  }
  private revisionDirectory(batchId: string) { return revisionDirectory(batchId, this.options.storageDir) }
  private assertRevisionSourceFile(storageRoot: string, sourcePath: string) { return assertRevisionSourceFile(storageRoot, sourcePath) }
  private failRevisionPreparation(revision: RevisionRow, actor: ExpensesActor, error: unknown, createdDirectory?: string) { return failRevisionPreparation({ db: this.db, repository: this.repository, timestamp: () => this.timestamp(), writeAudit: (currentActor, action, summary) => this.writeAudit(currentActor, action, summary) }, revision, actor, error, createdDirectory) }
  async createRevision(sourceSubmissionId: string, actor: ExpensesActor): Promise<{ batchId: string }> {
    return createRevisionWorker({ db: this.db, repository: this.repository, api: this.api, revisionDirectory: (batchId) => this.revisionDirectory(batchId), assertRevisionSourceFile: (root, path) => this.assertRevisionSourceFile(root, path), failRevisionPreparation: (revision, currentActor, error, directory) => this.failRevisionPreparation(revision, currentActor, error, directory), timestamp: () => this.timestamp(), writeAudit: (currentActor, action, summary) => this.writeAudit(currentActor, action, summary), submittedReader: (submission) => this.submittedReader(submission), connection: (id, required) => this.connection(id, required), identity: (userId, connectionId) => this.identity(userId, connectionId) }).createRevision(sourceSubmissionId, actor)
  }
  private activityMetadataFor(connection: FeishuConnection, instanceCode: string) {
    return cachedActivityMetadata(this.activityMetadataCache, connection, instanceCode,
      () => this.api.getApprovalInstance(connection, instanceCode).then(activityMetadata))
  }
  private releaseSubmittedBatch(batchId: string, ownerAuthUserId: string, attempt = 0) {
    try { this.repository.releaseBatchExport(batchId, ownerAuthUserId) }
    catch (error) {
      if (attempt < 2) { const retry = setTimeout(() => this.releaseSubmittedBatch(batchId, ownerAuthUserId, attempt + 1), 250 * (attempt + 1)); retry.unref(); return }
      console.error('expenses.feishu_batch_release_failed', errorText(error))
    }
  }
  private completeSubmissionAudit(submission: SubmissionRow, actor: ExpensesActor) {
    try {
      this.repository.recordBatchFeishuSubmission(submission.batch_id, submission.owner_auth_user_id, submission.instance_code, actor, submission.connection_id)
      if (submission.audit_status !== 'complete') {
        this.db.prepare("update expenses_feishu_submissions set audit_status='complete', updated_at=? where id=?").run(this.timestamp(), submission.id)
        submission.audit_status = 'complete'
      }
      return true
    } catch (error) {
      console.error('expenses.feishu_submission_audit_pending', errorText(error))
      return false
    }
  }
  private encrypt(value: string) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv); const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.') }
  private decrypt(value: string) { const [iv, tag, encrypted] = value.split('.'); if (!iv || !tag || !encrypted) throw new Error('飞书密钥数据损坏'); const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(iv, 'base64url')); decipher.setAuthTag(Buffer.from(tag, 'base64url')); return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8') }
  private credentialCodec = { encrypt: (value: string) => this.encrypt(value), decrypt: (value: string) => this.decrypt(value) }
  private historicalReaderHost() { return { db: this.db, codec: this.credentialCodec, decrypt: (value: string) => this.decrypt(value), connection: (id: string) => this.connection(id, false) } }
  private connectionForScope(scope: CredentialScope, requireOriginalWorkflow = false) { return connectionForScope(scope, this.historicalReaderHost(), requireOriginalWorkflow) }
  private submittedReader(submission: SubmissionRow, requireOriginalWorkflow = false) { return submittedReader(submission, this.historicalReaderHost(), requireOriginalWorkflow) }
  private revisionReader(revision: RevisionRow, requireOriginalWorkflow = false) { return revisionReader(revision, this.historicalReaderHost(), requireOriginalWorkflow) }
  private requireAdmin(actor: ExpensesActor) { if (!actor.isPlatformAdmin) throw new HttpError(403, '仅系统管理员可以配置飞书集成') }
  private connectionRow(connectionId = CONNECTION_ID) { return this.db.prepare('select * from expenses_feishu_connections where id = ?').get(connectionId) as unknown as ConnectionRow | undefined }
  private connection(connectionId = CONNECTION_ID, required = true): FeishuConnection | null {
    const row = this.connectionRow(connectionId)
    if (!row) { if (required) throw new HttpError(409, '尚未配置飞书集成'); return null }
    const categoryOptions = JSON.parse(row.category_options_json) as Record<string, string>
    return { id: row.id, name: row.name, approvalName: row.approval_name, appId: row.app_id, appSecret: this.decrypt(row.encrypted_app_secret), hasAppSecret: true, verificationToken: row.encrypted_verification_token ? this.decrypt(row.encrypted_verification_token) : '', hasVerificationToken: Boolean(row.encrypted_verification_token), tenantKey: row.tenant_key, approvalCode: row.approval_code, approvalDefinitionId: row.approval_definition_id, oauthRedirectUrl: row.oauth_redirect_url, enabled: Boolean(row.enabled), submitMode: row.submit_mode, fields: JSON.parse(row.fields_json) as FeishuFieldMapping, categoryOptions, revision: row.revision, updatedAt: row.updated_at }
  }
  private connections() {
    return (this.db.prepare('select id from expenses_feishu_connections order by case when id=? then 0 else 1 end, updated_at desc, id').all(CONNECTION_ID) as Array<{ id: string }>).map((row) => this.connection(row.id)!)
  }
  private currentCategoryMappings(connection: FeishuConnection) {
    const names = new Set(this.repository.effectiveRules().categories.map(({ name }) => name))
    return Object.fromEntries(Object.entries(connection.categoryOptions).filter(([name]) => names.has(name)))
  }
  private publicConnection(connection: FeishuConnection | null) { if (!connection) return null; return { id: connection.id, name: connection.name, approvalName: connection.approvalName, appId: connection.appId, hasAppSecret: connection.hasAppSecret, hasVerificationToken: connection.hasVerificationToken, tenantKey: connection.tenantKey, approvalCode: connection.approvalCode, approvalDefinitionId: connection.approvalDefinitionId, oauthRedirectUrl: connection.oauthRedirectUrl, enabled: connection.enabled, submitMode: connection.submitMode, fields: connection.fields, categoryOptions: this.currentCategoryMappings(connection), revision: connection.revision, updatedAt: connection.updatedAt } }
  private connectionDraft(actor: ExpensesActor, connectionId = CONNECTION_ID): FeishuConnectionDraft | null {
    this.requireAdmin(actor)
    const row = this.db.prepare('select * from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as unknown as ConnectionDraftRow | undefined
    if (!row) return null
    return {
      id: row.connection_id,
      name: row.name, approvalName: row.approval_name, appId: row.app_id, appSecretConfigured: Boolean(row.encrypted_app_secret), verificationTokenConfigured: Boolean(row.encrypted_verification_token), tenantKey: row.tenant_key,
      approvalCode: row.approval_code, approvalDefinitionId: row.approval_definition_id, oauthRedirectUrl: row.oauth_redirect_url, enabled: Boolean(row.enabled), submitMode: row.submit_mode,
      fields: JSON.parse(row.fields_json) as FeishuFieldMapping,
      categoryOptions: JSON.parse(row.category_options_json) as Record<string, string>, updatedAt: row.updated_at,
    }
  }
  private connectionDrafts(actor: ExpensesActor) {
    this.requireAdmin(actor)
    return (this.db.prepare('select connection_id from expenses_feishu_connection_drafts_v2 where auth_user_id = ? order by updated_at desc, connection_id').all(actor.authUserId) as Array<{ connection_id: string }>).map((row) => this.connectionDraft(actor, row.connection_id)!)
  }
  private definitionConnection(actor: ExpensesActor, connectionId = CONNECTION_ID) {
    this.requireAdmin(actor)
    const existing = this.connection(connectionId, false)
    const draft = this.connectionDraft(actor, connectionId)
    if (!draft && !existing) throw new HttpError(409, '请先填写 App ID、App Secret 和 Approval Code')
    const draftSecretRow = this.db.prepare('select encrypted_app_secret, encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string; encrypted_verification_token: string } | undefined
    const appSecret = draftSecretRow?.encrypted_app_secret ? this.decrypt(draftSecretRow.encrypted_app_secret) : existing?.appSecret ?? ''
    const verificationToken = draftSecretRow?.encrypted_verification_token ? this.decrypt(draftSecretRow.encrypted_verification_token) : existing?.verificationToken ?? ''
    if (!appSecret) throw new HttpError(400, '请先填写 App Secret')
    if (draft) return { ...draft, id: connectionId, appSecret, hasAppSecret: true, verificationToken, hasVerificationToken: Boolean(verificationToken), revision: existing?.revision ?? 1, updatedAt: draft.updatedAt }
    return existing!
  }
  private resolveDefaultConnection(authUserId: string) {
    return resolveDefaultFeishuConnection(this.db, authUserId, this.connections(), (userId, id) => this.creationIdentity(userId, id), () => this.timestamp())
  }
  listTargets(actor: ExpensesActor, sharedEnabled = false) {
    return listFeishuTargets(this.connections(), actor.authUserId, (userId, id) => this.creationIdentity(userId, id), (userId, id) => this.selfBindingCapability(userId, id).selfBindAllowed, this.resolveDefaultConnection(actor.authUserId), (userId, id) => this.targetIdentityAvailability(userId, id, sharedEnabled))
  }
  private targetIdentityAvailability(authUserId: string, connectionId: string, sharedEnabled: boolean) {
    const capability = this.selfBindingCapability(authUserId, connectionId, sharedEnabled)
    const verifyOwnIdentityAllowed = 'verifyOwnIdentityAllowed' in capability && capability.verifyOwnIdentityAllowed === true
    if (this.creationIdentity(authUserId, connectionId)) return { verifyOwnIdentityAllowed }
    const projection = this.sharedProjectionReady ? this.db.prepare('select status from expenses_shared_identity_projection where connection_id=? and auth_user_id=?').get(connectionId, authUserId) : undefined
    return { verifyOwnIdentityAllowed, identityReason: projection ? 'shared_identity_unavailable' : verifyOwnIdentityAllowed ? 'legacy_verification_required' : capability.selfBindAllowed ? 'organization_verification_required' : 'admin_managed' }
  }
  defaultBatchTarget(actor: ExpensesActor) {
    const connections = this.connections()
    const defaultConnectionId = this.resolveDefaultConnection(actor.authUserId).connectionId
    return defaultBatchTarget(defaultConnectionId ? this.connection(defaultConnectionId, false) : null, actor.authUserId, (userId, id) => this.creationIdentity(userId, id), connections)
  }
  selectBatchTarget(batchId: string, connectionIdInput: unknown, expectedUpdatedAt: unknown, actor: ExpensesActor, sharedEnabled = false) {
    if (connectionIdInput === '') {
      const version = typeof expectedUpdatedAt === 'string' ? expectedUpdatedAt.trim() : ''
      return this.repository.setBatchFeishuTarget(batchId, { connectionId: '', approvalCode: '' }, version, actor)
    }
    const connectionId = stableConnectionId(connectionIdInput, false)
    const connection = this.connection(connectionId)!
    const capability = this.selfBindingCapability(actor.authUserId, connectionId, sharedEnabled)
    // Selecting a draft workflow exposes verification; submission still requires creationIdentity.
    const canSelectUnbound = capability.selfBindAllowed || ('verifyOwnIdentityAllowed' in capability && capability.verifyOwnIdentityAllowed === true)
    return selectBatchTarget(this.repository, batchId, connection, expectedUpdatedAt, actor, this.creationIdentity(actor.authUserId, connectionId), canSelectUnbound)
  }
  setDefaultConnection(connectionIdInput: unknown, actor: ExpensesActor) {
    const connectionId = stableConnectionId(connectionIdInput, false)
    if (!this.connection(connectionId, false)?.enabled || !this.creationIdentity(actor.authUserId, connectionId)) throw new HttpError(409, '只能把已启用且已绑定身份的飞书连接设为默认')
    this.db.prepare(`insert into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)
      on conflict(auth_user_id) do update set connection_id=excluded.connection_id,updated_at=excluded.updated_at`
    ).run(actor.authUserId, connectionId, this.timestamp())
    return { defaultConnectionId: connectionId }
  }
  getStatus(actor: ExpensesActor) {
    const connections = this.connections()
    const identities = connections.flatMap((connection) => {
      const identity = this.identity(actor.authUserId, connection.id)
      return identity ? [identity] : []
    })
    const eventSync = actor.isPlatformAdmin && connections.length ? this.db.prepare(`select
      sum(case when status in ('pending','preparing','processing','unknown','failed') then 1 else 0 end) as pending,
      sum(case when status='dead_letter' then 1 else 0 end) as failed
      from expenses_feishu_events_v2`).get() as { pending: number | null; failed: number | null } : null
    const safeConnections = actor.isPlatformAdmin
      ? connections.map((connection) => this.publicConnection(connection))
      : connections.filter((connection) => connection.enabled).map((connection) => ({ id: connection.id, name: connection.name, approvalName: connection.approvalName, submitMode: connection.submitMode, enabled: true }))
    const eligibleConnections = connections.filter((connection) => connection.enabled && this.creationIdentity(actor.authUserId, connection.id))
      .map((connection) => ({ id: connection.id, name: connection.name, submitMode: connection.submitMode }))
    const defaultConnection = this.resolveDefaultConnection(actor.authUserId)
    return {
      connections: safeConnections,
      connectionDrafts: actor.isPlatformAdmin ? this.connectionDrafts(actor) : undefined,
      identities,
      defaultConnectionId: defaultConnection.connectionId,
      defaultConnectionResolution: defaultConnection.resolution,
      eligibleConnections,
      eventSync: eventSync ? { pending: eventSync.pending ?? 0, failed: eventSync.failed ?? 0 } : undefined,
    }
  }
  setupStatus(actor: ExpensesActor) {
    const defaultConnection = this.resolveDefaultConnection(actor.authUserId)
    const defaultConnectionId = defaultConnection.connectionId
    const connection = defaultConnectionId ? this.connection(defaultConnectionId, false) : null
    const identity = connection ? this.creationIdentity(actor.authUserId, connection.id) : null
    const eligibleConnections = this.connections().flatMap((candidate) => {
      if (!candidate.enabled || !this.creationIdentity(actor.authUserId, candidate.id)) return []
      return [{ id: candidate.id, name: candidate.name, submitMode: candidate.submitMode }]
    })
    const receiptAccount = this.db.prepare('select encrypted_value, updated_at from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId) as { encrypted_value: string; updated_at: string } | undefined
    let receiptAccountConfigured = false
    if (receiptAccount?.encrypted_value) {
      try {
        receiptAccountConfigured = Boolean(this.decrypt(receiptAccount.encrypted_value).trim())
      } catch {
        receiptAccountConfigured = false
      }
    }
    const connectionConfigured = Boolean(connection?.enabled)
    const identityConfigured = Boolean(identity)
    return {
      ready: eligibleConnections.length > 0,
      defaultConnectionId,
      defaultConnectionResolution: defaultConnection.resolution,
      eligibleConnections,
      connectionConfigured,
      identityConfigured,
      receiptAccountConfigured,
      identity: identity ? {
        feishuUserName: identity.feishuUserName,
        adminManaged: identity.adminManaged,
      } : null,
      receiptAccountUpdatedAt: receiptAccountConfigured ? receiptAccount?.updated_at ?? '' : '',
    }
  }
  assertUserSetupReady(actor: ExpensesActor) {
    const status = this.setupStatus(actor)
    if (!status.ready) {
      if (!this.connections().some((connection) => connection.enabled)) throw new HttpError(409, 'Expenses 飞书报销流程尚未配置或已停用，请联系管理员')
      throw new HttpError(409, '请先绑定飞书账号后再使用报销工作台')
    }
    return status
  }

  saveConnectionDraft(value: unknown, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const input = connectionDraftInput(value)
    const connectionId = stableConnectionId(input.id)
    const current = this.connectionDraft(actor, connectionId)
    const appSecret = text(input.appSecret) || (current?.appSecretConfigured
      ? this.decrypt((this.db.prepare('select encrypted_app_secret from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string }).encrypted_app_secret)
      : '')
    const verificationToken = text(input.verificationToken) || (current?.verificationTokenConfigured
      ? this.decrypt((this.db.prepare('select encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_verification_token: string }).encrypted_verification_token)
      : '')
    const timestamp = this.timestamp()
    this.db.prepare(`insert into expenses_feishu_connection_drafts_v2(connection_id,auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(connection_id,auth_user_id) do update set name=excluded.name,approval_name=excluded.approval_name,app_id=excluded.app_id,encrypted_app_secret=excluded.encrypted_app_secret,encrypted_verification_token=excluded.encrypted_verification_token,tenant_key=excluded.tenant_key,approval_code=excluded.approval_code,approval_definition_id=excluded.approval_definition_id,oauth_redirect_url=excluded.oauth_redirect_url,enabled=excluded.enabled,submit_mode=excluded.submit_mode,fields_json=excluded.fields_json,category_options_json=excluded.category_options_json,updated_at=excluded.updated_at`
    ).run(connectionId, actor.authUserId, text(input.name), text(input.approvalName), text(input.appId), appSecret ? this.encrypt(appSecret) : '', verificationToken ? this.encrypt(verificationToken) : '', text(input.tenantKey), text(input.approvalCode), text(input.approvalDefinitionId), text(input.oauthRedirectUrl), input.enabled === false ? 0 : 1, input.submitMode === 'automatic' ? 'automatic' : 'review', JSON.stringify(input.fields ?? {}), JSON.stringify(input.categoryOptions ?? {}), timestamp)
    return this.connectionDraft(actor, connectionId)!
  }
  deleteConnectionDraft(connectionIdInput: unknown, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(connectionIdInput, false)
    const result = this.db.prepare('delete from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').run(connectionId, actor.authUserId)
    if (!result.changes) throw new HttpError(404, '飞书主体草稿不存在或已删除')
    if (connectionId === CONNECTION_ID) this.db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
    return { deleted: connectionId }
  }
  saveConnection(input: FeishuConnectionInput, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(input.id)
    const existing = this.connection(connectionId, false)
    const draftSecretRow = this.db.prepare('select encrypted_app_secret, encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string; encrypted_verification_token: string } | undefined
    const appSecret = text(input.appSecret) || (draftSecretRow?.encrypted_app_secret ? this.decrypt(draftSecretRow.encrypted_app_secret) : '') || existing?.appSecret || ''
    const verificationToken = text(input.verificationToken) || (draftSecretRow?.encrypted_verification_token ? this.decrypt(draftSecretRow.encrypted_verification_token) : '') || existing?.verificationToken || ''
    if (existing && (existing.appId !== text(input.appId) || existing.tenantKey !== text(input.tenantKey))) {
      throw new HttpError(409, '飞书应用或租户切换需使用已验证的正式切换入口')
    }
    const fields = input.fields
    if (!text(input.name) || !text(input.appId) || !appSecret || !text(input.approvalCode) || !text(input.oauthRedirectUrl)) throw new HttpError(400, '请完整填写飞书连接信息')
    const requiredFields: Array<Exclude<keyof FeishuFieldMapping, 'company'>> = ['reason', 'details', 'detailType', 'detailContent', 'detailDate', 'detailAmount', 'account', 'attachments']
    if (!fields || requiredFields.some((key) => !text(fields[key]))) throw new HttpError(400, '请完整填写飞书审批控件 ID')
    let redirect: URL
    try { redirect = new URL(input.oauthRedirectUrl) } catch { throw new HttpError(400, 'OAuth 回调地址无效') }
    if (redirect.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(redirect.hostname)) throw new HttpError(400, 'OAuth 回调地址必须使用 HTTPS')
    const currentCategories = new Set(this.repository.effectiveRules().categories.map((category) => category.name))
    const categoryOptions: Record<string, string> = {}
    for (const [rawCategory, rawOptionId] of Object.entries(input.categoryOptions ?? {})) {
      const category = rawCategory.trim()
      const optionId = text(rawOptionId)
      if (currentCategories.has(category) && optionId) categoryOptions[category] = optionId
    }
    assertOneToOneCategoryOptions(categoryOptions)
    const historicalMappings = existing?.approvalCode === text(input.approvalCode)
      && existing?.fields.detailType === fields.detailType
      ? Object.fromEntries(Object.entries(existing.categoryOptions).filter(([category]) => !currentCategories.has(category)))
      : {}
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      if (existing) archiveConnectionRevision(this.db, connectionId, timestamp)
      this.db.prepare(`insert into expenses_feishu_connections(id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,revision,updated_at)
        values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set name=excluded.name,approval_name=excluded.approval_name,app_id=excluded.app_id,encrypted_app_secret=excluded.encrypted_app_secret,encrypted_verification_token=excluded.encrypted_verification_token,tenant_key=excluded.tenant_key,approval_code=excluded.approval_code,approval_definition_id=excluded.approval_definition_id,oauth_redirect_url=excluded.oauth_redirect_url,enabled=excluded.enabled,submit_mode=excluded.submit_mode,fields_json=excluded.fields_json,category_options_json=excluded.category_options_json,revision=expenses_feishu_connections.revision+1,updated_at=excluded.updated_at`
      ).run(connectionId, text(input.name), text(input.approvalName), text(input.appId), this.encrypt(appSecret), verificationToken ? this.encrypt(verificationToken) : '', text(input.tenantKey), text(input.approvalCode), text(input.approvalDefinitionId), text(input.oauthRedirectUrl), input.enabled === false ? 0 : 1, input.submitMode === 'automatic' ? 'automatic' : 'review', JSON.stringify(fields), JSON.stringify({ ...historicalMappings, ...categoryOptions }), 1, timestamp)
      this.db.prepare('delete from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').run(connectionId, actor.authUserId)
      if (connectionId === CONNECTION_ID) this.db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return this.publicConnection(this.connection(connectionId))
  }
  canonicalPromotionPlan(connectionId: string) { return planCanonicalPromotion(this.db, connectionId) }
  async promoteCanonicalCredentials(connectionId: string, value: unknown) {
    return promoteCanonicalCredentials(connectionId, value, { connection: (id) => this.connection(id)!, promote: (input, authority) => this.promoteCanonicalConnection(input, authority) })
  }
  async promoteCanonicalConnection(value: unknown, actor: ExpensesActor | SystemPromotionAuthority) {
    return promoteCanonicalConnection(value, actor, {
      db: this.db, codec: this.credentialCodec, requireAdmin: (a) => this.requireAdmin(a),
      parseInput: (raw) => connectionDraftInput(raw), connection: (id) => this.connection(id)!,
      publicConnection: (connection) => this.publicConnection(connection),
      getApprovalDefinition: (connection) => this.api.getApprovalDefinition(connection),
      getApprovalInstance: (connection, code) => this.api.getApprovalInstance(connection, code),
      validateDefinition: (connection, definition) => { validateDefinition(connection, definition, this.currentCategoryMappings(connection)) },
      encrypt: (plainText) => this.encrypt(plainText), timestamp: () => this.timestamp(),
    })
  }
  async verifyConnection(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    this.requireAdmin(actor)
    const connection = this.connection(stableConnectionId(connectionIdInput))!
    const definition = await this.api.getApprovalDefinition(connection)
    validateDefinition(connection, definition, this.currentCategoryMappings(connection))
    return { ok: true, approvalCode: connection.approvalCode, definitionName: approvalDefinitionName(definition), checkedFields: Object.keys(connection.fields).length, checkedCategoryOptions: Object.keys(this.currentCategoryMappings(connection)).length }
  }
  async readDefinition(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    const connection = this.definitionConnection(actor, stableConnectionId(connectionIdInput))
    const definition = await this.api.getApprovalDefinition(connection)
    const detailWidget = hasTopLevelWidgetType(definition, connection.fields.details, ['fieldList'])
      ? widgetById(definition, connection.fields.details)!
      : pickTopLevelWidget(definition, ['fieldList'], ['费用明细', '明细'], '费用明细')
    const namedCompanyWidgets = definitionFormWidgets(definition).filter((widget) => text(widget.name) === '所属公司')
    if (namedCompanyWidgets.length > 1) throw new HttpError(409, '审批定义中存在多个“所属公司”控件，请确认流程定义')
    const companyWidget = namedCompanyWidgets[0]
    if (companyWidget && !['radio', 'radioV2'].includes(text(companyWidget.type))) throw new HttpError(409, `“所属公司”控件类型暂不支持自动选择：${text(companyWidget.type) || '未知'}`)
    const fields: FeishuFieldMapping = {
      company: companyWidget ? text(companyWidget.id) : '',
      reason: hasTopLevelWidgetType(definition, connection.fields.reason, ['textarea', 'input']) ? connection.fields.reason : pickTopLevelWidget(definition, ['textarea', 'input'], ['报销事由', '事由', '费用原因', '原因'], '报销事由').id as string,
      details: detailWidget.id as string,
      detailType: hasWidgetType(detailWidget, connection.fields.detailType, ['radio', 'radioV2']) ? connection.fields.detailType : pickWidget(detailWidget, ['radio', 'radioV2'], ['报销类型', '费用类型', '类型'], '明细 / 报销类型').id as string,
      detailContent: hasWidgetType(detailWidget, connection.fields.detailContent, ['input', 'textarea']) ? connection.fields.detailContent : pickWidget(detailWidget, ['input', 'textarea'], ['内容', '项目', '说明'], '明细 / 内容').id as string,
      detailDate: hasWidgetType(detailWidget, connection.fields.detailDate, ['date']) ? connection.fields.detailDate : pickWidget(detailWidget, ['date'], ['日期', '时间'], '明细 / 日期').id as string,
      detailAmount: hasWidgetType(detailWidget, connection.fields.detailAmount, ['amount', 'number']) ? connection.fields.detailAmount : pickWidget(detailWidget, ['amount', 'number'], ['金额', '费用'], '明细 / 金额', ['金额']).id as string,
      account: hasTopLevelWidgetType(definition, connection.fields.account, ['textarea', 'input', 'account', 'radio', 'radioV2']) ? connection.fields.account : pickTopLevelWidget(definition, ['textarea', 'input', 'account', 'radio', 'radioV2'], ['报销款收款账户', '收款账户', '收款账号', '收款信息', '收款方式', '银行卡', '银行', '卡号', '账号', '账户'], '报销款收款账户').id as string,
      attachments: hasTopLevelWidgetType(definition, connection.fields.attachments, ['attachment', 'attachmentV2']) ? connection.fields.attachments : pickTopLevelWidget(definition, ['attachment', 'attachmentV2'], ['附件', '发票', '凭证'], '附件').id as string,
    }
    const categoryChoices = widgetOptionChoices(widgetById(detailWidget, fields.detailType))
    const accountWidget = widgetById(definition, fields.account)
    assertSupportedAccountWidget(accountWidget)
    const accountChoices = widgetOptionChoices(accountWidget)
    const companyChoices = widgetOptionChoices(companyWidget)
    const categories = this.repository.effectiveRules().categories.map((category) => category.name)
    return { ok: true, approvalCode: connection.approvalCode, definitionName: approvalDefinitionName(definition), fields, categoryOptions: categoryOptionMap(categories, categoryChoices, connection.categoryOptions), categoryChoices, accountChoices, accountWidgetType: text(accountWidget?.type), companyChoices, companyWidgetType: text(companyWidget?.type) }
  }
  async subscribeApproval(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { this.requireAdmin(actor); const connection = this.connection(stableConnectionId(connectionIdInput))!; if (!connection.verificationToken) throw new HttpError(400, '请先填写并保存飞书 Verification Token'); await this.api.subscribeApproval(connection); return { ok: true, approvalCode: connection.approvalCode } }
  private expenseTypeChoices(connection: FeishuConnection, definition: Record<string, unknown>) {
    const detail = widgetById(definition, connection.fields.details)
    const widget = widgetById(detail, connection.fields.detailType)
    const choices = widgetOptionChoices(widget)
    if (text(detail?.type) !== 'fieldList' || !['radio', 'radioV2'].includes(text(widget?.type)) || !choices.length) {
      throw new HttpError(409, '当前飞书表单的费用类型选项不可用，请核对审批流程配置')
    }
    if (new Set(choices.map(({ label }) => label)).size !== choices.length) {
      throw new HttpError(409, '当前飞书表单有同名费用类型，请调整飞书表单后重试')
    }
    return choices
  }

  async batchExpenseTypes(batchId: string, actor: ExpensesActor) {
    const batch = this.repository.getBatch(batchId, actor.authUserId)
    if (!batch) throw new HttpError(404, '未找到该报销批次')
    const connectionId = batch.feishu_target_connection_id
    if (!connectionId) throw new HttpError(409, '请先选择报销流程')
    const revision = this.revisionForBatch(batchId, actor)
    const active = this.connection(connectionId)!
    const connection = revision ? this.revisionReader(revision, true).connection : active
    if (!active.enabled || connection.approvalCode !== batch.feishu_target_approval_code) {
      throw new HttpError(409, '批次所选审批流程已变化，请重新选择')
    }
    const definition = await this.api.getApprovalDefinition(connection)
    const current = this.repository.getBatch(batchId, actor.authUserId)
    if (current?.feishu_target_connection_id !== connectionId
      || current.feishu_target_approval_code !== batch.feishu_target_approval_code
      || this.connectionRow(connectionId)?.revision !== active.revision) {
      throw new HttpError(409, '批次所选审批流程已变化，请刷新后重试')
    }
    const requirements = connectRequirements(definition, connection.fields.details, connection.fields.detailType)
    return {
      categoryOptions: this.expenseTypeChoices(connection, definition).map((choice) => ({
        ...choice,
        ...detailRowConnectCapability(requirements, choice.value),
      })),
    }
  }

  async availableOptions(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { const connection = this.connection(stableConnectionId(connectionIdInput))!; if (!connection.enabled) throw new HttpError(409, '飞书集成已停用'); const definition = await this.api.getApprovalDefinition(connection); const accountWidget = widgetById(definition, connection.fields.account); return { connectionId: connection.id, accountOptions: widgetOptionChoices(accountWidget), accountWidgetType: text(accountWidget?.type), categoryOptions: widgetOptionChoices(widgetById(definition, connection.fields.detailType)), actorAuthUserId: actor.authUserId } }
  private identityFromRow(row: IdentityRow): FeishuIdentityLink { return { connectionId: row.connection_id, authUserId: row.auth_user_id, feishuUserId: row.feishu_user_id, feishuUserName: row.feishu_user_name, accountOptionId: row.account_option_id, adminManaged: Boolean(row.admin_managed), updatedAt: row.updated_at } }
  identity(authUserId: string, connectionId = CONNECTION_ID) {
    const row = this.db.prepare('select * from expenses_feishu_identity_links where connection_id = ? and auth_user_id = ?').get(connectionId, authUserId) as unknown as IdentityRow | undefined
    if (this.sharedProjectionReady) {
      const shared=this.db.prepare('select * from expenses_shared_identity_projection where connection_id=? and auth_user_id=?').get(connectionId,authUserId) as {tenant_key:string;app_id:string;user_id:string;status:string}|undefined
      const current=this.connectionRow(connectionId)
      if (shared && (!this.sharedIdentityValidated || shared.status!=='active' || shared.tenant_key!==current?.tenant_key || shared.app_id!==current?.app_id || shared.user_id!==row?.feishu_user_id)) return null
    }
    return row ? this.identityFromRow(row) : null
  }
  private identityAvailabilityHost() { return { sharedProjectionReady: this.sharedProjectionReady, sharedIdentityValidated: this.sharedIdentityValidated, connectionRow: (id: string) => this.connectionRow(id), identity: (user: string, id: string) => this.identity(user, id), isAdminManagedIdentity: (user: string, id: string) => this.isAdminManagedIdentity(user, id) } }
  private creationIdentity(authUserId: string, connectionId: string) { return creationIdentity(this.db, authUserId, connectionId, this.identityAvailabilityHost()) }
  personalIdentityConnections(): IdentityConnection[] {return this.connections().map(c=>({module:'expenses',connectionId:c.id,tenantKey:c.tenantKey??'',appId:c.appId,name:canonicalTenantName(this.db,c.id,c.appId,c.tenantKey??'')||c.name,enabled:c.enabled}))}
  sharedIdentityConnections(): IdentityConnection[] {return this.personalIdentityConnections().filter(c=>Boolean(c.tenantKey))}
  selfBindingCapability(authUserId: string, connectionId: string, sharedEnabled = false) { return selfBindingCapability(this.db, authUserId, connectionId, sharedEnabled, this.identityAvailabilityHost()) }
  private isAdminManagedIdentity(authUserId: string, connectionId: string) {
    const row = this.db.prepare('select admin_managed from expenses_feishu_identity_links where connection_id = ? and auth_user_id = ?').get(connectionId, authUserId) as { admin_managed: number } | undefined
    return Boolean(row?.admin_managed)
  }
  async synchronizeSharedIdentity(actor: ExpensesActor, cookie: string, bridge: IdentityBridge) {
    const connections=this.sharedIdentityConnections(), resolved=await bridge.resolve(cookie,connections)
    this.sharedIdentityValidated=true
    if (!this.sharedProjectionReady) {
      this.db.exec(`create table if not exists expenses_shared_identity_projection (
        connection_id text not null,auth_user_id text not null,tenant_key text not null,app_id text not null,
        user_id text not null,status text not null,version integer not null,primary key(connection_id,auth_user_id))`)
      this.sharedProjectionReady=true
    }
    this.db.exec('begin immediate')
    try {
      for (const c of connections) {
        const result=resolved.find(r=>r.connectionId===c.connectionId)
        if (!result) throw new HttpError(503,'共享身份响应不完整，请重试')
        const global=result.identity
        const prior=this.db.prepare('select 1 from expenses_shared_identity_projection where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId)
        if (!global && !prior) continue
        if (global && (global.authUserId!==actor.authUserId || global.tenantKey!==c.tenantKey)) throw new HttpError(409,'共享身份组织或账号不匹配')
        let status=global?.status==='active'&&c.enabled?'active':'blocked'
        const local=this.db.prepare('select * from expenses_feishu_identity_links where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId) as unknown as IdentityRow|undefined
        const claimed=global?this.db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id=? and feishu_user_id=?').get(c.connectionId,global.userId) as {auth_user_id:string}|undefined:undefined
        if (global && ((local && local.feishu_user_id!==global.userId) || (claimed && claimed.auth_user_id!==actor.authUserId))) status='blocked'
        this.db.prepare(`insert into expenses_shared_identity_projection values(?,?,?,?,?,?,?) on conflict(connection_id,auth_user_id) do update set
          tenant_key=excluded.tenant_key,app_id=excluded.app_id,user_id=excluded.user_id,status=excluded.status,version=excluded.version`).run(c.connectionId,actor.authUserId,c.tenantKey,c.appId,global?.userId??'',status,global?.version??0)
        if (status==='active' && global && !local) {
          this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)`).run(c.connectionId,actor.authUserId,global.userId,global.displayName,'',this.timestamp())
          this.db.prepare('insert into expenses_audit_logs(id,actor_auth_user_id,actor_display_name,action,category_name,summary,created_at) values(?,?,?,?,?,?,?)').run(randomUUID(),actor.authUserId,actor.displayName,'shared_feishu_identity_applied',c.connectionId,'使用已验证的共享飞书身份',this.timestamp())
        }
      }
      this.db.exec('commit')
    } catch(error) {this.db.exec('rollback');throw error}
  }
  receiptAccountSetting(actor: ExpensesActor) {
    const row = this.db.prepare('select * from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId) as unknown as ReceiptAccountRow | undefined
    if (!row) return { value: RECEIPT_ACCOUNT_TEMPLATE, configured: false, updatedAt: '' }
    try { return { value: this.decrypt(row.encrypted_value), configured: true, updatedAt: row.updated_at } }
    catch { throw new HttpError(409, '已保存的收款账户无法解密，请重新填写') }
  }
  updateReceiptAccountSetting(value: unknown, actor: ExpensesActor) {
    const normalized = normalizedReceiptAccount(value)
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`insert into expenses_feishu_receipt_accounts(auth_user_id,encrypted_value,updated_at) values(?,?,?)
        on conflict(auth_user_id) do update set encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at`
      ).run(actor.authUserId, this.encrypt(normalized), timestamp)
      this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, 'feishu_receipt_account_updated', null, '更新本人飞书报销收款账户设置', timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return { value: normalized, configured: true, updatedAt: timestamp }
  }
  private receiptAccountSnapshot(authUserId: string) {
    const row = this.db.prepare('select * from expenses_feishu_receipt_accounts where auth_user_id = ?').get(authUserId) as unknown as ReceiptAccountRow | undefined
    if (!row) throw new HttpError(409, '请先点击报销工作台右上角“收款账户设置”，完整填写户名、收款人账号和开户行')
    try { return { value: this.decrypt(row.encrypted_value), bindingKey: row.updated_at } }
    catch { throw new HttpError(409, '已保存的收款账户无法解密，请重新填写') }
  }
  private receiptAccountState(authUserId: string) {
    const row = this.db.prepare('select encrypted_value, updated_at from expenses_feishu_receipt_accounts where auth_user_id = ?').get(authUserId) as { encrypted_value: string; updated_at: string } | undefined
    if (!row) return { configured: false, bindingKey: '' }
    try { return { configured: Boolean(this.decrypt(row.encrypted_value).trim()), bindingKey: row.updated_at } }
    catch { return { configured: false, bindingKey: row.updated_at } }
  }
  private savedWorkflowDefaults(authUserId: string, connectionId: string) {
    const row = this.db.prepare('select company_option_id, values_json, updated_at from expenses_feishu_user_workflow_defaults where auth_user_id = ? and connection_id = ?')
      .get(authUserId, connectionId) as { company_option_id: string; values_json: string; updated_at: string } | undefined
    if (!row) return { companyOptionId: '', workflowValues: {} as Record<string, string>, updatedAt: '' }
    let workflowValues: Record<string, string> = {}
    try {
      const parsed = JSON.parse(row.values_json) as unknown
      if (object(parsed)) {
        workflowValues = Object.fromEntries(Object.entries(parsed).flatMap(([key, value]) => {
          const cleanKey = text(key)
          const cleanValue = text(value)
          return cleanKey && cleanValue ? [[cleanKey, cleanValue]] : []
        }))
      }
    } catch { workflowValues = {} }
    return {
      companyOptionId: text(row.company_option_id),
      workflowValues,
      updatedAt: row.updated_at,
    }
  }
  private resolveWorkflowDefaults(
    saved: { companyOptionId: string; workflowValues: Record<string, string> },
    companyField: { options: Array<{ value: string; label: string }> } | undefined,
    fields: FeishuWorkflowField[],
  ) {
    const companyOptionId = companyField && saved.companyOptionId && companyField.options.some((option) => option.value === saved.companyOptionId)
      ? saved.companyOptionId
      : ''
    const workflowValues = Object.fromEntries(fields.flatMap((field) => {
      const value = text(saved.workflowValues[field.selectionKey])
      if (!value) return []
      if (field.options.length && !field.options.some((option) => option.value === value)) return []
      return [[field.selectionKey, value]]
    }))
    return { companyOptionId, workflowValues }
  }
  private resolveWorkflowDefaultsConnection(actor: ExpensesActor, connectionIdInput?: unknown) {
    const requestedId = text(connectionIdInput)
    if (requestedId) {
      const connection = this.connection(stableConnectionId(requestedId, false), false)
      if (!connection || !connection.enabled) throw new HttpError(409, '飞书集成已停用或不存在')
      return connection
    }
    const defaultId = this.resolveDefaultConnection(actor.authUserId).connectionId
    if (defaultId) {
      const connection = this.connection(defaultId, false)
      if (connection?.enabled) return connection
    }
    return this.connections().find((connection) => connection.enabled) ?? null
  }
  async workflowDefaultsSetting(actor: ExpensesActor, connectionIdInput?: unknown) {
    const connection = this.resolveWorkflowDefaultsConnection(actor, connectionIdInput)
    if (!connection) return null
    const approvalDefinition = await this.api.getApprovalDefinition(connection)
    const companyWidget = text(connection.fields.company) ? widgetById(approvalDefinition, text(connection.fields.company)) : undefined
    const companyField = companyWidget ? {
      widgetId: text(companyWidget.id),
      name: text(companyWidget.name) || '所属公司',
      required: true,
      options: widgetOptionChoices(companyWidget),
    } : undefined
    const fields = workflowFields(approvalDefinition, connection.fields, [], {})
    const saved = this.savedWorkflowDefaults(actor.authUserId, connection.id)
    const resolved = this.resolveWorkflowDefaults(saved, companyField, fields)
    return {
      connectionId: connection.id,
      connectionName: connection.name,
      approvalName: connection.approvalName,
      ...(companyField ? { companyField } : {}),
      workflowFields: fields,
      companyOptionId: resolved.companyOptionId,
      workflowValues: resolved.workflowValues,
      updatedAt: saved.updatedAt,
    }
  }
  updateWorkflowDefaultsSetting(input: { connectionId?: unknown; companyOptionId?: unknown; workflowValues?: unknown }, actor: ExpensesActor) {
    const connection = this.resolveWorkflowDefaultsConnection(actor, input.connectionId)
    if (!connection) throw new HttpError(409, '尚未配置可用的飞书连接')
    if (input.companyOptionId !== undefined && typeof input.companyOptionId !== 'string') throw new HttpError(400, '默认公司选项格式无效')
    const companyOptionId = typeof input.companyOptionId === 'string' ? input.companyOptionId.trim() : ''
    if (companyOptionId.length > 500) throw new HttpError(400, '默认公司选项过长')
    if (input.workflowValues !== undefined && !object(input.workflowValues)) throw new HttpError(400, '默认审批信息格式无效')
    const rawEntries = input.workflowValues && object(input.workflowValues) ? Object.entries(input.workflowValues) : []
    if (rawEntries.length > 100) throw new HttpError(400, '默认审批信息字段过多')
    const workflowValues: Record<string, string> = {}
    for (const [rawKey, rawValue] of rawEntries) {
      if (rawKey.length > 1_000 || typeof rawValue !== 'string' || rawValue.length > 2_000) throw new HttpError(400, '默认审批信息字段内容无效')
      const cleanKey = rawKey.trim()
      const cleanValue = rawValue.trim()
      if (cleanKey && cleanValue) workflowValues[cleanKey] = cleanValue
    }
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`insert into expenses_feishu_user_workflow_defaults(auth_user_id,connection_id,company_option_id,values_json,updated_at) values(?,?,?,?,?)
        on conflict(auth_user_id,connection_id) do update set company_option_id=excluded.company_option_id,values_json=excluded.values_json,updated_at=excluded.updated_at`
      ).run(actor.authUserId, connection.id, companyOptionId, JSON.stringify(workflowValues), timestamp)
      this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)')
        .run(randomUUID(), actor.authUserId, actor.displayName, 'feishu_workflow_defaults_updated', connection.id, `更新本人飞书审批信息默认设置（${connection.name}）`, timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return {
      connectionId: connection.id,
      connectionName: connection.name,
      companyOptionId,
      workflowValues,
      updatedAt: timestamp,
    }
  }
  canonicalEventTargets() { return canonicalEventTargets(this.db, this.credentialCodec) }
  queueVerifiedEvent(value: unknown, routeConnectionId: string) {
    return queueVerifiedEvent(this.db, this.credentialCodec, value, routeConnectionId, () => this.timestamp())
  }
  private queueOwnedEvent(connectionId: string, instanceCode: string, feishuUserId: string, eventStatus: string): EventRow {
    return queueOwnedEvent(this.db, connectionId, instanceCode, feishuUserId, eventStatus, () => this.timestamp(), true)
  }
  private legacyEventHost() { return { db: this.db, codec: this.credentialCodec, connectionRow: (id: string) => this.connectionRow(id), decrypt: (value: string) => this.decrypt(value), queueOwnedEvent: (id: string, code: string, user: string, status: string) => this.queueOwnedEvent(id, code, user, status) } }
  verifyEvent(body: unknown, connectionIdInput: unknown = CONNECTION_ID) { return verifyLegacyEvent(body, connectionIdInput, this.legacyEventHost()) }
  queueEvent(body: unknown, connectionIdInput: unknown = CONNECTION_ID) { return queueLegacyEvent(body, connectionIdInput, this.legacyEventHost()) as EventRow | null }
  private eventMaintenanceHost() { return { db: this.db, codec: this.credentialCodec, timestamp: () => this.timestamp(), now: () => this.options.now?.() ?? new Date(), connectionForScope: (scope: CredentialScope) => this.connectionForScope(scope), submittedReader: (submission: SubmissionRow) => this.submittedReader(submission), getApprovalInstance: (connection: FeishuConnection, code: string) => this.api.getApprovalInstance(connection, code), returnedTaskSnapshot } }
  async processQueuedEvent(event: EventRow) { return processQueuedEvent(event, this.eventMaintenanceHost()) }
  async resumeQueuedEvents() { return resumeQueuedEvents(this.eventMaintenanceHost()) }
  async refreshSubmittedStatuses(): Promise<void> { await refreshSubmittedStatuses(this.eventMaintenanceHost()) }
  async refreshSubmittedStatusesForUser(ownerAuthUserId: string) { return refreshSubmittedStatuses(this.eventMaintenanceHost(), { ownerAuthUserId }) }
  listInbox(actor: ExpensesActor): FeishuApprovalRecord[] {
    const baseQuery = `select s.id,
      coalesce(nullif(r.batch_id,''),s.batch_id) as batch_id,
      s.owner_auth_user_id,s.actor_username,s.actor_display_name,
      coalesce(nullif(r.batch_title,''),s.batch_title) as batch_title,
      case when r.id is not null then r.total_amount_cents else s.total_amount_cents end as total_amount_cents,
      case when r.id is not null then r.invoice_count else s.invoice_count end as invoice_count,
      s.connection_id,s.connection_name,s.feishu_user_id,s.serial_number,s.return_task_id,s.return_reason,s.detail_pruned_at,
      coalesce(nullif(r.submitted_at,''),s.updated_at) as submitted_at, e.event_status,e.updated_at as event_updated_at
      from expenses_feishu_submissions s
      left join expenses_feishu_revisions r on r.id=(
        select latest.id from expenses_feishu_revisions latest
        where latest.source_submission_id=s.id and latest.status='submitted'
        order by latest.submitted_at desc,latest.updated_at desc,latest.id desc limit 1
      )
      left join (
        select connection_id,instance_code,event_status,updated_at from expenses_feishu_events_v2
        union all
        select 'primary' as connection_id,legacy.instance_code,legacy.event_status,legacy.updated_at
        from expenses_feishu_events legacy
        where not exists (
          select 1 from expenses_feishu_events_v2 current
          where current.connection_id='primary' and current.instance_code=legacy.instance_code
        )
      ) e on e.connection_id=s.connection_id and e.instance_code=s.instance_code
      where s.owner_auth_user_id=? and s.status='submitted' and s.instance_code<>''
      order by coalesce(nullif(r.submitted_at,''),s.updated_at) desc, s.id desc`
    const rows = this.db.prepare(baseQuery).all(actor.authUserId) as unknown as InboxRow[]
    return rows.map((row) => {
      const legacyDetail = (!row.batch_title || row.invoice_count === 0)
        && row.owner_auth_user_id === actor.authUserId
        && typeof (this.repository as Partial<Repository>).getBatchDetail === 'function'
        ? this.repository.getBatchDetail(row.batch_id, actor.authUserId)
        : undefined
      const legacyInvoices = legacyDetail?.items.filter((item) => item.kind === 'invoice' && item.classification_status !== 'deleting') ?? []
      const eventStatus = text(row.event_status).toUpperCase()
      const isOwn = row.owner_auth_user_id === actor.authUserId
      const currentIdentity = isOwn ? this.identity(actor.authUserId, row.connection_id) : null
      const isReturned = eventStatus === 'PENDING' && Boolean(row.return_task_id)
      const status: FeishuApprovalRecord['status'] = eventStatus === 'APPROVED'
        ? 'approved'
        : eventStatus === 'REJECTED'
          ? 'rejected'
          : eventStatus === 'CANCELED' || eventStatus === 'DELETED'
            ? 'canceled'
            : isReturned
              ? 'returned'
              : 'pending'
      return {
        id: row.id,
        connectionId: row.connection_id,
        connectionName: row.connection_name,
        batchId: row.batch_id,
        batchTitle: row.batch_title || legacyDetail?.batch.title || '',
        submittedBy: {
          displayName: row.actor_display_name || row.actor_username,
          username: row.actor_username,
        },
        isOwn,
        canOpenDetail: isOwn && !row.detail_pruned_at,
        status,
        ...(row.serial_number ? { serialNumber: row.serial_number } : {}),
        ...(isReturned && row.return_reason ? { returnReason: row.return_reason } : {}),
        ...(isReturned ? { canRevise: isOwn && !row.detail_pruned_at && currentIdentity?.feishuUserId === row.feishu_user_id } : {}),
        totalAmountCents: row.total_amount_cents || legacyInvoices.reduce((sum, item) => sum + (item.amount_cents ?? 0), 0),
        invoiceCount: row.invoice_count || legacyInvoices.length,
        submittedAt: row.submitted_at,
        statusUpdatedAt: row.event_updated_at || row.submitted_at,
      }
    })
  }
  listIdentityLinks(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(connectionIdInput)
    return (this.db.prepare('select * from expenses_feishu_identity_links where connection_id = ? order by updated_at desc, auth_user_id').all(connectionId) as unknown as IdentityRow[]).map((row) => this.identityFromRow(row))
  }
  async upsertIdentityLink(input: Partial<FeishuIdentityLink>, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(input.connectionId)
    const connection = this.connection(connectionId)!
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    const authUserId = text(input.authUserId)
    const feishuUserId = text(input.feishuUserId)
    const feishuUserName = text(input.feishuUserName)
    const accountOptionId = text(input.accountOptionId)
    if (!authUserId || !feishuUserId) throw new HttpError(400, 'Trada 用户和飞书用户 ID 不能为空')
    if (authUserId.length > 200 || feishuUserId.length > 200 || feishuUserName.length > 200 || accountOptionId.length > 500) throw new HttpError(400, '飞书账号绑定字段过长')
    const definition = await this.api.getApprovalDefinition(connection)
    const accountWidget = widgetById(definition, connection.fields.account)
    assertSupportedAccountWidget(accountWidget)
    const accountWidgetType = text(accountWidget?.type)
    const accountManagedByUser = ['textarea', 'input'].includes(accountWidgetType)
    if (!accountManagedByUser && !accountOptionId) throw new HttpError(400, '请选择飞书收款账户选项')
    if (!accountManagedByUser && !widgetOptionChoices(accountWidget).some((option) => option.value === accountOptionId)) throw new HttpError(400, '所选飞书收款账户不存在，请刷新后重试')
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      const existingFeishu = this.db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id = ? and feishu_user_id = ?').get(connectionId, feishuUserId) as { auth_user_id: string } | undefined
      if (existingFeishu && existingFeishu.auth_user_id !== authUserId) throw new HttpError(409, '该飞书用户已匹配其他 Trada 用户')
      this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,admin_managed,updated_at) values(?,?,?,?,?,?,?)
        on conflict(connection_id,auth_user_id) do update set
        feishu_user_id=excluded.feishu_user_id,feishu_user_name=excluded.feishu_user_name,account_option_id=excluded.account_option_id,admin_managed=1,updated_at=excluded.updated_at`
      ).run(connectionId, authUserId, feishuUserId, feishuUserName, accountOptionId, 1, timestamp)
      this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, 'feishu_identity_mapping_updated', authUserId, `更新飞书审批身份匹配：${authUserId}`, timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return this.identity(authUserId, connectionId)!
  }
  updateAccountOption(accountOptionId: unknown, actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { const connectionId = stableConnectionId(connectionIdInput); const identity = this.identity(actor.authUserId, connectionId); if (!identity) throw new HttpError(409, '请先绑定飞书账号'); if (identity.adminManaged) throw new HttpError(409, '当前飞书审批身份和收款账户由管理员配置，不能自行修改'); const value = text(accountOptionId); if (!value) throw new HttpError(400, '请选择飞书收款账户选项'); const timestamp = this.timestamp(); this.db.prepare('update expenses_feishu_identity_links set account_option_id = ?, updated_at = ? where connection_id = ? and auth_user_id = ?').run(value, timestamp, connectionId, actor.authUserId); return this.identity(actor.authUserId, connectionId) }
  authorizeUrl(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID, popup = false, sharedEnabled = false) {
    const connection = this.connection(stableConnectionId(connectionIdInput))!
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    const adminManaged = this.isAdminManagedIdentity(actor.authUserId, connection.id)
    const canonical = Boolean(canonicalTenantName(this.db, connection.id, connection.appId, connection.tenantKey ?? ''))
    if (adminManaged && (!sharedEnabled || !canonical)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
    const purpose: ExpensesOauthPurpose = adminManaged ? 'verify-own-identity' : 'bind'
    const state = issueExpensesOauthState({
      authUserId: actor.authUserId, connectionId: connection.id, appId: connection.appId,
      tenantKey: connection.tenantKey ?? '', redirectUri: connection.oauthRedirectUrl, connectionRevision: connection.revision,
    }, connection.appSecret, purpose, popup, (this.options.now?.() ?? new Date()).getTime())
    const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize')
    url.searchParams.set('client_id', connection.appId); if (canonical) url.searchParams.set('scope', 'contact:user.employee_id:readonly')
    url.searchParams.set('redirect_uri', connection.oauthRedirectUrl)
    url.searchParams.set('state', state)
    return url.toString()
  }
  oauthStateContext(state: unknown, actor: ExpensesActor) {
    try {
      return verifyExpensesOauthState(state, (id) => {
        const connection = this.connection(id)!
        return {
          appSecret: connection.appSecret,
          context: {
            authUserId: actor.authUserId, connectionId: connection.id, appId: connection.appId,
            tenantKey: connection.tenantKey ?? '', redirectUri: connection.oauthRedirectUrl, connectionRevision: connection.revision,
          },
        }
      }, (this.options.now?.() ?? new Date()).getTime())
    } catch { throw new HttpError(401, '飞书绑定状态校验失败') }
  }
  async completeBinding(code: unknown, state: unknown, actor: ExpensesActor, shared?: {bridge:IdentityBridge;cookie:string}) {
    const { connectionId, purpose } = this.oauthStateContext(state, actor)
    const connection = this.connection(connectionId)!
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    const before = this.db.prepare('select * from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
      .get(connection.id, actor.authUserId) as unknown as IdentityRow | undefined
    const adminManaged = Boolean(before?.admin_managed)
    const canonicalTenant = canonicalTenantName(this.db, connection.id, connection.appId, connection.tenantKey ?? '')
    if (adminManaged && (purpose !== 'verify-own-identity' || !shared || !canonicalTenant)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
    if (!adminManaged && purpose !== 'bind') throw new HttpError(409, '飞书身份验证用途与当前绑定状态不匹配')
    const accessToken = await this.api.exchangeOauthCode(connection, text(code)); const user = await this.api.getUserInfo(accessToken)
    if (connection.tenantKey && text(user.tenant_key) !== connection.tenantKey) throw new HttpError(409, '飞书用户不属于当前连接的租户')
    const feishuUserId = text(user.user_id); if (!feishuUserId) throw new HttpError(409, '飞书未返回 user_id，请为企业自建应用开通“获取用户 user ID”字段权限后重新绑定')
    if (adminManaged) {
      const latest = this.db.prepare('select * from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
        .get(connection.id, actor.authUserId) as unknown as IdentityRow | undefined
      if (!latest?.admin_managed || latest.updated_at !== before?.updated_at || latest.feishu_user_id !== before.feishu_user_id) {
        throw new HttpError(409, '管理员维护的飞书身份已变化，请重新验证')
      }
      try {
        decideAdminManagedOAuthProof({
          adminManaged: true, originalFeishuId: latest.feishu_user_id, originalIdTypeEvidence: 'unknown',
          verifiedUserId: feishuUserId, expectedTenantKey: connection.tenantKey ?? '', verifiedTenantKey: text(user.tenant_key),
        })
      } catch { throw new HttpError(409, '本人飞书身份与管理员维护的绑定不一致，原设置已保留') }
      await shared!.bridge.record(shared!.cookie, {
        module: 'expenses', connectionId: connection.id, appId: connection.appId, tenantKey: connection.tenantKey ?? '',
        name: canonicalTenant!, enabled: true, idType: 'user_id', userId: feishuUserId,
        displayName: text(user.name) || '飞书用户', verification: 'oauth-user-info',
      })
      const after = this.db.prepare('select * from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
        .get(connection.id, actor.authUserId) as unknown as IdentityRow | undefined
      if (!after?.admin_managed || after.updated_at !== latest.updated_at || after.feishu_user_id !== feishuUserId) {
        throw new HttpError(409, '管理员维护的飞书身份已变化，请重新验证')
      }
      await this.synchronizeSharedIdentity(actor, shared!.cookie, shared!.bridge)
      return this.identity(actor.authUserId, connection.id)
    }
    if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
    if (shared && connection.tenantKey && text(user.tenant_key)===connection.tenantKey) {
      await shared.bridge.record(shared.cookie,{module:'expenses',connectionId:connection.id,appId:connection.appId,tenantKey:connection.tenantKey,name:canonicalTenant||connection.name,enabled:true,idType:'user_id',userId:feishuUserId,displayName:text(user.name)||'飞书用户',verification:'oauth-user-info'})
    }
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      const currentIdentity = this.identity(actor.authUserId, connection.id)
      if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
      this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)
        on conflict(connection_id,auth_user_id) do update set
        feishu_user_id=excluded.feishu_user_id,feishu_user_name=excluded.feishu_user_name,updated_at=excluded.updated_at`
      ).run(connection.id, actor.authUserId, feishuUserId, text(user.name), currentIdentity?.accountOptionId ?? '', timestamp)
      if (!systemDefaultFeishuConnection(this.db)) this.db.prepare('insert or ignore into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)').run(actor.authUserId, connection.id, timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    if (shared) await this.synchronizeSharedIdentity(actor,shared.cookie,shared.bridge)
    return this.identity(actor.authUserId, connection.id)
  }
  async preview(batchId: string, actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID, invoiceGroupTarget?: string | { groupId?: string; category?: string }) {
    const detail = this.repository.getBatchExportDetail(batchId, actor.authUserId)
    if (!detail) throw new HttpError(404, '未找到该报销批次')
    const groups = detail.batch.invoiceApprovalGroups ?? []
    const targetGroupId = typeof invoiceGroupTarget === 'string' ? invoiceGroupTarget : invoiceGroupTarget?.groupId
    const targetCategoryInput = typeof invoiceGroupTarget === 'string' ? undefined : invoiceGroupTarget?.category
    const targetGroupIndex = targetGroupId !== undefined ? groups.findIndex((group) => group.id === targetGroupId) : -1
    if (targetGroupId !== undefined && targetGroupIndex < 0) throw new HttpError(404, '未找到该发票组')
    const targetGroup = targetGroupIndex >= 0 ? groups[targetGroupIndex] : undefined
    if (targetGroup && targetCategoryInput !== undefined && targetCategoryInput !== targetGroup.category) {
      throw new HttpError(400, '发票组与费用分类不匹配')
    }
    const forGrouping = targetGroupId !== undefined || targetCategoryInput !== undefined
    const connectionId = stableConnectionId(connectionIdInput)
    if (!detail.batch.feishu_target_connection_id || !detail.batch.feishu_target_approval_code) throw new HttpError(409, '请先为该报销批次选择所属组织和审批流程')
    if (detail.batch.feishu_target_connection_id !== connectionId) throw new HttpError(409, '本次预览流程与批次所选流程不一致')
    if (detail.batch.feishuRevision && detail.batch.feishuRevision.connectionId !== connectionId) throw new HttpError(409, '退回修订必须使用原飞书连接和审批流程')
    const revision = this.revisionForBatch(batchId, actor)
    const connection = revision ? this.revisionReader(revision, true).connection : this.connection(connectionId)!
    if (connection.approvalCode !== detail.batch.feishu_target_approval_code) throw new HttpError(409, '批次所选审批流程已变化，请重新选择')
    if (!this.connection(connectionId)?.enabled) throw new HttpError(409, '飞书集成已停用')
    if (revision && connection.approvalCode !== revision.approval_code) throw new HttpError(409, '原审批流程配置已变化，不能切换流程重提')
    const approvalDefinition = await this.api.getApprovalDefinition(connection)
    const identity = revision ? this.identity(actor.authUserId, connection.id) : this.creationIdentity(actor.authUserId, connection.id)
    if (!identity) throw new HttpError(409, '请先绑定飞书账号')
    const definition = validateDefinition(connection, approvalDefinition, undefined, identity.accountOptionId)
    const categoryChoices = this.expenseTypeChoices(connection, approvalDefinition)
    const optionsById = new Map(categoryChoices.map(({ value, label }) => [value, label]))
    const idsByLabel = new Map(categoryChoices.map(({ value, label }) => [label, value]))
    const companyWidget = text(definition.fields.company) ? widgetById(approvalDefinition, text(definition.fields.company)) : undefined
    const companyField = companyWidget ? {
      widgetId: text(companyWidget.id),
      name: text(companyWidget.name) || '所属公司',
      required: true,
      options: widgetOptionChoices(companyWidget),
    } : undefined
    if (!forGrouping) {
      assertNoOpenBatchExceptions(detail.exceptions); assertNoDuplicateInvoices(detail.items); assertBatchInformationConfirmed(detail.items)
    }
    const targetCategory = targetGroup?.category ?? targetCategoryInput
    const categoryNames = [...new Set([
      ...detail.items.map((item) => text(item.classification_category)),
      ...(targetCategory ? [targetCategory] : []),
    ].filter(Boolean))]
    const categoryOptions = Object.fromEntries(categoryNames.map((category) => {
      const legacyId = Object.hasOwn(connection.categoryOptions, category) ? connection.categoryOptions[category] : undefined
      return [category, idsByLabel.get(category) ?? (legacyId && optionsById.has(legacyId) ? legacyId : '')]
    }))
    const activeAttachments = (detail.attachments ?? []).filter((attachment) => attachment.status === 'active')
    const itineraryAttachments = activeAttachments.filter((attachment) => !attachment.batch_item_id).map((attachment) => ({
      id: attachment.id,
      original_filename: attachment.original_filename,
      media_type: attachment.media_type,
      stored_size_bytes: attachment.stored_size_bytes,
    }))
    const standaloneInvoiceAttachments = planStandaloneInvoiceAttachments(detail)
    const standaloneNameById = new Map(standaloneInvoiceAttachments.map((entry) => [entry.attachment.id, entry.uploadFilename]))
    const invoiceAttachments = activeAttachments.filter((attachment) => Boolean(attachment.batch_item_id)).map((attachment) => ({
      id: attachment.id,
      batch_item_id: attachment.batch_item_id!,
      original_filename: attachment.original_filename,
      media_type: attachment.media_type,
      stored_size_bytes: attachment.stored_size_bytes,
      delivery: isPdfMergeableMediaType(attachment.media_type) ? 'pdf' as const : 'standalone' as const,
      upload_filename: standaloneNameById.get(attachment.id) ?? null,
    }))
    const activeGroups = groups.filter((group) => group.itemIds.length > 0)
    const preview = previewFromItems(detail.items, actor, activeGroups, categoryOptions, activeAttachments.length)
    const unmapped = preview.details.filter((row) => !categoryOptions[row.category]).map((row) => row.category)
    if (!forGrouping && unmapped.length) throw new HttpError(409, `以下报销类型在当前飞书表单中不可用，请重新选择：${[...new Set(unmapped)].join('、')}`)
    let connectRows: Array<{ category: string; groupId?: string; groupLabel?: string }>
    if (!forGrouping) {
      connectRows = preview.details
    } else if (targetGroup) {
      const existingRow = preview.details.find((row) => row.groupId === targetGroup.id)
      connectRows = existingRow
        ? [existingRow]
        : categoryOptions[targetGroup.category]
          ? [{ category: targetGroup.category, groupId: targetGroup.id, groupLabel: invoiceGroupLabel(targetGroupIndex) }]
          : []
    } else {
      connectRows = targetCategoryInput && categoryOptions[targetCategoryInput] ? [{ category: targetCategoryInput }] : []
    }
    const usedCategoryOptionIds = new Set(connectRows.map((row) => categoryOptions[row.category]).filter(Boolean))
    const requiredConnectFields = definition.connectRequirements.filter((requirement) => (!forGrouping || requirement.placement === 'detailRow')
      && (requirement.placement !== 'detailRow' || connectRows.length > 0)
      && (requirement.categoryOptionIds.length === 0 || requirement.categoryOptionIds.some((optionId) => usedCategoryOptionIds.has(optionId))))
    const fields = await buildConnectFields({ requiredConnectFields, connection, categoryOptions, previewDetails: connectRows, feishuUserId: identity.feishuUserId, api: this.api, activityMetadataFor: (currentConnection, code) => this.activityMetadataFor(currentConnection, code), connectMetadataBudgetMs: this.options.connectMetadataBudgetMs })
    const relevantGroups = forGrouping ? (targetGroup ? [targetGroup] : []) : activeGroups
    const groupFields = new Map(relevantGroups.map((group) => {
      const applicable = fields.filter((field) => field.groupId === group.id)
      const required = applicable.filter((field) => field.required)
      // A group carries one approval. It cannot satisfy a row with multiple required controls.
      return [group.id, required.length > 1 ? [] : required.length ? required : applicable]
    }))
    const connectFields = fields.filter((field) => !field.groupId || groupFields.get(field.groupId)?.includes(field)).map((field) => {
      if (!field.groupId) return { ...field, selectedInstanceCode: undefined, selectedLabel: undefined }
      const binding = relevantGroups.find((group) => group.id === field.groupId)?.bindings[field.widgetId]
      return { ...field, selectedInstanceCode: binding?.instanceCode ?? '', selectedLabel: binding?.label ?? '',
        options: forGrouping ? field.options : field.options.filter((option) => option.instanceCode === binding?.instanceCode),
      }
    })
    const unsupportedInvoiceGroups = relevantGroups.filter((group) => !groupFields.get(group.id)?.length).map((group) => preview.details.find((row) => row.groupId === group.id)?.groupLabel ?? group.category)
    const normalizedDetails = preview.details.map((row) => ({ ...row, reimbursementType: optionsById.get(categoryOptions[row.category]), expenseTypeOptionId: categoryOptions[row.category] }))
    const workflow = workflowFields(approvalDefinition, definition.fields, [...new Map(normalizedDetails.map((row) => [row.category, row])).values()], categoryOptions)
    const accountWidget = widgetById(approvalDefinition, definition.fields.account)
    const topLevelWidgets = definitionFormWidgets(approvalDefinition)
    const accountRequirement = ['textarea', 'input'].includes(definition.widgetTypes.account)
      ? receiptAccountRequirement(accountWidget, workflow, topLevelWidgets)
      : undefined
    const receiptAccountState = accountRequirement ? this.receiptAccountState(actor.authUserId) : null
    const receiptAccount = !forGrouping && accountRequirement && !accountRequirement.visibleWhen
      ? this.receiptAccountSnapshot(actor.authUserId)
      : null
    if (!forGrouping && !accountRequirement && !identity.accountOptionId) throw new HttpError(409, '请先配置飞书收款账户选项')
    const savedDefaults = this.savedWorkflowDefaults(actor.authUserId, connection.id)
    const resolvedDefaults = this.resolveWorkflowDefaults(savedDefaults, companyField, workflow)
    return { ...preview, details: normalizedDetails, batchId, batchUpdatedAt: detail.batch.updated_at, connectionId: connection.id, connectionName: connection.name, connectionRevision: connection.revision, definitionFingerprint: approvalDefinitionFingerprint(approvalDefinition), submitMode: connection.submitMode, accountOptionId: identity.accountOptionId, accountBindingKey: receiptAccount?.bindingKey ?? receiptAccountState?.bindingKey ?? identity.updatedAt, ...(accountRequirement ? { receiptAccount: { ...accountRequirement, configured: receiptAccountState!.configured } } : {}), feishuUserId: identity.feishuUserId, feishuUserName: identity.feishuUserName, attachments: ['报销明细.xlsx', '报销附件.pdf', ...standaloneInvoiceAttachments.map((entry) => entry.uploadFilename), ...itineraryAttachments.map((attachment) => attachment.original_filename)], itineraryAttachments, invoiceAttachments, fields: definition.fields, widgetTypes: definition.widgetTypes, companyField, workflowFields: workflow, defaultCompanyOptionId: resolvedDefaults.companyOptionId, defaultWorkflowValues: resolvedDefaults.workflowValues, connectFields, unsupportedInvoiceGroups, exportDate: reimbursementDate(this.options.now?.() ?? new Date()) }
  }
  private async validateConnectSelection(connection: FeishuConnection, feishuUserId: string, field: Awaited<ReturnType<ExpensesFeishuIntegration['preview']>>['connectFields'][number], instanceCode: string) {
    const option = field.options.find((candidate) => candidate.instanceCode === instanceCode)
    if (!option) throw new HttpError(409, `${field.name}的可选审批已变化，请重新预览后选择`)
    const instance = await this.api.getApprovalInstance(connection, instanceCode)
    if (text(instance.user_id || instance.open_id) !== feishuUserId) throw new HttpError(409, `${field.name}不属于当前飞书审批发起人`)
    if (text(instance.status).toUpperCase() !== 'APPROVED') throw new HttpError(409, `${field.name}尚未审批通过，请重新选择`)
    if (!option.approvalCode || text(instance.approval_code) !== option.approvalCode) throw new HttpError(409, `${field.name}所属审批流程不匹配`)
    if (option.activityType) {
      const currentActivityType = activityMetadata(instance).activityType
      if (!currentActivityType || field.categories.some((category) => !activityTypeMatchesCategory(currentActivityType, category))) throw new HttpError(409, `${field.name}的活动经费类型与费用明细不匹配`)
    }
    return option
  }

  async saveInvoiceGroupBinding(batchId: string, actor: ExpensesActor, expectedUpdatedAt: string, groupId: string, widgetId: string, instanceCode: string) {
    const batch = this.repository.getBatch(batchId, actor.authUserId)
    if (!batch) throw new HttpError(404, '未找到该报销批次')
    if (batch.updated_at !== expectedUpdatedAt) throw new HttpError(409, '报销批次已变化，请刷新后重试')
    const targetGroup = (batch.invoiceApprovalGroups ?? []).find((entry) => entry.id === groupId)
    if (!targetGroup) throw new HttpError(404, '未找到该发票组')
    const normalizedInstanceCode = instanceCode.trim()
    const preview = await this.preview(batchId, actor, batch.feishu_target_connection_id, { groupId })
    const field = preview.connectFields.find((entry) => entry.groupId === groupId && entry.widgetId === widgetId)
    if (!field && !(normalizedInstanceCode === '' && Object.hasOwn(targetGroup.bindings, widgetId))) {
      throw new HttpError(400, '该发票组没有此关联审批控件')
    }
    const revision = this.revisionForBatch(batchId, actor)
    const connection = revision ? this.revisionReader(revision, true).connection : this.connection(preview.connectionId)!
    const option = normalizedInstanceCode ? await this.validateConnectSelection(connection, preview.feishuUserId, field!, normalizedInstanceCode) : null
    return this.repository.saveInvoiceApprovalGroups(batchId, expectedUpdatedAt, undefined, actor, {
      groupId, widgetId, instanceCode: normalizedInstanceCode, label: option ? [option.approvalName, option.serialId ? `#${option.serialId}` : option.title || option.instanceCode].filter(Boolean).join(' ') : '',
    })
  }

  private async reconcileRevision(revision: RevisionRow, actor: ExpensesActor) {
    const { connection } = this.revisionReader(revision)
    const current = await this.api.getApprovalInstance(connection, revision.instance_code)
    if (text(current.approval_code) && text(current.approval_code) !== revision.approval_code) throw new HttpError(409, '飞书审批定义不匹配')
    if (text(current.user_id || current.open_id) !== revision.feishu_user_id) throw new HttpError(409, '飞书审批发起人不匹配')
    const stillReturned = returnedTaskSnapshot(current, revision.feishu_user_id)?.taskId === revision.task_id
    if (stillReturned) throw new HttpError(409, '上次重新提交结果仍无法确认；为避免重复重提，请刷新飞书审批后再处理')
    const remoteFormFingerprint = formFingerprint(current.form)
    if (!revision.form_sha256 || remoteFormFingerprint !== revision.form_sha256) {
      throw new HttpError(409, '飞书当前表单与本次修改稿不一致，无法确认上次重提成功；为避免覆盖或重复重提，修改稿保持锁定')
    }
    const revisionDetail = this.repository.getBatchExportDetail(revision.batch_id, actor.authUserId)
    if (!revisionDetail) throw new HttpError(409, '退回修订批次已缺失，无法确认重提结果')
    const revisionPreview = previewFromItems(revisionDetail.items, actor)
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`update expenses_feishu_revisions set
        status='submitted',batch_title=?,total_amount_cents=?,invoice_count=?,submitted_at=case when submitted_at='' then ? else submitted_at end,
        error_message='',updated_at=? where id=? and status='unknown'`
      ).run(revisionDetail.batch.title, revisionPreview.totalAmountCents, revisionPreview.invoiceCount, timestamp, timestamp, revision.id)
      this.db.prepare("update expenses_feishu_submissions set return_task_id='',return_reason='' where id=? and owner_auth_user_id=? and instance_code=?").run(revision.source_submission_id, actor.authUserId, revision.instance_code)
      this.writeAudit(actor, 'feishu_revision_reconciled', `确认退回审批已完成重新提交：${revision.id}`)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    revision.status = 'submitted'
    let audited = true
    try { this.repository.recordBatchFeishuResubmission(revision.batch_id, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
    catch { audited = false }
    if (this.hasArchiveStorage()) {
      await this.history().persistSubmissionArchiveArtifacts({
        submissionId: revision.source_submission_id,
        batchId: revision.batch_id,
        ownerAuthUserId: actor.authUserId,
        actor,
        detail: revisionDetail,
        supersededBatchIds: revision.source_batch_id ? [revision.source_batch_id] : [],
      })
    }
    return { instanceCode: revision.instance_code, submissionId: revision.source_submission_id, status: 'submitted', duplicate: true, localAuditPending: !audited }
  }
  async reconcileSubmission(batchId: string, actor: ExpensesActor) {
    const revision = this.revisionForBatch(batchId, actor); if (revision) this.revisionReader(revision)
    if (revision?.status === 'unknown') return this.reconcileRevision(revision, actor)
    if (revision?.status === 'processing') return { status: 'unknown' as const, duplicate: true }
    if (revision?.status === 'submitted') {
      this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, revision.connection_id)
      return { status: 'submitted' as const, duplicate: true, instanceCode: revision.instance_code, submissionId: revision.source_submission_id, localAuditPending: false }
    }
    const submission = this.db.prepare("select * from expenses_feishu_submissions where batch_id=? and owner_auth_user_id=? and status in ('preparing','processing','unknown','submitted') order by created_at desc limit 1").get(batchId, actor.authUserId) as unknown as SubmissionRow | undefined
    if (!submission) throw new HttpError(404, '未找到待核对的飞书提交')
    if (submission.status === 'preparing' || submission.status === 'processing') return { status: 'unknown' as const, duplicate: true }
    const wasAlreadySubmitted = submission.status === 'submitted'
    if (submission.status === 'unknown') {
      let connection: FeishuConnection
      try { connection = this.connectionForScope(resolveUnknownRecoveryOwner(this.db, this.credentialCodec, submission.id, actor.authUserId)) }
      catch { throw new HttpError(409, '原飞书连接身份快照不完整，待确认回执保持锁定') }
      const instanceCode = await this.api.recoverInstance(connection, { userId: submission.feishu_user_id, uuid: submission.uuid, createdAt: submission.created_at })
      if (!instanceCode) return { status: 'unknown' as const, duplicate: true }
      this.db.prepare("update expenses_feishu_submissions set status='submitted',instance_code=?,error_message='',updated_at=? where id=? and status='unknown'").run(instanceCode, this.timestamp(), submission.id)
      submission.status = 'submitted'
      submission.instance_code = instanceCode
    }
    const audited = this.completeSubmissionAudit(submission, actor)
    if (this.hasArchiveStorage()) {
      const hasArchivedFiles = wasAlreadySubmitted &&
        (this.db.prepare("select count(*) as cnt from expenses_submission_files where batch_id=? and role in ('merged_pdf','workbook_xlsx')").get(submission.batch_id) as { cnt: number }).cnt >= 2
      if (!hasArchivedFiles) {
        await this.history().persistSubmissionArchiveArtifacts({
          submissionId: submission.id,
          batchId: submission.batch_id,
          ownerAuthUserId: actor.authUserId,
          actor,
        })
      }
    }
    return { status: 'submitted' as const, duplicate: true, instanceCode: submission.instance_code, submissionId: submission.id, localAuditPending: !audited }
  }
  async submit(batchId: string, actor: ExpensesActor, expected: { connectionId: string; batchUpdatedAt: string; connectionRevision: number; definitionFingerprint: string; feishuUserId: string; accountOptionId: string; accountBindingKey: string; reimbursementPurpose?: string; companyOptionId?: string; exportDate: string; pdfExportSettings?: PdfExportSettings; connectSelections?: Record<string, string>; workflowValues?: Record<string, string> }) {
    const unresolved = this.db.prepare("select id from expenses_feishu_submissions where batch_id=? and owner_auth_user_id=? and status in ('preparing','processing','unknown') limit 1").get(batchId, actor.authUserId)
    if (unresolved) throw new HttpError(409, '飞书提交结果待确认，请核对回执')
    const connectionId = stableConnectionId(expected.connectionId, false)
    const pinned = expected.batchUpdatedAt
      ? this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, expected.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow | undefined
      : undefined
    if (pinned && pinned.connection_id !== connectionId) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
    const initialRevision = this.revisionForBatch(batchId, actor)
    const preview = await this.preview(batchId, actor, connectionId)
    const connection = initialRevision ? this.revisionReader(initialRevision, true).connection : this.connection(connectionId)!
    const identity = initialRevision ? this.identity(actor.authUserId, connectionId) : this.creationIdentity(actor.authUserId, connectionId)
    if (!identity) throw new HttpError(409, '请先完成当前飞书应用的本人身份验证')
    if (!expected.batchUpdatedAt || !Number.isInteger(expected.connectionRevision)) throw new HttpError(400, '缺少飞书审批预览版本，请重新预览后提交')
    if (!expected.definitionFingerprint || expected.definitionFingerprint !== preview.definitionFingerprint) throw new HttpError(409, '飞书审批定义已变化，请重新预览后提交')
    if (expected.batchUpdatedAt !== preview.batchUpdatedAt) throw new HttpError(409, '报销批次已变化，请重新预览后提交')
    if (expected.connectionRevision !== preview.connectionRevision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
    if (expected.feishuUserId !== preview.feishuUserId || expected.accountOptionId !== preview.accountOptionId || expected.accountBindingKey !== preview.accountBindingKey) throw new HttpError(409, '飞书审批身份或收款账户已变化，请重新预览后提交')
    if (connection.revision !== preview.connectionRevision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
    const companyOptionId = text(expected.companyOptionId)
    if (preview.companyField) {
      if (!companyOptionId) throw new HttpError(400, `请选择${preview.companyField.name}`)
      if (!preview.companyField.options.some((option) => option.value === companyOptionId)) throw new HttpError(409, `${preview.companyField.name}的可选项已变化，请重新预览后选择`)
    } else if (companyOptionId) {
      throw new HttpError(409, '当前飞书主体未配置所属公司字段，请重新预览后提交')
    }
    const workflowValues = expected.workflowValues ?? {}
    const selectedWorkflowFields = activeWorkflowFields(preview.workflowFields, workflowValues).map((field) => {
      const value = text(workflowValues[field.selectionKey])
      if (field.required && !value) throw new HttpError(400, `${field.options.length ? '请选择' : '请填写'}${field.name}`)
      return value ? { field, value: workflowFieldValue(field, value) } : null
    }).filter((entry): entry is { field: FeishuWorkflowField; value: string | number } => Boolean(entry))
    const receiptAccountVisible = receiptAccountIsVisible(preview.receiptAccount, workflowValues)
    const receiptAccount = ['textarea', 'input'].includes(preview.widgetTypes.account) && receiptAccountVisible && (!preview.receiptAccount?.visibleWhen || preview.receiptAccount.required || preview.receiptAccount.configured)
      ? this.receiptAccountSnapshot(actor.authUserId)
      : null
    if (receiptAccount && receiptAccount.bindingKey !== preview.accountBindingKey) throw new HttpError(409, '收款账户设置已变化，请重新预览后提交')
    const connectSelections = expected.connectSelections ?? {}
    if (preview.unsupportedInvoiceGroups.length) throw new HttpError(400, `当前审批流程无法为这些发票组绑定单张审批：${preview.unsupportedInvoiceGroups.join('、')}`)
    for (const groupId of new Set(preview.connectFields.flatMap((field) => field.groupId ? [field.groupId] : []))) {
      const fields = preview.connectFields.filter((field) => field.groupId === groupId)
      if (!fields.some((field) => field.selectedInstanceCode)) throw new HttpError(400, `请在分类审核看板绑定${fields[0]!.name}`)
    }
    const selectedConnectFields: Array<{ widgetId: string; instanceCode: string; placement: 'topLevel' | 'detailRow'; categories: string[]; groupId?: string }> = []
    for (const field of preview.connectFields) {
      const instanceCode = field.groupId ? field.selectedInstanceCode ?? '' : text(connectSelections[field.selectionKey])
      if (field.required && !instanceCode) throw new HttpError(400, `请选择${field.name}`)
      if (!instanceCode) continue
      await this.validateConnectSelection(connection, identity.feishuUserId, field, instanceCode)
      selectedConnectFields.push({ widgetId: field.widgetId, instanceCode, placement: field.placement, categories: field.categories, groupId: field.groupId })
    }
    const revision = initialRevision
    let submission: SubmissionRow | undefined
    if (revision) {
      if (revision.connection_id !== connection.id || revision.approval_code !== connection.approvalCode) throw new HttpError(409, '退回修订必须使用原飞书连接和审批流程')
      if (revision.feishu_user_id !== identity.feishuUserId) throw new HttpError(409, '原飞书审批身份已变化，不能由其他身份重提')
      if (revision.status === 'submitted') {
        let audited = true
        try { this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
        catch { audited = false }
        return { instanceCode: revision.instance_code, submissionId: revision.source_submission_id, status: 'submitted', duplicate: true, localAuditPending: !audited }
      }
      if (revision.status === 'unknown') return this.reconcileRevision(revision, actor)
      if (revision.status === 'processing' || revision.status === 'copying') throw new HttpError(409, '该退回修订正在处理，请勿重复操作')
      const current = await this.api.getApprovalInstance(connection, revision.instance_code)
      this.assertReturnedRevision(current, revision)
      const claimed = this.db.prepare("update expenses_feishu_revisions set status='processing',error_message='',batch_updated_at=?,updated_at=? where id=? and status in ('draft','failed')").run(preview.batchUpdatedAt, this.timestamp(), revision.id)
      if (claimed.changes !== 1) throw new HttpError(409, '该退回修订正在提交飞书，请勿重复操作')
    } else {
      submission = this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, preview.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow | undefined
      if (submission && submission.connection_id !== connection.id) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
      if (submission && submission.connection_revision !== connection.revision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
      if (submission?.status === 'submitted') { const audited = this.completeSubmissionAudit(submission, actor); if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId); return { instanceCode: submission.instance_code, submissionId: submission.id, status: submission.status, duplicate: true, localAuditPending: !audited } }
      if (!submission) {
        const timestamp = this.timestamp()
        submission = {
          approval_code: connection.approvalCode, app_id: connection.appId, tenant_key: connection.tenantKey ?? '',
          id: randomUUID(), batch_id: batchId, batch_updated_at: preview.batchUpdatedAt, owner_auth_user_id: actor.authUserId,
          actor_username: actor.username, actor_display_name: actor.displayName, batch_title: this.repository.getBatch(batchId, actor.authUserId)?.title ?? '', total_amount_cents: preview.totalAmountCents,
          invoice_count: preview.invoiceCount, connection_id: connection.id, connection_revision: connection.revision,
          connection_name: connection.name, feishu_user_id: identity.feishuUserId, serial_number: '', return_task_id: '', return_reason: '',
          uuid: randomUUID(), status: 'pending', instance_code: '', audit_status: 'pending', error_message: '', created_at: timestamp, updated_at: timestamp,
        }
        try {
          this.db.prepare(`insert into expenses_feishu_submissions(
            id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,
            invoice_count,connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at,approval_code,app_id,tenant_key
          ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            submission.id, submission.batch_id, submission.batch_updated_at, submission.owner_auth_user_id,
            submission.actor_username, submission.actor_display_name, submission.batch_title, submission.total_amount_cents,
            submission.invoice_count, submission.connection_id, submission.connection_revision, submission.connection_name,
            submission.feishu_user_id, submission.uuid, submission.status, '', submission.audit_status, '', timestamp, timestamp, submission.approval_code, submission.app_id, submission.tenant_key,
          )
        } catch {
          submission = this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, preview.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow
          if (submission.connection_id !== connection.id) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
        }
      }
      const claimed = this.db.prepare("update expenses_feishu_submissions set status='preparing', error_message='', updated_at=? where id=? and status in ('pending','failed')").run(this.timestamp(), submission.id)
      if (claimed.changes !== 1) throw new HttpError(409, '该批次正在提交飞书，请勿重复操作')
    }
    let detail: ReturnType<Repository['beginBatchExport']>
    try { detail = this.repository.beginBatchExport(batchId, actor.authUserId) }
    catch (error) {
      if (revision) this.db.prepare("update expenses_feishu_revisions set status='failed',error_message=?,updated_at=? where id=?").run(errorText(error), this.timestamp(), revision.id)
      else this.db.prepare("update expenses_feishu_submissions set status='failed', error_message=?, updated_at=? where id=?").run(errorText(error), this.timestamp(), submission!.id)
      throw error
    }
    let createCallStarted = false
    let createAccepted = false
    let resubmitCallStarted = false
    let resubmitAccepted = false
    try {
      if (detail.batch.updated_at !== preview.batchUpdatedAt) throw new HttpError(409, '报销批次已变化，请重新预览后提交')
      const exportDate = expected.exportDate
      const readPdfFile = this.options.readPdfFile ?? readFile
      const pdfPlan = await planExpensePdfPagination(detail, readPdfFile)
      const [xlsx, pdf] = await Promise.all([buildExpenseWorkbook(detail, { pdfPlan }), buildFeishuExpensePdf(detail, { exportDate, pdfExportSettings: expected.pdfExportSettings ?? this.repository.getPdfExportSettings(), pdfFontPath: this.options.pdfFontPath ?? resolveDefaultPdfFontPath(), readPdfFile })])
      const batchLevelAttachments = (detail.attachments ?? []).filter((attachment) => attachment.status === 'active' && !attachment.batch_item_id)
      const extraAttachmentUploads = await Promise.all([
        ...pdfPlan.standaloneAttachments.map(async (entry) => ({
          filename: entry.uploadFilename,
          content: await readPdfFile(entry.attachment.stored_path),
          mediaType: entry.attachment.media_type,
        })),
        ...batchLevelAttachments.map(async (attachment) => ({
          filename: attachment.original_filename,
          content: await readPdfFile(attachment.stored_path),
          mediaType: attachment.media_type,
        })),
      ])
      const [xlsxCode, pdfCode, ...extraAttachmentCodes] = await Promise.all([
        this.api.uploadFile(connection, '报销明细.xlsx', xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
        this.api.uploadFile(connection, '报销附件.pdf', pdf, 'application/pdf'),
        ...extraAttachmentUploads.map((entry) => this.api.uploadFile(connection, entry.filename, entry.content, entry.mediaType)),
      ])
      const f = preview.fields
      const reimbursementPurpose = text(expected.reimbursementPurpose)
      const reimbursementReason = reimbursementPurpose ? `报销用途：${reimbursementPurpose}\n\n${preview.summary}` : preview.summary
      const form = [
        ...(preview.companyField ? [{ id: preview.companyField.widgetId, type: preview.widgetTypes.company, value: companyOptionId }] : []),
        ...selectedWorkflowFields.filter(({ field }) => field.placement === 'topLevel').map(({ field, value }) => ({ id: field.widgetId, type: field.type, value })),
        { id: f.reason, type: preview.widgetTypes.reason, value: reimbursementReason },
        { id: f.details, type: 'fieldList', value: preview.details.map((row) => [
          { id: f.detailType, type: preview.widgetTypes.detailType, value: row.expenseTypeOptionId },
          { id: f.detailContent, type: preview.widgetTypes.detailContent, value: row.groupLabel ? `${row.reimbursementType} · ${row.groupLabel}` : row.reimbursementType },
          { id: f.detailDate, type: 'date', value: `${exportDate}T00:00:00+08:00` },
          { id: f.detailAmount, type: preview.widgetTypes.detailAmount, value: row.amountCents / 100 },
          ...selectedWorkflowFields.filter(({ field }) => field.placement === 'detailRow' && field.categories.includes(row.category)).map(({ field, value }) => ({ id: field.widgetId, type: field.type, value })),
          ...selectedConnectFields.filter((field) => field.placement === 'detailRow' && field.groupId === row.groupId && field.categories.includes(row.category)).map(({ widgetId, instanceCode }) => ({ id: widgetId, type: 'connect', value: [instanceCode] })),
        ]) },
        ...(receiptAccount || !['textarea', 'input'].includes(preview.widgetTypes.account) ? [{ id: f.account, type: preview.widgetTypes.account, value: receiptAccount?.value ?? identity.accountOptionId }] : []),
        { id: f.attachments, type: preview.widgetTypes.attachments, value: [xlsxCode, pdfCode, ...extraAttachmentCodes] },
        ...selectedConnectFields.filter((field) => field.placement === 'topLevel').map(({ widgetId, instanceCode }) => ({ id: widgetId, type: 'connect', value: [instanceCode] })),
      ]
      if (revision) {
        const formSha256 = formFingerprint(form)
        if (!formSha256) throw new HttpError(500, '无法生成退回审批表单校验值')
        const fingerprintStored = this.db.prepare("update expenses_feishu_revisions set form_sha256=?,updated_at=? where id=? and status='processing'")
          .run(formSha256, this.timestamp(), revision.id)
        if (fingerprintStored.changes !== 1) throw new HttpError(409, '该退回修订状态已变化，请刷新后重试')
        const current = await this.api.getApprovalInstance(connection, revision.instance_code)
        this.assertReturnedRevision(current, revision)
        resubmitCallStarted = true
        await this.api.resubmitTask(connection, {
          approvalCode: revision.approval_code,
          instanceCode: revision.instance_code,
          userId: revision.feishu_user_id,
          taskId: revision.task_id,
          form,
        })
        resubmitAccepted = true
        const timestamp = this.timestamp()
        this.db.exec('begin immediate')
        try {
          this.db.prepare(`update expenses_feishu_revisions set
            status='submitted',batch_updated_at=?,batch_title=?,total_amount_cents=?,invoice_count=?,submitted_at=?,error_message='',updated_at=?
            where id=?`
          ).run(preview.batchUpdatedAt, detail.batch.title, preview.totalAmountCents, preview.invoiceCount, timestamp, timestamp, revision.id)
          this.db.prepare(`update expenses_feishu_submissions set
            serial_number=case when ?<>'' then ? else serial_number end,return_task_id='',return_reason=''
            where id=? and owner_auth_user_id=? and instance_code=?`
          ).run(revision.serial_number, revision.serial_number, revision.source_submission_id, actor.authUserId, revision.instance_code)
          this.writeAudit(actor, 'feishu_revision_resubmitted', `沿原审批任务重新提交退回修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) { this.db.exec('rollback'); throw error }
        let audited = true
        try { this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
        catch (error) { audited = false; console.error('expenses.feishu_revision_audit_pending', errorText(error)) }
        if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId)
        if (this.hasArchiveStorage()) {
          await this.history().persistSubmissionArchiveArtifacts({
            submissionId: revision.source_submission_id,
            batchId,
            ownerAuthUserId: actor.authUserId,
            actor,
            mergedPdfBuffer: pdf,
            workbookXlsxBuffer: xlsx,
            detail,
            exportDate,
            pdfExportSettings: expected.pdfExportSettings ?? this.repository.getPdfExportSettings(),
            supersededBatchIds: revision.source_batch_id ? [revision.source_batch_id] : [],
          })
        }
        return { instanceCode: revision.instance_code, submissionId: revision.source_submission_id, status: 'submitted', duplicate: false, localAuditPending: !audited }
      }
      // Persist the uncertainty boundary before sending any create request.
      const currentConnection = this.connection(connection.id)!
      if (currentConnection.revision !== connection.revision || this.identity(actor.authUserId, connection.id)?.feishuUserId !== identity.feishuUserId) throw new HttpError(409, '飞书审批配置或身份已变化，请重新预览后提交')
      this.repository.markBatchSubmissionUnknown(batchId, actor.authUserId)
      const started = this.db.prepare("update expenses_feishu_submissions set status='unknown',approval_code=?,app_id=?,tenant_key=?,feishu_user_id=?,batch_title=?,updated_at=? where id=? and status='preparing'").run(connection.approvalCode, connection.appId, connection.tenantKey ?? '', identity.feishuUserId, detail.batch.title, this.timestamp(), submission!.id)
      if (started.changes !== 1) throw new HttpError(409, '飞书提交状态已变化，请刷新后重试')
      createCallStarted = true
      const instanceCode = await this.api.createInstance(connection, { userId: identity.feishuUserId, uuid: submission!.uuid, createdAt: submission!.created_at, form })
      createAccepted = true
      this.db.prepare("update expenses_feishu_submissions set status='submitted', instance_code=?, batch_title=?, total_amount_cents=?, invoice_count=?, feishu_user_id=?, error_message='', updated_at=? where id=?").run(instanceCode, detail.batch.title, preview.totalAmountCents, preview.invoiceCount, identity.feishuUserId, this.timestamp(), submission!.id)
      submission!.status = 'submitted'; submission!.instance_code = instanceCode
      try { this.repository.markBatchSubmitted(batchId, actor.authUserId) }
      catch (error) { console.error('expenses.feishu_batch_archive_pending', errorText(error)) }
      const audited = this.completeSubmissionAudit(submission!, actor)
      if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId)
      if (this.hasArchiveStorage()) {
        await this.history().persistSubmissionArchiveArtifacts({
          submissionId: submission!.id,
          batchId,
          ownerAuthUserId: actor.authUserId,
          actor,
          mergedPdfBuffer: pdf,
          workbookXlsxBuffer: xlsx,
          detail,
          exportDate,
          pdfExportSettings: expected.pdfExportSettings ?? this.repository.getPdfExportSettings(),
        })
      }
      return { instanceCode, submissionId: submission!.id, status: 'submitted', duplicate: false, localAuditPending: !audited }
    } catch (error) {
      if (revision) {
        const definitelyRejected = error instanceof HttpError && error.status === 409
        const status = resubmitCallStarted && (resubmitAccepted || !definitelyRejected) ? 'unknown' : 'failed'
        this.db.prepare('update expenses_feishu_revisions set status=?,error_message=?,updated_at=? where id=? and status=\'processing\'').run(status, errorText(error), this.timestamp(), revision.id)
        if (status === 'unknown') {
          try { this.repository.markBatchResubmissionUnknown(batchId, actor.authUserId, actor) }
          catch (lockError) { console.error('expenses.feishu_revision_unknown_lock_failed', errorText(lockError)) }
        } else this.repository.releaseBatchExport(batchId, actor.authUserId)
      } else {
        if (createCallStarted && (createAccepted || !(error instanceof FeishuCreateRejected))) {
          this.db.prepare("update expenses_feishu_submissions set error_message=?,updated_at=? where id=? and status='unknown'").run(errorText(error), this.timestamp(), submission!.id)
          throw new HttpError(504, '飞书提交结果待确认，请核对回执')
        }
        this.db.prepare("update expenses_feishu_submissions set status='failed', error_message=?, updated_at=? where id=? and status<>'submitted'").run(errorText(error), this.timestamp(), submission!.id)
        this.repository.releaseBatchSubmissionUnknown(batchId, actor.authUserId)
        this.repository.releaseBatchExport(batchId, actor.authUserId)
      }
      throw error
    }
  }
}
