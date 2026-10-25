import { timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { resolveInstanceOwner, type CredentialCodec, type CredentialScope } from './feishuCredentialVersions.js'
import { text, object } from './feishuDefinitionModel.js'
import { HttpError } from './httpError.js'

interface ConnectionRow { app_id: string; tenant_key: string; encrypted_verification_token: string }
interface LegacyEventHost {
  db: DatabaseSync
  codec: CredentialCodec
  connectionRow(connectionId: string): ConnectionRow | undefined
  decrypt(value: string): string
  queueOwnedEvent(connectionId: string, instanceCode: string, feishuUserId: string, eventStatus: string): unknown
}
function stableConnectionId(value: unknown) { const id = text(value) || 'primary'; if (!/^[a-z][a-z0-9_-]{0,63}$/u.test(id)) throw new HttpError(400, '飞书连接 ID 必须以小写字母开头，且只能包含小写字母、数字、下划线或连字符'); return id }
function safeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }

export function verifyLegacyEvent(body: unknown, connectionIdInput: unknown, host: LegacyEventHost) {
    const connectionId = stableConnectionId(connectionIdInput)
    if (!object(body)) throw new HttpError(400, '飞书事件格式无效')
    if (text(body.encrypt)) throw new HttpError(400, 'Expenses 尚未启用飞书加密事件，请在开放平台保持 Encrypt Key 为空')
    const header = object(body.header) ? body.header : {}
    const token = text(header.token || body.token)
    if (!token) throw new HttpError(401, '飞书事件校验失败')
    if (text(body.challenge)) {
      const candidates = [host.connectionRow(connectionId), ...(host.db.prepare(`select connection_snapshot_json
        from expenses_feishu_credential_versions where connection_id=? order by version desc`).all(connectionId) as Array<{ connection_snapshot_json: string }>).map((row) => JSON.parse(row.connection_snapshot_json) as ConnectionRow)].filter((row): row is ConnectionRow => Boolean(row))
      const scopes = new Set(candidates.filter((row) => {
        if (text(header.app_id) && text(header.app_id) !== row.app_id) return false
        if (text(header.tenant_key) && text(header.tenant_key) !== row.tenant_key) return false
        try { return Boolean(row.encrypted_verification_token) && safeEqual(token, host.decrypt(row.encrypted_verification_token)) }
        catch { return false }
      }).map((row) => `${row.app_id}\0${row.tenant_key}`))
      if (scopes.size !== 1) throw new HttpError(401, '飞书事件校验失败')
      return body
    }
    if (text(header.event_type) !== 'approval_instance') throw new HttpError(400, '飞书事件类型不受支持')
    const event = object(body.event) ? body.event : body
    const instanceCode = text(event.instance_code)
    let scope: CredentialScope
    try { scope = resolveInstanceOwner(host.db, host.codec, connectionId, instanceCode) }
    catch { throw new HttpError(409, '飞书事件找不到唯一的原报销实例') }
    const canonical = host.db.prepare('select app_id from expenses_feishu_canonical_metadata where connection_id=?').get(connectionId) as { app_id: string } | undefined
    if (canonical?.app_id === scope.appId) throw new HttpError(409, '当前飞书应用事件须走统一验证入口')
    if (!scope.verificationToken || !safeEqual(token, scope.verificationToken) ||
        text(header.app_id) !== scope.appId || (scope.tenantKey && text(header.tenant_key) !== scope.tenantKey) ||
        text(event.approval_code) !== scope.approvalCode ||
        (text(event.user_id || event.open_id) && text(event.user_id || event.open_id) !== scope.feishuUserId)) {
      throw new HttpError(401, '飞书事件与原审批应用或申请人不匹配')
    }
    return body
  }

export function queueLegacyEvent(body: unknown, connectionIdInput: unknown, host: LegacyEventHost) {
    const connectionId = stableConnectionId(connectionIdInput)
    const payload = verifyLegacyEvent(body, connectionId, host)
    const event = object(payload.event) ? payload.event : payload
    const approvalCode = text(event.approval_code)
    const instanceCode = text(event.instance_code)
    const scope = resolveInstanceOwner(host.db, host.codec, connectionId, instanceCode)
    if (approvalCode !== scope.approvalCode) return null
    // The current binding is only a read candidate. A callback cannot prove its status;
    // the normal poll must read the exact instance, approval and explicit user_id.
    if (scope.source === 'legacy-pre-cutover-current-reader' && scope.readerOnly) return null
    return host.queueOwnedEvent(connectionId, instanceCode, scope.feishuUserId!, text(event.status))
  }
