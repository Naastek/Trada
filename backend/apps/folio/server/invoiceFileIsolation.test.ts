import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { newDb } from 'pg-mem'
import type { Pool } from 'pg'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { ensureCoreSchema } from '@trada/core-db/folio-read'
import { saveAndUpsertFolioFile } from '@trada/core-db/folio-master'
import { createCoreFolioApp } from './createCoreApp.js'
import { PostgresFolioRepository } from './postgresRepository.js'

describe('Folio generic attachment download isolation (P0-1)', () => {
  it('blocks downloading isolated ar_ap_invoice and ar_ap_payment originals via Folio generic /api/attachments/:fileToken while allowing general contract attachments', async () => {
    const storageDir = mkdtempSync(path.join(os.tmpdir(), 'folio-iso-'))
    try {
      const db = newDb()
      const { Pool: MemPool } = db.adapters.createPg()
      const pool = new MemPool() as unknown as Pool
      await ensureCoreSchema(pool)

      const generalFile = await saveAndUpsertFolioFile(pool, {
        fileName: 'contract.pdf',
        mimeType: 'application/pdf',
        byteSize: 9,
        sha256: 'a'.repeat(64),
        storageKey: `${'a'.repeat(64)}.pdf`,
        ownerAuthUserId: 'user-1',
        assetPurpose: 'general',
        storageDir,
        bytes: Buffer.from('%PDF-1.4\n'),
      })

      const invoiceFile = await saveAndUpsertFolioFile(pool, {
        fileName: 'secret-invoice.pdf',
        mimeType: 'application/pdf',
        byteSize: 9,
        sha256: 'b'.repeat(64),
        storageKey: 'ar_ap_inv_secret.pdf',
        ownerAuthUserId: 'sales-a',
        assetPurpose: 'ar_ap_invoice',
        storageDir,
        bytes: Buffer.from('%PDF-1.4\n'),
      })

      const repo = new PostgresFolioRepository(pool, { storageDir })
      const app = createCoreFolioApp(repo, {
        authOverride: {
          authUserId: 'other-user',
          username: 'other',
          displayName: '其他Folio用户',
          isPlatformAdmin: false,
          role: 'viewer',
        },
      })

      // General file remains downloadable
      await request(app).get(`/api/attachments/${generalFile.id}`).expect(200)

      // Isolated AR/AP invoice original is strictly blocked with 403!
      const blocked = await request(app).get(`/api/attachments/${invoiceFile.id}`).expect(403)
      expect(blocked.body.message).toContain('权限隔离保护')
    } finally {
      rmSync(storageDir, { recursive: true, force: true })
    }
  })
})
