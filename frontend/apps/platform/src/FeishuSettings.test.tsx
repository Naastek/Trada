import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { StrictMode, useState } from 'react'
import { FeishuPersonalSettings, FeishuSettingsDialog, FeishuSettingsProvider, FeishuSettingsMobileAction, FeishuSettingsSidebarAction, useFeishuSettings } from '../../../integrations/feishuIdentity'
import { SESSION_REVOKED_EVENT } from '../../../../trada/design-system/src/sessionGuard'
import { AppShell, SidebarUserMenu, SidebarUserMenuAction, useMobileNavigationDisclosure } from '@trada/ui/shell'
import { PreviewChromeContext } from '../../../../trada/design-system/src/previewContext'
import { FEISHU_IDENTITY_INVALIDATION_KEY, notifyFeishuIdentityChanged } from '../../../integrations/feishuIdentity/identityChanges'

function MobileNavigationFixture() {
  const [open, setOpen] = useState(true)
  const { headerRef, menuRef } = useMobileNavigationDisclosure({ open, onClose: () => setOpen(false) })
  return <FeishuSettingsProvider><header className="mobile-header" ref={headerRef}>
    <button className="mobile-menu-toggle" onClick={() => setOpen(true)}>打开导航</button>
    {open ? <nav aria-label="手机导航" className="mobile-menu" ref={menuRef}><ContextualSettingsAction /></nav> : null}
  </header></FeishuSettingsProvider>
}

function ContextualSettingsAction() {
  const settings = useFeishuSettings()
  return settings ? <button onClick={() => settings.open({ module: 'expenses', connectionId: 'expense-a' })}>授权当前业务</button> : null
}

async function openIdentityActions() {
  fireEvent.click(await screen.findByRole('button', { name: /更多操作/ }))
}

