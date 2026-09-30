import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectChoice } from './testChoice'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: (props: {
    layers: Array<{
      assetName?: string
      assetVersionId?: string
      id: string
      pageIndex: number
      placement?: string
    }>
    onPageSizesChange: (pageSizes: Array<{ widthMm: number; heightMm: number }>) => void
    pdfUrl: string
    selectedLayer?: { assetName?: string; assetVersionId?: string; id: string } | null
  }) => (
    <div aria-label="PDF 用印预览">
      {props.pdfUrl ? (
        <button
          type="button"
          onClick={() => props.onPageSizesChange([
            { widthMm: 210, heightMm: 297 },
            { widthMm: 210, heightMm: 297 },
          ])}
        >
          报告两页预览
        </button>
      ) : null}
      <div aria-label="PDF 图层明细">
        {props.layers.map((layer) => (
          <span key={layer.id}>
            {layer.placement}:{layer.pageIndex + 1}:{layer.assetVersionId}:{layer.assetName}
          </span>
        ))}
      </div>
      {props.selectedLayer ? <span aria-label="选中图层素材">{props.selectedLayer.assetName}</span> : null}
    </div>
  ),
}))

import App from './App'
import type { BootstrapPayload } from './api/client'

const bootstrap: BootstrapPayload = {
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
      'case.finalize',
      'asset.read',
      'asset.stamp.manage',
      'asset.folder.manage',
      'asset.signature.manage',
    ],
  },
  assetFolders: [],
  assets: [
    {
      id: 'asset-version-stamp',
      assetId: 'asset-stamp',
      kind: 'stamp',
      name: '合同专用章',
      folderId: '',
      ownerAuthUserId: '',
      imageHash: 'hash-stamp',
      widthPx: 240,
    heightPx: 240,
    defaultRotation: 0,
      enabled: true,
      createdAt: '2026-06-18T00:00:00.000Z',
    },
    {
      id: 'asset-version-alt-stamp',
      assetId: 'asset-alt-stamp',
      kind: 'stamp',
      name: '发货专用章',
      folderId: '',
      ownerAuthUserId: '',
      imageHash: 'hash-alt-stamp',
      widthPx: 240,
    heightPx: 240,
    defaultRotation: 0,
      enabled: true,
      createdAt: '2026-06-19T00:00:00.000Z',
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
      approvalProofFileName: '',
      sourceFileName: 'contract.pdf',
      summaryJson: { workingPaperVersion: 'Trada Seal A4 working paper v1' },
      archivedPdfPath: '',
      pageCount: 2,
      layers: [],
      oaExternalRef: '',
      createdAt: '2026-06-18T00:00:00.000Z',
      updatedAt: '2026-06-18T00:00:00.000Z',
      archivedAt: '',
    },
  ],
}

function jsonResponse(body: unknown) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
  })
}

async function openDraft() {
  fireEvent.click(await screen.findByRole('button', { name: '草稿箱' }))
  fireEvent.click(await screen.findByRole('button', { name: '继续编辑 客户年度采购协议' }))
  await screen.findByRole('heading', { name: '工作台' })
}

describe('Seal consecutive seal asset selection', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('replaces every slice in the selected consecutive seal group when the stamp asset changes', async () => {
    render(<App />)

    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '报告两页预览' }))
    fireEvent.click(screen.getByRole('button', { name: '骑缝章' }))

    const layerDetails = screen.getByLabelText('PDF 图层明细')
    await waitFor(() => expect(within(layerDetails).getAllByText(/consecutive:/)).toHaveLength(2))
    expect(layerDetails).toHaveTextContent('asset-version-stamp')
    expect(layerDetails).toHaveTextContent('合同专用章')

    selectChoice(screen.getByLabelText('选择素材'), 'asset-version-alt-stamp')

    await waitFor(() => expect(screen.getByLabelText('选中图层素材')).toHaveTextContent('发货专用章'))
    expect(within(layerDetails).getAllByText(/asset-version-alt-stamp/)).toHaveLength(2)
    expect(within(layerDetails).getAllByText(/发货专用章/)).toHaveLength(2)
    expect(layerDetails).not.toHaveTextContent('合同专用章')
  })
})
