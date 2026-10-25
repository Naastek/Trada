import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { ExpensesActor } from './auth.js'
import { promoteCredential, type CredentialCodec, type LegacyReaderProof } from './feishuCredentialVersions.js'
import { object, text } from './feishuDefinitionModel.js'
import { HttpError } from './httpError.js'
import type { FeishuConnection, FeishuConnectionInput } from './feishuIntegration.js'

interface LegacySubmission {
  id: string; connection_id: string; owner_auth_user_id: string; instance_code: string
  app_id: string; tenant_key: string; approval_code: string; feishu_user_id: string
}
interface CanonicalPromotionHost {
  db: DatabaseSync
  codec: CredentialCodec
  requireAdmin(actor: ExpensesActor): void
  parseInput(value: Record<string, unknown>): FeishuConnectionInput
  connection(connectionId: string): FeishuConnection
  publicConnection(connection: FeishuConnection): unknown
  getApprovalDefinition(connection: FeishuConnection): Promise<Record<string, unknown>>
  getApprovalInstance(connection: FeishuConnection, instanceCode: string): Promise<Record<string, unknown>>
  validateDefinition(connection: FeishuConnection, definition: Record<string, unknown>): void
  encrypt(value: string): string
  timestamp(): string
}
function stableConnectionId(value: unknown) { const id = text(value); if (!id || !/^[a-z][a-z0-9_-]{0,63}$/u.test(id)) throw new HttpError(400, '飞书连接 ID 必须以小写字母开头，且只能包含小写字母、数字、下划线或连字符'); return id }
function sha256(value: string) { return createHash('sha256').update(value).digest('hex') }


