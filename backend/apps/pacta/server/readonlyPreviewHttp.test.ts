import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createPactaApp } from './createApp.js'
import { PactaStore } from './pactaStore.js'

describe('Pacta readonly preview HTTP boundary', () => {
  it('loads target view without writing user_profiles and blocks mutations or mismatched preview IDs', async () => {
    const db = newDb()
    const { Pool: MemPool } = db.adapters.createPg()
    const pool = new MemPool() as unknown as Pool
    const store = new PactaStore(pool)
    await store.init()

    const preview = {
      id: 'preview-pacta-1',
      readOnly: true as const,
      expiresAt: new Date(Date.now() + 900_000).toISOString(),
      actor: { accountId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true as const },
      target: { accountId: 'target-1', username: 'dispatcher1', displayName: '目标跟单员' },
    }
    const app = createPactaApp(store, {
      platformAuthMode: 'required',
      verifyPlatformAccess: async ({ previewToken }) => ({
        moduleKey: 'pacta',
        accountId: previewToken ? preview.target.accountId : preview.actor.accountId,
        username: previewToken ? preview.target.username : preview.actor.username,
        displayName: previewToken ? preview.target.displayName : preview.actor.displayName,
        isPlatformAdmin: !previewToken,
        ...(previewToken ? { readonlyPreview: preview } : {}),
      }),
    })

    const headers = {
      Cookie: 'passauth_session=synthetic; passauth_readonly_preview=synthetic',
      'x-trada-preview-id': preview.id,
    }

    const bootstrap = await request(app).get('/api/bootstrap').set(headers).expect(200)
    expect(bootstrap.headers['cache-control']).toBe('no-store')
    expect(bootstrap.body.actor).toMatchObject({
      authUserId: 'target-1',
      username: 'dispatcher1',
      displayName: '目标跟单员',
      isPlatformAdmin: false,
      role: 'dispatcher',
    })

    const profilesAfterRead = await pool.query('SELECT auth_user_id FROM pacta.user_profiles WHERE auth_user_id = $1', ['target-1'])
    expect(profilesAfterRead.rows).toHaveLength(0)

    await request(app).get('/api/bootstrap').set({ ...headers, 'x-trada-preview-id': 'stale-id' }).expect(403)
    await request(app).put('/api/preferences').set(headers).send({ phone: '13800000000' }).expect(403)
    await request(app).post('/api/dispatches').set(headers).send({}).expect(403)
  })
})
