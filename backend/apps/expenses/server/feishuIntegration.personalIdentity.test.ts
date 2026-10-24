import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, actor, admin, config, fixture } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('shared personal Feishu identity compatibility',()=>{
  const identity={tenantKey:'tenant-1',authUserId:actor.authUserId,userId:'shared-user',displayName:'共享用户',status:'active' as const,version:1}
  function bridge(value:typeof identity|null=identity){return{resolve:vi.fn(async()=>[{connectionId:'primary',identity:value}]),record:vi.fn(async()=>identity)}}
  it('lists a legacy connection without a tenant key for direct OAuth while sharing is disabled',async()=>{
    const {integration,repository,directory}=await fixture()
    try{
      integration.saveConnection({...config(),tenantKey:''},admin)
      const http=request(await testServers.listen(createApp(repository,{authOverride:actor,feishuIntegration:integration,storageDir:join(directory,'uploads')})))
      const available=await http.get('/api/identity-connections').expect(200)
      expect(available.body).toMatchObject({enabled:false,connections:[{connectionId:'primary',tenantKey:'',selfBindAllowed:true}]})
      await http.get('/api/feishu/oauth/authorize').query({connectionId:'primary',popup:'1'}).expect(302)
    }finally{integration.close()}
  })
  it('uses an already verified identity without another OAuth or approval call',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin);await integration.synchronizeSharedIdentity(actor,'synthetic-cookie',bridge())
      expect(integration.identity(actor.authUserId)).toMatchObject({feishuUserId:'shared-user',accountOptionId:'',adminManaged:false})
      expect(integration.setupStatus(actor).ready).toBe(true)
      expect(api.exchangeOauthCode).not.toHaveBeenCalled();expect(api.createInstance).not.toHaveBeenCalled();expect(api.uploadFile).not.toHaveBeenCalled()
    }finally{integration.close()}
  })
  it('retains admin-managed account fields and blocks conflicting local identities',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin)
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge())
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(integration.selfBindingCapability(actor.authUserId,'primary')).toEqual({selfBindAllowed:false,reason:'admin_managed'})
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('rejects direct OAuth after a shared projection hides an administrator-managed binding',async()=>{
    const {integration,api,repository,directory}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge())
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(()=>integration.authorizeUrl(actor)).toThrow('由管理员配置')
      await expect(integration.completeBinding('oauth-code',state,actor)).rejects.toThrow('由管理员配置')
      const http=request(await testServers.listen(createApp(repository,{authOverride:actor,feishuIntegration:integration,storageDir:join(directory,'uploads')})))
      const capability=await http.get('/api/identity-connections').expect(200)
      expect(capability.body.connections).toEqual([expect.objectContaining({connectionId:'primary',selfBindAllowed:false,reason:'admin_managed'})])
      await http.get('/api/feishu/oauth/authorize').query({connectionId:'primary'}).expect(409)
      await http.get('/api/feishu/oauth/callback').query({code:'oauth-code',state}).expect(409)
      expect(api.exchangeOauthCode).not.toHaveBeenCalled()
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('rechecks raw administrator ownership inside the OAuth transaction after a projection conflict',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      api.exchangeOauthCode.mockImplementationOnce(async()=>{
        await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
        await integration.synchronizeSharedIdentity(actor,'',bridge())
        return 'synthetic-access'
      })
      api.getUserInfo.mockResolvedValueOnce({user_id:'oauth-user',name:'OAuth 用户',tenant_key:'tenant-1'})
      await expect(integration.completeBinding('oauth-code',state,actor)).rejects.toThrow('由管理员配置')
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('preserves an administrator mapping if it is written while the shared proof is recording',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      api.exchangeOauthCode.mockResolvedValueOnce('synthetic-access')
      api.getUserInfo.mockResolvedValueOnce({user_id:'oauth-user',name:'OAuth 用户',tenant_key:'tenant-1'})
      let releaseRecord!:()=>void
      let recordStarted!:()=>void
      const started=new Promise<void>(resolve=>{recordStarted=resolve})
      const pending=new Promise<typeof identity>(resolve=>{releaseRecord=()=>resolve({...identity,userId:'oauth-user'})})
      const remoteBridge={resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,userId:'oauth-user'}}]),record:vi.fn(async()=>{recordStarted();return pending})}
      const callback=integration.completeBinding('oauth-code',state,actor,{bridge:remoteBridge,cookie:'synthetic-cookie'})
      await started
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'admin-user',accountOptionId:'bank-option-1'},admin)
      releaseRecord()
      await expect(callback).rejects.toThrow('由管理员配置')
      expect(remoteBridge.record).toHaveBeenCalledTimes(1)
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'admin-user',accountOptionId:'bank-option-1',adminManaged:true})
      await integration.synchronizeSharedIdentity(actor,'',remoteBridge)
      expect(integration.identity(actor.authUserId)).toBeNull()
    }finally{integration.close()}
  })
  it('does not promote an untyped old binding when no verified shared proof exists',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin);await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge(null))
      expect(integration.identity(actor.authUserId)?.feishuUserId).toBe('legacy-user')
    }finally{integration.close()}
  })
  it('keeps revocation blocked after restarting with shared consumption disabled',async()=>{
    const {integration,sqlitePath,repository,api}=await fixture()
    integration.saveConnection(config(),admin);await integration.synchronizeSharedIdentity(actor,'',bridge())
    await integration.synchronizeSharedIdentity(actor,'',{...bridge(),resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,status:'revoked' as const,version:2}}])})
    expect(integration.identity(actor.authUserId)).toBeNull();integration.close()
    const restored=new ExpensesFeishuIntegration(sqlitePath,repository,'test-encryption-key',api)
    try{expect(restored.identity(actor.authUserId)).toBeNull();expect(restored.listIdentityLinks(admin)[0].feishuUserId).toBe('shared-user')}
    finally{restored.close()}
  })
  it('rejects foreign-account proof responses without overwriting old bindings',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin)
      await expect(integration.synchronizeSharedIdentity(actor,'',{...bridge(),resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,authUserId:'foreign-account'}}])})).rejects.toThrow('不匹配')
      expect(integration.listIdentityLinks(admin)).toEqual([])
    }finally{integration.close()}
  })
})
