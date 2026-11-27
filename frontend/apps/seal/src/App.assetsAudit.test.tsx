import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('./components/PdfWorkspace', () => ({
  PdfWorkspace: (props: {
    layers: Array<{ id: string; pageIndex: number; rotation: number }>
    onActivePageChange?: (pageIndex: number) => void
    onPageSizesChange: (pageSizes: Array<{ widthMm: number; heightMm: number }>) => void
    onSelectLayer: (id: string) => void
    pdfUrl: string
    selectedLayer?: { id: string } | null
    selectedLayerWidth?: number
  }) => {
    const { pdfUrl, onPageSizesChange } = props
    useEffect(() => {
      let cancelled = false
      if (pdfUrl) void Promise.resolve().then(() => {
        if (!cancelled) onPageSizesChange([{ widthMm: 210, heightMm: 297 }, { widthMm: 210, heightMm: 297 }])
      })
      return () => { cancelled = true }
    }, [pdfUrl, onPageSizesChange])
    return props.pdfUrl || props.layers.length > 0 ? (
    <div aria-label="PDF 用印预览">
      <span aria-label="图层数量">{props.layers.length}</span>
      <span aria-label="图层旋转角度">{props.layers.map((layer) => layer.rotation).join(',')}</span>
      <span aria-label="图层页码">{props.layers.map((layer) => layer.pageIndex + 1).join(',')}</span>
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
      {props.pdfUrl ? <button type="button" onClick={() => props.onActivePageChange?.(1)}>预览第 2 页</button> : null}
      {props.layers[0] ? <button type="button" onClick={() => props.onSelectLayer(props.layers[0].id)}>选择第一个图层</button> : null}
      {props.selectedLayer ? (
        <div aria-label="PDF 图层调整">
          尺寸和旋转
          <span aria-label="选中图层宽度">{Math.round(props.selectedLayerWidth ?? 0)}mm</span>
        </div>
      ) : null}
    </div>
  ) : (
    <div aria-label="PDF 用印预览">
      <strong>上传合同后开始预览</strong>
    </div>
  )},
}))

vi.mock('@trada/ui/authScreens', async () => {
  const actual = await vi.importActual<typeof import('@trada/ui/authScreens')>('@trada/ui/authScreens')
  const topology = await vi.importActual<typeof import('@trada/shared/runtimeTopology')>('@trada/shared/runtimeTopology')

  return {
    ...actual,
    PassAuthRedirectScreen: ({ eyebrow, module }: { eyebrow: string; module: 'formdesk' | 'stoka' | 'seal' }) => (
      <main className="login-shell">
        <section className="login-panel" aria-labelledby="passauth-login-title">
          <div>
            <p className="eyebrow">{eyebrow}</p>
            <h1 id="passauth-login-title">PassAuth 登录</h1>
          </div>
          <p className="summary-copy">正在打开统一账号入口。</p>
          <a href={`${topology.TRADA_LOGIN_PATH}?next=${topology.TRADA_DEPLOY_BASE_PATHS[module]}`}>使用 PassAuth 登录</a>
        </section>
      </main>
    ),
  }
})

import App from './App'
import type { BootstrapPayload } from './api/client'
import { createBootstrap, createToastEventCleanupBucket, jsonResponse, openDraft } from '../tests/fixtures/appTestFixtures'

let bootstrap: BootstrapPayload
let toastEventCleanups: Array<() => void>

