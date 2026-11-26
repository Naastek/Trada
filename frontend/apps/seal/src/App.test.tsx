import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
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
import { createBootstrap, createToastEventCleanupBucket, jsonResponse, appSource, appStyles, pdfWorkspaceSource, viteConfigSource, openDraft } from '../tests/fixtures/appTestFixtures'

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

  it('opens existing personal Feishu bindings from the shared settings link without rebinding', async () => {
    window.history.replaceState(null, '', '/trada/seal/?feishuAccount=1&keep=preserved')
    render(<App />)
    expect(await screen.findByRole('dialog', { name: '飞书账号' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('feishuAccount')).toBe(false)
    expect(new URLSearchParams(window.location.search).get('keep')).toBe('preserved')
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false)
  })

  it('opens the shared identity dialog from a pending Seal binding without leaving the current workspace', async () => {
    const current={...bootstrap,feishuConnections:[{id:'tenant-a',name:'主体 A 飞书'}],feishuBindings:[{connectionId:'tenant-a',connectionName:'主体 A 飞书',status:'pending' as const,feishuUserName:'',updatedAt:''}]}
    const fetchMock=vi.fn(async(input:RequestInfo|URL)=>{
      const path=String(input)
      if(path.endsWith('/auth/me'))return jsonResponse({account:{status:'active',grants:[{moduleKey:'seal',enabled:true}]}})
      if(path.endsWith('/passauth/feishu-identities'))return jsonResponse({enabled:true,connections:[{module:'seal',connectionId:'tenant-a',tenantKey:'org-a',name:'主体 A 飞书',enabled:true}],identities:[]})
      if(path.endsWith('/identity-connections'))return jsonResponse({enabled:true,connections:[{connectionId:'tenant-a',selfBindAllowed:true}]})
      return jsonResponse(current)
    })
    vi.stubGlobal('fetch',fetchMock)
    window.history.replaceState(null,'','/trada/seal/?view=workbench&draft=synthetic')
    render(<App />)
    const old=await screen.findByRole('dialog',{name:'绑定飞书账号'})
    fireEvent.click(within(old).getByRole('button',{name:'绑定飞书'}))
    expect(await screen.findByRole('dialog',{name:'飞书设置'})).toBeInTheDocument()
    expect(screen.queryByRole('dialog',{name:'绑定飞书账号'})).not.toBeInTheDocument()
    expect(window.location.pathname+window.location.search).toBe('/trada/seal/?view=workbench&draft=synthetic')
    expect(fetchMock.mock.calls.some(([input])=>String(input).includes('/api/feishu/connections/tenant-a/bind'))).toBe(false)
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
    await waitFor(() => expect(screen.getByLabelText('当前纸张尺寸')).toHaveTextContent('A4，210 × 297mm'))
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
    expect(appSource).toContain('colSpan={editing ? 5 : 4}')
    expect(appSource).toContain('{editing ? <th>操作</th> : null}')
    expect(appSource).toContain('title="当前连接暂无绑定"')
  })

  it('routes transient Seal feedback through the shared toast seam', () => {
    expect(appSource).toContain('<ToastMessage dispatch={dispatchToast} message={error} tone="error" />')
    expect(appSource).not.toContain('feishuSaveSuccess')
    expect(appSource).not.toContain('className="error-banner"')
    expect(appStyles).not.toContain('feishu-save-success-modal')
    expect(appStyles).not.toContain('.error-banner')
  })

  it('requires a first-login decision for each connection and opens personal settings without leaving the workspace', async () => {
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
    const authorize = vi.fn()
    const popup = { closed: false, close: vi.fn(), location: { assign: authorize } } as unknown as Window
    vi.spyOn(window, 'open').mockReturnValue(popup)
    const connected = vi.fn()
    window.addEventListener('trada:feishu-identity-changed', connected)
    toastEventCleanups.push(() => window.removeEventListener('trada:feishu-identity-changed', connected))
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path === '/trada/passauth/api/auth/me') return jsonResponse({ account: { id: 'auth-user-1', status: 'active', grants: [{ moduleKey: 'seal', enabled: true }] } })
      if (path === '/trada/passauth/api/passauth/feishu-identities') return jsonResponse({ enabled: false, connections: [], identities: [] })
      if (path === '/trada/seal/api/identity-connections') return jsonResponse({ enabled: false, connections: bindingBootstrap.feishuConnections!.map(connection => ({ connectionId: connection.id, name: connection.name, tenantKey: '', enabled: true, selfBindAllowed: true })) })
      if (path.includes('/api/feishu/connections/tenant-a/skip-binding')) {
        bindingBootstrap.feishuBindings![0] = { ...bindingBootstrap.feishuBindings![0], status: 'skipped', updatedAt: '2026-08-04T01:00:00.000Z' }
        return jsonResponse({ binding: bindingBootstrap.feishuBindings![0] })
      }
      if (path.includes('/api/feishu/connections/tenant-b/skip-binding')) {
        bindingBootstrap.feishuBindings![1] = { ...bindingBootstrap.feishuBindings![1], status: 'skipped', updatedAt: '2026-08-04T01:01:00.000Z' }
        return jsonResponse({ binding: bindingBootstrap.feishuBindings![1] })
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

    fireEvent.click(within(tenantB!).getByRole('button', { name: '绑定飞书' }))
    const contextualDialog = await screen.findByRole('dialog', { name: '飞书设置' })
    const targetConnection = (await within(contextualDialog).findByText('主体 B 飞书')).closest('.trada-section__header')
    expect(targetConnection).not.toBeNull()
    const continueBinding = within(targetConnection as HTMLElement).getByRole('button', { name: '连接飞书账号' })
    expect(within(contextualDialog).getByText('主体 A 飞书')).toBeInTheDocument()
    expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/connections/tenant-a/skip-binding', expect.objectContaining({ method: 'POST' }))
    fireEvent.click(continueBinding)
    await waitFor(() => expect(authorize).toHaveBeenCalledWith(new URL('/trada/seal/api/identity-connections/tenant-b/authorize?popup=1', window.location.origin).href))
    bindingBootstrap.feishuBindings![1] = { ...bindingBootstrap.feishuBindings![1], status: 'bound', feishuUserName: '主体 B 经办人' }
    const callback = new MessageEvent('message', { origin: window.location.origin, data: { type: 'trada:feishu-oauth-popup', module: 'seal', connectionId: 'tenant-b', status: 'connected' } })
    Object.defineProperty(callback, 'source', { value: popup })
    act(() => window.dispatchEvent(callback))
    await waitFor(() => expect(connected).toHaveBeenCalledTimes(1))
    expect(connected.mock.calls[0][0].detail).toEqual({ tenantKey: '', module: 'seal' })
    expect(await screen.findByRole('navigation', { name: 'Seal 导航' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '绑定飞书账号' })).not.toBeInTheDocument()
    fireEvent.click(within(contextualDialog).getByRole('button', { name: '关闭弹窗' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument())
    const workspace = await screen.findByRole('navigation', { name: 'Seal 导航' })
    const location = window.location.pathname + window.location.search
    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '飞书设置' }))
    expect(window.open).toHaveBeenCalledWith('/trada/passauth/?view=feishu&integration=personal', '_blank', 'noopener')
    expect(screen.getByRole('navigation', { name: 'Seal 导航' })).toBe(workspace)
    expect(window.location.pathname + window.location.search).toBe(location)
    expect(screen.queryByRole('dialog', { name: '飞书设置' })).not.toBeInTheDocument()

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
      '收件箱', '操作日志', '印章库',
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
    const stampAssetListSource = readFileSync(resolve(__dirname, 'components/StampAssetList.tsx'), 'utf8')
    expect(stampAssetListSource).toContain("import { EmptyState } from '@trada/ui/states'")
    expect(stampAssetListSource).toContain('<EmptyState className="asset-list-empty" title={null} message="当前文件夹暂无印章。" />')
    expect(pdfWorkspaceSource).toContain("import { EmptyState, ErrorState } from '@trada/ui/states'")
    expect(pdfWorkspaceSource).toContain('className="pdf-empty-state"')
  })

  it('keeps the desktop software switch keyboard-accessible when the sidebar is collapsed', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    await user.click(screen.getByRole('button', { name: '收起导航' }))

    const trigger = screen.getByRole('button', { name: '切换软件' })
    expect(screen.queryByText('切换软件')).not.toBeInTheDocument()
    trigger.focus()
    await user.keyboard('{Enter}')
    expect(screen.getByRole('menu', { name: '切换软件' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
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
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)
      if (url.includes('/trada/folio/api/signing-assets')) {
        return jsonResponse({
          actor: {
            authUserId: 'auth-1',
            displayName: '管理员',
            isPlatformAdmin: true,
            canEditStamps: true,
            readonlyPreview: false,
          },
          folders: [],
          owners: [],
          assets: [],
        })
      }
      if (url.includes('/trada/folio/api/bootstrap')) {
        return jsonResponse({ records: [] })
      }
      return baseFetch(input, init)
    })
    render(<App />)

    await screen.findByRole('heading', { name: '工作台' })
    await user.click(screen.getByRole('button', { name: '印章库' }))
    await screen.findByRole('heading', { name: '印章与签名' })

    const folderOpener = await screen.findByRole('button', { name: /新增文件夹/ })
    await user.click(folderOpener)
    const folderDialog = await screen.findByRole('dialog', { name: '新增印章文件夹' })
    expect(within(folderDialog).getByLabelText('文件夹名称')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '新增印章文件夹' })).not.toBeInTheDocument()

    const stampOpener = screen.getByRole('button', { name: /新增印章/ })
    await user.click(stampOpener)
    const stampDialog = await screen.findByRole('dialog', { name: '新增公共印章' })
    expect(within(stampDialog).getByLabelText('印章名称')).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '新增公共印章' })).not.toBeInTheDocument()
  })

  it('keeps PDF preview controls in a narrow floating right-side tool rail and reserves stable preview height', () => {
    expect(appStyles).toContain('.pdf-panel {\n  min-width: 0;\n  min-height: 0;\n  display: grid;')
    expect(appStyles).toContain('grid-template-rows: auto auto minmax(0, 1fr);')
    expect(appStyles).toContain('height: clamp(560px, calc(100dvh - 128px), 960px);')
    expect(appStyles).toContain('.pdf-workspace {\n  position: relative;\n  --pdf-thumbnail-strip-width: 62px;\n  --pdf-toolbar-rail-width: 44px;')
    expect(appStyles).toContain('min-height: 0;\n  height: 100%;\n  display: grid;')
    expect(appStyles).toContain('grid-template-columns: minmax(0, 1fr);')
    expect(appStyles).toContain('padding: 8px calc(var(--pdf-toolbar-rail-width) + 20px) 8px 8px;')
    expect(appStyles).toContain('.pdf-workspace-toolbar-scroll-area {\n  position: absolute;')
    expect(appStyles).toContain('.pdf-workspace-toolbar {\n  height: 100%;\n  min-height: 0;\n  display: flex;')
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


})
