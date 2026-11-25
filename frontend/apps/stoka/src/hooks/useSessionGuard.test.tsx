import { renderHook, act } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { FOLIO_SESSION_EXPIRED_EVENT } from '../../../../integrations/folioCatalog'
import { useSessionGuard } from './useSessionGuard'

vi.mock('../../../../integrations/passAuthSession', () => ({
  checkPassAuthSession: vi.fn(async () => ({ authenticated: true })),
}))

vi.mock('../api/client', () => ({
  SESSION_EXPIRED_EVENT: 'stoka:session-expired',
  refreshPassAuthSession: vi.fn(async () => undefined),
  requestJson: vi.fn(async () => ({ user: { id: 'u1' } })),
}))

describe('useSessionGuard', () => {
  it('marks session expired when shared Folio API dispatches folio:session-expired on 401', () => {
    const { result } = renderHook(() => useSessionGuard(true))
    expect(result.current).toBe(false)

    act(() => {
      window.dispatchEvent(new Event(FOLIO_SESSION_EXPIRED_EVENT))
    })

    expect(result.current).toBe(true)
  })
})