let popup:Window
beforeEach(()=>{
  popup={closed:false,close:vi.fn(function(this:Window){Object.defineProperty(this,'closed',{value:true,configurable:true})}),location:{assign:vi.fn()}} as unknown as Window
  vi.stubGlobal('open',vi.fn(()=>popup))
})
afterEach(() => { vi.unstubAllGlobals(); window.history.replaceState(null, '', '/') })
describe('shared Feishu settings navigation', () => {
  it('shows the organization inline with its business scope and secondary binding actions', async () => {
    mockIdentityApi({ identity: { tenantKey: 'tenant/a', displayName: '合成用户', status: 'active', version: 5 } })
    render(<FeishuSettingsProvider><FeishuPersonalSettings /></FeishuSettingsProvider>)
    expect(await screen.findByText('已绑定：合成用户')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '我的飞书账号' })).toBeInTheDocument()
    expect(screen.getByText('用于：费用报销')).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '管理绑定' })).not.toBeInTheDocument()
    expect(screen.queryByRole('menuitem')).not.toBeInTheDocument()
    await openIdentityActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '解除共享绑定' }))
    expect(await screen.findByRole('dialog', { name: '解除共享飞书绑定？' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(screen.getByText('已绑定：合成用户')).toBeInTheDocument()
  })

  it('uses the account center navigation callback for its menu shortcut', () => {
    const onOpenPage = vi.fn()
    const fetch = mockIdentityApi()
    render(<ProductChromeFixture onOpenPage={onOpenPage} />)
    fireEvent.click(within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '飞书设置' }))
    expect(onOpenPage).toHaveBeenCalledTimes(1)
    expect(window.open).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('invalidates the retained business workspace on cross-tab changes and once on return focus', () => {
    const changed = vi.fn()
    window.addEventListener('trada:feishu-identity-changed', changed)
    const view = render(<ProductChromeFixture />)
    try {
      act(() => window.dispatchEvent(new StorageEvent('storage', { key: 'unrelated', newValue: 'nonce' })))
      expect(changed).not.toHaveBeenCalled()
      act(() => window.dispatchEvent(new StorageEvent('storage', { key: FEISHU_IDENTITY_INVALIDATION_KEY, newValue: 'opaque-nonce' })))
      expect(changed).toHaveBeenCalledTimes(1)
      fireEvent.click(within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '飞书设置' }))
      act(() => window.dispatchEvent(new Event('focus')))
      expect(changed).toHaveBeenCalledTimes(2)
      act(() => window.dispatchEvent(new Event('focus')))
      expect(changed).toHaveBeenCalledTimes(2)
      view.rerender(<ProductChromeFixture disabled />)
      act(() => window.dispatchEvent(new StorageEvent('storage', { key: FEISHU_IDENTITY_INVALIDATION_KEY, newValue: 'another-nonce' })))
      expect(changed).toHaveBeenCalledTimes(2)
    } finally { window.removeEventListener('trada:feishu-identity-changed', changed) }
  })

  it('broadcasts no identity details to storage and still notifies locally if storage is unavailable', () => {
    const setItem = vi.fn()
    vi.stubGlobal('localStorage', { setItem })
    const changed = vi.fn()
    window.addEventListener('trada:feishu-identity-changed', changed)
    try {
      notifyFeishuIdentityChanged({ tenantKey: 'private-organization' })
      expect(setItem).toHaveBeenCalledWith(FEISHU_IDENTITY_INVALIDATION_KEY, expect.any(String))
      expect(String(setItem.mock.calls[0]?.[1])).not.toContain('private-organization')
      setItem.mockImplementation(() => { throw new Error('storage disabled') })
      notifyFeishuIdentityChanged({ tenantKey: 'private-organization' })
      expect(changed).toHaveBeenCalledTimes(2)
    } finally { window.removeEventListener('trada:feishu-identity-changed', changed) }
  })

  it('shows a single personal identity for one organization shared by both applications', async () => {
    const connections=[{module:'seal',connectionId:'seal-a',tenantKey:'tenant-a',name:'合成组织',enabled:true},{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}]
    const status={enabled:true,connections,identities:[{tenantKey:'tenant-a',displayName:'合成用户',status:'active',version:2}]}
    const fetch=vi.fn(async(input:RequestInfo|URL)=>({ok:true,json:async()=>String(input).endsWith('/auth/me')?{account:{status:'active',isPlatformAdmin:true}}:String(input).endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:String(input).includes('/seal/')?'seal-a':'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:true}]}:status}))
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    expect(await screen.findByText('已绑定：合成用户')).toBeInTheDocument()
    expect(fetch.mock.calls.some(([input])=>String(input)==='/trada/passauth/api/passauth/feishu-identities')).toBe(true)
    expect(screen.queryByRole('menuitem',{name:'解除共享绑定'})).not.toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    await openIdentityActions()
    fireEvent.click(screen.getByRole('menuitem',{name:'解除共享绑定'}))
    expect(await screen.findByRole('dialog',{name:'解除共享飞书绑定？'})).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button',{name:'取消'}))
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/revoke'))).toBe(false)
  })
  it('renders outside the mobile header containing block and keeps the dialog mounted during pointer interaction', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => jsonResponse(String(input).endsWith('/auth/me') ? { account: { status: 'active', isPlatformAdmin: true } } : String(input).endsWith('/identity-connections') ? { enabled: false, connections: [] } : { enabled: false, connections: [], identities: [] })))
    render(<MobileNavigationFixture />)
    fireEvent.click(screen.getByRole('button', { name: '授权当前业务' }))
    const message = await screen.findByText('暂无可绑定的飞书连接，请联系管理员核实应用设置。')
    const dialog = screen.getByRole('dialog', { name: '飞书设置' })
    expect(dialog.closest('.modal-backdrop')?.parentElement).toBe(document.body)
    expect(dialog.closest('.mobile-header')).toBeNull()
    fireEvent.pointerDown(message)
    expect(screen.getByRole('dialog', { name: '飞书设置' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })
  it('verifies an administrator-managed identity once without offering business rebinding', async () => {
    let confirmed=false
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    const authorizeHref='/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant-a&popup=1'
    const fetch=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=String(input)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:false,verifyOwnIdentityAllowed:true,reason:'admin_managed'}]})
      if(path.endsWith('/feishu-identities/bind')&&init?.method==='POST')return jsonResponse({authorizeHref})
      return jsonResponse({...status,identities:confirmed?[{tenantKey:'tenant-a',displayName:'合成用户',status:'active',version:1}]:[]})
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'验证我的飞书身份'}))
    expect(screen.queryByRole('button',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    await waitFor(()=>expect(popup.location.assign).toHaveBeenCalledWith(new URL(authorizeHref,window.location.origin).href))
    const posted=fetch.mock.calls.find(([input,init])=>String(input).endsWith('/feishu-identities/bind')&&init?.method==='POST')
    expect(JSON.parse(String(posted?.[1]?.body))).toEqual({module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',version:0,popup:true})
    confirmed=true
    act(()=>window.dispatchEvent(new MessageEvent('message',{origin:window.location.origin,source:popup,data:{type:'trada:feishu-oauth-popup',module:'expenses',connectionId:'expense-a',status:'connected'}})))
    expect(await screen.findByText('已绑定：合成用户')).toBeInTheDocument()
    expect(screen.getAllByText('合成组织')).toHaveLength(1)
    expect(fetch.mock.calls.some(([input])=>String(input).includes('/seal/'))).toBe(false)
  })
  it('stops a verification-only popup when that capability is withdrawn before authorization', async () => {
    let reads=0
    const fetch=vi.fn(async(input:RequestInfo|URL)=>{
      const path=String(input)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:false,verifyOwnIdentityAllowed:++reads===1,reason:'admin_managed'}]})
      return jsonResponse({enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]})
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'验证我的飞书身份'}))
    expect(await screen.findByText(/当前连接已不能自行绑定/)).toBeInTheDocument()
    expect(popup.close).toHaveBeenCalled()
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/feishu-identities/bind'))).toBe(false)
  })
  it('stops when a connection changes organization after the dialog opens', async () => {
    let reads=0
    const fetch=vi.fn(async(input:RequestInfo|URL)=>{
      const path=String(input)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'expense-a',tenantKey:++reads===1?'tenant-a':'tenant-b',name:'合成组织',enabled:true,selfBindAllowed:true}]})
      return jsonResponse({enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]})
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    expect(await screen.findByText(/当前连接已不能自行绑定/)).toBeInTheDocument()
    expect(popup.close).toHaveBeenCalled()
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/feishu-identities/bind'))).toBe(false)
  })
  it('keeps a legacy connection usable beside the shared organization without creating a shared binding intent', async () => {
    const onConnected=vi.fn()
    const fetch=vi.fn(async(input:RequestInfo|URL)=>{
      const path=String(input)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:true},{connectionId:'legacy-a',tenantKey:'',name:'合成旧连接',enabled:true,selfBindAllowed:true}]})
      if(path.endsWith('/feishu/status'))return jsonResponse({identities:[{connectionId:'legacy-a'}]})
      return jsonResponse({enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]})
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined} request={{onConnected}}/>)
    const legacyToggle=await screen.findByRole('button',{name:'原有飞书连接'})
    expect(legacyToggle).toHaveAttribute('aria-expanded','false')
    expect(screen.getByText('合成旧连接').closest('.collapsible-panel__grid')).toHaveAttribute('aria-hidden','true')
    fireEvent.click(legacyToggle)
    expect(legacyToggle).toHaveAttribute('aria-expanded','true')
    expect(screen.getByText('合成旧连接').closest('.collapsible-panel__grid')).not.toHaveAttribute('aria-hidden','true')
    fireEvent.click(screen.getByRole('button',{name:'连接飞书账号'}))
    await waitFor(()=>expect(popup.location.assign).toHaveBeenCalledWith(new URL('/trada/expenses/api/feishu/oauth/authorize?connectionId=legacy-a&popup=1',window.location.origin).href))
    act(()=>window.dispatchEvent(new MessageEvent('message',{origin:window.location.origin,source:popup,data:{type:'trada:feishu-oauth-popup',module:'expenses',connectionId:'legacy-a',status:'connected'}})))
    await waitFor(()=>expect(onConnected).toHaveBeenCalledTimes(1))
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/feishu-identities/bind'))).toBe(false)
    expect(screen.queryByText(/授权状态尚未确认/)).not.toBeInTheDocument()
  })
  it('hides self-binding for an administrator-managed Expenses identity', async () => {
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    const fetch=vi.fn(async(input:RequestInfo|URL)=>({ok:true,json:async()=>String(input).endsWith('/auth/me')?{account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}}:String(input).endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:false,reason:'admin_managed'}]}:status}))
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    expect(await screen.findByText(/飞书身份由管理员配置/)).toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    expect(screen.queryByRole('link',{name:'报销审批设置'})).not.toBeInTheDocument()
  })
  it('uses an eligible Seal connection in the same organization when Expenses is administrator-managed', async () => {
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true},{module:'seal',connectionId:'seal-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    const fetch=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=String(input)
      if(init?.method==='POST')return {ok:false}
      return {ok:true,json:async()=>path.endsWith('/auth/me')?{account:{status:'active',isPlatformAdmin:true}}:path.endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:path.includes('/seal/')?'seal-a':'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:path.includes('/seal/'),reason:path.includes('/seal/')?undefined:'admin_managed'}]}:status}
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    await waitFor(()=>expect(fetch.mock.calls.some(([input,init])=>String(input).endsWith('/feishu-identities/bind')&&init?.method==='POST')).toBe(true))
    const posted=fetch.mock.calls.find(([input,init])=>String(input).endsWith('/feishu-identities/bind')&&init?.method==='POST')
    expect(JSON.parse(String(posted?.[1]?.body))).toMatchObject({module:'seal',connectionId:'seal-a'})
  })
  it('rechecks a connection and stops when self-binding becomes unavailable', async () => {
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    let capabilityReads=0
    const fetch=vi.fn(async(input:RequestInfo|URL)=>{
      const path=String(input)
      if(path.endsWith('/identity-connections')){capabilityReads++;return {ok:true,json:async()=>({enabled:true,connections:[{connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true,selfBindAllowed:capabilityReads===1,reason:capabilityReads===1?undefined:'admin_managed'}]})}}
      return {ok:true,json:async()=>path.endsWith('/auth/me')?{account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}}:status}
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    expect(await screen.findByText(/当前连接已不能自行绑定/)).toBeInTheDocument()
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/feishu-identities/bind'))).toBe(false)
  })
  it('only offers granted modules and explains that bindings are still separate', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => jsonResponse(String(input).endsWith('/auth/me') ? { account: { status: 'active', grants: [{ moduleKey: 'expenses', enabled: true }, { moduleKey: 'seal', enabled: false }] } } : String(input).endsWith('/identity-connections') ? { enabled: false, connections: [] } : { enabled: false, connections: [], identities: [] }))
    vi.stubGlobal('fetch', fetch)
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    expect(await screen.findByText(/按应用分别绑定/)).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: 'Seal 飞书账号' })).not.toBeInTheDocument()
    expect(screen.getByText(/按应用分别绑定/)).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(3)
    expect(fetch.mock.calls[0]).toEqual(['/trada/passauth/api/auth/me', expect.objectContaining({ credentials: 'include', cache: 'no-store' })])
  })
  it('discovers both modules without repeating administrator navigation in personal settings', async () => {
    const fetch = vi.fn(async (input: RequestInfo | URL) => jsonResponse(String(input).endsWith('/auth/me') ? { account: { status: 'active', isPlatformAdmin: true } } : String(input).endsWith('/identity-connections') ? { enabled: false, connections: [] } : { enabled: false, connections: [], identities: [] }))
    vi.stubGlobal('fetch', fetch)
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    await screen.findByText('暂无可绑定的飞书连接，请联系管理员核实应用设置。')
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(fetch.mock.calls.map(([input]) => String(input))).toEqual(expect.arrayContaining(['/trada/seal/api/identity-connections', '/trada/expenses/api/identity-connections']))
  })
  it('fails closed on a rejected session and retries without touching bindings', async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: false }).mockResolvedValueOnce({ ok: true, json: async () => ({ account: { status: 'inactive', isPlatformAdmin: true } }) })
    vi.stubGlobal('fetch', fetch)
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    fireEvent.click(await screen.findByRole('button', { name: '重试' }))
    await screen.findByRole('button', { name: '重试' })
    expect(screen.queryByRole('link')).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(2)
  })
  it('opens the shared session gate on a 401 response', async () => {
    const revoked=vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT,revoked)
    try{
      vi.stubGlobal('fetch',vi.fn(async()=>({ok:false,status:401})))
      render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
      await screen.findByRole('button',{name:'重试'})
      expect(revoked).toHaveBeenCalledTimes(1)
    }finally{window.removeEventListener(SESSION_REVOKED_EVENT,revoked)}
  })
  it('opens the shared session gate when auth/me confirms no account', async () => {
    const revoked=vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT,revoked)
    try{
      vi.stubGlobal('fetch',vi.fn(async()=>({ok:true,status:200,json:async()=>({account:null})})))
      render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
      await screen.findByRole('button',{name:'重试'})
      expect(revoked).toHaveBeenCalledTimes(1)
    }finally{window.removeEventListener(SESSION_REVOKED_EVENT,revoked)}
  })
  it('does not revoke the global session on a module 403', async () => {
    const revoked=vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT,revoked)
    try{
      const fetch=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/auth/me')?{ok:true,status:200,json:async()=>({account:{status:'active',grants:[{moduleKey:'seal',enabled:true}]}})}:String(input).endsWith('/feishu-identities')?{ok:true,status:200,json:async()=>({enabled:true,connections:[],identities:[]})}:{ok:false,status:403})
      vi.stubGlobal('fetch',fetch)
      render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
      await screen.findByRole('button',{name:'重试'})
      expect(revoked).not.toHaveBeenCalled()
    }finally{window.removeEventListener(SESSION_REVOKED_EVENT,revoked)}
  })
})


