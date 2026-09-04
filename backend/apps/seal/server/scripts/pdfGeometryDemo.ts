/**
 * Test-only, isolated acceptance fixture for the Seal PDF geometry workbench.
 *
 * Run with: NODE_ENV=development npx tsx server/scripts/pdfGeometryDemo.ts
 * Reset with: NODE_ENV=development npx tsx server/scripts/pdfGeometryDemo.ts --reset
 */
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { degrees, PDFDocument, StandardFonts, rgb } from 'pdf-lib'
import sharp from 'sharp'

import type { SealLayer } from '../../shared/types.js'
import { createApp } from '../createApp.js'
import { createFeishuStore } from '../feishuStore.js'
import { createRasterPreviewPdfRenderer } from '../previewPdf.js'
import { createRepository, type SealActor } from '../repository.js'
import { renderSealedPdf } from '../sealPdf.js'

const host = '127.0.0.1'
const port = 18892
const scriptDirectory = dirname(fileURLToPath(import.meta.url))
const repositoryRoot = resolve(scriptDirectory, '../../../../..')
const runtimeDirectory = join(repositoryRoot, '.codex-local', 'seal-pdf-geometry-demo')
const sqlitePath = join(runtimeDirectory, 'seal.sqlite')
const storageDirectory = join(runtimeDirectory, 'storage')
const artifactsDirectory = join(runtimeDirectory, 'artifacts')
const resetRequested = process.argv.slice(2).includes('--reset')
const unexpectedArguments = process.argv.slice(2).filter((argument) => argument !== '--reset')

const admin: SealActor = {
  authUserId: 'seal-pdf-geometry-admin',
  username: 'geometry-admin',
  displayName: 'PDF Geometry Admin',
  isPlatformAdmin: true,
}
const operator: SealActor = {
  authUserId: 'seal-pdf-geometry-operator',
  username: 'geometry-operator',
  displayName: 'PDF Geometry Operator',
}

function requireSafeEnvironment() {
  if (process.env.NODE_ENV !== 'development' && process.env.NODE_ENV !== 'test') {
    throw new Error('This fixture only runs with NODE_ENV=development or NODE_ENV=test.')
  }
  if (unexpectedArguments.length > 0) {
    throw new Error(`Unsupported argument(s): ${unexpectedArguments.join(', ')}`)
  }
}

async function portIsInUse(): Promise<boolean> {
  return new Promise((resolvePort) => {
    const socket = createConnection({ host, port })
    const finish = (inUse: boolean) => {
      socket.removeAllListeners()
      socket.destroy()
      resolvePort(inUse)
    }
    socket.once('connect', () => finish(true))
    socket.once('error', (error: NodeJS.ErrnoException) => finish(error.code !== 'ECONNREFUSED'))
    socket.setTimeout(500, () => finish(true))
  })
}

async function resetRuntimeDirectory() {
  await rm(runtimeDirectory, { recursive: true, force: true })
  console.log(`Reset isolated fixture data: ${runtimeDirectory}`)
}

async function syntheticStampPng() {
  return sharp(Buffer.from(`
    <svg width="240" height="240" xmlns="http://www.w3.org/2000/svg">
      <rect x="5" y="5" width="230" height="230" rx="8" fill="#fff7f4" stroke="#b42318" stroke-width="10"/>
      <path d="M24 24h68v20H44v48H24z" fill="#174ea6"/>
      <circle cx="120" cy="120" r="68" fill="none" stroke="#b42318" stroke-width="8"/>
      <text x="120" y="111" font-size="28" text-anchor="middle" fill="#b42318">DEMO</text>
      <text x="120" y="145" font-size="22" text-anchor="middle" fill="#b42318">SEAL</text>
    </svg>
  `)).png().toBuffer()
}

async function syntheticPdf() {
  const pdf = await PDFDocument.create()
  const font = await pdf.embedFont(StandardFonts.HelveticaBold)
  for (const [index, definition] of pageDefinitions.entries()) {
    const page = pdf.addPage(definition.size)
    page.setRotation(degrees(definition.rotation))
    page.drawRectangle({ x: 24, y: 24, width: definition.size[0] - 48, height: definition.size[1] - 48, borderColor: rgb(0.15, 0.25, 0.45), borderWidth: 2 })
    page.drawText(`Geometry fixture page ${index + 1}`, { x: 52, y: definition.size[1] - 92, size: 26, font, color: rgb(0.1, 0.2, 0.4) })
    page.drawText(definition.label, { x: 52, y: definition.size[1] - 128, size: 16, font, color: rgb(0.3, 0.3, 0.3) })
    page.drawText('Blue corner marker is intentionally asymmetric.', { x: 52, y: 64, size: 13, font, color: rgb(0.3, 0.3, 0.3) })
  }
  return Buffer.from(await pdf.save())
}

