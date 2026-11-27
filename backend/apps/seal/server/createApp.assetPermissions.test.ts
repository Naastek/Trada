import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { createSealApiFixture } from '../tests/fixtures/createAppTestFixture.js'

type SealApiFixture = ReturnType<typeof createSealApiFixture>
let fixture: SealApiFixture
let repository: SealApiFixture['repository']
let pngBytes: SealApiFixture['pngBytes']
let createTestApp: SealApiFixture['createTestApp']

describe('Seal API', () => {
  beforeEach(async () => {
    fixture = createSealApiFixture()
    await fixture.setup()
    repository = fixture.repository
    pngBytes = fixture.pngBytes
    createTestApp = fixture.createTestApp
  })

  afterEach(async () => {
    await fixture.cleanup()
  })

  it('rejects layer assets that are missing, mismatched, disabled, or outside the actor scope', async () => {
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
    })
    const other = request.agent(otherApp)

    const created = await owner
      .post('/api/cases')
      .send({ title: '资产校验合同', sealReason: '验证图层资产范围' })
      .expect(201)
    const caseId = created.body.case.id
    const ownerSignature = await owner
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
      .expect(201)
    const otherSignature = await other
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '其他人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'other-signature.png',
      })
      .expect(201)

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'missing-layer',
            type: 'signature',
            assetId: 'asset-any',
            assetName: '任意签名',
            assetVersionId: 'asset-version-missing',
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(400, { message: '图层引用的印章或签名不存在' })
    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'other-signature-layer',
            type: 'signature',
            assetId: otherSignature.body.asset.assetId,
            assetName: otherSignature.body.asset.name,
            assetVersionId: otherSignature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(403, { message: '无权使用其他用户的签名' })
    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'mismatched-layer',
            type: 'stamp',
            assetId: ownerSignature.body.asset.assetId,
            assetName: ownerSignature.body.asset.name,
            assetVersionId: ownerSignature.body.asset.id,
            pageIndex: 0,
            xRatio: 0.66,
            yRatio: 0.78,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(400, { message: '图层类型与素材类型不匹配' })

    await owner
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: repository.getCase(caseId)?.layersRevision,
        layers: [
          {
            id: 'owner-layer',
            type: 'signature',
            assetId: ownerSignature.body.asset.assetId,
            assetName: '伪造展示名',
            assetVersionId: ownerSignature.body.asset.id,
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
    expect(repository.getCase(caseId)?.layers[0]).toEqual(expect.objectContaining({ assetName: '经办人签名' }))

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
    await owner.patch(`/api/assets/${ownerSignature.body.asset.id}`).send({ enabled: false }).expect(200)
    await owner.post(`/api/cases/${caseId}/finalize`).send().expect(400, {
      message: '图层引用的印章或签名已停用',
    })
  })

  it('lets users with stamp/folder permissions organize public stamps into folders and permanently delete a stamp', async () => {
    const nonAdminApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    await request(nonAdminApp)
      .post('/api/asset-folders')
      .send({ name: '普通用户公司' })
      .expect(403)
    await request(nonAdminApp)
      .patch('/api/asset-folders/folder-any')
      .send({ name: '普通用户改名' })
      .expect(403)
    await request(nonAdminApp)
      .post('/api/assets')
      .field('kind', 'stamp')
      .field('name', '普通用户印章')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'stamp.png',
      })
      .expect(403)

    repository.setPermissionOverrides('auth-user-1', {
      actor: { authUserId: 'auth-admin' },
      overrides: [
        { key: 'asset.folder.manage', effect: 'allow' },
        { key: 'asset.stamp.manage', effect: 'allow' },
      ],
    })
    await request(nonAdminApp)
      .post('/api/asset-folders')
      .send({ name: '授权成员公司' })
      .expect(201)
    repository.setPermissionOverrides('auth-user-1', {
      actor: { authUserId: 'auth-admin' },
      overrides: [],
    })

    repository.provisionPlatformUserProfile('auth-admin', {
      username: 'admin',
      displayName: 'Admin',
    })
    repository.setSealRole('auth-admin', {
      role: 'admin',
      actor: { authUserId: 'test-admin', username: 'test-admin', displayName: 'Test Admin' },
    })
    const adminApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin', username: 'admin', displayName: 'Admin' },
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
    await request(nonAdminApp)
      .post(`/api/assets/${assetId}/image-settings`)
      .send({ defaultRotation: 15 })
      .expect(403)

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
    expect(replacement.body.asset.defaultRotation).toBe(0)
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