function ProductChromeFixture({ preview = false, disabled = false, navigate, onOpenPage, scope = 'actor-a' }: {
  preview?: boolean
  disabled?: boolean
  navigate?: (href: string) => void
  onOpenPage?: () => void
  scope?: string
}) {
  return <PreviewChromeContext.Provider value={{ action: null, banner: preview ? <p>只读模拟</p> : null }}>
    <FeishuSettingsProvider key={scope} disabled={disabled} navigate={navigate} onOpenPage={onOpenPage}>
      <AppShell collapsed={false} onToggleCollapsed={() => undefined} brand={{ title: '合成工作区' }} version="" appSwitchOptions={[]}
        nav={<nav>工作区导航</nav>} footer={<SidebarUserMenu identity="合成用户" productActions={<FeishuSettingsSidebarAction />}><SidebarUserMenuAction label="退出" icon={null} /></SidebarUserMenu>}
        mobile={{ menuOpen: true, onToggleMenu: () => undefined, menu: <p>手机导航</p>, productActions: <FeishuSettingsMobileAction /> }}>
        <p>合成内容</p>
        <ContextualSettingsAction />
      </AppShell>
    </FeishuSettingsProvider>
  </PreviewChromeContext.Provider>
}

function jsonResponse(body: unknown, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}

