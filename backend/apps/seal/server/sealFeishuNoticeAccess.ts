import type { FeishuStore } from './feishuStoreContracts.js'
import type { SealActor } from './repository.js'

type VerifyLegacyRecipient=(input:{tenantKey:string;userId:string;authUserId:string})=>Promise<boolean>

export async function listFeishuNotices(store:FeishuStore,actor:SealActor,verify:VerifyLegacyRecipient|undefined,options?:{includeAcknowledged?:boolean;allowPartial?:boolean;onPartial?:()=>void}) {
  const visible=store.listTerminalImportFailures(actor,options)
  if (verify) {
    const known=new Set(visible.map(item=>item.id))
    const candidates=store.listTerminalImportFailures(actor,{...options,legacyOfflineCandidates:true}).filter(item=>!known.has(item.id))
    const proofs=new Map<string,NonNullable<ReturnType<FeishuStore['legacyOfflineNotice']>>>()
    for (const item of candidates) {
      const proof=store.legacyOfflineNotice(item.id,actor.authUserId)
      if (proof) proofs.set(JSON.stringify(proof),proof)
    }
    const verified=new Map<string,boolean>(),entries=[...proofs.entries()]
    for (let i=0;i<entries.length;i+=4) {
      const group=entries.slice(i,i+4)
      const results=await Promise.allSettled(group.map(([,proof])=>verify(proof)))
      for (const [index,result] of results.entries()) {
        if (result.status==='rejected') {
          if (!options?.allowPartial) throw result.reason
          options.onPartial?.()
          console.warn('Seal 线下审批通知身份核验暂不可用')
        } else verified.set(group[index]![0],result.value)
      }
    }
    for (const item of candidates) {
      const proof=store.legacyOfflineNotice(item.id,actor.authUserId)
      if (proof && verified.get(JSON.stringify(proof))) visible.push(item)
    }
  }
  return [...visible,...store.listBlockedVerifiedFailures(actor,options)]
}

export async function acknowledgeFeishuNotice(store:FeishuStore,failureId:string,actor:SealActor,verify:VerifyLegacyRecipient|undefined) {
  const proof=store.legacyOfflineNotice(failureId,actor.authUserId)
  const verified=Boolean(proof && verify && await verify(proof) && JSON.stringify(proof)===JSON.stringify(store.legacyOfflineNotice(failureId,actor.authUserId)))
  return store.acknowledgeBlockedVerifiedFailure(failureId,actor) ?? store.acknowledgeImportFailure(failureId,actor,verified)
}