export interface SystemPromotionAuthority { kind: 'system-migration'; operationId: string }
export async function promoteCanonicalConnection(value: unknown, actor: ExpensesActor | SystemPromotionAuthority, host: CanonicalPromotionHost) {
    if ('kind' in actor) {
      if (actor.kind !== 'system-migration' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{5,127}$/u.test(actor.operationId)) throw new HttpError(400, '系统迁移操作 ID 无效')
    } else host.requireAdmin(actor)
    if (!object(value) || !object(value.connection)) throw new HttpError(400, '飞书正式切换参数无效')
    const input = host.parseInput(value.connection)
    const connectionId = stableConnectionId(input.id)
    const old = host.connection(connectionId)
    const expectedRevision = value.expectedRevision
    const tenantName = text(value.tenantName)
    const canonicalInstanceCode = text(value.canonicalProbeInstanceCode)
    const canonicalUserId = text(value.canonicalProbeUserId)
    if (!Number.isSafeInteger(expectedRevision) || expectedRevision !== old.revision ||
        !tenantName || !text(input.appId) || !text(input.tenantKey) || !text(input.appSecret) ||
        !text(input.approvalCode) || !canonicalInstanceCode || !canonicalUserId) {
      throw new HttpError(409, '正式切换需要当前修订、组织名称、完整应用凭据及实例只读核验')
    }
    if (input.enabled === false) throw new HttpError(409, '正式切换前请确认审批连接处于启用状态')
    let redirect: URL
    try { redirect = new URL(input.oauthRedirectUrl) } catch { throw new HttpError(400, 'OAuth 回调地址无效') }
    if (redirect.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(redirect.hostname)) throw new HttpError(400, 'OAuth 回调地址必须使用 HTTPS')
    const systemMigration = 'kind' in actor
    const candidate: FeishuConnection = {
      ...old, ...input, ...(systemMigration ? { name: old.name, approvalName: old.approvalName, approvalCode: old.approvalCode,
        approvalDefinitionId: old.approvalDefinitionId, enabled: old.enabled, submitMode: old.submitMode,
        fields: old.fields, categoryOptions: old.categoryOptions } : {}),
      id: connectionId, appSecret: text(input.appSecret), hasAppSecret: true,
      verificationToken: text(input.verificationToken), hasVerificationToken: Boolean(text(input.verificationToken)),
      tenantKey: text(input.tenantKey), revision: old.revision + 1,
    }
    let canonicalInstance: Record<string, unknown>
    try {
      const definition = await host.getApprovalDefinition(candidate)
      host.validateDefinition(candidate, definition)
      canonicalInstance = await host.getApprovalInstance(candidate, canonicalInstanceCode)
    } catch { throw new HttpError(409, '目标飞书应用只读核验失败') }
    if (text(canonicalInstance.instance_code) !== canonicalInstanceCode ||
        text(canonicalInstance.user_id) !== canonicalUserId ||
        typeof canonicalInstance.approval_code !== 'string' || !canonicalInstance.approval_code ||
        canonicalInstance.approval_code !== candidate.approvalCode ||
        (text(canonicalInstance.tenant_key) && text(canonicalInstance.tenant_key) !== candidate.tenantKey)) {
      throw new HttpError(409, '目标飞书应用的实例、申请人或租户核验不一致')
    }
    const legacyRows = host.db.prepare(`select * from expenses_feishu_submissions where connection_id=? and status='submitted'
      and instance_code<>'' and (app_id='' or tenant_key='' or approval_code='' or feishu_user_id='')`).all(connectionId) as unknown as LegacySubmission[]
    const legacyReaderProofs: LegacyReaderProof[] = []
    const oldConnectionRow = host.db.prepare('select * from expenses_feishu_connections where id=?').get(connectionId)
    if (!oldConnectionRow) throw new HttpError(409, '原飞书连接已变化，切换已停止')
    for (const submission of legacyRows) {
      const already = host.db.prepare('select 1 from expenses_feishu_legacy_reader_contexts where submission_id=?').get(submission.id)
      if (already) continue
      let instance: Record<string, unknown>
      try { instance = await host.getApprovalInstance(old, submission.instance_code) }
      catch { throw new HttpError(409, '原飞书应用历史实例只读核验失败，切换已停止') }
      const nativeUserId = typeof instance.user_id === 'string' ? instance.user_id : ''
      const nativeTenantKey = typeof instance.tenant_key === 'string' ? instance.tenant_key : ''
      if (text(instance.instance_code) !== submission.instance_code || !nativeUserId ||
          instance.approval_code !== old.approvalCode || (nativeTenantKey && old.tenantKey && nativeTenantKey !== old.tenantKey)) {
        throw new HttpError(409, '原飞书应用的历史实例只读核验不一致，切换已停止')
      }
      const base = { submissionId: submission.id, connectionId, oldAppId: old.appId,
        observedInstanceCode: submission.instance_code, observedApplicantUserId: nativeUserId,
        observedApprovalCode: old.approvalCode, observedAt: host.timestamp() }
      const fourEmpty = submission.app_id === '' && submission.tenant_key === '' &&
        submission.approval_code === '' && submission.feishu_user_id === ''
      if (fourEmpty) {
        const binding = host.db.prepare('select feishu_user_id,updated_at from expenses_feishu_identity_links where connection_id=? and auth_user_id=?')
          .get(connectionId, submission.owner_auth_user_id) as { feishu_user_id: string; updated_at: string } | undefined
        const claimants = host.db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id=? and feishu_user_id=?')
          .all(connectionId, nativeUserId) as Array<{ auth_user_id: string }>
        const instances = host.db.prepare('select id,owner_auth_user_id from expenses_feishu_submissions where connection_id=? and instance_code=?')
          .all(connectionId, submission.instance_code) as Array<{ id: string; owner_auth_user_id: string }>
        const openId = typeof instance.open_id === 'string' ? instance.open_id : ''
        if (!binding?.feishu_user_id || !binding.updated_at || binding.feishu_user_id !== nativeUserId ||
            (openId && openId === binding.feishu_user_id) || claimants.length !== 1 ||
            claimants[0]?.auth_user_id !== submission.owner_auth_user_id || instances.length !== 1 ||
            instances[0]?.id !== submission.id || instances[0]?.owner_auth_user_id !== submission.owner_auth_user_id) {
          throw new HttpError(409, '原飞书实例的本人绑定归属无法唯一核实，切换已停止')
        }
        const tenantProvenance = old.tenantKey ? 'old-connection' : nativeTenantKey ? 'old-app-instance' : 'old-app-credential-scope'
        legacyReaderProofs.push({ ...base, provenance: 'old-app-get-instance-and-owner-binding',
          sourceOwnerAuthUserId: submission.owner_auth_user_id,
          originalSubmissionSha256: sha256(JSON.stringify(submission)), oldConnectionRevision: old.revision,
          oldConnectionSha256: sha256(JSON.stringify(oldConnectionRow)),
          originalSnapshot: { appId: '', tenantKey: '', approvalCode: '', feishuUserId: '' },
          bindingFeishuUserId: binding.feishu_user_id, bindingUserIdSha256: sha256(binding.feishu_user_id),
          bindingUpdatedAt: binding.updated_at, ...(openId ? { observedOpenIdSha256: sha256(openId) } : {}),
          observedTenantKey: nativeTenantKey, readerTenantKey: old.tenantKey || nativeTenantKey,
          tenantProvenance,
        })
      } else {
        if (!submission.feishu_user_id || nativeUserId !== submission.feishu_user_id) {
          throw new HttpError(409, '原飞书实例申请人与历史记录不一致，切换已停止')
        }
        legacyReaderProofs.push({ ...base, provenance: 'old-app-get-instance' })
      }
    }
    const storedWorkflow = systemMigration ? host.db.prepare(`select approval_name,approval_code,approval_definition_id,
      fields_json,category_options_json from expenses_feishu_connections where id=?`).get(connectionId) as {
        approval_name: string; approval_code: string; approval_definition_id: string;
        fields_json: string; category_options_json: string
      } : null
    let result: { changed: boolean; revision: number }
    try {
      result = promoteCredential(host.db, host.codec, {
        connectionId, expectedRevision: old.revision, appId: candidate.appId, tenantKey: candidate.tenantKey ?? '',
        tenantName, appSecret: candidate.appSecret, archivedAt: host.timestamp(), legacyReaderProofs,
        audit: 'kind' in actor ? { actorAuthUserId: 'system:feishu-canonical-migration', actorDisplayName: '系统迁移', operationId: actor.operationId, origin: 'system-migration' } : { actorAuthUserId: actor.authUserId, actorDisplayName: actor.displayName, operationId: `admin-${old.revision + 1}`, origin: 'platform-admin' },
        nextWorkflow: {
          approvalName: storedWorkflow?.approval_name ?? text(candidate.approvalName), approvalCode: storedWorkflow?.approval_code ?? candidate.approvalCode,
          approvalDefinitionId: storedWorkflow?.approval_definition_id ?? text(candidate.approvalDefinitionId), oauthRedirectUrl: candidate.oauthRedirectUrl,
          encryptedVerificationToken: candidate.verificationToken ? host.encrypt(candidate.verificationToken) : '',
          fieldsJson: storedWorkflow?.fields_json ?? JSON.stringify(candidate.fields), categoryOptionsJson: storedWorkflow?.category_options_json ?? JSON.stringify(candidate.categoryOptions),
        },
      })
    } catch (error) {
      throw new HttpError(409, error instanceof Error ? error.message : '飞书正式切换未完成')
    }
    return { connection: host.publicConnection(host.connection(connectionId)), archivedLegacyReaders: legacyReaderProofs.length, changed: result.changed, revision: result.revision }
  }

