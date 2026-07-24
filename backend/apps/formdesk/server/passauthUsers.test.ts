import { describe, expect, it, vi } from 'vitest'

import { fetchPassAuthFormDeskUsers } from './passauthUsers'

describe('fetchPassAuthFormDeskUsers', () => {
  it('loads the current enabled FormDesk users through the authenticated internal endpoint', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      accounts: [{ id: 'auth-1', username: 'operator', displayName: 'Operator' }],
    }), { status: 200 })) as unknown as typeof fetch

    await expect(fetchPassAuthFormDeskUsers({
      internalToken: 'test-internal-token',
      platformAuthVerifyUrl: 'http://passauth.test/internal/passauth/module-access/formdesk',
      fetchImpl,
    })).resolves.toEqual([{ authUserId: 'auth-1', username: 'operator', name: 'Operator' }])

    expect(fetchImpl).toHaveBeenCalledWith(
      new URL('http://passauth.test/internal/passauth/module-users/formdesk'),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-trada-internal-token': 'test-internal-token' }) }),
    )
  })

  it('fails closed when PassAuth cannot provide a valid user list', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ message: 'no' }), { status: 500 })) as unknown as typeof fetch
    await expect(fetchPassAuthFormDeskUsers({
      internalToken: 'test-internal-token',
      platformAuthVerifyUrl: 'http://passauth.test',
      fetchImpl,
    })).rejects.toMatchObject({ status: 503 })
  })
})
