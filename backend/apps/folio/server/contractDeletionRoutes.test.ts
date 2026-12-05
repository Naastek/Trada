import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createFolioContract } from '@trada/core-db/folio-master'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { createCoreFolioApp } from './createCoreApp.js'
import { PostgresFolioRepository } from './postgresRepository.js'

async function createTestHarness(actorOverride?: {
  authUserId: string
  username: string
  displayName: string
  isPlatformAdmin: boolean
  canEdit: boolean
}) {
  const db = newDb()
  const { Pool } = db.adapters.createPg()
  const pool = new Pool()
  await ensureCoreSchema(pool)
  const storageDir = mkdtempSync(path.join(os.tmpdir(), 'folio-contract-del-'))
  const repo = new PostgresFolioRepository(pool, { storageDir })
  await repo.init()

  await pool.query(`
    INSERT INTO folio.records (id, kind, code, fields) VALUES
      ('grp-1', 'groups', 'FG-000001', '{"集团名称":"示例客户集团"}'::jsonb),
      ('own-1', 'entities', 'FE-000001', '{"全名":"示例我方主体"}'::jsonb),
      ('sup-1', 'entities', 'FE-000002', '{"全名":"示例相对方"}'::jsonb),
      ('prod-1', 'products', 'FP-000001', '{"产品名称":"示例产品A"}'::jsonb)
  `)

  const app = createCoreFolioApp(repo, {
    authOverride: actorOverride ?? {
      authUserId: 'editor-1',
      username: 'editor1',
      displayName: '合同编辑员',
      isPlatformAdmin: false,
      canEdit: true,
    },
  })

  return {
    pool,
    repo,
    app,
    cleanup: () => rmSync(storageDir, { recursive: true, force: true }),
  }
}

