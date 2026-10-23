import { access } from 'node:fs/promises'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { createSealApiFixture } from '../tests/fixtures/createAppTestFixture.js'

type SealApiFixture = ReturnType<typeof createSealApiFixture>
let fixture: SealApiFixture
let repository: SealApiFixture['repository']
let runtimeDir: SealApiFixture['runtimeDir']
let pngBytes: SealApiFixture['pngBytes']
let createTestApp: SealApiFixture['createTestApp']

describe('Seal API', () => {
  beforeEach(async () => {
    fixture = createSealApiFixture()
    await fixture.setup()
    repository = fixture.repository
    runtimeDir = fixture.runtimeDir
    pngBytes = fixture.pngBytes
    createTestApp = fixture.createTestApp
  })

  afterEach(async () => {
    await fixture.cleanup()
  })

  it('accepts Word contracts by converting them to normalized PDF before preview', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const convertedNames: string[] = []
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (_input, fileName) => {
        convertedNames.push(fileName)
        return pdfBytes
      },
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '合同用印：客户年度采购协议', sealReason: '合同用印：客户年度采购协议' })
      .expect(201)

    const uploaded = await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', Buffer.from('fake-docx'), {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: '客户年度采购协议.docx',
      })
      .expect(200)

    expect(convertedNames).toEqual(['客户年度采购协议.docx'])
    expect(uploaded.body.case.sourceFileName).toBe('客户年度采购协议.docx')
    expect(uploaded.body.case.pageCount).toBe(2)

    await agent.get(`/api/cases/${created.body.case.id}/pdf`).expect('content-type', /application\/pdf/).expect(200)
  })

  it('previews uploaded contracts as PDF without creating a draft case', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const convertedNames: string[] = []
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (_input, fileName) => {
        convertedNames.push(fileName)
        return pdfBytes
      },
    })
    const agent = request.agent(app)

    const preview = await agent
      .post('/api/pdf-preview')
      .attach('file', Buffer.from('fake-docx'), {
        contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        filename: '客户年度采购协议.docx',
      })
      .expect('content-type', /application\/pdf/)
      .expect(200)

    expect(Buffer.from(preview.body)).toEqual(pdfBytes)
    expect(convertedNames).toEqual(['客户年度采购协议.docx'])
    expect(repository.listCases()).toEqual([])
  })

  it('previews and stores a PNG contract through the manual multipart routes', async () => {
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const agent = request.agent(app)

    const preview = await agent
      .post('/api/pdf-preview')
      .attach('file', pngBytes, { contentType: 'image/png', filename: '扫描合同.png' })
      .expect('content-type', /application\/pdf/)
      .expect(200)
    expect((await PDFDocument.load(Buffer.from(preview.body))).getPageCount()).toBe(1)
    expect(repository.listCases()).toEqual([])

    const created = await agent
      .post('/api/cases')
      .send({ title: '扫描合同用印', sealReason: '图片合同已审批' })
      .expect(201)
    const uploaded = await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pngBytes, { contentType: 'image/png', filename: '扫描合同.png' })
      .expect(200)

    expect(uploaded.body.case).toEqual(expect.objectContaining({ sourceFileName: '扫描合同.png', pageCount: 1 }))
    await expect(access(repository.getCase(created.body.case.id)!.sourceFilePath)).resolves.toBeUndefined()
    await expect(access(repository.getCase(created.body.case.id)!.normalizedPdfPath)).resolves.toBeUndefined()
  })

  it('updates draft case title and reason before archive', async () => {
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '旧合同标题', sealReason: '旧合同标题' })
      .expect(201)

    const updated = await agent
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '客户年度采购协议', sealReason: '客户年度采购协议\n审批完成后盖章' })
      .expect(200)

    expect(updated.body.case.title).toBe('客户年度采购协议')
    expect(updated.body.case.sealReason).toBe('客户年度采购协议\n审批完成后盖章')
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'case_info_updated', actorAuthUserId: 'auth-user-1' }),
      ]),
    )

    await agent
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '', sealReason: '' })
      .expect(400, { message: '用印标题不能为空' })
  })

  it('clears uploaded OA proof and contract files so operators can re-upload', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const caseId = created.body.case.id

    await agent
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)

    await agent
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    await agent
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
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

    const withoutSource = await agent.delete(`/api/cases/${caseId}/source-file`).expect(200)
    expect(withoutSource.body.case.sourceFileName).toBe('')
    expect(withoutSource.body.case.pageCount).toBe(0)
    expect(withoutSource.body.case.layers).toEqual([])
    await agent.get(`/api/cases/${caseId}/pdf`).expect(404)

    const withoutProof = await agent.delete(`/api/cases/${caseId}/approval-proof`).expect(200)
    expect(withoutProof.body.case.approvalProofFileName).toBe('')
    expect(withoutProof.body.case.status).toBe('draft')
    await agent.get(`/api/cases/${caseId}/approval-proof`).expect(404)

    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'approval_proof_cleared', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'source_file_cleared', actorAuthUserId: 'auth-user-1' }),
      ]),
    )
  })

  it('denies non-owner Seal users from draft writes and private asset routes', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'other',
      displayName: 'Other',
    })
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const ownerApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const owner = request.agent(ownerApp)
    const otherApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    })
    const other = request.agent(otherApp)

    const created = await owner
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const caseId = created.body.case.id
    const sourceOnly = await owner
      .post('/api/cases')
      .send({ title: '只测越权上传', sealReason: '未授权用户不能写文件' })
      .expect(201)
    const signature = await owner
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)

    await owner
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await owner
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)

    const listed = await other.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([])
    const searched = await other.get('/api/cases').query({ query: '客户采购合同' }).expect(200)
    expect(searched.body.cases).toEqual([])
    const bootstrap = await other.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([])

    await other
      .patch(`/api/cases/${caseId}`)
      .send({ title: '越权改名', sealReason: '越权改名' })
      .expect(403, { message: '无权访问该用印记录' })
    await other
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', Buffer.from('other-png'), {
        contentType: 'image/png',
        filename: 'other-oa.png',
      })
      .expect(403, { message: '无权访问该用印记录' })
    await other
      .post(`/api/cases/${sourceOnly.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'other-contract.pdf',
      })
      .expect(403, { message: '无权访问该用印记录' })
    expect(repository.getCase(sourceOnly.body.case.id)?.normalizedPdfPath).toBe('')
    await expect(access(join(runtimeDir, 'files', 'normalized', `${sourceOnly.body.case.id}.pdf`))).rejects.toThrow()

    await other
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'other-layer',
            type: 'signature',
            assetId: signature.body.asset.assetId,
            assetName: signature.body.asset.name,
            assetVersionId: signature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(403, { message: '无权访问该用印记录' })
    await other.post(`/api/cases/${caseId}/finalize`).send().expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/cases/${caseId}/approval-proof`).expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/cases/${caseId}/pdf`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}/approval-proof`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}/source-file`).expect(403, { message: '无权访问该用印记录' })
    await other.delete(`/api/cases/${caseId}`).expect(403, { message: '无权访问该用印记录' })
    await other.get(`/api/assets/${signature.body.asset.id}/image`).expect(404, { message: '印章或签名不存在' })

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'owner-layer',
            type: 'signature',
            assetId: signature.body.asset.assetId,
            assetName: signature.body.asset.name,
            assetVersionId: signature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)
    await owner.post(`/api/cases/${caseId}/finalize`).send().expect(200)
    await other.get(`/api/cases/${caseId}/sealed-pdf`).expect(403, { message: '无权访问该用印记录' })
  })

  it('allows a Seal-local admin to see cases owned by another user', async () => {
    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'seal-admin',
      displayName: 'Seal Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'platform-admin', username: 'platform-admin', displayName: 'Platform Admin' },
    })

    const owner = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    }))
    const admin = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'seal-admin', displayName: 'Seal Admin' },
    }))

    const created = await owner
      .post('/api/cases')
      .send({ title: '历史用印记录', sealReason: '验证管理员全局查看' })
      .expect(201)

    const listed = await admin.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([
      expect.objectContaining({ id: created.body.case.id, title: '历史用印记录' }),
    ])

    const bootstrap = await admin.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([
      expect.objectContaining({ id: created.body.case.id, title: '历史用印记录' }),
    ])

    await admin
      .patch(`/api/cases/${created.body.case.id}`)
      .send({ title: '管理员越权改名', sealReason: '仍应拒绝跨用户写入' })
      .expect(403, { message: '无权访问该用印记录' })
    await admin
      .delete(`/api/cases/${created.body.case.id}`)
      .expect(403, { message: '无权访问该用印记录' })
  })

  it('lets each operator list and download only their own archived records', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'reader',
      displayName: 'Reader',
    })
    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'seal-admin',
      displayName: 'Seal Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'platform-admin', username: 'platform-admin', displayName: 'Platform Admin' },
    })
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const owner = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer: async () => Buffer.from('%PDF-1.4 sealed'),
    }))
    const reader = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'reader', displayName: 'Reader' },
    }))
    const admin = request.agent(await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'seal-admin', displayName: 'Seal Admin' },
    }))

    const archived = await owner
      .post('/api/cases')
      .send({ title: '已归档用印记录', sealReason: '公司正式用印台账' })
      .expect(201)
    const draft = await owner
      .post('/api/cases')
      .send({ title: '他人草稿', sealReason: '未归档不应全局可见' })
      .expect(201)

    await owner
      .post(`/api/cases/${archived.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), { contentType: 'image/png', filename: 'oa.png' })
      .expect(200)
    await owner
      .post(`/api/cases/${archived.body.case.id}/source-file`)
      .attach('file', pdfBytes, { contentType: 'application/pdf', filename: 'contract.pdf' })
      .expect(200)
    await owner
      .put(`/api/cases/${archived.body.case.id}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(archived.body.case.id)?.layersRevision,
        layers: [{
          id: 'archive-date',
          type: 'date',
          pageIndex: 0,
          text: '2026/07/14',
          xRatio: 0.66,
          yRatio: 0.78,
          widthRatio: 0.18,
          heightRatio: 0.04,
          rotation: 0,
        }],
      })
      .expect(200)
    await owner.post(`/api/cases/${archived.body.case.id}/finalize`).send().expect(200)

    const ownerListed = await owner.get('/api/cases').expect(200)
    expect(ownerListed.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
      expect.objectContaining({ id: draft.body.case.id, status: 'draft' }),
    ]))
    const ownerBootstrap = await owner.get('/api/bootstrap').expect(200)
    expect(ownerBootstrap.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
    ]))
    await owner
      .get(`/api/cases/${archived.body.case.id}/sealed-pdf`)
      .expect('content-disposition', /attachment/)
      .expect(200)

    const adminListed = await admin.get('/api/cases').expect(200)
    expect(adminListed.body.cases).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: archived.body.case.id, status: 'archived' }),
    ]))
    await admin
      .get(`/api/cases/${archived.body.case.id}/sealed-pdf`)
      .expect('content-disposition', /attachment/)
      .expect(200)

    const listed = await reader.get('/api/cases').expect(200)
    expect(listed.body.cases).toEqual([])
    const bootstrap = await reader.get('/api/bootstrap').expect(200)
    expect(bootstrap.body.cases).toEqual([])
    await reader.get(`/api/cases/${archived.body.case.id}/sealed-pdf`).expect(403, { message: '无权访问该用印记录' })

    await reader
      .patch(`/api/cases/${draft.body.case.id}`)
      .send({ title: '越权改名', sealReason: '不允许跨用户写入' })
      .expect(403, { message: '无权访问该用印记录' })
    await reader
      .delete(`/api/cases/${draft.body.case.id}`)
      .expect(403, { message: '无权访问该用印记录' })
  })

})
