import { DatabaseSync } from 'node:sqlite'
import { randomUUID } from 'node:crypto'
import { lstatSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { SharedIdentityError, type IdentityConnection, type IdentityModule, type SharedIdentity, type VerifiedIdentityProof } from './types.js'

function field(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200 || /[\u0000-\u001f]/.test(value)) throw new SharedIdentityError(400, `${label}无效`)
  return value.trim()
}
function connection(value: IdentityConnection): IdentityConnection {
  if (!value || !['seal', 'expenses'].includes(value.module) || typeof value.enabled !== 'boolean') throw new SharedIdentityError(400, '应用连接无效')
  return { module: value.module, connectionId: field(value.connectionId, '连接'), appId: field(value.appId, '应用'), tenantKey: field(value.tenantKey, '组织'), name: field(value.name, '组织名称'), enabled: value.enabled }
}
type IdentityRow = { tenant_key: string; auth_user_id: string; user_id: string; display_name: string; status: 'active' | 'revoked'; version: number }
function identity(row: IdentityRow | undefined): SharedIdentity | null {
  return row ? { tenantKey: row.tenant_key, authUserId: row.auth_user_id, userId: row.user_id, displayName: row.display_name, status: row.status, version: row.version } : null
}

function initializeSchema(db: DatabaseSync) {
  db.exec(`pragma foreign_keys=on;
    create table if not exists integration_identity_schema (version integer primary key check(version=1));
    insert or ignore into integration_identity_schema values(1);
    create table if not exists feishu_person_identities (
      tenant_key text not null, auth_user_id text not null, user_id text not null, display_name text not null,
      status text not null check(status in ('active','revoked')), version integer not null,
      primary key(tenant_key,auth_user_id), unique(tenant_key,user_id));
    create table if not exists feishu_identity_connections (
      module text not null, connection_id text not null, app_id text not null, tenant_key text not null,
      name text not null, enabled integer not null, primary key(module,connection_id));
    create table if not exists feishu_identity_evidence (
      tenant_key text not null, auth_user_id text not null, source_module text not null,
      connection_id text not null, app_id text not null, id_type text not null check(id_type='user_id'),
      verified_at text not null, primary key(tenant_key,auth_user_id,source_module,connection_id));
    create table if not exists feishu_identity_audit (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      action text not null, version integer not null, created_at text not null);
    create table if not exists feishu_identity_conflicts (
      id text primary key, auth_user_id text not null, tenant_key text not null,
      source_module text not null, connection_id text not null, created_at text not null);
    create table if not exists feishu_identity_binding_intents (
      tenant_key text not null,auth_user_id text not null,version integer not null,expires_at integer not null,
      primary key(tenant_key,auth_user_id));
  `)
}

/** Writable open that cannot create a replacement if the file disappears. */
export function openExistingFeishuIdentityDatabase(path: string) {
  const before = lstatSync(path, { bigint: true })
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1n || (before.mode & 0o7777n) !== 0o600n || before.uid !== BigInt(process.getuid?.() ?? -1)) {
    throw new SharedIdentityError(503, '共享身份库文件权限无效，请联系管理员核对')
  }
  const db = new DatabaseSync(`${pathToFileURL(path).href}?mode=rw`)
  try {
    const after = lstatSync(path, { bigint: true })
    if (after.dev !== before.dev || after.ino !== before.ino || after.nlink !== 1n || after.mode !== before.mode || after.uid !== before.uid) throw new Error('storage changed while opening')
    return db
  } catch (error) { db.close(); throw error }
}