describe('Seal workspace', () => {
  beforeEach(() => {
    bootstrap = createBootstrap()
    toastEventCleanups = createToastEventCleanupBucket()
    window.history.replaceState(null, '', '/trada/seal/')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    toastEventCleanups.splice(0).forEach((cleanup) => cleanup())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('clears OA proof and contract uploads from the current case', async () => {
    const caseWithUploads = {
      ...bootstrap.cases[0],
      sourceFileName: 'contract.pdf',
      pageCount: 1,
    }
    const withoutSource = {
      ...caseWithUploads,
      sourceFileName: '',
      pageCount: 0,
      layers: [],
      updatedAt: '2026-06-18T01:00:00.000Z',
    }
    const withoutProof = {
      ...withoutSource,
      approvalProofFileName: '',
      updatedAt: '2026-06-18T02:00:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [caseWithUploads] })
      }
      if (path.endsWith('/api/cases/case-1/source-file') && init?.method === 'DELETE') {
        return jsonResponse({ case: withoutSource })
      }
      if (path.endsWith('/api/cases/case-1/approval-proof') && init?.method === 'DELETE') {
        return jsonResponse({ case: withoutProof })
      }
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') {
        return jsonResponse({ case: withoutProof })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await openDraft()
    const contractUpload = screen.getByRole('button', { name: '合同文件上传区' })
    expect(contractUpload).toHaveAttribute('title', 'contract.pdf')
    expect(contractUpload.parentElement?.querySelector('input[type="file"]')).toHaveAttribute(
      'accept',
      expect.stringContaining('.png,.jpg,.jpeg'),
    )
    fireEvent.click(screen.getByRole('button', { name: '删除当前合同' }))

    await waitFor(() => expect(screen.getByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件'))
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases/case-1/source-file'))).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '删除 OA 审批截图' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'OA 审批截图上传区' })).toHaveAttribute('title', '尚未选择图片'))
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases/case-1/approval-proof'))).toBe(false)

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存并离开' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-1/source-file',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/approval-proof',
      expect.objectContaining({ method: 'DELETE' }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/layers',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ layers: [], expectedLayersRevision: 0 }) }),
    )
  })

  it('mounts the unified Folio signing assets workspace from the sidebar Folio group', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap') && !path.includes('/folio/')) {
        return jsonResponse(bootstrap)
      }
      if (path.includes('/trada/folio/api/signing-assets')) {
        return jsonResponse({
          actor: {
            authUserId: 'user-admin',
            displayName: '管理员',
            isPlatformAdmin: true,
            canEditStamps: true,
            readonlyPreview: false,
          },
          folders: [{ id: 'folder-wanhui', kind: 'stamp', name: '万汇公司', entityId: '', createdAt: '2026-06-18T00:00:00.000Z', updatedAt: '2026-06-18T00:00:00.000Z' }],
          owners: [],
          assets: [
            {
              id: 'asset-version-stamp',
              assetId: 'asset-stamp',
              kind: 'stamp',
              name: '合同专用章',
              folderId: 'folder-wanhui',
              entityId: '',
              ownerAuthUserId: '',
              imageHash: 'hash-stamp',
              imageSizeBytes: 512,
              widthPx: 240,
              heightPx: 240,
              defaultRotation: 0,
              documentSides: ['pickup', 'delivery'],
              defaultLayers: null,
              isDefault: false,
              enabled: true,
              canRestoreCrop: false,
              sourceApp: 'seal',
              createdAt: '2026-06-18T00:00:00.000Z',
              updatedAt: '2026-06-18T00:00:00.000Z',
            },
          ],
        })
      }
      if (path.includes('/trada/folio/api/bootstrap')) {
        return jsonResponse({ records: [] })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章与签名' }))

    expect(await screen.findByText('合同专用章')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '印章与签名' })).toBeInTheDocument()
    expect(screen.getAllByText('万汇公司').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '新增印章' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '新增文件夹' })).toBeEnabled()
  })

  it('lets operators open their operation log while keeping admin pages disabled', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            isPlatformAdmin: false,
            role: 'operator',
            effectivePermissionKeys: ['page.workbench', 'page.archive', 'page.assets', 'asset.read'],
          } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
        }),
      ),
    )
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    const navigation = screen.getByRole('navigation', { name: 'Seal 导航' })
    expect(within(navigation).getByRole('button', { name: '用印归档' })).toBeEnabled()
    expect(within(navigation).getByRole('button', { name: '印章与签名' })).toBeDisabled()
    expect(within(navigation).queryByRole('button', { name: '飞书集成' })).not.toBeInTheDocument()
    fireEvent.click(within(navigation).getByRole('button', { name: '印章与签名' }))
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()
  })

  it('lets Seal admins open the unified signing assets workspace without requiring platform admin status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input)
        if (path.includes('/trada/folio/api/signing-assets')) {
          return jsonResponse({
            actor: {
              authUserId: 'user-seal-admin',
              displayName: 'Seal 管理员',
              isPlatformAdmin: false,
              canEditStamps: true,
              readonlyPreview: false,
            },
            folders: [],
            owners: [],
            assets: [
              {
                id: 'asset-version-stamp',
                assetId: 'asset-stamp',
                kind: 'stamp',
                name: '合同专用章',
                folderId: '',
                entityId: '',
                ownerAuthUserId: '',
                imageHash: 'hash-stamp',
                imageSizeBytes: 512,
                widthPx: 240,
                heightPx: 240,
                defaultRotation: 0,
                documentSides: ['pickup', 'delivery'],
                defaultLayers: null,
                isDefault: false,
                enabled: true,
                canRestoreCrop: false,
                sourceApp: 'seal',
                createdAt: '2026-06-18T00:00:00.000Z',
                updatedAt: '2026-06-18T00:00:00.000Z',
              },
            ],
          })
        }
        if (path.includes('/trada/folio/api/bootstrap')) {
          return jsonResponse({ records: [] })
        }
        return jsonResponse({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            isPlatformAdmin: false,
            role: 'admin',
            effectivePermissionKeys: ['page.workbench', 'page.assets', 'asset.read', 'asset.stamp.manage', 'asset.folder.manage'],
          } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
        })
      }),
    )
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章与签名' }))

    expect(await screen.findByText('合同专用章')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '印章与签名' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增印章' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '新增文件夹' })).toBeEnabled()
  })

  it('keeps the operation log available when it is the operator only accessible page', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            isPlatformAdmin: false,
            role: 'operator',
            effectivePermissionKeys: ['page.archive', 'case.read', 'case.search', 'case.download_pdf'],
          } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
        }),
      ),
    )
    render(<App />)

    await screen.findByRole('navigation', { name: 'Seal 导航' })
    expect(await screen.findByRole('heading', { name: '用印归档' })).toBeInTheDocument()
    expect(screen.queryByText('暂无可进入的页面')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用印归档' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '印章与签名' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '飞书集成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '工作台' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建用印' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
  })

  it('does not offer archived PDF downloads when the permission is denied', async () => {
    const archivedCase = {
      ...bootstrap.cases[0],
      id: 'case-archived-no-download',
      status: 'archived' as const,
      archivedAt: '2026-06-18T03:00:00.000Z',
    }
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          ...bootstrap,
          cases: [archivedCase],
          currentUser: {
            ...bootstrap.currentUser,
            isPlatformAdmin: false,
            role: 'operator',
            effectivePermissionKeys: ['page.archive', 'case.read', 'case.search'],
          } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
        }),
      ),
    )
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '用印归档' }))

    expect(await screen.findByText('无下载权限')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载 PDF' })).not.toBeInTheDocument()
  })


})
