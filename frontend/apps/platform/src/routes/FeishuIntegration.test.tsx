import '@testing-library/jest-dom/vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useFeishuIntegrationEmbed } from '../../../../integrations/feishuIdentity/useFeishuIntegrationEmbed'
import { FeishuIntegration } from './FeishuIntegration'
import { createPassAuthFixture } from '../App.testFixture'
import type { CurrentAccount } from '../api'
import { parseModuleKey } from '@trada/shared/moduleAccess'
import { FEISHU_EMBED_LEAVE_EVENT } from '../../../../integrations/feishuIdentity/navigation'
import { SESSION_REVOKED_EVENT } from '@trada/ui/sessionGuard'

const fixture = createPassAuthFixture()
function currentAccount(source: typeof fixture.adminAccount): CurrentAccount {
  if (source.status !== 'active' && source.status !== 'disabled') throw new Error('Invalid fixture account status')
  return { ...source, status: source.status, mustChangePassword: false, grants: source.grants.map(grant => {
    const moduleKey = parseModuleKey(grant.moduleKey)
    if (!moduleKey) throw new Error('Invalid fixture module')
    return { ...grant, moduleKey }
  }) }
}
const adminAccount = currentAccount(fixture.adminAccount)
const operatorAccount = currentAccount(fixture.operatorAccount)
beforeEach(() => window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal'))
afterEach(() => vi.restoreAllMocks())
describe('central Feishu integration', () => {
  it('lists the existing module-owned settings and loads a shell-free same-origin page', () => {
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.queryByRole('tab', { name: '计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: '我的飞书账号' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Seal 用印' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: 'Expenses 报销' })).toBeInTheDocument()
    expect(screen.getByTitle('Seal 飞书集成')).toHaveAttribute('src', '/trada/seal/?view=feishu&integrationEmbed=1')
    expect(screen.getByTitle('Seal 飞书集成')).toHaveAttribute('sandbox', expect.stringContaining('allow-modals'))
  })
  it('normalizes retired stoka integration links back to default seal integration for admins', () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=stoka')
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.getByRole('tab', { name: 'Seal 用印' })).toHaveAttribute('aria-selected', 'true')
    expect(new URLSearchParams(window.location.search).get('integration')).toBe('seal')
  })
  it('falls back to personal Feishu account view for ordinary accounts', () => {
    render(<FeishuIntegration account={{ ...operatorAccount, grants: [{ accountId: operatorAccount.id, moduleKey: 'expenses', enabled: true }] }} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.queryByRole('tab', { name: 'Seal 用印' })).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: 'Expenses 报销' })).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '飞书账号' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('view')).toBe('feishu-account')
  })
  it('keeps the contextual identity page and selected connection in old link redirects', () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=expenses&integrationPage=identities&connection=secondary')
    const { container } = render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    expect(screen.getByTitle('Expenses 飞书集成')).toHaveAttribute('src', '/trada/expenses/?view=feishu-identities&integrationEmbed=1&connection=secondary')
    const actionsSlot = container.querySelector('.trada-workspace-tabs__actions')
    expect(actionsSlot).not.toBeNull()
    const backButton = screen.getByRole('button', { name: '返回飞书集成' })
    expect(actionsSlot).toContainElement(backButton)
    fireEvent.click(backButton)
    return waitFor(() => {
      expect(screen.queryByRole('button', { name: '返回飞书集成' })).not.toBeInTheDocument()
      expect(screen.getByTitle('Expenses 飞书集成')).toHaveAttribute('src', '/trada/expenses/?view=feishu&integrationEmbed=1&connection=secondary')
    })
  })
  it('waits for the existing editor guard before switching options', async () => {
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    const child = (screen.getByTitle('Seal 飞书集成') as HTMLIFrameElement).contentWindow!
    let finish!: (allowed: boolean) => void
    child.addEventListener(FEISHU_EMBED_LEAVE_EVENT, event => (event as CustomEvent).detail.respond(new Promise<boolean>(resolve => { finish = resolve })))
    fireEvent.click(screen.getByRole('tab', { name: 'Expenses 报销' }))
    expect(screen.queryByTitle('Expenses 飞书集成')).not.toBeInTheDocument()
    await act(async () => finish(false))
    expect(screen.getByTitle('Seal 飞书集成')).toBeInTheDocument()
    expect(screen.getByText('请先保存或退出当前编辑。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('tab', { name: 'Expenses 报销' }))
    await act(async () => finish(true))
    expect(await screen.findByTitle('Expenses 飞书集成')).toBeInTheDocument()
  })
  it('runs one guard for an inner history change and ignores cross-view history', async () => {
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    const child = (screen.getByTitle('Seal 飞书集成') as HTMLIFrameElement).contentWindow!
    const guard = vi.fn((event: Event) => (event as CustomEvent).detail.respond(Promise.resolve(true)))
    child.addEventListener(FEISHU_EMBED_LEAVE_EVENT, guard)
    await act(async () => { window.history.replaceState(null, '', '?view=account'); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(guard).not.toHaveBeenCalled()
    await act(async () => { window.history.replaceState(null, '', '?view=feishu&integration=expenses'); window.dispatchEvent(new PopStateEvent('popstate')) })
    await waitFor(() => expect(guard).toHaveBeenCalledTimes(1))
    expect(screen.getByTitle('Expenses 飞书集成')).toBeInTheDocument()
  })
  it('keeps child navigation in the parent URL without reloading it, then reloads on same-section Back', async () => {
    window.history.replaceState(null, '', '?view=feishu&integration=expenses')
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    const original = screen.getByTitle('Expenses 飞书集成') as HTMLIFrameElement
    const child = original.contentWindow!
    const navigate = (page: string, connectionId: string) => window.dispatchEvent(new MessageEvent('message', { origin: window.location.origin, source: child, data: { type: 'trada:feishu-integration-navigation', module: 'expenses', page, connectionId } }))
    act(() => navigate('identities', 'secondary'))
    expect(window.location.search).toContain('integrationPage=identities')
    expect(window.location.search).toContain('connection=secondary')
    expect(screen.getByTitle('Expenses 飞书集成')).toBe(original)
    await act(async () => { window.history.replaceState(null, '', '?view=feishu&integration=expenses'); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(screen.getByTitle('Expenses 飞书集成')).not.toBe(original)
    expect(screen.getByTitle('Expenses 飞书集成')).toHaveAttribute('src', '/trada/expenses/?view=feishu&integrationEmbed=1')
  })
  it('restores the full accepted connection and subpage when history navigation is declined', async () => {
    window.history.replaceState(null, '', '?view=feishu&integration=expenses&connection=secondary&integrationPage=identities')
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    const original = screen.getByTitle('Expenses 飞书集成') as HTMLIFrameElement
    original.contentWindow!.addEventListener(FEISHU_EMBED_LEAVE_EVENT, event => (event as CustomEvent).detail.respond(Promise.resolve(false)))
    await act(async () => { window.history.replaceState(null, '', '?view=feishu&integration=expenses&connection=primary'); window.dispatchEvent(new PopStateEvent('popstate')) })
    expect(window.location.search).toContain('connection=secondary')
    expect(window.location.search).toContain('integrationPage=identities')
    expect(screen.getByTitle('Expenses 飞书集成')).toBe(original)
  })
  it('bridges a first bootstrap 401 event before an embedded app has loaded account data', () => {
    const descriptor = Object.getOwnPropertyDescriptor(window, 'parent')!
    const parent = { postMessage: vi.fn() }
    Object.defineProperty(window, 'parent', { configurable: true, value: parent })
    function BootstrapFixture() { useFeishuIntegrationEmbed({ enabled: true, sessionExpired: false, sessionExpiredEvent: 'synthetic:session-expired' }); return null }
    try {
      const fixture = render(<BootstrapFixture />)
      window.dispatchEvent(new Event('synthetic:session-expired'))
      expect(parent.postMessage).toHaveBeenCalledWith({ type: 'trada:feishu-integration-session-expired' }, window.location.origin)
      fixture.unmount()
    } finally { Object.defineProperty(window, 'parent', descriptor) }
  })
  it('only accepts session expiration from its current same-origin child', () => {
    render(<FeishuIntegration account={adminAccount} onRegisterLeaveGuard={() => undefined} />)
    const child = (screen.getByTitle('Seal 飞书集成') as HTMLIFrameElement).contentWindow!
    const revoked = vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT, revoked)
    try {
      const data = { type: 'trada:feishu-integration-session-expired' }
      window.dispatchEvent(new MessageEvent('message', { data, source: child, origin: 'https://outside.invalid' }))
      window.dispatchEvent(new MessageEvent('message', { data, source: window, origin: window.location.origin }))
      expect(revoked).not.toHaveBeenCalled()
      window.dispatchEvent(new MessageEvent('message', { data, source: child, origin: window.location.origin }))
      expect(revoked).toHaveBeenCalledTimes(1)
    } finally { window.removeEventListener(SESSION_REVOKED_EVENT, revoked) }
  })
})