/** Read-only internal preflight. It never returns ciphertext, identity links or receipt data. */
export function planCanonicalPromotion(db: DatabaseSync, connectionIdInput: unknown) {
  const connectionId = stableConnectionId(connectionIdInput)
  const current = db.prepare(`select id,name,approval_name,app_id,tenant_key,approval_code,approval_definition_id,oauth_redirect_url,submit_mode,fields_json,category_options_json,revision,enabled from expenses_feishu_connections where id=?`)
    .get(connectionId) as { id: string; name: string; approval_name: string; app_id: string; tenant_key: string; approval_code: string; approval_definition_id: string; oauth_redirect_url: string; submit_mode: string; fields_json: string; category_options_json: string; revision: number; enabled: number } | undefined
  if (!current) throw new HttpError(404, '飞书连接不存在')
  const pendingSubmissionCount = (db.prepare(`select count(*) as n from expenses_feishu_submissions
    where connection_id=? and status in ('pending','preparing','processing','unknown')`).get(connectionId) as { n: number }).n
  const pendingRevisionCount = (db.prepare(`select count(*) as n from expenses_feishu_revisions
    where connection_id=? and status in ('copying','processing','unknown')`).get(connectionId) as { n: number }).n
  const legacyReaderProbeCount = (db.prepare(`select count(*) as n from expenses_feishu_submissions s
    left join expenses_feishu_legacy_reader_contexts r on r.submission_id=s.id
    where s.connection_id=? and s.status='submitted' and s.instance_code<>''
      and (s.app_id='' or s.tenant_key='' or s.approval_code='' or s.feishu_user_id='') and r.submission_id is null`).get(connectionId) as { n: number }).n
  const canonical = Boolean(db.prepare('select 1 from expenses_feishu_canonical_metadata where connection_id=?').get(connectionId))
  const workflowHash = createHash('sha256').update(JSON.stringify([current.name, current.approval_name, current.approval_code,
    current.approval_definition_id, current.submit_mode, current.fields_json, current.category_options_json])).digest('hex')
  return {
    connectionId, workflowHash, current: { appId: current.app_id, tenantKey: current.tenant_key,
      approvalCode: current.approval_code, revision: current.revision, enabled: Boolean(current.enabled), canonical },
    pendingSubmissionCount, pendingRevisionCount, legacyReaderProbeCount,
    blocked: !current.enabled || pendingSubmissionCount > 0 || pendingRevisionCount > 0,
    evidenceRequired: ['candidate-approval-definition-read', 'candidate-instance-read',
      ...(legacyReaderProbeCount ? ['old-app-instance-read-per-legacy-submission'] : [])],
  }
}

