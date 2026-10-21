import '@testing-library/jest-dom/vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { FeishuSettingsDialog } from '../../../../trada/design-system/src/feishuSettings'
import { SESSION_REVOKED_EVENT } from '../../../../trada/design-system/src/sessionGuard'
import { MobileFeishuSettingsAction, useMobileNavigationDisclosure } from '../../../../trada/design-system/src/shell'

function MobileNavigationFixture() {
  const [open, setOpen] = useState(true)
  const { headerRef, menuRef } = useMobileNavigationDisclosure({ open, onClose: () => setOpen(false) })
  return <header className="mobile-header" ref={headerRef}>
    <button className="mobile-menu-toggle" onClick={() => setOpen(true)}>打开导航</button>
    {open ? <nav aria-label="手机导航" className="mobile-menu" ref={menuRef}><MobileFeishuSettingsAction /></nav> : null}
  </header>
}

afterEach(() => vi.unstubAllGlobals())
describe('shared Feishu settings navigation', () => {
  it('shows a single personal identity for one organization shared by both applications', async () => {
    const connections=[{module:'seal',connectionId:'seal-a',tenantKey:'tenant-a',name:'合成组织',enabled:true},{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}]
    const status={enabled:true,connections,identities:[{tenantKey:'tenant-a',displayName:'合成用户',status:'active',version:2}]}
    const fetch=vi.fn(async(input:RequestInfo|URL)=>({ok:true,json:async()=>String(input).endsWith('/auth/me')?{account:{status:'active',isPlatformAdmin:true}}:String(input).endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:String(input).includes('/seal/')?'seal-a':'expense-a',selfBindAllowed:true}]}:status}))
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    expect(await screen.findByText('已绑定：合成用户')).toBeInTheDocument()
    expect(fetch.mock.calls.some(([input])=>String(input)==='/trada/passauth/api/passauth/feishu-identities')).toBe(true)
    expect(screen.getAllByRole('button',{name:'解除共享绑定'})).toHaveLength(1)
    expect(screen.queryByRole('button',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button',{name:'解除共享绑定'}))
    expect(await screen.findByRole('dialog',{name:'解除共享飞书绑定？'})).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button',{name:'取消'}))
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/revoke'))).toBe(false)
  })
  it('renders outside the mobile header containing block and keeps the dialog mounted during pointer interaction', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ account: { status: 'active', isPlatformAdmin: true } }) })))
    render(<MobileNavigationFixture />)
    fireEvent.click(screen.getByRole('button', { name: '飞书设置' }))
    const link = await screen.findByRole('link', { name: 'Seal 飞书账号' })
    const dialog = screen.getByRole('dialog', { name: '飞书设置' })
    expect(dialog.closest('.modal-backdrop')?.parentElement).toBe(document.body)
    expect(dialog.closest('.mobile-header')).toBeNull()
    fireEvent.pointerDown(link)
    expect(screen.getByRole('dialog', { name: '飞书设置' })).toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('navigation', { name: '手机导航' })).not.toBeInTheDocument()
  })
  it('hides self-binding for an administrator-managed Expenses identity', async () => {
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    const fetch=vi.fn(async(input:RequestInfo|URL)=>({ok:true,json:async()=>String(input).endsWith('/auth/me')?{account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}}:String(input).endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:'expense-a',selfBindAllowed:false,reason:'admin_managed'}]}:status}))
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    expect(await screen.findByText(/飞书身份由管理员配置/)).toBeInTheDocument()
    expect(screen.queryByRole('button',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    expect(screen.getByRole('link',{name:'Expenses 报销设置'})).toBeInTheDocument()
  })
  it('uses an eligible Seal connection in the same organization when Expenses is administrator-managed', async () => {
    const status={enabled:true,connections:[{module:'expenses',connectionId:'expense-a',tenantKey:'tenant-a',name:'合成组织',enabled:true},{module:'seal',connectionId:'seal-a',tenantKey:'tenant-a',name:'合成组织',enabled:true}],identities:[]}
    const fetch=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{
      const path=String(input)
      if(init?.method==='POST')return {ok:false}
      return {ok:true,json:async()=>path.endsWith('/auth/me')?{account:{status:'active',isPlatformAdmin:true}}:path.endsWith('/identity-connections')?{enabled:true,connections:[{connectionId:path.includes('/seal/')?'seal-a':'expense-a',selfBindAllowed:path.includes('/seal/'),reason:path.includes('/seal/')?undefined:'admin_managed'}]}:status}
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
      if(path.endsWith('/identity-connections')){capabilityReads++;return {ok:true,json:async()=>({enabled:true,connections:[{connectionId:'expense-a',selfBindAllowed:capabilityReads===1,reason:capabilityReads===1?undefined:'admin_managed'}]})}}
      return {ok:true,json:async()=>path.endsWith('/auth/me')?{account:{status:'active',grants:[{moduleKey:'expenses',enabled:true}]}}:status}
    })
    vi.stubGlobal('fetch',fetch)
    render(<FeishuSettingsDialog open onClose={()=>undefined}/>)
    fireEvent.click(await screen.findByRole('button',{name:'绑定飞书账号'}))
    expect(await screen.findByText(/当前连接已不能自行绑定/)).toBeInTheDocument()
    expect(fetch.mock.calls.some(([input])=>String(input).endsWith('/feishu-identities/bind'))).toBe(false)
  })
  it('only offers granted modules and explains that bindings are still separate', async () => {
    const fetch = vi.fn(async () => ({ ok: true, json: async () => ({ account: { status: 'active', grants: [{ moduleKey: 'expenses', enabled: true }, { moduleKey: 'seal', enabled: false }] } }) }))
    vi.stubGlobal('fetch', fetch)
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    expect(await screen.findByRole('link', { name: 'Expenses 飞书账号与报销设置' })).toHaveAttribute('href', '/trada/expenses/?view=feishu')
    expect(screen.queryByRole('link', { name: 'Seal 飞书账号' })).not.toBeInTheDocument()
    expect(screen.getByText(/尚未合并为一次绑定/)).toBeInTheDocument()
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(fetch.mock.calls[0]).toEqual(['/trada/passauth/api/auth/me', expect.objectContaining({ credentials: 'include', cache: 'no-store' })])
  })
  it('shows both existing module destinations for an active platform administrator', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({ account: { status: 'active', isPlatformAdmin: true } }) })))
    render(<FeishuSettingsDialog open onClose={() => undefined} />)
    expect(await screen.findByRole('link', { name: 'Seal 飞书账号' })).toHaveAttribute('href', '/trada/seal/?feishuAccount=1')
    expect(screen.getByRole('link', { name: 'Expenses 飞书账号与报销设置' })).toBeInTheDocument()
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
