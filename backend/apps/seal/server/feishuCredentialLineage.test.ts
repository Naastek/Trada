import { createHash, createHmac } from 'node:crypto'
import type { Server } from 'node:http'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from './feishuIntegration.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

const connectionId='guanghui'
const tenantKey='tenant-real'
const approvalCode='approval-A'
const internalToken='synthetic-internal-token-32-characters-minimum'
const admin:SealActor={authUserId:'admin',username:'admin',displayName:'管理员'}
const config:FeishuConnectionConfig={id:connectionId,name:'Seal 旧连接',appId:'legacy-app',appSecret:'legacy-secret',verificationToken:'legacy-token',
  tenantKey:'configured-tenant',approvalCode,oauthRedirectUrl:'https://seal.test/oauth/callback',enabled:true,
  fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{}}

let directory:string,path:string,repository:Repository,store:FeishuStore,db:DatabaseSync
let api:FeishuApiClient,importer:FeishuApprovalImporter
let app:ReturnType<typeof createApp>
let server:Server
const testServers=createTestServerRegistry()
let cutoverAtMs:number
const instances=new Map<string,{startTime:number;applicant:string;rawStartTime?:string|number}>()

beforeEach(async()=>{
  directory=await mkdtemp(join(tmpdir(),'seal-lineage-'))
  path=join(directory,'seal.sqlite')
  repository=createRepository({sqlitePath:path,storageDir:join(directory,'files')})
  repository.provisionPlatformUserProfile('admin',{username:'admin',displayName:'管理员'})
  repository.setSealRole('admin',{actor:admin,role:'admin'})
  store=createFeishuStore(path,repository,'synthetic-encryption-secret')
  store.saveConnectionConfig({id:connectionId,expectedUpdatedAt:'',name:config.name,appId:config.appId,appSecret:config.appSecret,
    verificationToken:config.verificationToken,tenantKey:config.tenantKey,approvalCode,oauthRedirectUrl:config.oauthRedirectUrl,enabled:true},admin)
  db=new DatabaseSync(path)
  cutoverAtMs=Date.now()-2*60*60_000
  instances.clear()
  api={
    subscribeApproval:vi.fn(async()=>{}),getApprovalDefinitionOptions:vi.fn(async()=>[]),
    getApprovalInstance:vi.fn(async(_connection,code)=>{
      const item=instances.get(code)
      if (!item) throw new Error('synthetic instance missing')
      return {instance_code:code,approval_code:approvalCode,user_id:item.applicant,status:'APPROVED',
        start_time:'rawStartTime' in item?item.rawStartTime:String(item.startTime),form:'[]'}
    }),exchangeOauthCode:vi.fn(async()=> 'synthetic-user-token'),getUserInfo:vi.fn(async()=>({user_id:'tenant-user',tenant_key:tenantKey,name:'用户'})),
    downloadAttachment:vi.fn(async()=>({buffer:Buffer.from('synthetic'),originalName:'a.pdf',mimeType:'application/pdf'})),
  }
  importer=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes)
  app=createApp(repository,{authOverride:admin,feishuImporter:importer,internalPlatformToken:internalToken})
  server=await testServers.listen(app)
  vi.spyOn(importer,'processQueuedEvent').mockResolvedValue(null)
})
afterEach(async()=>{
  await testServers.closeAll();db.close();store.close();repository.close();await rm(directory,{recursive:true,force:true})
  vi.restoreAllMocks()
})

function proof() {return {method:'native-tenant-query' as const,appId:'canonical-app',tenantKey,tenantName:'已核实组织名称',verifiedAt:new Date().toISOString()}}
function promotion() {return {connectionId,confirmConnectionId:connectionId,expectedLegacyAppId:'legacy-app',verifiedScopeTenantKey:tenantKey,
  verifiedTenantName:'已核实组织名称',canonicalAppId:'canonical-app',canonicalAppSecret:'canonical-secret',
  canonicalVerificationToken:'canonical-token',approvalCode,cutoverAtMs,scopeProof:proof()}}
