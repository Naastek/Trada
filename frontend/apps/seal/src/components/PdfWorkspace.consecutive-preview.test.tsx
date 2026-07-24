import { render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { PdfWorkspace } from './PdfWorkspace'
import type { SealAssetVersion, SealLayer } from '../../shared/types'

vi.mock('pdfjs-dist/build/pdf.worker.mjs?url', () => ({ default: '/pdf.worker.mjs' }))

const pdfMocks = vi.hoisted(() => ({
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: async () => ({
        getViewport: pdfMocks.getViewport,
        render: () => ({
          promise: Promise.resolve(),
        }),
      }),
    }),
  })),
  getViewport: vi.fn(({ scale }: { scale: number }) => ({
    height: 841.89 * scale,
    width: 595.28 * scale,
  })),
}))

vi.mock('pdfjs-dist', () => ({
  GlobalWorkerOptions: {},
  getDocument: pdfMocks.getDocument,
}))

const assets: SealAssetVersion[] = [
  {
    id: 'asset-version-stamp',
    assetId: 'asset-stamp',
    kind: 'stamp',
    name: '合同专用章',
    folderId: '',
    ownerAuthUserId: '',
    imageHash: 'hash',
    widthPx: 240,
    heightPx: 240,
    defaultRotation: 0,
    enabled: true,
    createdAt: '2026-06-18T00:00:00.000Z',
  },
]

const consecutiveLayers: SealLayer[] = [
  {
    id: 'layer-consecutive-1',
    type: 'stamp',
    placement: 'consecutive',
    groupId: 'group-consecutive',
    pageIndex: 0,
    assetId: 'asset-stamp',
    assetVersionId: 'asset-version-stamp',
    assetName: '合同专用章',
    xRatio: 1 - (40 / 210) / 2,
    yRatio: 0.38,
    widthRatio: (40 / 210) / 2,
    heightRatio: 40 / 297,
    rotation: 18,
    clip: { xRatio: 0, widthRatio: 0.5 },
  },
  {
    id: 'layer-consecutive-2',
    type: 'stamp',
    placement: 'consecutive',
    groupId: 'group-consecutive',
    pageIndex: 1,
    assetId: 'asset-stamp',
    assetVersionId: 'asset-version-stamp',
    assetName: '合同专用章',
    xRatio: 1 - (40 / 210) / 2,
    yRatio: 0.38,
    widthRatio: (40 / 210) / 2,
    heightRatio: 40 / 297,
    rotation: 18,
    clip: { xRatio: 0.5, widthRatio: 0.5 },
  },
]

describe('PdfWorkspace consecutive seal preview reference frame', () => {
  beforeEach(() => {
    pdfMocks.getDocument.mockClear()
    pdfMocks.getViewport.mockClear()
    Object.defineProperty(HTMLCanvasElement.prototype, 'getContext', {
      configurable: true,
      value: vi.fn(() => ({ drawImage: vi.fn() })),
    })
    Object.defineProperty(HTMLCanvasElement.prototype, 'toDataURL', {
      configurable: true,
      value: vi.fn(() => 'data:image/png;base64,thumb'),
    })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.classList?.contains('pdf-page-scroll') ? 640 : 0
      },
    })
  })

  it('shows the complete seal inside a 40mm reference frame', async () => {
    render(
      <PdfWorkspace
        assets={assets}
        layers={consecutiveLayers}
        pdfUrl="/trada/seal/api/cases/case-1/pdf"
        selectedLayer={consecutiveLayers[0]}
        selectedLayerId={consecutiveLayers[0].id}
        selectedLayerWidth={40}
        onChangeLayer={vi.fn()}
        onDropTool={vi.fn()}
        onPageSizesChange={vi.fn()}
        onSelectLayer={vi.fn()}
      />,
    )

    const preview = await screen.findByRole('region', { name: '骑缝章效果预览' })
    const referenceFrame = within(preview).getByLabelText('骑缝章40mm参考框')
    const sealImage = referenceFrame.querySelector('img')

    expect(referenceFrame).toHaveTextContent('40mm')
    expect(within(referenceFrame).getByLabelText('骑缝章完整印面')).toBeInTheDocument()
    expect(sealImage).not.toBeNull()
    expect(sealImage as HTMLImageElement).toHaveStyle({ transform: 'rotate(18deg)' })
  })
})
