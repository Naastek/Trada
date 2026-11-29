import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SEAL_TOAST_EVENT, type ToastEventDetail } from './components/toastEvents'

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

function collectToastEvents() {
  const events: ToastEventDetail[] = []
  const listener = (event: Event) => {
    events.push((event as CustomEvent<ToastEventDetail>).detail)
  }
  window.addEventListener(SEAL_TOAST_EVENT, listener)
  toastEventCleanups.push(() => window.removeEventListener(SEAL_TOAST_EVENT, listener))
  return events
}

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

  it('keeps formal records in the archive and unfinished cases in the draft box', async () => {
    const archivedCase = {
      ...bootstrap.cases[0],
      id: 'case-archived',
      title: '正式归档合同',
      sealReason: '正式归档合同用印',
      status: 'archived' as const,
      approvalProofFileName: 'oa-approval.png',
      updatedAt: '2026-06-18T01:00:00.000Z',
      archivedAt: '2026-06-18T01:00:00.000Z',
      layers: [
        bootstrap.cases[0].layers[0],
        ...Array.from({ length: 6 }, (_, pageIndex) => ({
          ...bootstrap.cases[0].layers[0],
          id: `consecutive-layer-${pageIndex + 1}`,
          placement: 'consecutive' as const,
          groupId: 'consecutive-group-1',
          pageIndex,
          clip: { xRatio: pageIndex / 6, widthRatio: 1 / 6 },
        })),
      ],
    }
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...bootstrap, cases: [bootstrap.cases[0], archivedCase] })))
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '用印归档' }))

    expect(await screen.findByText('正式归档合同用印')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
    const archiveTable = screen.getByRole('table')
    expect(within(archiveTable).queryByRole('columnheader', { name: '标题' })).not.toBeInTheDocument()
    expect(within(archiveTable).queryByRole('columnheader', { name: '状态' })).not.toBeInTheDocument()
    expect(within(archiveTable).getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      '用印事由',
      '操作人',
      '调用资产',
      '文件',
      'OA 截图',
      '处理时间',
      '操作',
    ])
    expect(screen.getByRole('img', { name: 'OA 审批截图：正式归档合同用印' })).toHaveAttribute(
      'src',
      '/trada/seal/api/cases/case-archived/approval-proof?v=2026-06-18T01%3A00%3A00.000Z',
    )
    expect(screen.queryByText('oa-approval.png')).not.toBeInTheDocument()
    expect(screen.queryByText('正式归档合同')).not.toBeInTheDocument()
    expect(screen.queryByText('客户年度采购协议')).not.toBeInTheDocument()
    expect(within(archiveTable).getByText('印章：合同专用章，普通章 1处，骑缝章 1组（6页）')).toBeInTheDocument()
    expect(within(archiveTable).queryByText(/×7/)).not.toBeInTheDocument()
    expect(within(archiveTable).getByText(/2026-06-18/)).toBeInTheDocument()
    expect(within(archiveTable).queryByText('2026-06-18T01:00:00.000Z')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    expect(await screen.findByRole('button', { name: '继续编辑 客户年度采购协议' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
    const draftTable = screen.getByRole('table')
    expect(within(draftTable).getByText(/2026-06-18/)).toBeInTheDocument()
    expect(within(draftTable).queryByText('2026-06-18T00:00:00.000Z')).not.toBeInTheDocument()
    expect(screen.queryByText('正式归档合同')).not.toBeInTheDocument()
  })

  it('keeps new uploads local until the operator explicitly saves the draft', async () => {
    const savedCase = {
      ...bootstrap.cases[0],
      id: 'case-saved-draft',
      title: '本地合同草稿',
      sealReason: '本地合同草稿\n审批通过后盖章',
      approvalProofFileName: '',
      sourceFileName: '',
      layers: [],
    }
    const caseWithSource = {
      ...savedCase,
      sourceFileName: 'contract.pdf',
      pageCount: 1,
    }
    const caseWithProof = {
      ...caseWithSource,
      approvalProofFileName: 'oa.png',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [] })
      }
      if (path.endsWith('/api/pdf-preview') && init?.method === 'POST') {
        return new Response('%PDF-1.4 preview', { headers: { 'content-type': 'application/pdf' } })
      }
      if (path.endsWith('/api/cases') && init?.method === 'POST') {
        return jsonResponse({ case: savedCase }, 201)
      }
      if (path.endsWith('/api/cases/case-saved-draft/source-file') && init?.method === 'POST') {
        return jsonResponse({ case: caseWithSource })
      }
      if (path.endsWith('/api/cases/case-saved-draft/approval-proof') && init?.method === 'POST') {
        return jsonResponse({ case: caseWithProof })
      }
      if (path.endsWith('/api/cases/case-saved-draft/layers') && init?.method === 'PUT') {
        return jsonResponse({ case: caseWithProof })
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:seal-preview'),
      revokeObjectURL: vi.fn(),
    }))
    render(<App />)

    await screen.findByRole('heading', { name: 'PDF 预览用印' })
    expect(screen.queryByRole('heading', { name: '新建用印单' })).not.toBeInTheDocument()
    expect(screen.getByText('上传合同后开始预览')).toBeInTheDocument()
    fireEvent.drop(screen.getByRole('button', { name: '合同文件上传区' }), {
      dataTransfer: { files: [new File(['%PDF-1.4'], 'contract.pdf', { type: 'application/pdf' })] },
    })

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/pdf-preview',
        expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
      ),
    )
    fireEvent.paste(screen.getByRole('button', { name: 'OA 审批截图上传区' }), {
      clipboardData: {
        items: [{
          getAsFile: () => new File(['fake-png'], 'oa.png', { type: 'image/png' }),
          kind: 'file',
          type: 'image/png',
        }],
      },
    })
    fireEvent.change(screen.getByLabelText('用印标题与事由'), {
      target: { value: '本地合同草稿\n审批通过后盖章' },
    })
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases') && call[1]?.method === 'POST')).toBe(false)
    expect(screen.queryByText('请先填写用印标题与事由')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(screen.getByLabelText('用印标题与事由')).toHaveValue('本地合同草稿\n审批通过后盖章')
    expect(await screen.findAllByText('contract.pdf')).not.toHaveLength(0)

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存并离开' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({
            title: '本地合同草稿',
            sealReason: '本地合同草稿\n审批通过后盖章',
          }),
        }),
      ),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-saved-draft/source-file',
      expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
    )
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-saved-draft/approval-proof',
      expect.objectContaining({ method: 'POST', body: expect.any(FormData) }),
    )
    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '继续编辑 本地合同草稿' })).toBeInTheDocument()
  })

  it('reuses a newly created draft case without discarding non-empty layers when a dependent save is retried', async () => {
    const toastEvents = collectToastEvents()
    const createdCase = {
      ...bootstrap.cases[0],
      id: 'case-retry',
      title: '重试草稿',
      sealReason: '重试草稿\n审批通过后盖章',
      approvalProofFileName: '',
      sourceFileName: '',
      layers: [],
    }
    let createAttempts = 0
    let layerSaveAttempts = 0
    const layerSaveBodies: string[] = []
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [] })
      }
      if (path.endsWith('/api/cases') && init?.method === 'POST') {
        createAttempts += 1
        return jsonResponse({ case: createdCase }, 201)
      }
      if (path.endsWith('/api/cases/case-retry/layers') && init?.method === 'PUT') {
        layerSaveAttempts += 1
        layerSaveBodies.push(String(init.body))
        return layerSaveAttempts === 1
          ? jsonResponse({ message: '图层保存失败' }, 500)
          : jsonResponse({ case: createdCase })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.change(screen.getByLabelText('用印标题与事由'), {
      target: { value: '重试草稿\n审批通过后盖章' },
    })
    fireEvent.click(screen.getByRole('button', { name: '普通盖章' }))
    expect(screen.getByLabelText('图层数量')).toHaveTextContent('1')
    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    const leaveDialog = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '保存并离开' }))

    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '图层保存失败', tone: 'error' })))
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '保存并离开' }))

    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
    expect(createAttempts).toBe(1)
    expect(layerSaveAttempts).toBe(2)
    expect(JSON.parse(layerSaveBodies[0] ?? '{"layers":[]}').layers).toHaveLength(1)
    expect(layerSaveBodies[1]).toBe(layerSaveBodies[0])
  })

  it('promotes a newly created case to a visible draft when a later save fails and the operator leaves', async () => {
    const toastEvents = collectToastEvents()
    const createdCase = {
      ...bootstrap.cases[0],
      id: 'case-visible-after-failure',
      title: '失败后可见草稿',
      sealReason: '失败后可见草稿\n审批通过后盖章',
      approvalProofFileName: '',
      sourceFileName: '',
      layers: [],
    }
    let createAttempts = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [] })
      }
      if (path.endsWith('/api/cases') && init?.method === 'POST') {
        createAttempts += 1
        return jsonResponse({ case: createdCase }, 201)
      }
      if (path.endsWith('/api/cases/case-visible-after-failure/layers') && init?.method === 'PUT') {
        return jsonResponse({ message: '图层保存失败' }, 500)
      }
      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    fireEvent.change(screen.getByLabelText('用印标题与事由'), {
      target: { value: '失败后可见草稿\n审批通过后盖章' },
    })
    fireEvent.click(screen.getByRole('button', { name: '普通盖章' }))
    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    const leaveDialog = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '保存并离开' }))

    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '图层保存失败', tone: 'error' })))
    expect(within(leaveDialog).getByText(/服务器已创建可见草稿/)).toBeInTheDocument()
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '保留已创建草稿并离开' }))

    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '继续编辑 失败后可见草稿' }))
    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件')
    expect(screen.queryByLabelText('图层数量')).not.toBeInTheDocument()
    expect(createAttempts).toBe(1)
  })

  it('does not keep a new uploaded draft when the operator leaves without saving', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [] })
      }
      if (path.endsWith('/api/pdf-preview') && init?.method === 'POST') {
        return new Response('%PDF-1.4 preview', { headers: { 'content-type': 'application/pdf' } })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', Object.assign(class extends URL {}, {
      createObjectURL: vi.fn(() => 'blob:discarded-preview'),
      revokeObjectURL: vi.fn(),
    }))
    render(<App />)

    await screen.findByRole('heading', { name: 'PDF 预览用印' })
    fireEvent.drop(screen.getByRole('button', { name: '合同文件上传区' }), {
      dataTransfer: { files: [new File(['%PDF-1.4'], 'contract.pdf', { type: 'application/pdf' })] },
    })
    await waitFor(() => expect(screen.getByText('contract.pdf')).toBeInTheDocument())
    fireEvent.change(screen.getByLabelText('用印标题与事由'), {
      target: { value: '不保存的合同草稿' },
    })

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '不保存离开' }))

    const draftBox = await screen.findByRole('region', { name: '草稿箱' })
    expect(within(draftBox).getByText('暂无草稿')).toBeInTheDocument()
    const emptyCell = within(draftBox).getByText('暂无草稿').closest('td')
    expect(emptyCell).toHaveClass('trada-table-empty-state__cell')
    expect(emptyCell).toHaveAttribute('colspan', '7')
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases') && call[1]?.method === 'POST')).toBe(false)
  })

  it('blocks formal archive export when an uploaded draft still has no title', async () => {
    const toastEvents = collectToastEvents()
    const placeholderCase = {
      ...bootstrap.cases[0],
      id: 'case-placeholder',
      title: '未填写用印标题',
      sealReason: '未填写用印事由',
      sourceFileName: 'contract.pdf',
      approvalProofFileName: '',
      pageCount: 1,
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [placeholderCase] })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '草稿箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '继续编辑 未填写用印标题' }))
    await screen.findByRole('heading', { name: '工作台' })
    await waitFor(() => expect(screen.getByLabelText('用印标题与事由')).toHaveValue(''))

    fireEvent.click(screen.getByRole('button', { name: /正式提交并归档/ }))

    expect(await screen.findByText('请先填写用印标题与事由')).toBeInTheDocument()
    expect(toastEvents).not.toContainEqual(expect.objectContaining({ message: '请先填写用印标题与事由', tone: 'error' }))
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases/case-placeholder/finalize'))).toBe(false)
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases/case-placeholder/layers'))).toBe(false)
  })

  it('saves edited title information before final archive', async () => {
    const caseWithUploads = {
      ...bootstrap.cases[0],
      sourceFileName: 'contract.pdf',
      pageCount: 1,
    }
    const updatedCase = {
      ...caseWithUploads,
      title: '客户年度采购协议更新',
      sealReason: '客户年度采购协议更新\n审批完成后盖章',
      updatedAt: '2026-06-18T02:00:00.000Z',
    }
    const archivedCase = {
      ...updatedCase,
      status: 'archived' as const,
      archivedAt: '2026-06-18T03:00:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [caseWithUploads] })
      }
      if (path.endsWith('/api/cases/case-1') && init?.method === 'PATCH') {
        return jsonResponse({ case: updatedCase })
      }
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') {
        return jsonResponse({ case: updatedCase })
      }
      if (path.endsWith('/api/cases/case-1/finalize') && init?.method === 'POST') {
        return jsonResponse({ case: archivedCase })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await openDraft()
    fireEvent.change(screen.getByLabelText('用印标题与事由'), {
      target: { value: '客户年度采购协议更新\n审批完成后盖章' },
    })
    fireEvent.click(screen.getByRole('button', { name: /正式提交并归档/ }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-1',
        expect.objectContaining({
          method: 'PATCH',
          body: JSON.stringify({
            title: '客户年度采购协议更新',
            sealReason: '客户年度采购协议更新\n审批完成后盖章',
          }),
        }),
      ),
    )
    const patchCallIndex = fetchMock.mock.calls.findIndex((call) => String(call[0]).endsWith('/api/cases/case-1'))
    const finalizeCallIndex = fetchMock.mock.calls.findIndex((call) => String(call[0]).endsWith('/api/cases/case-1/finalize'))
    expect(patchCallIndex).toBeGreaterThan(-1)
    expect(finalizeCallIndex).toBeGreaterThan(patchCallIndex)
    expect(await screen.findByRole('heading', { name: '用印归档' })).toBeInTheDocument()
    const successDialog = await screen.findByRole('dialog', { name: '正式提交成功' })
    expect(successDialog).toBeInTheDocument()
    expect(within(successDialog).getByRole('link', { name: '下载 PDF' })).toHaveAttribute(
      'href',
      '/trada/seal/api/cases/case-1/sealed-pdf',
    )
  })

  it('does not rewrite existing mismatched title and reason when the operator has not edited them', async () => {
    const legacyCase = {
      ...bootstrap.cases[0],
      id: 'case-legacy',
      title: '旧版保存标题',
      sealReason: '旧版用印事由',
      sourceFileName: 'contract.pdf',
      pageCount: 1,
    }
    const archivedCase = {
      ...legacyCase,
      status: 'archived' as const,
      archivedAt: '2026-06-18T03:00:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, cases: [legacyCase] })
      }
      if (path.endsWith('/api/cases/case-legacy/layers') && init?.method === 'PUT') {
        return jsonResponse({ case: legacyCase })
      }
      if (path.endsWith('/api/cases/case-legacy/finalize') && init?.method === 'POST') {
        return jsonResponse({ case: archivedCase })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await openDraft('旧版保存标题')
    await waitFor(() => expect(screen.getByLabelText('用印标题与事由')).toHaveValue('旧版保存标题\n旧版用印事由'))
    fireEvent.click(screen.getByRole('button', { name: /正式提交并归档/ }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-legacy/finalize',
        expect.objectContaining({ method: 'POST' }),
      ),
    )
    expect(fetchMock.mock.calls.some((call) => String(call[0]).endsWith('/api/cases/case-legacy') && call[1]?.method === 'PATCH')).toBe(false)
  })

  it('starts a separate empty workbench while keeping existing drafts available', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(await screen.findByText('上传合同后开始预览')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '新建用印单' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '合同文件上传区' })).toHaveAttribute('title', '尚未选择合同文件')

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    expect(await screen.findByRole('button', { name: '继续编辑 客户年度采购协议' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '继续编辑 客户年度采购协议' }))
    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
  })

  it('opens a manual draft save dialog before leaving an unfinished case', async () => {
    const savedCase = {
      ...bootstrap.cases[0],
      updatedAt: '2026-06-18T03:00:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') {
        return jsonResponse({ case: savedCase })
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))

    const leaveDialog = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    expect(leaveDialog).toHaveClass('modal-panel')
    expect(leaveDialog.closest('.modal-backdrop')).not.toBeNull()
    expect(leaveDialog).toBeInTheDocument()
    expect(within(leaveDialog).getByText('客户年度采购协议')).toBeInTheDocument()
    expect(within(leaveDialog).getByRole('button', { name: '不保存离开' })).toHaveClass('danger-button')
    expect(screen.queryByRole('heading', { name: '草稿箱' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '保存并离开' }))
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/seal/api/cases/case-1/layers',
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ layers: bootstrap.cases[0].layers, expectedLayersRevision: 0 }) }),
      ),
    )
    expect(await screen.findByRole('heading', { name: '草稿箱' })).toBeInTheDocument()
  })

  it('opens the manual draft save dialog before logout instead of using the old confirm', async () => {
    const confirmSpy = vi.spyOn(window, 'confirm').mockReturnValue(false)
    render(<App />)

    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    expect(await screen.findByRole('dialog', { name: '离开前保存草稿？' })).toBeInTheDocument()
    expect(confirmSpy).not.toHaveBeenCalled()
  })

  it('keeps the mobile menu open when mobile logout is cancelled at the draft leave prompt', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)

    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    const mobileNavigation = screen.getByRole('navigation', { name: '手机导航' })
    fireEvent.click(within(mobileNavigation).getByRole('button', { name: '退出登录' }))

    const leaveDialog = await screen.findByRole('dialog', { name: '离开前保存草稿？' })
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    fireEvent.click(within(leaveDialog).getByRole('button', { name: '继续编辑' }))

    expect(screen.queryByRole('dialog', { name: '离开前保存草稿？' })).not.toBeInTheDocument()
    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input) === '/trada/passauth/api/auth/logout')).toBe(false)
  })

  it('revokes the PassAuth session after confirmed logout', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path === '/trada/passauth/api/auth/logout') {
        return new Promise<Response>(() => undefined)
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    await openDraft()
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    fireEvent.click(await screen.findByRole('button', { name: '不保存离开' }))

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/passauth/api/auth/logout',
        expect.objectContaining({ credentials: 'include', method: 'POST' }),
      ),
    )
  })

  it('keeps the signed-in Seal workspace and offers retry when logout fails', async () => {
    let logoutAttempts = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse(bootstrap)
      }
      if (path === '/trada/passauth/api/auth/logout') {
        logoutAttempts += 1
        if (logoutAttempts === 1) {
          return jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
        }
        return new Promise<Response>(() => undefined)
      }

      return jsonResponse({ message: 'unexpected request' }, 500)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('退出失败')
    expect(alert).toHaveTextContent('PassAuth 暂时不可用')
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()

    fireEvent.click(within(alert).getByRole('button', { name: '重试退出' }))
    await waitFor(() => expect(logoutAttempts).toBe(2))
  })


})
