import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

  it('puts PDF preview on the left and operation details on the right without records in the workbench', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /正式提交并归档/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '保存草稿' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '用印归档' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存图层' })).not.toBeInTheDocument()
    expect(screen.queryByText('所有印章、签名、日期和骑缝章都在预览页内操作。')).not.toBeInTheDocument()

    const workbench = await screen.findByRole('region', { name: 'Seal 工作台' })
    const preview = within(workbench).getByRole('region', { name: 'PDF 预览用印' })
    const sidePanel = within(workbench).getByRole('complementary', { name: '操作细节' })
    expect(preview.compareDocumentPosition(sidePanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(sidePanel).queryByRole('heading', { name: '用印归档' })).not.toBeInTheDocument()
    expect(within(sidePanel).getByRole('heading', { name: '用印信息' })).toBeInTheDocument()
    expect(within(sidePanel).getByRole('heading', { name: '用印工具' })).toBeInTheDocument()
    expect(within(preview).queryByText('当前草稿')).not.toBeInTheDocument()
    expect(within(preview).queryByText('未命名用印草稿')).not.toBeInTheDocument()
    const titleField = within(sidePanel).getByLabelText('用印标题与事由') as HTMLTextAreaElement
    expect(titleField).toBeRequired()
    await waitFor(() => expect(titleField).toHaveValue(''))
    expect(within(preview).getByText('上传合同后开始预览')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件')
    expect(screen.queryByText('SV18.png')).not.toBeInTheDocument()
    expect(within(sidePanel).queryByRole('button', { name: '创建用印单' })).not.toBeInTheDocument()
    expect(within(sidePanel).queryByRole('button', { name: /40mm 参考框/ })).not.toBeInTheDocument()
    expect(within(sidePanel).getByRole('button', { name: '普通盖章' })).toHaveAttribute('draggable', 'true')
    expect(within(sidePanel).queryByRole('button', { name: '末页盖章' })).not.toBeInTheDocument()
    expect(within(sidePanel).getByRole('button', { name: '放置签名' })).toHaveAttribute('draggable', 'true')
    expect(within(sidePanel).getByRole('button', { name: '日期' })).toHaveAttribute('draggable', 'true')
    expect(screen.queryByLabelText('OA 流程号')).not.toBeInTheDocument()
  })

  it('gives a PassAuth platform administrator precedence and preserves its label as a remark', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        roleLabel: '用印管理员',
      },
    })))

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^系统管理员备注：用印管理员$/)
    expect(userMenu.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^系统管理员$/)
    expect(userMenu.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^备注：用印管理员$/)
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', '系统管理员', '  '])('suppresses redundant sidebar role remark %j', async (remark) => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        roleLabel: remark,
      },
    })))

    const { container } = render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()

    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu).not.toHaveTextContent('备注：')
    expect(within(userMenu).getByText('系统管理员')).toBeInTheDocument()
  })

  it('uses the Seal profile role instead of inferring an administrator from granular permissions', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        isPlatformAdmin: false,
        role: 'operator',
        effectivePermissionKeys: ['page.workbench', 'asset.stamp.manage'],
        roleLabel: '资产协作',
      },
    })))

    const { container } = render(<App />)
    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    const footer = container.querySelector('.sidebar-footer')
    expect(footer).not.toBeNull()
    fireEvent.click(within(footer as HTMLElement).getByRole('button', { name: '用户菜单' }))
    const userMenu = screen.getByRole('menu', { name: '用户菜单' })
    expect(userMenu.querySelector('.sidebar-user-menu__metadata')).toHaveTextContent(/^普通用户备注：资产协作$/)
    expect(userMenu.querySelector('.sidebar-user-menu__role')).toHaveTextContent(/^普通用户$/)
    expect(userMenu.querySelector('.sidebar-user-menu__remark')).toHaveTextContent(/^备注：资产协作$/)
  })

  it('routes unauthenticated users to PassAuth instead of showing the Seal blocked page', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return jsonResponse({ message: '请先登录 PassAuth' }, 401)
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    }))

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '使用 PassAuth 登录' })).toHaveAttribute('href', '/trada/login?next=/trada/seal/')
    expect(screen.queryByRole('heading', { name: '尚未开通 Seal 访问权限' })).not.toBeInTheDocument()
  })

  it('locks cached Seal pages after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      render(<App />)

      expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
      await act(async () => undefined)

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000 + 1)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录状态已过期，请重新登录后继续使用。')
      expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute(
        'href',
        '/trada/login?next=/trada/seal/',
      )

      fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))

      expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()
      expect(screen.queryByRole('heading', { name: '草稿箱' })).not.toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops PassAuth keepalive immediately after logout starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
        const path = String(input)

        if (path.endsWith('/api/bootstrap')) {
          return jsonResponse(bootstrap)
        }

        if (path === '/trada/passauth/api/auth/me') {
          return jsonResponse({ account: { username: bootstrap.currentUser.username } })
        }

        if (path === '/trada/passauth/api/auth/logout') {
          return new Promise<Response>(() => undefined)
        }

        return jsonResponse({ message: 'unexpected request' }, 500)
      })
      vi.stubGlobal('fetch', fetchMock)

      render(<App />)

      expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
      await act(async () => undefined)

      const moduleKeepAliveCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input).endsWith('/api/bootstrap')).length
      const passAuthKeepAliveCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length
      const initialModuleKeepAliveCalls = moduleKeepAliveCalls()

      act(() => {
        vi.advanceTimersByTime(1)
      })
      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
      })

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps module access failures on the Seal blocked page', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return jsonResponse({ message: '没有 Seal 模块访问权限' }, 403)
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    }))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '尚未开通 Seal 访问权限' })).toBeInTheDocument()
    expect(screen.getByText('没有 Seal 模块访问权限')).toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '使用 PassAuth 登录' })).not.toBeInTheDocument()
  })

  it('shows the shared focused upload frame for OA approval screenshots', async () => {
    render(<App />)

    await openDraft()
    const proofUpload = screen.getByRole('button', { name: 'OA 审批截图上传区' })

    expect(proofUpload).toHaveAttribute('tabindex', '0')
    expect(proofUpload).toHaveTextContent('选择、拖拽或粘贴图片')
    const preview = screen.getByRole('img', { name: 'OA 审批截图预览' })
    expect(preview).toHaveAttribute('src', '/trada/seal/api/cases/case-1/approval-proof?v=2026-06-18T00%3A00%3A00.000Z')
    expect(screen.getByText('SV18.png')).toBeInTheDocument()
  })

  it('shows selected layer size and rotation controls inside the PDF preview', async () => {
    render(<App />)

    await openDraft()
    fireEvent.click(await screen.findByRole('button', { name: '选择第一个图层' }))

    expect(await screen.findByLabelText('PDF 图层调整')).toBeInTheDocument()
  })

  it('uses the rendered PDF page count when creating consecutive seal layers', async () => {
    const caseWithStalePageCount = {
      ...bootstrap.cases[0],
      sourceFileName: '客户年度采购协议.docx',
      pageCount: 1,
      layers: [],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...bootstrap, cases: [caseWithStalePageCount] })))
    render(<App />)

    await openDraft()
    fireEvent.click(await screen.findByRole('button', { name: '报告两页预览' }))
    fireEvent.click(screen.getByRole('button', { name: '骑缝章' }))

    expect(await screen.findByLabelText('图层数量')).toHaveTextContent('2')
    expect(screen.getByLabelText('选中图层宽度')).toHaveTextContent('40mm')
  })

  it('adds a clicked normal stamp to the current PDF preview page', async () => {
    const caseWithPdf = {
      ...bootstrap.cases[0],
      pageCount: 2,
      sourceFileName: '客户年度采购协议.pdf',
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...bootstrap, cases: [caseWithPdf] })))
    render(<App />)

    await openDraft()
    fireEvent.click(await screen.findByRole('button', { name: '报告两页预览' }))
    fireEvent.click(screen.getByRole('button', { name: '预览第 2 页' }))
    fireEvent.click(screen.getByRole('button', { name: '普通盖章' }))

    expect(screen.getByLabelText('图层页码')).toHaveTextContent('1,2')
  })


})
