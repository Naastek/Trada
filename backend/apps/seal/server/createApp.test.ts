import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PDFDocument, PDFName, PDFRawStream } from 'pdf-lib'
import { HttpError } from './httpError.js'
import { createFeishuStore } from './feishuStore.js'
import { createRasterPreviewPdfRenderer } from './previewPdf.js'
import { renderSealedPdf } from './sealPdf.js'
import { FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from './feishuIntegration.js'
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

  it('returns safe 500 errors for unexpected repository failures while preserving HttpError validation', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const app = await createTestApp(repository, { authOverride: actor })

    vi.spyOn(repository, 'createCase').mockImplementationOnce(() => {
      throw new Error('SQLITE_CONSTRAINT: /private/seal/cases.sqlite')
    })
    const unexpected = await request(app).post('/api/cases').send({ title: '安全回归合同', sealReason: '验证异常处理' }).expect(500)
    expect(unexpected.body).toEqual({ message: 'Seal 服务暂时不可用，请稍后重试。' })

    vi.spyOn(repository, 'createCase').mockImplementationOnce(() => {
      throw new HttpError(409, '用印任务已存在')
    })
    await request(app).post('/api/cases').send({ title: '安全回归合同', sealReason: '验证异常处理' }).expect(409, {
      message: '用印任务已存在',
    })

    await request(app)
      .post('/api/cases')
      .set('Content-Type', 'application/json')
      .send('{"title":')
      .expect(400, { message: '请求内容格式无效' })

    await request(app)
      .post('/api/assets')
      .attach('unexpectedFileField', Buffer.from('test'), { contentType: 'image/png', filename: 'test.png' })
      .expect(400, { message: '上传内容无效' })
  })

  it('rejects malformed geometry before changing persisted layers', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const app = await createTestApp(repository, { authOverride: actor })
    const record = repository.createCase({ title: 'Geometry validation', sealReason: 'Synthetic regression' }, actor)
    const valid = { id: 'date', type: 'date', text: '2026-09-04', pageIndex: 0, xRatio: 0.2, yRatio: 0.3, widthRatio: 0.2, heightRatio: 0.04, rotation: 0 }
    await request(app).put(`/api/cases/${record.id}/layers`).send({ layers: [valid] }).expect(200)
    const before = repository.getCase(record.id)!
    for (const patch of [
      { clip: { xRatio: 0, widthRatio: 0 } },
      { clip: { xRatio: -0.1, widthRatio: 0.5 } },
      { clip: { xRatio: 0.7, widthRatio: 0.5 } },
      { clip: { xRatio: 0, widthRatio: '0.5' } },
      { clip: null }, { clip: [] },
      { widthRatio: 0 }, { heightRatio: -1 }, { xRatio: -0.1 },
      { pageIndex: 0.5 }, { pageIndex: -1 }, { rotation: 'NaN' },
    ]) {
      await request(app).put(`/api/cases/${record.id}/layers`).send({ layers: [{ ...valid, ...patch }] }).expect(400)
      const after = repository.getCase(record.id)!
      expect(after.layers).toEqual(before.layers)
      expect(after.layersRevision).toBe(before.layersRevision)
    }
  })

  it('requires OA proof, reason, source PDF, and layers before final archive', async () => {
    const pdf = await PDFDocument.create()
    pdf.addPage([595.28, 841.89])
    const pdfBytes = Buffer.from(await pdf.save())
    const pdfRenderer = vi.fn(async () => Buffer.from('%PDF-1.4 sealed'))
    const app = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer,
    })
    const agent = request.agent(app)

    const created = await agent
      .post('/api/cases')
      .send({ title: '客户采购合同', sealReason: '客户合同审批完成后盖章' })
      .expect(201)
    const signature = await agent
      .post('/api/assets')
      .field('kind', 'signature')
      .field('name', '经办人签名')
      .attach('file', pngBytes, {
        contentType: 'image/png',
        filename: 'signature.png',
      })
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
        expectedLayersRevision: repository.getCase(created.body.case.id)?.layersRevision,
        layers: [
          {
            id: 'layer-stamp',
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

    const finalized = await agent.post(`/api/cases/${created.body.case.id}/finalize`).send().expect(200)

    expect(finalized.body.case.status).toBe('archived')
    expect(pdfRenderer).toHaveBeenCalledWith(expect.objectContaining({ coordinateBox: 'crop' }))
    expect(finalized.body.case.archivedPdfPath).toMatch(/archive/)
    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ action: 'case_created', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'asset_created', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'approval_proof_uploaded', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'source_file_uploaded', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'layers_updated', actorAuthUserId: 'auth-user-1' }),
        expect.objectContaining({ action: 'case_finalized', actorAuthUserId: 'auth-user-1' }),
      ]),
    )
    expect(repository.listAuditLogs().at(-1)?.detail).toEqual(
      expect.objectContaining({
        usedAssets: [
          expect.objectContaining({
            assetName: '经办人签名',
            assetVersionId: signature.body.asset.id,
            type: 'signature',
          }),
        ],
      }),
    )
  })

  it('recovers browser document navigation to protected Seal APIs through login', async () => {
    const app = await createTestApp(repository, { platformAuthMode: 'required' })

    const browserResponse = await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'text/html,application/xhtml+xml')
      .expect(302)

    expect(browserResponse.headers.location).toBe('/trada/login?next=%2Ftrada%2Fseal%2F')

    await request(app)
      .get('/api/bootstrap')
      .set('Accept', 'application/json')
      .expect(401, { message: '请先登录 PassAuth' })
  })

  it('disables user-created cases when Seal runs in Feishu-only mode', async () => {
    const app = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })

    await request(app)
      .post('/api/cases')
      .send({ title: '手工上传', sealReason: '不应允许' })
      .expect(403, { message: 'Seal 只接受飞书审批通过后自动推送的用印任务' })

    await request(app)
      .post('/api/pdf-preview')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    await request(app)
      .post('/api/cases/arbitrary-case/source-file')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    await request(app)
      .post('/api/cases/arbitrary-case/approval-proof')
      .expect(403, { message: 'Seal 已停用自定义上传' })

    const bootstrap = await request(app).get('/api/bootstrap').expect(200)
    expect(bootstrap.body.manualCaseCreationEnabled).toBe(false)
  })

  it('upgrades an existing low-resolution Feishu preview before returning it', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    repository.setSealRole(actor.authUserId, { actor, role: 'admin' })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    try {
      const folder = repository.createAssetFolder({ name: '万汇公司' }, actor)
      const stamp = await repository.createAsset({
        buffer: pngBytes,
        originalName: 'contract-stamp.png',
        mimeType: 'image/png',
        kind: 'stamp',
        name: '合同专用章',
        folderId: folder.id,
      }, actor)
      store.upsertIdentityLink({
        connectionId: 'tenant-a',
        feishuUserId: 'user-a',
        feishuUserName: '飞书经办人',
        authUserId: actor.authUserId,
      }, actor)
      const source = await PDFDocument.create()
      source.addPage([72, 72])
      const sourceBytes = Buffer.from(await source.save())
      const imported = await store.importApproval({
        connectionId: 'tenant-a',
        approvalCode: 'approval-seal',
        instanceCode: 'instance-existing-preview',
        applicantFeishuUserId: 'user-a',
        companyName: '万汇公司',
        companyFolderId: folder.id,
        title: '已有飞书待办',
        sealReason: '验证旧预览自动升级',
        allowedStampAssetIds: [stamp.assetId],
        attachments: [{ buffer: sourceBytes, originalName: '合同.pdf', mimeType: 'application/pdf' }],
        pdfConverter: async (buffer) => buffer,
        previewPdfRenderer: async (buffer) => buffer,
      })
      const previewPdfRenderer = vi.fn(createRasterPreviewPdfRenderer())
      const app = await createTestApp(repository, {
        allowManualCases: false,
        authOverride: actor,
        previewPdfRenderer,
      })
      const caseId = imported.cases[0].id

      const firstResponse = await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
      const upgradedPreview = await PDFDocument.load(Buffer.from(firstResponse.body))
      const imageWidths = upgradedPreview.context.enumerateIndirectObjects().flatMap(([, object]) => {
        if (!(object instanceof PDFRawStream)) return []
        if (object.dict.get(PDFName.of('Subtype'))?.toString() !== '/Image') return []
        return [Number(object.dict.get(PDFName.of('Width'))?.toString())]
      })
      expect(imageWidths).toContain(1654)

      await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
      expect(previewPdfRenderer).toHaveBeenCalledTimes(1)
    } finally {
      store.close()
    }
  })

  it('keeps Feishu batch paths private and requires the batch state machine for every imported attachment', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    repository.setSealRole(actor.authUserId, { actor, role: 'admin' })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    try {
      const folder = repository.createAssetFolder({ name: '批次公司' }, actor)
      const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'batch.png', mimeType: 'image/png', kind: 'stamp', name: '批次章', folderId: folder.id }, actor)
      store.upsertIdentityLink({ connectionId: 'tenant-batch', feishuUserId: 'batch-user', authUserId: actor.authUserId }, actor)
      const source = await PDFDocument.create()
      source.addPage([72, 72])
      const sourceBytes = Buffer.from(await source.save())
      const imported = await store.importApproval({
        connectionId: 'tenant-batch', approvalCode: 'approval-batch', instanceCode: 'instance-batch-api', applicantFeishuUserId: 'batch-user',
        companyName: '批次公司', companyFolderId: folder.id, title: '批次用印', sealReason: '接口回归', allowedStampAssetIds: [stamp.assetId],
        attachments: [{ buffer: sourceBytes, originalName: 'A.pdf', mimeType: 'application/pdf' }, { buffer: sourceBytes, originalName: 'B.pdf', mimeType: 'application/pdf' }],
        pdfConverter: async (buffer) => buffer, previewPdfRenderer: async (buffer) => buffer,
      })
      const pdfRenderer = vi.fn(renderSealedPdf)
      const app = await createTestApp(repository, { authOverride: actor, allowManualCases: false, pdfRenderer })
      const first = imported.cases[0]
      await request(app).post(`/api/cases/${first.id}/finalize`).send().expect(409, { message: '飞书审批任务必须通过批次工作台归档' })
      const workbench = await request(app).get(`/api/feishu/batches/${imported.batch.id}`).expect(200)
      expect(workbench.body.batch.attachments.map((item: { attachmentIndex: number }) => item.attachmentIndex)).toEqual([1, 2])
      expect(JSON.stringify(workbench.body)).not.toContain(runtimeDir)
      for (const invalidRevision of ['0', false, null]) {
        await request(app)
          .put(`/api/feishu/batches/${imported.batch.id}/items/${first.id}/completion`)
          .send({ expectedLayersRevision: invalidRevision })
          .expect(400, { message: '图层版本无效' })
      }
      for (const record of imported.cases) {
        const updated = repository.setLayers(record.id, [{ id: `stamp-${record.id}`, type: 'stamp', pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0 }], actor, repository.getCase(record.id)?.layersRevision)
        await request(app).put(`/api/feishu/batches/${imported.batch.id}/items/${record.id}/completion`).send({ expectedLayersRevision: updated.layersRevision }).expect(200)
      }
      const finalized = await request(app).post(`/api/feishu/batches/${imported.batch.id}/finalize`).expect(200)
      expect(finalized.body.files).toHaveLength(2)
      expect(pdfRenderer).toHaveBeenCalledTimes(2)
      expect(pdfRenderer).toHaveBeenNthCalledWith(1, expect.objectContaining({ coordinateBox: 'media' }))
      expect(pdfRenderer).toHaveBeenNthCalledWith(2, expect.objectContaining({ coordinateBox: 'media' }))
      for (const file of finalized.body.files) await request(app).get(`/api/cases/${file.caseId}/sealed-pdf`).expect(200)
      const retry = await request(app).post(`/api/feishu/batches/${imported.batch.id}/finalize`).expect(200)
      expect(retry.body.files).toEqual(finalized.body.files)
    } finally {
      store.close()
    }
  })

  it('keeps legacy manual drafts read-only after the inbox-only workflow is enabled', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const legacy = repository.createCase({ title: '历史草稿', sealReason: '过往用印记录' }, actor)
    const app = await createTestApp(repository, { allowManualCases: false, authOverride: actor })

    await request(app)
      .patch(`/api/cases/${legacy.id}`)
      .send({ title: '不应修改' })
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .put(`/api/cases/${legacy.id}/layers`)
      .send({ layers: [] })
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .post(`/api/cases/${legacy.id}/finalize`)
      .send()
      .expect(409, { message: '只能从收件箱开始待办用印任务' })
    await request(app)
      .delete(`/api/cases/${legacy.id}`)
      .expect(409, { message: '历史用印记录已转入归档，不能再从工作台修改或删除' })
    expect(repository.getCase(legacy.id)).not.toBeNull()
  })

  it('exposes Feishu mapping administration only through the Seal integration permission', async () => {
    repository.setSealRole('auth-user-1', {
      role: 'admin', actor: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
    })
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    const connection = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(
      repository, store, [connection], { subscribeApproval: vi.fn() } as unknown as FeishuApiClient,
      async (buffer) => buffer, async (buffer) => buffer,
    )
    try {
      const adminApp = await createTestApp(repository, {
        authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
        feishuImporter: importer,
      })
      const configuration = await request(adminApp).get('/api/feishu/admin/configuration').expect(200)
      expect(configuration.body.connections).toEqual([expect.objectContaining({ id: 'tenant-a', approvalCode: 'approval-1' })])
      expect(configuration.body.connectionDraft).toBeNull()
      expect(configuration.body.profiles).toEqual([expect.objectContaining({ authUserId: 'auth-user-1' })])

      const savedDraft = await request(adminApp)
        .put('/api/feishu/admin/connection-draft')
        .send({
          id: 'tenant-draft', name: '未完成租户', appId: 'cli-draft', appSecret: 'draft-secret',
          verificationToken: 'draft-token', tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
        })
        .expect(200)
      expect(savedDraft.body.draft).toEqual(expect.objectContaining({
        id: 'tenant-draft', appSecretConfigured: true, verificationTokenConfigured: true,
      }))
      expect(savedDraft.body.draft).not.toHaveProperty('appSecret')
      expect(savedDraft.body.draft).not.toHaveProperty('verificationToken')
      const configurationWithDraft = await request(adminApp).get('/api/feishu/admin/configuration').expect(200)
      expect(configurationWithDraft.body.connectionDraft).toEqual(expect.objectContaining({ id: 'tenant-draft' }))

      const createdConnection = await request(adminApp)
        .put('/api/feishu/admin/connections/tenant-b')
        .send({
          expectedUpdatedAt: '', name: '主体 B 飞书', appId: 'cli-b', appSecret: 'strong-secret-b',
          verificationToken: 'strong-token-b', tenantKey: 'tenant-b', approvalCode: 'approval-b',
          oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-b/oauth/callback', enabled: true,
        })
        .expect(200)
      expect(createdConnection.body.connection).toEqual(expect.objectContaining({
        id: 'tenant-b', appSecretConfigured: true, verificationTokenConfigured: true,
      }))
      expect(createdConnection.body.connection).not.toHaveProperty('appSecret')

      repository.provisionPlatformUserProfile('auth-user-2', { username: 'other', displayName: 'Other' })
      const operatorApp = await createTestApp(repository, {
        authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other' },
        feishuImporter: importer,
      })
      await request(operatorApp).get('/api/feishu/admin/configuration').expect(403)
      await request(operatorApp).put('/api/feishu/admin/connection-draft').send({ id: 'forbidden' }).expect(403)

      repository.setPermissionOverrides('auth-user-2', {
        actor: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
        overrides: [{ key: 'page.feishu.manage', effect: 'allow' }],
      })
      await request(operatorApp).get('/api/feishu/admin/configuration').expect(200)
    } finally {
      store.close()
    }
  })

  it('exposes and persists the current user binding choice per Feishu connection', async () => {
    const actor = { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' }
    const store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    const connection = {
      id: 'tenant-a', name: '主体 A 飞书', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: {}, stampOptions: {},
    } satisfies FeishuConnectionConfig
    const importer = new FeishuApprovalImporter(
      repository, store, [connection], {} as FeishuApiClient,
      async (buffer) => buffer, async (buffer) => buffer,
    )
    const app = await createTestApp(repository, { authOverride: actor, feishuImporter: importer })
    try {
      const initial = await request(app).get('/api/bootstrap').expect(200)
      expect(initial.body.feishuBindings).toEqual([
        expect.objectContaining({ connectionId: 'tenant-a', connectionName: '主体 A 飞书', status: 'pending' }),
      ])

      const choice = await request(app).post('/api/feishu/connections/tenant-a/skip-binding').expect(200)
      expect(choice.body.binding).toEqual(expect.objectContaining({
        connectionId: 'tenant-a', connectionName: '主体 A 飞书', status: 'skipped',
      }))
      const skipped = await request(app).get('/api/bootstrap').expect(200)
      expect(skipped.body.feishuBindings).toEqual([
        expect.objectContaining({ connectionId: 'tenant-a', status: 'skipped' }),
      ])
    } finally {
      store.close()
    }
  })

  it.each(['bridge', 'off'] as const)(
    'fails closed when Seal is constructed with unsupported %s authentication',
    async (platformAuthMode) => {
      const verifyPlatformAccess = vi.fn(async () => ({
        accountId: 'auth-user-1',
        username: 'operator',
        moduleKey: 'seal' as const,
      }))
      const app = await createTestApp(repository, {
        platformAuthMode,
        platformSessionCookieName: 'passauth_test',
        verifyPlatformAccess,
      })

      await request(app)
        .get('/api/bootstrap')
        .set('Cookie', 'passauth_test=session-token')
        .expect(503, { message: 'Seal 仅支持 PassAuth required 模式' })
      expect(verifyPlatformAccess).not.toHaveBeenCalled()
    },
  )

  it('treats a PassAuth platform administrator as a Seal administrator', async () => {
    const app = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => ({
        accountId: 'auth-user-1',
        username: 'operator',
        displayName: 'Operator',
        moduleKey: 'seal',
        isPlatformAdmin: true,
      }),
      listTransferUsers: async () => [
        {
          authUserId: 'auth-user-1',
          displayName: 'Operator',
          isPlatformAdmin: true,
        },
      ],
    })

    const response = await request(app)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=admin-session')
      .expect(200)

    expect(response.body.currentUser).toMatchObject({ role: 'admin', isPlatformAdmin: true })
    expect(response.body.currentUser.effectivePermissionKeys).toContain('asset.stamp.manage')
  })

  it('preserves PassAuth denials and maps verifier network and timeout failures to gateway statuses', async () => {
    const deniedApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('denied'), { status: 403 })
      },
    })

    await request(deniedApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(403)

    const networkApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw new Error('upstream unavailable')
      },
    })

    await request(networkApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(502)

    const timeoutApp = await createTestApp(repository, {
      platformAuthMode: 'required',
      platformSessionCookieName: 'passauth_test',
      verifyPlatformAccess: async () => {
        throw Object.assign(new Error('timed out'), { name: 'TimeoutError' })
      },
    })

    await request(timeoutApp)
      .get('/api/bootstrap')
      .set('Cookie', 'passauth_test=session-token')
      .expect(504)
  })

  it('rejects placeholder draft title and reason before final archive', async () => {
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
        expectedLayersRevision: repository.getCase(created.body.case.id)?.layersRevision,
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

})
