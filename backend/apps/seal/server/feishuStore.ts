import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { openTradaSqlite } from '@trada/backend-kit/sqlite'
import { DatabaseSync } from 'node:sqlite'


import type { FeishuIdentityLink } from '../shared/types.js'
import { createFeishuFailureNotifications } from './feishuFailureNotifications.js'
import { createFeishuUnboundApprovalRecorder } from './feishuUnboundApproval.js'
import { createFeishuApprovalImporter } from './feishuApprovalImporter.js'
import { mapBatch, mapConnectionMapping, mapEvent, type BatchRow, type EventRow, type ConnectionMappingRow } from './feishuStoreModel.js'
import { HttpError } from './httpError.js'
import { stampRequirements } from './stampRequirements.js'
import { type Repository, type SealActor } from './repository.js'
import type { StoredFeishuConnection, StampVerificationContext, FeishuStore, QueuedFeishuEvent } from './feishuStoreContracts.js'
import { SealCredentialDao } from './sealFeishuCredentialDao.js'
import { createSealCanonicalStore } from './sealFeishuCanonicalStore.js'
import { createSealFeishuApplicantLookup, mapSealFeishuLink } from './sealFeishuApplicantLink.js'

export type { UpsertFeishuIdentityLinkInput, StoredFeishuConnection, SaveFeishuConnectionInput, FeishuConnectionDraftInput, StoredFeishuConnectionDraft, ImportFeishuApprovalInput, RecordUnboundFeishuApprovalInput, StampVerificationContext, FeishuStore, QueueFeishuEventInput, QueuedFeishuEvent } from './feishuStoreContracts.js'


