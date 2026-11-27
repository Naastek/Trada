// @vitest-environment jsdom
import { useEffect, useState } from 'react'
import { act, cleanup, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SessionExpiredDialog } from '@trada/ui/authScreens'
import { SESSION_REVOKED_EVENT, SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import { useTheme } from '@trada/ui/theme'
import { ToastProvider } from '@trada/ui/toast'
import { AccountThemeProvider } from './index'

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((yes) => { resolve = yes })
  return { promise, resolve }
}
function Workspace() {
  const theme = useTheme()
  return <button onClick={() => theme.onThemeChange('graphite')}>工作区：{theme.theme}</button>
}
function ExistingAppGate() {
  const [expired, setExpired] = useState(false)
  useEffect(() => {
    const revoke = () => setExpired(true)
    window.addEventListener(SESSION_REVOKED_EVENT, revoke)
    return () => window.removeEventListener(SESSION_REVOKED_EVENT, revoke)
  }, [])
  return <><Workspace /><SessionExpiredDialog open={expired} loginHref="/trada/login" /></>
}
function ReadOnlyWorkspace() {
  const theme = useTheme()
  return <p>工作区：{theme.theme} · {theme.readOnly ? '只读' : '可编辑'} · {theme.readOnlyReason}</p>
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); document.documentElement.dataset.theme = 'turquoise' })

