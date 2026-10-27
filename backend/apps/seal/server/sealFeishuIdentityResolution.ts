import type { IdentityBridge, IdentityConnection } from '@trada/feishu-identity'
import type { FeishuConnectionConfig } from './feishuIntegrationTypes.js'
import type { FeishuStore } from './feishuStoreContracts.js'
import type { Repository } from './repository.js'
import { HttpError } from './httpError.js'

export async function resolveSharedApplicant(input: {
  bridge?: IdentityBridge
  connection: FeishuConnectionConfig
  active: FeishuConnectionConfig
  identityConnection: () => IdentityConnection
  userId: string
  store: FeishuStore
  repository: Repository
  validateCurrentSource: () => void
}): Promise<(()=>Promise<void>)|undefined> {
  const {bridge,connection,active,userId,store,repository,validateCurrentSource}=input
  if (!bridge?.resolveEvent || !connection.tenantKey || !userId || connection.appId!==active.appId) return undefined
  const c=input.identityConnection()
  const shared=await bridge.resolveEvent(c,userId)
  if (shared) {
    const profile=repository.getProfileByAuthUserId(shared.authUserId)
    store.applySharedIdentity(c,shared,{authUserId:shared.authUserId,username:profile?.username??'',displayName:profile?.displayName??''})
  } else store.invalidateSharedIdentity(c,userId)
  validateCurrentSource()
  if (!shared || shared.status!=='active') return undefined
  return async()=>{
    const current=await bridge.resolveEvent!(c,userId)
    if (!current || current.status!=='active' || current.tenantKey!==shared.tenantKey || current.userId!==userId ||
        current.authUserId!==shared.authUserId || current.version!==shared.version) {
      store.invalidateSharedIdentity(c,userId)
      throw new HttpError(409,'飞书申请人的共享身份或账号状态已变更')
    }
    validateCurrentSource()
  }
}
