import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useFolioSource } from './useFolioSource'

function SourceStatus() {
  const source = useFolioSource('customers', 'customer-1')
  return <span>{source.status}</span>
}

describe('useFolioSource', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses FormDesk session handling when Folio returns 401', async () => {
    const onSessionExpired = vi.fn()
    window.addEventListener('formdesk:session-expired', onSessionExpired)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '登录已失效' }), { status: 401 })))

    render(<SourceStatus />)

    await waitFor(() => expect(onSessionExpired).toHaveBeenCalledTimes(1))
    expect(await screen.findByText('error')).toBeInTheDocument()
    window.removeEventListener('formdesk:session-expired', onSessionExpired)
  })
})
