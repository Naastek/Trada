import express from 'express'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import {
  computeEffectiveCapabilityKeys,
  createSqliteCapabilityPermissions,
  registerCapabilityRoutes,
  type CapabilityItem,
} from './capabilityPermissions.js'
import { HttpError } from './httpError.js'
import { openTradaSqlite } from './sqlite.js'

const CATALOG: CapabilityItem[] = [
  { key: 'items.view', label: '查看', group: '基础' },
  { key: 'items.edit', label: '编辑', group: '基础', requires: ['items.view'] },
  { key: 'admin.manage', label: '管理', group: '管理', adminOnly: true },
]

describe('createSqliteCapabilityPermissions', () => {
  it('enforces cascading requires, optimistic locking, audit trail and internal routes', async () => {
    const db = openTradaSqlite(':memory:')
    try {
      const perms = createSqliteCapabilityPermissions({ db, tablePrefix: 'demo', catalog: CATALOG })
      expect(computeEffectiveCapabilityKeys(CATALOG, ['items.view'], false)).toEqual([])
      expect(perms.get('u1', false).effectivePermissionKeys).toEqual(['items.view', 'items.edit'])
      expect(perms.get('u1', true).effectivePermissionKeys).toEqual(['items.view', 'items.edit', 'admin.manage'])

      const updated = perms.set('u1', {
        version: 0,
        deniedKeys: ['items.view'],
        actorAuthUserId: 'admin-1',
        targetIsPlatformAdmin: false,
      })
      expect(updated.version).toBe(1)
      expect(updated.effectivePermissionKeys).toEqual([])
      expect(() =>
        perms.set('u1', {
          version: 0,
          deniedKeys: [],
          actorAuthUserId: 'admin-1',
          targetIsPlatformAdmin: false,
        }),
      ).toThrow(HttpError)

      const app = express()
      registerCapabilityRoutes(app, perms, 'secret-token')
      app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
        void _next
        const status = err instanceof HttpError ? err.status : 500
        res.status(status).json({ message: err instanceof Error ? err.message : 'error' })
      })

      await request(app).get('/internal/platform/users/u1/capabilities?targetIsPlatformAdmin=false').expect(401)
      const res = await request(app)
        .get('/internal/platform/users/u1/capabilities?targetIsPlatformAdmin=false')
        .set('x-trada-internal-token', 'secret-token')
        .expect(200)
      expect(res.body.version).toBe(1)
      expect(res.body.deniedKeys).toEqual(['items.view'])
    } finally {
      db.close()
    }
  })
})
