import { render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: () => <div aria-label="PDF 用印预览" />,
}))

import App from './App'
import type { BootstrapPayload } from './api/client'

const bootstrap: BootstrapPayload = {
  currentUser: {
    authUserId: 'auth-user-1',
    username: 'junyu',
    displayName: 'Junyu',
    isPlatformAdmin: true,
  },
  assets: [
    {
      id: 'asset-version-stamp',
      assetId: 'asset-stamp',
      kind: 'stamp',
      name: '合同专用章',
      ownerAuthUserId: '',
      imageHash: 'hash-stamp',
      widthPx: 240,
      heightPx: 240,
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
      approvalProofFileName: '',
      sourceFileName: '',
      archivedPdfPath: '',
      pageCount: 0,
      layers: [],
      oaExternalRef: '',
      createdAt: '2026-06-18T00:00:00.000Z',
      updatedAt: '2026-06-18T00:00:00.000Z',
      archivedAt: '',
    },
  ],
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    headers: { 'content-type': 'application/json' },
    status,
  })
}

describe('Seal workspace', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('uses a two-column workspace with records and tools together on the left', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '客户年度采购协议' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /正式提交并归档/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用印记录' })).toBeInTheDocument()

    const sidePanel = screen.getByRole('complementary', { name: '用印记录与工具' })
    expect(within(sidePanel).getByRole('heading', { name: '用印记录' })).toBeInTheDocument()
    expect(within(sidePanel).getByRole('heading', { name: '用印工具' })).toBeInTheDocument()
    expect(within(sidePanel).getByRole('button', { name: /显示 40mm 参考框/ })).toBeInTheDocument()
    expect(screen.queryByLabelText('OA 流程号')).not.toBeInTheDocument()
  })

  it('supports paste upload for OA approval screenshots and keeps click upload', async () => {
    render(<App />)

    await screen.findByRole('heading', { name: '客户年度采购协议' })
    const proofDropzone = screen.getByLabelText('OA 审批截图粘贴或上传')

    expect(proofDropzone).toHaveTextContent('截图内容应包含整个审批流程以及上传附件文档的截图')
    expect(within(proofDropzone).getByLabelText('选择 OA 审批截图')).toBeInTheDocument()
  })
})
