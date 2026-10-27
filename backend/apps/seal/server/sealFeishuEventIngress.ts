import { createHash, timingSafeEqual } from 'node:crypto'
import { HttpError } from './httpError.js'
import type { FeishuApiClient, FeishuApprovalInstance, FeishuConnectionConfig } from './feishuIntegrationTypes.js'
import type { FeishuStore, QueuedFeishuEvent, VerifiedSealEvent } from './feishuStoreContracts.js'
import type { ProviderCredential } from './sealFeishuCredentialDao.js'

const textValue=(value:unknown)=>typeof value==='string'?value.trim():''
function safeEqual(left:string,right:string) {
  const a=Buffer.from(left)
  const b=Buffer.from(right)
  return a.length===b.length && timingSafeEqual(a,b)
}
const withProvider=(base:FeishuConnectionConfig,credential:ProviderCredential):FeishuConnectionConfig=>({...base,
  appId:credential.appId,appSecret:credential.appSecret,verificationToken:credential.verificationToken,
  tenantKey:credential.tenantKey,approvalCode:credential.approvalCode})

export function verifyLegacyEvent(connection:FeishuConnectionConfig,body:unknown) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, '飞书事件格式无效')
  const payload=body as Record<string,unknown>
  const header=payload.header && typeof payload.header==='object' && !Array.isArray(payload.header) ? payload.header as Record<string,unknown> : {}
  const token=typeof header.token==='string'?header.token:typeof payload.token==='string'?payload.token:''
  if (!safeEqual(token,connection.verificationToken)) throw new HttpError(401,'飞书事件校验失败')
  const event=payload.event && typeof payload.event==='object' && !Array.isArray(payload.event) ? payload.event as Record<string,unknown> : payload
  const appId=textValue(header.app_id||event.app_id)
  const tenantKey=textValue(header.tenant_key||event.tenant_key)
  if (appId && appId!==connection.appId) throw new HttpError(401,'飞书事件应用不匹配')
  if (tenantKey && connection.tenantKey && tenantKey!==connection.tenantKey) throw new HttpError(401,'飞书事件租户不匹配')
  return payload
}

export function queueLegacyEvent(store:FeishuStore,connection:FeishuConnectionConfig,body:unknown) {
  const payload=verifyLegacyEvent(connection,body)
  const event=payload.event && typeof payload.event==='object' && !Array.isArray(payload.event) ? payload.event as Record<string,unknown> : payload
  const status=textValue(event.status).toUpperCase()
  const approvalCode=textValue(event.approval_code)
  const instanceCode=textValue(event.instance_code)
  if (status!=='APPROVED' || approvalCode!==connection.approvalCode || !instanceCode) return null
  const legacy=store.legacyWebhookCredential(connection.id)
  const owner=legacy?store.instanceOwner({connectionId:connection.id,tenantKey:legacy.tenantKey,approvalCode,instanceCode}):null
  if (owner && owner.ownerAppId!==legacy?.appId) {
    if (store.hasVerifiedReceipt({connectionId:connection.id,tenantKey:legacy!.tenantKey,approvalCode,instanceCode},owner.ownerAppId)) return null
    throw new HttpError(409,'旧飞书事件不属于原应用实例')
  }
  return store.queueEvent({connectionId:connection.id,approvalCode,instanceCode,applicantFeishuUserId:textValue(event.user_id)})
}

