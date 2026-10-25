import type { DatabaseSync } from 'node:sqlite'
import { resolveRevisionOwner, resolveSubmittedReaderOwner, type CredentialCodec, type CredentialScope } from './feishuCredentialVersions.js'
import { HttpError } from './httpError.js'
import type { FeishuConnection, FeishuFieldMapping } from './feishuIntegration.js'

interface HistoricalSubmission { id: string; owner_auth_user_id: string }
interface HistoricalRevision { id: string; owner_auth_user_id: string }
interface HistoricalReaderHost {
  db: DatabaseSync
  codec: CredentialCodec
  decrypt(value: string): string
  connection(id: string): FeishuConnection | null
}

export function connectionForScope(scope: CredentialScope, host: HistoricalReaderHost, requireOriginalWorkflow = false): FeishuConnection {
    if (requireOriginalWorkflow && !scope.originalConnection) throw new HttpError(409, '原审批配置快照缺失，退回修订保持锁定')
    const current = host.connection(scope.connectionId)
    if (!current) throw new HttpError(409, '原飞书连接已缺失')
    const old = scope.originalConnection
    return {
      ...current, appId: scope.appId, appSecret: scope.appSecret, tenantKey: scope.tenantKey,
      approvalCode: scope.approvalCode,
      ...(old ? {
        approvalName: String(old.approval_name ?? ''), approvalDefinitionId: String(old.approval_definition_id ?? ''),
        oauthRedirectUrl: String(old.oauth_redirect_url ?? ''),
        verificationToken: old.encrypted_verification_token ? host.decrypt(String(old.encrypted_verification_token)) : '',
        fields: JSON.parse(String(old.fields_json)) as FeishuFieldMapping,
        categoryOptions: JSON.parse(String(old.category_options_json)) as Record<string, string>,
        revision: Number(old.revision), updatedAt: String(old.updated_at),
      } : {}),
    }
  }
export function submittedReader(submission: HistoricalSubmission, host: HistoricalReaderHost, requireOriginalWorkflow = false) {
    try {
      const scope = resolveSubmittedReaderOwner(host.db, host.codec, submission.id, submission.owner_auth_user_id)
      return { scope, connection: connectionForScope(scope, host, requireOriginalWorkflow) }
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(409, '原飞书审批读取范围无法确认，历史记录保持原样')
    }
  }
export function revisionReader(revision: HistoricalRevision, host: HistoricalReaderHost, requireOriginalWorkflow = false) {
    try {
      const scope = resolveRevisionOwner(host.db, host.codec, revision.id, revision.owner_auth_user_id)
      if (scope.readerOnly) throw new HttpError(409, '该历史审批仅可读取，不能凭补录的读取证明重提')
      return { scope, connection: connectionForScope(scope, host, requireOriginalWorkflow) }
    } catch (error) {
      if (error instanceof HttpError) throw error
      throw new HttpError(409, '原飞书审批读取范围无法确认，修订保持锁定')
    }
  }