function validateExistingSchema(db: DatabaseSync) {
  const expected = new DatabaseSync(':memory:')
  try {
    initializeSchema(expected)
    const fingerprint = (database: DatabaseSync) => database.prepare('select type,name,tbl_name,sql from sqlite_schema order by type,name').all().map(row => ({
      ...row, sql: typeof row.sql === 'string' ? row.sql.toLowerCase().replace(/\s+/g, '').replace(/["`\[\]]/g, '') : row.sql,
    }))
    if (JSON.stringify(fingerprint(db)) !== JSON.stringify(fingerprint(expected))) throw new Error('schema mismatch')
    const versions = db.prepare('select version from integration_identity_schema').all()
    const integrity = db.prepare('pragma quick_check').all()
    if (versions.length !== 1 || versions[0].version !== 1 || integrity.length !== 1 || integrity[0].quick_check !== 'ok') throw new Error('invalid identity storage')
  } finally { expected.close() }
}

/** Independent integration database. Never pass the PassAuth or a business database. */
export function createFeishuIdentityStore(path: string, options: { requireExisting?: boolean } = {}) {
  if (options.requireExisting) {
    // Production must never silently replace a lost store and its revocations.
    let info
    try { info = lstatSync(path) } catch { throw new SharedIdentityError(503, '共享身份库缺失，请联系管理员恢复；禁止自动重建') }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || (info.mode & 0o7777) !== 0o600 || info.uid !== process.getuid?.()) {
      throw new SharedIdentityError(503, '共享身份库文件权限无效，请联系管理员核对')
    }
  }
  const db = options.requireExisting ? openExistingFeishuIdentityDatabase(path) : new DatabaseSync(path)
  db.exec('pragma busy_timeout = 5000;')
  if (path !== ':memory:') {
    db.exec('pragma journal_mode = WAL;')
  }
  db.exec('pragma foreign_keys = ON;')
  const existingTables=db.prepare("select name from sqlite_master where type='table'").all() as {name:string}[]
  const ownedTables=new Set(['integration_identity_schema','feishu_person_identities','feishu_identity_connections','feishu_identity_evidence','feishu_identity_audit','feishu_identity_conflicts','feishu_identity_binding_intents'])
  if (existingTables.some(table=>!ownedTables.has(table.name))) {db.close();throw new SharedIdentityError(409,'共享身份必须使用独立数据库，不能复用账号或业务数据库')}
  if (options.requireExisting) {
    try { validateExistingSchema(db) } catch {
      db.close()
      throw new SharedIdentityError(503, '共享身份库结构无效，请联系管理员恢复；禁止自动修补')
    }
  }
  if (!options.requireExisting) initializeSchema(db)
  const get = (authUserId: string, tenantKey: string) => identity(db.prepare('select * from feishu_person_identities where auth_user_id=? and tenant_key=?').get(authUserId,tenantKey) as IdentityRow | undefined)
  function audit(authUserId: string, tenantKey: string, action: string, version: number) {
    db.prepare('insert into feishu_identity_audit values(?,?,?,?,?,?)').run(randomUUID(),authUserId,tenantKey,action,version,new Date().toISOString())
  }
  function transaction<T>(run: () => T): T {
    db.exec('begin immediate')
    try { const result=run(); db.exec('commit'); return result } catch(error) { db.exec('rollback'); throw error }
  }
  function register(input: IdentityConnection) {
    const c=connection(input)
    db.prepare(`insert into feishu_identity_connections values(?,?,?,?,?,?) on conflict(module,connection_id) do update set
      app_id=excluded.app_id,tenant_key=excluded.tenant_key,name=excluded.name,enabled=excluded.enabled`).run(c.module,c.connectionId,c.appId,c.tenantKey,c.name,Number(c.enabled))
    return c
  }
  return {
    get,
    prepareBinding(authUserId:string,tenantKey:string,expectedVersion:number) {
      field(authUserId,'账号');field(tenantKey,'组织')
      const current=get(authUserId,tenantKey)
      if (!Number.isSafeInteger(expectedVersion) || expectedVersion!==(current?.version??0)) throw new SharedIdentityError(409,'共享身份已变化，请刷新后重试')
      db.prepare(`insert into feishu_identity_binding_intents values(?,?,?,?) on conflict(tenant_key,auth_user_id) do update set version=excluded.version,expires_at=excluded.expires_at`).run(tenantKey,authUserId,expectedVersion,Date.now()+10*60_000)
    },
    findByUserId(tenantKey:string,userId:string) {
      return identity(db.prepare('select * from feishu_person_identities where tenant_key=? and user_id=?').get(field(tenantKey,'组织'),field(userId,'飞书用户')) as IdentityRow|undefined)
    },
    resolve(authUserId: string, connections: IdentityConnection[]) {
      field(authUserId,'账号')
      if (!Array.isArray(connections) || connections.length>100) throw new SharedIdentityError(400,'连接数量无效')
      return transaction(() => connections.map(input => { const c=register(input); return { connectionId:c.connectionId,identity:c.enabled?get(authUserId,c.tenantKey):null } }))
    },
    record(authUserId: string, input: VerifiedIdentityProof) {
      field(authUserId,'账号')
      const c=connection(input)
      if (input.idType!=='user_id' || input.verification!=='oauth-user-info' || !c.enabled) throw new SharedIdentityError(400,'缺少可跨应用复用的已验证身份')
      const userId=field(input.userId,'飞书用户'), displayName=field(input.displayName || '飞书用户','飞书名称')
      const result=transaction(() => {
      const current=get(authUserId,c.tenantKey)
      const intent=db.prepare('select version,expires_at from feishu_identity_binding_intents where tenant_key=? and auth_user_id=?').get(c.tenantKey,authUserId) as {version:number;expires_at:number}|undefined
      const explicitRebind=current?.status==='revoked' && intent?.version===current.version && intent.expires_at>Date.now()
      const claimed=db.prepare('select auth_user_id from feishu_person_identities where tenant_key=? and user_id=?').get(c.tenantKey,userId) as {auth_user_id:string}|undefined
      if ((current && current.userId!==userId && !explicitRebind) || (claimed && claimed.auth_user_id!==authUserId)) {
        db.prepare('insert into feishu_identity_conflicts values(?,?,?,?,?,?)').run(randomUUID(),authUserId,c.tenantKey,c.module,c.connectionId,new Date().toISOString())
        return {conflict:true as const}
      }
      if (current?.status==='revoked' && !explicitRebind) throw new SharedIdentityError(409,'该组织的飞书账号绑定已解除，请在左下角个人菜单「飞书账号」中重新绑定')
        register(c)
        if (!current) {
          db.prepare('insert into feishu_person_identities values(?,?,?,?,?,1)').run(c.tenantKey,authUserId,userId,displayName,'active')
          audit(authUserId,c.tenantKey,'verified_binding_created',1)
        } else if (explicitRebind) {
          db.prepare("update feishu_person_identities set user_id=?,display_name=?,status='active',version=version+1 where tenant_key=? and auth_user_id=?").run(userId,displayName,c.tenantKey,authUserId)
          audit(authUserId,c.tenantKey,'verified_binding_reactivated',current.version+1)
        }
        db.prepare(`insert into feishu_identity_evidence values(?,?,?,?,?,'user_id',?) on conflict(tenant_key,auth_user_id,source_module,connection_id) do nothing`).run(c.tenantKey,authUserId,c.module,c.connectionId,c.appId,new Date().toISOString())
        return {identity:get(authUserId,c.tenantKey)!}
      })
      if ('conflict' in result) throw new SharedIdentityError(409,'该组织身份存在冲突，请联系管理员核对；原绑定保持不变')
      return result.identity
    },
    list(authUserId: string) {
      return (db.prepare('select * from feishu_person_identities where auth_user_id=? order by tenant_key').all(authUserId) as IdentityRow[]).map(row=>identity(row)!)
    },
    connections(modules: IdentityModule[]) {
      return (db.prepare('select * from feishu_identity_connections order by module,connection_id').all() as Array<{module:IdentityModule;connection_id:string;app_id:string;tenant_key:string;name:string;enabled:number}>).filter(row=>modules.includes(row.module)).map(row=>({module:row.module,connectionId:row.connection_id,appId:row.app_id,tenantKey:row.tenant_key,name:row.name,enabled:row.enabled===1}))
    },
    revoke(authUserId: string, tenantKey: string, expectedVersion: number) {
      return transaction(() => {
        const current=get(authUserId,field(tenantKey,'组织'))
        if (!current || current.version!==expectedVersion) throw new SharedIdentityError(409,'共享身份已变化，请刷新后重试')
        if(current.status==='revoked') return current
        db.prepare("update feishu_person_identities set status='revoked',version=version+1 where auth_user_id=? and tenant_key=?").run(authUserId,tenantKey)
        audit(authUserId,tenantKey,'binding_revoked',current.version+1)
        return get(authUserId,tenantKey)!
      })
    },
    close(){db.close()},
  }
}
export type FeishuIdentityStore=ReturnType<typeof createFeishuIdentityStore>