describe('Folio contract deletion, restore, redaction, and SHA-256 duplicate HTTP routes', () => {
  it('supports delete-check, idempotent DELETE, 30-day POST restore, and 410 Gone after 30 days', async () => {
    const h = await createTestHarness()
    try {
      const c = await createFolioContract(h.pool, {
        title: 'HTTP 删除与恢复测试合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        actorAuthUserId: 'editor-1',
      })

      const checkRes = await request(h.app).get(`/api/contracts/${c.id}/delete-check`).expect(200)
      expect(checkRes.body.deletable).toBe(true)
      expect(checkRes.body.retentionDays).toBe(30)
      expect(checkRes.body.blockers).toEqual([])

      // Soft delete
      const del1 = await request(h.app)
        .delete(`/api/contracts/${c.id}`)
        .send({ expectedVersion: 1 })
        .expect(200)
      expect(del1.body.alreadyDeleted).toBe(false)
      expect(del1.body.record.availability).toBe('deleted')

      // Idempotent repeat delete
      const del2 = await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(200)
      expect(del2.body.alreadyDeleted).toBe(true)
      expect(del2.body.deletedAt).toBe(del1.body.deletedAt)
      expect(del2.body.purgeAt).toBe(del1.body.purgeAt)

      // Visible in /api/bootstrap with availability='deleted'
      const bootRes = await request(h.app).get('/api/bootstrap').expect(200)
      const bootContract = (bootRes.body.records as Array<{ id: string; availability: string }>).find(
        (r) => r.id === c.id,
      )
      expect(bootContract?.availability).toBe('deleted')

      // Restore within 30 days
      const restoreRes = await request(h.app).post(`/api/contracts/${c.id}/restore`).send({}).expect(200)
      expect(restoreRes.body.alreadyRestored).toBe(false)
      expect(restoreRes.body.record.availability).toBe('available')

      // Idempotent repeat restore
      const restore2 = await request(h.app).post(`/api/contracts/${c.id}/restore`).send({}).expect(200)
      expect(restore2.body.alreadyRestored).toBe(true)

      // Delete again and push deleted_at past 30 days -> 410 Gone & hidden from bootstrap
      await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(200)
      await h.pool.query(
        `UPDATE folio.contracts SET deleted_at = now() - interval '30 days' - interval '5 minutes' WHERE id = $1`,
        [c.id],
      )

      await request(h.app).post(`/api/contracts/${c.id}/restore`).send({}).expect(410)
      await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(410)
      await request(h.app).get(`/api/contracts/${c.id}/delete-check`).expect(410)

      const bootAfterExpire = await request(h.app).get('/api/bootstrap').expect(200)
      const expiredInBoot = (bootAfterExpire.body.records as Array<{ id: string }>).find((r) => r.id === c.id)
      expect(expiredInBoot).toBeUndefined()
    } finally {
      h.cleanup()
    }
  })

  it('enforces records.edit capability and redacts Pacta references for non-Pacta Folio editors', async () => {
    const h = await createTestHarness({
      authUserId: 'restricted-editor',
      username: 'restricted',
      displayName: '无下游权限编辑员',
      isPlatformAdmin: false,
      canEdit: true,
    })
    try {
      const c = await createFolioContract(h.pool, {
        title: '受引用保护合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        customerGroupId: 'grp-1',
        actorAuthUserId: 'restricted-editor',
      })

      await h.pool.query(`
        INSERT INTO pacta.dispatch_batches (id, code, customer_group_id, fulfillment_status, attribution_status)
        VALUES ('b-1', 'PD-000888', 'grp-1', 'ordered', 'matched');
        INSERT INTO pacta.fulfillment_lines (id, dispatch_batch_id, product_id, ordered_box_qty)
        VALUES ('l-1', 'b-1', 'prod-1', 20);
        INSERT INTO pacta.contract_allocations (id, fulfillment_line_id, contract_direction, folio_contract_id, product_id, allocated_ordered_box_qty, allocation_status)
        VALUES ('a-1', 'l-1', 'purchase', $1, 'prod-1', 20, 'confirmed');
      `, [c.id])

      // Blocked with 409, Pacta batch code PD-000888 redacted out
      const blockedRes = await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(409)
      expect(blockedRes.body.blockers).toHaveLength(1)
      expect(blockedRes.body.blockers[0].category).toBe('pacta_allocations')
      expect(blockedRes.body.blockers[0].references).toEqual([])
      expect(blockedRes.body.blockers[0].redactedCount).toBe(1)
      expect(JSON.stringify(blockedRes.body)).not.toContain('PD-000888')

      // Deny records.edit -> 403 on delete-check, DELETE, and restore
      await h.pool.query(
        `INSERT INTO folio.capability_overrides (auth_user_id, allow, deny) VALUES ('restricted-editor', '[]'::jsonb, '["records.edit"]'::jsonb)`,
      )
      await request(h.app).get(`/api/contracts/${c.id}/delete-check`).expect(403)
      await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(403)
      await request(h.app).post(`/api/contracts/${c.id}/restore`).send({}).expect(403)
    } finally {
      h.cleanup()
    }
  })

  it('reports deleted duplicate contract on Folio attachment upload only when actor has records.view', async () => {
    const h = await createTestHarness()
    try {
      const pdfBytes = Buffer.from('%PDF-1.4 duplicate-test-bytes')
      const up1 = await request(h.app)
        .post('/api/contract-editor/attachments')
        .set('x-file-name', encodeURIComponent('demo.pdf'))
        .set('content-type', 'application/pdf')
        .send(pdfBytes)
        .expect(201)

      const c = await createFolioContract(h.pool, {
        title: '待删重复检测合同',
        contractKind: 'purchase',
        documentNature: 'formal',
        ownEntityIds: ['own-1'],
        counterpartyEntityIds: ['sup-1'],
        fileIds: [up1.body.file.id],
        actorAuthUserId: 'editor-1',
      })
      await request(h.app).delete(`/api/contracts/${c.id}`).send({}).expect(200)

      // With records.view -> reports status='deleted'
      const up2 = await request(h.app)
        .post('/api/contract-editor/attachments')
        .set('x-file-name', encodeURIComponent('demo2.pdf'))
        .set('content-type', 'application/pdf')
        .send(pdfBytes)
        .expect(201)
      expect(up2.body.duplicateContract).toMatchObject({
        id: c.id,
        code: c.code,
        status: 'deleted',
      })

      // Without records.view -> attachments.upload itself requires records.view and is blocked with 403
      await h.pool.query(
        `INSERT INTO folio.capability_overrides (auth_user_id, allow, deny) VALUES ('editor-1', '[]'::jsonb, '["records.view"]'::jsonb)`,
      )
      await request(h.app)
        .post('/api/contract-editor/attachments')
        .set('x-file-name', encodeURIComponent('demo3.pdf'))
        .set('content-type', 'application/pdf')
        .send(pdfBytes)
        .expect(403)
    } finally {
      h.cleanup()
    }
  })
})
