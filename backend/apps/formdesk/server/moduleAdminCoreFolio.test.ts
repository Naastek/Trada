import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository } from './repository.js'

describe('FormDesk moduleAdminRoutes Core PG customer catalog & /api/health', () => {
  it('reads latest active customers from Core PG folio.records and allows granting them, while falling back locally without corePool', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'formdesk-admin-core-'))
    const repo = createRepository({ sqlitePath: join(dir, 'formdesk.sqlite') })
    try {
      repo.provisionPlatformUserProfile('auth-member-1', { username: 'member1', displayName: '成员甲' })

      const corePool = {
        query: async () => ({
          rows: [
            {
              id: 'folio-cust-new',
              kind: 'entities',
              availability: 'available',
              fields: {
                主体用途: ['往来主体'],
                往来角色: ['客户'],
                全名: 'Folio 新建客户有限公司',
                简称: 'Folio 新客',
                资料状态: '正常',
              },
            },
            {
              id: 'folio-cust-disabled',
              kind: 'entities',
              availability: 'available',
              fields: {
                主体用途: ['往来主体'],
                往来角色: ['客户'],
                全名: '已停用客户',
                资料状态: '停用',
              },
            },
          ],
        }),
      }

      const appWithCore = createApp(repo, {
        internalPlatformToken: 'internal-secret',
        platformAuthMode: 'required',
        corePool: corePool as never,
      })

      // Public /api/health is accessible without authentication even in required mode
      const healthRes = await request(appWithCore).get('/api/health').expect(200)
      expect(healthRes.body).toEqual({ status: 'ok', app: 'formdesk', runtimeEnabled: true })

      // /internal/platform/customers reads live active customers from Core PG
      const customersRes = await request(appWithCore)
        .get('/internal/platform/customers')
        .set('x-trada-internal-token', 'internal-secret')
        .expect(200)
      expect(customersRes.body.customers).toEqual([
        { id: 'folio-cust-new', name: 'Folio 新建客户有限公司', shortName: 'Folio 新客', status: 'active' },
      ])

      // Granting a Core PG customer UUID succeeds without requiring a local SQLite shadow row
      const grantRes = await request(appWithCore)
        .put('/internal/platform/users/auth-member-1/customer-permissions')
        .set('x-trada-internal-token', 'internal-secret')
        .send({
          actorAuthUserId: 'auth-admin',
          targetIsPlatformAdmin: false,
          customerIds: ['folio-cust-new'],
        })
        .expect(200)
      expect(grantRes.body.profile.customerIds).toEqual(['folio-cust-new'])

      // Without corePool (local unit-test fallback), falls back to local SQLite customers
      const appLocalOnly = createApp(repo, {
        internalPlatformToken: 'internal-secret',
        platformAuthMode: 'required',
      })
      const fallbackRes = await request(appLocalOnly)
        .get('/internal/platform/customers')
        .set('x-trada-internal-token', 'internal-secret')
        .expect(200)
      expect(Array.isArray(fallbackRes.body.customers)).toBe(true)
    } finally {
      repo.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
