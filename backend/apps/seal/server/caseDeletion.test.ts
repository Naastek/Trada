import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

describe('Seal case deletion', () => {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-case-delete-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
    repository.provisionPlatformUserProfile('auth-user-1', {
      username: 'operator',
      displayName: 'Operator',
    })
  })

  afterEach(async () => {
    await testServers.closeAll()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('deletes draft cases and their uploaded files while preserving archived records', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const app = await testServers.listen(createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    }))
    const agent = request.agent(app)

    const draft = await agent
      .post('/api/cases')
      .send({ title: '待删除草稿', sealReason: '测试草稿箱删除' })
      .expect(201)
    const draftId = draft.body.case.id
    await agent
      .post(`/api/cases/${draftId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await agent
      .post(`/api/cases/${draftId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    await agent.delete(`/api/cases/${draftId}`).expect(200, { deletedCaseId: draftId })
    await agent.get(`/api/cases/${draftId}/approval-proof`).expect(404)
    await agent.get(`/api/cases/${draftId}/pdf`).expect(404)
    expect(repository.getCase(draftId)).toBeNull()
    expect(repository.listCases({ query: '待删除草稿' })).toEqual([])
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          action: 'case_deleted',
          actorAuthUserId: 'auth-user-1',
          caseId: draftId,
        }),
      ]),
    )

    const archived = await agent
      .post('/api/cases')
      .send({ title: '正式归档合同', sealReason: '正式归档后不可删除' })
      .expect(201)
    const archivedId = archived.body.case.id
    await agent
      .post(`/api/cases/${archivedId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await agent
      .post(`/api/cases/${archivedId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)
    await agent
      .put(`/api/cases/${archivedId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(archivedId)?.layersRevision,
        layers: [
          {
            id: 'layer-date',
            type: 'date',
            pageIndex: 0,
            text: '2026/06/18',
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)
    await agent.post(`/api/cases/${archivedId}/finalize`).send().expect(200)

    await agent.delete(`/api/cases/${archivedId}`).expect(403, { message: '无权访问该用印记录' })
    expect(repository.getCase(archivedId)?.status).toBe('archived')
  })

  it('cleans a persisted deletion quarantine when the repository restarts', async () => {
    const sqlitePath = join(runtimeDir, 'seal.sqlite')
    const quarantineDir = repository.storagePath('.deletion-quarantine', 'deleted-case-retry')
    const quarantinedFile = join(quarantineDir, '0')
    const originalPath = repository.storagePath('source', 'deleted-case.pdf')
    await mkdir(quarantineDir, { recursive: true })
    await writeFile(quarantinedFile, 'pending cleanup')
    await writeFile(join(quarantineDir, 'manifest.json'), JSON.stringify({
      caseId: 'deleted-case',
      moved: [{ source: originalPath, target: quarantinedFile }],
    }))

    repository.close()
    repository = createRepository({ sqlitePath, storageDir: join(runtimeDir, 'files') })
    await expect(access(quarantineDir)).rejects.toMatchObject({ code: 'ENOENT' })
  })

  it('restores quarantined files when the deletion transaction cannot start', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const draft = repository.createCase({ title: '事务失败草稿', sealReason: '验证删除失败恢复' }, actor)
    const pendingNormalizedPath = repository.storagePath('normalized', '.pending-lock-test.pdf')
    await mkdir(join(runtimeDir, 'files', 'normalized'), { recursive: true })
    await writeFile(pendingNormalizedPath, '%PDF-1.4 normalized')
    const record = repository.setSourceFile(draft.id, {
      buffer: Buffer.from('%PDF-1.4 source'),
      mimeType: 'application/pdf',
      originalName: 'locked-contract.pdf',
    }, pendingNormalizedPath, 1, actor)

    const lockDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    lockDb.exec('begin exclusive')
    expect(() => repository.deleteCase(record.id, actor)).toThrow()
    lockDb.exec('rollback')
    lockDb.close()

    expect(repository.getCase(record.id)).not.toBeNull()
    await expect(access(record.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(record.normalizedPdfPath)).resolves.toBeUndefined()
    expect(repository.listAuditLogs()).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ caseId: record.id, action: 'case_deleted' }),
    ]))
  }, 15_000)
})
