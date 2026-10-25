import { createHmac, timingSafeEqual } from 'node:crypto'
import { HttpError } from './httpError.js'
import type { FeishuConnectionConfig } from './feishuIntegrationTypes.js'

const textValue=(value:unknown)=>typeof value==='string'?value.trim():''
function safeEqual(left:string,right:string) {
  const a=Buffer.from(left)
  const b=Buffer.from(right)
  return a.length===b.length && timingSafeEqual(a,b)
}

export function sealFeishuAuthorizeUrl(connection:FeishuConnectionConfig,authUserId:string,credentialContext:string,popup=false,requestUserIdScope=false) {
  const payload=Buffer.from(JSON.stringify({v:2,issuer:'trada.seal.feishu.oauth',purpose:'bind-identity',
    authUserId,connectionId:connection.id,appId:connection.appId,redirectUri:connection.oauthRedirectUrl,
    credentialContext,...(popup?{popup:true}:{}),exp:Date.now()+10*60_000})).toString('base64url')
  const signature=createHmac('sha256',connection.appSecret).update(`seal-feishu-oauth-v2\0${payload}`).digest('base64url')
  const url=new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize')
  url.searchParams.set('client_id',connection.appId)
  url.searchParams.set('redirect_uri',connection.oauthRedirectUrl)
  url.searchParams.set('state',`${payload}.${signature}`)
  if (requestUserIdScope) url.searchParams.set('scope','contact:user.employee_id:readonly')
  return url.toString()
}

export function parseSealFeishuBindingState(connection:FeishuConnectionConfig,credentialContext:string,state:string) {
  const [payload,signature]=state.split('.')
  const expected=createHmac('sha256',connection.appSecret).update(`seal-feishu-oauth-v2\0${payload??''}`).digest('base64url')
  if (!payload || !signature || !safeEqual(signature,expected)) throw new HttpError(401,'飞书绑定状态校验失败')
  let parsed:{v?:unknown;issuer?:unknown;purpose?:unknown;authUserId?:unknown;connectionId?:unknown;
    appId?:unknown;redirectUri?:unknown;credentialContext?:unknown;exp?:unknown;popup?:unknown}
  try {parsed=JSON.parse(Buffer.from(payload,'base64url').toString('utf8')) as typeof parsed}
  catch {throw new HttpError(401,'飞书绑定状态校验失败')}
  if (!parsed || typeof parsed!=='object') throw new HttpError(401,'飞书绑定状态校验失败')
  if (typeof parsed.exp!=='number' || parsed.exp<Date.now()) throw new HttpError(401,'飞书绑定已过期')
  if (parsed.v!==2 || parsed.issuer!=='trada.seal.feishu.oauth' || parsed.purpose!=='bind-identity' ||
      textValue(parsed.connectionId)!==connection.id || textValue(parsed.appId)!==connection.appId ||
      textValue(parsed.redirectUri)!==connection.oauthRedirectUrl || parsed.credentialContext!==credentialContext)
    throw new HttpError(401,'飞书绑定状态与当前主体不匹配')
  return parsed
}
