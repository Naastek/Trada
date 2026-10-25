import type { DatabaseSync } from 'node:sqlite'
import type { FeishuIdentityLink } from '../shared/types.js'
import type { SealCredentialDao } from './sealFeishuCredentialDao.js'

type LinkRow={id:string;connection_id:string;feishu_user_id:string;feishu_user_name:string;
  auth_user_id:string;created_at:string;updated_at:string}
type LookupDeps={
  db:DatabaseSync
  credentialDao:SealCredentialDao
  projectionState():{ready:boolean;validated:boolean}
  connection(id:string):{tenantKey:string;appId:string}|null
  mapLink(row:LinkRow):FeishuIdentityLink
}

export function mapSealFeishuLink(row:LinkRow):FeishuIdentityLink {
  return {id:row.id,connectionId:row.connection_id,feishuUserId:row.feishu_user_id,
    feishuUserName:row.feishu_user_name,authUserId:row.auth_user_id,
    createdAt:row.created_at,updatedAt:row.updated_at}
}

export function createSealFeishuApplicantLookup(deps:LookupDeps) {
  const {db,credentialDao,mapLink}=deps
  const rowFor=(connectionId:string,feishuUserId:string)=>db.prepare(
    'select * from seal_feishu_identity_links where connection_id=? and feishu_user_id=?',
  ).get(connectionId.trim(),feishuUserId.trim()) as LinkRow|undefined
  function sharedLinkAllowed(row:LinkRow) {
    const state=deps.projectionState()
    if (!state.ready) return true
    const shared=db.prepare('select * from seal_shared_identity_projection where connection_id=? and auth_user_id=?')
      .get(row.connection_id,row.auth_user_id) as {status:string;user_id:string;tenant_key:string;app_id:string}|undefined
    if (!shared) return true
    if (!state.validated) return false
    const c=deps.connection(row.connection_id)
    const active=credentialDao.canonicalActive(row.connection_id)
    return shared.status==='active' && shared.user_id===row.feishu_user_id &&
      (!c || ((active?.tenantKey??c.tenantKey)===shared.tenant_key && (active?.appId??c.appId)===shared.app_id))
  }
  function findLink(connectionId:string,feishuUserId:string) {
    const row=rowFor(connectionId,feishuUserId)
    return row && sharedLinkAllowed(row)?mapLink(row):null
  }
  function findApplicantLink(connectionId:string,approvalCode:string,instanceCode:string,feishuUserId:string) {
    const row=rowFor(connectionId,feishuUserId)
    if (!row) return null
    const active=credentialDao.canonicalActive(connectionId)
    if (!active) return sharedLinkAllowed(row)?mapLink(row):null
    const owner=credentialDao.owner({connectionId,tenantKey:active.tenantKey,approvalCode,instanceCode})
    if (!owner) return null
    if (owner.ownerAppId!==active.appId) return sharedLinkAllowed(row)?mapLink(row):null
    const state=deps.projectionState()
    if (!state.ready || !state.validated) return null
    const shared=db.prepare('select * from seal_shared_identity_projection where connection_id=? and auth_user_id=?')
      .get(connectionId,row.auth_user_id) as {status:string;user_id:string;tenant_key:string;app_id:string}|undefined
    return shared?.status==='active' && shared.user_id===feishuUserId && shared.tenant_key===active.tenantKey &&
      shared.app_id===active.appId?mapLink(row):null
  }
  return {findLink,findApplicantLink,sharedLinkAllowed}
}
