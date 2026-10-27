import {mkdtemp,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {DatabaseSync} from 'node:sqlite'
import request from 'supertest'
import {afterEach,beforeEach,describe,expect,it} from 'vitest'
import {createFeishuIdentityStore,type FeishuIdentityStore} from '@trada/feishu-identity/store'
import {createApp} from '../../server/createApp.js'
import {createRepository,type PlatformRepository} from '../../server/db/repository.js'
import {hashPassword} from '../../server/auth/password.js'
import {createTestServerRegistry} from '../fixtures/testServer.js'

const expense={module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',appId:'expense-app',name:'合成组织',enabled:true}
const seal={...expense,module:'seal',connectionId:'seal-a',appId:'seal-app'}
const proof={...expense,idType:'user_id',userId:'tenant-user',displayName:'合成用户',verification:'oauth-user-info'}
const token='synthetic-identity-test-internal-token'
const servers=createTestServerRegistry()
let directory:string,repository:PlatformRepository,identity:FeishuIdentityStore,userId:string
beforeEach(async()=>{directory=await mkdtemp(join(tmpdir(),'platform-feishu-identity-'));repository=createRepository({sqlitePath:join(directory,'account.sqlite')});identity=createFeishuIdentityStore(join(directory,'identity.sqlite'));userId=repository.createAccount({username:'operator',displayName:'合成用户',passwordHash:hashPassword('synthetic-password')}).id;repository.setModuleGrant(userId,'expenses',true);repository.setModuleGrant(userId,'seal',true)})
afterEach(async()=>{await servers.closeAll();identity.close();repository.close();await rm(directory,{recursive:true,force:true})})
async function session(enabled=true){const app=await servers.listen(createApp(repository,{internalToken:token,...(enabled?{feishuIdentity:identity}:{})}));const agent=request.agent(app);await agent.post('/api/auth/login').send({username:'operator',password:'synthetic-password'}).expect(200);return{agent,app}}
describe('authenticated global Feishu identity boundary',()=>{
  it('reuses one verified binding across granted modules and keeps identity tables outside the account database',async()=>{
    const {agent}=await session()
    await agent.post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof,authUserId:'ignored-foreign-user'}).expect(200)
    const resolved=await agent.post('/internal/passauth/feishu-identities/seal/resolve').set('x-trada-internal-token',token).send({connections:[seal]}).expect(200)
    expect(resolved.body[0].identity).toMatchObject({authUserId:userId,userId:'tenant-user',tenantKey:'tenant-a'})
    const global=await agent.get('/api/passauth/feishu-identities').expect(200)
    expect(global.body.identities).toHaveLength(1)
    const db=new DatabaseSync(join(directory,'account.sqlite'))
    expect(db.prepare("select name from sqlite_master where name like 'feishu_%'").all()).toEqual([]);db.close()
  })
  it('requires a live session, trusted publisher, matching source module and current grant',async()=>{
    const {agent,app}=await session()
    await request(app).post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof}).expect(401)
    await agent.post('/internal/passauth/feishu-identities/expenses/record').send({proof}).expect(401)
    await agent.post('/internal/passauth/feishu-identities/seal/record').set('x-trada-internal-token',token).send({proof}).expect(400)
    repository.setModuleGrant(userId,'expenses',false)
    await agent.post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof}).expect(403)
    expect(identity.list(userId)).toEqual([])
  })
  it('allows only versioned self-service revoke and blocks silent restoration by old proof',async()=>{
    const {agent}=await session();identity.record(userId,proof as never)
    await agent.post('/api/passauth/feishu-identities/tenant-a/revoke').send({version:0}).expect(409)
    await agent.post('/api/passauth/feishu-identities/tenant-a/revoke').send({version:1}).expect(200)
    await agent.post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof}).expect(409)
    const started=await agent.post('/api/passauth/feishu-identities/bind').send({module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',version:2}).expect(200)
    expect(started.body.authorizeHref).toBe('/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant-a')
    await agent.post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof}).expect(200)
    expect(identity.get(userId,'tenant-a')).toMatchObject({status:'active',version:3})
  })
  it('offers only fixed popup authorization routes for a granted connection',async()=>{
    const {agent}=await session()
    identity.resolve(userId,[expense,seal] as never)
    const expenses=await agent.post('/api/passauth/feishu-identities/bind').send({module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',version:0,popup:true,returnUrl:'https://outside.invalid'}).expect(200)
    expect(expenses.body.authorizeHref).toBe('/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant-a&popup=1')
    const sealResult=await agent.post('/api/passauth/feishu-identities/bind').send({module:'seal',connectionId:'seal-a',tenantKey:'tenant-a',version:0,popup:true}).expect(200)
    expect(sealResult.body.authorizeHref).toBe('/trada/seal/api/identity-connections/seal-a/authorize?tenantKey=tenant-a&popup=1')
  })
  it('rejects a stale organization before preparing any shared binding intent',async()=>{
    const {agent}=await session()
    identity.resolve(userId,[expense] as never)
    identity.resolve(userId,[{...expense,tenantKey:'tenant-b'}] as never)
    await agent.post('/api/passauth/feishu-identities/bind').send({module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',version:0,popup:true}).expect(409)
    await agent.post('/api/passauth/feishu-identities/bind').send({module:'expenses',connectionId:'expense-a',version:0,popup:true}).expect(409)
    const db=new DatabaseSync(join(directory,'identity.sqlite'))
    try{expect(db.prepare('select * from feishu_identity_binding_intents').all()).toEqual([])}finally{db.close()}
  })
  it('rechecks account access before resolving an incoming Seal applicant without a browser session',async()=>{
    const {app}=await session();identity.record(userId,proof as never)
    const route='/internal/passauth/feishu-identities/seal/event'
    await request(app).post(route).send({connection:seal,userId:'tenant-user'}).expect(401)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send({connection:seal,userId:'tenant-user'}).expect(200)).body.status).toBe('active')
    repository.setModuleGrant(userId,'seal',false)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send({connection:seal,userId:'tenant-user'}).expect(200)).body.status).toBe('revoked')
  })
  it('verifies a legacy Seal recipient without creating shared identity and blocks revoked or conflicting identities',async()=>{
    const {app}=await session()
    const route='/internal/passauth/feishu-identities/seal/legacy-event'
    const input={tenantKey:'tenant-a',userId:'tenant-user',authUserId:userId}
    await request(app).post(route).send(input).expect(401)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)).body).toEqual({eligible:true})
    expect(identity.list(userId)).toEqual([])
    identity.record(userId,proof as never)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)).body).toEqual({eligible:true})
    identity.revoke(userId,'tenant-a',1)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)).body).toEqual({eligible:false})
    repository.setModuleGrant(userId,'seal',false)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)).body).toEqual({eligible:false})
  })
  it('rejects a legacy recipient when the shared identity or account state conflicts',async()=>{
    const {app}=await session()
    const route='/internal/passauth/feishu-identities/seal/legacy-event'
    const input={tenantKey:'tenant-a',userId:'tenant-user',authUserId:userId}
    identity.record(userId,{...proof,userId:'different-user'} as never)
    expect((await request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)).body).toEqual({eligible:false})
    const db=new DatabaseSync(join(directory,'account.sqlite'))
    db.prepare('update shared_accounts set must_change_password=1 where id=?').run(userId)
    db.close()
    expect((await request(app).post(route).set('x-trada-internal-token',token).send({...input,tenantKey:'tenant-b'}).expect(200)).body).toEqual({eligible:false})
  })
  it.each(['disabled','password-change','missing-grant','claimed-by-another'])('independently rejects a legacy recipient for %s',async reason=>{
    const {app}=await session()
    const route='/internal/passauth/feishu-identities/seal/legacy-event'
    const input={tenantKey:'tenant-a',userId:'tenant-user',authUserId:userId}
    const check=()=>request(app).post(route).set('x-trada-internal-token',token).send(input).expect(200)
    expect((await check()).body).toEqual({eligible:true})
    if (reason==='missing-grant') repository.setModuleGrant(userId,'seal',false)
    if (reason==='claimed-by-another') {
      const other=repository.createAccount({username:'other',displayName:'Other',passwordHash:hashPassword('synthetic-password')}).id
      identity.record(other,proof as never)
    }
    if (reason==='disabled' || reason==='password-change') {
      const db=new DatabaseSync(join(directory,'account.sqlite'))
      if (reason==='disabled') db.prepare("update shared_accounts set status='disabled' where id=?").run(userId)
      if (reason==='password-change') db.prepare('update shared_accounts set must_change_password=1 where id=?').run(userId)
      db.close()
    }
    expect((await check()).body).toEqual({eligible:false})
  })
  it('does not initialize a global identity feature by default',async()=>{
    const {agent}=await session(false)
    expect((await agent.get('/api/passauth/feishu-identities').expect(200)).body).toEqual({enabled:false,connections:[],identities:[]})
    await agent.post('/internal/passauth/feishu-identities/expenses/record').set('x-trada-internal-token',token).send({proof}).expect(503)
    expect(identity.list(userId)).toEqual([])
  })
})
