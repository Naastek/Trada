import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectChoice } from './testChoice'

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

  it('uses stamp library actions for folders, stamp creation, and permanent deletion', async () => {
    const createdFolder = {
      id: 'folder-yatai',
      kind: 'stamp',
      name: '亚太公司',
      createdAt: '2026-06-18T00:02:00.000Z',
    }
    const createdStamp = {
      ...bootstrap.assets[0],
      id: 'asset-version-yatai',
      assetId: 'asset-yatai',
      folderId: createdFolder.id,
      name: '亚太合同章',
      imageHash: 'hash-yatai',
      createdAt: '2026-06-18T00:03:00.000Z',
    }
    const movedStamp = {
      ...bootstrap.assets[0],
      folderId: createdFolder.id,
    }
    const renamedFolder = {
      ...bootstrap.assetFolders[0],
      name: '恒伟实创',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path.endsWith('/api/asset-folders') && init?.method === 'POST') {
        return jsonResponse({ folder: createdFolder }, 201)
      }
      if (path.endsWith('/api/asset-folders/folder-wanhui') && init?.method === 'PATCH') {
        return jsonResponse({ folder: renamedFolder })
      }
      if (path.endsWith('/api/assets') && init?.method === 'POST') {
        return jsonResponse({ asset: createdStamp }, 201)
      }
      if (path.endsWith('/api/assets/asset-version-stamp') && init?.method === 'PATCH') {
        return jsonResponse({ asset: movedStamp })
      }
      if (path.endsWith('/api/assets/asset-version-stamp') && init?.method === 'DELETE') {
        return jsonResponse({ deletedAssetId: 'asset-stamp', deletedVersionIds: ['asset-version-stamp'] })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))

    const assetsView = document.querySelector('.assets-view')
    expect(assetsView?.firstElementChild).toHaveClass('asset-folder-panel')
    expect(screen.getByRole('heading', { name: '印章文件夹' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '印章清单' })).toBeInTheDocument()
    expect(await screen.findByText('文件夹：万汇公司')).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '新增印章' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '新增文件夹' })).toBeInTheDocument()
    expect(screen.queryByText('编辑/移动')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建用印' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '上传素材' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '编辑文件夹 万汇公司' }))
    fireEvent.change(await screen.findByLabelText('文件夹名称'), { target: { value: '恒伟实创' } })
    fireEvent.click(screen.getByRole('button', { name: '保存名称' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/asset-folders/folder-wanhui',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: '恒伟实创' }) }),
      ),
    )
    expect(await screen.findByText('文件夹：恒伟实创')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '新增文件夹' }))
    fireEvent.change(await screen.findByLabelText('文件夹名称'), { target: { value: '亚太公司' } })
    fireEvent.click(screen.getByRole('button', { name: '创建文件夹' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/asset-folders',
        expect.objectContaining({ method: 'POST', body: JSON.stringify({ name: '亚太公司' }) }),
      ),
    )
    expect(await screen.findByText('亚太公司')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '新增印章' }))
    fireEvent.change(await screen.findByLabelText('印章名称'), { target: { value: '亚太合同章' } })
    selectChoice(screen.getByLabelText('所属文件夹'), 'folder-yatai')
    fireEvent.drop(screen.getByRole('button', { name: '印章图片上传区' }), {
      dataTransfer: { files: [new File(['stamp'], 'stamp.png', { type: 'image/png' })] },
    })
    fireEvent.click(screen.getByRole('button', { name: '保存印章' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/assets',
        expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
      ),
    )
    expect(await screen.findByText('亚太合同章')).toBeInTheDocument()

    const folderPanel = document.querySelector('.asset-folder-panel') as HTMLElement
    const renamedFolderButton = within(folderPanel).getByText('恒伟实创').closest('button')
    expect(renamedFolderButton).not.toBeNull()
    fireEvent.click(renamedFolderButton as HTMLButtonElement)
    fireEvent.click(screen.getByRole('button', { name: '编辑 合同专用章' }))
    expect(screen.queryByLabelText('替换 合同专用章 图片')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除 合同专用章' })).not.toBeInTheDocument()
    selectChoice(await screen.findByLabelText('移动 合同专用章 到文件夹'), 'folder-yatai')
    fireEvent.click(screen.getByRole('button', { name: '保存' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/assets/asset-version-stamp',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({ folderId: 'folder-yatai', name: '合同专用章' }),
        }),
      ),
    )
    expect(await screen.findByText('合同专用章')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '删除 合同专用章' }))
    const deleteDialog = await screen.findByRole('dialog', { name: '彻底删除印章' })
    expect(confirmSpy).not.toHaveBeenCalled()
    fireEvent.click(within(deleteDialog).getByRole('button', { name: '删除印章' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/assets/asset-version-stamp',
        expect.objectContaining({ method: 'DELETE' }),
      ),
    )
    expect(screen.queryByText('合同专用章')).not.toBeInTheDocument()
  })

  it('lets admins rename and paste a replacement for stamp assets', async () => {
    const renamedAsset = {
      ...bootstrap.assets[0],
      name: '合同章 A',
    }
    const replacementAsset = {
      ...renamedAsset,
      id: 'asset-version-stamp-replacement',
      imageHash: 'hash-stamp-replacement',
      createdAt: '2026-06-18T00:01:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path.endsWith('/api/assets/asset-version-stamp') && init?.method === 'PATCH') {
        return jsonResponse({ asset: renamedAsset })
      }
      if (path.endsWith('/api/assets/asset-version-stamp/replacement') && init?.method === 'POST') {
        return jsonResponse({ asset: replacementAsset })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(window, 'confirm').mockReturnValue(true)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑 合同专用章' }))
    fireEvent.change(screen.getByLabelText('编辑 合同专用章 名称'), { target: { value: '合同章 A' } })
    fireEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/assets/asset-version-stamp',
        expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ folderId: 'folder-wanhui', name: '合同章 A' }) }),
      ),
    )
    expect(await screen.findByText('合同章 A')).toBeInTheDocument()

    fireEvent.click(screen.getByLabelText('合同章 A 素材卡片'))
    fireEvent.paste(screen.getByLabelText('合同章 A 素材卡片'), {
      clipboardData: {
        items: [
          {
            getAsFile: () => new File(['replacement'], 'replacement.png', { type: 'image/png' }),
            kind: 'file',
            type: 'image/png',
          },
        ],
      },
    })

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/assets/asset-version-stamp/replacement',
        expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
      ),
    )
    expect(within(screen.getByLabelText('合同章 A 素材卡片')).getByRole('img', { name: '合同章 A' })).toHaveAttribute('src', expect.stringContaining('asset-version-stamp'))
  })

  it('lets admins crop a stamp image and set its default rotation', async () => {
    const croppedAsset = {
      ...bootstrap.assets[0],
      id: 'asset-version-stamp-cropped',
      canRestoreCrop: true,
      defaultRotation: 90,
      imageHash: 'hash-stamp-cropped',
      widthPx: 180,
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse(bootstrap)
      if (path.endsWith('/api/assets/asset-version-stamp/image-settings') && init?.method === 'POST') {
        return jsonResponse({ asset: croppedAsset })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))
    fireEvent.click(await screen.findByRole('button', { name: '裁剪并设置 合同专用章 默认角度' }))

    const dialog = await screen.findByRole('dialog', { name: '管理图片，合同专用章' })
    expect(within(dialog).queryAllByRole('slider')).toHaveLength(0)
    expect(within(dialog).getByRole('button', { name: '恢复上次裁剪' })).toBeDisabled()
    expect(within(dialog).getByText('尚无已保存的裁剪可恢复')).toBeInTheDocument()
    const preview = within(dialog).getByLabelText('裁剪图片区域')
    vi.spyOn(preview, 'getBoundingClientRect').mockReturnValue({
      bottom: 200,
      height: 200,
      left: 0,
      right: 400,
      toJSON: () => ({}),
      top: 0,
      width: 400,
      x: 0,
      y: 0,
    })
    const topLeftHandle = within(dialog).getByLabelText('左上裁剪手柄')
    const bottomRightHandle = within(dialog).getByLabelText('右下裁剪手柄')
    const selection = within(dialog).getByLabelText('裁剪保留区域')

    fireEvent.pointerDown(topLeftHandle, { pointerId: 1 })
    fireEvent.pointerMove(preview, { clientX: 300, clientY: 100, pointerId: 99 })
    fireEvent.pointerUp(preview, { pointerId: 99 })
    expect(selection).toHaveStyle({ height: '100%', left: '0%', top: '0%', width: '100%' })
    fireEvent.pointerMove(preview, { clientX: 100, clientY: 0, pointerId: 1 })
    fireEvent.pointerUp(preview, { pointerId: 1 })
    fireEvent.pointerDown(bottomRightHandle, { pointerId: 2 })
    fireEvent.pointerMove(preview, { clientX: 380, clientY: 200, pointerId: 2 })
    fireEvent.pointerUp(preview, { pointerId: 2 })
    expect(selection).toHaveStyle({ height: '100%', left: '25%', top: '0%', width: '70%' })
    expect(within(dialog).getByText('保留区域 70% × 100%')).toBeInTheDocument()

    fireEvent.click(within(dialog).getByRole('button', { name: '重置选框' }))
    expect(selection).toHaveStyle({ height: '100%', left: '0%', top: '0%', width: '100%' })
    expect(within(dialog).getByText('保留区域 100% × 100%')).toBeInTheDocument()

    fireEvent.pointerDown(topLeftHandle, { pointerId: 3 })
    fireEvent.pointerMove(preview, { clientX: 100, clientY: 0, pointerId: 3 })
    fireEvent.pointerUp(preview, { pointerId: 3 })
    fireEvent.pointerDown(bottomRightHandle, { pointerId: 4 })
    fireEvent.pointerMove(preview, { clientX: 380, clientY: 200, pointerId: 4 })
    fireEvent.pointerUp(preview, { pointerId: 4 })
    fireEvent.change(within(dialog).getByLabelText('用印时默认旋转角度'), { target: { value: '90' } })
    fireEvent.click(within(dialog).getByRole('button', { name: '保存图片设置' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/assets/asset-version-stamp/image-settings',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          crop: { xRatio: 0.25, yRatio: 0, widthRatio: 0.7, heightRatio: 1 },
          defaultRotation: 90,
        }),
      }),
    ))
    expect(await screen.findByText('默认角度 90°')).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '管理图片，合同专用章' })).not.toBeInTheDocument()

    await openDraft()
    expect(await screen.findByLabelText('图层旋转角度')).toHaveTextContent('0')
    fireEvent.click(screen.getByRole('button', { name: '普通盖章' }))
    expect(screen.getByLabelText('图层旋转角度')).toHaveTextContent('0,90')
  })

  it('restores the image version from before the most recent saved crop', async () => {
    const croppedAsset = {
      ...bootstrap.assets[0],
      id: 'asset-version-stamp-cropped',
      canRestoreCrop: true,
      imageHash: 'hash-stamp-cropped',
      widthPx: 160,
    }
    const restoredAsset = {
      ...croppedAsset,
      id: 'asset-version-stamp-restored',
      canRestoreCrop: false,
      imageHash: 'hash-stamp-restored',
      widthPx: 240,
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, assets: [croppedAsset, ...bootstrap.assets.slice(1)] })
      }
      if (path.endsWith('/api/assets/asset-version-stamp-cropped/image-settings/restore-crop') && init?.method === 'POST') {
        return jsonResponse({ asset: restoredAsset })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))
    fireEvent.click(await screen.findByRole('button', { name: '裁剪并设置 合同专用章 默认角度' }))
    const dialog = await screen.findByRole('dialog', { name: '管理图片，合同专用章' })
    fireEvent.click(within(dialog).getByRole('button', { name: '恢复上次裁剪' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/assets/asset-version-stamp-cropped/image-settings/restore-crop',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(screen.queryByRole('dialog', { name: '管理图片，合同专用章' })).not.toBeInTheDocument()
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
    expect(within(navigation).getByRole('button', { name: '操作日志' })).toBeEnabled()
    expect(within(navigation).getByRole('button', { name: '印章库' })).toBeDisabled()
    expect(within(navigation).queryByRole('button', { name: '飞书集成' })).not.toBeInTheDocument()
    fireEvent.click(within(navigation).getByRole('button', { name: '印章库' }))
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()
  })

  it('lets Seal admins manage public stamps without requiring platform admin status', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        jsonResponse({
          ...bootstrap,
          currentUser: {
            ...bootstrap.currentUser,
            isPlatformAdmin: false,
            role: 'admin',
            effectivePermissionKeys: ['page.workbench', 'page.assets', 'asset.read', 'asset.stamp.manage', 'asset.folder.manage'],
          } as BootstrapPayload['currentUser'] & { role: string; effectivePermissionKeys: string[] },
        }),
      ),
    )
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))

    expect(screen.getByRole('button', { name: '新增印章' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '新增文件夹' })).toBeEnabled()
    expect(await screen.findByRole('button', { name: '编辑 合同专用章' })).toBeInTheDocument()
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
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.queryByText('暂无可进入的页面')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '操作日志' })).toBeEnabled()
    expect(screen.getByRole('button', { name: '印章库' })).toBeDisabled()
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

    fireEvent.click(await screen.findByRole('button', { name: '操作日志' }))

    expect(await screen.findByText('无下载权限')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '下载 PDF' })).not.toBeInTheDocument()
  })


})
