import { createHmac, timingSafeEqual } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import type { ExpensesActor } from './auth.js'
import type { FeishuConnection, FeishuIdentityLink } from './feishuIntegration.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repositoryTypes.js'

export function listFeishuTargets(connections: FeishuConnection[], actorAuthUserId: string, identity: (authUserId: string, connectionId: string) => FeishuIdentityLink | null, selfBindAllowed: (authUserId: string, connectionId: string) => boolean, defaultConnection: { connectionId: string; resolution: string }, availability?: (authUserId: string, connectionId: string) => { verifyOwnIdentityAllowed?: boolean; identityReason?: string }) {
  const targets = connections.filter((connection) => connection.enabled).map((connection) => {
    const binding = identity(actorAuthUserId, connection.id)
    return {
      connectionId: connection.id, connectionName: connection.name,
      approvalName: connection.approvalName, approvalCode: connection.approvalCode,
      approvalDefinitionId: connection.approvalDefinitionId,
      connectionRevision: connection.revision, tenantKey: connection.tenantKey,
      enabled: true, bound: Boolean(binding), selfBindAllowed: selfBindAllowed(actorAuthUserId, connection.id),
      ...availability?.(actorAuthUserId, connection.id),
      ...(binding ? { feishuUserName: binding.feishuUserName } : {}),
    }
  })
  return { targets, defaultConnectionId: defaultConnection.connectionId, defaultConnectionResolution: defaultConnection.resolution }
}

export function defaultBatchTarget(connection: FeishuConnection | null, authUserId: string, identity: (authUserId: string, connectionId: string) => FeishuIdentityLink | null, connections?: FeishuConnection[]) {
  if (connection?.enabled && identity(authUserId, connection.id)) {
    return { connectionId: connection.id, approvalCode: connection.approvalCode }
  }
  const enabled = (connections ?? []).filter((candidate) => candidate.enabled)
  if (enabled.length === 1) {
    return { connectionId: enabled[0]!.id, approvalCode: enabled[0]!.approvalCode }
  }
  return undefined
}

export function systemDefaultFeishuConnection(db: DatabaseSync) {
  const hasSettings = db.prepare("select 1 from sqlite_master where type='table' and name='expenses_settings'").get()
  return hasSettings ? db.prepare('select value_json from expenses_settings where key=?').get('feishu_default_connection') as { value_json: string } | undefined : undefined
}

export function resolveDefaultFeishuConnection(db: DatabaseSync, authUserId: string, connections: FeishuConnection[], identity: (authUserId: string, connectionId: string) => FeishuIdentityLink | null, timestamp: () => string) {
  const saved = db.prepare('select connection_id from expenses_feishu_user_defaults where auth_user_id=?').get(authUserId) as { connection_id: string } | undefined
  if (saved) {
    const connection = connections.find((candidate) => candidate.id === saved.connection_id)
    if (connection?.enabled && identity(authUserId, connection.id)) return { connectionId: connection.id, resolution: 'saved' as const }
  }
  const eligible = connections.filter((connection) => connection.enabled && identity(authUserId, connection.id))
  // An invalid personal choice is never replaced by an implicit fallback.
  if (saved) return { connectionId: '', resolution: 'selection_required' as const }
  const systemDefault = systemDefaultFeishuConnection(db)
  let preferredId: unknown
  if (systemDefault) {
    try { preferredId = JSON.parse(systemDefault.value_json) } catch { /* Invalid policy must not choose another organization. */ }
  }
  const preferred = systemDefault ? eligible.find((connection) => connection.id === preferredId) : undefined
  if (systemDefault && !preferred) return { connectionId: '', resolution: eligible.length ? 'selection_required' as const : 'unavailable' as const }
  if (!preferred && eligible.length !== 1) return { connectionId: '', resolution: eligible.length ? 'selection_required' as const : 'unavailable' as const }
  const connectionId = (preferred ?? eligible[0]!).id
  db.prepare(`insert into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)
    on conflict(auth_user_id) do update set connection_id=excluded.connection_id,updated_at=excluded.updated_at`).run(authUserId, connectionId, timestamp())
  return { connectionId, resolution: 'auto_assigned' as const }
}

export function selectBatchTarget(repository: Repository, batchId: string, connection: FeishuConnection, expectedUpdatedAt: unknown, actor: ExpensesActor, binding: FeishuIdentityLink | null, canSelectUnbound: boolean) {
  if (!connection.enabled) throw new HttpError(409, '所选飞书审批流程已停用')
  if (!binding && !canSelectUnbound) throw new HttpError(409, '当前用户无法使用所选飞书审批流程')
  return repository.setBatchFeishuTarget(batchId, { connectionId: connection.id, approvalCode: connection.approvalCode }, typeof expectedUpdatedAt === 'string' ? expectedUpdatedAt.trim() : '', actor)
}

export function parseExpensesOauthState(state: unknown, actor: ExpensesActor, appSecretFor: (connectionId: string) => string) {
  const [payload, signature] = (typeof state === 'string' ? state : '').split('.')
  let decoded: unknown
  try { decoded = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as unknown } catch { throw new HttpError(401, '飞书绑定状态无效') }
  if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) throw new HttpError(401, '飞书绑定状态无效')
  const parsed = decoded as { authUserId?: unknown; connectionId?: unknown; popup?: unknown; exp?: unknown }
  const connectionId = parsed.connectionId
  if (typeof connectionId !== 'string' || !/^[a-z][a-z0-9_-]{0,63}$/u.test(connectionId)) throw new HttpError(401, '飞书绑定状态无效')
  const expected = createHmac('sha256', appSecretFor(connectionId)).update(payload ?? '').digest('base64url')
  const provided = Buffer.from(signature ?? '')
  const signed = Buffer.from(expected)
  if (!payload || !signature || provided.length !== signed.length || !timingSafeEqual(provided, signed)) throw new HttpError(401, '飞书绑定状态校验失败')
  if (parsed.authUserId !== actor.authUserId || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) throw new HttpError(401, '飞书绑定已过期或与当前用户不匹配')
  return { connectionId, popup: parsed.popup === true }
}
