import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach, expect, vi } from 'vitest'
import { createApp } from '../../server/createApp.js'
import { FeishuApprovalImporter, type FeishuApiClient, type FeishuConnectionConfig } from '../../server/feishuIntegration.js'
import { createRepository, type Repository, type SealActor } from '../../server/repository.js'
import { createFeishuStore, type FeishuStore } from '../../server/feishuStore.js'
import { createTestServerRegistry } from '../../server/testServer.js'

export const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

type FixtureState = { runtimeDir: string; repository: Repository; admin: SealActor; store: FeishuStore }

export function registerFeishuImporterFixture(options: {
  onReady: (state: FixtureState) => void
  currentState: () => Pick<FixtureState, 'repository' | 'store'>
}) {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository
  let admin: SealActor
  let store: FeishuStore

  function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  beforeEach(async () => {
    runtimeDir = await mkdtemp(join(tmpdir(), 'seal-feishu-integration-'))
    repository = createRepository({ sqlitePath: join(runtimeDir, 'seal.sqlite'), storageDir: join(runtimeDir, 'files') })
    store = createFeishuStore(join(runtimeDir, 'seal.sqlite'), repository)
    repository.provisionPlatformUserProfile('admin-1', { username: 'admin', displayName: '管理员' })
    repository.provisionPlatformUserProfile('operator-1', { username: 'operator', displayName: '经办人' })
    admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员' }
    repository.setSealRole('admin-1', { actor: admin, role: 'admin' })
    options.onReady({ runtimeDir, repository, admin, store })
  })

  afterEach(async () => {
    await testServers.closeAll()
    options.currentState().store.close()
    options.currentState().repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  async function retryFixture() {
    const { repository, store } = options.currentState()
    const owner = { authUserId: 'operator-1', username: 'operator', displayName: '经办人' }
    const folder = repository.createAssetFolder({ name: 'Retry company' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'stamp.png', mimeType: 'image/png', kind: 'stamp', name: 'Contract', folderId: folder.id }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const bytes = Buffer.from(await pdf.save())
    const connection: FeishuConnectionConfig = {
      id: 'tenant-a', name: 'Tenant', appId: 'cli-test', appSecret: 'secret', verificationToken: 'token',
      approvalCode: 'approval-1', oauthRedirectUrl: 'https://seal.test/callback',
      fields: { company: 'company', stampTypes: 'stamps', reason: 'reason', attachments: 'files' },
      companyOptions: { company: { companyName: 'Retry company', folderId: folder.id } },
      stampMappings: { company: { contract: { assetId: stamp.assetId, stampName: 'Contract' } } },
    }
    const instance = {
      status: 'APPROVED', approval_code: 'approval-1', user_id: 'u-retry',
      form: JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', value: ['contract'] }, { id: 'files', value: [{ name: 'contract.pdf', url: 'https://example.test/file' }] }]),
    }
    const api = {
      getApprovalInstance: vi.fn(async () => instance),
      downloadAttachment: vi.fn(async () => ({ buffer: bytes, originalName: 'contract.pdf', mimeType: 'application/pdf' })),
    }
    const converter = vi.fn(async (buffer: Buffer) => buffer)
    const importer = new FeishuApprovalImporter(repository, store, [connection], api as unknown as FeishuApiClient, converter, async (buffer) => buffer)
    const event = store.queueEvent({ connectionId: connection.id, approvalCode: connection.approvalCode, instanceCode: 'retry-instance', applicantFeishuUserId: 'u-retry' })
    await expect(importer.processQueuedEvent(event)).rejects.toThrow('尚未绑定')
    const beforeBinding = store.listTerminalImportFailures(admin)[0]!
    expect(beforeBinding.canRetry).toBe(false)
    expect(() => store.retryImportFailure(beforeBinding.id, beforeBinding.updatedAt, admin)).toThrow('请先绑定')
    expect(api.downloadAttachment).not.toHaveBeenCalled()
    store.upsertIdentityLink({ connectionId: connection.id, feishuUserId: 'u-retry', authUserId: owner.authUserId }, admin)
    expect(store.listRetryableEvents()).toEqual([])
    return { owner, folder, stamp, connection, instance, api, converter, importer, event, failure: store.listTerminalImportFailures(owner)[0]! }
  }

  async function legacyStampVerificationFixture() {
    const fixture = await retryFixture()
    const { repository } = options.currentState()
    const { owner, folder, connection, instance, importer, api, stamp } = fixture
    const companyStamp = await repository.createAsset({ buffer: pngBytes, originalName: 'company.png', mimeType: 'image/png', kind: 'stamp', name: 'Company', folderId: folder.id }, admin)
    connection.stampMappings!.company!.company = { assetId: companyStamp.assetId, stampName: 'Company' }
    connection.ignoredStampOptionIds = ['offline']
    connection.ignoredStampOptionLabels = { offline: 'Offline' }
    const definition = [{ id: 'stamps', name: 'Stamps', type: 'checkboxV2', options: [{ id: 'contract', label: 'Contract' }, { id: 'company', label: 'Company' }, { id: 'offline', label: 'Offline' }] }]
    const definitionApi = Object.assign(api, { getApprovalDefinitionOptions: vi.fn(async () => definition) })
    instance.form = JSON.stringify([{ id: 'company', value: 'company' }, { id: 'stamps', type: 'checkboxV2', value: ['contract', 'company', 'offline'] }, { id: 'files', value: [{ name: 'one.pdf', url: 'https://example.test/one' }, { name: 'two.pdf', url: 'https://example.test/two' }] }])
    const imported = await importer.importInstance(importer.connection(connection.id), 'retry-instance', 'u-retry')
    expect(imported.cases[0]?.requiredStampAssetIds).toEqual([stamp.assetId, companyStamp.assetId])
    expect(imported.cases[0]?.summaryJson.feishuStampApproval).toMatchObject({ selectedElectronicOptions: [{ optionId: 'contract', assetId: stamp.assetId }, { optionId: 'company', assetId: companyStamp.assetId }] })
    const db = new DatabaseSync(join(runtimeDir, 'seal.sqlite'))
    db.prepare("update seal_cases set summary_json = json_remove(summary_json, '$.feishuStampApproval') where feishu_batch_id = ?").run(imported.batch.id)
    db.close()
    const cases = imported.cases.map((record) => repository.getCase(record.id)!)
    expect(cases[0]?.stampRequirementStatus).toBe('needs_review')
    return { ...fixture, api: definitionApi, definition, companyStamp, owner, batch: imported.batch, cases }
  }

  return { createTestApp, retryFixture, legacyStampVerificationFixture }
}
