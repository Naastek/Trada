// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest'
import { act, fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FEISHU_EMBED_LEAVE_EVENT } from '../../../integrations/feishuIdentity/navigation'
import { App } from './App'
import { render } from './App.testHelpers'
import { createPassAuthFixture } from './App.testFixture'

const { mockFetchForAdmin } = createPassAuthFixture()

beforeEach(() => {
  vi.restoreAllMocks()
  window.history.replaceState(null, '', '/trada/passauth/?view=account&integration=seal')
  mockFetchForAdmin()
})
afterEach(() => vi.restoreAllMocks())

describe('Feishu cross-view browser history guard', () => {
  it('keeps the accepted business editor when the personal settings shortcut is declined', async () => {
    window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal&connection=primary')
    render(<App />)
    const original = await screen.findByTitle('Seal 飞书集成') as HTMLIFrameElement
    const accepted = window.location.href
    const guard = vi.fn((event: Event) => (event as CustomEvent).detail.respond(Promise.resolve(false)))
    original.contentWindow!.addEventListener(FEISHU_EMBED_LEAVE_EVENT, guard)
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    fireEvent.click(screen.getAllByRole('button', { name: '飞书账号' }).at(-1)!)
    await waitFor(() => expect(guard).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(window.location.href).toBe(accepted))
    expect(screen.getByTitle('Seal 飞书集成')).toBe(original)
    expect(screen.queryByRole('dialog', { name: '飞书账号绑定' })).not.toBeInTheDocument()
  })

  it.each(['back', 'forward'] as const)('restores the exact Feishu entry when %s navigation is declined', async direction => {
    const user = userEvent.setup()
    if (direction === 'forward') window.history.replaceState(null, '', '/trada/passauth/?view=feishu&integration=seal')
    render(<App />)
    if (direction === 'back') {
      await screen.findByRole('heading', { name: '我的账号' })
      await user.click(screen.getByRole('button', { name: '飞书集成' }))
    } else {
      await screen.findByRole('heading', { name: '飞书集成' })
      await user.click(screen.getByRole('button', { name: '我的账号' }))
      await screen.findByRole('heading', { name: '我的账号' })
      await act(async () => window.history.back())
    }
    const original = await screen.findByTitle('Seal 飞书集成') as HTMLIFrameElement
    const accepted = window.location.href
    const guard = vi.fn((event: Event) => (event as CustomEvent).detail.respond(Promise.resolve(false)))
    original.contentWindow!.addEventListener(FEISHU_EMBED_LEAVE_EVENT, guard)
    await act(async () => window.history[direction]())
    await waitFor(() => expect(guard).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(window.location.href).toBe(accepted))
    expect(screen.getByTitle('Seal 飞书集成')).toBe(original)
    expect(screen.getByRole('heading', { name: '飞书集成' })).toBeInTheDocument()
  })
})
