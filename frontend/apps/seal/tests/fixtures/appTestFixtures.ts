import { fireEvent, screen, waitFor } from '@testing-library/react'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect } from 'vitest'
import { readSealAppStyles } from './readAppStyles'
import type { BootstrapPayload } from '../../src/api/client'

export const appSource = [
  readFileSync(resolve(__dirname, '../../src/App.tsx'), 'utf8'),
  ...['workspaces', 'views'].flatMap((dir) => readdirSync(resolve(__dirname, '../../src', dir))
    .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
    .map((file) => readFileSync(resolve(__dirname, '../../src', dir, file), 'utf8'))),
].join('\n')
export const appStyles = readSealAppStyles()
export const pdfWorkspaceSource = readFileSync(resolve(__dirname, '../../src/components/PdfWorkspace.tsx'), 'utf8')
export const viteConfigSource = readFileSync(resolve(__dirname, '../../vite.config.ts'), 'utf8')

export function createBootstrap(): BootstrapPayload {
  return {
  currentUser: {
    authUserId: 'auth-user-1',
    username: 'junyu',
    displayName: 'Junyu',
    isPlatformAdmin: true,
    role: 'admin',
    effectivePermissionKeys: [
      'page.workbench',
      'page.drafts',
      'page.archive',
      'page.assets',
      'case.create',
      'case.layers.manage',
      'case.finalize',
      'case.download_pdf',
      'asset.read',
      'asset.stamp.manage',
      'asset.folder.manage',
      'asset.signature.manage',
    ],
  },
  assetFolders: [
    {
      id: 'folder-wanhui',
      kind: 'stamp',
      name: '万汇公司',
      createdAt: '2026-06-18T00:00:00.000Z',
    },
  ],
  assets: [
    {
      id: 'asset-version-stamp',
      assetId: 'asset-stamp',
      kind: 'stamp',
      name: '合同专用章',
      folderId: 'folder-wanhui',
      ownerAuthUserId: '',
      imageHash: 'hash-stamp',
      widthPx: 240,
      heightPx: 240,
      defaultRotation: 0,
      enabled: true,
      createdAt: '2026-06-18T00:00:00.000Z',
    },
    {
      id: 'asset-version-signature',
      assetId: 'asset-signature',
      kind: 'signature',
      name: '测试签名',
      folderId: '',
      ownerAuthUserId: 'auth-user-1',
      imageHash: 'hash-signature',
      widthPx: 260,
      heightPx: 120,
      defaultRotation: 0,
      enabled: true,
      createdAt: '2026-06-18T00:00:00.000Z',
    },
  ],
  cases: [
    {
      id: 'case-1',
      title: '客户年度采购协议',
      sealReason: '客户年度采购协议',
      status: 'draft',
      operatorAuthUserId: 'auth-user-1',
      operatorUsername: 'junyu',
      operatorDisplayName: 'Junyu',
      approvalProofFileName: 'SV18.png',
      sourceFileName: '',
      archivedPdfPath: '',
      pageCount: 0,
      layers: [
        {
          id: 'layer-stamp',
          type: 'stamp',
          placement: 'normal',
          pageIndex: 0,
          assetId: 'asset-stamp',
          assetVersionId: 'asset-version-stamp',
          assetName: '合同专用章',
          xRatio: 0.72,
          yRatio: 0.72,
          widthRatio: 0.2,
          heightRatio: 0.14,
          rotation: 0,
        },
      ],
      oaExternalRef: '',
      createdAt: '2026-06-18T00:00:00.000Z',
      updatedAt: '2026-06-18T00:00:00.000Z',
      archivedAt: '',
    },
  ],
}
}

export function jsonResponse(body: unknown, status = 200) {
  // Most existing fixtures describe current prepared working documents. A
  // legacy-paper test explicitly sets workingPaperVersion to another value.
  const fixtureBody = JSON.parse(JSON.stringify(body), (_key, value) => {
    if (value && typeof value === 'object' && 'sourceFileName' in value && value.sourceFileName
      && !value.summaryJson?.workingPaperVersion) {
      return { ...value, summaryJson: { ...value.summaryJson, workingPaperVersion: 'Trada Seal A4 working paper v1' } }
    }
    return value
  })
  return new Response(JSON.stringify(fixtureBody), {
    headers: { 'content-type': 'application/json' },
    status,
  })
}

export async function openDraft(title = '客户年度采购协议') {
  fireEvent.click(await screen.findByRole('button', { name: '草稿箱' }))
  fireEvent.click(await screen.findByRole('button', { name: `继续编辑 ${title}` }))
  await screen.findByRole('heading', { name: '工作台' })
  await waitFor(() => expect((screen.getByLabelText('用印标题与事由') as HTMLTextAreaElement).value).toContain(title))
}

export function createToastEventCleanupBucket(): Array<() => void> {
  return []
}
