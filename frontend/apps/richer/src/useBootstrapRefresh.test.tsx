import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { richerApi, type Bootstrap } from './api'
import { useBootstrapRefresh } from './useBootstrapRefresh'

afterEach(() => { cleanup(); vi.restoreAllMocks() })
function deferred<T>() { let resolve!: (value: T) => void; let reject!: (error: unknown) => void; const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no }); return { promise, resolve, reject } }
const boot = (name: string) => ({ actor: { displayName: name }, capabilities: {} }) as Bootstrap

it('aborts a replaced read and refuses its late success without covering the latest state', async () => {
  const old = deferred<Bootstrap>(), current = deferred<Bootstrap>()
  const read = vi.spyOn(richerApi, 'bootstrap').mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  const { result } = renderHook(() => useBootstrapRefresh())
  let first!: Promise<unknown>, second!: Promise<unknown>
  act(() => { first = result.current.refresh().catch(error => error); second = result.current.refresh() })
  expect(read.mock.calls[0][0]?.aborted).toBe(true)
  await act(async () => { current.resolve(boot('new')); await second })
  await act(async () => { old.resolve(boot('old')); await first })
  expect(result.current.boot?.actor.displayName).toBe('new')
  expect(result.current.failure).toBeNull()
  expect(result.current.loading).toBe(false)
})

it('ignores stale failures, supports retry after the current failure, and aborts unmounted reads', async () => {
  const old = deferred<Bootstrap>(), latest = deferred<Bootstrap>(), pending = deferred<Bootstrap>()
  const read = vi.spyOn(richerApi, 'bootstrap').mockReturnValueOnce(old.promise).mockReturnValueOnce(latest.promise).mockResolvedValueOnce(boot('retry')).mockReturnValueOnce(pending.promise)
  const { result, unmount } = renderHook(() => useBootstrapRefresh())
  let first!: Promise<unknown>, second!: Promise<unknown>
  act(() => { first = result.current.refresh().catch(error => error); second = result.current.refresh().catch(error => error) })
  await act(async () => { latest.reject(new Error('current failure')); await second; old.reject(new Error('stale failure')); await first })
  expect(result.current.failure).toMatchObject({ message: 'current failure' })
  await act(async () => { await result.current.refresh() })
  expect(result.current.failure).toBeNull()
  expect(result.current.boot?.actor.displayName).toBe('retry')
  let abandoned!: Promise<unknown>
  act(() => { abandoned = result.current.refresh().catch(error => error) })
  unmount()
  expect(read.mock.calls[3][0]?.aborted).toBe(true)
  pending.resolve(boot('abandoned'))
  expect(await abandoned).toMatchObject({ name: 'AbortError' })
})

it('preserves 401 as a terminal load error when session revocation cancels the read', async () => {
  const { ApiError, RICHER_SESSION_EXPIRED_EVENT } = await import('./api')
  vi.spyOn(richerApi, 'bootstrap').mockImplementationOnce(async () => { window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT)); throw new ApiError('Session expired', 401) })
  const { result } = renderHook(() => useBootstrapRefresh())
  await act(async () => { await result.current.refresh().catch(() => undefined) })
  expect(result.current.failure).toMatchObject({ status: 401 })
  expect(result.current.loading).toBe(false)
})

it('leaves an authenticated workspace to the shared session gate on 401', async () => {
  const { ApiError, RICHER_SESSION_EXPIRED_EVENT } = await import('./api')
  vi.spyOn(richerApi, 'bootstrap').mockResolvedValueOnce(boot('current')).mockImplementationOnce(async () => { window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT)); throw new ApiError('Session expired', 401) })
  const { result } = renderHook(() => useBootstrapRefresh())
  await act(async () => { await result.current.refresh() })
  await act(async () => { await result.current.refresh().catch(() => undefined) })
  expect(result.current.boot?.actor.displayName).toBe('current')
  expect(result.current.failure).toBeNull()
  expect(result.current.loading).toBe(false)
})

it.each(['replace', 'unmount'] as const)('cancels customer-title enrichment on %s without publishing the stale workspace', async mode => {
  const titles = deferred<NonNullable<Bootstrap['customerTitles']>>()
  const initial = boot('initial'), stale = { ...boot('stale'), capabilities: { manageMasterData: true } } as Bootstrap
  vi.spyOn(richerApi, 'bootstrap').mockResolvedValueOnce(initial).mockResolvedValueOnce(stale).mockResolvedValueOnce(boot('latest'))
  const readTitles = vi.spyOn(richerApi, 'customerTitleReferences').mockReturnValueOnce(titles.promise)
  const { result, unmount } = renderHook(() => useBootstrapRefresh())
  await act(async () => { await result.current.refresh() })
  let quiet!: Promise<unknown>
  await act(async () => { quiet = result.current.refresh({ quiet: true, customerTitles: true }).catch(error => error) })
  expect(readTitles).toHaveBeenCalledOnce()
  expect(result.current.boot).toBe(initial)
  if (mode === 'replace') await act(async () => { await result.current.refresh() })
  else unmount()
  expect(readTitles.mock.calls[0][0]?.aborted).toBe(true)
  await act(async () => { titles.resolve([]); await quiet })
  expect(result.current.boot?.actor.displayName).toBe(mode === 'replace' ? 'latest' : 'initial')
  expect(await quiet).toMatchObject({ name: 'AbortError' })
})

it('refreshes shared directories on focus while retaining business collections and showing refresh errors without discarding the workspace', async () => {
  const initial = { ...boot('reader'), products: [], parties: [], ownEntities: [], customerGroups: [], categories: [], deals: [{ id: 'draft-deal' }] } as unknown as Bootstrap
  vi.spyOn(richerApi, 'bootstrap').mockResolvedValue(initial)
  vi.spyOn(richerApi, 'products').mockResolvedValue([{ id: 'new-product' }] as Bootstrap['products'])
  vi.spyOn(richerApi, 'parties').mockResolvedValue([])
  vi.spyOn(richerApi, 'ownEntities').mockResolvedValue([])
  vi.spyOn(richerApi, 'customerGroups').mockResolvedValue([])
  vi.spyOn(richerApi, 'categories').mockResolvedValue([])
  const { result } = renderHook(() => useBootstrapRefresh())
  await act(async () => { await result.current.refresh() })
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(result.current.boot?.products).toEqual([{ id: 'new-product' }])
  expect(result.current.boot?.deals).toBe(initial.deals)
  vi.mocked(richerApi.products).mockRejectedValue(new Error('shared read failed'))
  await act(async () => { window.dispatchEvent(new Event('focus')) })
  expect(result.current.commonDataError).toBe('shared read failed')
  expect(result.current.boot?.products).toEqual([{ id: 'new-product' }])
  expect(result.current.failure).toBeNull()
})
