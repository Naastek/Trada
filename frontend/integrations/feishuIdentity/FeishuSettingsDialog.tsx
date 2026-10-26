import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { MoreHorizontal } from 'lucide-react'
import { Button } from '@trada/ui/controls'
import { FloatingAction, FloatingPopover } from '@trada/ui/floating'
import { CollapsiblePanel, Modal, Panel, Section, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import type { FeishuSettingsRequest } from './index'
import { notifyFeishuIdentityChanged } from './identityChanges'

type Connection = {module:'seal'|'expenses';connectionId:string;tenantKey:string;name:string;enabled:boolean}
type Capability = Connection & {selfBindAllowed:boolean;verifyOwnIdentityAllowed:boolean;reason?:'admin_managed'|'missing_permissions'|'unavailable'}
type Identity = {tenantKey:string;displayName:string;status:'active'|'revoked';version:number}
type IdentityStatus = {enabled:boolean;connections:Connection[];identities:Identity[]}
const disabledStatus:IdentityStatus={enabled:false,connections:[],identities:[]}
function assertResponseOk(response:Response){
  if(response.status===401)notifySessionRevoked()
  if(!response.ok)throw new Error('settings unavailable')
}
function parseCapabilities(value:unknown,module:Connection['module']):{enabled:boolean;connections:Capability[]}{
  if(!value||typeof value!=='object')throw new Error('invalid capability response')
  const result=value as {enabled?:unknown;connections?:unknown}
  if(typeof result.enabled!=='boolean'||!Array.isArray(result.connections))throw new Error('invalid capability response')
  return {enabled:result.enabled,connections:result.connections.map((entry:unknown)=>{
    if(!entry||typeof entry!=='object')throw new Error('invalid connection capability')
    const item=entry as Record<string,unknown>
    if(typeof item.connectionId!=='string'||typeof item.selfBindAllowed!=='boolean'||(item.verifyOwnIdentityAllowed!==undefined&&typeof item.verifyOwnIdentityAllowed!=='boolean')||(item.reason!==undefined&&!['admin_managed','missing_permissions','unavailable'].includes(String(item.reason)))||typeof item.tenantKey!=='string'||typeof item.name!=='string'||typeof item.enabled!=='boolean')throw new Error('invalid connection capability')
    return {module,connectionId:item.connectionId,tenantKey:typeof item.tenantKey==='string'?item.tenantKey:'',name:typeof item.name==='string'?item.name:'',enabled:item.enabled!==false,selfBindAllowed:item.enabled!==false&&item.selfBindAllowed===true,verifyOwnIdentityAllowed:result.enabled===true&&item.enabled!==false&&item.verifyOwnIdentityAllowed===true,reason:item.reason as Capability['reason']}
  })}
}
const capabilityKey=(module:Connection['module'],connectionId:string)=>`${module}:${connectionId}`

/** Personal identity lives in the identity service; module settings remain module-owned. */
export function FeishuSettingsDialog({ open, onClose, request, navigate, canContinue = () => true, presentation = 'dialog' }: {
  open: boolean
  onClose: () => void
  request?: FeishuSettingsRequest
  navigate?: (href: string) => void
  canContinue?: () => boolean
  presentation?: 'dialog' | 'page'
}) {
  const visible = useRef(open)
  const generation = useRef(0)
  const lastOpen = useRef(open)
  const mounted = useRef(false)
  const inFlight = useRef(false)
  const popupCleanup = useRef<(() => void) | null>(null)
  const continuation = useRef(canContinue)
  useLayoutEffect(() => { if(lastOpen.current!==open){generation.current++;lastOpen.current=open} visible.current = open; continuation.current = canContinue })
  useLayoutEffect(() => { mounted.current = true; return () => { mounted.current = false } }, [])
  useEffect(() => () => { popupCleanup.current?.(); popupCleanup.current = null }, [])
  useEffect(() => { if (!open) { popupCleanup.current?.(); popupCleanup.current = null } }, [open])
  const isCurrent = useCallback(() => mounted.current && visible.current && continuation.current(), [])
  const isCurrentGeneration = (value:number) => isCurrent() && generation.current===value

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
      setLoading(true);setError(false);setStatus(disabledStatus);setCapabilities([])
      try{
        const result=await get('/trada/passauth/api/auth/me') as {account?:{status?:string;mustChangePassword?:boolean;isPlatformAdmin?:boolean;grants?:{moduleKey:string;enabled:boolean}[]}|null}
        const account=result.account
        if(account===null)notifySessionRevoked()
        if(!account || account.status!=='active' || account.mustChangePassword)throw new Error('session unavailable')
        const allowed=['seal','expenses'].filter(key=>account.isPlatformAdmin===true || account.grants?.some(grant=>grant.moduleKey===key&&grant.enabled))
        let identities=await get('/trada/passauth/api/passauth/feishu-identities') as IdentityStatus
        let discovered:Capability[]=[]
        {
          // Discover only granted modules' connection metadata, including when shared identity is disabled.
          const responses=await Promise.all(allowed.map(module=>get(`/trada/${module}/api/identity-connections`)))
          const parsed=responses.map((response,index)=>parseCapabilities(response,allowed[index] as Connection['module']))
          if(parsed.some(item=>item.enabled!==identities.enabled))throw new Error('identity mode mismatch')
          discovered=parsed.flatMap(item=>item.connections)
        }
        if(identities.enabled===true){
          identities=await get('/trada/passauth/api/passauth/feishu-identities') as IdentityStatus
        }
        if(active){setCapabilities(discovered);setStatus(identities.enabled===true?{...identities,connections:identities.connections.filter(c=>allowed.includes(c.module))}:disabledStatus)}
      }catch{if(active)setError(true)}
      finally{window.clearTimeout(timeout);if(active)setLoading(false)}
    }
    void load()
    return()=>{active=false;window.clearTimeout(timeout);controller.abort()}
  },[open,attempt,isCurrent])
  useEffect(() => {
    if (!open || presentation !== 'page') return
    const refresh = () => { if (isCurrent()) setAttempt(value => value + 1) }
    window.addEventListener('trada:feishu-identity-changed', refresh)
    return () => window.removeEventListener('trada:feishu-identity-changed', refresh)
  }, [open, presentation, isCurrent])
  async function mutate(path:string,body:unknown, currentGeneration=generation.current){
    const response=await fetch(path,{method:'POST',credentials:'include',headers:{'content-type':'application/json'},body:JSON.stringify(body),redirect:'error',signal:AbortSignal.timeout(15000)})
    if(!isCurrentGeneration(currentGeneration))throw new Error('settings mutation no longer current')
    assertResponseOk(response)
    const result = await response.json() as {authorizeHref?:string}
    if(!isCurrentGeneration(currentGeneration))throw new Error('settings mutation no longer current')
    return result
  }
  async function bind(connection:Connection,identity?:Identity){
    if (inFlight.current || !isCurrent()) return
    const currentGeneration=generation.current
    const sharedBinding=status.enabled&&Boolean(connection.tenantKey)
    // The blank window must be created in the click task, before any awaited request.
    const popup=window.open('', '_blank', 'popup,width=560,height=720')
    if (!popup) { setMutationError('浏览器阻止了授权弹窗，请允许弹窗后重试。'); return }
    popupCleanup.current?.()
    let settled=false
    const cleanup=()=>{window.removeEventListener('message',onMessage);window.clearInterval(closeWatch);if(!popup.closed)popup.close()}
    const onMessage=(event:MessageEvent)=>{
      if (event.origin!==window.location.origin || event.source!==popup || !event.data || typeof event.data!=='object') return
      const data=event.data as Record<string,unknown>
      if (data.type!=='trada:feishu-oauth-popup'||data.module!==connection.module||data.connectionId!==connection.connectionId||!['connected','error'].includes(String(data.status))) return
      settled=true;popupCleanup.current=null;cleanup()
      if (!isCurrentGeneration(currentGeneration)) return
      if(data.status==='error'){
        setMutationError(connection.module==='seal' && data.errorCode==='FEISHU_SHARED_USER_ID_REQUIRED'
          ? '飞书身份验证未完成，请联系管理员检查飞书应用权限后重试。'
          : '飞书授权未完成，请重试。')
        return
      }
      void (async()=>{
        try{
          const path=sharedBinding?'/trada/passauth/api/passauth/feishu-identities':connection.module==='seal'?'/trada/seal/api/bootstrap':'/trada/expenses/api/feishu/status'
          const response=await fetch(path,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(15000)})
          if(!isCurrentGeneration(currentGeneration))return
          assertResponseOk(response)
          const current=await response.json() as IdentityStatus & {feishuBindings?:Array<{connectionId:string;status:string}>}
          if(!isCurrentGeneration(currentGeneration))return
          const confirmed=sharedBinding
            ? current.enabled===true&&current.identities?.some(item=>item.tenantKey===connection.tenantKey&&item.status==='active')
            : connection.module==='seal'
              ? current.feishuBindings?.some(item=>item.connectionId===connection.connectionId&&item.status==='bound')
              : current.identities?.some(item=>(item as unknown as {connectionId?:string}).connectionId===connection.connectionId)
          if(!confirmed)throw new Error('binding was not confirmed')
          setAttempt(value=>value+1)
          notifyFeishuIdentityChanged(sharedBinding?{tenantKey:connection.tenantKey}:{tenantKey:connection.tenantKey,module:connection.module})
          request?.onConnected?.()
        }catch{if(isCurrentGeneration(currentGeneration))setMutationError('授权状态尚未确认，请刷新后重试。')}
      })()
    }
    const closeWatch=window.setInterval(()=>{
      if(!popup.closed||settled)return
      settled=true;popupCleanup.current=null;cleanup()
      if(isCurrentGeneration(currentGeneration))setMutationError('授权窗口已关闭，可以重新绑定。')
    },500)
    window.addEventListener('message',onMessage)
    popupCleanup.current=cleanup
    inFlight.current = true
    setBusy(true);setMutationError('')
    try{
      // Module ownership and permissions may have changed while the dialog was open.
      const response=await fetch(`/trada/${connection.module}/api/identity-connections`,{credentials:'include',cache:'no-store',signal:AbortSignal.timeout(15000)})
      if (!isCurrentGeneration(currentGeneration)) { popupCleanup.current=null; cleanup(); return }
      assertResponseOk(response)
      const currentResponse=parseCapabilities(await response.json(),connection.module)
      if (!isCurrentGeneration(currentGeneration)) { popupCleanup.current=null; cleanup(); return }
      if(currentResponse.enabled!==status.enabled)throw new Error('identity mode changed')
      const current=currentResponse.connections
      setCapabilities(previous=>[...previous.filter(item=>item.module!==connection.module),...current])
      if(!current.some(item=>item.connectionId===connection.connectionId&&item.tenantKey===connection.tenantKey&&(item.selfBindAllowed||(sharedBinding&&item.verifyOwnIdentityAllowed)))){
        popupCleanup.current=null;cleanup()
        setMutationError('当前连接已不能自行绑定，请刷新设置或联系管理员。')
        return
      }
      const id=encodeURIComponent(connection.connectionId)
      const tenantQuery=sharedBinding?`tenantKey=${encodeURIComponent(connection.tenantKey)}&`:''
      const expected=connection.module==='seal'?`/trada/seal/api/identity-connections/${id}/authorize?${tenantQuery}popup=1`:`/trada/expenses/api/feishu/oauth/authorize?connectionId=${id}&${tenantQuery}popup=1`
      let authorizeHref=expected
      if(sharedBinding){
        const result=await mutate('/trada/passauth/api/passauth/feishu-identities/bind',{module:connection.module,connectionId:connection.connectionId,tenantKey:connection.tenantKey,version:identity?.version??0,popup:true},currentGeneration)
        if (!isCurrentGeneration(currentGeneration)) { popupCleanup.current=null; cleanup(); return }
        if(result.authorizeHref!==expected)throw new Error('invalid authorization destination')
        authorizeHref=result.authorizeHref
      }
      if(popup.closed)throw new Error('authorization window closed')
      if(navigate)navigate(authorizeHref)
      else popup.location.assign(new URL(authorizeHref,window.location.origin).href)
    }catch{popupCleanup.current=null;cleanup();if(isCurrentGeneration(currentGeneration))setMutationError('暂时无法开始绑定，请刷新后重试。')}
    finally{inFlight.current=false;if(isCurrentGeneration(currentGeneration))setBusy(false)}
  }
  async function revoke(identity:Identity){
    if (inFlight.current || !isCurrent()) return
    const currentGeneration=generation.current
    inFlight.current = true
    if(!await confirm({title:'解除共享飞书绑定？',message:'Seal 和 Expenses 将停止使用这个组织的共享身份。',impact:['已提交审批和用印记录保持原归属。'],confirmLabel:'解除绑定'})){inFlight.current=false;return}
    if(!isCurrentGeneration(currentGeneration)){inFlight.current=false;return}
    setBusy(true);setMutationError('')
    try{await mutate(`/trada/passauth/api/passauth/feishu-identities/${encodeURIComponent(identity.tenantKey)}/revoke`,{version:identity.version},currentGeneration);if(isCurrentGeneration(currentGeneration)){setAttempt(value=>value+1);notifyFeishuIdentityChanged({tenantKey:identity.tenantKey})}}
    catch{if(isCurrentGeneration(currentGeneration))setMutationError('绑定状态已变化或暂时无法解除，请刷新后重试。')}
    finally{inFlight.current=false;if(isCurrentGeneration(currentGeneration))setBusy(false)}
  }
  const target=status.connections.find(c=>c.connectionId===request?.connectionId&&(!request.module||c.module===request.module))
  const targetTenant=request?.tenantKey??target?.tenantKey
  const tenants=[...new Set([...status.connections.map(c=>c.tenantKey),...status.identities.map(i=>i.tenantKey)])].sort((left,right)=>Number(right===targetTenant)-Number(left===targetTenant))
  const legacyConnections=status.enabled?capabilities.filter(c=>!c.tenantKey):[]
  const capabilityByConnection=new Map(capabilities.map(item=>[capabilityKey(item.module,item.connectionId),item]))
  const IdentityContainer=presentation==='page'?Panel:Section
  const content = <>
      {loading?<LoadingState message="正在检查可用设置…"/>:error?<ErrorState message="暂时无法读取可用设置，请重试。" action={<Button onClick={()=>setAttempt(value=>value+1)}>重试</Button>}/>:<>
        <div className="stack stack--compact">
        {status.enabled?<IdentityContainer title={presentation==='page'?'我的飞书账号':'个人飞书身份'}>
          {tenants.map(tenant=>{
            const allConnections=status.connections.filter(c=>c.tenantKey===tenant)
            const connections=allConnections.filter(c=>c.enabled)
            const identity=status.identities.find(i=>i.tenantKey===tenant)
            const preferred=connections.find(c=>c.connectionId===request?.connectionId&&(!request.module||c.module===request.module))
            const candidates=[preferred,...connections].filter((c):c is Connection=>Boolean(c))
            const source=candidates.find(c=>capabilityByConnection.get(capabilityKey(c.module,c.connectionId))?.selfBindAllowed)??candidates.find(c=>capabilityByConnection.get(capabilityKey(c.module,c.connectionId))?.verifyOwnIdentityAllowed)
            const verifyOnly=source&&!capabilityByConnection.get(capabilityKey(source.module,source.connectionId))?.selfBindAllowed
            const blocked=connections.map(c=>capabilityByConnection.get(capabilityKey(c.module,c.connectionId))?.reason)
            const statusText=identity?.status==='active'?`已绑定：${identity.displayName}`:identity?.status==='revoked'?'已解除共享绑定':'尚未共享绑定'
            const reason=blocked.includes('admin_managed')?'该组织的飞书身份由管理员配置，不能自行重新绑定。':blocked.includes('missing_permissions')?'当前账号缺少应用绑定所需权限，请联系管理员。':'当前组织暂无可自行绑定的连接，请联系管理员。'
            const organizationName=allConnections[0]?.name??'已有组织绑定'
            const modules=[...new Set(connections.map(connection=>connection.module==='seal'?'用印归档':'费用报销'))]
            return <div key={tenant} className="trada-section__header feishu-identity-row" aria-label={organizationName}>
              <div className="trada-section__heading feishu-identity-row__body"><strong>{organizationName}</strong>{tenant===targetTenant?<span className="muted">当前选择的组织</span>:null}<span>{statusText}</span>{modules.length?<span className="muted">用于：{modules.join('、')}</span>:null}{identity?.status!=='active'&&!source?<p className="muted">{reason}</p>:null}</div>
              <div className="trada-section__actions">{identity?.status==='active'?<IdentityActions name={organizationName} disabled={busy} onReconnect={source?()=>void bind(source,identity):undefined} reconnectLabel={verifyOnly?'验证我的飞书身份':'重新连接飞书账号'} onRevoke={()=>void revoke(identity)}/>:source?<Button disabled={busy} onClick={()=>void bind(source,identity)}>{verifyOnly?'验证我的飞书身份':identity?'重新绑定飞书账号':'绑定飞书账号'}</Button>:null}</div>
            </div>
          })}
          {!tenants.length?<EmptyState message="暂无可绑定的飞书组织，请联系管理员核实应用连接。"/>:null}
        </IdentityContainer>:<IdentityContainer title="个人飞书账号">
          <p className="muted">当前按应用分别绑定飞书账号。</p>
          {capabilities.map(connection=><div key={capabilityKey(connection.module,connection.connectionId)} className="trada-section__header">
            <div className="trada-section__heading"><strong>{connection.name}</strong><p className="muted">{connection.module==='seal'?'Seal':'Expenses'} 独立绑定</p>{!connection.selfBindAllowed?<p className="muted">{connection.reason==='admin_managed'?'该连接由管理员配置，不能自行绑定。':connection.reason==='missing_permissions'?'当前账号缺少绑定权限，请联系管理员。':'该连接目前不可自行绑定。'}</p>:null}</div>
            {connection.selfBindAllowed?<div className="trada-section__actions"><Button disabled={busy} onClick={()=>void bind(connection)}>连接飞书账号</Button></div>:null}
          </div>)}
          {!capabilities.length?<EmptyState message="暂无可绑定的飞书连接，请联系管理员核实应用设置。"/>:null}
        </IdentityContainer>}
        {legacyConnections.length?<CollapsiblePanel title="原有飞书连接" hint={`${legacyConnections.length} 个连接`} defaultOpen={legacyConnections.some(connection=>connection.connectionId===request?.connectionId&&(!request.module||request.module===connection.module))}>
          {legacyConnections.map(connection=><div key={capabilityKey(connection.module,connection.connectionId)} className="trada-section__header">
            <div className="trada-section__heading"><strong>{connection.name}</strong><p className="muted">{connection.module==='seal'?'用印审批':'报销审批'}</p>{!connection.selfBindAllowed?<p className="muted">{connection.reason==='admin_managed'?'该连接由管理员配置，不能自行绑定。':connection.reason==='missing_permissions'?'当前账号缺少绑定权限，请联系管理员。':'该连接目前不可自行绑定。'}</p>:null}</div>
            {connection.selfBindAllowed?<div className="trada-section__actions"><Button disabled={busy} onClick={()=>void bind(connection)}>连接飞书账号</Button></div>:null}
          </div>)}
        </CollapsiblePanel>:null}
        {mutationError?<ErrorState message={mutationError}/>:null}
        </div>
      </>}
  </>
  if (presentation === 'page') return open ? <div className="stack feishu-personal-settings">{content}{confirmDialog}</div> : null
  return createPortal(<>
    <Modal open={open} onClose={()=>{if(!busy)onClose()}} title="飞书设置">{content}</Modal>
    {confirmDialog}
  </>,document.body)
}

function IdentityActions({ name, disabled, onReconnect, reconnectLabel, onRevoke }: {
  name: string
  disabled: boolean
  onReconnect?: () => void
  reconnectLabel: string
  onRevoke: () => void
}) {
  const [open, setOpen] = useState(false)
  const trigger = useRef<HTMLButtonElement>(null)
  return <>
    <FloatingAction ref={trigger} label="更多" disabled={disabled} aria-label={`${name}更多操作`} aria-haspopup="menu" aria-expanded={open} icon={<MoreHorizontal size={16} aria-hidden="true" />} onClick={()=>setOpen(value=>!value)}/>
    <FloatingPopover open={open&&!disabled} anchorRef={trigger} onClose={()=>setOpen(false)} placement="bottom-end" width={220} role="menu" label={`${name}绑定操作`} initialFocus>
      {onReconnect?<button type="button" role="menuitem" className="sidebar-user-menu__action" onClick={()=>{setOpen(false);onReconnect()}}>{reconnectLabel}</button>:null}
      <button type="button" role="menuitem" className="sidebar-user-menu__action text-action--danger" onClick={()=>{setOpen(false);onRevoke()}}>解除共享绑定</button>
    </FloatingPopover>
  </>
}
