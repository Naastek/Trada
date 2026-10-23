import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ExternalLink } from 'lucide-react'
import { Button, ButtonLink } from '@trada/ui/controls'
import { Modal, Section, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'

type Connection = {module:'seal'|'expenses';connectionId:string;tenantKey:string;name:string;enabled:boolean}
type Capability = {module:Connection['module'];connectionId:string;selfBindAllowed:boolean;reason?:'admin_managed'|'missing_permissions'|'unavailable'}
type Identity = {tenantKey:string;displayName:string;status:'active'|'revoked';version:number}
type IdentityStatus = {enabled:boolean;connections:Connection[];identities:Identity[]}
const disabledStatus:IdentityStatus={enabled:false,connections:[],identities:[]}
function assertResponseOk(response:Response){
  if(response.status===401)notifySessionRevoked()
  if(!response.ok)throw new Error('settings unavailable')
}
function parseCapabilities(value:unknown,module:Connection['module']):Capability[]{
  if(!value||typeof value!=='object')throw new Error('invalid capability response')
  const result=value as {enabled?:unknown;connections?:unknown}
  if(typeof result.enabled!=='boolean'||!Array.isArray(result.connections))throw new Error('invalid capability response')
  return result.connections.map((entry:unknown)=>{
    if(!entry||typeof entry!=='object')throw new Error('invalid connection capability')
    const item=entry as Record<string,unknown>
    if(typeof item.connectionId!=='string'||typeof item.selfBindAllowed!=='boolean'||(item.reason!==undefined&&!['admin_managed','missing_permissions','unavailable'].includes(String(item.reason))))throw new Error('invalid connection capability')
    return {module,connectionId:item.connectionId,selfBindAllowed:result.enabled===true&&item.selfBindAllowed===true,reason:item.reason as Capability['reason']}
  })
}
const capabilityKey=(module:Connection['module'],connectionId:string)=>`${module}:${connectionId}`

/** Personal identity lives in the identity service; module settings remain module-owned. */
export function FeishuSettingsDialog({ open, onClose, navigate = (href) => window.location.assign(href), canContinue = () => true }: {
  open: boolean
  onClose: () => void
  navigate?: (href: string) => void
  canContinue?: () => boolean
}) {
  const visible = useRef(open)
  const mounted = useRef(false)
  const inFlight = useRef(false)
  const continuation = useRef(canContinue)
  useLayoutEffect(() => { visible.current = open; continuation.current = canContinue })
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  const isCurrent = useCallback(() => mounted.current && visible.current && continuation.current(), [])

  const [links,setLinks]=useState<string[]>([])
  const [status,setStatus]=useState<IdentityStatus>(disabledStatus)
  const [capabilities,setCapabilities]=useState<Capability[]>([])
  const [loading,setLoading]=useState(true)
  const [error,setError]=useState(false)
  const [mutationError,setMutationError]=useState('')
  const [busy,setBusy]=useState(false)
  const [attempt,setAttempt]=useState(0)
  const {confirm,confirmDialog}=useConfirmDialog()
  useEffect(()=>{
    if(!open)return
    const controller=new AbortController();let active=true
    const timeout=window.setTimeout(()=>controller.abort(),15000)
    const get=async(path:string)=>{
      const response=await fetch(path,{credentials:'include',signal:controller.signal,cache:'no-store'})
      if (controller.signal.aborted || !isCurrent()) throw new Error('settings read cancelled')
      assertResponseOk(response)
      const result: unknown = await response.json()
      if (controller.signal.aborted || !isCurrent()) throw new Error('settings read cancelled')
      return result
    }
    async function load(){
      setLoading(true);setError(false);setLinks([]);setStatus(disabledStatus);setCapabilities([])
      try{
        const result=await get('/trada/passauth/api/auth/me') as {account?:{status?:string;mustChangePassword?:boolean;isPlatformAdmin?:boolean;grants?:{moduleKey:string;enabled:boolean}[]}|null}
        const account=result.account
        if(account===null)notifySessionRevoked()
        if(!account || account.status!=='active' || account.mustChangePassword)throw new Error('session unavailable')
        const allowed=['seal','expenses'].filter(key=>account.isPlatformAdmin===true || account.grants?.some(grant=>grant.moduleKey===key&&grant.enabled))
        let identities=await get('/trada/passauth/api/passauth/feishu-identities') as IdentityStatus
        let discovered:Capability[]=[]
        if(identities.enabled===true){
          // Discover only granted modules' connection metadata, never business data or credentials.
          const responses=await Promise.all(allowed.map(module=>get(`/trada/${module}/api/identity-connections`)))
          discovered=responses.flatMap((response,index)=>parseCapabilities(response,allowed[index] as Connection['module']))
          identities=await get('/trada/passauth/api/passauth/feishu-identities') as IdentityStatus
        }
        if(active){setLinks(allowed);setCapabilities(discovered);setStatus(identities.enabled===true?{...identities,connections:identities.connections.filter(c=>allowed.includes(c.module))}:disabledStatus)}
      }catch{if(active)setError(true)}
      finally{window.clearTimeout(timeout);if(active)setLoading(false)}
    }
    void load()
    return()=>{active=false;window.clearTimeout(timeout);controller.abort()}
  },[open,attempt,isCurrent])
  async function mutate(path:string,body:unknown){
    const response=await fetch(path,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)})
    if(!isCurrent())throw new Error('settings mutation no longer current')
    assertResponseOk(response)
    const result = await response.json() as {authorizeHref?:string}
    if(!isCurrent())throw new Error('settings mutation no longer current')
    return result
  }
  async function bind(connection:Connection,identity?:Identity){
    if (inFlight.current || !isCurrent()) return
    inFlight.current = true
    setBusy(true);setMutationError('')
    try{
      // Module ownership and permissions may have changed while the dialog was open.
      const response=await fetch(`/trada/${connection.module}/api/identity-connections`,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(15000)})
      if (!isCurrent()) return
      assertResponseOk(response)
      const current=parseCapabilities(await response.json(),connection.module)
      if (!isCurrent()) return
      setCapabilities(previous=>[...previous.filter(item=>item.module!==connection.module),...current])
      if(!current.some(item=>item.connectionId===connection.connectionId&&item.selfBindAllowed)){
        setMutationError('当前连接已不能自行绑定，请刷新设置或联系管理员。')
        return
      }
      const result=await mutate('/trada/passauth/api/passauth/feishu-identities/bind',{module:connection.module,connectionId:connection.connectionId,version:identity?.version??0})
      if (!isCurrent()) return
      const id=encodeURIComponent(connection.connectionId)
      const expected=connection.module==='seal'?`/trada/seal/api/identity-connections/${id}/authorize`:`/trada/expenses/api/feishu/oauth/authorize?connectionId=${id}`
      if(result.authorizeHref!==expected)throw new Error('invalid authorization destination')
      navigate(result.authorizeHref)
    }catch{if(isCurrent())setMutationError('暂时无法开始绑定，请刷新后重试。')}
    finally{inFlight.current=false;if(isCurrent())setBusy(false)}
  }
  async function revoke(identity:Identity){
    if (inFlight.current || !isCurrent()) return
    inFlight.current = true
    if(!await confirm({title:'解除共享飞书绑定？',message:'Seal 和 Expenses 将停止使用这个组织的共享身份。',impact:['已提交审批和用印记录保持原归属。'],confirmLabel:'解除绑定'})){inFlight.current=false;return}
    if(!isCurrent()){inFlight.current=false;return}
    setBusy(true);setMutationError('')
    try{await mutate(`/trada/passauth/api/passauth/feishu-identities/${encodeURIComponent(identity.tenantKey)}/revoke`,{version:identity.version});if(isCurrent())setAttempt(value=>value+1)}
    catch{if(isCurrent())setMutationError('绑定状态已变化或暂时无法解除，请刷新后重试。')}
    finally{inFlight.current=false;if(isCurrent())setBusy(false)}
  }
  const tenants=[...new Set([...status.connections.map(c=>c.tenantKey),...status.identities.map(i=>i.tenantKey)])]
  const capabilityByConnection=new Map(capabilities.map(item=>[capabilityKey(item.module,item.connectionId),item]))
  return createPortal(<>
    <Modal open={open} onClose={()=>{if(!busy)onClose()}} title="飞书设置">
      {loading?<LoadingState message="正在检查可用设置…"/>:error?<ErrorState message="暂时无法读取可用设置，请重试。" action={<Button onClick={()=>setAttempt(value=>value+1)}>重试</Button>}/>:<>
        <div className="stack stack--compact">
        {status.enabled?<Section title="个人飞书身份" description="同一飞书组织的身份可供已开通的应用使用。">
          {tenants.map(tenant=>{
            const allConnections=status.connections.filter(c=>c.tenantKey===tenant)
            const connections=allConnections.filter(c=>c.enabled)
            const identity=status.identities.find(i=>i.tenantKey===tenant)
            const source=connections.find(c=>capabilityByConnection.get(capabilityKey(c.module,c.connectionId))?.selfBindAllowed)
            const blocked=connections.map(c=>capabilityByConnection.get(capabilityKey(c.module,c.connectionId))?.reason)
            const statusText=identity?.status==='active'?`已绑定：${identity.displayName}`:identity?.status==='revoked'?'已解除共享绑定':'尚未共享绑定'
            const reason=blocked.includes('admin_managed')?'该组织的飞书身份由管理员配置，不能自行重新绑定。':blocked.includes('missing_permissions')?'当前账号缺少应用绑定所需权限，请联系管理员。':'当前组织暂无可自行绑定的连接，请联系管理员。'
            return <div key={tenant} className="trada-section__header" aria-label={allConnections[0]?.name??'已有组织绑定'}>
              <div className="trada-section__heading"><strong>{allConnections[0]?.name??'已有组织绑定'}</strong><p className="muted">{statusText}</p>{identity?.status!=='active'&&!source?<p className="muted">{reason}</p>:null}</div>
              <div className="trada-section__actions">{identity?.status==='active'?<Button variant="danger" disabled={busy} onClick={()=>void revoke(identity)}>解除共享绑定</Button>:source?<Button disabled={busy} onClick={()=>void bind(source,identity)}>{identity?'重新绑定飞书账号':'绑定飞书账号'}</Button>:null}</div>
            </div>
          })}
          {!tenants.length?<EmptyState message="暂无可绑定的飞书组织，请联系管理员核实应用连接。"/>:null}
        </Section>:<p className="muted">个人账号绑定目前分别保存在 Seal 和 Expenses，尚未合并为一次绑定。</p>}
        {mutationError?<ErrorState message={mutationError}/>:null}
        {links.length?<Section title="应用内设置">
          <div className="trada-section__actions">
          {links.includes('seal')?<ButtonLink href={status.enabled?'/trada/seal/?view=feishu':'/trada/seal/?feishuAccount=1'} icon={<ExternalLink aria-hidden="true" size={14}/>}>{status.enabled?'Seal 应用设置':'Seal 飞书账号'}</ButtonLink>:null}
          {links.includes('expenses')?<ButtonLink href="/trada/expenses/?view=feishu" icon={<ExternalLink aria-hidden="true" size={14}/>}>{status.enabled?'Expenses 报销设置':'Expenses 飞书账号与报销设置'}</ButtonLink>:null}
          </div>
        </Section>:<EmptyState message="当前账号没有可用的飞书模块设置。"/>}
        </div>
      </>}
    </Modal>
    {confirmDialog}
  </>,document.body)
}
