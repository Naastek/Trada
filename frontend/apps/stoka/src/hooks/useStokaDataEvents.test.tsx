import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useStokaDataEvents } from './useStokaDataEvents'
import { STOKA_DATA_CHANGED_EVENT, notifyDataChanged } from '../api/client'

class Source extends EventTarget {
  static instances: Source[] = []
  close = vi.fn()
  onerror: (() => void) | null = null
  constructor(public url: string, public options: unknown) { super(); Source.instances.push(this) }
  emit(type: string, revision: string, reason = 'feishu-sync') { this.dispatchEvent(new MessageEvent(type, { data: JSON.stringify({ revision, reason }) })) }
}
afterEach(() => { vi.unstubAllGlobals(); Source.instances = [] })
describe('useStokaDataEvents', () => {
  it('receives committed changes, deduplicates HTTP responses, and only catches up on a changed reconnect version', async () => {
    vi.stubGlobal('EventSource', Source)
    const listener = vi.fn()
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, listener)
    const view = renderHook(() => useStokaDataEvents('user-a', true))
    const source = Source.instances[0]
    expect(source.url).toContain('/data-events')
    expect(source.options).toEqual({ withCredentials: true })
    await act(async () => { source.emit('ready', 'start'); source.emit('ready', 'start') })
    expect(listener).not.toHaveBeenCalled()
    await act(async () => { source.emit('change', 'sse-run-1', 'plan-amplification'); notifyDataChanged('sse-run-1', 'plan-amplification') })
    expect(listener).toHaveBeenCalledTimes(1)
    await act(async () => { source.emit('ready', 'missed-run') })
    expect(listener).toHaveBeenCalledTimes(2)
    await act(async () => { source.emit('change', 'arrival-run', 'shipment-delay'); notifyDataChanged('arrival-run', 'shipment-delay') })
    expect(listener).toHaveBeenCalledTimes(3)
    expect(listener.mock.calls[2][0].detail.reason).toBe('shipment-delay')
    view.unmount()
    expect(source.close).toHaveBeenCalledOnce()
    window.removeEventListener(STOKA_DATA_CHANGED_EVENT, listener)
  })
  it('waits for a fresh ready handshake when the same user reconnects after a gate', async () => {
    vi.stubGlobal('EventSource', Source)
    const view = renderHook(({ enabled }) => useStokaDataEvents('same-user', enabled), { initialProps: { enabled: true } })
    expect(view.result.current).toBe(false)
    await act(async () => Source.instances[0].emit('ready', 'ready-before-gate'))
    expect(view.result.current).toBe(true)
    view.rerender({ enabled: false })
    view.rerender({ enabled: true })
    expect(view.result.current).toBe(false)
    await act(async () => Source.instances[1].emit('ready', 'ready-after-gate'))
    expect(view.result.current).toBe(true)
  })
  it('does not connect behind the session gate and closes on account changes', () => {
    vi.stubGlobal('EventSource', Source)
    const view = renderHook(({ user, enabled }) => useStokaDataEvents(user, enabled), { initialProps: { user: 'a', enabled: false } })
    expect(Source.instances).toHaveLength(0)
    view.rerender({ user: 'a', enabled: true })
    const first = Source.instances[0]
    view.rerender({ user: 'b', enabled: true })
    expect(first.close).toHaveBeenCalledOnce()
    view.rerender({ user: 'b', enabled: false })
    expect(Source.instances[1].close).toHaveBeenCalledOnce()
  })
})
