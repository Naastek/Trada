import { SharedIdentityError, type IdentityBridge, type IdentityModule } from './types.js'

export function createIdentityBridge(options: { module: IdentityModule; baseUrl: string; internalToken: string; fetchImpl?: typeof fetch }): IdentityBridge {
  const send=async<T>(cookie: string, action: string, body: unknown):Promise<T>=>{
    let response:Response
    try {
      response=await (options.fetchImpl??fetch)(new URL(`/internal/passauth/feishu-identities/${options.module}/${action}`,options.baseUrl),{
        method:'POST',headers:{'content-type':'application/json','x-trada-internal-token':options.internalToken,cookie},body:JSON.stringify(body),signal:AbortSignal.timeout(5000),redirect:'error',
      })
    }catch{throw new SharedIdentityError(503,'共享飞书身份暂时不可用，请稍后重试')}
    if(!response.ok)throw new SharedIdentityError(response.status===401||response.status===403||response.status===409?response.status:503,'共享飞书身份校验失败，请刷新后重试')
    return response.json() as Promise<T>
  }
  return {resolve:(cookie,connections)=>send(cookie,'resolve',{connections}),record:(cookie,proof)=>send(cookie,'record',{proof}),resolveEvent:(connection,userId)=>send('','event',{connection,userId})}
}
