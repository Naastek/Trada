import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import type {
  FeishuApprovalBatch,
  FeishuBindingStatus,
  FeishuApprovalFieldMapping,
  FeishuCompanyOptionMapping,
  FeishuConnectionMapping,
  FeishuIdentityLink,
  FeishuImportFailure,
  FeishuStampOptionMapping,
  SealCaseRecord,
} from '../shared/types.js'
import { HttpError } from './httpError.js'
import { saveNormalizedPdf, type Repository, type SealActor, type StoredFileInput } from './repository.js'
import { WORKING_PAPER_VERSION } from './workingPaper.js'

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
  offlineStampOptionIds?: string[]
  attachments: StoredFileInput[]
  pdfConverter: (buffer: Buffer, fileName: string, mimeType?: string) => Promise<Buffer>
  previewPdfRenderer: (pdfBytes: Buffer) => Promise<Buffer>
}

export interface RecordUnboundFeishuApprovalInput {
  connectionId: string
  approvalCode: string
  instanceCode: string
  applicantFeishuUserId: string
  companyName: string
  sealReason: string
}

export interface FeishuStore {
  close(): void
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
  listTerminalImportFailures(actor: SealActor): FeishuImportFailure[]
  acknowledgeImportFailure(batchId: string, actor: SealActor): { acknowledgedFailureId: string }
  queueEvent(input: QueueFeishuEventInput): QueuedFeishuEvent
  listRetryableEvents(): QueuedFeishuEvent[]
  claimEvent(id: string): boolean
  markEventResult(id: string, error?: unknown, options?: { retryable?: boolean }): void
  markEventSkipped(id: string, input: { connectionId: string; instanceCode: string; stampOptionIds: string[] }): void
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

interface LinkRow {
  id: string
  connection_id: string
  feishu_user_id: string
  feishu_user_name: string
  auth_user_id: string
  created_at: string
  updated_at: string
}

interface BatchRow {
  id: string
  connection_id: string
  approval_code: string
  instance_code: string
  applicant_feishu_user_id: string
  operator_auth_user_id: string
  company_name: string
  seal_reason: string
  status: string
  error_message: string
  created_at: string
  updated_at: string
}

interface EventRow {
  id: string
  connection_id: string
  approval_code: string
  instance_code: string
  applicant_feishu_user_id: string
  status: string
  attempts: number
  error_message: string
  created_at: string
  updated_at: string
}

interface ImportFailureRow {
  failure_id: string
  instance_code: string
  applicant_feishu_user_id: string
  operator_auth_user_id: string
  trada_username: string
  feishu_user_name: string
  company_name: string
  seal_reason: string
  attempts: number
  error_message: string
  updated_at: string
}

interface ConnectionMappingRow {
  connection_id: string
  fields_json: string
  company_options_json: string
  stamp_mappings_json: string
  updated_by_auth_user_id: string
  updated_at: string
}

interface ConnectionConfigRow {
  id: string
  name: string
  app_id: string
  app_secret_ciphertext: string
  verification_token_ciphertext: string
  tenant_key: string
  approval_code: string
  oauth_redirect_url: string
  enabled: number
  created_at: string
  updated_at: string
}

interface ConnectionDraftRow {
  auth_user_id: string
  connection_id: string
  name: string
  app_id: string
  app_secret_ciphertext: string
  verification_token_ciphertext: string
  tenant_key: string
  approval_code: string
  oauth_redirect_url: string
  enabled: number
  updated_at: string
}

function nowIso() {
  return new Date().toISOString()
}

function createId(prefix: string) {
  return `${prefix}-${randomUUID()}`
}

function safeFileName(value: string) {
  return value.trim().replace(/[\\/:*?"<>|]+/g, '_') || 'file'
}

function mapLink(row: LinkRow): FeishuIdentityLink {
  return {
    id: row.id,
    connectionId: row.connection_id,
    feishuUserId: row.feishu_user_id,
    feishuUserName: row.feishu_user_name,
    authUserId: row.auth_user_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapConnectionMapping(row: ConnectionMappingRow): FeishuConnectionMapping {
  const serializedFields = JSON.parse(row.fields_json) as FeishuApprovalFieldMapping & {
    ignoredStampOptionIds?: unknown
    ignoredStampOptionLabels?: unknown
  }
  const ignoredStampOptionIds = Array.isArray(serializedFields.ignoredStampOptionIds)
    ? serializedFields.ignoredStampOptionIds.filter((optionId): optionId is string => typeof optionId === 'string' && Boolean(optionId.trim()))
    : []
  const rawLabels = serializedFields.ignoredStampOptionLabels
  const ignoredStampOptionLabels = rawLabels && typeof rawLabels === 'object' && !Array.isArray(rawLabels)
    ? Object.fromEntries(Object.entries(rawLabels).flatMap(([optionId, label]) =>
      ignoredStampOptionIds.includes(optionId) && typeof label === 'string' && label.trim() ? [[optionId, label.trim()]] : [],
    ))
    : {}
  return {
    connectionId: row.connection_id,
    fields: {
      company: serializedFields.company,
      stampTypes: serializedFields.stampTypes,
      reason: serializedFields.reason,
      attachments: serializedFields.attachments,
      title: serializedFields.title,
    },
    companyOptions: JSON.parse(row.company_options_json) as Record<string, FeishuCompanyOptionMapping>,
    stampMappings: JSON.parse(row.stamp_mappings_json) as Record<string, Record<string, FeishuStampOptionMapping>>,
    ignoredStampOptionIds,
    ignoredStampOptionLabels,
    updatedByAuthUserId: row.updated_by_auth_user_id,
    updatedAt: row.updated_at,
  }
}

function mapBatch(row: BatchRow): FeishuApprovalBatch {
  return {
    id: row.id,
    connectionId: row.connection_id,
    approvalCode: row.approval_code,
    instanceCode: row.instance_code,
    applicantFeishuUserId: row.applicant_feishu_user_id,
    operatorAuthUserId: row.operator_auth_user_id,
    companyName: row.company_name,
    sealReason: row.seal_reason,
    status: row.status === 'failed' ? 'failed' : row.status === 'processing' ? 'processing' : 'imported',
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function mapEvent(row: EventRow): QueuedFeishuEvent {
  const status = row.status === 'complete'
    ? 'complete'
    : row.status === 'processing'
      ? 'processing'
      : row.status === 'terminal'
        ? 'terminal'
        : row.status === 'failed'
          ? 'failed'
          : 'pending'
  return {
    id: row.id,
    connectionId: row.connection_id,
    approvalCode: row.approval_code,
    instanceCode: row.instance_code,
    applicantFeishuUserId: row.applicant_feishu_user_id,
    attempts: row.attempts,
    status,
    errorMessage: row.error_message,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function createFeishuStore(
  sqlitePath: string,
  repository: Repository,
  encryptionSecret = 'seal-feishu-local-development-key',
): FeishuStore {
  const db = new DatabaseSync(sqlitePath)
  const encryptionKey = createHash('sha256').update(encryptionSecret).digest()
  const recoveryTimestamp = nowIso()
  db.exec('begin immediate')
  try {
    db.prepare(
      `update seal_feishu_events
       set status = 'failed', error_message = '上次处理被进程中断，等待重试', updated_at = ?
       where status = 'processing'`,
    ).run(recoveryTimestamp)
    db.prepare(
      `update seal_feishu_approval_batches
       set status = 'failed', error_message = '上次导入被进程中断，等待重试', updated_at = ?
       where status = 'processing'`,
    ).run(recoveryTimestamp)
    db.prepare(
      `update seal_feishu_events
       set status = 'terminal', updated_at = ?
       where status = 'failed' and attempts >= 10`,
    ).run(recoveryTimestamp)
    db.exec('commit')
  } catch (error) {
    db.exec('rollback')
    throw error
  }

  function isAdmin(actor: SealActor) {
    return actor.isPlatformAdmin === true || actor.role === 'admin' || repository.getProfileByAuthUserId(actor.authUserId)?.role === 'admin'
  }

  function canManageFeishu(actor: SealActor) {
    return isAdmin(actor) || repository.hasPermission(actor, 'page.feishu.manage')
  }

  function canReceiveFeishuCases(authUserId: string) {
    const required = [
      'page.workbench', 'page.drafts', 'case.read', 'case.layers.manage', 'case.finalize',
      'case.download_pdf', 'asset.read', 'asset.stamp.use',
    ] as const
    const effective = new Set(repository.getPermissionState(authUserId).effectivePermissions)
    return required.every((permission) => effective.has(permission))
  }

  function findLink(connectionId: string, feishuUserId: string) {
    const row = db.prepare(
      `select * from seal_feishu_identity_links
       where connection_id = ? and feishu_user_id = ?`,
    ).get(connectionId.trim(), feishuUserId.trim()) as LinkRow | undefined
    return row ? mapLink(row) : null
  }

  function encryptSecret(value: string) {
    const iv = randomBytes(12)
    const cipher = createCipheriv('aes-256-gcm', encryptionKey, iv)
    const ciphertext = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])
    return ['v1', iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), ciphertext.toString('base64url')].join('.')
  }

  function decryptSecret(value: string) {
    const [version, iv, tag, ciphertext] = value.split('.')
    if (version !== 'v1' || !iv || !tag || !ciphertext) throw new Error('飞书连接密钥密文格式无效')
    const decipher = createDecipheriv('aes-256-gcm', encryptionKey, Buffer.from(iv, 'base64url'))
    decipher.setAuthTag(Buffer.from(tag, 'base64url'))
    return Buffer.concat([decipher.update(Buffer.from(ciphertext, 'base64url')), decipher.final()]).toString('utf8')
  }

  function mapConnectionConfig(row: ConnectionConfigRow): StoredFeishuConnection {
    return {
      id: row.id,
      name: row.name,
      appId: row.app_id,
      appSecret: decryptSecret(row.app_secret_ciphertext),
      verificationToken: decryptSecret(row.verification_token_ciphertext),
      tenantKey: row.tenant_key,
      approvalCode: row.approval_code,
      oauthRedirectUrl: row.oauth_redirect_url,
      enabled: row.enabled === 1,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }
  }

  function getConnectionConfig(id: string) {
    const row = db.prepare('select * from seal_feishu_connections where id = ?').get(id.trim()) as ConnectionConfigRow | undefined
    return row ? mapConnectionConfig(row) : null
  }

  function getConnectionDraft(actor: SealActor) {
    if (!canManageFeishu(actor)) throw new HttpError(403, '无权维护飞书连接草稿')
    const row = db.prepare(
      'select * from seal_feishu_connection_drafts where auth_user_id = ?',
    ).get(actor.authUserId) as ConnectionDraftRow | undefined
    if (!row) return null
    return {
      id: row.connection_id,
      name: row.name,
      appId: row.app_id,
      appSecret: row.app_secret_ciphertext ? decryptSecret(row.app_secret_ciphertext) : '',
      verificationToken: row.verification_token_ciphertext ? decryptSecret(row.verification_token_ciphertext) : '',
      tenantKey: row.tenant_key,
      approvalCode: row.approval_code,
      oauthRedirectUrl: row.oauth_redirect_url,
      enabled: row.enabled === 1,
      updatedAt: row.updated_at,
    }
  }

  function findLinkByAuthUser(connectionId: string, authUserId: string) {
    const row = db.prepare(
      `select * from seal_feishu_identity_links
       where connection_id = ? and auth_user_id = ?`,
    ).get(connectionId.trim(), authUserId.trim()) as LinkRow | undefined
    return row ? mapLink(row) : null
  }

  function findBatch(connectionId: string, instanceCode: string) {
    const row = db.prepare(
      `select * from seal_feishu_approval_batches
       where connection_id = ? and instance_code = ?`,
    ).get(connectionId.trim(), instanceCode.trim()) as BatchRow | undefined
    return row ? mapBatch(row) : null
  }

  function recordAudit(caseId: string, actor: SealActor, action: string, detail: Record<string, unknown>) {
    db.prepare(
      `insert into seal_audit_logs(
         id, case_id, actor_auth_user_id, actor_username, actor_display_name, action, detail_json, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(createId('audit'), caseId, actor.authUserId, actor.username, actor.displayName, action, JSON.stringify(detail), nowIso())
  }

  function findEvent(connectionId: string, instanceCode: string) {
    const row = db.prepare(
      `select * from seal_feishu_events
       where connection_id = ? and instance_code = ?`,
    ).get(connectionId, instanceCode) as EventRow | undefined
    return row ? mapEvent(row) : null
  }

  return {
    close() {
      db.close()
    },
    listConnectionConfigs() {
      const rows = db.prepare('select * from seal_feishu_connections order by name, id').all() as unknown as ConnectionConfigRow[]
      const connections: StoredFeishuConnection[] = []
      for (const row of rows) connections.push(mapConnectionConfig(row))
      return connections
    },
    getConnectionConfig,
    getConnectionDraft,
    saveConnectionDraft(input, actor) {
      if (!canManageFeishu(actor)) throw new HttpError(403, '无权维护飞书连接草稿')
      const current = getConnectionDraft(actor)
      const appSecret = input.appSecret?.trim() || current?.appSecret || ''
      const verificationToken = input.verificationToken?.trim() || current?.verificationToken || ''
      const timestamp = nowIso()
      db.prepare(
        `insert into seal_feishu_connection_drafts(
           auth_user_id, connection_id, name, app_id, app_secret_ciphertext,
           verification_token_ciphertext, tenant_key, approval_code, oauth_redirect_url, enabled, updated_at
         ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         on conflict(auth_user_id) do update set
           connection_id = excluded.connection_id,
           name = excluded.name,
           app_id = excluded.app_id,
           app_secret_ciphertext = excluded.app_secret_ciphertext,
           verification_token_ciphertext = excluded.verification_token_ciphertext,
           tenant_key = excluded.tenant_key,
           approval_code = excluded.approval_code,
           oauth_redirect_url = excluded.oauth_redirect_url,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      ).run(
        actor.authUserId, input.id.trim(), input.name.trim(), input.appId.trim(),
        appSecret ? encryptSecret(appSecret) : '', verificationToken ? encryptSecret(verificationToken) : '',
        input.tenantKey.trim(), input.approvalCode.trim(), input.oauthRedirectUrl.trim(), input.enabled ? 1 : 0, timestamp,
      )
      return getConnectionDraft(actor)!
    },
    deleteConnectionDraft(actor) {
      if (!canManageFeishu(actor)) throw new HttpError(403, '无权维护飞书连接草稿')
      db.prepare('delete from seal_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
    },
    saveConnectionConfig(input, actor) {
      if (!canManageFeishu(actor)) throw new HttpError(403, '无权维护飞书连接')
      const id = input.id.trim()
      const current = getConnectionConfig(id)
      if ((current?.updatedAt ?? '') !== input.expectedUpdatedAt.trim()) {
        throw new HttpError(409, '飞书连接已被其他管理员更新，请刷新后重新编辑')
      }
      const appSecret = input.appSecret?.trim() || current?.appSecret || ''
      const verificationToken = input.verificationToken?.trim() || current?.verificationToken || ''
      if (!id || !input.name.trim() || !input.appId.trim() || !appSecret || !verificationToken || !input.approvalCode.trim() || !input.oauthRedirectUrl.trim()) {
        throw new HttpError(400, '连接 ID、名称、App ID、App Secret、Verification Token、审批 Code 和 OAuth 回调地址不能为空')
      }
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        db.prepare(
          `insert into seal_feishu_connections(
             id, name, app_id, app_secret_ciphertext, verification_token_ciphertext, tenant_key,
             approval_code, oauth_redirect_url, enabled, updated_by_auth_user_id, created_at, updated_at
           ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
           on conflict(id) do update set
             name = excluded.name,
             app_id = excluded.app_id,
             app_secret_ciphertext = excluded.app_secret_ciphertext,
             verification_token_ciphertext = excluded.verification_token_ciphertext,
             tenant_key = excluded.tenant_key,
             approval_code = excluded.approval_code,
             oauth_redirect_url = excluded.oauth_redirect_url,
             enabled = excluded.enabled,
             updated_by_auth_user_id = excluded.updated_by_auth_user_id,
             updated_at = excluded.updated_at`,
        ).run(
          id, input.name.trim(), input.appId.trim(), encryptSecret(appSecret), encryptSecret(verificationToken),
          input.tenantKey?.trim() ?? '', input.approvalCode.trim(), input.oauthRedirectUrl.trim(), input.enabled ? 1 : 0,
          actor.authUserId, current?.createdAt ?? timestamp, timestamp,
        )
        recordAudit('', actor, 'feishu_connection_updated', {
          connectionId: id,
          enabled: input.enabled,
          created: !current,
        })
        if (input.consumeDraft) {
          db.prepare('delete from seal_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return getConnectionConfig(id)!
    },
    upsertIdentityLink(input, actor, options) {
      const connectionId = input.connectionId.trim()
      const feishuUserId = input.feishuUserId.trim()
      const authUserId = input.authUserId.trim()
      if (!connectionId || !feishuUserId || !authUserId) throw new HttpError(400, '飞书连接、飞书用户和 Seal 用户不能为空')
      if (!isAdmin(actor) && actor.authUserId !== authUserId) throw new HttpError(403, '只能绑定自己的飞书身份')
      const profile = repository.getProfileByAuthUserId(authUserId)
      if (!profile) throw new HttpError(404, 'Seal profile 不存在')
      if (profile.status !== 'active') throw new HttpError(409, '不能绑定已停用的 Seal 用户')
      if (!canReceiveFeishuCases(authUserId)) throw new HttpError(409, '该 Seal 用户缺少接收和执行飞书用印任务所需的权限')
      const timestamp = nowIso()
      let savedLink: FeishuIdentityLink | null = null
      db.exec('begin immediate')
      try {
        const existing = findLink(connectionId, feishuUserId)
        const existingForAuthUser = findLinkByAuthUser(connectionId, authUserId)
        if (existing && existing.authUserId !== authUserId && (options?.selfService || !canManageFeishu(actor))) {
          throw new HttpError(409, '该飞书用户已经绑定其他 Seal 用户，请联系管理员处理')
        }
        if (existingForAuthUser && existingForAuthUser.id !== existing?.id) {
          db.prepare('delete from seal_feishu_identity_links where id = ?').run(existingForAuthUser.id)
        }
        db.prepare(
          `insert into seal_feishu_identity_links(
             id, connection_id, feishu_user_id, feishu_user_name, auth_user_id, created_at, updated_at
           ) values(?, ?, ?, ?, ?, ?, ?)
           on conflict(connection_id, feishu_user_id) do update set
             feishu_user_name = excluded.feishu_user_name,
             auth_user_id = excluded.auth_user_id,
             updated_at = excluded.updated_at`,
        ).run(
          existing?.id ?? createId('feishu-link'), connectionId, feishuUserId,
          input.feishuUserName?.trim() ?? '', authUserId, existing?.createdAt ?? timestamp, timestamp,
        )
        db.prepare(
          'delete from seal_feishu_binding_preferences where connection_id = ? and auth_user_id = ?',
        ).run(connectionId, authUserId)
        recordAudit('', actor, 'feishu_identity_link_updated', { connectionId, feishuUserId, authUserId })
        savedLink = findLink(connectionId, feishuUserId)
        db.exec('commit')
      } catch (error) {
        try { db.exec('rollback') } catch { /* Transaction may not have started. */ }
        if (error instanceof HttpError) throw error
        throw new HttpError(409, '该飞书租户下的 Seal 用户或飞书用户已绑定')
      }
      return savedLink!
    },
    listIdentityLinks(actor) {
      const rows = canManageFeishu(actor)
        ? db.prepare('select * from seal_feishu_identity_links order by connection_id, updated_at desc').all()
        : db.prepare('select * from seal_feishu_identity_links where auth_user_id = ? order by connection_id').all(actor.authUserId)
      const result: FeishuIdentityLink[] = []
      for (const row of rows as unknown as LinkRow[]) result.push(mapLink(row))
      return result
    },
    listBindingStatuses(connections, actor) {
      const linkRows = db.prepare(
        'select * from seal_feishu_identity_links where auth_user_id = ? order by connection_id',
      ).all(actor.authUserId) as unknown as LinkRow[]
      const links = new Map(linkRows.map((row) => {
        const link = mapLink(row)
        return [link.connectionId, link]
      }))
      const skippedRows = db.prepare(
        `select connection_id, updated_at from seal_feishu_binding_preferences
         where auth_user_id = ? and choice = 'skipped'`,
      ).all(actor.authUserId) as unknown as Array<{ connection_id: string; updated_at: string }>
      const skipped = new Map(skippedRows.map((row) => [row.connection_id, row.updated_at]))
      return connections.map((connection) => {
        const link = links.get(connection.id)
        if (link) return {
          connectionId: connection.id,
          connectionName: connection.name,
          status: 'bound' as const,
          feishuUserName: link.feishuUserName,
          updatedAt: link.updatedAt,
        }
        const skippedAt = skipped.get(connection.id)
        return {
          connectionId: connection.id,
          connectionName: connection.name,
          status: skippedAt ? 'skipped' as const : 'pending' as const,
          feishuUserName: '',
          updatedAt: skippedAt ?? '',
        }
      })
    },
    skipIdentityBinding(connectionId, actor) {
      const normalizedConnectionId = connectionId.trim()
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        if (findLinkByAuthUser(normalizedConnectionId, actor.authUserId)) {
          throw new HttpError(409, '当前飞书主体已经绑定，无需选择不绑定')
        }
        db.prepare(
          `insert into seal_feishu_binding_preferences(connection_id, auth_user_id, choice, updated_at)
           values(?, ?, 'skipped', ?)
           on conflict(connection_id, auth_user_id) do update set choice = 'skipped', updated_at = excluded.updated_at`,
        ).run(normalizedConnectionId, actor.authUserId, timestamp)
        recordAudit('', actor, 'feishu_identity_binding_skipped', { connectionId: normalizedConnectionId })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return {
        connectionId: normalizedConnectionId,
        connectionName: '',
        status: 'skipped',
        feishuUserName: '',
        updatedAt: timestamp,
      }
    },
    deleteIdentityLink(id, actor) {
      if (!canManageFeishu(actor)) throw new HttpError(403, '无权删除飞书用户绑定')
      const normalizedId = id.trim()
      const row = db.prepare('select * from seal_feishu_identity_links where id = ?').get(normalizedId) as LinkRow | undefined
      if (!row) throw new HttpError(404, '飞书用户绑定不存在')
      db.exec('begin immediate')
      try {
        db.prepare('delete from seal_feishu_identity_links where id = ?').run(normalizedId)
        recordAudit('', actor, 'feishu_identity_link_deleted', {
          connectionId: row.connection_id,
          feishuUserId: row.feishu_user_id,
          authUserId: row.auth_user_id,
        })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return { deletedLinkId: normalizedId }
    },
    getConnectionMapping(connectionId) {
      const row = db.prepare(
        'select * from seal_feishu_connection_mappings where connection_id = ?',
      ).get(connectionId.trim()) as ConnectionMappingRow | undefined
      return row ? mapConnectionMapping(row) : null
    },
    saveConnectionMapping(input, actor) {
      if (!canManageFeishu(actor)) throw new HttpError(403, '无权维护飞书流程映射')
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const current = this.getConnectionMapping(input.connectionId)
        if ((current?.updatedAt ?? '') !== input.expectedUpdatedAt.trim()) {
          throw new HttpError(409, '飞书流程映射已被其他管理员更新，请刷新后重新编辑')
        }
        db.prepare(
          `insert into seal_feishu_connection_mappings(
             connection_id, fields_json, company_options_json, stamp_mappings_json,
             updated_by_auth_user_id, updated_at
           ) values(?, ?, ?, ?, ?, ?)
           on conflict(connection_id) do update set
             fields_json = excluded.fields_json,
             company_options_json = excluded.company_options_json,
             stamp_mappings_json = excluded.stamp_mappings_json,
             updated_by_auth_user_id = excluded.updated_by_auth_user_id,
             updated_at = excluded.updated_at`,
        ).run(
          input.connectionId,
          JSON.stringify({
            ...input.fields,
            ignoredStampOptionIds: input.ignoredStampOptionIds ?? [],
            ignoredStampOptionLabels: input.ignoredStampOptionLabels ?? {},
          }),
          JSON.stringify(input.companyOptions),
          JSON.stringify(input.stampMappings),
          actor.authUserId,
          timestamp,
        )
        recordAudit('', actor, 'feishu_connection_mapping_updated', {
          connectionId: input.connectionId,
          companyOptionCount: Object.keys(input.companyOptions).length,
          stampMappingCount: Object.values(input.stampMappings).reduce((count, mappings) => count + Object.keys(mappings).length, 0),
          ignoredStampOptionIds: input.ignoredStampOptionIds,
        })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return this.getConnectionMapping(input.connectionId)!
    },
    queueEvent(input) {
      const timestamp = nowIso()
      db.prepare(
        `insert into seal_feishu_events(
           id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
           status, attempts, error_message, created_at, updated_at
         ) values(?, ?, ?, ?, ?, 'pending', 0, '', ?, ?)
         on conflict(connection_id, instance_code) do update set
           approval_code = excluded.approval_code,
           applicant_feishu_user_id = excluded.applicant_feishu_user_id,
           status = case
             when seal_feishu_events.status in ('processing', 'complete', 'terminal')
               or (seal_feishu_events.status = 'failed' and seal_feishu_events.error_message = '合同文件仅支持 PDF、Word 文档')
             then seal_feishu_events.status
             else 'pending'
           end,
           error_message = case
             when seal_feishu_events.status in ('processing', 'complete', 'terminal')
               or (seal_feishu_events.status = 'failed' and seal_feishu_events.error_message = '合同文件仅支持 PDF、Word 文档')
             then seal_feishu_events.error_message
             else ''
           end,
           updated_at = case
             when seal_feishu_events.status in ('processing', 'complete', 'terminal')
               or (seal_feishu_events.status = 'failed' and seal_feishu_events.error_message = '合同文件仅支持 PDF、Word 文档')
             then seal_feishu_events.updated_at
             else excluded.updated_at
           end`,
      ).run(
        createId('feishu-event'), input.connectionId, input.approvalCode, input.instanceCode,
        input.applicantFeishuUserId, timestamp, timestamp,
      )
      return findEvent(input.connectionId, input.instanceCode)!
    },
    listRetryableEvents() {
      const rows = db.prepare(
        `select * from seal_feishu_events
         where status in ('pending', 'failed')
           and attempts < 10
           and not (status = 'failed' and error_message = '合同文件仅支持 PDF、Word 文档')
         order by updated_at asc`,
      ).all() as unknown as EventRow[]
      const events: QueuedFeishuEvent[] = []
      for (const row of rows) events.push(mapEvent(row))
      return events
    },
    listTerminalImportFailures(actor) {
      const admin = isAdmin(actor) ? 1 : 0
      const rows = db.prepare(
        `select
           coalesce(batches.id, events.id) as failure_id,
           events.instance_code,
           coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') as applicant_feishu_user_id,
           case
             when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
               then coalesce(links.auth_user_id, '')
             else coalesce(nullif(batches.operator_auth_user_id, ''), '')
           end as operator_auth_user_id,
           coalesce(profiles.username, '') as trada_username,
           coalesce(links.feishu_user_name, '') as feishu_user_name,
           coalesce(batches.company_name, '') as company_name,
           coalesce(batches.seal_reason, '') as seal_reason,
           events.attempts,
           coalesce(nullif(events.error_message, ''), batches.error_message, '未知导入错误') as error_message,
           events.updated_at
         from seal_feishu_events events
         left join seal_feishu_approval_batches batches
           on batches.connection_id = events.connection_id
          and batches.instance_code = events.instance_code
         left join seal_feishu_identity_links links
           on links.connection_id = events.connection_id
          and links.feishu_user_id = coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '')
         left join seal_profiles profiles
           on profiles.auth_user_id = links.auth_user_id
         where (
             events.status = 'terminal'
             or (events.status = 'failed' and events.error_message = '合同文件仅支持 PDF、Word 文档')
           )
           and (
             ? = 1
             or case
               when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
                 then coalesce(links.auth_user_id, '')
               else coalesce(nullif(batches.operator_auth_user_id, ''), '')
             end = ?
           )
           and not exists (
             select 1 from seal_feishu_import_failure_acknowledgements acknowledgements
             where acknowledgements.batch_id = coalesce(batches.id, events.id)
               and acknowledgements.auth_user_id = ?
           )
         order by events.updated_at desc`,
      ).all(admin, actor.authUserId, actor.authUserId) as unknown as ImportFailureRow[]
      return rows.map((row): FeishuImportFailure => ({
        id: row.failure_id,
        instanceCode: row.instance_code,
        applicantFeishuUserId: row.applicant_feishu_user_id,
        operatorAuthUserId: row.operator_auth_user_id,
        tradaUsername: row.trada_username,
        feishuUserName: row.feishu_user_name,
        companyName: row.company_name,
        sealReason: row.seal_reason,
        attempts: row.attempts,
        errorMessage: row.error_message,
        updatedAt: row.updated_at,
      }))
    },
    acknowledgeImportFailure(failureId, actor) {
      const admin = isAdmin(actor) ? 1 : 0
      const failure = db.prepare(
        `select coalesce(batches.id, events.id) as id
         from seal_feishu_events events
         left join seal_feishu_approval_batches batches
           on batches.connection_id = events.connection_id
          and batches.instance_code = events.instance_code
         left join seal_feishu_identity_links links
           on links.connection_id = events.connection_id
          and links.feishu_user_id = coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '')
         where coalesce(batches.id, events.id) = ?
           and (
             events.status = 'terminal'
             or (events.status = 'failed' and events.error_message = '合同文件仅支持 PDF、Word 文档')
           )
           and (
             ? = 1
             or case
               when coalesce(nullif(batches.applicant_feishu_user_id, ''), events.applicant_feishu_user_id, '') <> ''
                 then coalesce(links.auth_user_id, '')
               else coalesce(nullif(batches.operator_auth_user_id, ''), '')
             end = ?
           )`,
      ).get(failureId, admin, actor.authUserId) as { id: string } | undefined
      if (!failure) throw new HttpError(404, '未找到可确认的飞书导入失败通知')

      db.prepare(
        `insert into seal_feishu_import_failure_acknowledgements(batch_id, auth_user_id, acknowledged_at)
         values(?, ?, ?)
         on conflict(batch_id, auth_user_id) do nothing`,
      ).run(failureId, actor.authUserId, nowIso())
      return { acknowledgedFailureId: failureId }
    },
    claimEvent(id) {
      const result = db.prepare(
         `update seal_feishu_events
         set status = 'processing', attempts = attempts + 1, updated_at = ?
         where id = ?
           and status in ('pending', 'failed')
           and attempts < 10
           and not (status = 'failed' and error_message = '合同文件仅支持 PDF、Word 文档')`,
      ).run(nowIso(), id)
      return result.changes === 1
    },
    markEventResult(id, error, options) {
      if (error === undefined) {
        db.prepare(
          `update seal_feishu_events
           set status = 'complete', error_message = '', updated_at = ?
           where id = ?`,
        ).run(nowIso(), id)
        return
      }
      db.prepare(
        `update seal_feishu_events
         set status = case when ? = 0 or attempts >= 10 then 'terminal' else 'failed' end,
             error_message = ?, updated_at = ?
         where id = ?`,
      ).run(
        options?.retryable === false ? 0 : 1,
        error instanceof Error ? error.message.slice(0, 500) : '未知导入错误',
        nowIso(),
        id,
      )
    },
    markEventSkipped(id, input) {
      const event = db.prepare('select connection_id, instance_code from seal_feishu_events where id = ?').get(id) as { connection_id: string; instance_code: string } | undefined
      if (!event || event.connection_id !== input.connectionId || event.instance_code !== input.instanceCode) {
        throw new HttpError(404, '飞书事件不存在')
      }
      const detail = {
        connectionId: input.connectionId,
        instanceCode: input.instanceCode,
        stampOptionIds: [...input.stampOptionIds].sort(),
        reason: '审批仅包含线下用章，不导入 Seal',
      }
      const detailJson = JSON.stringify(detail)
      db.exec('begin immediate')
      try {
        db.prepare(
          `update seal_feishu_events
           set status = 'complete', error_message = '已跳过：审批仅包含线下用章，不导入 Seal', updated_at = ?
           where id = ?`,
        ).run(nowIso(), id)
        const existingAudit = db.prepare(
          `select id from seal_audit_logs
           where case_id = '' and action = 'feishu_offline_stamp_skipped' and detail_json = ?`,
        ).get(detailJson) as { id: string } | undefined
        if (!existingAudit) {
          recordAudit('', {
            authUserId: 'seal-system', username: 'seal-system', displayName: 'Seal 系统', role: 'admin',
          }, 'feishu_offline_stamp_skipped', detail)
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    recordUnboundApprovalIfNeeded(input) {
      const applicantFeishuUserId = input.applicantFeishuUserId.trim()
      if (applicantFeishuUserId && findLink(input.connectionId, applicantFeishuUserId)) return false
      const errorMessage = '飞书申请人尚未绑定 Trada 用户；未接收附件，仅保留审批文字记录'
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        if (applicantFeishuUserId && findLink(input.connectionId, applicantFeishuUserId)) {
          db.exec('commit')
          return false
        }
        const current = findBatch(input.connectionId, input.instanceCode)
        if (!current || current.status !== 'imported') {
          if (current) {
            db.prepare(
              `update seal_feishu_approval_batches
               set applicant_feishu_user_id = ?, operator_auth_user_id = '', company_name = ?, seal_reason = ?,
                   status = 'failed', error_message = ?, updated_at = ?
               where id = ?`,
            ).run(
              applicantFeishuUserId, input.companyName.trim(), input.sealReason.trim(),
              errorMessage, timestamp, current.id,
            )
          } else {
            db.prepare(
              `insert into seal_feishu_approval_batches(
                 id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
                 operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
               ) values(?, ?, ?, ?, ?, '', ?, ?, 'failed', ?, ?, ?)`,
            ).run(
              createId('feishu-batch'), input.connectionId, input.approvalCode, input.instanceCode,
              applicantFeishuUserId, input.companyName.trim(), input.sealReason.trim(), errorMessage,
              timestamp, timestamp,
            )
          }
        }
        db.prepare(
          `update seal_feishu_events
           set applicant_feishu_user_id = case when ? <> '' then ? else applicant_feishu_user_id end,
               updated_at = ?
           where connection_id = ? and instance_code = ?`,
        ).run(applicantFeishuUserId, applicantFeishuUserId, timestamp, input.connectionId, input.instanceCode)
        db.exec('commit')
        return true
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    async importApproval(input) {
      const existingBatch = findBatch(input.connectionId, input.instanceCode)
      if (existingBatch?.status === 'imported') {
        const rows = db.prepare('select id from seal_cases where feishu_batch_id = ? order by created_at').all(existingBatch.id) as Array<{ id: string }>
        const cases: SealCaseRecord[] = []
        for (const row of rows) {
          const record = repository.getCase(row.id)
          if (record) cases.push(record)
        }
        return { batch: existingBatch, cases }
      }
      const link = findLink(input.connectionId, input.applicantFeishuUserId)
      if (!link) throw new HttpError(409, '飞书申请人尚未绑定 Trada 用户')
      const profile = repository.getProfileByAuthUserId(link.authUserId)
      if (!profile || profile.status !== 'active') throw new HttpError(409, '飞书申请人对应的 Seal 用户已停用')
      if (!canReceiveFeishuCases(profile.authUserId)) {
        throw new HttpError(409, '飞书申请人对应的 Seal 用户已缺少接收或执行用印任务所需的权限')
      }
      if (input.attachments.length === 0) throw new HttpError(400, '飞书审批没有可导入的附件')
      const allowedAssetIds = Array.from(new Set(input.allowedStampAssetIds.map((id) => id.trim()).filter(Boolean)))
      if (allowedAssetIds.length === 0) throw new HttpError(400, '飞书审批没有映射到可用印章')
      const companyFolderId = input.companyFolderId.trim()
      if (!companyFolderId) throw new HttpError(400, '飞书审批公司主体尚未映射到 Seal 印章文件夹')
      for (const assetId of allowedAssetIds) {
        const row = db.prepare(
          `select 1 from seal_asset_versions
           where asset_id = ? and kind = 'stamp' and enabled = 1 and folder_id = ? limit 1`,
        ).get(assetId, companyFolderId)
        if (!row) throw new HttpError(409, `流程指定的印章不属于对应公司文件夹、已停用或不存在: ${assetId}`)
      }

      let batchId = existingBatch?.id ?? createId('feishu-batch')
      db.exec('begin immediate')
      try {
        const current = findBatch(input.connectionId, input.instanceCode)
        if (current?.status === 'imported') {
          db.exec('commit')
          const rows = db.prepare('select id from seal_cases where feishu_batch_id = ? order by created_at').all(current.id) as Array<{ id: string }>
          const cases: SealCaseRecord[] = []
          for (const row of rows) {
            const record = repository.getCase(row.id)
            if (record) cases.push(record)
          }
          return { batch: current, cases }
        }
        const processingIsFresh = current?.status === 'processing' && Date.now() - new Date(current.updatedAt).getTime() < 5 * 60_000
        if (processingIsFresh) {
          db.exec('commit')
          return { batch: current, cases: [] }
        }
        const timestamp = nowIso()
        if (current) {
          batchId = current.id
          db.prepare(
            `update seal_feishu_approval_batches
             set operator_auth_user_id = ?, status = 'processing', error_message = '', updated_at = ?
             where id = ?`,
          ).run(profile.authUserId, timestamp, current.id)
        } else {
          db.prepare(
            `insert into seal_feishu_approval_batches(
               id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
               operator_auth_user_id, company_name, seal_reason, status, error_message, created_at, updated_at
             ) values(?, ?, ?, ?, ?, ?, ?, ?, 'processing', '', ?, ?)`,
          ).run(
            batchId, input.connectionId, input.approvalCode, input.instanceCode, input.applicantFeishuUserId,
            profile.authUserId, input.companyName.trim(), input.sealReason.trim(), timestamp, timestamp,
          )
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }

      const prepared: Array<{ caseId: string; file: StoredFileInput; originalPath: string; normalizedPath: string; previewPath: string; pageCount: number }> = []
      let databaseCommitted = false
      try {
        for (const file of input.attachments) {
          if (!file.originalName.trim()) throw new HttpError(400, '飞书附件名称不能为空')
          const caseId = createId('seal-case')
          const originalPath = repository.storagePath('source', `${caseId}-${safeFileName(file.originalName)}`)
          await mkdir(dirname(originalPath), { recursive: true })
          await writeFile(originalPath, file.buffer)
          const pending = { caseId, file, originalPath, normalizedPath: '', previewPath: '', pageCount: 0 }
          prepared.push(pending)
          const pdfBytes = await input.pdfConverter(file.buffer, file.originalName, file.mimeType)
          const normalized = await saveNormalizedPdf({
            repository,
            caseId,
            pdfBytes,
          })
          pending.normalizedPath = normalized.path
          pending.pageCount = normalized.pageCount
          pending.previewPath = repository.storagePath('preview', `${caseId}.pdf`)
          await mkdir(dirname(pending.previewPath), { recursive: true })
          await writeFile(pending.previewPath, await input.previewPdfRenderer(await readFile(normalized.path)))
        }
        const timestamp = nowIso()
        db.exec('begin')
        try {
          const insert = db.prepare(
            `insert into seal_cases(
               id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name,
               source_file_path, source_file_name, normalized_pdf_path, preview_pdf_path, page_count, oa_external_ref,
               source, company_name, company_folder_id, feishu_connection_id, feishu_instance_code, feishu_batch_id,
               allowed_stamp_asset_ids_json, summary_json, created_at, updated_at
             ) values(?, ?, ?, 'ready', ?, ?, ?, ?, ?, ?, ?, ?, ?, 'feishu', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          )
          for (const [attachmentOffset, item] of prepared.entries()) {
            insert.run(
              item.caseId, input.title.trim() || item.file.originalName, input.sealReason.trim(),
              profile.authUserId, profile.username, profile.displayName, item.originalPath, safeFileName(item.file.originalName),
              item.normalizedPath, item.previewPath, item.pageCount, input.instanceCode, input.companyName.trim(), companyFolderId,
              input.connectionId, input.instanceCode, batchId, JSON.stringify(allowedAssetIds), JSON.stringify({
                offlineStampOptionIds: input.offlineStampOptionIds ?? [],
                workingPaperVersion: WORKING_PAPER_VERSION,
              }), timestamp, timestamp,
            )
            db.prepare(
              `insert into seal_cases_fts(case_id, title, seal_reason, operator, source_file_name, asset_names, content)
               values(?, ?, ?, ?, ?, '', '')`,
            ).run(
              item.caseId,
              input.title.trim() || item.file.originalName,
              input.sealReason.trim(),
              `${profile.username} ${profile.displayName}`,
              safeFileName(item.file.originalName),
            )
            db.prepare(
              `insert into seal_feishu_batch_items(batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at, archived_at)
               values(?, ?, ?, 'pending', 0, '', '')`,
            ).run(batchId, item.caseId, attachmentOffset + 1)
            recordAudit(item.caseId, profile, 'feishu_case_imported', {
              connectionId: input.connectionId, instanceCode: input.instanceCode,
              companyName: input.companyName, allowedStampAssetIds: allowedAssetIds,
              offlineStampOptionIds: input.offlineStampOptionIds ?? [],
              assignment: 'identity_link',
              applicantFeishuUserId: input.applicantFeishuUserId,
            })
          }
          db.prepare(
            `update seal_feishu_approval_batches
             set status = 'imported', error_message = '', updated_at = ?
             where id = ?`,
          ).run(timestamp, batchId)
          db.exec('commit')
          databaseCommitted = true
        } catch (error) {
          db.exec('rollback')
          throw error
        }
        const cases: SealCaseRecord[] = []
        for (const item of prepared) {
          const record = repository.getCase(item.caseId)
          if (!record) throw new Error('飞书用印任务写入后无法读取')
          cases.push(record)
        }
        return { batch: findBatch(input.connectionId, input.instanceCode)!, cases }
      } catch (error) {
        if (databaseCommitted) throw error
        for (const item of prepared) {
          await rm(item.originalPath, { force: true })
          if (item.normalizedPath) await rm(item.normalizedPath, { force: true })
          if (item.previewPath) await rm(item.previewPath, { force: true })
        }
        db.prepare(
          `update seal_feishu_approval_batches
           set status = 'failed', error_message = ?, updated_at = ?
           where id = ?`,
        ).run(error instanceof Error ? error.message.slice(0, 500) : '未知导入错误', nowIso(), batchId)
        throw error
      }
    },
  }
}