const expenseConnection = { module: 'expenses', connectionId: 'expense-a', tenantKey: 'tenant/a', name: '合成组织', enabled: true }
function mockIdentityApi({ identity, post }: {
  identity?: { tenantKey: string; displayName: string; status: 'active' | 'revoked'; version: number }
  post?: (path: string, init: RequestInit) => Promise<ReturnType<typeof jsonResponse>>
} = {}) {
  const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (init?.method === 'POST') return post ? post(path, init) : jsonResponse({ authorizeHref: '/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1' })
    if (path.endsWith('/auth/me')) return jsonResponse({ account: { status: 'active', grants: [{ moduleKey: 'expenses', enabled: true }] } })
    if (path.endsWith('/identity-connections')) return jsonResponse({ enabled: true, connections: [{ connectionId: 'expense-a', tenantKey:expenseConnection.tenantKey,name:'合成组织',enabled:true,selfBindAllowed: true }] })
    return jsonResponse({ enabled: true, connections: [expenseConnection], identities: identity ? [identity] : [] })
  })
  vi.stubGlobal('fetch', fetch)
  return fetch
}

describe('product-owned Feishu settings integration', () => {
  it.each([
    ['seal', 'FEISHU_SHARED_USER_ID_REQUIRED', '飞书身份验证未完成，请联系管理员检查飞书应用权限后重试。'],
    ['seal', 'untrusted-error', '飞书授权未完成，请重试。'],
    ['expenses', 'FEISHU_SHARED_USER_ID_REQUIRED', '飞书授权未完成，请重试。'],
  ] as const)('shows only an allowed %s popup error code %s', async (module, errorCode, notice) => {
    const connection = { ...expenseConnection, module }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (init?.method === 'POST') return jsonResponse({ authorizeHref: module === 'seal' ? '/trada/seal/api/identity-connections/expense-a/authorize?tenantKey=tenant%2Fa&popup=1' : '/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1' })
      if (path.endsWith('/auth/me')) return jsonResponse({ account: { status: 'active', grants: [{ moduleKey: module, enabled: true }] } })
      if (path.endsWith('/identity-connections')) return jsonResponse({ enabled: true, connections: [{ connectionId: 'expense-a', tenantKey:expenseConnection.tenantKey,name:'合成组织',enabled:true,selfBindAllowed: true }] })
      return jsonResponse({ enabled: true, connections: [connection], identities: [] })
    }))
    const onConnected = vi.fn()
    render(<FeishuSettingsDialog open onClose={() => undefined} request={{ module, connectionId: 'expense-a', onConnected }} />)
    fireEvent.click(await screen.findByRole('button', { name: '绑定飞书账号' }))
    await waitFor(() => expect(popup.location.assign).toHaveBeenCalled())
    const event = new MessageEvent('message', { origin: window.location.origin, data: { type: 'trada:feishu-oauth-popup', module, connectionId: 'expense-a', status: 'error', errorCode, message: 'untrusted raw details' } })
    Object.defineProperty(event, 'source', { value: popup })
    window.dispatchEvent(event)
    expect(await screen.findByText(notice)).toBeInTheDocument()
    expect(screen.queryByText('untrusted raw details')).not.toBeInTheDocument()
    expect(onConnected).not.toHaveBeenCalled()
  })
  it.each(['seal','expenses'] as const)('binds a legacy %s connection locally when shared identity is disabled',async module=>{
    const id=module==='seal'?'seal-a':'expense-a'
    const route=module==='seal'?`/trada/seal/api/identity-connections/${id}/authorize?popup=1`:`/trada/expenses/api/feishu/oauth/authorize?connectionId=${id}&popup=1`
    let bound=false
    const fetch=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=String(input)
      if(init?.method)return jsonResponse({},405)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:module,enabled:true}]}})
      if(path.endsWith('/passauth/feishu-identities'))return jsonResponse({enabled:false,connections:[],identities:[]})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:false,connections:[{connectionId:id,tenantKey:'',name:'旧飞书连接',enabled:true,selfBindAllowed:true}]})
      if(path.endsWith('/bootstrap'))return jsonResponse({feishuBindings:bound?[{connectionId:id,status:'bound'}]:[]})
      if(path.endsWith('/feishu/status'))return jsonResponse({identities:bound?[{connectionId:id,authUserId:'actor-a'}]:[]})
      return jsonResponse({},404)
    })
    vi.stubGlobal('fetch',fetch)
    const navigate=vi.fn(),onConnected=vi.fn(),changed=vi.fn()
    window.addEventListener('trada:feishu-identity-changed',changed)
    try{
      render(<FeishuSettingsDialog open onClose={()=>undefined} request={{module,connectionId:id,onConnected}} navigate={navigate}/>)
      expect(await screen.findByText('旧飞书连接')).toBeInTheDocument()
      expect(screen.getByText(`${module==='seal'?'Seal':'Expenses'} 独立绑定`)).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button',{name:'连接飞书账号'}))
      await waitFor(()=>expect(navigate).toHaveBeenCalledWith(route))
      expect(fetch.mock.calls.some(([path,init])=>String(path).includes('/feishu-identities/bind')||init?.method==='POST')).toBe(false)
      const message={type:'trada:feishu-oauth-popup',module,connectionId:id,status:'connected'}
      const spoof=new MessageEvent('message',{data:message,origin:'https://outside.invalid'});Object.defineProperty(spoof,'source',{value:popup});window.dispatchEvent(spoof)
      expect(onConnected).not.toHaveBeenCalled()
      const callback=()=>{const event=new MessageEvent('message',{data:message,origin:window.location.origin});Object.defineProperty(event,'source',{value:popup});window.dispatchEvent(event)}
      callback()
      expect(await screen.findByText('授权状态尚未确认，请刷新后重试。')).toBeInTheDocument()
      expect(onConnected).not.toHaveBeenCalled()
      // A second authorization is required after a callback without a persisted module binding.
      Object.defineProperty(popup,'closed',{value:false,configurable:true})
      fireEvent.click(screen.getByRole('button',{name:'连接飞书账号'}))
      await waitFor(()=>expect(navigate).toHaveBeenCalledTimes(2))
      bound=true;callback()
      await waitFor(()=>expect(onConnected).toHaveBeenCalledTimes(1))
      expect(changed).toHaveBeenCalledTimes(1)
      expect((changed.mock.calls[0]![0] as CustomEvent).detail).toEqual({tenantKey:'',module})
    }finally{window.removeEventListener('trada:feishu-identity-changed',changed)}
  })

  it('keeps administrator-managed local Expenses connections read-only',async()=>{
    const fetch=vi.fn(async(input:RequestInfo|URL)=>jsonResponse(String(input).endsWith('/auth/me')?{account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}}:String(input).endsWith('/identity-connections')?{enabled:false,connections:[{connectionId:'expense-a',tenantKey:'',name:'管理员连接',enabled:true,selfBindAllowed:false,reason:'admin_managed'}]}:{enabled:false,connections:[],identities:[]}))
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    expect(await screen.findByText('该连接由管理员配置，不能自行绑定。')).toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'连接飞书账号'})).not.toBeInTheDocument()
  })
  it('opens the personal page directly from both menu shortcuts without loading identity data in the business workspace', async () => {
    const fetch = mockIdentityApi()
    render(<ProductChromeFixture />)
    expect(fetch).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(await screen.findByRole('menuitem', { name: '飞书设置' }))
    expect(window.open).toHaveBeenCalledWith('/trada/passauth/?view=feishu&integration=personal', '_blank', 'noopener')
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用户菜单' })).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: '飞书设置' }))
    expect(window.open).toHaveBeenCalledTimes(2)
    expect(fetch).not.toHaveBeenCalled()
  })

  it('consumes only its URL parameter and preserves history state, workspace query and hash in StrictMode', async () => {
    mockIdentityApi()
    window.history.replaceState({ keep: 7 }, '', '/trada/label/?view=canvas&feishuSettings=1&record=synthetic#details')
    render(<StrictMode><ProductChromeFixture /></StrictMode>)
    expect(await screen.findByRole('button', { name: '绑定飞书账号' })).toBeInTheDocument()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe('/trada/label/?view=canvas&record=synthetic#details')
    expect(window.history.state).toEqual({ keep: 7 })
  })

  it('suppresses both actions and requests in preview without consuming the URL', async () => {
    const fetch = mockIdentityApi()
    window.history.replaceState(null, '', '/?feishuSettings=1&view=kept')
    const view = render(<ProductChromeFixture preview />)
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    expect(screen.queryByRole('menuitem', { name: '飞书设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '飞书设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
    expect(fetch).not.toHaveBeenCalled()
    expect(window.location.search).toContain('feishuSettings=1')
    view.rerender(<ProductChromeFixture />)
    expect(await screen.findByRole('button', { name: '绑定飞书账号' })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=kept')
    view.rerender(<ProductChromeFixture preview />)
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
  })

  it.each(['preview', 'disabled', 'scope'] as const)('ignores a pending authorization after %s changes', async (change) => {
    const authorization = deferred<ReturnType<typeof jsonResponse>>()
    const fetch = mockIdentityApi({ post: () => authorization.promise })
    const navigate = vi.fn()
    const view = render(<ProductChromeFixture navigate={navigate} />)
    fireEvent.click(screen.getByRole('button', { name: '授权当前业务' }))
    fireEvent.click(await screen.findByRole('button', { name: '绑定飞书账号' }))
    await waitFor(() => expect(fetch.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(true))
    view.rerender(<ProductChromeFixture navigate={navigate} preview={change === 'preview'} disabled={change === 'disabled'} scope={change === 'scope' ? 'actor-b' : 'actor-a'} />)
    await act(async () => authorization.resolve(jsonResponse({ authorizeHref: '/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1' })))
    expect(navigate).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
  })

  it('sends one versioned bind after rechecking capability and keeps busy dismissal disabled', async () => {
    const authorization = deferred<ReturnType<typeof jsonResponse>>()
    const fetch = mockIdentityApi({ identity: { tenantKey: 'tenant/a', displayName: '合成用户', status: 'revoked', version: 4 }, post: () => authorization.promise })
    const navigate = vi.fn(), close = vi.fn()
    render(<FeishuSettingsDialog open onClose={close} navigate={navigate} />)
    const bind = await screen.findByRole('button', { name: '重新绑定飞书账号' })
    fireEvent.click(bind); fireEvent.click(bind)
    await waitFor(() => expect(fetch.mock.calls.filter(([, init]) => init?.method === 'POST')).toHaveLength(1))
    expect(fetch.mock.calls.filter(([path]) => String(path).endsWith('/identity-connections'))).toHaveLength(2)
    const posted = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(JSON.parse(String(posted[1]?.body))).toEqual({ module: 'expenses', connectionId: 'expense-a', tenantKey:'tenant/a', version: 4, popup: true })
    expect(posted[1]).toMatchObject({ credentials: 'include', redirect: 'error' })
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(close).not.toHaveBeenCalled()
    await act(async () => authorization.resolve(jsonResponse({ authorizeHref: '/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1' })))
    expect(navigate).toHaveBeenCalledExactlyOnceWith('/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1')
  })

  it('accepts only the opened same-origin popup and confirms the shared identity before notifying the caller', async () => {
    let connected=false
    const fetch=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=String(input)
      if(init?.method==='POST')return jsonResponse({authorizeHref:'/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1'})
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'expense-a',tenantKey:expenseConnection.tenantKey,name:'合成组织',enabled:true,selfBindAllowed:true}]})
      return jsonResponse({enabled:true,connections:[expenseConnection],identities:connected?[{tenantKey:'tenant/a',displayName:'合成用户',status:'active',version:1}]:[]})
    })
    vi.stubGlobal('fetch',fetch)
    const onConnected=vi.fn(), changed=vi.fn()
    window.addEventListener('trada:feishu-identity-changed',changed)
    window.history.replaceState(null,'','/trada/expenses/?view=workbench&draft=synthetic')
    try{
      render(<FeishuSettingsDialog open request={{module:'expenses',connectionId:'expense-a',tenantKey:'tenant/a',onConnected}} onClose={()=>undefined}/>)
      fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
      await waitFor(()=>expect(popup.location.assign).toHaveBeenCalledWith(`${window.location.origin}/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1`))
      const message={type:'trada:feishu-oauth-popup',module:'expenses',connectionId:'expense-a',status:'connected'}
      const dispatch=(origin:string,source:unknown)=>{const event=new MessageEvent('message',{data:message,origin});Object.defineProperty(event,'source',{value:source});window.dispatchEvent(event)}
      dispatch('https://outside.invalid',popup)
      dispatch(window.location.origin,window)
      expect(onConnected).not.toHaveBeenCalled()
      connected=true
      dispatch(window.location.origin,popup)
      await waitFor(()=>expect(onConnected).toHaveBeenCalledTimes(1))
      expect(changed).toHaveBeenCalledTimes(1)
      expect((changed.mock.calls[0]?.[0] as CustomEvent).detail).toEqual({tenantKey:'tenant/a'})
      expect(window.location.pathname+window.location.search).toBe('/trada/expenses/?view=workbench&draft=synthetic')
    }finally{window.removeEventListener('trada:feishu-identity-changed',changed)}
  })

  it('keeps the original page usable when the popup is blocked or the settings dialog is closed', async () => {
    const fetch=mockIdentityApi()
    const open=vi.fn().mockReturnValueOnce(null).mockReturnValue(popup)
    vi.stubGlobal('open',open)
    render(<ProductChromeFixture />)
    fireEvent.click(screen.getByRole('button',{name:'授权当前业务'}))
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    expect(await screen.findByText('浏览器阻止了授权弹窗，请允许弹窗后重试。')).toBeInTheDocument()
    expect(fetch.mock.calls.some(([,init])=>init?.method==='POST')).toBe(false)
    fireEvent.click(screen.getByRole('button',{name:'绑定飞书账号'}))
    await waitFor(()=>expect(popup.location.assign).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByRole('button',{name:'关闭弹窗'}))
    expect(popup.close).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog',{name:'飞书设置'})).not.toBeInTheDocument()
  })

  it('ignores an old bind response after the same dialog closes and reopens', async () => {
    const authorization=deferred<ReturnType<typeof jsonResponse>>()
    const fetch=mockIdentityApi({post:()=>authorization.promise}),navigate=vi.fn()
    const view=render(<FeishuSettingsDialog open onClose={()=>undefined} navigate={navigate}/>)
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    await waitFor(()=>expect(fetch.mock.calls.some(([,init])=>init?.method==='POST')).toBe(true))
    view.rerender(<FeishuSettingsDialog open={false} onClose={()=>undefined} navigate={navigate}/>)
    expect(popup.close).toHaveBeenCalled()
    view.rerender(<FeishuSettingsDialog open onClose={()=>undefined} navigate={navigate}/>)
    await act(async()=>authorization.resolve(jsonResponse({authorizeHref:'/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1'})))
    expect(navigate).not.toHaveBeenCalled()
    expect(await screen.findByRole('button',{name:'绑定飞书账号'})).toBeInTheDocument()
  })

  it.each([
    'https://outside.invalid/authorize',
    '//outside.invalid/authorize',
    '/trada/seal/api/identity-connections/expense-a/authorize',
    '/trada/expenses/api/feishu/oauth/authorize?connectionId=other',
    '/trada/expenses/api/feishu/oauth/authorize?connectionId=expense-a&tenantKey=tenant%2Fa&popup=1&next=https://outside.invalid',
  ])('rejects an unexpected authorization destination: %s', async (href) => {
    mockIdentityApi({ post: async () => jsonResponse({ authorizeHref: href }) })
    const navigate = vi.fn()
    render(<FeishuSettingsDialog open onClose={() => undefined} navigate={navigate} />)
    fireEvent.click(await screen.findByRole('button', { name: '绑定飞书账号' }))
    expect(await screen.findByText('暂时无法开始绑定，请刷新后重试。')).toBeInTheDocument()
    expect(navigate).not.toHaveBeenCalled()
  })

  it('confirms and sends an encoded versioned revoke, then reloads the real status', async () => {
    let revoked = false
    const fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (init?.method === 'POST') { revoked = true; return jsonResponse({}) }
      if (path.endsWith('/auth/me')) return jsonResponse({ account: { status: 'active', grants: [{ moduleKey: 'expenses', enabled: true }] } })
      if (path.endsWith('/identity-connections')) return jsonResponse({ enabled: true, connections: [{ connectionId: 'expense-a', tenantKey:expenseConnection.tenantKey,name:'合成组织',enabled:true,selfBindAllowed: true }] })
      return jsonResponse({ enabled: true, connections: [expenseConnection], identities: [{ tenantKey: 'tenant/a', displayName: '合成用户', status: revoked ? 'revoked' : 'active', version: revoked ? 6 : 5 }] })
    })
    vi.stubGlobal('fetch', fetch)
    const changed=vi.fn()
    window.addEventListener('trada:feishu-identity-changed',changed)
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    await openIdentityActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '解除共享绑定' }))
    expect(await screen.findByText('Seal 和 Expenses 将停止使用这个组织的共享身份。')).toBeInTheDocument()
    expect(screen.getByText('已提交审批和用印记录保持原归属。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '解除绑定' }))
    expect(await screen.findByText('已解除共享绑定')).toBeInTheDocument()
    const posted = fetch.mock.calls.find(([, init]) => init?.method === 'POST')!
    expect(String(posted[0])).toBe('/trada/passauth/api/passauth/feishu-identities/tenant%2Fa/revoke')
    expect(JSON.parse(String(posted[1]?.body))).toEqual({ version: 5 })
    expect(changed).toHaveBeenCalledTimes(1)
    window.removeEventListener('trada:feishu-identity-changed',changed)
  })

  it('shows a version conflict without claiming revoke success', async () => {
    mockIdentityApi({ identity: { tenantKey: 'tenant/a', displayName: '合成用户', status: 'active', version: 5 }, post: async () => jsonResponse({}, 409) })
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    await openIdentityActions()
    fireEvent.click(screen.getByRole('menuitem', { name: '解除共享绑定' }))
    fireEvent.click(await screen.findByRole('button', { name: '解除绑定' }))
    expect(await screen.findByText('绑定状态已变化或暂时无法解除，请刷新后重试。')).toBeInTheDocument()
    expect(screen.getByText('已绑定：合成用户')).toBeInTheDocument()
    expect(screen.queryByText('已解除共享绑定')).not.toBeInTheDocument()
  })

  it('aborts a closed read and prevents an old failure from replacing a reopened success', async () => {
    const oldRead = deferred<ReturnType<typeof jsonResponse>>()
    const fetch = mockIdentityApi()
    fetch.mockImplementationOnce(() => oldRead.promise)
    render(<ProductChromeFixture />)
    fireEvent.click(screen.getByRole('button', { name: '授权当前业务' }))
    await screen.findByText('正在检查可用设置…')
    const firstSignal = fetch.mock.calls[0][1]?.signal
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(firstSignal?.aborted).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '授权当前业务' }))
    expect(await screen.findByRole('button', { name: '绑定飞书账号' })).toBeInTheDocument()
    await act(async () => oldRead.resolve(jsonResponse({}, 500)))
    expect(screen.getByRole('button', { name: '绑定飞书账号' })).toBeInTheDocument()
    expect(screen.queryByText('暂时无法读取可用设置，请重试。')).not.toBeInTheDocument()
  })

  it('closes product settings and prevents requests after a global session revocation', async () => {
    const fetch = mockIdentityApi()
    render(<ProductChromeFixture />)
    fireEvent.click(screen.getByRole('button', { name: '授权当前业务' }))
    await screen.findByRole('button', { name: '绑定飞书账号' })
    act(() => window.dispatchEvent(new Event('trada:session-revoked')))
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
    const before = fetch.mock.calls.length
    expect(screen.queryByRole('button', { name: '飞书设置' })).not.toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(before)
  })
})
