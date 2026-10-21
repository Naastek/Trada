import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import { readFileSync, readdirSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectChoice } from './testChoice'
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

const appSource = [
  readFileSync(resolve(__dirname, 'App.tsx'), 'utf8'),
  ...readdirSync(resolve(__dirname, 'workspaces'))
    .filter((file) => file.endsWith('.tsx') && !file.includes('.test.'))
    .map((file) => readFileSync(resolve(__dirname, 'workspaces', file), 'utf8')),
].join('\n')
const appStyles = readFileSync(resolve(__dirname, 'App.css'), 'utf8')
const pdfWorkspaceSource = readFileSync(resolve(__dirname, 'components/PdfWorkspace.tsx'), 'utf8')
const viteConfigSource = readFileSync(resolve(__dirname, '../vite.config.ts'), 'utf8')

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

function jsonResponse(body: unknown, status = 200) {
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

const toastEventCleanups: Array<() => void> = []

function collectToastEvents() {
  const events: ToastEventDetail[] = []
  const listener = (event: Event) => {
    events.push((event as CustomEvent<ToastEventDetail>).detail)
  }
  window.addEventListener(SEAL_TOAST_EVENT, listener)
  toastEventCleanups.push(() => window.removeEventListener(SEAL_TOAST_EVENT, listener))
  return events
}

async function openDraft(title = '客户年度采购协议') {
  fireEvent.click(await screen.findByRole('button', { name: '草稿箱' }))
  fireEvent.click(await screen.findByRole('button', { name: `继续编辑 ${title}` }))
  await screen.findByRole('heading', { name: '工作台' })
  await waitFor(() => expect((screen.getByLabelText('用印标题与事由') as HTMLTextAreaElement).value).toContain(title))
}

describe('Seal workspace', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/seal/')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    toastEventCleanups.splice(0).forEach((cleanup) => cleanup())
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('opens existing personal Feishu bindings from the shared settings link without rebinding', async () => {
    window.history.replaceState(null, '', '/trada/seal/?feishuAccount=1&keep=preserved')
    render(<App />)
    expect(await screen.findByRole('dialog', { name: '飞书账号' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('feishuAccount')).toBe(false)
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('preserved')
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false)
  })

  it('waits for A4 preparation before rendering legacy layers and saves the returned revision', async () => {
    const legacy = { ...bootstrap.cases[0], sourceFileName: 'scanner.pdf', source: 'feishu', status: 'ready',
      allowedStampAssetIds: ['asset-stamp'], companyFolderId: 'folder-wanhui', feishuBatchId: '',
      summaryJson: { workingPaperVersion: 'legacy' }, layersRevision: 2 }
    const prepared = { ...legacy, summaryJson: { workingPaperVersion: 'Trada Seal A4 working paper v1' }, layersRevision: 3,
      layers: legacy.layers.map((layer) => ({ ...layer, widthRatio: 40 / 210, heightRatio: 40 / 297 })) }
    let finishPreparation: ((response: Response) => void) | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/workspace')) return new Promise<Response>((resolveResponse) => { finishPreparation = resolveResponse })
      if (path.endsWith('/layers')) return jsonResponse({ case: { ...prepared, layers: JSON.parse(String(init?.body)).layers, layersRevision: 4 } })
      if (path.endsWith('/finalize')) return jsonResponse({ case: { ...prepared, status: 'archived', archivedPdfPath: 'archive.pdf' } })
      return jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [legacy] })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: `开始用印 ${legacy.title}` }))
    await screen.findByText('正在校准纸张尺寸')
    expect(screen.queryByLabelText('PDF 用印预览')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '添加普通章 合同专用章' })).toBeDisabled()
    await act(async () => { finishPreparation!(jsonResponse({ case: prepared })) })
    await waitFor(() => expect(screen.getByRole('button', { name: '添加普通章 合同专用章' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '选择第一个图层' }))
    expect(screen.getByLabelText('选中图层宽度')).toHaveTextContent('40mm')
    fireEvent.click(screen.getByRole('button', { name: '添加普通章 合同专用章' }))
    fireEvent.click(screen.getByRole('button', { name: /正式提交并归档/ }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/layers')
      && JSON.parse(String(init?.body)).expectedLayersRevision === 3)).toBe(true))
  })

  it('reopens the Feishu case from its URL before applying the inbox fallback', async () => {
    const record = { ...bootstrap.cases[0], sourceFileName: 'contract.pdf', source: 'feishu', status: 'ready', allowedStampAssetIds: ['asset-stamp'], feishuBatchId: '' }
    window.history.replaceState(null, '', `/trada/seal/?view=workbench&case=${record.id}&source=bookmark`)
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [record] })))
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '报告两页预览' }))
    await waitFor(() => expect(screen.getByLabelText('当前纸张尺寸')).toHaveTextContent('A4 · 210 × 297mm'))
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(window.location.search).toContain('view=workbench')
    expect(window.location.search).toContain(`case=${record.id}`)
    expect(window.location.search).toContain('source=bookmark')
  })

  it('clears old placements when replacing a contract and saves with the upload revision', async () => {
    const toastEvents = collectToastEvents()
    const old = { ...bootstrap.cases[0], sourceFileName: 'portrait.pdf', layersRevision: 4 }
    const replaced = { ...old, sourceFileName: 'landscape.pdf', pageCount: 1, layers: [], layersRevision: 5 }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/pdf-preview')) return new Response('%PDF-preview', { headers: { 'content-type': 'application/pdf' } })
      if (path.endsWith('/source-file')) return jsonResponse({ case: replaced })
      if (path.endsWith('/layers')) return jsonResponse({ case: { ...replaced, layers: JSON.parse(String(init?.body)).layers, layersRevision: 6 } })
      return jsonResponse({ ...bootstrap, cases: [old] })
    })
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL: vi.fn(() => 'blob:replacement'), revokeObjectURL: vi.fn() }))
    render(<App />)
    await openDraft()
    expect(screen.getByRole('button', { name: '选择第一个图层' })).toBeInTheDocument()
    fireEvent.drop(screen.getByRole('button', { name: '合同文件上传区' }), {
      dataTransfer: { files: [new File(['pdf'], 'landscape.pdf', { type: 'application/pdf' })] },
    })
    await waitFor(() => expect(screen.queryByRole('button', { name: '选择第一个图层' })).not.toBeInTheDocument())
    expect(toastEvents.some((event) => event.message === '已更换合同，请重新放置印章。')).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '保存并离开' }))
    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) => String(input).endsWith('/layers')
      && JSON.parse(String(init?.body)).expectedLayersRevision === 5
      && JSON.parse(String(init?.body)).layers.length === 0)).toBe(true))
  })

  it('renders archive download text links through shared controls', () => {
    expect(appSource).toContain('TextActionLink')
    expect(appSource).not.toContain('className="text-action"')
  })

  it('uses shared danger actions and compact groups for destructive Seal actions', () => {
    expect(appSource).toContain("import { TableActions } from '@trada/ui/layout'")
    expect(appSource).toContain('<TextAction danger disabled={isSaving} onClick={() => void removeFeishuIdentity(link.id)}>解除</TextAction>')
    expect(appSource).toContain('<TextAction danger disabled={isSaving} onClick={() => setFeishuStampRows((current) => current.filter((item) => item.rowId !== row.rowId))}>删除</TextAction>')
    expect(appSource).toContain('<TableActions><TextAction onClick={() => setFeishuIdentityForm')
  })

  it('uses the shared table empty state for every empty Seal data table', () => {
    expect(appSource).toContain("import { TableEmptyState } from '@trada/ui/table'")
    expect((appSource.match(/<TableEmptyState/g) ?? [])).toHaveLength(3)
    expect(appSource).toContain("<TableEmptyState colSpan={feishuOnly ? 6 : 7} title={feishuOnly ? '暂无待办用印任务' : '暂无草稿'} />")
    expect(appSource).toContain('<TableEmptyState colSpan={feishuOnly ? 8 : 7} title="暂无历史用印记录" />')
    expect(appSource).toContain('colSpan={5}')
    expect(appSource).toContain('title="当前连接暂无绑定"')
  })

  it('routes transient Seal feedback through the shared toast seam', () => {
    expect(appSource).toContain('<ToastMessage dispatch={dispatchToast} message={error} tone="error" />')
    expect(appSource).not.toContain('feishuSaveSuccess')
    expect(appSource).not.toContain('className="error-banner"')
    expect(appStyles).not.toContain('feishu-save-success-modal')
    expect(appStyles).not.toContain('.error-banner')
  })

  it('requires a first-login decision for every Feishu connection and keeps a later binding window', async () => {
    const bindingBootstrap: BootstrapPayload = {
      ...bootstrap,
      feishuConnections: [
        { id: 'tenant-a', name: '主体 A 飞书' },
        { id: 'tenant-b', name: '主体 B 飞书' },
      ],
      feishuBindings: [
        { connectionId: 'tenant-a', connectionName: '主体 A 飞书', status: 'pending', feishuUserName: '', updatedAt: '' },
        { connectionId: 'tenant-b', connectionName: '主体 B 飞书', status: 'pending', feishuUserName: '', updatedAt: '' },
      ],
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu/connections/tenant-a/skip-binding')) {
        return jsonResponse({ binding: { ...bindingBootstrap.feishuBindings![0], status: 'skipped', updatedAt: '2026-08-04T01:00:00.000Z' } })
      }
      if (path.includes('/api/feishu/connections/tenant-b/skip-binding')) {
        return jsonResponse({ binding: { ...bindingBootstrap.feishuBindings![1], status: 'skipped', updatedAt: '2026-08-04T01:01:00.000Z' } })
      }
      return jsonResponse(bindingBootstrap)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    const dialog = await screen.findByRole('dialog', { name: '绑定飞书账号' })
    expect(within(dialog).queryByRole('button', { name: '关闭' })).not.toBeInTheDocument()
    const tenantA = within(dialog).getByText('主体 A 飞书').closest('article')
    const tenantB = within(dialog).getByText('主体 B 飞书').closest('article')
    expect(tenantA).not.toBeNull()
    expect(tenantB).not.toBeNull()

    fireEvent.click(within(tenantA!).getByRole('button', { name: '不绑定' }))
    await waitFor(() => expect(within(tenantA!).getByText('已选择不绑定')).toBeInTheDocument())
    expect(screen.getByRole('dialog', { name: '绑定飞书账号' })).toBeInTheDocument()

    fireEvent.click(within(tenantB!).getByRole('button', { name: '不绑定' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '飞书账号' }))
    const laterDialog = await screen.findByRole('dialog', { name: '飞书账号' })
    expect(within(laterDialog).getAllByRole('button', { name: '继续绑定' })).toHaveLength(2)
    expect(within(laterDialog).getByRole('button', { name: '关闭' })).toBeInTheDocument()
  })

  it.each([
    ['pending', false],
    ['bound', true],
  ] as const)('only confirms an OAuth callback when bootstrap reports the connection as %s', async (status, shouldConfirm) => {
    const toastEvents = collectToastEvents()
    window.history.replaceState(null, '', '/trada/seal/?feishuBound=tenant-a')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      ...bootstrap,
      feishuConnections: [{ id: 'tenant-a', name: '主体 A 飞书' }],
      feishuBindings: [{
        connectionId: 'tenant-a', connectionName: '主体 A 飞书', status,
        feishuUserName: status === 'bound' ? '飞书经办人' : '', updatedAt: '',
      }],
    })))

    render(<App />)
    await screen.findByRole('navigation', { name: 'Seal 导航' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).has('feishuBound')).toBe(false))

    const success = toastEvents.some((event) => event.message === '飞书账号已绑定。' && event.tone === 'success')
    expect(success).toBe(shouldConfirm)
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState(null, '', '/trada/seal/?view=archive&filter=mine#latest')

    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: '操作日志' })).toHaveClass('active'))
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(window.location.search).toBe('?view=archive&filter=mine')
    expect(window.location.hash).toBe('#latest')
  })

  it.each(['closed', 'archived'] as const)('clears a stale %s case from a refreshed workbench URL', async (status) => {
    const staleCase = { ...bootstrap.cases[0], id: `case-${status}`, status }
    window.history.replaceState(null, '', `/trada/seal/?view=workbench&case=${staleCase.id}&filter=mine#document`)
    vi.mocked(fetch).mockResolvedValue(jsonResponse({ ...bootstrap, cases: [staleCase] }))

    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    await waitFor(() => expect(new URLSearchParams(window.location.search).has('case')).toBe(false))
    expect(window.location.search).toBe('?view=workbench&filter=mine')
    expect(window.location.hash).toBe('#document')
  })

  it('falls back from an inaccessible refreshed page without losing other URL state', async () => {
    window.history.replaceState(null, '', '/trada/seal/?view=assets&filter=mine#library')
    vi.mocked(fetch).mockResolvedValue(jsonResponse({
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        isPlatformAdmin: false,
        role: 'operator',
        effectivePermissionKeys: ['page.workbench', 'page.drafts', 'page.archive'],
      },
    }))

    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: '工作台' })).toHaveClass('active'))
    expect(window.location.search).toBe('?view=workbench&filter=mine')
    expect(window.location.hash).toBe('#library')
  })

  it('wraps archived asset usage details instead of clipping them with an ellipsis', () => {
    const usagePillRule = appStyles.match(/\.usage-pill\s*\{([^}]*)\}/)?.[1] ?? ''

    expect(usagePillRule).toContain('white-space: normal')
    expect(usagePillRule).toContain('overflow-wrap: anywhere')
    expect(usagePillRule).not.toContain('text-overflow: ellipsis')
    expect(usagePillRule).not.toContain('overflow: hidden')
  })

  it('hides an approved stamp after it is moved outside the Feishu company folder', async () => {
    const feishuBootstrap: BootstrapPayload = {
      ...bootstrap,
      manualCaseCreationEnabled: false,
      currentUser: {
        ...bootstrap.currentUser,
        effectivePermissionKeys: [...(bootstrap.currentUser.effectivePermissionKeys ?? []), 'page.feishu.manage'],
      },
      assets: bootstrap.assets.map((asset) => asset.kind === 'stamp' ? { ...asset, folderId: 'folder-other-company' } : asset),
      cases: bootstrap.cases.map((record) => ({
        ...record,
        status: 'ready' as const,
        source: 'feishu' as const,
        companyName: '万汇公司',
        companyFolderId: 'folder-wanhui',
        feishuConnectionId: 'tenant-a',
        feishuInstanceCode: 'instance-1',
        feishuBatchId: 'batch-1',
        allowedStampAssetIds: ['asset-stamp'],
        sourceFileName: '采购合同.pdf',
      })),
    }
    vi.mocked(fetch).mockResolvedValue(jsonResponse(feishuBootstrap))

    render(<App />)

    expect(await screen.findByRole('heading', { name: '收件箱' })).toBeInTheDocument()
    const navigation = screen.getByRole('navigation', { name: 'Seal 导航' })
    expect(within(navigation).getAllByRole('button').map((button) => button.textContent)).toEqual([
      '收件箱', '印章库', '飞书集成', '操作日志',
    ])
    expect(within(navigation).queryByRole('button', { name: '工作台' })).not.toBeInTheDocument()
    expect(screen.getAllByText('收件箱').length).toBeGreaterThan(2)
    fireEvent.click(await screen.findByRole('button', { name: '开始用印 客户年度采购协议' }))
    expect(screen.getByText('审批指定印章只能用于本任务。')).toBeInTheDocument()
    fireEvent.focus(await screen.findByRole('button', { name: '用印工具说明' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('选择普通章或骑缝章后，可在文件中移动并调整大小、角度。')
    expect(screen.queryByRole('option', { name: '合同专用章' })).not.toBeInTheDocument()
    expect(screen.getByText('当前任务没有可用的审批印章，无法继续用印。请联系管理员检查公司与印章映射。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /添加普通章/ })).not.toBeInTheDocument()
  })

  it('presents Feishu approval details as read-only context with fixed approved-stamp actions', async () => {
    const feishuCase = {
      ...bootstrap.cases[0],
      title: '采购合同用印',
      sealReason: '年度采购合同已经审批通过',
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: 'instance-1',
      feishuBatchId: '',
      allowedStampAssetIds: ['asset-stamp'],
      sourceFileName: '采购合同.pdf',
      oaExternalRef: 'instance-1',
    }
    vi.mocked(fetch).mockResolvedValue(jsonResponse({
      ...bootstrap,
      manualCaseCreationEnabled: false,
      cases: [feishuCase],
    }))

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 采购合同用印' }))
    const sidePanel = await screen.findByRole('complementary', { name: '操作细节' })

    expect(within(sidePanel).queryByRole('textbox', { name: '用印标题与事由' })).not.toBeInTheDocument()
    expect(within(sidePanel).getByText('用印事由')).toBeInTheDocument()
    expect(within(sidePanel).queryByText('用印标题')).not.toBeInTheDocument()
    expect(within(sidePanel).getByText('年度采购合同已经审批通过')).toBeInTheDocument()
    expect(within(sidePanel).getByText('万汇公司')).toBeInTheDocument()
    expect(within(sidePanel).getByText('采购合同.pdf')).toBeInTheDocument()
    expect(within(sidePanel).queryByLabelText('素材类型')).not.toBeInTheDocument()
    expect(within(sidePanel).queryByLabelText('选择素材')).not.toBeInTheDocument()
    expect(within(sidePanel).getByRole('button', { name: '添加普通章 合同专用章' })).toBeInTheDocument()
    expect(within(sidePanel).getByRole('button', { name: '添加骑缝章 合同专用章' })).toBeInTheDocument()
  })

  it('archives a legacy Feishu task without a batch by saving only approved stamp layers without rewriting approval data', async () => {
    const feishuCase = {
      ...bootstrap.cases[0],
      title: '采购合同用印',
      sealReason: '年度采购合同已经审批通过',
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: 'instance-1',
      feishuBatchId: '',
      allowedStampAssetIds: ['asset-stamp'],
      sourceFileName: '采购合同.pdf',
      pageCount: 1,
      layers: [],
      oaExternalRef: 'instance-1',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        return jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [feishuCase] })
      }
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { layers: typeof bootstrap.cases[0]['layers'] }
        return jsonResponse({ case: { ...feishuCase, layers: body.layers } })
      }
      if (path.endsWith('/api/cases/case-1/finalize') && init?.method === 'POST') {
        return jsonResponse({ case: { ...feishuCase, status: 'archived', archivedAt: '2026-06-18T03:00:00.000Z' } })
      }
      return jsonResponse({ message: '飞书审批导入的用印任务不能修改申请信息或附件' }, 409)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 采购合同用印' }))
    fireEvent.click(await screen.findByRole('button', { name: '添加普通章 合同专用章' }))
    fireEvent.click(screen.getByRole('button', { name: /正式提交并归档/ }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/cases/case-1/finalize',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(fetchMock.mock.calls.some(([input, init]) =>
      String(input).endsWith('/api/cases/case-1') && init?.method === 'PATCH',
    )).toBe(false)
    expect(fetchMock.mock.calls.some(([input]) =>
      String(input).endsWith('/source-file') || String(input).endsWith('/approval-proof'),
    )).toBe(false)
  })

  it('uses the batch completion and finalize endpoints for a one-attachment Feishu batch', async () => {
    const feishuCase = {
      ...bootstrap.cases[0],
      title: '单附件采购合同',
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: 'instance-single',
      feishuBatchId: 'batch-single',
      allowedStampAssetIds: ['asset-stamp'],
      sourceFileName: '单附件采购合同.pdf',
      pageCount: 1,
      layers: [],
      layersRevision: 0,
    }
    const batch = (completed: boolean, archived = false) => ({
      batchId: 'batch-single',
      archiveStatus: archived ? 'archived' as const : 'active' as const,
      totalCount: 1,
      completedCount: completed ? 1 : 0,
      allCompleted: completed,
      canFinalize: completed,
      attachments: [{
        case: { ...feishuCase, status: archived ? 'archived' as const : 'ready' as const, layersRevision: 1 },
        attachmentIndex: 1,
        completionStatus: archived ? 'archived' as const : completed ? 'completed' as const : 'pending' as const,
        completedAt: completed ? '2026-09-01T00:00:00.000Z' : '',
        completedLayersRevision: completed ? 1 : 0,
      }],
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [feishuCase] })
      if (path.endsWith('/api/feishu/batches/batch-single') && (!init?.method || init.method === 'GET')) return jsonResponse({ batch: batch(false) })
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') return jsonResponse({ case: { ...feishuCase, layersRevision: 1 } })
      if (path.endsWith('/api/feishu/batches/batch-single/items/case-1/completion') && init?.method === 'PUT') return jsonResponse({ batch: batch(true) })
      if (path.endsWith('/api/feishu/batches/batch-single/finalize') && init?.method === 'POST') {
        return jsonResponse({ batch: batch(true, true), files: [{ caseId: 'case-1', attachmentIndex: 1, fileName: '单附件采购合同-已盖章.pdf' }] })
      }
      return jsonResponse({ message: `unexpected ${path}` }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 单附件采购合同' }))
    await screen.findByRole('tab', { name: /附件 1.*单附件采购合同/ })
    fireEvent.click(screen.getByRole('button', { name: '添加普通章 合同专用章' }))
    fireEvent.click(screen.getByRole('button', { name: '完成当前附件并继续' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '批量归档并输出 1 个 PDF' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '批量归档并输出 1 个 PDF' }))

    await waitFor(() => expect(fetchMock.mock.calls.some(([input, init]) =>
      String(input).endsWith('/api/feishu/batches/batch-single/finalize') && init?.method === 'POST',
    )).toBe(true))
    expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/api/cases/case-1/finalize'))).toBe(false)
  })

  it('never renders a late batch response after switching to an attachment in another batch', async () => {
    const makeCase = (id: string, title: string, batchId: string) => ({
      ...bootstrap.cases[0],
      id,
      title,
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: `instance-${batchId}`,
      feishuBatchId: batchId,
      allowedStampAssetIds: ['asset-stamp'],
      sourceFileName: `${title}.pdf`,
      pageCount: 1,
    })
    const first = makeCase('case-batch-a', '第一批附件', 'batch-a')
    const second = makeCase('case-batch-b', '第二批附件', 'batch-b')
    const batchFor = (record: typeof first) => ({
      batchId: record.feishuBatchId,
      archiveStatus: 'active' as const,
      totalCount: 1,
      completedCount: 0,
      allCompleted: false,
      canFinalize: false,
      attachments: [{ case: record, attachmentIndex: 1, completionStatus: 'pending' as const, completedAt: '', completedLayersRevision: 0 }],
    })
    let resolveBatchA: ((response: Response) => void) | undefined
    const fetchMock = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return Promise.resolve(jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [first, second] }))
      if (path.endsWith('/api/feishu/batches/batch-a') && (!init?.method || init.method === 'GET')) {
        return new Promise<Response>((resolve) => { resolveBatchA = resolve })
      }
      if (path.endsWith('/api/feishu/batches/batch-b') && (!init?.method || init.method === 'GET')) return Promise.resolve(jsonResponse({ batch: batchFor(second) }))
      return Promise.resolve(jsonResponse({ message: `unexpected ${path}` }, 404))
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 第一批附件' }))
    await waitFor(() => expect(resolveBatchA).toBeTypeOf('function'))
    fireEvent.click(screen.getByRole('button', { name: '收件箱' }))
    fireEvent.click(await screen.findByRole('button', { name: '开始用印 第二批附件' }))
    expect(await screen.findByRole('tab', { name: /附件 1.*第二批附件/ })).toBeInTheDocument()

    act(() => resolveBatchA?.(jsonResponse({ batch: batchFor(first) })))
    await waitFor(() => expect(screen.queryByRole('tab', { name: /第一批附件/ })).not.toBeInTheDocument())
    expect(screen.getByRole('tab', { name: /附件 1.*第二批附件/ })).toBeInTheDocument()
  })

  it('keeps a saved attachment safely pending when its batch refresh fails', async () => {
    const feishuCase = {
      ...bootstrap.cases[0],
      title: '刷新失败附件',
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: 'instance-refresh',
      feishuBatchId: 'batch-refresh',
      allowedStampAssetIds: ['asset-stamp'],
      sourceFileName: '刷新失败附件.pdf',
      pageCount: 1,
      layersRevision: 3,
    }
    const completedBatch = {
      batchId: 'batch-refresh', archiveStatus: 'active' as const, totalCount: 1, completedCount: 1, allCompleted: true, canFinalize: true,
      attachments: [{ case: feishuCase, attachmentIndex: 1, completionStatus: 'completed' as const, completedAt: '2026-09-01T00:00:00.000Z', completedLayersRevision: 3 }],
    }
    let batchReads = 0
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) return jsonResponse({ ...bootstrap, manualCaseCreationEnabled: false, cases: [feishuCase] })
      if (path.endsWith('/api/feishu/batches/batch-refresh') && (!init?.method || init.method === 'GET')) {
        batchReads += 1
        return batchReads === 1 ? jsonResponse({ batch: completedBatch }) : jsonResponse({ message: '网络暂不可用' }, 503)
      }
      if (path.endsWith('/api/cases/case-1/layers') && init?.method === 'PUT') return jsonResponse({ case: { ...feishuCase, layersRevision: 4 } })
      return jsonResponse({ message: `unexpected ${path}` }, 404)
    })
    vi.stubGlobal('fetch', fetchMock)

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 刷新失败附件' }))
    await screen.findByRole('tab', { name: /附件 1.*刷新失败附件/ })
    expect(screen.getByRole('button', { name: '批量归档并输出 1 个 PDF' })).toBeEnabled()
    fireEvent.click(screen.getByRole('button', { name: '添加普通章 合同专用章' }))
    fireEvent.click(screen.getByRole('button', { name: '保存当前附件' }))

    await waitFor(() => expect(screen.getAllByText('已完成 0 / 1 个附件').length).toBeGreaterThan(0))
    expect(screen.getByRole('button', { name: '批量归档并输出 1 个 PDF' })).toBeDisabled()
  })

  it('keeps separate consecutive groups when a Feishu approval specifies multiple stamps', async () => {
    const alternateStamp = {
      ...bootstrap.assets[0],
      id: 'asset-version-finance-stamp',
      assetId: 'asset-finance-stamp',
      name: '财务专用章',
      imageHash: 'hash-finance-stamp',
    }
    const feishuCase = {
      ...bootstrap.cases[0],
      title: '双章采购合同',
      sealReason: '审批指定合同章和财务章',
      status: 'ready' as const,
      source: 'feishu' as const,
      companyName: '万汇公司',
      companyFolderId: 'folder-wanhui',
      feishuConnectionId: 'tenant-a',
      feishuInstanceCode: 'instance-2',
      feishuBatchId: 'batch-2',
      allowedStampAssetIds: ['asset-stamp', 'asset-finance-stamp'],
      sourceFileName: '双章合同.pdf',
      pageCount: 2,
      layers: [],
      oaExternalRef: 'instance-2',
    }
    vi.mocked(fetch).mockResolvedValue(jsonResponse({
      ...bootstrap,
      assets: [...bootstrap.assets, alternateStamp],
      manualCaseCreationEnabled: false,
      cases: [feishuCase],
    }))

    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '开始用印 双章采购合同' }))
    fireEvent.click(await screen.findByRole('button', { name: '报告两页预览' }))
    fireEvent.click(screen.getByRole('button', { name: '添加骑缝章 合同专用章' }))
    fireEvent.click(screen.getByRole('button', { name: '添加骑缝章 财务专用章' }))

    expect(await screen.findByLabelText('图层数量')).toHaveTextContent('4')
  })

  it('uses shared state components for compact Seal loading and empty displays', () => {
    for (const component of ['EmptyState', 'FullscreenState', 'LoadingState']) {
      expect(appSource).toMatch(new RegExp(`import\\s*\\{[^}]*\\b${component}\\b[^}]*\\}\\s*from\\s*['"]@trada/ui/states['"]`))
    }
    expect(appSource).toContain('<LoadingState message="Seal 正在加载..." />')
    expect(appSource).toContain('<EmptyState className="asset-list-empty" title={null} message="当前文件夹暂无印章。" />')
    expect(pdfWorkspaceSource).toContain("import { EmptyState, ErrorState } from '@trada/ui/states'")
    expect(pdfWorkspaceSource).toContain('className="pdf-empty-state"')
  })

  it('removes the desktop app switcher from focus order while the sidebar is collapsed', async () => {
    const user = userEvent.setup()
    const { container } = render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    expect(container.querySelector('.sidebar-app-switch')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '收起导航' }))

    expect(container.querySelector('.sidebar-app-switch')).not.toBeInTheDocument()
    expect(screen.queryByText('切换软件')).not.toBeInTheDocument()
  })

  it('uses shared confirmation and z-index layers and splits the heavy PDF vendor path', () => {
    expect(appSource).toContain('useConfirmDialog')
    expect(appSource).not.toContain('window.confirm(')
    expect(appSource).toContain('<Modal className="asset-modal"')
    expect(appSource).not.toContain('asset-modal-backdrop')
    expect(appStyles).not.toContain('.asset-modal-backdrop')
    expect(viteConfigSource).toContain('pdfjs-dist')
  })

  it('uses the shared Modal focus lifecycle for both asset editors', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    await user.click(screen.getByRole('button', { name: '印章库' }))

    const folderOpener = screen.getByRole('button', { name: '新增文件夹' })
    await user.click(folderOpener)
    const folderDialog = screen.getByRole('dialog', { name: '新增文件夹' })
    expect(within(folderDialog).getByLabelText('文件夹名称')).toHaveFocus()
    const createFolder = within(folderDialog).getByRole('button', { name: '创建文件夹' })
    createFolder.focus()
    await user.tab()
    expect(within(folderDialog).getByRole('button', { name: '关闭弹窗' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '新增文件夹' })).not.toBeInTheDocument()
    expect(folderOpener).toHaveFocus()

    const stampOpener = screen.getByRole('button', { name: '新增印章' })
    await user.click(stampOpener)
    const stampDialog = screen.getByRole('dialog', { name: '新增印章' })
    expect(within(stampDialog).getByLabelText('印章名称')).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '新增印章' })).not.toBeInTheDocument()
    expect(stampOpener).toHaveFocus()
  })

  it('keeps PDF preview controls in a narrow floating right-side tool rail and reserves stable preview height', () => {
    expect(appStyles).toContain('.pdf-panel {\n  min-width: 0;\n  min-height: 0;\n  display: grid;')
    expect(appStyles).toContain('grid-template-rows: auto auto minmax(0, 1fr);')
    expect(appStyles).toContain('height: clamp(560px, calc(100dvh - 128px), 960px);')
    expect(appStyles).toContain('.pdf-workspace {\n  position: relative;\n  --pdf-thumbnail-strip-width: 62px;\n  --pdf-toolbar-rail-width: 44px;')
    expect(appStyles).toContain('min-height: 0;\n  height: 100%;\n  display: grid;')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(appStyles).toContain('padding: 8px calc(var(--pdf-toolbar-rail-width) + 20px) 8px 8px;')
    expect(appStyles).toContain('.pdf-workspace-toolbar {\n  position: absolute;')
    expect(appStyles).toContain('right: 12px;')
    expect(appStyles).toContain('width: var(--pdf-toolbar-rail-width);')
    expect(appStyles).toContain('display: flex;')
    expect(appStyles).toContain('flex-direction: column;')
    expect(appStyles).toContain('.pdf-workspace-toolbar__group {\n  min-width: 0;\n  display: grid;\n  grid-template-columns: 1fr;')
    expect(appStyles).toContain('justify-items: center;')
    expect(appStyles).toContain('border-radius: 7px;')
    expect(appStyles).toContain('background: color-mix(in srgb, var(--color-surface) 82%, white);')
    expect(appStyles).toContain('.pdf-workspace-toolbar__section-label')
    expect(appStyles).toContain('.pdf-workspace-toolbar__group--consecutive')
    expect(appStyles).toContain('.pdf-workspace__body {\n  height: 100%;\n  min-height: 0;\n  display: grid;')
    expect(appStyles).toContain('grid-template-columns: var(--pdf-thumbnail-strip-width) minmax(0, 1fr);')
    expect(appStyles).toContain('.pdf-workspace--thumbnails-collapsed .pdf-workspace__body')
    expect(appStyles).toContain('grid-template-columns: 36px minmax(0, 1fr);')
    expect(appStyles).toContain('.pdf-page-scroll-shell {\n  min-width: 0;\n  height: 100%;\n  max-height: 100%;')
    expect(appStyles).toContain('.pdf-page-scroll {\n  min-width: 0;\n  height: 100%;\n  max-height: 100%;\n  overflow-x: auto;')
    expect(pdfWorkspaceSource).toContain("import { ScrollArea } from '@trada/ui/scrollArea'")
    expect(pdfWorkspaceSource).toContain('autoHideDelay={800}')
    expect(appStyles).toContain('.pdf-page-thumbnails__resize {\n  position: absolute;\n  top: 0;\n  right: 0;')
    expect(appStyles).not.toContain('minmax(132px, 148px)')
    expect(appStyles).not.toContain('grid-template-rows: repeat(3, auto);')
    expect(appStyles).not.toContain('border-bottom: 1px solid color-mix(in srgb, var(--color-border-medium) 72%, transparent);')
    expect(pdfWorkspaceSource).not.toContain('ResizeObserver')
    expect(pdfWorkspaceSource).not.toContain('scrollAreaWidth')
    expect(pdfWorkspaceSource).not.toContain('showScrollbarsBriefly')
    expect(appStyles).not.toContain('scrollbar-gutter')
    expect(appStyles).not.toContain('pdf-workspace--scrollbars-visible')
    expect(appStyles).not.toContain('.pdf-preview-toolbar')
    expect(appStyles).not.toContain('padding-top: 48px;')
    expect(appStyles).not.toContain('bottom: 14px;')
  })

  it('puts PDF preview on the left and operation details on the right without records in the workbench', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '工作台' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /正式提交并归档/ })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '保存草稿' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存图层' })).not.toBeInTheDocument()
    expect(screen.queryByText('所有印章、签名、日期和骑缝章都在预览页内操作。')).not.toBeInTheDocument()

    const workbench = screen.getByRole('region', { name: 'Seal 工作台' })
    const preview = within(workbench).getByRole('region', { name: 'PDF 预览用印' })
    const sidePanel = within(workbench).getByRole('complementary', { name: '操作细节' })
    expect(preview.compareDocumentPosition(sidePanel) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    expect(within(sidePanel).queryByRole('heading', { name: '操作日志' })).not.toBeInTheDocument()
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
    expect(within(footer as HTMLElement).getByText('管理员 · 备注：用印管理员')).toBeInTheDocument()
  })

  it.each(['admin', ' ADMIN ', '管理员', '平台管理员', '  '])('suppresses redundant sidebar role remark %j', async (remark) => {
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
    expect(footer).not.toHaveTextContent('备注：')
    expect(within(footer as HTMLElement).getByText('管理员')).toBeInTheDocument()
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
    expect(within(footer as HTMLElement).getByText('用印员 · 备注：资产协作')).toBeInTheDocument()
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
    expect(screen.queryByRole('heading', { name: 'Seal 无法打开' })).not.toBeInTheDocument()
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
      expect(dialog).toHaveTextContent('登录已过期，可能因超过 1 小时没有操作或已在其他标签页退出')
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
        fireEvent.click(screen.getByRole('menuitem', { name: '退出到登录页' }))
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

    expect(await screen.findByRole('heading', { name: 'Seal 无法打开' })).toBeInTheDocument()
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

    fireEvent.click(await screen.findByRole('button', { name: '操作日志' }))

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
    expect(within(archiveTable).getByText('印章：合同专用章 · 普通章 1处 · 骑缝章 1组（6页）')).toBeInTheDocument()
    expect(within(archiveTable).queryByText(/×7/)).not.toBeInTheDocument()
    expect(within(archiveTable).getByText(/2026\/06\/18/)).toBeInTheDocument()
    expect(within(archiveTable).queryByText('2026-06-18T01:00:00.000Z')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '草稿箱' }))
    expect(await screen.findByRole('button', { name: '继续编辑 客户年度采购协议' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /正式提交并归档/ })).not.toBeInTheDocument()
    const draftTable = screen.getByRole('table')
    expect(within(draftTable).getByText(/2026\/06\/18/)).toBeInTheDocument()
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

    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '请先填写用印标题与事由', tone: 'error' })))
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
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('menuitem', { name: '退出到登录页' }))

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
    fireEvent.click(screen.getByRole('menuitem', { name: '退出到登录页' }))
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
    fireEvent.click(screen.getByRole('menuitem', { name: '退出到登录页' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('退出失败')
    expect(alert).toHaveTextContent('PassAuth 暂时不可用')
    expect(screen.getByRole('heading', { name: '工作台' })).toBeInTheDocument()

    fireEvent.click(within(alert).getByRole('button', { name: '重试退出' }))
    await waitFor(() => expect(logoutAttempts).toBe(2))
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
    expect(within(screen.getByLabelText('合同章 A 素材卡片')).getByText(/启用/)).toBeInTheDocument()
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

    const dialog = await screen.findByRole('dialog', { name: '管理图片 · 合同专用章' })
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
    expect(screen.queryByRole('dialog', { name: '管理图片 · 合同专用章' })).not.toBeInTheDocument()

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
    const dialog = await screen.findByRole('dialog', { name: '管理图片 · 合同专用章' })
    fireEvent.click(within(dialog).getByRole('button', { name: '恢复上次裁剪' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/assets/asset-version-stamp-cropped/image-settings/restore-crop',
      expect.objectContaining({ method: 'POST' }),
    ))
    expect(screen.queryByRole('dialog', { name: '管理图片 · 合同专用章' })).not.toBeInTheDocument()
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
    expect(within(navigation).getByRole('button', { name: '飞书集成' })).toBeDisabled()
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
    expect(screen.getByRole('button', { name: '飞书集成' })).toBeDisabled()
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

  it('lets Seal admins configure Feishu fields, company stamp matrices, and Trada user links', async () => {
    const toastEvents = collectToastEvents()
    const connection = {
      id: 'tenant-a', name: '主体 A 飞书', appId: 'cli-a', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: 'tenant-a', approvalCode: 'approval-1',
      oauthRedirectUrl: 'https://example.com/trada/seal/api/integrations/feishu/tenant-a/oauth/callback',
      enabled: true, updatedAt: '', connectionUpdatedAt: '2026-01-01T00:00:00.000Z',
      fields: { company: 'company-widget', stampTypes: 'stamp-widget', reason: 'reason-widget', attachments: 'files-widget', title: 'title-widget' },
      companyOptions: { company_a: { companyName: '万汇公司', folderId: 'folder-wanhui' } },
      stampMappings: {
        company_a: {
          contract: { assetId: 'asset-stamp', stampName: '合同专用章' },
          finance: { assetId: 'asset-stamp', stampName: '财务专用章' },
        },
      },
    }
    const secondConnection = {
      ...connection,
      id: 'tenant-b', name: '主体 B 飞书', appId: 'cli-b', tenantKey: 'tenant-b', approvalCode: 'approval-2',
      oauthRedirectUrl: 'https://example.com/trada/seal/api/integrations/feishu/tenant-b/oauth/callback',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) {
        return jsonResponse({
          connections: [connection, secondConnection],
          identityLinks: [{
            id: 'link-1', connectionId: 'tenant-a', feishuUserId: 'u-1', feishuUserName: '飞书经办人',
            authUserId: 'auth-user-1', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
          }, {
            id: 'link-2', connectionId: 'tenant-b', feishuUserId: 'u-2', feishuUserName: '第二租户用户',
            authUserId: 'auth-user-2', createdAt: '2026-01-01T00:00:00.000Z', updatedAt: '2026-01-01T00:00:00.000Z',
          }],
          profiles: [
            { authUserId: 'auth-user-1', username: 'junyu', displayName: 'Junyu', role: 'admin', status: 'active', feishuCaseEligible: true },
            { authUserId: 'auth-user-2', username: 'second', displayName: 'Second', role: 'operator', status: 'active', feishuCaseEligible: true },
          ],
        })
      }
      if (path.includes('/api/feishu/admin/connections/tenant-a/approval-options')) {
        return jsonResponse({ controls: [
          { id: 'company-widget', name: '公司主体', type: 'radioV2', options: [{ id: 'company_a', label: '万汇公司' }] },
          {
            id: 'stamp-widget',
            name: '印章类型',
            type: 'checkboxV2',
            options: [
              { id: 'contract', label: '合同专用章' },
              { id: 'company', label: '公章' },
              { id: 'finance', label: '财务专用章' },
              { id: 'legal', label: '法定代表人章' },
              { id: 'invoice', label: '发票专用章' },
            ],
          },
          { id: 'reason-widget', name: '用印事由', type: 'textarea', options: [] },
          { id: 'files-widget', name: '附件', type: 'attachmentV2', options: [] },
          { id: 'title-widget', name: '用印标题', type: 'input', options: [] },
          { id: 'new-files-widget', name: '新版附件', type: 'attachmentV2', options: [] },
        ] })
      }
      if (path.includes('/api/feishu/admin/connections/tenant-a/mapping') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as { fields: typeof connection.fields }
        return jsonResponse({ connection: { ...connection, fields: body.fields, updatedAt: '2026-07-18T00:00:00.000Z' } })
      }
      if (path.includes('/api/feishu/identity-links') && init?.method === 'PUT') {
        return jsonResponse({ link: {
          id: 'link-new', connectionId: 'tenant-a', feishuUserId: 'u-new', feishuUserName: '新飞书用户',
          authUserId: 'auth-user-1', createdAt: '2026-07-18T00:00:00.000Z', updatedAt: '2026-07-18T00:00:00.000Z',
        } })
      }
      return jsonResponse({
        ...bootstrap,
        currentUser: {
          ...bootstrap.currentUser,
          effectivePermissionKeys: [...(bootstrap.currentUser.effectivePermissionKeys ?? []), 'page.feishu.manage'],
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '飞书集成' }))
    expect(await screen.findByRole('heading', { name: '飞书集成' })).toBeInTheDocument()
    expect(await screen.findByLabelText('已配置 2 个飞书连接')).toBeInTheDocument()
    fireEvent.focus(screen.getByRole('button', { name: '飞书连接说明' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('一个 Seal 可以连接多个飞书租户；每个连接分别维护审批字段、公司印章和用户匹配。')
    fireEvent.click(screen.getAllByRole('button', { name: '配置' })[0])
    expect(await screen.findByRole('dialog', { name: '配置飞书连接 · 主体 A 飞书' })).toBeInTheDocument()
    await waitFor(() => expect(screen.getByLabelText('公司主体控件')).toHaveTextContent('公司主体'))
    expect(screen.getByLabelText('飞书公司主体')).toHaveTextContent('万汇公司')
    expect(screen.queryByLabelText('飞书公司选项 ID')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('公司名称')).not.toBeInTheDocument()
    expect(await screen.findByText('已读取“印章类型”的 5 个选项')).toBeInTheDocument()
    expect(screen.queryByLabelText('飞书印章选项 ID')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText('飞书印章选项')[0]).toHaveValue('contract')
    expect(screen.getAllByLabelText('Seal 印章')[0]).toHaveValue('asset-stamp')
    expect(screen.getByText('飞书经办人')).toBeInTheDocument()
    expect(screen.queryByText('第二租户用户')).not.toBeInTheDocument()
    expect(screen.getAllByText('Junyu（junyu）').length).toBeGreaterThan(0)

    fireEvent.change(screen.getByLabelText('飞书用户 ID'), { target: { value: 'u-new' } })
    fireEvent.change(screen.getByLabelText('飞书用户名称'), { target: { value: '新飞书用户' } })
    fireEvent.click(screen.getByRole('button', { name: '保存用户匹配' }))
    expect(await screen.findByText('新飞书用户')).toBeInTheDocument()
    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '飞书用户匹配已保存。', tone: 'success' })))

    fireEvent.click(screen.getByLabelText('附件控件'))
    fireEvent.click(await screen.findByRole('option', { name: '新版附件' }))
    fireEvent.click(screen.getByLabelText('财务专用章'))
    fireEvent.click(screen.getByLabelText('法定代表人章'))
    fireEvent.click(screen.getByLabelText('发票专用章'))
    const saveMappingButton = screen.getByRole('button', { name: '保存字段及印章映射' })
    fireEvent.click(saveMappingButton)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/admin/connections/tenant-a/mapping',
      expect.objectContaining({ method: 'PUT', body: expect.stringContaining('new-files-widget') }),
    ))
    const mappingRequest = fetchMock.mock.calls.find(([input, init]) =>
      String(input).includes('/api/feishu/admin/connections/tenant-a/mapping') && init?.method === 'PUT',
    )
    const mappingPayload = JSON.parse(String(mappingRequest?.[1]?.body)) as {
      ignoredStampOptionIds: string[]
      stampMappings: Record<string, Record<string, unknown>>
    }
    expect(mappingPayload.ignoredStampOptionIds).toEqual(['finance', 'legal', 'invoice'])
    expect(Object.keys(mappingPayload.stampMappings.company_a ?? {})).toEqual(['contract'])
    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '飞书审批字段及印章映射已保存。', tone: 'success' })))
    await waitFor(() => expect(saveMappingButton).toBeEnabled())

    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-unsaved' } })
    expect(screen.getByLabelText('App ID')).toHaveValue('cli-unsaved')
    fireEvent.click(screen.getByRole('button', { name: '印章库' }))
    const discardDialog = await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })
    fireEvent.click(within(discardDialog).getByRole('button', { name: '放弃修改并离开' }))
    expect(await screen.findByRole('heading', { name: '印章库' })).toBeInTheDocument()
  })

  it('lets Seal admins explicitly add and validate a Feishu connection', async () => {
    const toastEvents = collectToastEvents()
    const eligibleProfile = {
      authUserId: 'auth-user-operator', username: 'operator', displayName: 'Operator',
      role: 'operator', status: 'active', feishuCaseEligible: true,
    }
    const configuredConnection = {
      id: 'tenant-b', name: '主体 B 飞书', appId: 'cli-b', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: 'tenant-b', approvalCode: 'approval-b',
      oauthRedirectUrl: 'https://example.com/trada/seal/api/integrations/feishu/tenant-b/oauth/callback',
      enabled: true, fields: {}, companyOptions: {}, stampMappings: {}, updatedAt: '',
      connectionUpdatedAt: '2026-07-18T00:00:00.000Z',
    }
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) {
        return jsonResponse({ connections: [], identityLinks: [], profiles: [eligibleProfile] })
      }
      if (path.includes('/api/feishu/admin/connections/tenant-b') && init?.method === 'PUT') {
        return jsonResponse({ connection: configuredConnection })
      }
      if (path.includes('/api/feishu/identity-links') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as {
          connectionId: string
          feishuUserId: string
          feishuUserName: string
          authUserId: string
        }
        return jsonResponse({ link: {
          id: 'link-tenant-b', ...body,
          createdAt: '2026-07-18T00:00:00.000Z', updatedAt: '2026-07-18T00:00:00.000Z',
        } })
      }
      return jsonResponse({
        ...bootstrap,
        currentUser: {
          ...bootstrap.currentUser,
          effectivePermissionKeys: [...(bootstrap.currentUser.effectivePermissionKeys ?? []), 'page.feishu.manage'],
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '飞书集成' }))
    await screen.findByRole('heading', { name: '飞书集成' })
    expect(await screen.findByLabelText('已配置 0 个飞书连接')).toBeInTheDocument()
    expect(screen.getByText('尚未配置飞书连接')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新建连接' }))
    expect(await screen.findByRole('dialog', { name: '新建飞书连接' })).toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('连接 ID'), { target: { value: 'tenant-b' } })
    fireEvent.change(screen.getByLabelText('连接名称'), { target: { value: '主体 B 飞书' } })
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-b' } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'app-secret-b' } })
    fireEvent.change(screen.getByLabelText('Verification Token'), { target: { value: 'verify-token-b' } })
    fireEvent.change(screen.getByLabelText('审批定义 Code'), { target: { value: 'approval-b' } })
    fireEvent.change(screen.getByLabelText('OAuth 回调地址'), { target: { value: configuredConnection.oauthRedirectUrl } })
    fireEvent.click(screen.getByRole('button', { name: '验证并继续配置' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/admin/connections/tenant-b',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('app-secret-b'),
      }),
    ))
    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '飞书连接已验证并保存。', tone: 'success' })))
    expect(await screen.findByLabelText('公司主体控件')).toBeInTheDocument()
    expect(screen.getByLabelText('附件控件')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '6. 账号绑定纠错（管理员）' })).toBeInTheDocument()
    expect(screen.getByText(/飞书事件回调地址：.*tenant-b\/events/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('飞书用户 ID'), { target: { value: 'user-tenant-b' } })
    fireEvent.change(screen.getByLabelText('飞书用户名称'), { target: { value: '第二企业用户' } })
    const saveIdentityButton = screen.getByRole('button', { name: '保存用户匹配' })
    expect(saveIdentityButton).toBeEnabled()
    fireEvent.click(saveIdentityButton)

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/identity-links',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({
          connectionId: 'tenant-b',
          feishuUserId: 'user-tenant-b',
          feishuUserName: '第二企业用户',
          authUserId: eligibleProfile.authUserId,
        }),
      }),
    ))
  })

  it('auto-saves a new Feishu connection draft every 10 seconds and restores it without exposing secrets', async () => {
    const restoredDraft = {
      id: 'tenant-draft', name: '草稿租户', appId: 'cli-draft', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      updatedAt: '2026-07-18T06:00:00.000Z',
    }
    let connectionDraft: typeof restoredDraft | null = null
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) {
        return jsonResponse({ connections: [], connectionDraft, identityLinks: [], profiles: [] })
      }
      if (path.includes('/api/feishu/admin/connection-draft') && init?.method === 'PUT') {
        connectionDraft = restoredDraft
        return jsonResponse({ draft: restoredDraft })
      }
      return jsonResponse({
        ...bootstrap,
        currentUser: {
          ...bootstrap.currentUser,
          effectivePermissionKeys: [...(bootstrap.currentUser.effectivePermissionKeys ?? []), 'page.feishu.manage'],
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const firstRender = render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '飞书集成' }))
    await screen.findByRole('heading', { name: '飞书集成' })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '新建连接' }))
    fireEvent.change(screen.getByLabelText('连接 ID'), { target: { value: 'tenant-draft' } })
    fireEvent.change(screen.getByLabelText('连接名称'), { target: { value: '草稿租户' } })
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-draft' } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'draft-app-secret' } })
    fireEvent.change(screen.getByLabelText('Verification Token'), { target: { value: 'draft-verification-token' } })
    expect(screen.getByText('已修改，将在 10 秒内自动保存草稿。')).toBeInTheDocument()

    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    vi.useRealTimers()
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/admin/connection-draft',
      expect.objectContaining({ method: 'PUT', body: expect.stringContaining('draft-app-secret') }),
    ))
    expect(await screen.findByText(/草稿已自动保存/)).toBeInTheDocument()

    firstRender.unmount()
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '飞书集成' }))
    await screen.findByRole('heading', { name: '飞书集成' })
    fireEvent.click(screen.getByRole('button', { name: '新建连接' }))
    expect(await screen.findByText(/已恢复上次草稿/)).toBeInTheDocument()
    expect(screen.getByLabelText('连接 ID')).toHaveValue('tenant-draft')
    expect(screen.getByLabelText('App Secret')).toHaveValue('')
    expect(screen.getByLabelText('App Secret')).toHaveAttribute('placeholder', '已安全保存；留空保持不变')
  })

  it('saves edits made during an in-flight Feishu draft save before logging out', async () => {
    const firstDraft = {
      id: 'tenant-first-save', name: '', appId: '', appSecretConfigured: false,
      verificationTokenConfigured: false, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      updatedAt: '2026-07-18T05:59:50.000Z',
    }
    const savedDraft = {
      id: 'tenant-before-logout', name: '', appId: '', appSecretConfigured: false,
      verificationTokenConfigured: false, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      updatedAt: '2026-07-18T06:00:00.000Z',
    }
    let draftSaveCount = 0
    let resolveFirstDraft!: (response: Response) => void
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) {
        return jsonResponse({ connections: [], connectionDraft: null, identityLinks: [], profiles: [] })
      }
      if (path.includes('/api/feishu/admin/connection-draft') && init?.method === 'PUT') {
        draftSaveCount += 1
        if (draftSaveCount === 1) {
          return new Promise<Response>((resolve) => {
            resolveFirstDraft = resolve
          })
        }
        return jsonResponse({ draft: savedDraft })
      }
      if (path === '/trada/passauth/api/auth/logout') {
        return new Promise<Response>(() => undefined)
      }
      return jsonResponse({
        ...bootstrap,
        currentUser: {
          ...bootstrap.currentUser,
          effectivePermissionKeys: [...(bootstrap.currentUser.effectivePermissionKeys ?? []), 'page.feishu.manage'],
        },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)

    fireEvent.click(await screen.findByRole('button', { name: '飞书集成' }))
    await screen.findByRole('heading', { name: '飞书集成' })
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '新建连接' }))
    fireEvent.change(screen.getByLabelText('连接 ID'), { target: { value: 'tenant-first-save' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    vi.useRealTimers()
    expect(draftSaveCount).toBe(1)
    fireEvent.change(screen.getByLabelText('连接 ID'), { target: { value: 'tenant-before-logout' } })
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出到登录页' }))
    expect(fetchMock).not.toHaveBeenCalledWith(
      '/trada/passauth/api/auth/logout',
      expect.anything(),
    )

    await act(async () => {
      resolveFirstDraft(jsonResponse({ draft: firstDraft }))
    })

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/seal/api/feishu/admin/connection-draft',
      expect.objectContaining({ method: 'PUT', body: expect.stringContaining('tenant-before-logout') }),
    ))
    expect(draftSaveCount).toBe(2)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(
      '/trada/passauth/api/auth/logout',
      expect.objectContaining({ method: 'POST' }),
    ))
    const paths = fetchMock.mock.calls.map(([input]) => String(input))
    expect(paths.indexOf('/trada/seal/api/feishu/admin/connection-draft'))
      .toBeLessThan(paths.indexOf('/trada/passauth/api/auth/logout'))
  })
})
