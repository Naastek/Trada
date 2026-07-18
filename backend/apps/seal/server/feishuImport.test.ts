import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { createRepository, type Repository, type SealActor } from './repository.js'
import { createFeishuStore, type FeishuStore } from './feishuStore.js'

const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

describe('Feishu approval imports', () => {
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-feishu-'))
    repository = createRepository({
      sqlitePath: join(runtimeDir, 'seal.sqlite'),
      storageDir: join(runtimeDir, 'files'),
    })
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    repository.provisionPlatformUserProfile('admin-1', { username: 'admin', displayName: '管理员' })
    repository.provisionPlatformUserProfile('operator-1', { username: 'operator', displayName: '经办人' })
    admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员' }
    repository.setSealRole('admin-1', { actor: admin, role: 'admin' })
    operator = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
  })

  afterEach(async () => {
    store.close()
    repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  it('imports all attachments once into the bound user inbox and restricts stamps', async () => {
    const companyFolder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const requestedStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'contract-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: companyFolder.id,
    }, admin)
    const otherStamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'finance-stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '财务专用章',
      folderId: companyFolder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a',
      feishuUserId: 'user-a',
      feishuUserName: '飞书经办人',
      authUserId: 'operator-1',
    }, admin)

    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const input = {
      connectionId: 'tenant-a',
      approvalCode: 'approval-seal',
      instanceCode: 'instance-001',
      applicantFeishuUserId: 'user-a',
      companyName: '甲公司',
      companyFolderId: companyFolder.id,
      title: '采购合同用印',
      sealReason: '采购合同已审批',
      allowedStampAssetIds: [requestedStamp.assetId],
      attachments: [
        { buffer: pdfBytes, originalName: '合同一.pdf', mimeType: 'application/pdf' },
        { buffer: pdfBytes, originalName: '合同二.pdf', mimeType: 'application/pdf' },
      ],
      pdfConverter: async (buffer: Buffer) => buffer,
      previewPdfRenderer: async () => Buffer.from('%PDF-1.4 raster-preview'),
    }

    const first = await store.importApproval(input)
    const repeated = await store.importApproval(input)

    expect(first.cases).toHaveLength(2)
    expect(repeated.cases.map((item) => item.id)).toEqual(first.cases.map((item) => item.id))
    expect(repository.listCases({}, operator)).toHaveLength(2)
    expect(first.cases[0]).toEqual(expect.objectContaining({
      source: 'feishu',
      status: 'ready',
      companyName: '甲公司',
      operatorAuthUserId: 'operator-1',
      allowedStampAssetIds: [requestedStamp.assetId],
    }))
    expect((await repository.casePdfBytes(first.cases[0].id, operator)).toString()).toBe('%PDF-1.4 raster-preview')

    expect(() => repository.setLayers(first.cases[0].id, [{
      id: 'wrong-stamp',
      type: 'stamp',
      pageIndex: 0,
      assetVersionId: otherStamp.id,
      xRatio: 0.5,
      yRatio: 0.5,
      widthRatio: 0.2,
      heightRatio: 0.2,
      rotation: 0,
    }], operator)).toThrow('只能使用飞书审批流程指定的印章')

    expect(() => repository.setLayers(first.cases[0].id, [{
      id: 'requested-stamp',
      type: 'stamp',
      placement: 'consecutive',
      pageIndex: 0,
      assetVersionId: requestedStamp.id,
      xRatio: 0.5,
      yRatio: 0.5,
      widthRatio: 0.2,
      heightRatio: 0.2,
      rotation: 0,
    }], operator)).not.toThrow()

    const otherFolder = repository.createAssetFolder({ name: '乙公司' }, admin)
    repository.updateAsset(requestedStamp.id, { folderId: otherFolder.id }, admin)
    expect(() => repository.setLayers(first.cases[0].id, [{
      id: 'moved-stamp', type: 'stamp', pageIndex: 0, assetVersionId: requestedStamp.id,
      xRatio: 0.5, yRatio: 0.5, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator)).toThrow('已不在对应公司文件夹')
    repository.updateAsset(requestedStamp.id, { folderId: companyFolder.id }, admin)

    const concurrentInput = {
      ...input,
      instanceCode: 'instance-002',
      pdfConverter: async (buffer: Buffer) => {
        await new Promise((resolve) => setTimeout(resolve, 20))
        return buffer
      },
    }
    await Promise.all([store.importApproval(concurrentInput), store.importApproval(concurrentInput)])
    expect(repository.listCases({}, operator).filter((item) => item.feishuInstanceCode === 'instance-002')).toHaveLength(2)
  })

  it('does not expose imported archived cases to unrelated operators', async () => {
    repository.provisionPlatformUserProfile('operator-2', { username: 'other', displayName: '其他人' })
    const other: SealActor = { authUserId: 'operator-2', username: 'other', displayName: '其他人' }
    expect(repository.listCases({}, other)).toEqual([])
  })
})
