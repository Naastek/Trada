import { FEISHU_EMBED_LEAVE_EVENT } from '../../../integrations/feishuIdentity/navigation'
import { FEISHU_IDENTITY_CHANGED_EVENT } from '../../../integrations/feishuIdentity/identityChanges'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { createRef, useEffect } from 'react'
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
import { FeishuAdminWorkspace, type FeishuAdminWorkspaceHandle } from './workspaces/FeishuAdminWorkspace'
import type { BootstrapPayload } from './api/client'
import { createBootstrap, createToastEventCleanupBucket, jsonResponse } from '../tests/fixtures/appTestFixtures'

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
    window.history.replaceState(null, '', '/trada/seal/?view=feishu&integrationEmbed=1')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    toastEventCleanups.splice(0).forEach((cleanup) => cleanup())
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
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
        return jsonResponse({ connection: { ...connection, ...body, updatedAt: '2026-07-18T00:00:00.000Z' } })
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

    expect(await screen.findByRole('heading', { name: 'Seal 飞书集成' })).toBeInTheDocument()
    expect(await screen.findByLabelText('已配置 2 个飞书连接')).toBeInTheDocument()
    fireEvent.focus(screen.getByRole('button', { name: '飞书连接说明' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('当前统一使用广荟食品飞书连接；在此维护审批字段映射、公司印章和账号绑定管理。')
    fireEvent.click(screen.getByRole('button', { name: '主体 A 飞书' }))
    expect(await screen.findByRole('heading', { name: '主体 A 飞书' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: 'App ID' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存账号绑定' })).not.toBeInTheDocument()
    expect(screen.getAllByText('••••••••')).toHaveLength(2)
    expect(new URLSearchParams(window.location.search).get('connection')).toBe('tenant-a')
    fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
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
    fireEvent.click(screen.getByRole('button', { name: '保存账号绑定' }))
    expect(await screen.findByText('新飞书用户')).toBeInTheDocument()
    await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '账号绑定已保存。', tone: 'success' })))

    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-unsaved-before-mapping' } })
    fireEvent.click(screen.getByLabelText('附件控件'))
    fireEvent.click(await screen.findByRole('option', { name: '新版附件' }))
    fireEvent.click(screen.getByLabelText('财务专用章'))
    fireEvent.click(screen.getByLabelText('法定代表人章'))
    fireEvent.click(screen.getByLabelText('发票专用章'))
    const saveMappingButton = screen.getByRole('button', { name: '保存字段映射' })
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
    await waitFor(() => expect(saveMappingButton).toBeDisabled())

    expect(screen.getByLabelText('App ID')).toHaveValue('cli-unsaved-before-mapping')
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-unsaved' } })
    expect(screen.getByLabelText('App ID')).toHaveValue('cli-unsaved')
    let leaveResult: Promise<boolean> | undefined
    window.dispatchEvent(new CustomEvent(FEISHU_EMBED_LEAVE_EVENT, { detail: { respond: (result: Promise<boolean>) => { leaveResult = result } } }))
    const discardDialog = await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })
    await act(async () => { fireEvent.click(within(discardDialog).getByRole('button', { name: '放弃修改并离开' })); await expect(leaveResult).resolves.toBe(true) })
    await waitFor(() => expect(screen.getByLabelText('App ID')).toHaveValue('cli-a'))
  })

  it.each([false, true])('accepts normalized mapping labels without clearing an unsaved connection draft (draft=%s)', async (hasConnectionDraft) => {
    const connection = {
      id: 'tenant-renamed', name: '改名主体', appId: 'cli-original', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      fields: { company: 'company-widget', stampTypes: 'stamp-widget' },
      companyOptions: { company_a: { companyName: '旧公司名', folderId: 'folder-wanhui' } },
      stampMappings: { company_a: { contract: { assetId: 'asset-stamp', stampName: '旧印章名' } } },
      ignoredStampOptionIds: [], updatedAt: 'mapping-v1', connectionUpdatedAt: 'connection-v1',
    }
    bootstrap.assets.push({ ...bootstrap.assets[0], id: 'new-version', assetId: 'new-stamp', name: '新用印素材' })
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) return jsonResponse({ connections: [connection], identityLinks: [], profiles: [] })
      if (path.includes('/approval-options')) return jsonResponse({ controls: [
        { id: 'company-widget', name: '公司主体', type: 'radioV2', options: [{ id: 'company_a', label: '新公司名' }] },
        { id: 'stamp-widget', name: '印章类型', type: 'checkboxV2', options: [{ id: 'contract', label: '新印章名' }] },
      ] })
      if (path.endsWith('/mapping') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))
        return jsonResponse({ connection: { ...connection, ...body,
          companyOptions: { company_a: { ...body.companyOptions.company_a, companyName: '新公司名' } },
          stampMappings: { company_a: { contract: { ...body.stampMappings.company_a.contract, stampName: '新印章名' } } },
          updatedAt: 'mapping-v2',
        } })
      }
      return jsonResponse({ ...bootstrap, currentUser: { ...bootstrap.currentUser, effectivePermissionKeys: ['page.feishu.manage'] } })
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '改名主体' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    await waitFor(() => expect(screen.getByLabelText('飞书印章选项')).toHaveTextContent('新印章名'))
    if (hasConnectionDraft) fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-unsaved' } })
    fireEvent.click(screen.getByLabelText('Seal 印章'))
    fireEvent.click(await screen.findByRole('option', { name: '新用印素材' }))
    const saveMapping = screen.getByRole('button', { name: '保存字段映射' })
    fireEvent.click(saveMapping)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/admin/connections/tenant-renamed/mapping', expect.objectContaining({ method: 'PUT' })))
    await waitFor(() => expect(saveMapping).toBeDisabled())
    expect(screen.getByLabelText('Seal 印章')).toHaveValue('new-stamp')
    expect(screen.getByLabelText('App ID')).toHaveValue(hasConnectionDraft ? 'cli-unsaved' : 'cli-original')
    fireEvent.click(screen.getByRole('button', { name: '退出编辑' }))
    if (hasConnectionDraft) {
      const dialog = await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })
      fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
      expect(screen.getByLabelText('App ID')).toHaveValue('cli-unsaved')
    } else {
      expect(await screen.findByRole('button', { name: '编辑配置' })).toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    }
  })

  it.each([200, 503])('keeps connection edits and leave protection during an identity refresh (status=%s)', async (refreshStatus) => {
    const toastEvents = collectToastEvents()
    const connection = {
      id: 'tenant-editing', name: '编辑中的主体', appId: 'cli-original', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      fields: {}, companyOptions: {}, stampMappings: {}, updatedAt: '', connectionUpdatedAt: '',
    }
    const payload = { ...bootstrap, currentUser: { ...bootstrap.currentUser, effectivePermissionKeys: ['page.feishu.manage'] } }
    let bootstrapReads = 0
    let resolveRefresh!: (response: Response) => void
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        bootstrapReads += 1
        if (bootstrapReads > 1) return new Promise<Response>((resolve) => { resolveRefresh = resolve })
        return jsonResponse(payload)
      }
      if (path.includes('/api/feishu/admin/configuration')) return jsonResponse({ connections: [connection], identityLinks: [], profiles: [] })
      if (path.includes('/approval-options')) return jsonResponse({ controls: [] })
      return jsonResponse(payload)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑中的主体' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    const appIdInput = screen.getByLabelText('App ID')
    fireEvent.change(appIdInput, { target: { value: 'cli-unsaved' } })
    act(() => { window.dispatchEvent(new Event(FEISHU_IDENTITY_CHANGED_EVENT)) })
    await waitFor(() => expect(bootstrapReads).toBe(2))
    expect(screen.getByLabelText('App ID')).toBe(appIdInput)
    expect(appIdInput).toHaveValue('cli-unsaved')
    await act(async () => { resolveRefresh(jsonResponse(refreshStatus === 200 ? payload : { message: '身份重新读取失败' }, refreshStatus)) })
    if (refreshStatus !== 200) await waitFor(() => expect(toastEvents).toContainEqual(expect.objectContaining({ message: '身份重新读取失败', tone: 'error' })))
    expect(screen.getByLabelText('App ID')).toBe(appIdInput)
    expect(appIdInput).toHaveValue('cli-unsaved')
    expect(screen.getByRole('button', { name: '退出编辑' })).toBeInTheDocument()
    let leaveResult: Promise<boolean> | undefined
    window.dispatchEvent(new CustomEvent(FEISHU_EMBED_LEAVE_EVENT, { detail: { respond: (result: Promise<boolean>) => { leaveResult = result } } }))
    const discard = await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })
    await act(async () => { fireEvent.click(within(discard).getByRole('button', { name: '取消' })); await expect(leaveResult).resolves.toBe(false) })
    expect(screen.getByLabelText('App ID')).toHaveValue('cli-unsaved')
  })

  it('removes the connection editor and sensitive configuration when an identity refresh revokes access', async () => {
    const connection = {
      id: 'tenant-revoked', name: '已撤权主体', appId: 'cli-sensitive', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      fields: {}, companyOptions: {}, stampMappings: {}, updatedAt: '', connectionUpdatedAt: '',
    }
    const payload = { ...bootstrap, currentUser: { ...bootstrap.currentUser, effectivePermissionKeys: ['page.feishu.manage'] } }
    let bootstrapReads = 0
    let resolveRefresh!: (response: Response) => void
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') throw new Error('Unexpected write')
      const path = String(input)
      if (path.endsWith('/api/bootstrap')) {
        bootstrapReads += 1
        return bootstrapReads === 1 ? jsonResponse(payload) : new Promise<Response>((resolve) => { resolveRefresh = resolve })
      }
      if (path.includes('/api/feishu/admin/configuration')) return jsonResponse({ connections: [connection], identityLinks: [], profiles: [] })
      if (path.includes('/approval-options')) return jsonResponse({ controls: [] })
      return jsonResponse(payload)
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '已撤权主体' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    const appIdInput = screen.getByLabelText('App ID')
    fireEvent.change(appIdInput, { target: { value: 'cli-unsaved-sensitive' } })
    act(() => { window.dispatchEvent(new Event(FEISHU_IDENTITY_CHANGED_EVENT)) })
    await waitFor(() => expect(bootstrapReads).toBe(2))
    expect(appIdInput).toBeInTheDocument()
    await act(async () => { resolveRefresh(jsonResponse({ message: '用印访问权限已撤销' }, 403)) })
    expect(await screen.findByRole('heading', { name: '尚未开通 Seal 访问权限' })).toBeInTheDocument()
    expect(screen.getByText('用印访问权限已撤销')).toBeInTheDocument()
    expect(appIdInput).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '飞书集成配置' })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('App Secret')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('Verification Token')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '退出编辑' })).not.toBeInTheDocument()
    expect(screen.queryByDisplayValue('cli-unsaved-sensitive')).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([, init]) => init?.method && init.method !== 'GET')).toBe(false)
  })

  it('restores a connection detail from the URL and protects unsaved identity corrections on return', async () => {
    window.history.replaceState(null, '', '/trada/seal/?view=feishu&integrationEmbed=1&connection=tenant-b')
    const connections = ['a', 'b'].map((suffix) => ({
      id: `tenant-${suffix}`, name: `企业 ${suffix}`, appId: `cli-${suffix}`, appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      fields: {}, companyOptions: {}, stampMappings: {}, updatedAt: '', connectionUpdatedAt: '',
    }))
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method && init.method !== 'GET') throw new Error('Unexpected write')
      const path = String(input)
      if (path.includes('/api/feishu/admin/configuration')) return jsonResponse({ connections, identityLinks: [], profiles: [] })
      if (path.includes('/approval-options')) return jsonResponse({ controls: [] })
      return jsonResponse({ ...bootstrap, currentUser: { ...bootstrap.currentUser, effectivePermissionKeys: ['page.feishu.manage'] } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const view = render(<App />)
    expect(await screen.findByRole('heading', { name: '企业 b' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '账号绑定管理' }))
    expect(screen.getByText('当前连接暂无绑定').closest('td')).toHaveAttribute('colspan', '4')
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/admin/connections/tenant-b/approval-options', expect.anything()))
    let leaveResult: Promise<boolean> | undefined
    window.dispatchEvent(new CustomEvent(FEISHU_EMBED_LEAVE_EVENT, { detail: { respond: (result: Promise<boolean>) => { leaveResult = result } } }))
    await expect(leaveResult).resolves.toBe(true)
    fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
    expect(screen.getByLabelText('App ID')).toHaveValue('cli-b')
    expect(screen.getByText('当前连接暂无绑定').closest('td')).toHaveAttribute('colspan', '5')
    fireEvent.change(screen.getByLabelText('飞书用户 ID'), { target: { value: 'unsaved-user' } })
    fireEvent.click(screen.getByRole('button', { name: '返回连接' }))
    const discard = await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })
    fireEvent.click(within(discard).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText('飞书用户 ID')).toHaveValue('unsaved-user')
    expect(new URLSearchParams(window.location.search).get('connection')).toBe('tenant-b')
    fireEvent.click(screen.getByRole('button', { name: '返回连接' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的飞书配置' })).getByRole('button', { name: '放弃修改并离开' }))
    expect(await screen.findByLabelText('已配置 2 个飞书连接')).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).has('connection')).toBe(false)
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(false)
    fireEvent.click(screen.getByRole('button', { name: '企业 a' }))
    expect(await screen.findByRole('heading', { name: '企业 a' })).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument()
    view.unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '企业 a' })).toBeInTheDocument()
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

    await screen.findByRole('heading', { name: 'Seal 飞书集成' })
    expect(await screen.findByLabelText('已配置 0 个飞书连接')).toBeInTheDocument()
    expect(screen.getByText('尚未配置飞书连接')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '新建飞书连接' }))
    expect(await screen.findByRole('heading', { name: '新建飞书连接' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    fireEvent.change(await screen.findByLabelText('连接 ID'), { target: { value: 'tenant-b' } })
    fireEvent.change(screen.getByLabelText('连接名称'), { target: { value: '主体 B 飞书' } })
    fireEvent.change(screen.getByLabelText('App ID'), { target: { value: 'cli-b' } })
    fireEvent.change(screen.getByLabelText('App Secret'), { target: { value: 'app-secret-b' } })
    fireEvent.change(screen.getByLabelText('Verification Token'), { target: { value: 'verify-token-b' } })
    fireEvent.change(screen.getByLabelText('审批定义编码（Approval Code）'), { target: { value: 'approval-b' } })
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
    expect(screen.getByRole('button', { name: '账号绑定管理' })).toBeInTheDocument()
    expect(screen.getByText(/飞书事件回调地址：.*tenant-b\/events/)).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('飞书用户 ID'), { target: { value: 'user-tenant-b' } })
    fireEvent.change(screen.getByLabelText('飞书用户名称'), { target: { value: '第二企业用户' } })
    const saveIdentityButton = screen.getByRole('button', { name: '保存账号绑定' })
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

  it.each(['restore', 'leave', 'failure'])('waits for an in-flight configuration read before starting a draft (%s)', async (outcome) => {
    const restoredDraft = {
      id: 'tenant-deferred', name: '等待配置的草稿', appId: 'cli-deferred', appSecretConfigured: true,
      verificationTokenConfigured: true, tenantKey: '', approvalCode: '', oauthRedirectUrl: '', enabled: true,
      updatedAt: '2026-07-18T06:00:00.000Z',
    }
    let resolveConfiguration!: (response: Response) => void
    const fetchMock = vi.fn(async () => new Promise<Response>((resolve) => { resolveConfiguration = resolve }))
    vi.stubGlobal('fetch', fetchMock)
    const ref = createRef<FeishuAdminWorkspaceHandle>()
    render(<FeishuAdminWorkspace ref={ref} active assetFolders={[]} stampLibraryAssets={[]} isSaving={false}
      setIsSaving={vi.fn()} setError={vi.fn()} loadBootstrap={vi.fn(async () => undefined)} confirm={vi.fn(async () => true)} />)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    let startNew!: Promise<void>
    act(() => { startNew = ref.current!.startNewConnection() })
    await act(async () => { await ref.current!.startNewConnection() })
    if (outcome === 'leave') act(() => { ref.current!.closeForNavigation() })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(screen.queryByLabelText('连接 ID')).not.toBeInTheDocument()
    await act(async () => {
      resolveConfiguration(outcome === 'failure' ? jsonResponse({ message: '配置暂不可用' }, 503) : jsonResponse({ connections: [], connectionDraft: restoredDraft, identityLinks: [], profiles: [] }))
      await startNew
    })
    if (outcome !== 'restore') {
      expect(screen.queryByLabelText('连接 ID')).not.toBeInTheDocument()
      vi.useFakeTimers()
      await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
      vi.useRealTimers()
      expect(fetchMock).toHaveBeenCalledTimes(1)
      return
    }
    expect(await screen.findByText(/已恢复上次草稿/)).toBeInTheDocument()
    expect(screen.getByLabelText('连接 ID')).toHaveValue('tenant-deferred')
    expect(screen.getByLabelText('App Secret')).toHaveValue('')
    expect(screen.getByLabelText('App Secret')).toHaveAttribute('placeholder', '已安全保存；留空保持不变')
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

    await screen.findByRole('heading', { name: 'Seal 飞书集成' })
    await screen.findByLabelText('已配置 0 个飞书连接')
    await waitFor(() => expect(screen.getByRole('button', { name: '新建飞书连接' })).toBeEnabled())
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '新建飞书连接' }))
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
    await screen.findByRole('heading', { name: 'Seal 飞书集成' })
    await screen.findByLabelText('已配置 0 个飞书连接')
    await waitFor(() => expect(screen.getByRole('button', { name: '新建飞书连接' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '新建飞书连接' }))
    expect(await screen.findByText(/已恢复上次草稿/)).toBeInTheDocument()
    expect(screen.getByLabelText('连接 ID')).toHaveValue('tenant-draft')
    expect(screen.getByLabelText('App Secret')).toHaveValue('')
    expect(screen.getByLabelText('App Secret')).toHaveAttribute('placeholder', '已安全保存；留空保持不变')
  })

  it('saves edits made during an in-flight Feishu draft save before allowing the central settings host to leave', async () => {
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

    await screen.findByRole('heading', { name: 'Seal 飞书集成' })
    await screen.findByLabelText('已配置 0 个飞书连接')
    await waitFor(() => expect(screen.getByRole('button', { name: '新建飞书连接' })).toBeEnabled())
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: '新建飞书连接' }))
    fireEvent.change(screen.getByLabelText('连接 ID'), { target: { value: 'tenant-first-save' } })
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000)
    })
    vi.useRealTimers()
    expect(draftSaveCount).toBe(1)
    fireEvent.change(screen.getByLabelText('连接 ID'), { target: { value: 'tenant-before-logout' } })
    let leaveResult: Promise<boolean> | undefined
    window.dispatchEvent(new CustomEvent(FEISHU_EMBED_LEAVE_EVENT, { detail: { respond: (result: Promise<boolean>) => { leaveResult = result } } }))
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
    await expect(leaveResult).resolves.toBe(true)
    expect(fetchMock).not.toHaveBeenCalledWith('/trada/passauth/api/auth/logout', expect.anything())
  })

})
