import { createHash, createHmac } from 'node:crypto'
import type { Server } from 'node:http'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import { SharedIdentityError } from '@trada/feishu-identity'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from './feishuIntegration.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createTestServerRegistry } from './testServer.js'
import { pngBytes } from '../tests/fixtures/feishuIntegrationTestFixture.js'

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
  importer=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,async()=>true)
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
  it('keeps a verified non-approved event as an ignored durable receipt without creating a task',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const input=envelope('pending-instance','pending-event')
    input.event.status='PENDING'
    const response=await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    expect(response.body.durable).toBe(true)
    expect((db.prepare('select status from seal_feishu_verified_event_inbox where event_id=?').get('pending-event') as {status:string}).status).toBe('ignored')
    expect((db.prepare('select count(*) as n from seal_feishu_events where instance_code=?').get('pending-instance') as {n:number}).n).toBe(0)
    expect(store.listPendingVerifiedInbox()).toEqual([])
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    expect((db.prepare('select count(*) as n from seal_feishu_verified_event_inbox where event_id=?').get('pending-event') as {n:number}).n).toBe(1)
  })

  it('accepts an authenticated legacy callback for an approval created after cutover using native evidence',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='legacy-after-cutover'
    const owner=await store.claimUnknownEvent({connectionId,tenantKey,approvalCode,instanceCode:code,verifiedEventAppId:'legacy-app'},
      async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    expect(owner.ownerAppId).toBe('legacy-app')
    expect(store.credentialForInstance({connectionId,tenantKey,approvalCode,instanceCode:code},'instance')?.appId).toBe('legacy-app')
  })

  it.each(['legacy','canonical'])('preserves one owner when %s evidence wins concurrent callbacks',async winner=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code=`race-${winner}`
    let releaseLegacy!:()=>void,releaseCanonical!:()=>void
    const legacyGate=new Promise<void>(resolve=>{releaseLegacy=resolve})
    const canonicalGate=new Promise<void>(resolve=>{releaseCanonical=resolve})
    const evidence={instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}
    const source={connectionId,tenantKey,approvalCode,instanceCode:code}
    const legacy=store.claimUnknownEvent({...source,verifiedEventAppId:'legacy-app'},async()=>{await legacyGate;return evidence})
    const canonical=store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>{await canonicalGate;return evidence})
    if (winner==='legacy') releaseLegacy(); else releaseCanonical()
    const first=await (winner==='legacy'?legacy:canonical)
    if (winner==='legacy') releaseCanonical(); else releaseLegacy()
    const second=await (winner==='legacy'?canonical:legacy)
    expect(first.ownerAppId).toBe(`${winner}-app`)
    expect(second).toEqual(first)
    expect(store.instanceOwner(source)).toEqual(first)
  })

  it('does not merge concurrent native evidence for different applicants',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const source={connectionId,tenantKey,approvalCode,instanceCode:'different-applicant-race'}
    let release!:()=>void
    const gate=new Promise<void>(resolve=>{release=resolve})
    const later=store.claimUnknownEvent({...source,verifiedEventAppId:'legacy-app'},async()=>{await gate;return {instanceCode:source.instanceCode,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'other-user'}})
    const first=await store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:source.instanceCode,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    release()
    await expect(later).rejects.toThrow('concurrent native evidence conflict')
    expect(store.instanceOwner(source)).toEqual(first)
  })

  it.each(['legacy','canonical'])('imports once for the correct user when %s HTTP callback wins',async winner=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,
      companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},
      stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code=`http-race-${winner}`
    let releaseLegacy!:()=>void,releaseCanonical!:()=>void
    const legacyGate=new Promise<void>(resolve=>{releaseLegacy=resolve})
    const canonicalGate=new Promise<void>(resolve=>{releaseCanonical=resolve})
    const waiting=new Set<string>()
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockImplementation(async(connection)=>{
      if (!waiting.has(connection.appId)) {
        waiting.add(connection.appId)
        await (connection.appId==='legacy-app'?legacyGate:canonicalGate)
      }
      return {instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),
        form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])}
    })
    vi.mocked(importer.processQueuedEvent).mockRestore()
    const legacyBody={header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey},event:{approval_code:approvalCode,instance_code:code,status:'APPROVED'}}
    await request(server).post(`/api/integrations/feishu/${connectionId}/events`).send(legacyBody).expect(200)
    await until(()=>waiting.has('legacy-app'))
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(envelope(code,`race-${winner}`)).expect(200)
    await until(()=>waiting.has('canonical-app'))
    if (winner==='legacy') releaseLegacy(); else releaseCanonical()
    await until(()=>store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})?.ownerAppId===`${winner}-app`)
    if (winner==='legacy') releaseCanonical(); else releaseLegacy()
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}).status==='complete'))
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
    await request(server).post(`/api/integrations/feishu/${connectionId}/events`).send(legacyBody).expect(200)
    expect(repository.listCases({},admin)).toHaveLength(1)
  })

  it.each(['legacy','canonical'])('deduplicates both callbacks when %s arrives and completes first',async first=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code=`ordered-${first}`
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    vi.mocked(importer.processQueuedEvent).mockRestore()
    const legacyBody={header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey},event:{approval_code:approvalCode,instance_code:code,status:'APPROVED',open_id:'ou-legacy-app'}}
    const base=envelope(code,`ordered-event-${first}`)
    const canonicalBody={...base,event:{...base.event,user_id:'',open_id:'ou-canonical-app'}}
    const sendLegacy=()=>request(server).post(`/api/integrations/feishu/${connectionId}/events`).send(legacyBody).expect(200)
    const sendCanonical=()=>request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(canonicalBody).expect(200)
    await (first==='legacy'?sendLegacy():sendCanonical())
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='complete'))
    await (first==='legacy'?sendCanonical():sendLegacy())
    await sendLegacy()
    await sendCanonical()
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
  })

  it('processes a verified canonical event without applying legacy owner checks',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='canonical-process'
    instances.set(code,{startTime:cutoverAtMs+60*60_000,applicant:'tenant-user'})
    await store.claimUnknownEvent({connectionId,tenantKey,approvalCode,instanceCode:code,verifiedEventAppId:'canonical-app'},
      async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    const event=store.queueEvent({connectionId,approvalCode,instanceCode:code,applicantFeishuUserId:'tenant-user'})
    vi.mocked(importer.processQueuedEvent).mockRestore()
    await expect(importer.processQueuedEvent(event)).rejects.toThrow('每个飞书用印审批必须且只能选择一个公司主体')
    expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({appId:'canonical-app'}),code)
  })

  it('recovers a cutover failure with no recorded applicant through verified native data and the existing binding',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,
      companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},
      stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='missing-applicant'
    const event=store.queueEvent({connectionId,approvalCode,instanceCode:code,applicantFeishuUserId:''})
    expect(store.claimEvent(event.id)).toBe(true)
    store.markEventResult(event.id,new Error('legacy app event after cutover; blocked'),{retryable:false})
    const failure=store.listTerminalImportFailures(admin)[0]!
    expect(failure.canRetry).toBe(true)
    const pdf=await PDFDocument.create();pdf.addPage()
    const bytes=Buffer.from(await pdf.save())
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',
      start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},
        {id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:bytes,originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(importer.processQueuedEvent).mockRestore()
    await request(server).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(202)
    await until(()=>((db.prepare('select status from seal_feishu_events where id=?').get(event.id) as {status:string}).status==='complete'))
    const cases=repository.listCases({},admin)
    expect(cases).toHaveLength(1)
    expect(cases[0]).toMatchObject({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})
    expect((db.prepare('select applicant_feishu_user_id from seal_feishu_events where id=?').get(event.id) as {applicant_feishu_user_id:string}).applicant_feishu_user_id).toBe('tenant-user')
    expect(repository.listAuditLogs().find(item=>item.action==='feishu_case_imported')?.detail).toMatchObject({assignment:'verified_legacy_identity_link'})
  })

  it('imports a verified shared identity without depending on an unavailable legacy credential',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='canonical-without-legacy'
    const source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    db.prepare("update seal_feishu_credential_usability set usable=0 where version_id=(select id from seal_feishu_credential_versions where connection_id=? and kind='legacy')").run(connectionId)
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockImplementation(async connection=>{
      if (connection.appId==='legacy-app') throw new Error('legacy credential unavailable')
      return {instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])}
    })
    const bridge={resolve:vi.fn(),record:vi.fn(),resolveEvent:vi.fn(async()=>({tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例',status:'active' as const,version:1}))}
    const guard=vi.fn(async()=>false)
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,guard)
    const event=store.queueEvent({...source,applicantFeishuUserId:'tenant-user'})
    await guarded.processQueuedEvent(event)
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(guard).not.toHaveBeenCalled()
  })

  it.each(['active','blocked'])('verifies an existing %s projection on the first legacy import after restart',async status=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='first-legacy-after-restart',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    const sharedConnection=importer.sharedIdentityConnections()[0]!
    store.applySharedIdentity(sharedConnection,{tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例用户',status:'active',version:1},admin)
    if (status==='blocked') store.invalidateSharedIdentity(sharedConnection,'tenant-user')
    store.close()
    store=createFeishuStore(path,repository,'synthetic-encryption-secret')
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const verify=vi.fn(async()=>true)
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,verify)
    const restartedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded}))
    await request(restartedServer).post(`/api/integrations/feishu/${connectionId}/events`).send({
      header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey},
      event:{approval_code:approvalCode,instance_code:code,status:'APPROVED',open_id:'ou-legacy-app'},
    }).expect(200)
    const expectedStatus=status==='blocked'?'terminal':'complete'
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status===expectedStatus))
    const [{body:{cases}},{body:{failures}}]=await Promise.all([
      request(restartedServer).get('/api/cases').expect(200),
      request(restartedServer).get('/api/feishu/import-failures').expect(200),
    ])
    expect(store.instanceOwner(source)?.ownerAppId).toBe('legacy-app')
    if (status==='blocked') {
      expect(failures).toEqual([expect.objectContaining({errorMessage:expect.stringContaining('已有 Trada 绑定，但未通过本次审批的身份核验')})])
      expect(verify).not.toHaveBeenCalled()
      expect(api.downloadAttachment).not.toHaveBeenCalled()
      expect(cases).toEqual([])
    } else {
      expect(cases).toEqual([expect.objectContaining({operatorAuthUserId:admin.authUserId,feishuInstanceCode:code})])
      expect(verify).toHaveBeenCalledWith({tenantKey,userId:'tenant-user',authUserId:admin.authUserId})
      expect(api.downloadAttachment).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({appId:'legacy-app'}),expect.anything())
      expect(failures).toEqual([])
    }
  })

  it('does not download or import when the legacy recipient check rejects a binding',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='guard-rejects',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']}])})
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,async()=>false)
    await expect(guarded.processQueuedEvent(store.queueEvent({...source,applicantFeishuUserId:'tenant-user'}))).rejects.toThrow('账号状态或绑定有冲突')
    expect(api.downloadAttachment).not.toHaveBeenCalled()
    expect(repository.listCases({},admin)).toEqual([])
  })

  it.each(['legacy','canonical'])('records an offline-only approval from %s without requiring recipient access',async ownerApp=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},
      stampMappings:{company:{}},ignoredStampOptionIds:['offline'],ignoredStampOptionLabels:{offline:'线下章'}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code=`offline-${ownerApp}`,source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:`${ownerApp}-app`},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',type:'checkboxV2',value:['offline']}])})
    vi.mocked(api.getApprovalDefinitionOptions).mockResolvedValue([{id:'stamps',name:'印章',type:'checkboxV2',options:[{id:'offline',label:'线下章'}]}])
    const guard=vi.fn(async()=>{throw new Error('PassAuth unavailable')})
    const bridge={resolve:vi.fn(),record:vi.fn(),resolveEvent:vi.fn(async()=>({tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例',status:'active' as const,version:1}))}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,guard)
    await expect(guarded.processQueuedEvent(store.queueEvent({...source,applicantFeishuUserId:'tenant-user'}))).resolves.toBeNull()
    expect((db.prepare('select status,outcome_code from seal_feishu_events where instance_code=?').get(code))).toMatchObject({status:'complete',outcome_code:'offline_only'})
    expect(guard).not.toHaveBeenCalled()
    expect(bridge.resolveEvent).toHaveBeenCalledTimes(ownerApp==='canonical'?1:0)
    expect(api.downloadAttachment).not.toHaveBeenCalled()
  })

  it('delivers an offline notice to an applicant bound through another business',async()=>{
    repository.provisionPlatformUserProfile('operator',{username:'operator',displayName:'经办人'})
    const owner={authUserId:'operator',username:'operator',displayName:'经办人'}
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},
      stampMappings:{company:{}},ignoredStampOptionIds:['offline'],ignoredStampOptionLabels:{offline:'线下章'}},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='offline-shared-user',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',type:'checkboxV2',value:['offline']}])})
    vi.mocked(api.getApprovalDefinitionOptions).mockResolvedValue([{id:'stamps',name:'印章',type:'checkboxV2',options:[{id:'offline',label:'线下章'}]}])
    const bridge={resolve:vi.fn(),record:vi.fn(),resolveEvent:vi.fn(async()=>({tenantKey,authUserId:owner.authUserId,userId:'tenant-user',displayName:owner.displayName,status:'active' as const,version:1}))}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>false)
    await guarded.processQueuedEvent(store.queueEvent({...source,applicantFeishuUserId:'tenant-user'}))
    expect(store.listTerminalImportFailures(owner)).toEqual([expect.objectContaining({instanceCode:code,outcomeCode:'offline_only'})])
    expect(api.downloadAttachment).not.toHaveBeenCalled()
  })

  it('shows legacy offline notices only while the current recipient passes PassAuth verification',async()=>{
    const owner={authUserId:'operator',username:'operator',displayName:'经办人'}
    repository.provisionPlatformUserProfile(owner.authUserId,owner)
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{}},ignoredStampOptionIds:['offline'],ignoredStampOptionLabels:{offline:'线下章'}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:owner.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='offline-legacy-visible',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'legacy-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',type:'checkboxV2',value:['offline']}])})
    vi.mocked(api.getApprovalDefinitionOptions).mockResolvedValue([{id:'stamps',name:'印章',type:'checkboxV2',options:[{id:'offline',label:'线下章'}]}])
    const guard=vi.fn().mockResolvedValue(true)
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,guard)
    await guarded.processQueuedEvent(store.queueEvent({...source,applicantFeishuUserId:'tenant-user'}))
    const viewer=await testServers.listen(createApp(repository,{authOverride:owner,feishuImporter:guarded,internalPlatformToken:internalToken}))
    const result=await request(viewer).get('/api/feishu/import-failures').expect(200)
    expect(result.body.failures).toEqual([expect.objectContaining({instanceCode:code,outcomeCode:'offline_only'})])
    const id=result.body.failures[0].id as string
    guard.mockResolvedValue(false)
    expect((await request(viewer).get('/api/feishu/import-failures').expect(200)).body.failures).toEqual([])
    await request(viewer).post(`/api/feishu/import-failures/${id}/acknowledge`).expect(404)
    guard.mockRejectedValue(new Error('PassAuth temporarily unavailable'))
    await request(viewer).get('/api/feishu/import-failures').expect(500)
    expect((await request(viewer).get('/api/bootstrap').expect(200)).body).toMatchObject({feishuImportFailures:[],feishuImportFailuresIncomplete:true})
    guard.mockResolvedValue(true)
    await request(viewer).post(`/api/feishu/import-failures/${id}/acknowledge`).expect(200)
    expect((await request(viewer).get('/api/feishu/import-failures').expect(200)).body.failures).toEqual([])
  })

  it('does not expose an offline notice when shared identity cannot be checked',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},
      stampMappings:{company:{}},ignoredStampOptionIds:['offline'],ignoredStampOptionLabels:{offline:'线下章'}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='offline-shared-unavailable',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',type:'checkboxV2',value:['offline']}])})
    const bridge={resolve:vi.fn(),record:vi.fn(),resolveEvent:vi.fn(async()=>{throw new SharedIdentityError(503,'identity unavailable')})}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>true)
    await expect(guarded.processQueuedEvent(store.queueEvent({...source,applicantFeishuUserId:'tenant-user'}))).rejects.toThrow('identity unavailable')
    expect((db.prepare('select outcome_code from seal_feishu_events where instance_code=?').get(code))).toMatchObject({outcome_code:''})
    expect(repository.listCases({},admin)).toEqual([])
    expect(api.downloadAttachment).not.toHaveBeenCalled()
  })

  it('shows and recovers a first canonical failure with no callback user id',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='canonical-failure-without-user'
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const shared={tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例',status:'active' as const,version:1}
    const resolveEvent=vi.fn().mockRejectedValueOnce(new SharedIdentityError(503,'identity unavailable')).mockResolvedValue(shared)
    const bridge={resolve:vi.fn().mockResolvedValue([{connectionId,identity:shared}]),record:vi.fn(),resolveEvent}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>true)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    const base=envelope(code,'canonical-first-failure')
    const input={...base,event:{...base.event,user_id:'',open_id:'ou-canonical'}}
    await request(guardedServer).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='failed'))
    const failure=store.listTerminalImportFailures(admin).find(item=>item.instanceCode===code)!
    expect(failure).toMatchObject({status:'failed',canRetry:true})
    const retry=await request(guardedServer).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt})
    expect(retry.status,JSON.stringify(retry.body)).toBe(202)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}).status==='complete'))
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
  })

  it('lets only an administrator recover verified receipts blocked during owner lookup',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='owner-lookup-unavailable', input=envelope(code,'owner-lookup-event')
    const shared={tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例',status:'active' as const,version:1}
    const bridge={resolve:vi.fn().mockResolvedValue([{connectionId,identity:shared}]),record:vi.fn(),resolveEvent:vi.fn().mockResolvedValue(shared)}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>true)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    vi.mocked(api.getApprovalInstance).mockRejectedValue(new Error('temporary provider outage'))
    await request(guardedServer).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    await until(()=>store.verifiedInboxItem(input.idempotencyKey)?.status==='retry')
    for(let i=0;i<4;i++) await guarded.processPendingVerifiedEvent(input.idempotencyKey).catch(()=>undefined)
    expect(store.verifiedInboxItem(input.idempotencyKey)).toMatchObject({status:'blocked',attempts:5})
    const failure=(await guarded.listTerminalImportFailures(admin)).find(item=>item.instanceCode===code)!
    expect(failure).toMatchObject({status:'failed',canRetry:true,attempts:5})
    expect(await guarded.listTerminalImportFailures({authUserId:'other',username:'other',displayName:'其他'})).toEqual([])
    await request(guardedServer).post(`/api/feishu/import-failures/${failure.id}/acknowledge`).expect(200)
    expect(await guarded.listTerminalImportFailures(admin)).toEqual([])
    expect(await guarded.listTerminalImportFailures(admin,{includeAcknowledged:true})).toContainEqual(expect.objectContaining({id:failure.id,acknowledged:true}))
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    await request(guardedServer).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(202)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='complete'))
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
  })

  it('retries a canonical failure when the valid shared recipient has no local link yet',async()=>{
    repository.provisionPlatformUserProfile('recipient',{username:'recipient',displayName:'申请人'})
    repository.setSealRole('recipient',{actor:admin,role:'admin'})
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='shared-recipient-no-local-link'
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const shared={tenantKey,authUserId:'recipient',userId:'tenant-user',displayName:'申请人',status:'active' as const,version:1}
    const bridge={resolve:vi.fn().mockResolvedValue([{connectionId,identity:null}]),record:vi.fn(),resolveEvent:vi.fn().mockRejectedValueOnce(new SharedIdentityError(503,'identity unavailable')).mockResolvedValue(shared)}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>true)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    await request(guardedServer).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(envelope(code,'no-local-link-event')).expect(200)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='failed'))
    expect((db.prepare('select count(*) n from seal_feishu_identity_links where auth_user_id=?').get('recipient') as {n:number}).n).toBe(0)
    const failure=(await guarded.listTerminalImportFailures(admin)).find(item=>item.instanceCode===code)!
    expect(failure.canRetry).toBe(true)
    await request(guardedServer).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(202)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}).status==='complete'))
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:'recipient'})])
  })

  it.each(['current','older'])('imports a pre-cutover instance with %s owner evidence using the verified legacy source',async(evidenceFormat)=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='legacy-instance-canonical-receipt'
    if (evidenceFormat==='older') db.prepare('insert into seal_feishu_instance_owners values(?,?,?,?,?,?,?,?)').run(tenantKey,approvalCode,code,connectionId,'legacy-app','native-created-before-cutover',`canonical-app:${cutoverAtMs-60*60_000}`,new Date().toISOString())
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs-60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const guard=vi.fn().mockResolvedValue(true)
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,guard)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    await request(guardedServer).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(envelope(code,'legacy-canonical-event')).expect(200)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='complete'))
    expect(store.instanceOwner({connectionId,tenantKey,approvalCode,instanceCode:code})?.ownerAppId).toBe('legacy-app')
    expect(vi.mocked(api.getApprovalInstance).mock.calls.map(([c])=>c.appId)).toEqual(evidenceFormat==='older'?['legacy-app','canonical-app']:['canonical-app','legacy-app'])
    expect(guard).toHaveBeenCalledWith({tenantKey,userId:'tenant-user',authUserId:admin.authUserId})
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
  })

  it.each(['user','time'])('rejects inconsistent %s evidence between canonical and legacy apps',async(field)=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code=`conflicting-${field}`, time=cutoverAtMs-60*60_000
    vi.mocked(api.getApprovalInstance).mockImplementation(async(connection)=>({instance_code:code,approval_code:approvalCode,
      user_id:connection.appId==='legacy-app' && field==='user'?'different-user':'tenant-user',status:'APPROVED',
      start_time:String(time+(connection.appId==='legacy-app' && field==='time'?1:0)),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])}))
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,async()=>true)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    await request(guardedServer).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(envelope(code,`conflict-${field}`)).expect(200)
    await until(()=>['terminal','failed'].includes((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status??''))
    expect((db.prepare('select error_message from seal_feishu_events where instance_code=?').get(code) as {error_message:string}).error_message).toContain('来源证据冲突')
    expect(repository.listCases({},admin)).toEqual([])
    expect(api.downloadAttachment).not.toHaveBeenCalled()
  })

  it('recovers an existing blocked legacy-owned receipt without duplicating an old callback',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='previously-blocked-legacy',time=cutoverAtMs-60*60_000,input=envelope(code,'previously-blocked-event')
    await store.claimUnknownEvent({connectionId,tenantKey,approvalCode,instanceCode:code,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:time,applicantUserId:'tenant-user'}))
    store.queueVerifiedEvent(input)
    db.prepare('delete from seal_feishu_events where instance_code=?').run(code)
    db.prepare("update seal_feishu_verified_event_inbox set status='blocked',queue_event_id='',last_error='instance_owned_by_legacy_app' where idempotency_key=?").run(input.idempotencyKey)
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(time),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,async()=>true)
    const guardedServer=await testServers.listen(createApp(repository,{authOverride:admin,feishuImporter:guarded,internalPlatformToken:internalToken}))
    const failure=(await guarded.listTerminalImportFailures(admin)).find(item=>item.instanceCode===code)!
    await request(guardedServer).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(202)
    await request(guardedServer).post(`/api/integrations/feishu/${connectionId}/events`).send({header:{token:'legacy-token',app_id:'legacy-app',tenant_key:tenantKey},event:{approval_code:approvalCode,instance_code:code,status:'APPROVED',user_id:'tenant-user'}}).expect(200)
    await until(()=>((db.prepare('select status from seal_feishu_events where instance_code=?').get(code) as {status:string}|undefined)?.status==='complete'))
    expect((db.prepare('select count(*) n from seal_feishu_events where instance_code=?').get(code) as {n:number}).n).toBe(1)
    expect(repository.listCases({},admin)).toEqual([expect.objectContaining({feishuInstanceCode:code,operatorAuthUserId:admin.authUserId})])
    expect(api.downloadAttachment).toHaveBeenCalledTimes(1)
  })

  it('hides and refuses acknowledgement of failed notices after shared identity is blocked',async()=>{
    const owner={authUserId:'owner',username:'owner',displayName:'申请人'}
    repository.provisionPlatformUserProfile(owner.authUserId,owner)
    repository.setSealRole(owner.authUserId,{actor:admin,role:'admin'})
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:owner.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const c={module:'seal' as const,connectionId,tenantKey,appId:'canonical-app',name:'组织',enabled:true}
    store.applySharedIdentity(c,{tenantKey,authUserId:owner.authUserId,userId:'tenant-user',displayName:'申请人',status:'active',version:1},owner)
    const code='hidden-failed-notice',input=envelope(code,'hidden-failed-event')
    instances.set(code,{startTime:cutoverAtMs+60*60_000,applicant:'tenant-user'})
    await request(server).post(`/internal/feishu/verified-events/${connectionId}`).set('x-trada-internal-token',internalToken).send(input).expect(200)
    await until(()=>store.verifiedInboxItem(input.idempotencyKey)?.status==='queued')
    db.prepare("update seal_feishu_events set status='failed',error_message='synthetic' where instance_code=?").run(code)
    const viewer={...owner,role:'operator' as const}
    // The stored role is changed so the viewer cannot use the administrator path.
    repository.setSealRole(owner.authUserId,{actor:admin,role:'operator'})
    const failure=store.listTerminalImportFailures(viewer)[0]!
    expect(failure.instanceCode).toBe(code)
    store.invalidateSharedIdentity(c,'tenant-user')
    expect(store.listTerminalImportFailures(viewer)).toEqual([])
    expect(()=>store.acknowledgeImportFailure(failure.id,viewer)).toThrow()
    db.prepare('delete from seal_shared_identity_projection where connection_id=? and auth_user_id=?').run(connectionId,owner.authUserId)
    expect(store.listTerminalImportFailures(viewer)).toEqual([])
    expect(()=>store.acknowledgeImportFailure(failure.id,viewer)).toThrow()
    expect(store.listTerminalImportFailures(admin)).toHaveLength(1)
  })

  it('rechecks legacy recipient access after conversion before creating an inbox case',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='guard-changes'
    const source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'legacy-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const guard=vi.fn().mockResolvedValueOnce(true).mockResolvedValueOnce(true).mockResolvedValueOnce(false)
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,undefined,guard)
    const event=store.queueEvent({...source,applicantFeishuUserId:'tenant-user'})
    await expect(guarded.processQueuedEvent(event)).rejects.toThrow('账号状态或绑定有冲突')
    expect(guard).toHaveBeenCalledTimes(3)
    expect(repository.listCases({},admin)).toEqual([])
    for (const scope of ['source','normalized','preview']) expect(await readdir(repository.storagePath(scope))).toEqual([])
  })

  it('rechecks shared identity access after conversion before creating an inbox case',async()=>{
    const folder=repository.createAssetFolder({name:'示例公司'},admin)
    const stamp=await repository.createAsset({buffer:pngBytes,originalName:'stamp.png',mimeType:'image/png',kind:'stamp',name:'合同章',folderId:folder.id},admin)
    store.saveConnectionMapping({connectionId,expectedUpdatedAt:'',fields:config.fields,companyOptions:{company:{companyName:'示例公司',folderId:folder.id}},stampMappings:{company:{contract:{assetId:stamp.assetId,stampName:'合同章'}}}},admin)
    store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='shared-guard-changes',source={connectionId,tenantKey,approvalCode,instanceCode:code}
    await store.claimUnknownEvent({...source,verifiedEventAppId:'canonical-app'},async()=>({instanceCode:code,approvalCode,createdAtMs:cutoverAtMs+60*60_000,applicantUserId:'tenant-user'}))
    const pdf=await PDFDocument.create();pdf.addPage()
    vi.mocked(api.downloadAttachment).mockResolvedValue({buffer:Buffer.from(await pdf.save()),originalName:'contract.pdf',mimeType:'application/pdf'})
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:code,approval_code:approvalCode,user_id:'tenant-user',status:'APPROVED',start_time:String(cutoverAtMs+60*60_000),form:JSON.stringify([{id:'company',value:'company'},{id:'stamps',value:['contract']},{id:'files',value:[{name:'contract.pdf',url:'https://example.test/file'}]}])})
    const shared={tenantKey,authUserId:admin.authUserId,userId:'tenant-user',displayName:'示例',status:'active' as const,version:1}
    const resolveEvent=vi.fn().mockResolvedValueOnce(shared).mockResolvedValueOnce(shared).mockResolvedValueOnce({...shared,status:'revoked',version:2})
    const bridge={resolve:vi.fn(),record:vi.fn(),resolveEvent}
    const guarded=new FeishuApprovalImporter(repository,store,[config],api,async bytes=>bytes,async bytes=>bytes,bridge,async()=>true)
    const event=store.queueEvent({...source,applicantFeishuUserId:'tenant-user'})
    await expect(guarded.processQueuedEvent(event)).rejects.toThrow('共享身份或账号状态已变更')
    expect(resolveEvent).toHaveBeenCalledTimes(3)
    expect(repository.listCases({},admin)).toEqual([])
    for (const scope of ['source','normalized','preview']) expect(await readdir(repository.storagePath(scope))).toEqual([])
  })

  it.each(['different-instance','different-approval','not-approved','missing-user','unbound-user'])('leaves a historical failure unchanged when native verification finds %s',async reason=>{
    if (reason!=='unbound-user') store.upsertIdentityLink({connectionId,feishuUserId:'tenant-user',authUserId:admin.authUserId},admin)
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const code='verification-failure'
    const event=store.queueEvent({connectionId,approvalCode,instanceCode:code,applicantFeishuUserId:''})
    store.claimEvent(event.id)
    store.markEventResult(event.id,new Error('legacy app event after cutover; blocked'),{retryable:false})
    const failure=store.listTerminalImportFailures(admin)[0]!
    const before=db.prepare('select * from seal_feishu_events where id=?').get(event.id)
    vi.mocked(api.getApprovalInstance).mockResolvedValue({instance_code:reason==='different-instance'?'other':code,
      approval_code:reason==='different-approval'?'other':approvalCode,status:reason==='not-approved'?'PENDING':'APPROVED',
      user_id:reason==='missing-user'?'':'tenant-user',start_time:String(cutoverAtMs+60*60_000)})
    await request(server).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(409)
    expect(db.prepare('select * from seal_feishu_events where id=?').get(event.id)).toEqual(before)
    expect((db.prepare('select count(*) as n from seal_cases').get() as {n:number}).n).toBe(0)
    expect(api.downloadAttachment).not.toHaveBeenCalled()
  })

  it('does not let another user resolve an unassigned cutover failure',async()=>{
    await request(server).post(`/internal/feishu/promote/${connectionId}`).set('x-trada-internal-token',internalToken).send(promotion()).expect(200)
    const event=store.queueEvent({connectionId,approvalCode,instanceCode:'unassigned',applicantFeishuUserId:''})
    store.claimEvent(event.id)
    store.markEventResult(event.id,new Error('legacy app event after cutover; blocked'),{retryable:false})
    const failure=store.listTerminalImportFailures(admin)[0]!
    repository.provisionPlatformUserProfile('other',{username:'other',displayName:'Other'})
    const other=await testServers.listen(createApp(repository,{authOverride:{authUserId:'other',username:'other',displayName:'Other'},feishuImporter:importer,internalPlatformToken:internalToken}))
    await request(other).post(`/api/feishu/import-failures/${failure.id}/retry`).send({expectedUpdatedAt:failure.updatedAt}).expect(404)
    expect(api.getApprovalInstance).not.toHaveBeenCalled()
  })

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
      {name:'before',raw:String(cutoverAtMs-60*60_000),status:'queued',owner:'legacy-app'},
      {name:'equal',raw:String(cutoverAtMs),status:'blocked',owner:null},
      {name:'seconds',raw:String(Math.floor((cutoverAtMs+60*60_000)/1000)),status:'blocked',owner:null},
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
    expect(store.recordUnboundApprovalIfNeeded(input(canonicalCode))).toContain('未通过本次审批的身份核验')
    const sharedConnection=importer.sharedIdentityConnections()[0]!
    store.applySharedIdentity(sharedConnection,{tenantKey,authUserId:'admin',userId:'tenant-user',displayName:'示例用户',status:'active',version:1},admin)
    expect(store.recordUnboundApprovalIfNeeded(input(canonicalCode))).toBe(false)
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toBe(false)
    store.invalidateSharedIdentity(sharedConnection,'tenant-user')
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toContain('未通过本次审批的身份核验')
    store.applySharedIdentity(sharedConnection,{tenantKey,authUserId:'admin',userId:'tenant-user',displayName:'示例用户',status:'active',version:2},admin)
    store.close()
    store=createFeishuStore(path,repository,'synthetic-encryption-secret')
    expect(store.recordUnboundApprovalIfNeeded(input(legacyCode))).toContain('未通过本次审批的身份核验')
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
    }).expect(200)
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
