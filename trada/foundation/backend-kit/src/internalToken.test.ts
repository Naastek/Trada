import express from 'express'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createTestServerRegistry } from '../../../tooling/test-fixtures/http-server.mjs'

import { createInternalPlatformTokenGuard } from './internalToken'

class UnauthorizedError extends Error {
  status = 401
}

const servers = createTestServerRegistry()
afterEach(() => servers.closeAll())

function createTestApp(expectedToken: string) {
  const app = express()
  app.get('/internal/health', createInternalPlatformTokenGuard({
    expectedToken,
    createUnauthorizedError: () => new UnauthorizedError('internal token rejected'),
  }), (_request, response) => {
    response.status(204).end()
  })
  app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
    const status = error instanceof UnauthorizedError ? error.status : 500
    response.status(status).json({ message: error instanceof Error ? error.message : 'unknown error' })
  })
  return app
}

describe('internal platform token HTTP guard', () => {
  it('rejects a missing or wrong header before the internal route runs', async () => {
    const app = createTestApp('known-secret')

    const server = await servers.listen(app)
    await request(server).get('/internal/health').expect(401, { message: 'internal token rejected' })
    await request(server).get('/internal/health').set('X-Trada-Internal-Token', 'wrong-secret').expect(401, { message: 'internal token rejected' })
  })

  it('allows an exact non-empty token and rejects a missing expected token', async () => {
    await request(await servers.listen(createTestApp('known-secret')))
      .get('/internal/health')
      .set('X-Trada-Internal-Token', 'known-secret')
      .expect(204)

    await request(await servers.listen(createTestApp('')))
      .get('/internal/health')
      .set('X-Trada-Internal-Token', 'known-secret')
      .expect(401)
  })
})