export async function promoteCanonicalCredentials(connectionIdInput: unknown, value: unknown, host: { connection(id: string): FeishuConnection; promote(value: unknown, authority: SystemPromotionAuthority): Promise<unknown> }) {
    const connectionId = stableConnectionId(connectionIdInput)
    if (!object(value) || !object(value.canonical) ||
        Object.keys(value).some((key) => !['operationId', 'expectedRevision', 'tenantName', 'canonicalProbeInstanceCode', 'canonicalProbeUserId', 'canonical'].includes(key)) ||
        Object.keys(value.canonical).some((key) => !['appId', 'appSecret', 'verificationToken', 'tenantKey', 'oauthRedirectUrl'].includes(key))) {
      throw new HttpError(400, '系统迁移只接受飞书凭据与只读核验证据')
    }
    const canonical = value.canonical
    if (!text(canonical.appId) || !text(canonical.appSecret) || !text(canonical.tenantKey) ||
        typeof canonical.verificationToken !== 'string' || !text(canonical.verificationToken) ||
        (canonical.oauthRedirectUrl !== undefined && !text(canonical.oauthRedirectUrl))) {
      throw new HttpError(400, '目标飞书凭据不完整')
    }
    const old = host.connection(connectionId)
    const connection: FeishuConnectionInput = {
      id: old.id, name: old.name, approvalName: old.approvalName,
      appId: text(canonical.appId), appSecret: text(canonical.appSecret),
      verificationToken: canonical.verificationToken, tenantKey: text(canonical.tenantKey),
      approvalCode: old.approvalCode, approvalDefinitionId: old.approvalDefinitionId,
      oauthRedirectUrl: text(canonical.oauthRedirectUrl) || old.oauthRedirectUrl,
      enabled: old.enabled, submitMode: old.submitMode, fields: old.fields, categoryOptions: old.categoryOptions,
    }
    return host.promote({ ...value, connection },
      { kind: 'system-migration', operationId: text(value.operationId) })
  }