export function queueVerifiedEvent(store:FeishuStore,input:VerifiedSealEvent) {
  const target=store.canonicalEventTargets().find(item=>item.connectionId===input.connectionId)
  if (!target || input.schemaVersion!==1 || input.business!=='seal' || input.eventType!=='approval_instance' ||
      !['1.0','2.0'].includes(input.eventVersion) || target.appId!==input.appId || target.tenantKey!==input.tenantKey ||
      target.approvalCode!==input.approvalCode || target.configRevision!==input.configRevision || !input.orgAlias ||
      !input.instanceCode || !input.eventId || !input.idempotencyKey || !input.event ||
      typeof input.event!=='object' || Array.isArray(input.event))
    throw new HttpError(409,'已验证飞书事件与目标配置不匹配')
  const expectedKey=createHash('sha256').update(`${input.orgAlias}\0${input.appId}\0${input.eventId}`).digest('hex')
  if (!safeEqual(expectedKey,input.idempotencyKey)) throw new HttpError(401,'飞书事件幂等标识不匹配')
  if (textValue(input.event.approval_code)!==input.approvalCode || textValue(input.event.instance_code)!==input.instanceCode)
    throw new HttpError(409,'飞书事件实例或审批定义不匹配')
  if (textValue(input.event.app_id) && textValue(input.event.app_id)!==input.appId) throw new HttpError(409,'飞书事件应用不匹配')
  if (textValue(input.event.tenant_key) && textValue(input.event.tenant_key)!==input.tenantKey) throw new HttpError(409,'飞书事件租户不匹配')
  if (!['PENDING','APPROVED','REJECTED','CANCELED','DELETED'].includes(textValue(input.event.status).toUpperCase()))
    throw new HttpError(409,'飞书审批状态无效')
  const queued=store.queueVerifiedEvent(input)
  return {queued,durable:true as const,eventId:input.eventId,idempotencyKey:input.idempotencyKey,configRevision:input.configRevision}
}

type WorkerContext={store:FeishuStore;api:FeishuApiClient;connection(id:string):FeishuConnectionConfig;
  processQueuedEvent(event:QueuedFeishuEvent):Promise<unknown>}

function nativeInstanceEvidence(native:FeishuApprovalInstance) {
  const raw=native.start_time
  const milliseconds=typeof raw==='number'?raw:typeof raw==='string' && /^\d+$/.test(raw)?Number(raw):NaN
  const createdAtMs=Number.isSafeInteger(milliseconds) && milliseconds>=1_000_000_000_000?milliseconds:null
  return {instanceCode:textValue(native.instance_code),approvalCode:textValue(native.approval_code),
    createdAtMs,applicantUserId:textValue(native.user_id)}
}
async function claimUnknown(ctx:WorkerContext, source:{connectionId:string;tenantKey:string;approvalCode:string;instanceCode:string;verifiedEventAppId:string}) {
  return ctx.store.claimUnknownEvent(source,async(credential,code)=>{
    const native=await ctx.api.getApprovalInstance(withProvider(ctx.connection(source.connectionId),credential),code)
    return nativeInstanceEvidence(native)
  })
}

export async function processPendingVerifiedEvent(ctx:WorkerContext,idempotencyKey:string) {
  if (!ctx.store.claimVerifiedInbox(idempotencyKey)) return null
  const item=ctx.store.verifiedInboxItem(idempotencyKey)
  if (!item) return null
  let queued:QueuedFeishuEvent|null
  try {
    const source={connectionId:item.connectionId,tenantKey:item.tenantKey,approvalCode:item.approvalCode,instanceCode:item.instanceCode}
    if (!ctx.store.instanceOwner(source)) await claimUnknown(ctx,{...source,verifiedEventAppId:item.appId})
    queued=ctx.store.dispatchVerifiedInbox(idempotencyKey)
  }catch(error){
    const message=error instanceof Error?error.message:''
    ctx.store.markVerifiedInboxError(idempotencyKey,error,message.includes('blocked')||message.includes('conflict'))
    throw error
  }
  return queued?ctx.processQueuedEvent(queued):null
}

export async function claimLegacyEventOwner(ctx:WorkerContext,event:QueuedFeishuEvent) {
  const active=ctx.store.credentialForNew(event.connectionId,'definition')
  if (active && ctx.store.instanceOwner({connectionId:event.connectionId,tenantKey:active.tenantKey,approvalCode:event.approvalCode,instanceCode:event.instanceCode})) return
  const legacy=ctx.store.legacyWebhookCredential(event.connectionId)
  if (!legacy) return
  const source={connectionId:event.connectionId,tenantKey:legacy.tenantKey,approvalCode:event.approvalCode,instanceCode:event.instanceCode}
  const owner=ctx.store.instanceOwner(source)
  if (owner) return
  await claimUnknown(ctx,{...source,verifiedEventAppId:legacy.appId})
}
