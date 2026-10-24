/** Task-owned PassAuth HTTP and SQLite. Credentials exist only in this process. */
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdir, readFile } from 'node:fs/promises'
import { resolve, relative } from 'node:path'
import { createApp } from '../../../../../backend/apps/platform/server/createApp.ts'
import { createRepository } from '../../../../../backend/apps/platform/server/db/repository.ts'
import { hashPassword } from '../../../../../backend/apps/platform/server/auth/password.ts'
import { createHttpModuleAdminClient } from '../../../../../backend/apps/platform/server/moduleAdminClient.ts'
import { portFree, sha256 } from '../acceptance/runtime.mjs'

export async function startPassAuthFixture(run: any, stoka: { baseUrl: string; token: string }) {
  const dataDirectory = resolve(run.output, 'data', 'passauth')
  await mkdir(dataDirectory, { recursive: true })
  const sqlitePath = resolve(dataDirectory, 'passauth.sqlite')
  const repository = createRepository({ sqlitePath })
  const secret = () => randomBytes(36).toString('base64url')
  let accounts: Record<'admin' | 'normal' | 'other' | 'target' | 'uiTarget' | 'forced' | 'disabled', { id: string; username: string; password: string }>
  try {
    accounts = Object.fromEntries((['admin', 'normal', 'other', 'target', 'uiTarget', 'forced', 'disabled'] as const).map(role => {
      const username = `r1-${role}-${randomBytes(5).toString('hex')}`
      const password = secret()
      const account = repository.createAccount({ username, displayName: `R1 ${role}`, passwordHash: hashPassword(password),
        isPlatformAdmin: role === 'admin', status: role === 'disabled' ? 'disabled' : 'active',
        mustChangePassword: role === 'forced' })
      return [role, { id: account.id, username, password }]
    })) as typeof accounts
    for (const role of ['normal', 'other', 'target'] as const) {
      for (const moduleKey of ['formdesk', 'stoka', 'seal', 'expenses', 'richer', 'calculator', 'folio', 'buttercheck', 'label'] as const) {
        // Target starts without grants to exercise real Folio and Stoka opening.
        if (role === 'target') continue
        repository.setModuleGrant(accounts[role].id, moduleKey, true)
      }
    }
  } catch (error) {
    repository.close()
    throw error
  }
  const moduleAdminClient = createHttpModuleAdminClient({ stokaBaseUrl: stoka.baseUrl, internalToken: stoka.token })
  const listener = createServer(createApp(repository, { moduleAdminClient }))
  const resource: any = { kind: 'passauth-http-sqlite', cwd: relative(run.output, dataDirectory), pid: process.pid,
    port: null, closed: false, dataPreserved: false, authentication: 'real local PassAuth session and SQLite' }
  const close = run.own(resource, async (record: any) => {
    if (listener.listening) await new Promise<void>((done, reject) => {
      listener.close(error => error ? reject(error) : done()); listener.closeAllConnections()
    })
    repository.close()
    record.sqliteSha256 = sha256(await readFile(sqlitePath))
    record.dataPreserved = true
    record.retainedDirectory = relative(run.output, dataDirectory)
    if (record.port) { record.portReleased = await portFree(record.port); assert.equal(record.portReleased, true) }
  })
  try {
    listener.listen(0, '127.0.0.1'); await once(listener, 'listening')
    const address = listener.address(); assert.ok(address && typeof address !== 'string')
    resource.port = address.port; await run.save()
    return { origin: `http://127.0.0.1:${address.port}`, accounts, repository, close }
  } catch (error) { await close(); throw error }
}
