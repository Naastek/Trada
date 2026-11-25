import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { afterEach, describe, expect, it } from 'vitest'
import { createFolioSigningAsset, ensureCoreSchema } from '@trada/core-db'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

const TINY_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

const tempDirs: string[] = []
afterEach(() => {
  while (tempDirs.length > 0) rmSync(tempDirs.pop()!, { recursive: true, force: true })
})

describe('FormDesk Core PG signing assets integration', () => {
  it('loads personal signatures by auth_user_id and public stamps from folio.signing_assets', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'formdesk-core-signing-'))
    tempDirs.push(dir)
    const mem = newDb()
    const { Pool } = mem.adapters.createPg()
    const rawPool = new Pool()
    await ensureCoreSchema(rawPool)
    const corePool = {
      query: (sql: string, params?: unknown[]) => {
        if (sql.toLowerCase().includes('from folio.contracts')) {
          return Promise.resolve({ rows: [] })
        }
        return rawPool.query(sql, params)
      },
    }

    await corePool.query(
      `INSERT INTO folio.records (id, kind, code, fields) VALUES ('ent-own-1', 'entities', 'FE-000001', $1::jsonb)`,
      [JSON.stringify({ 全名: '吉维尼贸易', 简称: '吉维尼', 主体用途: ['我方主体'], 资料状态: '正常' })],
    )

    const stamp = await createFolioSigningAsset(corePool, {
      kind: 'stamp',
      name: '吉维尼公章',
      entityId: 'ent-own-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    const mySig = await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '管理员签名',
      ownerAuthUserId: 'auth-admin-1',
      imageData: TINY_PNG,
      isDefault: true,
    })
    await createFolioSigningAsset(corePool, {
      kind: 'signature',
      name: '他人签名',
      ownerAuthUserId: 'auth-other-2',
      imageData: TINY_PNG,
    })

    const sqlitePath = path.join(dir, 'formdesk.sqlite')
    const repository = createRepository({ sqlitePath })
    const admin = repository.listUsers().find((u) => u.role === 'admin')!
    const rawDb = new DatabaseSync(sqlitePath)
    rawDb.prepare('update users set auth_user_id = ? where id = ?').run('auth-admin-1', admin.id)
    rawDb.close()

    const app = createApp(repository, {
      corePool,
      platformAuthMode: 'required',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-admin-1',
        username: admin.username,
        displayName: admin.name,
        isPlatformAdmin: true,
      }),
    })

    const boot = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok')
    expect(boot.status).toBe(200)
    const ids = boot.body.signingPresets.map((p: { id: string }) => p.id)
    expect(ids).toContain(stamp.id)
    expect(ids).toContain(mySig.id)
    expect(ids).toHaveLength(2)

    const sigPreset = boot.body.signingPresets.find((p: { id: string }) => p.id === mySig.id)
    expect(sigPreset.userId).toBe(admin.id)

    // Updating defaultLayers via PUT /api/signing-presets/:id persists into Core PG
    const updated = await request(app)
      .put(`/api/signing-presets/${stamp.id}`)
      .set('Cookie', 'passauth_session=ok')
      .send({
        kind: 'stamp',
        name: '吉维尼公章',
        imageData: TINY_PNG,
        serviceCompanyId: 'ent-own-1',
        documentSides: ['pickup'],
        defaultLayers: { pickup: { x: 111, y: 222, width: 130 } },
        isDefault: true,
      })
    expect(updated.status).toBe(200)
    expect(updated.body.defaultLayers).toEqual({ pickup: { x: 111, y: 222, width: 130 } })

    repository.close()
  })
})
