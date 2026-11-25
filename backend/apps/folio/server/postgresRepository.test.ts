import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createCoreFolioApp } from './createCoreApp.js'
import { PostgresFolioRepository } from './postgresRepository.js'

const authOptions = {
  authOverride: {
    authUserId: 'user-1',
    username: 'tester',
    displayName: '测试同事',
    isPlatformAdmin: false,
    canEdit: true,
  },
}

describe('Core PG Folio backend', () => {
  it('generates native FG/FE/FP/FL/FC codes immediately, manages contracts and allows all users to download PDFs', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'folio-pg-test-'))
    try {
      const db = newDb()
      const { Pool } = db.adapters.createPg()
      const pool = new Pool()
      const repo = new PostgresFolioRepository(pool, { storageDir: dir })
      await repo.init()
      const app = createCoreFolioApp(repo, { ...authOptions, labelToken: 'label-secret' })

      const gRes = await request(app)
        .post('/api/records/groups')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 集团名称: '正新集团', 往来角色: ['客户'] } })
      expect(gRes.status).toBe(201)
      expect(gRes.body.record.code).toBe('FG-000001')

      const ownRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '恒伟实创（上海）', 简称: '恒伟实创', 主体用途: ['我方主体'] } })
      expect(ownRes.status).toBe(201)
      expect(ownRes.body.record.code).toBe('FE-000001')

      const cpRes = await request(app)
        .post('/api/records/entities')
        .set('Cookie', 'passauth_session=ok')
        .send({ fields: { 全名: '爱味客（上海）', 简称: '爱味客', 主体用途: ['往来主体'], 往来角色: ['供应商'] } })
      expect(cpRes.status).toBe(201)
      expect(cpRes.body.record.code).toBe('FE-000002')

      const uploadRes = await request(app)
        .post('/api/attachments')
        .set('Cookie', 'passauth_session=ok')
        .set('Content-Type', 'application/pdf')
        .set('x-file-name', encodeURIComponent('爱味客年度框架2026.pdf'))
        .send(Buffer.from('%PDF-1.4 sample contract'))
      expect(uploadRes.status).toBe(201)
      const attachment = uploadRes.body.attachment

      const contractRes = await request(app)
        .post('/api/records/contracts')
        .set('Cookie', 'passauth_session=ok')
        .send({
          fields: {
            合同名称: '恒伟实创-爱味客 2026年度采购框架合同',
            合同原编号: null,
            合同类型: '采购合同',
            合同种类: '框架合同',
            我方主体: [ownRes.body.record.id],
            签约相对方: [cpRes.body.record.id],
            客户集团: [gRes.body.record.id],
            约定生效日: '2026-09-01',
            合同到期日: '2027-03-31',
            合同原件: [attachment],
          },
        })
      expect(contractRes.status).toBe(201)
      expect(contractRes.body.record.code).toBe('FC-000001')
      expect(contractRes.body.record.fields['合同原件']).toHaveLength(1)

      // Bootstrap includes contracts catalog and created contract
      const bootRes = await request(app).get('/api/bootstrap').set('Cookie', 'passauth_session=ok')
      expect(bootRes.status).toBe(200)
      expect(bootRes.body.masterDataMode).toBe('core-pg')
      expect(bootRes.body.catalogs.some((c: { key: string }) => c.key === 'contracts')).toBe(true)
      expect(bootRes.body.records.some((r: { code: string }) => r.code === 'FC-000001')).toBe(true)

      // Non-admin user can directly download contract original PDF
      const dlRes = await request(app)
        .get(`/api/attachments/${attachment.fileToken}`)
        .set('Cookie', 'passauth_session=ok')
      expect(dlRes.status).toBe(200)
      expect(dlRes.body.toString()).toContain('%PDF-1.4')

      // Narrow Label catalog endpoint works directly on Core PG
      const labelRes = await request(app)
        .get('/internal/label/catalog')
        .set('x-folio-service-token', 'label-secret')
      expect(labelRes.status).toBe(200)
      expect(labelRes.body.entities).toHaveLength(2)

      // Capability overrides & audit log persistence
      const capState = await repo.setCapabilityState('user-1', {
        actorAuthUserId: 'admin-1',
        targetIsPlatformAdmin: false,
        deniedKeys: ['records.edit'],
      })
      expect(capState.deniedKeys).toEqual(['records.edit'])
      expect(capState.effectivePermissionKeys).not.toContain('records.edit')

      const auditRows = (await pool.query<{ action: string; target_type: string; target_id: string }>(
        'SELECT action, target_type, target_id FROM folio.audit_logs ORDER BY created_at ASC',
      )).rows
      expect(auditRows.some((row) => row.action === 'record.created' && row.target_type === 'groups')).toBe(true)
      expect(auditRows.some((row) => row.action === 'record.created' && row.target_type === 'contracts')).toBe(true)
      expect(auditRows.some((row) => row.action === 'update_capabilities' && row.target_id === 'user-1')).toBe(true)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
