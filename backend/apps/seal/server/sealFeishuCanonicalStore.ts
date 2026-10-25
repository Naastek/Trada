import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { HttpError } from './httpError.js'
import type { FeishuStore, QueuedFeishuEvent, VerifiedSealInboxItem } from './feishuStoreContracts.js'
import type { SealCredentialDao } from './sealFeishuCredentialDao.js'

type CanonicalOps = Pick<FeishuStore, 'canonicalEventTargets' | 'canonicalPromotionPlan' | 'promoteCanonical' |
  'queueVerifiedEvent' | 'verifiedInboxItem' | 'listPendingVerifiedInbox' | 'claimVerifiedInbox' |
  'dispatchVerifiedInbox' | 'markVerifiedInboxError'>

const nowIso = () => new Date().toISOString()

export function createSealCanonicalStore(db: DatabaseSync, credentialDao: SealCredentialDao, getStore: () => FeishuStore): CanonicalOps {
  db.exec(`create table if not exists seal_feishu_verified_event_inbox (
    idempotency_key text primary key, event_id text not null, connection_id text not null,
    app_id text not null, tenant_key text not null, approval_code text not null,
    instance_code text not null, config_revision text not null, payload_sha256 text not null,
    applicant_feishu_user_id text not null default '', event_status text not null default '',
    queue_event_id text not null default '', status text not null default 'pending_owner',
    attempts integer not null default 0, last_error text not null default '',
    received_at text not null, updated_at text not null
  )`)
  db.prepare("update seal_feishu_verified_event_inbox set status='retry',last_error='worker_restart',updated_at=? where status='processing'").run(nowIso())
  db.exec(`create table if not exists seal_feishu_promotion_receipts (
    connection_id text primary key, canonical_app_id text not null, tenant_key text not null,
    tenant_name text not null, tenant_verified_at text not null, applied_at text not null
  )`)

  type VerifiedInboxRow={idempotency_key:string;connection_id:string;app_id:string;tenant_key:string;approval_code:string;
    instance_code:string;applicant_feishu_user_id:string;event_status:string;status:VerifiedSealInboxItem['status'];attempts:number;queue_event_id:string}
  function verifiedInboxItem(idempotencyKey:string):VerifiedSealInboxItem|null {
    const row=db.prepare('select * from seal_feishu_verified_event_inbox where idempotency_key=?').get(idempotencyKey) as VerifiedInboxRow|undefined
    return row?{idempotencyKey:row.idempotency_key,connectionId:row.connection_id,appId:row.app_id,tenantKey:row.tenant_key,
      approvalCode:row.approval_code,instanceCode:row.instance_code,applicantFeishuUserId:row.applicant_feishu_user_id,
      eventStatus:row.event_status,status:row.status,attempts:row.attempts}:null
  }

  const ops: CanonicalOps = {
    canonicalEventTargets() {
      const configs = db.prepare('select id,name,updated_at,enabled from seal_feishu_connections order by id').all() as Array<{id:string;updated_at:string;enabled:number}>
      return configs.flatMap((row) => {
        const active = credentialDao.canonicalActive(row.id)
        if (!active || row.enabled !== 1) return []
        const mapping = db.prepare('select updated_at from seal_feishu_connection_mappings where connection_id=?').get(row.id) as {updated_at:string}|undefined
        const configRevision = createHash('sha256').update(JSON.stringify([row.id,active.versionId,active.appId,active.tenantKey,active.approvalCode,row.updated_at,mapping?.updated_at??''])).digest('hex')
        return [{ connectionId:row.id,appId:active.appId,tenantKey:active.tenantKey,approvalCode:active.approvalCode,mode:'receive' as const,configRevision }]
      })
    },
    canonicalPromotionPlan(connectionId) {
      const row = db.prepare('select app_id,tenant_key,approval_code from seal_feishu_connections where id=?').get(connectionId) as
        {app_id:string;tenant_key:string;approval_code:string}|undefined
      if (!row) throw new HttpError(404,'飞书连接不存在')
      const count = (table:string,column:string) => (db.prepare(`select count(*) as n from ${table} where ${column}=?`).get(connectionId) as {n:number}).n
      return { connectionId,legacyAppId:row.app_id,configuredTenantKey:row.tenant_key,approvalCode:row.approval_code,
        knownBatches:count('seal_feishu_approval_batches','connection_id'),knownEvents:count('seal_feishu_events','connection_id'),
        knownCases:count('seal_cases','feishu_connection_id'),alreadyVersioned:credentialDao.isVersioned(connectionId) }
    },
    promoteCanonical(input) {
      const plan = ops.canonicalPromotionPlan(input.connectionId)
      if (plan.legacyAppId !== input.expectedLegacyAppId || plan.approvalCode !== input.approvalCode)
        throw new HttpError(409,'旧连接或审批定义已变化')
      const proof=input.scopeProof
      const verifiedAt=Date.parse(proof?.verifiedAt??'')
      if (proof?.method!=='native-tenant-query' || proof.appId!==input.canonicalAppId ||
          proof.tenantKey!==input.verifiedScopeTenantKey || proof.tenantName!==input.verifiedTenantName ||
          !input.verifiedScopeTenantKey.trim() || !input.verifiedTenantName.trim() ||
          !Number.isFinite(verifiedAt) || verifiedAt>Date.now()+60_000 || Date.now()-verifiedAt>30*60_000)
        throw new HttpError(400,'缺少近期飞书原生租户查询的匹配证明')
      db.exec('begin immediate')
      try {
        credentialDao.archiveLegacy(input.connectionId,input.verifiedScopeTenantKey)
        const backfilledInstances = credentialDao.backfillKnownLegacy(input.connectionId)
        credentialDao.addCanonicalActive({connectionId:input.connectionId,appId:input.canonicalAppId,appSecret:input.canonicalAppSecret,
          verificationToken:input.canonicalVerificationToken,verifiedScopeTenantKey:input.verifiedScopeTenantKey,
          verifiedTenantName:input.verifiedTenantName,approvalCode:input.approvalCode,cutoverAtMs:input.cutoverAtMs})
        const prior=db.prepare('select * from seal_feishu_promotion_receipts where connection_id=?').get(input.connectionId) as
          {canonical_app_id:string;tenant_key:string;tenant_name:string}|undefined
        if (prior && (prior.canonical_app_id!==input.canonicalAppId || prior.tenant_key!==input.verifiedScopeTenantKey || prior.tenant_name!==input.verifiedTenantName))
          throw new HttpError(409,'既有飞书切换凭证与本次输入冲突')
        if (!prior) db.prepare('insert into seal_feishu_promotion_receipts values(?,?,?,?,?,?)').run(input.connectionId,input.canonicalAppId,
          input.verifiedScopeTenantKey,input.verifiedTenantName,proof.verifiedAt,nowIso())
        db.exec('commit')
        return {connectionId:input.connectionId,canonicalAppId:input.canonicalAppId,backfilledInstances}
      }catch(error){db.exec('rollback');throw error}
    },
    queueVerifiedEvent(input) {
      const target = ops.canonicalEventTargets().find(item=>item.connectionId===input.connectionId)
      if (!target || target.appId!==input.appId || target.tenantKey!==input.tenantKey ||
          target.approvalCode!==input.approvalCode || target.configRevision!==input.configRevision)
        throw new HttpError(409,'飞书目标配置已变化')
      const digest=createHash('sha256').update(JSON.stringify(input.event)).digest('hex')
      db.exec('begin immediate')
      try {
        const existing=db.prepare('select * from seal_feishu_verified_event_inbox where idempotency_key=?').get(input.idempotencyKey) as
          {event_id:string;connection_id:string;app_id:string;tenant_key:string;approval_code:string;instance_code:string;config_revision:string;payload_sha256:string;queue_event_id:string;status:string}|undefined
        if (existing && (existing.event_id!==input.eventId || existing.connection_id!==input.connectionId || existing.app_id!==input.appId ||
          existing.tenant_key!==input.tenantKey || existing.approval_code!==input.approvalCode || existing.instance_code!==input.instanceCode ||
          existing.config_revision!==input.configRevision || existing.payload_sha256!==digest)) throw new HttpError(409,'飞书事件幂等键冲突')
        if (existing?.status==='queued' || existing?.status==='blocked' || existing?.status==='processing') {
          db.exec('commit')
          return null
        }
        const applicant=input.event.user_id ?? input.event.open_id
        if (!existing) db.prepare(`insert into seal_feishu_verified_event_inbox(
          idempotency_key,event_id,connection_id,app_id,tenant_key,approval_code,instance_code,config_revision,
          payload_sha256,applicant_feishu_user_id,event_status,received_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
          input.idempotencyKey,input.eventId,input.connectionId,input.appId,input.tenantKey,input.approvalCode,
          input.instanceCode,input.configRevision,digest,typeof applicant==='string'?applicant.trim():'',
          typeof input.event.status==='string'?input.event.status.trim():'',nowIso(),nowIso())
        let queued:QueuedFeishuEvent|null=null
        if (credentialDao.owner({connectionId:input.connectionId,tenantKey:input.tenantKey,approvalCode:input.approvalCode,instanceCode:input.instanceCode}))
          queued=ops.dispatchVerifiedInbox(input.idempotencyKey)
        db.exec('commit')
        return queued
      }catch(error){db.exec('rollback');throw error}
    },
    verifiedInboxItem,
    listPendingVerifiedInbox() {
      const retryBefore=new Date(Date.now()-60_000).toISOString()
      const rows=db.prepare(`select idempotency_key from seal_feishu_verified_event_inbox
        where (status='pending_owner' or (status='retry' and updated_at<=?)) and attempts<5
        order by received_at limit 20`).all(retryBefore) as Array<{idempotency_key:string}>
      return rows.map(row=>verifiedInboxItem(row.idempotency_key)!).filter(Boolean)
    },
    claimVerifiedInbox(idempotencyKey) {
      return db.prepare(`update seal_feishu_verified_event_inbox set status='processing',attempts=attempts+1,updated_at=?
        where idempotency_key=? and status in ('pending_owner','retry') and attempts<5`).run(nowIso(),idempotencyKey).changes===1
    },
    dispatchVerifiedInbox(idempotencyKey) {
      const nested=db.isTransaction
      if (!nested) db.exec('begin immediate')
      try {
        const row=db.prepare('select * from seal_feishu_verified_event_inbox where idempotency_key=?').get(idempotencyKey) as VerifiedInboxRow|undefined
        if (!row) throw new HttpError(404,'飞书收件不存在')
        if (row.status==='queued' || row.status==='blocked') {
          if (!nested) db.exec('commit')
          return null
        }
        const owner=credentialDao.owner({connectionId:row.connection_id,tenantKey:row.tenant_key,
          approvalCode:row.approval_code,instanceCode:row.instance_code})
        if (!owner || owner.connectionId!==row.connection_id) throw new HttpError(409,'飞书实例归属尚未验证')
        if (owner.ownerAppId!==row.app_id) {
          db.prepare("update seal_feishu_verified_event_inbox set status='blocked',last_error='instance_owned_by_legacy_app',updated_at=? where idempotency_key=?")
            .run(nowIso(),idempotencyKey)
          if (!nested) db.exec('commit')
          return null
        }
        const existingEvent=db.prepare('select id,status from seal_feishu_events where connection_id=? and instance_code=?')
          .get(row.connection_id,row.instance_code) as {id:string;status:string}|undefined
        if (existingEvent) {
          const blocked=existingEvent.status==='failed' || existingEvent.status==='terminal'
          db.prepare('update seal_feishu_verified_event_inbox set queue_event_id=?,status=?,last_error=?,updated_at=? where idempotency_key=?')
            .run(existingEvent.id,blocked?'blocked':'queued',blocked?'existing_event_requires_explicit_retry':'',nowIso(),idempotencyKey)
          if (!nested) db.exec('commit')
          return null
        }
        const queued=getStore().queueEvent({connectionId:row.connection_id,approvalCode:row.approval_code,
          instanceCode:row.instance_code,applicantFeishuUserId:row.applicant_feishu_user_id})
        db.prepare("update seal_feishu_verified_event_inbox set queue_event_id=?,status='queued',last_error='',updated_at=? where idempotency_key=?")
          .run(queued.id,nowIso(),idempotencyKey)
        if (!nested) db.exec('commit')
        return queued
      }catch(error){if(!nested)db.exec('rollback');throw error}
    },
    markVerifiedInboxError(idempotencyKey,_error,terminal) {
      db.prepare(`update seal_feishu_verified_event_inbox set
        status=case when ?=1 or attempts>=5 then 'blocked' else 'retry' end,
        last_error=?,updated_at=? where idempotency_key=?`).run(Number(terminal),terminal?'owner_evidence_blocked':'owner_lookup_retry',nowIso(),idempotencyKey)
    },
  }
  return ops
}
