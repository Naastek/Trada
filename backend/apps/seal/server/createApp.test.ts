import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'

import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'

describe('Seal API', () => {
  let runtimeDir = ''
  let repository: Repository

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-api-'))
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
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('requires OA proof, reason, source PDF, and layers before final archive', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const app = createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先上传 OA 审批截图',
    })

    await agent
      .post(`/api/cases/${created.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先上传合同文件',
    })

    await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先放置至少一个印章、签名或日期',
    })

    await agent
      .put(`/api/cases/${created.body.case.id}/layers`)
      .send({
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

    const finalized = await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(200)

    expect(finalized.body.case.status).toBe('archived')
    expect(finalized.body.case.archivedPdfPath).toMatch(/archive/)
    expect(repository.listAuditLogs()).toEqual([
      expect.objectContaining({ action: 'case_created', actorAuthUserId: 'auth-user-1' }),
      expect.objectContaining({ action: 'approval_proof_uploaded', actorAuthUserId: 'auth-user-1' }),
      expect.objectContaining({ action: 'source_file_uploaded', actorAuthUserId: 'auth-user-1' }),
      expect.objectContaining({ action: 'layers_updated', actorAuthUserId: 'auth-user-1' }),
      expect.objectContaining({ action: 'case_finalized', actorAuthUserId: 'auth-user-1' }),
    ])
  })
})