interface LinkRow {
  id: string
  connection_id: string
  feishu_user_id: string
  feishu_user_name: string
  auth_user_id: string
  created_at: string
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

export function createFeishuStore(
  sqlitePathOrDb: string | DatabaseSync,
  repository: Repository,
  encryptionSecret = 'seal-feishu-local-development-key',
): FeishuStore {
  const ownsConnection = typeof sqlitePathOrDb === 'string'
  const db = typeof sqlitePathOrDb === 'string' ? openTradaSqlite(sqlitePathOrDb) : sqlitePathOrDb
  let sharedProjectionReady=Boolean(db.prepare("select 1 from sqlite_master where type='table' and name='seal_shared_identity_projection'").get())
  let sharedIdentityValidated=false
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

  function retryCount(eventId: string) {
    return (db.prepare("select count(*) as count from seal_audit_logs where action = 'feishu_import_retry_requested' and json_extract(detail_json, '$.eventId') = ?").get(eventId) as { count: number }).count
  }

  function eligibleRecipient(authUserId: string) {
    return repository.getProfileByAuthUserId(authUserId)?.status === 'active' && canReceiveFeishuCases(authUserId)
  }

  function activeActor(actor: SealActor) {
    return actor.isPlatformAdmin === true || repository.getProfileByAuthUserId(actor.authUserId)?.status === 'active'
  }

  function stampVerificationContext(caseId: string, actor: SealActor): StampVerificationContext {
    if (!activeActor(actor)) throw new HttpError(403, 'Seal 用户已停用')
    repository.requirePermission(actor, 'case.update')
    const record = repository.requireCaseForActor(caseId, actor, 'edit')
    if (record.source !== 'feishu' || !record.feishuBatchId || !['ready', 'draft'].includes(record.status)) throw new HttpError(409, '只能核验收件箱中的飞书用章任务')
    const batch = findBatch(record.feishuConnectionId, record.feishuInstanceCode)
    const archive = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
    if (!batch || batch.id !== record.feishuBatchId || batch.status !== 'imported' || archive?.archive_status !== 'active') throw new HttpError(409, '任务已进入归档或无法核验原审批')
    const link = findLink(record.feishuConnectionId, batch.applicantFeishuUserId)
    if (!batch.applicantFeishuUserId || !link || !eligibleRecipient(link.authUserId)) throw new HttpError(409, '无法核验原申请人的有效绑定')
    const ids = db.prepare('select id from seal_cases where feishu_batch_id = ? order by id').all(batch.id) as Array<{ id: string }>
    const records = ids.map(({ id }) => {
      const item = repository.requireCaseForActor(id, actor, 'read')
      return item.status === 'archived' ? item : repository.requireCaseForActor(id, actor, 'edit')
    })
    if (!records.length || records.some((item) => item.source !== 'feishu' || !['ready', 'draft', 'archived'].includes(item.status) || item.feishuConnectionId !== record.feishuConnectionId || item.feishuInstanceCode !== record.feishuInstanceCode)) throw new HttpError(409, '该批次含有历史附件，无法核验用章')
    return { caseId, connectionId: record.feishuConnectionId, approvalCode: batch.approvalCode, instanceCode: record.feishuInstanceCode, applicantFeishuUserId: batch.applicantFeishuUserId, bindingAuthUserId: link.authUserId, records }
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

  const credentialDao = new SealCredentialDao(db, { encrypt: encryptSecret, decrypt: decryptSecret })
  credentialDao.install()
  const {findLink,applicantLinkFailure,noticeRecipient,legacyOfflineNotice,findApplicantLink,sharedLinkAllowed,legacyApplicantCandidate,hasVerifiedApplicant,rememberApplicant}=createSealFeishuApplicantLookup({db,credentialDao,
    projectionState:()=>({ready:sharedProjectionReady,validated:sharedIdentityValidated}),
    connection:getConnectionConfig,mapLink:mapSealFeishuLink})

  const canonicalOps=createSealCanonicalStore(db,credentialDao,()=>store,{canRecover:actor=>isAdmin(actor) && activeActor(actor),mapEvent:row=>mapEvent(row as EventRow),
    audit:(actor,id,instance)=>recordAudit('',actor,'feishu_verified_event_retry_requested',{idempotencyKey:id,instanceCode:instance}),
  })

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
    return row && sharedLinkAllowed(row) ? mapSealFeishuLink(row) : null
  }

  function findBatch(connectionId: string, instanceCode: string) {
    const row = db.prepare('select * from seal_feishu_approval_batches where connection_id = ? and instance_code = ?')
      .get(connectionId.trim(), instanceCode.trim()) as BatchRow | undefined
    return row ? mapBatch(row) : null
  }

  function recordAudit(caseId: string, actor: SealActor, action: string, detail: Record<string, unknown>) {
    db.prepare(`insert into seal_audit_logs(
         id, case_id, actor_auth_user_id, actor_username, actor_display_name, action, detail_json, created_at
       ) values(?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(createId('audit'), caseId, actor.authUserId, actor.username, actor.displayName, action, JSON.stringify(detail), nowIso())
  }

  function findEvent(connectionId: string, instanceCode: string) {
    const row = db.prepare(
      `select * from seal_feishu_events
       where connection_id = ? and instance_code = ?`,
    ).get(connectionId, instanceCode) as EventRow | undefined
    return row ? mapEvent(row) : null
  }
  const store: FeishuStore = {
    credentialForNew(connectionId, purpose) { return credentialDao.isVersioned(connectionId) ? credentialDao.forNew(connectionId,purpose) : null },
    credentialForInstance(source, purpose) { return credentialDao.isVersioned(source.connectionId) ? credentialDao.forInstance(source,purpose) : null },
    instanceOwner(source) { return credentialDao.owner(source) },
    legacyWebhookCredential(connectionId) { return credentialDao.legacyWebhook(connectionId) },
    hasVerifiedApplicant,
    legacyApplicantCandidate,
    canonicalTenantName(connectionId) { return credentialDao.canonicalTenantName(connectionId) },
    claimUnknownEvent(event, nativeGetInstance) { return credentialDao.claimUnknownFromNative(event,nativeGetInstance) },
    ...canonicalOps,
    invalidateSharedIdentity(c, userId) {
      if (!sharedProjectionReady) return
      db.prepare(`update seal_shared_identity_projection set status='blocked'
        where connection_id=? and tenant_key=? and app_id=? and user_id=?`).run(c.connectionId,c.tenantKey,c.appId,userId)
    },
    applySharedIdentity(c, shared, actor) {
      sharedIdentityValidated=true
      if (shared && (shared.tenantKey!==c.tenantKey || shared.authUserId!==actor.authUserId)) throw new HttpError(409,'共享身份组织或账号不匹配')
      if (!sharedProjectionReady) {
        db.exec(`create table if not exists seal_shared_identity_projection (
          connection_id text not null,auth_user_id text not null,tenant_key text not null,app_id text not null,
          user_id text not null,status text not null,version integer not null,primary key(connection_id,auth_user_id))`)
        sharedProjectionReady=true
      }
      const prior=db.prepare('select 1 from seal_shared_identity_projection where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId)
      if (!shared && !prior) return
      db.exec('begin immediate')
      try {
        let status=shared?.status==='active' && c.enabled && eligibleRecipient(actor.authUserId)?'active':'blocked'
        const local=db.prepare('select * from seal_feishu_identity_links where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId) as LinkRow|undefined
        const claimed=shared?db.prepare('select auth_user_id from seal_feishu_identity_links where connection_id=? and feishu_user_id=?').get(c.connectionId,shared.userId) as {auth_user_id:string}|undefined:undefined
        if (shared && ((local && local.feishu_user_id!==shared.userId) || (claimed && claimed.auth_user_id!==actor.authUserId))) status='blocked'
        db.prepare(`insert into seal_shared_identity_projection values(?,?,?,?,?,?,?) on conflict(connection_id,auth_user_id) do update set
          tenant_key=excluded.tenant_key,app_id=excluded.app_id,user_id=excluded.user_id,status=excluded.status,version=excluded.version`).run(c.connectionId,actor.authUserId,c.tenantKey,c.appId,shared?.userId??'',status,shared?.version??0)
        if (status==='active' && shared && !local) {
          db.prepare('insert into seal_feishu_identity_links(id,connection_id,feishu_user_id,feishu_user_name,auth_user_id,created_at,updated_at) values(?,?,?,?,?,?,?)').run(createId('feishu-link'),c.connectionId,shared.userId,shared.displayName,actor.authUserId,nowIso(),nowIso())
          recordAudit('',actor,'shared_feishu_identity_applied',{connectionId:c.connectionId,version:shared.version})
        }
        db.exec('commit')
      }catch(error){db.exec('rollback');throw error}
    },
    close() {
      if (ownsConnection) db.close()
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
      if (credentialDao.isVersioned(id)) throw new HttpError(409,'该连接已启用凭据谱系，请通过受控运维流程更新应用凭据')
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
        const existingRow = db.prepare('select * from seal_feishu_identity_links where connection_id=? and feishu_user_id=?').get(connectionId,feishuUserId) as LinkRow|undefined
        const existingForAuthRow = db.prepare('select * from seal_feishu_identity_links where connection_id=? and auth_user_id=?').get(connectionId,authUserId) as LinkRow|undefined
        const existing = existingRow ? mapSealFeishuLink(existingRow) : null
        const existingForAuthUser = existingForAuthRow ? mapSealFeishuLink(existingForAuthRow) : null
        if (sharedProjectionReady) {
          const projection=db.prepare('select status,user_id from seal_shared_identity_projection where connection_id=? and auth_user_id=?').get(connectionId,authUserId) as {status:string;user_id:string}|undefined
          const claimedProjection=existing && existing.authUserId!==authUserId ? db.prepare('select 1 from seal_shared_identity_projection where connection_id=? and auth_user_id=?').get(connectionId,existing.authUserId) : undefined
          if (claimedProjection || projection && (!sharedIdentityValidated || projection.status!=='active' || projection.user_id!==feishuUserId || existingForAuthRow && !sharedLinkAllowed(existingForAuthRow))) throw new HttpError(409,'共享飞书身份已变更，请通过飞书设置重新绑定')
        }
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
      for (const row of rows as unknown as LinkRow[]) result.push(mapSealFeishuLink(row))
      return result
    },
    listBindingStatuses(connections, actor) {
      const linkRows = db.prepare(
        'select * from seal_feishu_identity_links where auth_user_id = ? order by connection_id',
      ).all(actor.authUserId) as unknown as LinkRow[]
      const links = new Map(linkRows.map((row) => {
        const link = mapSealFeishuLink(row)
        return [link.connectionId, link]
      }))
      const skippedRows = db.prepare(
        `select connection_id, updated_at from seal_feishu_binding_preferences
         where auth_user_id = ? and choice = 'skipped'`,
      ).all(actor.authUserId) as unknown as Array<{ connection_id: string; updated_at: string }>
      const skipped = new Map(skippedRows.map((row) => [row.connection_id, row.updated_at]))
      return connections.map((connection) => {
        const candidate = links.get(connection.id)
        const link = candidate && findLink(connection.id,candidate.feishuUserId)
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
    stampVerificationContext,
    confirmStampRequirements(context, selection, actor) {
      db.exec('begin immediate')
      try {
        selection.validateCurrentSource?.()
        const current = stampVerificationContext(context.caseId, actor)
        if (JSON.stringify(current) !== JSON.stringify(context)) throw new HttpError(409, '任务或申请人绑定已变更，请重新核验')
        if (selection.connectionId !== current.connectionId || selection.approvalCode !== current.approvalCode || selection.instanceCode !== current.instanceCode || selection.applicantFeishuUserId !== current.applicantFeishuUserId) throw new HttpError(409, '原审批身份不匹配，无法核验用章')
        if (!selection.stampApprovalProof || stampRequirements({ feishuStampApproval: selection.stampApprovalProof }, selection.allowedStampAssetIds).stampRequirementStatus !== 'verified') throw new HttpError(409, '无法核验审批用章映射，请检查所选印章配置')
        const selectedIds = JSON.stringify([...new Set(selection.allowedStampAssetIds)].sort())
        for (const record of current.records) {
          if (record.status === 'archived') continue
          if (record.companyFolderId !== selection.companyFolderId || record.companyName !== selection.companyName || JSON.stringify([...new Set(record.allowedStampAssetIds)].sort()) !== selectedIds) throw new HttpError(409, '当前审批用章或公司与历史任务不一致，未修改任务')
          for (const assetId of record.allowedStampAssetIds) {
            const asset = db.prepare('select kind, enabled, folder_id from seal_asset_versions where asset_id = ? order by rowid desc limit 1').get(assetId) as { kind: string; enabled: number; folder_id: string } | undefined
            if (!asset || asset.kind !== 'stamp' || asset.enabled !== 1 || asset.folder_id !== record.companyFolderId) throw new HttpError(409, '审批印章已停用或不属于原公司，请检查映射')
          }
          const previousProof = record.summaryJson.feishuStampApproval ?? null
          const summary = { ...record.summaryJson, feishuStampApproval: selection.stampApprovalProof }
          db.prepare('update seal_cases set summary_json = ? where id = ?').run(JSON.stringify(summary), record.id)
          recordAudit(record.id, actor, 'feishu_stamp_requirements_verified', { connectionId: current.connectionId, instanceCode: current.instanceCode, previousProof, proof: selection.stampApprovalProof })
        }
        db.exec('commit')
        const cases = current.records.map((record) => repository.getCase(record.id)!)
        return { case: cases.find((record) => record.id === context.caseId)!, cases }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    rememberApplicant, legacyOfflineNotice,
    retryImportFailure(failureId, expectedUpdatedAt, actor, verifiedApplicant) {
      if (!expectedUpdatedAt.trim()) throw new HttpError(400, '请刷新失败通知后重试')
      db.exec('begin immediate')
      try {
        const row = db.prepare(`select events.* from seal_feishu_events events
          left join seal_feishu_approval_batches batches on batches.connection_id = events.connection_id and batches.instance_code = events.instance_code
          where events.id = ? or batches.id = ?`).get(failureId, failureId) as EventRow | undefined
        if (!row || !activeActor(actor)) throw new HttpError(404, '未找到可重试的飞书导入失败通知')
        const batch = findBatch(row.connection_id, row.instance_code)
        const applicant = row.applicant_feishu_user_id || batch?.applicantFeishuUserId || verifiedApplicant || ''
        const link = applicant ? findLink(row.connection_id, applicant) : null
        if (!isAdmin(actor) && (!link || link.authUserId !== actor.authUserId || !repository.hasPermission(actor, 'page.drafts'))) {
          throw new HttpError(404, '未找到可重试的飞书导入失败通知')
        }
        const count = retryCount(row.id)
        const alreadyImported = batch?.status === 'imported' || !!db.prepare('select 1 from seal_cases where feishu_connection_id = ? and feishu_instance_code = ? limit 1').get(row.connection_id, row.instance_code)
        if (alreadyImported || row.status === 'complete' || row.updated_at !== expectedUpdatedAt || !['terminal', 'failed'].includes(row.status)) {
          db.exec('commit')
          return { ...mapEvent(row), status: alreadyImported ? 'complete' : mapEvent(row).status, retryCount: count }
        }
        const canonicalFailure=Boolean(db.prepare('select 1 from seal_feishu_verified_event_inbox where queue_event_id=? limit 1').get(row.id))
        if (verifiedApplicant && (!isAdmin(actor) || (!canonicalFailure && (row.status !== 'terminal' || row.error_message !== 'legacy app event after cutover; blocked')) ||
          row.applicant_feishu_user_id || batch?.applicantFeishuUserId)) throw new HttpError(409, '原审批恢复条件已变化，请刷新后重试')
        if (row.status !== 'terminal' && row.error_message !== '合同文件仅支持 PDF、Word 文档' && !canonicalFailure) {
          db.exec('commit')
          return { ...mapEvent(row), retryCount: count }
        }
        if ((!link || !eligibleRecipient(link.authUserId)) && !(canonicalFailure && isAdmin(actor))) throw new HttpError(409, '请先绑定有用印权限的有效用户，再重新导入')
        const config = getConnectionConfig(row.connection_id)
        if (config && !config.enabled) throw new HttpError(409, '飞书连接已停用')
        recordAudit('', actor, 'feishu_import_retry_requested', {
          eventId: row.id, failureId, connectionId: row.connection_id, instanceCode: row.instance_code,
          applicantFeishuUserId: applicant, operatorAuthUserId: link?.authUserId ?? '',
          previousStatus: row.status, previousAttempts: row.attempts, previousError: row.error_message,
          previousUpdatedAt: row.updated_at, previousBatch: batch, retryCount: count + 1,
        })
        const timestamp = new Date(Math.max(Date.now(), Date.parse(row.updated_at) + 1)).toISOString()
        db.prepare("update seal_feishu_events set applicant_feishu_user_id = ?, status = 'pending', attempts = 0, updated_at = ? where id = ?").run(applicant, timestamp, row.id)
        db.exec('commit')
        return { ...findEvent(row.connection_id, row.instance_code)!, retryCount: count + 1 }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    },
    queueEvent(input) {
      const timestamp = nowIso()
      db.prepare(
        `insert into seal_feishu_events(
           id, connection_id, approval_code, instance_code, applicant_feishu_user_id,
           status, attempts, error_message, created_at, updated_at
         ) values(?, ?, ?, ?, ?, 'pending', 0, '', ?, ?)
         on conflict(connection_id, instance_code) do update set
           applicant_feishu_user_id = case when seal_feishu_events.applicant_feishu_user_id = '' then excluded.applicant_feishu_user_id else seal_feishu_events.applicant_feishu_user_id end,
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
           and not (status = 'failed' and exists (select 1 from seal_feishu_verified_event_inbox inbox where inbox.queue_event_id=seal_feishu_events.id))
         order by updated_at asc`,
      ).all() as unknown as EventRow[]
      const events: QueuedFeishuEvent[] = []
      for (const row of rows) events.push(mapEvent(row))
      return events
    },
    ...createFeishuFailureNotifications({ db, repository, isAdmin, activeActor, eligibleRecipient, retryCount, noticeRecipient, legacyOfflineNotice }),
    claimEvent(id) {
      const result = db.prepare(
         `update seal_feishu_events
         set status = 'processing', attempts = attempts + 1, updated_at = max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
         where id = ?
           and status in ('pending', 'failed')
           and attempts < 10
           and not (status = 'failed' and error_message = '合同文件仅支持 PDF、Word 文档')
           and not (status = 'failed' and exists (select 1 from seal_feishu_verified_event_inbox inbox where inbox.queue_event_id=seal_feishu_events.id))`,
      ).run(nowIso(), id)
      return result.changes === 1
    },
    markEventResult(id, error, options) {
      if (error === undefined) {
        db.prepare(
          `update seal_feishu_events
           set status = 'complete', error_message = '', updated_at = max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
           where id = ?`,
        ).run(nowIso(), id)
        return
      }
      db.prepare(
        `update seal_feishu_events
         set status = case when ? = 0 or attempts >= 10 then 'terminal' else 'failed' end,
             error_message = ?, updated_at = max(?, strftime('%Y-%m-%dT%H:%M:%fZ', updated_at, '+0.001 seconds'))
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
           set status = 'complete', outcome_code = 'offline_only', outcome_detail_json = ?, error_message = '审批仅包含线下用章，未创建 Seal 任务', updated_at = ?
           where id = ?`,
        ).run(JSON.stringify({ stampNames: input.stampNames ?? [], companyName: input.companyName ?? '', sealReason: input.sealReason ?? '' }), nowIso(), id)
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
    recordUnboundApprovalIfNeeded: createFeishuUnboundApprovalRecorder({ db, findBatch, findApplicantLink, applicantLinkFailure }),
    importApproval: createFeishuApprovalImporter({ db, repository, findBatch, findApplicantLink, applicantLinkFailure, canReceiveFeishuCases, eligibleRecipient, recordAudit }),
  }
  return store
}
