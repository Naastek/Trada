import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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
    window.history.replaceState(null, '', '/trada/seal/')
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(bootstrap)))
  })

  afterEach(() => {
    toastEventCleanups.splice(0).forEach((cleanup) => cleanup())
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
