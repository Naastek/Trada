import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'

import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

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

    const proof = await agent
      .get(`/api/cases/${created.body.case.id}/approval-proof`)
      .expect('content-type', /image\/png/)
      .expect(200)
    expect(Buffer.from(proof.body).toString()).toBe('fake-png')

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
            id: 'layer-stamp',
            type: 'stamp',
            assetId: 'asset-contract',
            assetName: '合同专用章',
            assetVersionId: 'asset-version-contract',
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
    expect(repository.listAuditLogs().at(-1)?.detail).toEqual(
      expect.objectContaining({
        usedAssets: [
          expect.objectContaining({
            assetName: '合同专用章',
            assetVersionId: 'asset-version-contract',
            type: 'stamp',
          }),
        ],
      }),
    )
  })

  it('rejects placeholder draft title and reason before final archive', async () => {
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
      .send({ title: '未填写用印标题', sealReason: '未填写用印事由' })
      .expect(201)

    await agent
      .post(`/api/cases/${created.body.case.id}/approval-proof`)
      .attach('file', Buffer.from('fake-png'), {
        contentType: 'image/png',
        filename: 'oa.png',
      })
      .expect(200)
    await agent
      .post(`/api/cases/${created.body.case.id}/source-file`)
      .attach('file', pdfBytes, {
        contentType: 'application/pdf',
        filename: 'contract.pdf',
      })
      .expect(200)
    await agent
      .put(`/api/cases/${created.body.case.id}/layers`)
      .send({
        layers: [
          {
            id: 'layer-date',
            type: 'date',
            pageIndex: 0,
            text: '2026/06/23',
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)

    await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(400, {
      message: '请先填写用印标题与事由',
    })
  })

  it('accepts Word contracts by converting them to normalized PDF before preview', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const convertedNames: string[] = []
    const app = createApp(repository, {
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
    const app = createApp(repository, {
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

  it('updates draft case title and reason before archive', async () => {
    const app = createApp(repository, {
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

  it('lets admins organize public stamps into folders and permanently delete a stamp', async () => {
    const nonAdminApp = createApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    await request(nonAdminApp)
      .post('/api/asset-folders')
      .send({ name: '普通用户公司' })
      .expect(403, { message: '仅管理员可维护印章文件夹' })
    await request(nonAdminApp)
      .patch('/api/asset-folders/folder-any')
      .send({ name: '普通用户改名' })
      .expect(403, { message: '仅管理员可维护印章文件夹' })
    await request(nonAdminApp)
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '普通用户印章')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'stamp.png',
      })
      .expect(403, { message: '仅管理员可维护公共印章' })

    const adminApp = createApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true },
    })
    const agent = request.agent(adminApp)
    const folder = await agent.post('/api/asset-folders').send({ name: '万汇公司' }).expect(201)
    expect(folder.body.folder).toEqual(expect.objectContaining({ name: '万汇公司' }))
    const targetFolder = await agent.post('/api/asset-folders').send({ name: '亚太公司' }).expect(201)
    expect(targetFolder.body.folder).toEqual(expect.objectContaining({ name: '亚太公司' }))
    const renamedFolder = await agent
      .patch(`/api/asset-folders/${targetFolder.body.folder.id}`)
      .send({ name: '亚太合同归档' })
      .expect(200)
    expect(renamedFolder.body.folder).toEqual(expect.objectContaining({ id: targetFolder.body.folder.id, name: '亚太合同归档' }))
    await agent.patch(`/api/asset-folders/${targetFolder.body.folder.id}`).send({ name: '万汇公司' }).expect(409, { message: '文件夹名称已存在' })

    const created = await agent
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '合同专用章')
      .field('folderId', folder.body.folder.id)
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'stamp.png',
      })
      .expect(201)
    const assetId = created.body.asset.id
    expect(created.body.asset.folderId).toBe(folder.body.folder.id)

    const renamed = await agent
      .patch(`/api/assets/${assetId}`)
      .send({ name: '合同专用章 A' })
      .expect(200)
    expect(renamed.body.asset.name).toBe('合同专用章 A')
    expect(renamed.body.asset.enabled).toBe(true)
    expect(renamed.body.asset.folderId).toBe(folder.body.folder.id)

    const moved = await agent
      .patch(`/api/assets/${assetId}`)
      .send({ folderId: targetFolder.body.folder.id, name: '合同专用章 A' })
      .expect(200)
    expect(moved.body.asset.name).toBe('合同专用章 A')
    expect(moved.body.asset.folderId).toBe(targetFolder.body.folder.id)

    const replacement = await agent
      .post(`/api/assets/${assetId}/replacement`)
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'replacement.png',
      })
      .expect(200)

    expect(replacement.body.asset.id).not.toBe(assetId)
    expect(replacement.body.asset.assetId).toBe(created.body.asset.assetId)
    expect(replacement.body.asset.enabled).toBe(true)
    expect(replacement.body.asset.name).toBe('合同专用章 A')
    expect(replacement.body.asset.folderId).toBe(targetFolder.body.folder.id)
    expect(repository.listAssetVersions([assetId])[0]).toEqual(expect.objectContaining({ enabled: false, name: '合同专用章 A' }))

    const deleted = await agent.delete(`/api/assets/${replacement.body.asset.id}`).expect(200)
    expect(deleted.body).toEqual({
      deletedAssetId: created.body.asset.assetId,
      deletedVersionIds: expect.arrayContaining([assetId, replacement.body.asset.id]),
    })
    expect(repository.listAssetVersions([assetId, replacement.body.asset.id])).toEqual([])
    expect(repository.listAssets({ authUserId: 'auth-admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true })).toEqual([])
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'asset_folder_created', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_folder_updated', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_updated', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_image_replaced', actorAuthUserId: 'auth-admin' }),
        expect.objectContaining({ action: 'asset_permanently_deleted', actorAuthUserId: 'auth-admin' }),
      ]),
    )
  })
})
