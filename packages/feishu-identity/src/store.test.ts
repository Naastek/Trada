import { afterEach, describe, expect, it, vi } from 'vitest'
import { chmodSync, existsSync, linkSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { createFeishuIdentityStore } from './store.js'
import { importLegacyIdentities, type LegacyIdentityEvidence } from './migration.js'
import type { IdentityConnection, VerifiedIdentityProof } from './types.js'

const expense:IdentityConnection={module:'expenses',connectionId:'expense-a',appId:'app-expense',tenantKey:'tenant-a',name:'合成组织',enabled:true}
const seal:IdentityConnection={...expense,module:'seal',connectionId:'seal-a',appId:'app-seal'}
const proof:VerifiedIdentityProof={...expense,idType:'user_id',userId:'tenant-user-a',displayName:'合成用户',verification:'oauth-user-info'}
const cleanups:Array<()=>void>=[]
function fixture(){const dir=mkdtempSync(join(tmpdir(),'trada-identity-test-'));const path=join(dir,'identity.sqlite');const store=createFeishuIdentityStore(path);cleanups.push(()=>{try{store.close()}catch{};rmSync(dir,{recursive:true,force:true})});return{store,path}}
afterEach(()=>{for(const cleanup of cleanups.splice(0).reverse())cleanup()})

describe('independent shared Feishu identity store',()=>{
  it('refuses missing production storage without creating a replacement',()=>{
    const dir=mkdtempSync(join(tmpdir(),'trada-identity-existing-'));cleanups.push(()=>rmSync(dir,{recursive:true,force:true}))
    const path=join(dir,'identity.sqlite')
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('禁止自动重建')
    expect(existsSync(path)).toBe(false)
  })
  it('requires private single-link production storage and keeps revocations after restart',()=>{
    const {store,path}=fixture();store.record('account-a',proof);store.revoke('account-a','tenant-a',1);store.close()
    chmodSync(path,0o644)
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('权限')
    chmodSync(path,0o600)
    const alias=`${path}.alias`;symlinkSync(path,alias)
    expect(()=>createFeishuIdentityStore(alias,{requireExisting:true})).toThrow('权限')
    rmSync(alias);linkSync(path,alias)
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('权限')
    rmSync(alias)
    const reopened=createFeishuIdentityStore(path,{requireExisting:true});cleanups.push(()=>reopened.close())
    expect(reopened.get('account-a','tenant-a')).toMatchObject({status:'revoked',version:2})
  })
  it('does not repair missing production schema or recreate its marker',()=>{
    const {store,path}=fixture();store.close();chmodSync(path,0o600)
    const db=new DatabaseSync(path);db.exec('drop table feishu_identity_binding_intents');db.close()
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('禁止自动修补')
    const check=new DatabaseSync(path);expect(check.prepare("select name from sqlite_master where name='feishu_identity_binding_intents'").get()).toBeUndefined();check.close()
  })
  it('cannot create an empty replacement when the checked production file disappears before SQLite opens',async()=>{
    const {store,path}=fixture();store.close();chmodSync(path,0o600)
    vi.resetModules()
    vi.doMock('node:fs',async(importOriginal)=>{
      const actual=await importOriginal<typeof import('node:fs')>()
      return {...actual,lstatSync:(...args: unknown[])=>{
        const info=Reflect.apply(actual.lstatSync,actual,args)
        if (args[0]===path && (args[1] as {bigint?:boolean}|undefined)?.bigint) rmSync(path)
        return info
      }}
    })
    try {
      const isolated=await import('./store.js')
      expect(()=>isolated.createFeishuIdentityStore(path,{requireExisting:true})).toThrow(/open|missing|缺失/i)
      expect(existsSync(path)).toBe(false)
    } finally { vi.doUnmock('node:fs');vi.resetModules() }
  })
  it('rejects foreign triggers and weakened identity constraints before accepting production traffic',()=>{
    const {store,path}=fixture();store.close();chmodSync(path,0o600)
    const db=new DatabaseSync(path)
    db.exec("create trigger foreign_identity_writer after insert on feishu_person_identities begin select 1; end")
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('禁止自动修补')
    db.exec('drop trigger foreign_identity_writer')
    const tableSql=String(db.prepare("select sql from sqlite_schema where name='feishu_person_identities'").get()!.sql)
    db.exec('drop table feishu_person_identities')
    db.exec(tableSql.replace(', unique(tenant_key,user_id)',''))
    db.close()
    expect(()=>createFeishuIdentityStore(path,{requireExisting:true})).toThrow('禁止自动修补')
  })
  it('reuses one verified tenant user across different applications, never across tenants',()=>{
    const {store}=fixture();store.record('account-a',proof)
    const result=store.resolve('account-a',[seal,{...seal,connectionId:'other',tenantKey:'tenant-b'}])
    expect(result[0].identity?.userId).toBe(proof.userId)
    expect(result[1].identity).toBeNull()
    expect(store.resolve('account-b',[seal])[0].identity).toBeNull()
  })
  it('rejects app-scoped and unknown identifiers rather than guessing from the old field name',()=>{
    const {store}=fixture()
    expect(()=>store.record('account-a',{...proof,idType:'open_id'} as unknown as VerifiedIdentityProof)).toThrow('已验证身份')
    expect(()=>store.record('account-a',{...proof,tenantKey:''})).toThrow('组织')
    expect(store.list('account-a')).toEqual([])
  })
  it('keeps both sides unchanged when another account claims the same tenant identity',()=>{
    const {store}=fixture();const original=store.record('account-a',proof)
    expect(()=>store.record('account-b',proof)).toThrow('冲突')
    expect(store.get('account-a',proof.tenantKey)).toEqual(original)
    expect(store.list('account-b')).toEqual([])
    expect(()=>store.record('account-a',{...proof,userId:'other'})).toThrow('冲突')
  })
  it('imports verified legacy evidence idempotently while leaving unknown legacy links untouched',()=>{
    const {store}=fixture()
    const entries:LegacyIdentityEvidence[]=[{authUserId:'account-a',legacyLinkId:'verified-expense',idType:'user_id',verifiedTenantKey:'tenant-a',proof},{authUserId:'account-b',legacyLinkId:'old-seal',idType:'unknown'}]
    expect(importLegacyIdentities(store,entries).map(r=>r.action)).toEqual(['import','needs-evidence'])
    expect(store.list('account-a')).toEqual([])
    importLegacyIdentities(store,entries,'apply')
    expect(importLegacyIdentities(store,entries,'apply').map(r=>r.action)).toEqual(['already-present','needs-evidence'])
    expect(store.list('account-b')).toEqual([])
  })
  it('does not let migration reactivate revoked identities or resolve conflicts',()=>{
    const {store}=fixture();store.record('account-a',proof);store.revoke('account-a','tenant-a',1)
    const plan=importLegacyIdentities(store,[{authUserId:'account-a',legacyLinkId:'old',idType:'user_id',verifiedTenantKey:'tenant-a',proof}],'apply')
    expect(plan[0].action).toBe('conflict');expect(store.get('account-a','tenant-a')?.status).toBe('revoked')
  })
  it('detects conflicting evidence inside one import batch before writing either claim',()=>{
    const {store}=fixture()
    const entry:LegacyIdentityEvidence={authUserId:'account-a',legacyLinkId:'old-a',idType:'user_id',verifiedTenantKey:'tenant-a',proof}
    expect(importLegacyIdentities(store,[entry,{...entry,authUserId:'account-b',legacyLinkId:'old-b'}],'apply').map(r=>r.action)).toEqual(['conflict','conflict'])
    expect(store.list('account-a')).toEqual([])
    expect(store.list('account-b')).toEqual([])
    expect(importLegacyIdentities(store,[entry,{...entry,proof:{...proof,userId:'other'}}],'apply').map(r=>r.action)).toEqual(['conflict','conflict'])
    expect(store.list('account-a')).toEqual([])
  })
  it('deduplicates equivalent evidence and excludes disabled sources from import',()=>{
    const {store}=fixture()
    const entry:LegacyIdentityEvidence={authUserId:'account-a',legacyLinkId:'old',idType:'user_id',verifiedTenantKey:'tenant-a',proof}
    expect(importLegacyIdentities(store,[entry,entry,{...entry,proof:{...proof,enabled:false}}],'apply').map(r=>r.action)).toEqual(['import','already-present','needs-evidence'])
    expect(store.list('account-a')).toHaveLength(1)
  })
  it('requires a current explicit intent plus new verified proof to reactivate after revocation',()=>{
    const {store}=fixture();store.record('account-a',proof)
    expect(()=>store.revoke('account-a','tenant-a',0)).toThrow('变化')
    const revoked=store.revoke('account-a','tenant-a',1)
    expect(revoked.version).toBe(2)
    expect(()=>store.record('account-a',proof)).toThrow('撤销')
    store.prepareBinding('account-a','tenant-a',2)
    expect(store.record('account-a',proof)).toMatchObject({status:'active',version:3})
    expect(()=>store.prepareBinding('account-a','tenant-a',2)).toThrow('变化')
  })
  it('preserves tombstones on reopening; disabling consumption cannot erase shared revocation',()=>{
    const {store,path}=fixture();store.record('account-a',proof);store.revoke('account-a','tenant-a',1);store.close()
    const reopened=createFeishuIdentityStore(path);cleanups.push(()=>reopened.close())
    expect(reopened.resolve('account-a',[seal])[0].identity).toMatchObject({status:'revoked',version:2})
  })
  it('refuses an existing account or business database without adding any tables',()=>{
    const dir=mkdtempSync(join(tmpdir(),'trada-identity-wrong-db-'));cleanups.push(()=>rmSync(dir,{recursive:true,force:true}));const path=join(dir,'business.sqlite')
    const db=new DatabaseSync(path);db.exec('create table accounts(id text primary key)');db.close()
    expect(()=>createFeishuIdentityStore(path)).toThrow('独立数据库')
    const check=new DatabaseSync(path);expect(check.prepare("select name from sqlite_master where type='table'").all()).toEqual([{name:'accounts'}]);check.close()
  })
  it('stores only proof metadata, without copying secrets or application configuration',()=>{
    const {store,path}=fixture();store.record('account-a',{...proof,appSecret:'SYNTHETIC-NOT-FOR-STORAGE',accountOptionId:'SYNTHETIC-RECEIPT'} as VerifiedIdentityProof)
    const db=new DatabaseSync(path)
    const rows=db.prepare('select * from feishu_identity_evidence').all()
    expect(JSON.stringify(rows)).not.toContain('SYNTHETIC')
    expect(rows).toHaveLength(1)
    store.record('account-a',proof)
    expect(db.prepare('select * from feishu_identity_audit').all()).toHaveLength(1)
    db.close()
  })
})
