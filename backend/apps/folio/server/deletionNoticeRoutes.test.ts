import express from 'express'
import { once } from 'node:events'
import type { Server } from 'node:http'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createDeletionNoticeRoutes, type DeletionNoticeActions } from './deletionNoticeRoutes.js'
import { HttpError } from './httpError.js'
import type { AuthOptions } from './auth.js'

const servers: Server[] = []
afterEach(async () => { await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())))) })

async function fixture(options: AuthOptions = {}) {
  const actions = { list: vi.fn(() => []), read: vi.fn(() => ({ readAt: 'now' })), restore: vi.fn(async () => ({ status: 'restored' })), bindRestore: vi.fn(async () => ({ status: 'restored' })) } satisfies DeletionNoticeActions
  const app = express()
  app.use(express.json(), createDeletionNoticeRoutes(actions, options))
  app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => { void _next; res.status(error instanceof HttpError ? error.status : 500).json({ error: error instanceof Error ? error.message : 'failed' }) })
  const server = app.listen(0, '127.0.0.1')
  servers.push(server)
  await once(server, 'listening')
  return { app: server, actions }
}

describe('Folio notification-only grant boundary', () => {
  it.each(['header', 'query', 'cookie'])('rejects preview identity via %s before notification or restoration actions', async (source) => {
    const { app, actions } = await fixture({ verifyPlatformAccess: async ({ moduleKey }) => ({ accountId: 'admin', username: 'admin', moduleKey, isPlatformAdmin: true }) })
    for (const path of ['/deletion-notices', '/deletion-notices/id/read', '/deletions/id/restore', '/deletions/id/restore-binding']) {
      const url = `${path}?app=folio${source === 'query' ? '&readonlyPreview=old-preview' : ''}`
      const call = path === '/deletion-notices' ? request(app).get(url) : request(app).post(url)
      call.set('Cookie', `passauth_session=synthetic${source === 'cookie' ? '; passauth_readonly_preview=synthetic' : ''}`)
      if (source === 'header') call.set('x-trada-preview-id', 'old-preview')
      await call.send({ version: 1, externalId: 'recSynthetic', confirmed: true }).expect(403)
    }
    for (const action of Object.values(actions)) expect(action).not.toHaveBeenCalled()
  })
  it('requires a valid session and an explicitly supported app', async () => {
    const { app, actions } = await fixture()
    await request(app).get('/deletion-notices?app=stoka').expect(401)
    await request(app).get('/deletion-notices?app=platform').expect(400)
    expect(actions.list).not.toHaveBeenCalled()
  })
  it('uses the consumer app grant without implicitly authorizing Folio maintenance', async () => {
    const verify = vi.fn(async (input: { moduleKey: string }) => {
      if (input.moduleKey !== 'stoka') throw Object.assign(new Error('无权访问该应用'), { status: 403 })
      return { accountId: 'user-a', username: 'a', displayName: '用户甲', moduleKey: 'stoka' as const, isPlatformAdmin: false }
    })
    const { app, actions } = await fixture({ verifyPlatformAccess: verify })
    const response = await request(app).get('/deletion-notices?app=stoka').set('cookie', 'passauth_session=synthetic').expect(200)
    expect(response.body.canRestore).toBe(false)
    expect(actions.list).toHaveBeenCalledWith('user-a', 'stoka')
    await request(app).post('/deletions/notice/restore').set('cookie', 'passauth_session=synthetic').send({ version: 1 }).expect(403)
    expect(actions.restore).not.toHaveBeenCalled()
  })
  it('takes read identity only from the validated session', async () => {
    const { app, actions } = await fixture({ verifyPlatformAccess: async ({ moduleKey }) => ({ accountId: 'user-a', username: 'a', moduleKey, isPlatformAdmin: false }) })
    await request(app).post('/deletion-notices/notice/read?app=formdesk').set('cookie', 'passauth_session=synthetic').send({ authUserId: 'user-b', readForEveryone: true }).expect(200)
    expect(actions.read).toHaveBeenCalledWith('notice', 'user-a', 'formdesk')
  })
  it('rejects a verifier envelope for another app', async () => {
    const { app, actions } = await fixture({ verifyPlatformAccess: async () => ({ accountId: 'user-a', username: 'a', moduleKey: 'folio' }) })
    await request(app).get('/deletion-notices?app=richer').set('cookie', 'passauth_session=synthetic').expect(403)
    expect(actions.list).not.toHaveBeenCalled()
  })
  it('restricts recovery to platform administrators and validates the version', async () => {
    const ordinary = await fixture({ authOverride: { authUserId: 'editor', username: 'e', displayName: '维护人', isPlatformAdmin: false, canEdit: true } })
    await request(ordinary.app).post('/deletions/notice/restore').send({ version: 1 }).expect(403)
    const { app, actions } = await fixture({ authOverride: { authUserId: 'admin', username: 'a', displayName: '管理员', isPlatformAdmin: true, canEdit: true } })
    await request(app).post('/deletions/notice/restore').send({ version: 0 }).expect(400)
    await request(app).post('/deletions/notice/restore').send({ version: 2, actorAuthUserId: 'spoof' }).expect(200)
    expect(actions.restore).toHaveBeenCalledWith('notice', 2, { authUserId: 'admin', displayName: '管理员' })
  })
  it('requires administrator confirmation before binding an uncertain restore record', async () => {
    const ordinary = await fixture({ authOverride: { authUserId: 'editor', username: 'e', displayName: '维护人', isPlatformAdmin: false, canEdit: true } })
    await request(ordinary.app).post('/deletions/notice/restore-binding').send({ version: 2, externalId: 'recNewCandidate', confirmed: true }).expect(403)
    const { app, actions } = await fixture({ authOverride: { authUserId: 'admin', username: 'a', displayName: '管理员', isPlatformAdmin: true, canEdit: true } })
    await request(app).post('/deletions/notice/restore-binding').send({ version: 2, externalId: 'recNewCandidate' }).expect(400)
    await request(app).post('/deletions/notice/restore-binding').send({ version: 2, externalId: '../other', confirmed: true }).expect(400)
    await request(app).post('/deletions/notice/restore-binding').send({ version: 2, externalId: 'recNewCandidate', confirmed: true }).expect(200)
    expect(actions.bindRestore).toHaveBeenCalledWith('notice', 2, 'recNewCandidate', { authUserId: 'admin', displayName: '管理员' })
  })

})
