import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PDFDocument } from 'pdf-lib'
import { afterEach, beforeEach } from 'vitest'
import { createApp } from '../../server/createApp.js'
import { createRepository, type Repository, type SealActor } from '../../server/repository.js'
import { createFeishuStore, type FeishuStore } from '../../server/feishuStore.js'
import { createTestServerRegistry } from '../../server/testServer.js'

export const pngBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=',
  'base64',
)

type FixtureState = { runtimeDir: string; repository: Repository; store: FeishuStore; admin: SealActor; operator: SealActor }

export function registerFeishuImportFixture(options: {
  onReady: (state: FixtureState) => void
  currentState: () => Pick<FixtureState, 'repository' | 'store'>
}) {
  const testServers = createTestServerRegistry()
  let runtimeDir = ''
  let repository: Repository
  let store: FeishuStore
  let admin: SealActor
  let operator: SealActor

  function createTestApp(...args: Parameters<typeof createApp>) {
    return testServers.listen(createApp(...args))
  }

  function setTestLayers(caseId: string, layers: Parameters<Repository['setLayers']>[1], actor: SealActor) {
    const repository = options.currentState().repository
    return repository.setLayers(caseId, layers, actor, repository.getCase(caseId)?.layersRevision)
  }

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
    options.onReady({ runtimeDir, repository, store, admin, operator })
  })

  afterEach(async () => {
    await testServers.closeAll()
    options.currentState().store.close()
    options.currentState().repository.close()
    await rm(runtimeDir, { force: true, recursive: true })
  })

  async function coverageFixture(controlType?: string, selectedCount = 2) {
    const folder = repository.createAssetFolder({ name: 'Coverage company' }, admin)
    const stamps = await Promise.all(['Contract', 'Company'].map((name) => repository.createAsset({ buffer: pngBytes, originalName: `${name}.png`, mimeType: 'image/png', kind: 'stamp', name, folderId: folder.id }, admin)))
    store.upsertIdentityLink({ connectionId: 'coverage', feishuUserId: 'coverage-user', authUserId: operator.authUserId }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const bytes = Buffer.from(await pdf.save())
    const selected = stamps.slice(0, selectedCount)
    const stampApprovalProof = controlType ? {
      version: 1 as const, source: 'approval_definition' as const, widgetId: 'stamps', controlType,
      selectedElectronicOptions: selected.map((stamp, index) => ({ optionId: `option-${index}`, assetId: stamp.assetId })),
    } : undefined
    const input = {
      connectionId: 'coverage', approvalCode: 'approval', instanceCode: `coverage-${controlType ?? 'legacy'}-${selectedCount}`, applicantFeishuUserId: 'coverage-user',
      companyName: folder.name, companyFolderId: folder.id, title: 'Coverage task', sealReason: 'Synthetic test',
      allowedStampAssetIds: selected.map((stamp) => stamp.assetId), stampApprovalProof,
      attachments: ['one.pdf', 'two.pdf'].map((originalName) => ({ buffer: bytes, originalName, mimeType: 'application/pdf' })),
      pdfConverter: async (buffer: Buffer) => buffer, previewPdfRenderer: async (buffer: Buffer) => buffer,
    }
    const result = await store.importApproval(input)
    const layers = stamps.map((stamp, index) => ({ id: `stamp-${index}`, type: 'stamp' as const, pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.2 + index * 0.2, yRatio: 0.2, widthRatio: 0.15, heightRatio: 0.15, rotation: 0 }))
    return { ...result, stamps, layers }
  }

  async function inboxLifecycleFixture() {
    const folder = repository.createAssetFolder({ name: '生命周期测试公司' }, admin)
    const stamp = await repository.createAsset({ buffer: pngBytes, originalName: 'lifecycle-stamp.png', mimeType: 'image/png', kind: 'stamp', name: '生命周期章', folderId: folder.id }, admin)
    store.upsertIdentityLink({ connectionId: 'tenant-lifecycle', feishuUserId: 'lifecycle-user', authUserId: operator.authUserId }, admin)
    const pdf = await PDFDocument.create()
    pdf.addPage([595, 842])
    const bytes = Buffer.from(await pdf.save())
    const imported = await store.importApproval({
      connectionId: 'tenant-lifecycle', approvalCode: 'approval-lifecycle', instanceCode: 'instance-lifecycle', applicantFeishuUserId: 'lifecycle-user',
      companyName: folder.name, companyFolderId: folder.id, title: '生命周期审批', sealReason: '生命周期验收', allowedStampAssetIds: [stamp.assetId],
      attachments: [{ buffer: bytes, originalName: '附件一.pdf', mimeType: 'application/pdf' }, { buffer: bytes, originalName: '附件二.pdf', mimeType: 'application/pdf' }],
      pdfConverter: async (buffer) => buffer, previewPdfRenderer: async (buffer) => buffer,
    })
    const records = imported.cases.map((item, index) => setTestLayers(item.id, [{
      id: `lifecycle-${index}`, type: 'stamp', pageIndex: 0, assetVersionId: stamp.id, xRatio: 0.4, yRatio: 0.4, widthRatio: 0.2, heightRatio: 0.2, rotation: 0,
    }], operator))
    return { imported, records }
  }

  return { createTestApp, setTestLayers, coverageFixture, inboxLifecycleFixture }
}
