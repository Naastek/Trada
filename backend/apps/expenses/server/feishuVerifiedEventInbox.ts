import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { resolveActiveCredential, resolveInstanceOwner, type CredentialCodec, type CredentialScope } from './feishuCredentialVersions.js'
import { text, object } from './feishuDefinitionModel.js'
import { HttpError } from './httpError.js'

interface EventRow { id: string; connection_id: string; instance_code: string; applicant_feishu_user_id: string; event_status: string; status: string; attempts: number; error_message: string; created_at: string; updated_at: string }
interface ConnectionRow { id: string; app_id: string; tenant_key: string; enabled: number; revision: number; updated_at: string; fields_json: string; category_options_json: string }
function stableConnectionId(value: unknown) { const id = text(value); if (!id || !/^[a-z][a-z0-9_-]{0,63}$/u.test(id)) throw new HttpError(400, '飞书连接 ID 必须以小写字母开头，且只能包含小写字母、数字、下划线或连字符'); return id }
function safeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }

export function canonicalEventTargets(db: DatabaseSync, codec: CredentialCodec) {
    const targets = (db.prepare(`select c.* from expenses_feishu_connections c
      join expenses_feishu_canonical_metadata m on m.connection_id=c.id and m.app_id=c.app_id and m.tenant_key=c.tenant_key
      where c.enabled=1 order by c.id`).all() as unknown as ConnectionRow[]).map((row) => {
      const active = resolveActiveCredential(db, codec, row.id)
      const configRevision = createHash('sha256').update(JSON.stringify([
        row.id, active.appId, active.tenantKey, active.approvalCode, row.revision,
        row.updated_at, row.fields_json, row.category_options_json,
      ])).digest('hex')
      return { connectionId: row.id, appId: active.appId, tenantKey: active.tenantKey,
        approvalCode: active.approvalCode, mode: 'receive' as const, configRevision }
    })
    return { schemaVersion: 1 as const, targets }
  }

