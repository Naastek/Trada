import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest'
import request from 'supertest'
import type {IdentityConnection,SharedIdentity} from '@trada/feishu-identity'
import {createApp} from './createApp.js'
import {createRepository,type Repository,type SealActor} from './repository.js'
import {createFeishuStore,type FeishuStore} from './feishuStore.js'
import {FeishuApprovalImporter,type FeishuApiClient,type FeishuConnectionConfig} from './feishuIntegration.js'

const connection:IdentityConnection={module:'seal',connectionId:'seal-a',appId:'seal-app',tenantKey:'tenant-a',name:'合成组织',enabled:true}
const operator:SealActor={authUserId:'operator',username:'operator',displayName:'合成经办人'}
const admin:SealActor={authUserId:'admin',username:'admin',displayName:'合成管理员'}
const shared:SharedIdentity={tenantKey:'tenant-a',authUserId:'operator',userId:'tenant-user',displayName:'飞书用户',status:'active',version:1}
let directory:string,repository:Repository,store:FeishuStore
beforeEach(async()=>{directory=await mkdtemp(join(tmpdir(),'seal-shared-identity-'));const path=join(directory,'seal.sqlite');repository=createRepository({sqlitePath:path,storageDir:join(directory,'files')});repository.provisionPlatformUserProfile('admin',{username:'admin',displayName:'合成管理员'});repository.provisionPlatformUserProfile('operator',{username:'operator',displayName:'合成经办人'});repository.setSealRole('admin',{actor:admin,role:'admin'});store=createFeishuStore(path,repository)})
afterEach(async()=>{store.close();repository.close();await rm(directory,{recursive:true,force:true})})
describe('Seal shared identity projection',()=>{
  it.each([operator,admin])('reads disabled legacy metadata alongside shared connections for $username without enabling binding',async(actor)=>{
    const config:FeishuConnectionConfig={id:'legacy',name:'停用旧连接',appId:'legacy-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',enabled:false,approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const sharedConfig:FeishuConnectionConfig={...config,id:'seal-a',name:'共享连接',appId:'seal-app',tenantKey:'tenant-a',enabled:true}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const resolve=vi.fn(async()=>[{connectionId:'seal-a',identity:null}])
    const importer=new FeishuApprovalImporter(repository,store,[config,sharedConfig],api,async b=>b,async b=>b,{resolve,record:vi.fn()})
    const app=createApp(repository,{authOverride:actor,feishuImporter:importer})
    const available=await request(app).get('/api/identity-connections').expect(200)
    expect(available.body.connections).toEqual([
      expect.objectContaining({connectionId:'legacy',enabled:false,selfBindAllowed:false,reason:'unavailable'}),
      expect.objectContaining({connectionId:'seal-a',enabled:true,selfBindAllowed:true}),
    ])
    expect(resolve).toHaveBeenCalledWith('',[expect.objectContaining({connectionId:'seal-a',enabled:true})])
    await request(app).get('/api/bootstrap').expect(200)
    await request(app).get('/api/feishu/import-failures').expect(200)
    await request(app).get('/api/feishu/admin/configuration').expect(actor===admin?200:403)
    await request(app).get('/api/identity-connections/legacy/authorize?popup=1').expect(409)
    await request(app).get('/api/identity-connections/legacy/authorize?tenantKey=wrong').expect(409)
    await request(app).post('/api/feishu/connections/legacy/skip-binding').expect(409)
    expect(()=>importer.approvalDefinitionOptions('legacy')).toThrow('飞书连接已停用')
    expect(api.getApprovalDefinitionOptions).not.toHaveBeenCalled()
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
  })
  it('keeps a legacy connection without a tenant key available to local OAuth when sharing is disabled',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'旧连接',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b)
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    const available=await request(app).get('/api/identity-connections').expect(200)
    expect(available.body).toMatchObject({enabled:false,connections:[{connectionId:'seal-a',tenantKey:'',name:'旧连接',selfBindAllowed:true}]})
    await request(app).get('/api/identity-connections/seal-a/authorize?popup=1').expect(302)
  })
  it('still discovers an empty-tenant legacy connection when shared identity is enabled',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'上海旧连接',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const sharedConfig:FeishuConnectionConfig={...config,id:'seal-b',name:'共享连接',appId:'shared-app',tenantKey:'tenant-a'}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const resolve=vi.fn(async()=>[{connectionId:'seal-b',identity:null}])
    const importer=new FeishuApprovalImporter(repository,store,[config,sharedConfig],api,async b=>b,async b=>b,{resolve,record:vi.fn()})
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    const available=await request(app).get('/api/identity-connections').expect(200)
    expect(available.body).toMatchObject({enabled:true,connections:[
      {connectionId:'seal-a',tenantKey:'',name:'上海旧连接',selfBindAllowed:true},
      {connectionId:'seal-b',tenantKey:'tenant-a',name:'共享连接',selfBindAllowed:true},
    ]})
    expect(importer.sharedIdentityConnections()).toEqual([expect.objectContaining({connectionId:'seal-b',tenantKey:'tenant-a'})])
    expect(resolve).toHaveBeenCalledWith('',[expect.objectContaining({connectionId:'seal-b',tenantKey:'tenant-a'})])
    await request(app).get('/api/identity-connections/seal-a/authorize?popup=1').expect(302)
    await request(app).get('/api/identity-connections/seal-a/authorize?tenantKey=tenant-a').expect(409)
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
  })
  it('rejects an expected tenant mismatch before generating OAuth state or contacting Feishu',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const resolve=vi.fn(async()=>[{connectionId:'seal-a',identity:null}])
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve,record:vi.fn()})
    const authorize=vi.spyOn(importer,'authorizeUrl')
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    await request(app).get('/api/identity-connections/seal-a/authorize?tenantKey=wrong').expect(409)
    await request(app).get('/api/identity-connections/seal-a/authorize?tenantKey=').expect(409)
    await request(app).get('/api/identity-connections/seal-a/authorize?tenantKey=x&tenantKey=y').expect(409)
    expect(authorize).not.toHaveBeenCalled()
    expect(resolve).not.toHaveBeenCalled()
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
    expect(store.listIdentityLinks(operator)).toEqual([])
    const valid=await request(app).get('/api/identity-connections/seal-a/authorize?tenantKey=tenant-a&popup=1').expect(302)
    expect(new URL(valid.headers.location).searchParams.get('client_id')).toBe('seal-app')
    expect(authorize).toHaveBeenCalledTimes(1)
    await request(app).get('/api/identity-connections/seal-a/authorize?popup=1').expect(302)
  })
  it('uses signed popup state for same-origin callback notification without exposing OAuth credentials',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(async()=> 'synthetic-access'),getUserInfo:vi.fn(async()=>({user_id:'tenant-user',tenant_key:'tenant-a',name:'飞书用户'}))}
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve:vi.fn(),record:vi.fn(async()=>shared)})
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    const started=await request(app).get('/api/identity-connections/seal-a/authorize?popup=1').expect(302)
    const state=new URL(started.headers.location).searchParams.get('state')!
    expect(importer.isPopupBindingState('seal-a',state)).toBe(true)
    expect(importer.isPopupBindingState('seal-a',`${state}tampered`)).toBe(false)
    const callback=`/api/integrations/feishu/seal-a/oauth/callback?code=synthetic-code&state=${encodeURIComponent(state)}`
    const completed=await request(app).get(callback).expect(200)
    expect(completed.headers['cache-control']).toBe('no-store')
    expect(completed.text).toContain('data-connection-id="seal-a" data-status="connected"')
    expect(completed.text).toContain('<script src="/trada/seal/api/identity-popup.js" defer></script>')
    expect(completed.text).not.toMatch(/<script>/)
    const script=await request(app).get('/api/identity-popup.js').expect(200)
    expect(script.headers['content-type']).toMatch(/javascript/)
    expect(script.text).toContain("window.opener?.postMessage({ type: 'trada:feishu-oauth-popup'")
    expect(completed.text).not.toContain('synthetic-code')
    expect(completed.text).not.toContain('synthetic-access')
    vi.mocked(api.exchangeOauthCode).mockRejectedValueOnce(new Error('synthetic failed exchange'))
    const failed=await request(app).get(callback).expect(200)
    expect(failed.text).toContain('data-status="error"')
    expect(failed.text).not.toContain('synthetic failed exchange')
  })
  it('shows the fixed shared user ID error in the OAuth popup without writing identity or leaking credentials',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(async()=> 'synthetic-access'),getUserInfo:vi.fn(async()=>({open_id:'app-scoped-user',tenant_key:'tenant-a',name:'飞书用户'}))}
    const record=vi.fn()
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve:vi.fn(async()=>[{connectionId:'seal-a',identity:null}]),record})
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    const started=await request(app).get('/api/identity-connections/seal-a/authorize?popup=1').expect(302)
    const state=new URL(started.headers.location).searchParams.get('state')!
    const callback=`/api/integrations/feishu/seal-a/oauth/callback?code=synthetic-code&state=${encodeURIComponent(state)}`
    const completed=await request(app).get(callback).expect(200)
    expect(completed.text).toContain('data-status="error" data-error-code="FEISHU_SHARED_USER_ID_REQUIRED"')
    expect(completed.text).toContain('飞书身份验证未完成，请联系系统管理员检查飞书应用权限后重试。')
    expect(completed.text).not.toContain('synthetic-code')
    expect(completed.text).not.toContain('synthetic-access')
    expect(completed.text).not.toContain('synthetic-only')
    const script=await request(app).get('/api/identity-popup.js').expect(200)
    expect(script.text).toContain('errorCode')
    expect(script.text).toContain('FEISHU_SHARED_USER_ID_REQUIRED')
    expect(record).not.toHaveBeenCalled()
    expect(store.listIdentityLinks(operator)).toEqual([])
  })
  it('reports current-user binding eligibility without exposing identity data',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const bridge={resolve:vi.fn(async()=>[{connectionId:'seal-a',identity:null}]),record:vi.fn()}
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,bridge)
    const app=createApp(repository,{authOverride:operator,feishuImporter:importer})
    const allowed=await request(app).get('/api/identity-connections').expect(200)
    expect(allowed.headers['cache-control']).toBe('no-store')
    expect(allowed.body.connections).toEqual([expect.objectContaining({connectionId:'seal-a',selfBindAllowed:true})])
    expect(JSON.stringify(allowed.body)).not.toContain('tenant-user')
    repository.setPermissionOverrides('operator',{overrides:[{key:'case.finalize',effect:'deny'}],actor:admin})
    const denied=await request(app).get('/api/identity-connections').expect(200)
    expect(denied.body.connections).toEqual([expect.objectContaining({connectionId:'seal-a',selfBindAllowed:false,reason:'missing_permissions'})])
  })
  it('uses a verified shared identity without changing local sealing permissions',()=>{
    store.applySharedIdentity(connection,shared,operator)
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).toBe('bound')
    expect(repository.getProfileByAuthUserId('operator')?.role).toBe('operator')
    expect(store.listIdentityLinks(operator)[0].feishuUserId).toBe('tenant-user')
  })
  it('does not use global identity to grant missing execution permission',()=>{
    repository.setPermissionOverrides('operator',{overrides:[{key:'case.finalize',effect:'deny'}],actor:admin})
    store.applySharedIdentity(connection,shared,operator)
    expect(store.listIdentityLinks(operator)).toEqual([])
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).not.toBe('bound')
  })
  it('keeps legacy binding bytes when a shared proof conflicts',()=>{
    store.upsertIdentityLink({connectionId:'seal-a',feishuUserId:'legacy-user',authUserId:'operator'},admin)
    store.applySharedIdentity(connection,shared,operator)
    expect(store.listIdentityLinks(operator)[0].feishuUserId).toBe('legacy-user')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).not.toBe('bound')
  })
  it('does not resurrect a revoked projection when the feature is disabled after restart',()=>{
    store.applySharedIdentity(connection,shared,operator);store.applySharedIdentity(connection,{...shared,status:'revoked',version:2},operator);store.close()
    store=createFeishuStore(join(directory,'seal.sqlite'),repository)
    expect(store.listIdentityLinks(operator)[0].feishuUserId).toBe('tenant-user')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).not.toBe('bound')
  })
  it('requires a newly verified projection before local rebinding can restore access',()=>{
    store.applySharedIdentity(connection,shared,operator)
    store.applySharedIdentity(connection,{...shared,status:'revoked',version:2},operator)
    const input={connectionId:'seal-a',feishuUserId:'tenant-user',authUserId:'operator'}
    expect(()=>store.upsertIdentityLink(input,operator,{selfService:true})).toThrow('飞书账号绑定已变更')
    expect(store.listIdentityLinks(operator)[0].feishuUserId).toBe('tenant-user')
    store.applySharedIdentity(connection,{...shared,version:3},operator)
    expect(store.upsertIdentityLink(input,operator,{selfService:true}).authUserId).toBe('operator')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).toBe('bound')
  })
  it('invalidates only the matching shared projection when the canonical identity disappears',()=>{
    store.upsertIdentityLink({connectionId:'legacy',feishuUserId:'tenant-user',authUserId:'operator'},admin)
    store.applySharedIdentity(connection,shared,operator)
    store.invalidateSharedIdentity({...connection,tenantKey:'foreign'},'tenant-user')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).toBe('bound')
    store.invalidateSharedIdentity(connection,'tenant-user')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).not.toBe('bound')
    expect(store.listBindingStatuses([{id:'legacy',name:'旧连接'}],operator)[0].status).toBe('bound')
  })
  it('does not let a local admin reassign a blocked shared identity',()=>{
    store.applySharedIdentity(connection,shared,operator)
    store.applySharedIdentity(connection,{...shared,status:'revoked',version:2},operator)
    expect(()=>store.upsertIdentityLink({connectionId:'seal-a',feishuUserId:'tenant-user',authUserId:'admin'},admin)).toThrow('飞书账号绑定已变更')
    expect(store.listIdentityLinks(operator)[0].authUserId).toBe('operator')
  })
  it('refreshes the revoked local projection after a newly verified OAuth callback',async()=>{
    store.applySharedIdentity(connection,shared,operator)
    store.applySharedIdentity(connection,{...shared,status:'revoked',version:2},operator)
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(async()=> 'synthetic-access'),getUserInfo:vi.fn(async()=>({user_id:'tenant-user',tenant_key:'tenant-a',name:'飞书用户'}))}
    const record=vi.fn(async()=>({...shared,version:3}))
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve:vi.fn(),record})
    const state=new URL(importer.authorizeUrl('seal-a',operator)).searchParams.get('state')!
    expect((await importer.completeBinding('seal-a','synthetic-code',state,operator,'synthetic-cookie')).authUserId).toBe('operator')
    expect(record).toHaveBeenCalledWith('synthetic-cookie',expect.objectContaining({tenantKey:'tenant-a',idType:'user_id',userId:'tenant-user'}))
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).toBe('bound')
    expect(api.downloadAttachment).not.toHaveBeenCalled()
    expect(repository.getProfileByAuthUserId('operator')?.role).toBe('operator')
  })
  it('rejects an open_id-only OAuth response for a tenant in shared mode without saving a local link',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(async()=> 'synthetic-access'),getUserInfo:vi.fn(async()=>({open_id:'app-scoped-user',tenant_key:'tenant-a',name:'飞书用户'}))}
    const record=vi.fn()
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve:vi.fn(),record})
    const state=new URL(importer.authorizeUrl('seal-a',operator)).searchParams.get('state')!
    await expect(importer.completeBinding('seal-a','synthetic-code',state,operator)).rejects.toThrow('user_id')
    expect(record).not.toHaveBeenCalled()
    expect(store.listIdentityLinks(operator)).toEqual([])
  })
  it('keeps open_id-only OAuth binding for a tenant when shared mode is disabled',async()=>{
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(async()=> 'synthetic-access'),getUserInfo:vi.fn(async()=>({open_id:'app-scoped-user',tenant_key:'tenant-a',name:'飞书用户'}))}
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b)
    const state=new URL(importer.authorizeUrl('seal-a',operator)).searchParams.get('state')!
    expect((await importer.completeBinding('seal-a','synthetic-code',state,operator)).feishuUserId).toBe('app-scoped-user')
  })
  it('blocks a previously shared applicant when the trusted background lookup returns no identity',async()=>{
    store.applySharedIdentity(connection,shared,operator)
    const config:FeishuConnectionConfig={id:'seal-a',name:'合成组织',appId:'seal-app',appSecret:'synthetic-only',verificationToken:'synthetic-only',tenantKey:'tenant-a',approvalCode:'synthetic',oauthRedirectUrl:'https://seal.test/callback',fields:{company:'company',stampTypes:'stamps',reason:'reason',attachments:'files'},companyOptions:{},stampOptions:{}}
    const api:FeishuApiClient={subscribeApproval:vi.fn(),getApprovalDefinitionOptions:vi.fn(),getApprovalInstance:vi.fn(async()=>({status:'APPROVED',approval_code:'synthetic',user_id:'tenant-user',form:'[]'})),downloadAttachment:vi.fn(),exchangeOauthCode:vi.fn(),getUserInfo:vi.fn()}
    const resolveEvent=vi.fn(async()=>null)
    const importer=new FeishuApprovalImporter(repository,store,[config],api,async b=>b,async b=>b,{resolve:vi.fn(),record:vi.fn(),resolveEvent})
    await expect(importer.importEvent('seal-a',{header:{token:'synthetic-only'},event:{status:'APPROVED',approval_code:'synthetic',instance_code:'synthetic-instance'}})).rejects.toThrow('必须且只能选择一个公司主体')
    expect(resolveEvent).toHaveBeenCalledWith(expect.objectContaining({tenantKey:'tenant-a'}),'tenant-user')
    expect(store.listBindingStatuses([{id:'seal-a',name:'合成组织'}],operator)[0].status).not.toBe('bound')
    expect(api.downloadAttachment).not.toHaveBeenCalled()
    expect(repository.listCases(admin)).toEqual([])
  })
})