const pageDefinitions = [
    { rotation: 0, size: [595, 842] as [number, number], label: 'Portrait / rotate 0' },
    { rotation: 90, size: [595, 842] as [number, number], label: 'Portrait source / rotate 90' },
    { rotation: 180, size: [842, 595] as [number, number], label: 'Landscape / rotate 180' },
    { rotation: 270, size: [842, 595] as [number, number], label: 'Landscape source / rotate 270' },
]

function pageLayers(stampVersionId: string): SealLayer[] {
  const pointsPerMillimetre = 72 / 25.4
  const squareSize = 40 * pointsPerMillimetre
  const sliceWidth = 10 * pointsPerMillimetre
  const squareY = 20 * pointsPerMillimetre
  const consecutiveY = 110 * pointsPerMillimetre
  return pageDefinitions.flatMap((definition, pageIndex) => {
    const [sourceWidth, sourceHeight] = definition.size
    const displayedWidth = definition.rotation % 180 === 0 ? sourceWidth : sourceHeight
    const displayedHeight = definition.rotation % 180 === 0 ? sourceHeight : sourceWidth
    return [
    {
      id: `square-${pageIndex}`,
      type: 'stamp' as const,
      pageIndex,
      assetVersionId: stampVersionId,
      // A physical 40 mm square at the displayed right edge, 20 mm from its top.
      xRatio: (displayedWidth - squareSize) / displayedWidth,
      yRatio: squareY / displayedHeight,
      widthRatio: squareSize / displayedWidth,
      heightRatio: squareSize / displayedHeight,
      rotation: 0,
    },
    {
      id: `consecutive-${pageIndex}`,
      type: 'stamp' as const,
      placement: 'consecutive' as const,
      groupId: 'rotated-consecutive-demo',
      pageIndex,
      assetVersionId: stampVersionId,
      // Four 10 mm right-edge slices expose one rotated 40 mm square, at a fixed physical y.
      xRatio: (displayedWidth - sliceWidth) / displayedWidth,
      yRatio: consecutiveY / displayedHeight,
      widthRatio: sliceWidth / displayedWidth,
      heightRatio: squareSize / displayedHeight,
      rotation: 27,
      clip: { xRatio: pageIndex * 0.25, widthRatio: 0.25 },
    },
    ]
  })
}