export function queueVerifiedEvent(db: DatabaseSync, codec: CredentialCodec, value: unknown, routeConnectionId: string, timestamp: () => string) {
    if (!object(value) || !object(value.event) || value.schemaVersion !== 1 || value.business !== 'expenses' ||
        !['1.0', '2.0'].includes(text(value.eventVersion)) || value.eventType !== 'approval_instance') {
      throw new HttpError(409, '已验证飞书事件格式无效')
    }
    const connectionId = stableConnectionId(routeConnectionId)
    const appId = text(value.appId), tenantKey = text(value.tenantKey), approvalCode = text(value.approvalCode)
    const instanceCode = text(value.instanceCode), configRevision = text(value.configRevision)
    const eventId = text(value.eventId), orgAlias = text(value.orgAlias), idempotencyKey = text(value.idempotencyKey)
    if (text(value.connectionId) !== connectionId || !appId || !tenantKey || !approvalCode || !instanceCode ||
        !configRevision || !eventId || !orgAlias || !/^[a-f0-9]{64}$/u.test(idempotencyKey)) {
      throw new HttpError(409, '已验证飞书事件目标缺失或不匹配')
    }
    const target = canonicalEventTargets(db, codec).targets.find((item) => item.connectionId === connectionId)
    if (!target || target.appId !== appId || target.tenantKey !== tenantKey ||
        target.approvalCode !== approvalCode || target.configRevision !== configRevision) {
      throw new HttpError(409, '飞书目标配置已变化')
    }
    const expectedKey = createHash('sha256').update(`${orgAlias}\0${appId}\0${eventId}`).digest('hex')
    if (!safeEqual(expectedKey, idempotencyKey)) throw new HttpError(401, '飞书事件幂等标识不匹配')
    const event = value.event
    if (text(event.approval_code) !== approvalCode || text(event.instance_code) !== instanceCode ||
        (text(event.app_id) && text(event.app_id) !== appId) ||
        (text(event.tenant_key) && text(event.tenant_key) !== tenantKey)) {
      throw new HttpError(409, '飞书事件实例或审批定义不匹配')
    }
    let owner: CredentialScope
    try { owner = resolveInstanceOwner(db, codec, connectionId, instanceCode) }
    catch { throw new HttpError(409, '飞书事件没有唯一的 Expenses 原实例归属') }
    if (owner.appId !== appId || owner.tenantKey !== tenantKey || owner.approvalCode !== approvalCode ||
        (text(event.user_id || event.open_id) && text(event.user_id || event.open_id) !== owner.feishuUserId)) {
      throw new HttpError(409, '飞书事件与原审批应用或申请人不匹配')
    }
    const payloadSha256 = createHash('sha256').update(JSON.stringify(event)).digest('hex')
    db.exec('begin immediate')
    try {
      const existing = db.prepare('select * from expenses_feishu_verified_event_inbox where idempotency_key=?').get(idempotencyKey) as {
        event_id: string; org_alias: string; connection_id: string; app_id: string; tenant_key: string;
        approval_code: string; instance_code: string; config_revision: string; payload_sha256: string; queue_event_id: string
      } | undefined
      if (existing && (existing.event_id !== eventId || existing.org_alias !== orgAlias || existing.connection_id !== connectionId ||
          existing.app_id !== appId || existing.tenant_key !== tenantKey || existing.approval_code !== approvalCode ||
          existing.instance_code !== instanceCode || existing.config_revision !== configRevision || existing.payload_sha256 !== payloadSha256)) {
        throw new HttpError(409, '飞书事件幂等键冲突')
      }
      let queued: EventRow
      if (existing) {
        queued = db.prepare('select * from expenses_feishu_events_v2 where id=?').get(existing.queue_event_id) as unknown as EventRow
        if (!queued) throw new HttpError(409, '飞书事件持久化回执缺失')
      } else {
        queued = queueOwnedEvent(db, connectionId, instanceCode, owner.feishuUserId!, text(event.status), timestamp)
        db.prepare(`insert into expenses_feishu_verified_event_inbox
          (idempotency_key,event_id,org_alias,connection_id,app_id,tenant_key,approval_code,instance_code,
            config_revision,payload_sha256,queue_event_id,received_at) values(?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            idempotencyKey, eventId, orgAlias, connectionId, appId, tenantKey, approvalCode, instanceCode,
            configRevision, payloadSha256, queued.id, timestamp(),
          )
      }
      db.exec('commit')
      return { queued, durable: true as const, eventId, idempotencyKey, configRevision }
    } catch (error) { db.exec('rollback'); throw error }
  }

export function queueOwnedEvent(db: DatabaseSync, connectionId: string, instanceCode: string, feishuUserId: string, eventStatus: string, clock: () => string, allowLegacyRetry = false): EventRow {
    const timestamp = clock()
    db.prepare(`insert into expenses_feishu_events_v2(id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
      values(?,?,?,?,?, 'pending',0,'',?,?) on conflict(connection_id,instance_code) do update set
      applicant_feishu_user_id=excluded.applicant_feishu_user_id,
      event_status=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED')
        then expenses_feishu_events_v2.event_status else excluded.event_status end,
      status='pending', attempts=case when expenses_feishu_events_v2.status='complete' then 0 else expenses_feishu_events_v2.attempts end,
      error_message='', updated_at=excluded.updated_at
      where expenses_feishu_events_v2.status='pending' or
        (expenses_feishu_events_v2.status='complete' and upper(expenses_feishu_events_v2.event_status) not in ('APPROVED','REJECTED','CANCELED','DELETED')) or
        (?=1 and expenses_feishu_events_v2.status='failed' and expenses_feishu_events_v2.attempts<5
          and not exists(select 1 from expenses_feishu_verified_event_inbox i where i.queue_event_id=expenses_feishu_events_v2.id))`
    ).run(randomUUID(), connectionId, instanceCode, feishuUserId, eventStatus, timestamp, timestamp, allowLegacyRetry ? 1 : 0)
    return db.prepare('select * from expenses_feishu_events_v2 where connection_id=? and instance_code=?')
      .get(connectionId, instanceCode) as unknown as EventRow
  }
