import type { VerifiedIdentityProof } from './types.js'
import type { FeishuIdentityStore } from './store.js'

/** Offline, explicit import only. Old field names and display names are not proof. */
export interface LegacyIdentityEvidence {
  authUserId:string
  legacyLinkId:string
  proof?:VerifiedIdentityProof
  verifiedTenantKey?:string
  idType:'user_id'|'open_id'|'union_id'|'unknown'
}
export function planLegacyIdentityImport(store:FeishuIdentityStore,entries:LegacyIdentityEvidence[]) {
  const accountClaims=new Map<string,Set<string>>(),userClaims=new Map<string,Set<string>>()
  const supported=(entry:LegacyIdentityEvidence)=>Boolean(entry.proof && entry.idType==='user_id' && entry.proof.idType==='user_id' && entry.proof.verification==='oauth-user-info' && entry.proof.enabled && entry.verifiedTenantKey && entry.proof.tenantKey===entry.verifiedTenantKey)
  const add=(claims:Map<string,Set<string>>,key:string,value:string)=>{const values=claims.get(key)??new Set<string>();values.add(value);claims.set(key,values)}
  for(const entry of entries) if(supported(entry)) {
    const p=entry.proof!
    add(accountClaims,JSON.stringify([p.tenantKey,entry.authUserId]),p.userId)
    add(userClaims,JSON.stringify([p.tenantKey,p.userId]),entry.authUserId)
  }
  const planned=new Set<string>()
  return entries.map(entry=>{
    const p=entry.proof
    if (!p || !supported(entry)) return {entry,action:'needs-evidence' as const}
    const accountKey=JSON.stringify([p.tenantKey,entry.authUserId])
    if (accountClaims.get(accountKey)!.size>1 || userClaims.get(JSON.stringify([p.tenantKey,p.userId]))!.size>1) return {entry,action:'conflict' as const}
    const current=store.get(entry.authUserId,p.tenantKey),claimed=store.findByUserId(p.tenantKey,p.userId)
    if (current?.status==='revoked' || current && current.userId!==p.userId || claimed && claimed.authUserId!==entry.authUserId) return {entry,action:'conflict' as const}
    const exists=current || planned.has(accountKey)
    planned.add(accountKey)
    return {entry,action:exists?'already-present' as const:'import' as const}
  })
}
export function importLegacyIdentities(store:FeishuIdentityStore,entries:LegacyIdentityEvidence[],mode:'dry-run'|'apply'='dry-run') {
  const plan=planLegacyIdentityImport(store,entries)
  if(mode==='apply') for(const item of plan) if(item.action==='import')store.record(item.entry.authUserId,item.entry.proof!)
  return plan
}