async function main() {
  requireSafeEnvironment()
  if (await portIsInUse()) {
    throw new Error(resetRequested
      ? `Refusing --reset while ${host}:${port} is listening. Stop the fixture server first.`
      : `Refusing to start: ${host}:${port} is already in use.`)
  }
  if (resetRequested) {
    await resetRuntimeDirectory()
    return
  }
  await mkdir(artifactsDirectory, { recursive: true })

  const repository = createRepository({ sqlitePath, storageDir: storageDirectory })
  const store = createFeishuStore(sqlitePath, repository)
  let server: ReturnType<ReturnType<typeof createApp>['listen']> | undefined
  try {
    repository.provisionPlatformUserProfile(admin.authUserId, { username: admin.username, displayName: admin.displayName })
    repository.provisionPlatformUserProfile(operator.authUserId, { username: operator.username, displayName: operator.displayName })
    const operatorPermissions = repository.getPermissionState(operator.authUserId)
    const operatorAuthOverride: SealActor = {
      ...operator,
      role: operatorPermissions.role,
      effectivePermissionKeys: operatorPermissions.effectivePermissions,
    }

    const folder = repository.listAssetFolders(admin).find((item) => item.name === 'PDF Geometry Demo')
      ?? repository.createAssetFolder({ name: 'PDF Geometry Demo' }, admin)
    const stamp = repository.listAssets(admin).find((item) => item.folderId === folder.id && item.name === 'Synthetic square stamp')
      ?? await repository.createAsset({
        buffer: await syntheticStampPng(),
        originalName: 'synthetic-square-stamp.png',
        mimeType: 'image/png',
        kind: 'stamp',
        name: 'Synthetic square stamp',
        folderId: folder.id,
      }, admin)

    store.upsertIdentityLink({
      connectionId: 'geometry-demo-feishu',
      feishuUserId: 'geometry-demo-user',
      feishuUserName: 'Synthetic Feishu User',
      authUserId: operator.authUserId,
    }, admin)

    const beforePdf = await syntheticPdf()
    const previewPdfRenderer = createRasterPreviewPdfRenderer()
    const layers = pageLayers(stamp.id)
    const seedBatch = async (instanceCode: string, title: string) => {
      // listCases includes the operator's archived records, so a finalized original remains untouched.
      const existing = repository.listCases({}, operator)
        .find((item) => item.feishuInstanceCode === instanceCode)
      const imported = await store.importApproval({
        connectionId: 'geometry-demo-feishu',
        approvalCode: 'geometry-demo-approval',
        instanceCode,
        applicantFeishuUserId: 'geometry-demo-user',
        companyName: 'PDF Geometry Demo',
        companyFolderId: folder.id,
        title,
        sealReason: 'Synthetic local geometry review only',
        allowedStampAssetIds: [stamp.assetId],
        attachments: [{ buffer: beforePdf, originalName: 'geometry-before.pdf', mimeType: 'application/pdf' }],
        pdfConverter: async (buffer) => buffer,
        previewPdfRenderer,
      })
      const record = imported.cases[0]
      // Only the initial import is seeded. Every later run preserves edits, empties and archived cases.
      return !existing && record.status !== 'archived' && record.layers.length === 0
        ? repository.setLayers(record.id, layers, operator)
        : record
    }

    const originalCase = await seedBatch('geometry-demo-instance-v1', 'PDF geometry acceptance fixture')
    const editableCase = await seedBatch('geometry-demo-editable-v1', 'PDF geometry editable example')
    const validated = repository.requireLayerAssetsForActor(editableCase.layers, operator)
    const sourcePdf = await readFile(editableCase.normalizedPdfPath)
    const afterPdf = await renderSealedPdf({ pdfBytes: sourcePdf, layers: validated.layers, assetVersions: validated.assetVersions, coordinateBox: 'media' })
    await writeFile(join(artifactsDirectory, 'geometry-before.pdf'), sourcePdf)
    await writeFile(join(artifactsDirectory, 'geometry-after.pdf'), afterPdf)

    const app = createApp(repository, {
      // attachActor returns this enriched shape in a real PassAuth session.
      authOverride: operatorAuthOverride,
      allowManualCases: false,
      pdfRenderer: renderSealedPdf,
      previewPdfRenderer,
    })
    server = app.listen(port, host)
    await new Promise<void>((resolveServer, rejectServer) => {
      server!.once('listening', resolveServer)
      server!.once('error', rejectServer)
    })

    const [bootstrap, cases] = await Promise.all([
      fetch(`http://${host}:${port}/api/bootstrap`),
      fetch(`http://${host}:${port}/api/cases`),
    ])
    if (!bootstrap.ok || !cases.ok) throw new Error(`Fixture API read check failed: bootstrap=${bootstrap.status}, cases=${cases.status}`)
    const casePayload = await cases.json() as { cases?: Array<{ feishuInstanceCode: string, layers: unknown[] }> }
    const loadedCases = casePayload.cases ?? []
    const originalLoaded = loadedCases.some((item) => item.feishuInstanceCode === originalCase.feishuInstanceCode)
    const editableLoaded = loadedCases.some((item) => item.feishuInstanceCode === editableCase.feishuInstanceCode && item.layers.length === layers.length)
    if (!originalLoaded || !editableLoaded) {
      throw new Error('Fixture API read check did not return both original and editable Feishu examples.')
    }

    console.log(`Seal PDF geometry fixture ready: http://${host}:${port}`)
    console.log(`Original Feishu batch: ${originalCase.feishuBatchId}; case: ${originalCase.id}`)
    console.log(`Editable Feishu inbox batch: ${editableCase.feishuBatchId}; case: ${editableCase.id}`)
    console.log(`Before PDF: ${join(artifactsDirectory, 'geometry-before.pdf')}`)
    console.log(`After PDF:  ${join(artifactsDirectory, 'geometry-after.pdf')}`)
    console.log(`Read check: GET /api/bootstrap and GET /api/cases succeeded.`)
    console.log(`Stop with Ctrl-C. Clean only this fixture with: NODE_ENV=development npx tsx server/scripts/pdfGeometryDemo.ts --reset`)

    await new Promise<void>((resolveStop) => {
      const shutdown = () => server!.close(() => resolveStop())
      process.once('SIGINT', shutdown)
      process.once('SIGTERM', shutdown)
    })
  } finally {
    if (server?.listening) {
      await new Promise<void>((resolveClosed) => server!.close(() => resolveClosed()))
    }
    store.close()
    repository.close()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
