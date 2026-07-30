import { describe, expect, it, vi } from 'vitest'

import { fetchPassAuthSealUsers } from './passauthUsers.js'

describe('fetchPassAuthSealUsers', () => {
  it('loads current Seal grantees and platform admins from the trusted PassAuth endpoint', async () => {
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({
      accounts: [{ id: 'auth-1', username: 'operator', displayName: 'Seal 同事', isPlatformAdmin: false }],
    }), { status: 200 })) as unknown as typeof fetch

    await expect(fetchPassAuthSealUsers({
      internalToken: 'test-internal-token',
      platformAuthVerifyUrl: 'http://passauth.test/internal/passauth/module-access/seal',
      fetchImpl,
    })).resolves.toEqual([{ authUserId: 'auth-1', displayName: 'Seal 同事', isPlatformAdmin: false }])

    expect(fetchImpl).toHaveBeenCalledWith(
      new URL('http://passauth.test/internal/passauth/module-users/seal?includePlatformAdmins=true'),
      expect.objectContaining({ headers: expect.objectContaining({ 'x-trada-internal-token': 'test-internal-token' }) }),
    )
  })

  it('fails closed when PassAuth cannot provide a valid user list', async () => {
    const fetchImpl = vi.fn(async () => new Response('{}', { status: 500 })) as unknown as typeof fetch
    await expect(fetchPassAuthSealUsers({
      internalToken: 'test-internal-token',
      platformAuthVerifyUrl: 'http://passauth.test',
      fetchImpl,
    })).rejects.toMatchObject({ status: 503 })
  })
})