describe('AccountThemeProvider', () => {
  it('renders immediately without fullscreen loading while the actor GET runs and switches identities without old color', async () => {
    const actorA = deferred<Response>()
    const actorB = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(() => actorA.promise).mockImplementationOnce(() => actorB.promise))
    const view = render(<AccountThemeProvider authUserId="actor-a"><Workspace /></AccountThemeProvider>)
    expect(screen.queryByText('正在读取主题设置…')).toBeNull()
    expect(screen.getByRole('button', { name: '工作区：turquoise' })).toBeTruthy()
    await act(async () => { actorA.resolve(Response.json({ theme: 'indigo', revision: 0 })); await actorA.promise })
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：indigo' })).toBeTruthy())
    expect(document.documentElement.dataset.theme).toBe('indigo')
    view.rerender(<AccountThemeProvider authUserId="actor-b"><Workspace /></AccountThemeProvider>)
    expect(screen.getByRole('button', { name: '工作区：turquoise' })).toBeTruthy()
    expect(document.documentElement.dataset.theme).toBe('turquoise')
    await act(async () => { actorB.resolve(Response.json({ theme: 'terracotta', revision: 0 })); await actorB.promise })
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：terracotta' })).toBeTruthy())
    expect(document.documentElement.dataset.theme).toBe('terracotta')
  })

  it('keeps preview read only with default theme and never requests account preference', () => {
    const fetchImpl = vi.fn()
    vi.stubGlobal('fetch', fetchImpl)
    render(<AccountThemeProvider authUserId="preview-target" preview><Workspace /></AccountThemeProvider>)
    expect(screen.getByRole('button', { name: '工作区：turquoise' })).toBeTruthy()
    expect(document.documentElement.dataset.theme).toBe('turquoise')
    expect(fetchImpl).not.toHaveBeenCalled()
  })

  it('lets the existing App gate receive initial GET 401 and creates no second dialog', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const revoked = vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT, revoked)
    render(<AccountThemeProvider authUserId="actor"><ExistingAppGate /></AccountThemeProvider>)
    await waitFor(() => expect(screen.getByText('登录已过期')).toBeTruthy())
    expect(document.documentElement.dataset.theme).toBe('turquoise')
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    expect(revoked).toHaveBeenCalledTimes(1)
    window.removeEventListener(SESSION_REVOKED_EVENT, revoked)
  })

  it('uses the App gate once when a real PUT returns 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: 0 }))
      .mockResolvedValueOnce(new Response(null, { status: 401 })))
    render(<AccountThemeProvider authUserId="actor"><ExistingAppGate /></AccountThemeProvider>)
    const button = await screen.findByRole('button', { name: '工作区：indigo' })
    act(() => button.click())
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(document.documentElement.dataset.theme).toBe('turquoise')
  })

  it('does not rebroadcast an App-originated session revocation', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ theme: 'indigo', revision: 0 })))
    const heard = vi.fn()
    window.addEventListener(SESSION_REVOKED_EVENT, heard)
    render(<AccountThemeProvider authUserId="actor"><ExistingAppGate /></AccountThemeProvider>)
    await screen.findByRole('button', { name: '工作区：indigo' })
    act(() => window.dispatchEvent(new Event(SESSION_REVOKED_EVENT)))
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(heard).toHaveBeenCalledTimes(1)
    window.removeEventListener(SESSION_REVOKED_EVENT, heard)
  })

  it('locks only this tab for a cookie identity mismatch without broadcasting a global logout', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ code: 'SESSION_IDENTITY_CHANGED' }, { status: 401 })))
    render(<AccountThemeProvider authUserId="stale-a"><ExistingAppGate /></AccountThemeProvider>)
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)).toBeNull()
  })

  it('treats a PUT identity mismatch as a local gate too', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: 0 }))
      .mockResolvedValueOnce(Response.json({ code: 'SESSION_IDENTITY_CHANGED' }, { status: 401 })))
    render(<AccountThemeProvider authUserId="stale-a"><ExistingAppGate /></AccountThemeProvider>)
    const button = await screen.findByRole('button', { name: '工作区：indigo' })
    act(() => button.click())
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(localStorage.getItem(SESSION_REVOKED_STORAGE_KEY)).toBeNull()
  })

  it('shows a readonly default theme in an authenticated compatibility workspace with no PassAuth actor', () => {
    const fetchImpl = vi.fn()
    const cacheRead = vi.spyOn(Storage.prototype, 'getItem')
    const cacheWrite = vi.spyOn(Storage.prototype, 'setItem')
    vi.stubGlobal('fetch', fetchImpl)
    render(<AccountThemeProvider authUserId={null}><ReadOnlyWorkspace /></AccountThemeProvider>)
    expect(screen.getByText('工作区：turquoise · 只读 · 当前模式无法保存主题设置')).toBeTruthy()
    expect(fetchImpl).not.toHaveBeenCalled()
    expect(cacheRead).not.toHaveBeenCalled()
    expect(cacheWrite).not.toHaveBeenCalled()
    cacheRead.mockRestore()
    cacheWrite.mockRestore()
  })

  it('treats focus and same-actor storage changes as read signals only', async () => {
    const fetchImpl = vi.fn().mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: 0 }))
      .mockResolvedValueOnce(Response.json({ theme: 'graphite', revision: 1 }))
      .mockResolvedValueOnce(Response.json({ theme: 'turquoise', revision: 2 }))
    vi.stubGlobal('fetch', fetchImpl)
    render(<AccountThemeProvider authUserId="actor"><Workspace /></AccountThemeProvider>)
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：indigo' })).toBeTruthy())
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：graphite' })).toBeTruthy())
    act(() => window.dispatchEvent(new StorageEvent('storage', {
      key: 'trada.theme.v1:actor', newValue: JSON.stringify({ version: 1, theme: 'terracotta' }),
    })))
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：turquoise' })).toBeTruthy())
    expect(fetchImpl).toHaveBeenCalledTimes(3)
  })

  it('delivers an async save error to the existing App toast when the theme menu is closed, once per error change', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: 0 }))
      .mockResolvedValueOnce(new Response(null, { status: 403 })))
    const toastEvent = vi.fn()
    window.addEventListener('passauth:toast', toastEvent)
    const view = render(<AccountThemeProvider authUserId="actor" toastEventName="passauth:toast">
      <ToastProvider eventName="passauth:toast"><Workspace /></ToastProvider>
    </AccountThemeProvider>)
    const button = await screen.findByRole('button', { name: '工作区：indigo' })
    act(() => button.click())
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('主题保存未被接受'))
    expect(toastEvent).toHaveBeenCalledTimes(1)
    expect((toastEvent.mock.calls[0][0] as CustomEvent).detail).toMatchObject({ tone: 'error' })
    view.rerender(<AccountThemeProvider authUserId="actor" toastEventName="passauth:toast">
      <ToastProvider eventName="passauth:toast"><Workspace /></ToastProvider>
    </AccountThemeProvider>)
    expect(toastEvent).toHaveBeenCalledTimes(1)
    window.removeEventListener('passauth:toast', toastEvent)
  })

  it('does not emit a normal theme error toast for 401', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 401 })))
    const toastEvent = vi.fn()
    window.addEventListener('passauth:toast', toastEvent)
    render(<AccountThemeProvider authUserId="actor" toastEventName="passauth:toast">
      <ToastProvider eventName="passauth:toast"><ExistingAppGate /></ToastProvider>
    </AccountThemeProvider>)
    await waitFor(() => expect(screen.getAllByRole('dialog')).toHaveLength(1))
    expect(toastEvent).not.toHaveBeenCalled()
    window.removeEventListener('passauth:toast', toastEvent)
  })

  it('renders immediately from cached actor theme without second fullscreen loading', async () => {
    localStorage.setItem('trada.theme.v1:actor-cached', JSON.stringify({ version: 1, theme: 'indigo' }))
    const pending = deferred<Response>()
    vi.stubGlobal('fetch', vi.fn(() => pending.promise))
    render(<AccountThemeProvider authUserId="actor-cached"><Workspace /></AccountThemeProvider>)
    expect(screen.queryByText('正在读取主题设置…')).toBeNull()
    expect(screen.getByRole('button', { name: '工作区：indigo' })).toBeTruthy()
    await act(async () => { pending.resolve(Response.json({ theme: 'terracotta', revision: 1 })); await pending.promise })
    await waitFor(() => expect(screen.getByRole('button', { name: '工作区：terracotta' })).toBeTruthy())
  })

  it('does not emit error toast when background focus refresh fails', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ theme: 'indigo', revision: 0 }))
      .mockRejectedValueOnce(new Error('offline')))
    const toastEvent = vi.fn()
    window.addEventListener('passauth:toast', toastEvent)
    render(<AccountThemeProvider authUserId="actor" toastEventName="passauth:toast">
      <ToastProvider eventName="passauth:toast"><Workspace /></ToastProvider>
    </AccountThemeProvider>)
    await screen.findByRole('button', { name: '工作区：indigo' })
    act(() => window.dispatchEvent(new Event('focus')))
    await waitFor(() => expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2))
    expect(toastEvent).not.toHaveBeenCalled()
    window.removeEventListener('passauth:toast', toastEvent)
  })
})