function envelope(instanceCode:string,eventId:string) {
  const orgAlias='guanghui'
  const appId='canonical-app'
  const target=store.canonicalEventTargets()[0]!
  return {schemaVersion:1,orgAlias,business:'seal',appId,tenantKey,connectionId,configRevision:target.configRevision,
    eventVersion:'2.0',eventId,eventType:'approval_instance',approvalCode,instanceCode,
    idempotencyKey:createHash('sha256').update(`${orgAlias}\0${appId}\0${eventId}`).digest('hex'),
    event:{approval_code:approvalCode,instance_code:instanceCode,status:'APPROVED',user_id:'tenant-user'}}
}
async function until(check:()=>boolean) {
  for(let attempt=0;attempt<50;attempt++) {
    if(check()) return
    await new Promise(resolve=>setTimeout(resolve,10))
  }
  throw new Error('condition did not become true')
}

describe('Seal credential lineage HTTP integration',()=>{
  it('keeps legacy-only discovery empty and rejects internal requests without token',async()=>{
    await request(server).get('/internal/feishu/event-targets').expect(401)
    await request(server).get('/internal/feishu/event-targets').set('x-trada-internal-token',internalToken).expect(200,{schemaVersion:1,targets:[]})
    const url=new URL(importer.authorizeUrl(connectionId,admin))
    expect(url.searchParams.get('client_id')).toBe('legacy-app')
    expect(url.searchParams.has('scope')).toBe(false)
    expect(store.legacyWebhookCredential(connectionId)).toBeNull()
  })

  it('promotes atomically after explicit native tenant evidence, keeps old rows exact, and discovers canonical only',async()=>{
    const oldConnection=db.prepare('select * from seal_feishu_connections where id=?').get(connectionId)
    const oldProfiles=db.prepare('select * from seal_profiles order by auth_user_id').all()
    const oldEvents=db.prepare('select * from seal_feishu_events').all()
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send({...promotion(),scopeProof:{...proof(),tenantKey:'wrong'}}).expect(400)
    expect((db.prepare('select count(*) as n from seal_feishu_credential_versions').get() as {n:number}).n).toBe(0)
    const applied=await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    expect(applied.body).toMatchObject({connectionId,canonicalAppId:'canonical-app',backfilledInstances:0})
    expect(db.prepare('select * from seal_feishu_connections where id=?').get(connectionId)).toEqual(oldConnection)
    expect(db.prepare('select * from seal_profiles order by auth_user_id').all()).toEqual(oldProfiles)
    expect(db.prepare('select * from seal_feishu_events').all()).toEqual(oldEvents)
    const discovered=await request(server).get('/internal/feishu/event-targets').set('x-trada-internal-token',internalToken).expect(200)
    expect(discovered.body.targets).toEqual([expect.objectContaining({connectionId,appId:'canonical-app',tenantKey,approvalCode,mode:'receive'})])
    expect(discovered.body.targets[0].configRevision).toMatch(/^[a-f0-9]{64}$/)
    expect(importer.personalIdentityConnections()[0]).toMatchObject({name:'已核实组织名称',appId:'canonical-app',tenantKey})
    const canonicalAuthorize=new URL(importer.authorizeUrl(connectionId,admin))
    expect(canonicalAuthorize.searchParams.get('client_id')).toBe('canonical-app')
    expect(canonicalAuthorize.searchParams.get('scope')).toBe('contact:user.employee_id:readonly')
    await request(server).get(`/api/identity-connections/${connectionId}/authorize?tenantKey=configured-tenant`).expect(409)
    const currentAuthorize=await request(server).get(`/api/identity-connections/${connectionId}/authorize?tenantKey=${tenantKey}`).expect(302)
    expect(new URL(currentAuthorize.headers.location).searchParams.get('client_id')).toBe('canonical-app')
    expect(new URL(currentAuthorize.headers.location).searchParams.get('scope')).toBe('contact:user.employee_id:readonly')
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
    expect(store.legacyWebhookCredential(connectionId)?.appId).toBe('legacy-app')
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    expect((db.prepare('select count(*) as n from seal_feishu_credential_versions').get() as {n:number}).n).toBe(2)
  })

  it('reads disabled canonical metadata and blocks its projection without changing historical identity links',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const active=importer.personalIdentityConnections()[0]!
    store.applySharedIdentity(active,{tenantKey,authUserId:admin.authUserId,userId:'historical-user',displayName:'历史身份',status:'active',version:1},admin)
    const links=db.prepare('select * from seal_feishu_identity_links').all()
    const credentials=db.prepare('select * from seal_feishu_credential_versions').all()
    db.prepare('update seal_feishu_connections set enabled=0 where id=?').run(connectionId)
    const resolve=vi.fn(async()=>[{connectionId,identity:null}])
    const disabled=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve,record:vi.fn()})
    expect(disabled.personalIdentityConnections()).toEqual([expect.objectContaining({connectionId,appId:'canonical-app',tenantKey,name:'已核实组织名称',enabled:false})])
    const disabledServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:disabled}))
    const available=await request(disabledServer).get('/api/identity-connections').expect(200)
    expect(available.body.connections).toEqual([expect.objectContaining({connectionId,enabled:false,selfBindAllowed:false,reason:'unavailable'})])
    expect(resolve).toHaveBeenCalledWith('',[expect.objectContaining({connectionId,appId:'canonical-app',tenantKey,enabled:false})])
    await request(disabledServer).get(`/api/identity-connections/${connectionId}/authorize?tenantKey=${tenantKey}`).expect(409)
    expect(db.prepare('select * from seal_feishu_identity_links').all()).toEqual(links)
    expect(db.prepare('select * from seal_feishu_credential_versions').all()).toEqual(credentials)
    expect(db.prepare('select status from seal_shared_identity_projection where connection_id=?').get(connectionId)).toEqual({status:'blocked'})
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
  })

  it('durably ACKs one canonical instance and rejects conflicting or unauthenticated envelopes',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='canonical-1';instances.set(code,{startTime:cutoverAtMs+60*60_000,applicant:'tenant-user'})
    let releaseNative!:()=>void
    const gate=new Promise<void>(resolve=>{releaseNative=resolve})
    vi.mocked(api.getApprovalInstance).mockImplementationOnce(async()=>{
      await gate
      return {instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',
        start_time:String(cutoverAtMs+60*60_000),form:'[]'}
    })
    const input=envelope(code,'event-1')
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).send(input).expect(401)
    const ack=await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    expect(ack.body).toEqual({durable:true,eventId:'event-1',idempotencyKey:input.idempotencyKey,configRevision:input.configRevision})
    expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})).toBeNull()
    expect((db.prepare('select count(*) as n from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,code) as {n:number}).n).toBe(0)
    releaseNative()
    await until(()=>Boolean(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})))
    expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})?.ownerAppId).toBe('canonical-app')
    expect(store.credentialForInstance({connectionId,tenantKey,approvalCode,instanceCode:code},'instance')?.appId).toBe('canonical-app')
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    expect((db.prepare('select count(*) as n from seal_feishu_verified_event_inbox').get() as {n:number}).n).toBe(1)
    expect((db.prepare('select count(*) as n from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,code) as {n:number}).n).toBe(1)
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send({...input,idempotencyKey:'0'.repeat(64)}).expect(401)
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send({...input,appId:'other-app'}).expect(409)
    const ambiguous='ambiguous';instances.set(ambiguous,{startTime:cutoverAtMs,applicant:'tenant-user'})
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send(envelope(ambiguous,'event-ambiguous')).expect(200)
    await until(()=>((db.prepare('select status from seal_feishu_verified_event_inbox where instance_code=?').get(ambiguous) as {status:string}|undefined)?.status==='blocked'))
    expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:ambiguous})).toBeNull()
    expect((db.prepare('select count(*) as n from seal_feishu_events where instance_code=?').get(ambiguous) as {n:number}).n).toBe(0)
  })

  it('uses native millisecond start times for the cutover fence without promoting seconds or invalid evidence',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const cases:Array<{name:string;raw:string|number|undefined;status:'blocked'|'queued';owner:string|null}>=[
      {name:'before',raw:String(cutoverAtMs-60*60_000),status:'blocked',owner:'legacy-app'},
      {name:'equal',raw:String(cutoverAtMs),status:'blocked',owner:null},
      {name:'seconds',raw:String(Math.floor((cutoverAtMs+60*60_000)/1000)),status:'blocked',owner:'legacy-app'},
      {name:'missing',raw:undefined,status:'blocked',owner:null},
      {name:'malformed',raw:'not-a-timestamp',status:'blocked',owner:null},
      {name:'zero',raw:0,status:'blocked',owner:null},
      {name:'unsafe',raw:Number.MAX_SAFE_INTEGER+1,status:'blocked',owner:null},
      {name:'after-string',raw:String(cutoverAtMs+60*60_000),status:'queued',owner:'canonical-app'},
      {name:'after-number',raw:cutoverAtMs+60*60_000+1,status:'queued',owner:'canonical-app'},
    ]
    for(const item of cases) {
      const code=`timestamp-${item.name}`
      instances.set(code,{startTime:cutoverAtMs+60*60_000,rawStartTime:item.raw,applicant:'tenant-user'})
      await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
        .send(envelope(code,`event-${item.name}`)).expect(200)
      await until(()=>((db.prepare('select status from seal_feishu_verified_event_inbox where instance_code=?').get(code) as
        {status:string}|undefined)?.status===item.status))
      expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})?.ownerAppId??null).toBe(item.owner)
      expect((db.prepare('select count(*) as n from seal_feishu_events where instance_code=?').get(code) as {n:number}).n)
        .toBe(item.status==='queued'?1:0)
    }
  })

  it('keeps public legacy webhook on old token and blocks canonical token on that route',async()=>{
    const code='old-1'
    instances.set(code,{startTime:cutoverAtMs-60*60_000,applicant:'tenant-user'})
    store.queueEvent({connectionId,approvalCode,instanceCode:code,applicantFeishuUserId:'tenant-user'})
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const event={header:{token:'canonical-token',app_id:'canonical-app',tenant_key:tenantKey},event:{approval_code:approvalCode,instance_code:code,status:'APPROVED',user_id:'tenant-user'}}
    await request(server).post(`/api/integrations/feishu/${connectionId}/events`).send(event).expect(401)
    await request(server).post(`/api/integrations/feishu/${connectionId}/events`).send({...event,header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey}}).expect(200,{code:0})
    expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})?.ownerAppId).toBe('legacy-app')
    expect(store.credentialForInstance({connectionId,tenantKey,approvalCode,instanceCode:code},'attachment')?.appSecret).toBe('legacy-secret')
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send(envelope(code,'duplicate-canonical-event')).expect(200)
    expect((db.prepare('select count(*) as n from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,code) as {n:number}).n).toBe(1)
    const oldEvent=db.prepare('select id from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,code) as {id:string}
    expect((db.prepare('select status from seal_feishu_verified_event_inbox where event_id=?').get('duplicate-canonical-event') as {status:string}).status).toBe('blocked')
    db.prepare("update seal_feishu_events set status='failed',attempts=1,error_message='synthetic_old_failure' where id=?").run(oldEvent.id)
    expect(store.listRetryableEvents().some(item=>item.id===oldEvent.id)).toBe(true)
  })

  it('requires a typed shared identity for canonical imports while preserving the old local binding',async()=>{
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',feishuUserName:'旧绑定',authUserId:'admin'},admin)
    const legacyCode='legacy-linked'
    store.queueEvent({connectionId,approvalCode,instanceCode:legacyCode,applicantFeishuUserId:'tenant-user'})
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const canonicalCode='canonical-linked'
    await store.claimUnknownEvent({connectionId,tenantKey,approvalCode,instanceCode:canonicalCode,verifiedEventAppId:'canonical-app'},
      async()=>({instanceCode:canonicalCode,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    const input=(instanceCode:string)=>({connectionId,approvalCode,instanceCode,applicantFeishuUserId:'tenant-user',companyName:'示例公司',sealReason:'示例用印'})
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toBe(false)
    expect(store.recordUnboundApprovalIfNeeded(input(canonicalCode))).toBe(true)
    const sharedConnection=importer.sharedIdentityConnections()[0]!
    store.applySharedIdentity(sharedConnection,{tenantKey,authUserId:'admin',userId:'tenant-user',displayName:'示例用户',status:'active',version:1},admin)
    expect(store.recordUnboundApprovalIfNeeded(input(canonicalCode))).toBe(false)
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toBe(false)
    store.invalidateSharedIdentity(sharedConnection,'tenant-user')
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toBe(true)
    store.applySharedIdentity(sharedConnection,{tenantKey,authUserId:'admin',userId:'tenant-user',displayName:'示例用户',status:'active',version:2},admin)
    store.close()
    store=createFeishuStore(path,repository,'synthetic-encryption-secret')
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toBe(true)
  })

  it('does not replay a failed canonical import from duplicate verified events or automatic retry',async()=>{
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:'admin'},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='failed-canonical'
    await store.claimUnknownEvent({connectionId,tenantKey,approvalCode,instanceCode:code,verifiedEventAppId:'canonical-app'},
      async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    const first=envelope(code,'failed-event-1')
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(first).expect(200)
    await until(()=>vi.mocked(importer.processQueuedEvent).mock.calls.length===1)
    const event=db.prepare('select id from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,code) as {id:string}
    db.prepare("update seal_feishu_events set status='failed',attempts=1,error_message='synthetic_failure',updated_at=? where id=?")
      .run(new Date().toISOString(),event.id)
    expect(store.listRetryableEvents().some(item=>item.id===event.id)).toBe(false)
    expect(store.claimEvent(event.id)).toBe(false)
    vi.mocked(importer.processQueuedEvent).mockClear()
    await request(server).post(`/api/integrations/feishu/${connectionId}/events`).send({
      header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey},
      event:{approval_code:approvalCode,instance_code:code,status:'APPROVED',user_id:'tenant-user'},
    }).expect(409)
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(first).expect(200)
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send(envelope(code,'failed-event-2')).expect(200)
    await new Promise(resolve=>setTimeout(resolve,20))
    expect(importer.processQueuedEvent).not.toHaveBeenCalled()
    expect((db.prepare('select status from seal_feishu_events where id=?').get(event.id) as {status:string}).status).toBe('failed')
    expect((db.prepare('select status from seal_feishu_verified_event_inbox where event_id=?').get('failed-event-2') as {status:string}).status).toBe('blocked')
    const updatedAt=(db.prepare('select updated_at from seal_feishu_events where id=?').get(event.id) as {updated_at:string}).updated_at
    expect(store.retryImportFailure(event.id,updatedAt,admin).status).toBe('pending')
    db.prepare("update seal_feishu_events set status='terminal',error_message='synthetic_terminal' where id=?").run(event.id)
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken)
      .send(envelope(code,'failed-event-3')).expect(200)
    expect((db.prepare('select status from seal_feishu_events where id=?').get(event.id) as {status:string}).status).toBe('terminal')
    expect((db.prepare('select status from seal_feishu_verified_event_inbox where event_id=?').get('failed-event-3') as {status:string}).status).toBe('blocked')
  })

  it('rejects a cross-module or old-format OAuth state before contacting Feishu, even with the same secret',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const state=new URL(importer.authorizeUrl(connectionId,admin)).searchParams.get('state')!
    const [payload]=state.split('.')
    const decoded=JSON.parse(Buffer.from(payload!,'base64url').toString('utf8')) as Record<string,unknown>
    expect(decoded).toMatchObject({v:2,issuer:'trada.seal.feishu.oauth',purpose:'bind-identity',appId:'canonical-app',connectionId})
    const foreignPayload=Buffer.from(JSON.stringify({...decoded,issuer:'trada.expenses.feishu.oauth'})).toString('base64url')
    const forgedSignature=createHmac('sha256','canonical-secret').update(`seal-feishu-oauth-v2\0${foreignPayload}`).digest('base64url')
    await expect(importer.completeBinding(connectionId,'synthetic-code',`${foreignPayload}.${forgedSignature}`,admin)).rejects.toThrow('当前主体不匹配')
    const legacySignature=createHmac('sha256','canonical-secret').update(payload!).digest('base64url')
    await expect(importer.completeBinding(connectionId,'synthetic-code',`${payload}.${legacySignature}`,admin)).rejects.toThrow('状态校验失败')
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
  })
})
