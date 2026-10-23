import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'
import { FeishuApprovalImporter } from './feishuIntegration.js'
import type { FeishuApiClient, FeishuConnectionConfig } from './feishuIntegration.js'
import type { SealActor, Repository } from './repository.js'
import type { FeishuStore } from './feishuStore.js'
import { pngBytes, registerFeishuImporterFixture } from '../tests/fixtures/feishuIntegrationTestFixture.js'

describe('Feishu approval importer', () => {

  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let runtimeDir = ''
  registerFeishuImporterFixture({
    onReady: (state) => {
      repository = state.repository
      store = state.store
      admin = state.admin
      runtimeDir = state.runtimeDir
    },
    currentState: () => ({ repository, store }),
  })

  it('persists admin mappings and resolves the same stamp option by company', async () => {
    const folderA = repository.createAssetFolder({ name: '甲公司' }, admin)
    const folderB = repository.createAssetFolder({ name: '乙公司' }, admin)
    const stampA = await repository.createAsset({
      buffer: pngBytes, originalName: 'a.png', mimeType: 'image/png', kind: 'stamp', name: '甲公司合同章', folderId: folderA.id,
    }, admin)
    const stampB = await repository.createAsset({
      buffer: pngBytes, originalName: 'b.png', mimeType: 'image/png', kind: 'stamp', name: '乙公司合同章', folderId: folderB.id,
    }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-a', feishuUserId: 'u-company-b', authUserId: 'operator-1' }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const pdfBytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a', name: '租户 A', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'old-company', stampTypes: 'old-stamp', reason: 'old-reason', attachments: 'old-files' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: folderA.id } },
      stampOptions: { contract: { assetId: stampA.assetId } },
    }
    const api = {
      subscribeApproval: vi.fn(),
      getApprovalDefinitionOptions: vi.fn(async () => [
        { id: 'company-widget', name: '公司主体', type: 'radioV2', options: [
          { id: 'company_a', label: '飞书甲公司' },
          { id: 'company_b', label: '飞书乙公司' },
        ] },
        { id: 'stamp-widget', name: '印章类型', type: 'checkboxV2', options: [{ id: 'contract', label: '合同专用章' }, { id: 'finance', label: '财务专用章' }] },
        { id: 'reason-widget', name: '用印事由', type: 'textarea', options: [] },
        { id: 'files-widget', name: '附件', type: 'attachmentV2', options: [] },
      ]),
      getApprovalInstance: vi.fn(async () => ({
        approval_code: 'approval-1', instance_code: 'instance-company-b', user_id: 'u-company-b', status: 'APPROVED',
        form: JSON.stringify([
          { id: 'company-widget', value: 'company_b' },
          { id: 'stamp-widget', value: ['contract'] },
          { id: 'reason-widget', value: '乙公司合同' },
          { id: 'files-widget', value: [{ name: '合同.pdf', url: 'https://open.feishu.cn/file' }] },
        ]),
      })),
      downloadAttachment: vi.fn(async () => ({ buffer: pdfBytes, originalName: '合同.pdf', mimeType: 'application/pdf' })),
    } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)

    await importer.updateConnectionMapping('tenant-a', {
      expectedUpdatedAt: '',
      fields: { company: 'company-widget', stampTypes: 'stamp-widget', reason: 'reason-widget', attachments: 'files-widget' },
      companyOptions: {
        company_a: { companyName: '甲公司', folderId: folderA.id },
        company_b: { companyName: '乙公司', folderId: folderB.id },
      },
      stampMappings: {
        company_a: { contract: { assetId: stampA.assetId } },
        company_b: { contract: { assetId: stampB.assetId } },
      },
      ignoredStampOptionIds: ['finance'],
    }, admin)
    const savedMapping = importer.adminConnections()[0]
    expect(savedMapping.companyOptions).toEqual({
      company_a: { companyName: '飞书甲公司', folderId: folderA.id },
      company_b: { companyName: '飞书乙公司', folderId: folderB.id },
    })
    await expect(importer.updateConnectionMapping('tenant-a', {
      expectedUpdatedAt: '',
      fields: savedMapping.fields,
      companyOptions: savedMapping.companyOptions as Record<string, { companyName: string; folderId: string }>,
      stampMappings: savedMapping.stampMappings,
    }, admin)).rejects.toThrow('已被其他管理员更新')

    const restored = new FeishuApprovalImporter(repository, store, [connection], api, async (buffer) => buffer, async (buffer) => buffer)
    expect(restored.adminConnections()[0]).toEqual(expect.objectContaining({
      fields: expect.objectContaining({ company: 'company-widget' }),
      stampMappings: expect.objectContaining({ company_b: { contract: expect.objectContaining({ assetId: stampB.assetId }) } }),
      ignoredStampOptionIds: ['finance'],
    }))
    expect(restored.connection('tenant-a').ignoredStampOptionLabels).toEqual({ finance: '财务专用章' })
    const result = await restored.importInstance(restored.connection('tenant-a'), 'instance-company-b')
    expect(result.cases[0]).toEqual(expect.objectContaining({
      companyName: '飞书乙公司', companyFolderId: folderB.id, allowedStampAssetIds: [stampB.assetId],
    }))
  })

  it('rejects Feishu links to inactive users or users without sealing permissions', () => {
    repository.setPermissionOverrides('operator-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })
    expect(() => store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'viewer-user', authUserId: 'operator-1',
    }, admin)).toThrow('缺少接收和执行飞书用印任务所需的权限')

    repository.provisionPlatformUserProfile('inactive-1', { username: 'inactive', displayName: '停用用户' })
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_profiles set status = 'inactive' where auth_user_id = 'inactive-1'").run()
    db.close()
    expect(() => store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'inactive-user', authUserId: 'inactive-1',
    }, admin)).toThrow('不能绑定已停用的 Seal 用户')
  })

  it('rechecks the linked user permissions before importing a later approval', async () => {
    const folder = repository.createAssetFolder({ name: '甲公司' }, admin)
    const stamp = await repository.createAsset({
      buffer: pngBytes,
      originalName: 'stamp.png',
      mimeType: 'image/png',
      kind: 'stamp',
      name: '合同专用章',
      folderId: folder.id,
    }, admin)
    store.upsertIdentityLink({
      connectionId: 'tenant-a', feishuUserId: 'u-1', authUserId: 'operator-1',
    }, admin)
    repository.setPermissionOverrides('operator-1', {
      overrides: [{ key: 'case.finalize', effect: 'deny' }],
      actor: admin,
    })

    await expect(store.importApproval({
      connectionId: 'tenant-a',
      approvalCode: 'approval-1',
      instanceCode: 'instance-after-role-change',
      applicantFeishuUserId: 'u-1',
      companyName: '甲公司',
      companyFolderId: folder.id,
      title: '采购合同用印',
      sealReason: '年度采购合同',
      allowedStampAssetIds: [stamp.assetId],
      attachments: [{ buffer: Buffer.from('not-used'), originalName: 'one.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer,
      previewPdfRenderer: async (buffer) => buffer,
    })).rejects.toThrow('已缺少接收或执行用印任务所需的权限')
  })

  it('validates and encrypts an explicitly configured Feishu connection without returning secrets', async () => {
    const api = { subscribeApproval: vi.fn(async () => undefined) } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    const saved = await importer.updateConnection({
      id: 'tenant-a',
      expectedUpdatedAt: '',
      name: '主体 A 飞书',
      appId: 'cli-test-a',
      appSecret: 'app-secret-that-must-stay-private',
      verificationToken: 'verification-token-that-must-stay-private',
      tenantKey: 'tenant-key-a',
      approvalCode: 'approval-1',
      oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-a/oauth/callback',
      enabled: true,
    }, admin)

    expect(api.subscribeApproval).toHaveBeenCalledOnce()
    expect(saved).toEqual(expect.objectContaining({
      id: 'tenant-a', appId: 'cli-test-a', appSecretConfigured: true, verificationTokenConfigured: true,
    }))
    expect(saved).not.toHaveProperty('appSecret')
    expect(saved).not.toHaveProperty('verificationToken')

    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const row = db.prepare(
      'select app_secret_ciphertext, verification_token_ciphertext from seal_feishu_connections where id = ?',
    ).get('tenant-a') as { app_secret_ciphertext: string; verification_token_ciphertext: string }
    db.close()
    expect(row.app_secret_ciphertext).not.toContain('app-secret-that-must-stay-private')
    expect(row.verification_token_ciphertext).not.toContain('verification-token-that-must-stay-private')

    const restored = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    expect(restored.connection('tenant-a')).toEqual(expect.objectContaining({
      appSecret: 'app-secret-that-must-stay-private',
      verificationToken: 'verification-token-that-must-stay-private',
    }))

    const bootstrappedConnection: FeishuConnectionConfig = {
      ...restored.connection('tenant-a'),
      fields: { company: 'company-widget', stampTypes: 'stamp-widget', reason: 'reason-widget', attachments: 'files-widget' },
      companyOptions: { company_a: { companyName: '甲公司', folderId: 'folder-a' } },
      stampMappings: { company_a: { contract: { assetId: 'stamp-a' } } },
    }
    const restoredWithBootstrapMapping = new FeishuApprovalImporter(
      repository, store, [bootstrappedConnection], api, async (buffer) => buffer, async (buffer) => buffer,
    )
    expect(restoredWithBootstrapMapping.adminConnections()[0]).toEqual(expect.objectContaining({
      fields: bootstrappedConnection.fields,
      companyOptions: bootstrappedConnection.companyOptions,
      stampMappings: bootstrappedConnection.stampMappings,
    }))
  })

  it('keeps an incomplete per-admin connection draft encrypted and consumes it after validation', async () => {
    const api = { subscribeApproval: vi.fn(async () => undefined) } as unknown as FeishuApiClient
    const importer = new FeishuApprovalImporter(
      repository, store, [], api, async (buffer) => buffer, async (buffer) => buffer,
    )

    const draft = importer.saveConnectionDraft({
      id: 'tenant-draft',
      name: '草稿租户',
      appId: 'cli-draft',
      appSecret: 'draft-app-secret',
      verificationToken: 'draft-verification-token',
      tenantKey: '',
      approvalCode: '',
      oauthRedirectUrl: '',
      enabled: true,
    }, admin)

    expect(draft).toEqual(expect.objectContaining({
      id: 'tenant-draft',
      appSecretConfigured: true,
      verificationTokenConfigured: true,
    }))
    expect(draft).not.toHaveProperty('appSecret')
    expect(draft).not.toHaveProperty('verificationToken')
    expect(importer.adminConnections()).toHaveLength(0)
    repository.provisionPlatformUserProfile('admin-2', { username: 'admin2', displayName: '另一位管理员' })
    const otherAdmin = { authUserId: 'admin-2', username: 'admin2', displayName: '另一位管理员' }
    repository.setSealRole('admin-2', { actor: admin, role: 'admin' })
    expect(importer.adminConnectionDraft(otherAdmin)).toBeNull()

    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    const storedDraft = db.prepare(
      'select app_secret_ciphertext, verification_token_ciphertext from seal_feishu_connection_drafts where auth_user_id = ?',
    ).get(admin.authUserId) as { app_secret_ciphertext: string; verification_token_ciphertext: string }
    db.close()
    expect(storedDraft.app_secret_ciphertext).not.toContain('draft-app-secret')
    expect(storedDraft.verification_token_ciphertext).not.toContain('draft-verification-token')

    const finalInput = {
      id: 'tenant-draft',
      expectedUpdatedAt: '',
      name: '草稿租户',
      appId: 'cli-draft',
      appSecret: '',
      verificationToken: '',
      tenantKey: '',
      approvalCode: 'approval-draft',
      oauthRedirectUrl: 'https://seal.test/trada/seal/api/integrations/feishu/tenant-draft/oauth/callback',
      enabled: true,
    }
    const failureDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    failureDb.exec(`
      create trigger reject_draft_consumption
      before delete on seal_feishu_connection_drafts
      begin
        select raise(abort, 'draft delete failed');
      end;
    `)
    failureDb.close()

    await expect(importer.updateConnection(finalInput, admin)).rejects.toThrow('draft delete failed')
    expect(store.getConnectionConfig('tenant-draft')).toBeNull()
    expect(importer.adminConnectionDraft(admin)).toEqual(expect.objectContaining({ id: 'tenant-draft' }))

    const recoveryDb = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    recoveryDb.exec('drop trigger reject_draft_consumption')
    recoveryDb.close()
    const saved = await importer.updateConnection(finalInput, admin)

    expect(saved).toEqual(expect.objectContaining({ id: 'tenant-draft', appSecretConfigured: true }))
    expect(importer.adminConnectionDraft(admin)).toBeNull()
  })
})
