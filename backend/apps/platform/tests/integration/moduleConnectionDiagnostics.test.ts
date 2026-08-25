// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createHttpModuleAdminClient, createModuleConnectionDiagnostics } from '../../server/moduleAdminClient'

describe('module connection diagnostics', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('checks token-protected module health without requesting a business profile', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const diagnostics = await createModuleConnectionDiagnostics({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      stokaBaseUrl: '',
      internalToken: 'internal-secret',
    })()

    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8791/internal/platform/health',
      expect.objectContaining({
        headers: { 'x-trada-internal-token': 'internal-secret' },
      }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/profile'), expect.anything())
    expect(diagnostics[0]).toMatchObject({
      moduleKey: 'formdesk',
      status: 'ok',
      errorCategory: null,
      message: '连接正常',
    })
  })

  it('does not expose raw module response messages or connection errors', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'failed with internal-secret at /var/lib/db' }), { status: 500 }))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED http://token@example.test/internal/platform'))
    vi.stubGlobal('fetch', fetchMock)

    const diagnostics = await createModuleConnectionDiagnostics({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      stokaBaseUrl: 'http://127.0.0.1:3000/internal/platform',
      internalToken: 'internal-secret',
    })()

    expect(diagnostics[0]).toMatchObject({
      moduleKey: 'formdesk',
      status: 'module_error',
      message: '模块内部健康检查返回错误',
    })
    expect(diagnostics[1]).toMatchObject({
      moduleKey: 'stoka',
      status: 'connection',
      message: '模块内部健康检查连接失败',
    })
    expect(JSON.stringify(diagnostics)).not.toContain('internal-secret')
    expect(JSON.stringify(diagnostics)).not.toContain('/var/lib/db')
    expect(JSON.stringify(diagnostics)).not.toContain('token@example')
  })

  it('uses an injected finite timeout for module health checks', async () => {
    const timeoutCause = Object.assign(new Error('timed out'), { name: 'TimeoutError' })
    const fetchMock = vi.fn(async (_url: string | URL | Request, options?: RequestInit) => {
      expect(options?.signal).toBeInstanceOf(AbortSignal)
      throw timeoutCause
    })
    vi.stubGlobal('fetch', fetchMock)

    const diagnostics = await createModuleConnectionDiagnostics({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      internalToken: 'internal-secret',
      requestTimeoutMs: 25,
    })()

    expect(diagnostics[0]).toMatchObject({ status: 'connection', errorCategory: 'connection' })
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:8791/internal/platform/health',
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    )
  })
})

describe('HTTP module admin client', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('preserves explicit authorization status and maps network, parse, and timeout failures', async () => {
    const networkCause = new Error('connect failed')
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'denied' }), { status: 403 }))
      .mockRejectedValueOnce(networkCause)
      .mockResolvedValueOnce(new Response('not-json', { status: 200 }))
      .mockImplementationOnce((_url: string | URL | Request, options?: RequestInit) => {
        expect(options?.signal).toBeInstanceOf(AbortSignal)
        const signal = options?.signal as AbortSignal
        return new Promise<Response>((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true })
        })
      })
    vi.stubGlobal('fetch', fetchMock)
    const client = createHttpModuleAdminClient({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      internalToken: 'internal-secret',
      requestTimeoutMs: 25,
    })

    await expect(client?.getFormDeskProfile?.('auth-user-1')).rejects.toMatchObject({ status: 403 })
    await expect(client?.getFormDeskProfile?.('auth-user-1')).rejects.toMatchObject({
      status: 502,
      cause: networkCause,
    })
    await expect(client?.getFormDeskProfile?.('auth-user-1')).rejects.toMatchObject({
      status: 502,
      cause: expect.any(Error),
    })
    await expect(client?.getFormDeskProfile?.('auth-user-1')).rejects.toMatchObject({
      status: 504,
      cause: expect.objectContaining({ name: 'TimeoutError' }),
    })
  })

  it('preserves a timeout while reading a successful module response body as 504', async () => {
    const timeoutCause = Object.assign(new Error('credential=secret leaked while reading body'), {
      name: 'AbortError',
    })
    vi.stubGlobal('fetch', vi.fn(async () => ({
      ok: true,
      status: 200,
      json: vi.fn(async () => {
        throw timeoutCause
      }),
    } as unknown as Response)))
    const client = createHttpModuleAdminClient({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      internalToken: 'internal-secret',
    })

    await expect(client?.getFormDeskProfile?.('auth-user-1')).rejects.toMatchObject({
      status: 504,
      message: '模块权限接口请求超时',
      cause: timeoutCause,
    })
  })

  it('uses Richer profile and function-permission endpoints without persisting business permissions in PassAuth', async () => {
    const profile = {
      authUserId: 'auth user 1',
      id: 'richer-profile-1',
      displayName: '业务员甲',
      role: 'sales' as const,
      status: 'active' as const,
      createdAt: '2026-08-05T00:00:00.000Z',
      updatedAt: '2026-08-05T00:00:00.000Z',
    }
    const pagePermissions = {
      catalog: [{ key: 'master_data.parties.create', label: '往来单位：新增单一角色单位', group: '基础资料' }],
      role: 'sales',
      roleLabel: '业务员',
      roleDefaultPermissionKeys: ['master_data.parties.create'],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: ['master_data.parties.create'],
      locked: false,
    }
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ profile, effectiveRole: profile.role, pagePermissions }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const client = createHttpModuleAdminClient({
      richerBaseUrl: 'http://127.0.0.1:8795/internal/platform',
      internalToken: 'internal-secret',
    })

    await client?.provisionRicherProfile?.('auth user 1', {
      username: 'operator',
      displayName: '业务员甲',
      defaultRole: 'sales',
      targetIsPlatformAdmin: false,
      actorAuthUserId: 'admin-1',
    })
    await client?.getRicherProfile?.('auth user 1', { targetIsPlatformAdmin: false })
    await client?.getRicherPermissions?.('auth user 1', { targetIsPlatformAdmin: false })
    await client?.setRicherRole?.('auth user 1', {
      role: 'finance',
      status: 'active',
      reason: 'PassAuth 账号中心调整管理会计角色',
      targetIsPlatformAdmin: false,
      actorAuthUserId: 'admin-1',
    })
    await client?.setRicherPagePermissions?.('auth user 1', {
      allowKeys: ['settlements.manage'],
      denyKeys: ['master_data.parties.create'],
      targetIsPlatformAdmin: false,
      actorAuthUserId: 'admin-1',
    })

    expect(fetchMock.mock.calls.map(([url, options]) => [url, options?.method ?? 'GET'])).toEqual([
      ['http://127.0.0.1:8795/internal/platform/users/auth%20user%201/profile', 'PUT'],
      ['http://127.0.0.1:8795/internal/platform/users/auth%20user%201/profile?targetIsPlatformAdmin=false', 'GET'],
      ['http://127.0.0.1:8795/internal/platform/users/auth%20user%201/business-permissions?targetIsPlatformAdmin=false', 'GET'],
      ['http://127.0.0.1:8795/internal/platform/users/auth%20user%201/role', 'PUT'],
      ['http://127.0.0.1:8795/internal/platform/users/auth%20user%201/permission-overrides', 'PUT'],
    ])
  })

  it('uses Stoka business-permissions as the primary path and keeps the 404 fallback safe', async () => {
    const pagePermissions = {
      catalog: [{ key: 'entry.inventory.write', label: '库存录入：编辑', group: '数据录入' }],
      role: 'planner',
      roleLabel: '内部计划员',
      roleDefaultPermissionKeys: ['entry.inventory.write'],
      overrides: { allow: [], deny: [] },
      effectivePermissionKeys: ['entry.inventory.write'],
      locked: true,
    }
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({
        profile: {
          authUserId: 'auth-user-1',
          id: 'sk-user',
          username: 'operator',
          displayName: 'Operator',
          role: 'planner',
          status: 'active',
          defaultManagedCustomerIds: [],
          modulePermissions: {
            mode: 'role-overrides',
            role: 'planner',
            permissions: [],
            defaultPermissionKeys: ['entry.inventory.write'],
            overrides: { allow: [], deny: [] },
            effectivePermissionKeys: ['entry.inventory.write'],
            locked: true,
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        rolePermissions: [],
        customers: [],
        customerScope: { customerIds: [], locked: true },
        pagePermissions,
      }), { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const client = createHttpModuleAdminClient({
      stokaBaseUrl: 'http://127.0.0.1:3000/internal/platform',
      internalToken: 'internal-secret',
    })
    const result = await client?.getStokaPermissions('auth user 1', { targetIsPlatformAdmin: true })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:3000/internal/platform/users/auth%20user%201/business-permissions?targetIsPlatformAdmin=true',
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-trada-internal-token': 'internal-secret' }),
      }),
    )
    expect(result?.pagePermissions?.locked).toBe(true)
    expect(result?.customerScope?.locked).toBe(true)

    fetchMock
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'legacy missing' }), { status: 404 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        profile: {
          authUserId: 'auth-user-1',
          id: 'sk-user',
          username: 'operator',
          displayName: 'Operator',
          role: 'planner',
          status: 'active',
          defaultManagedCustomerIds: [],
          customerScope: { restricted: false, customerIds: [] },
          modulePermissions: {
            mode: 'role-overrides',
            role: 'planner',
            permissions: [],
            defaultPermissionKeys: [],
            overrides: { allow: [], deny: [] },
            effectivePermissionKeys: [],
            locked: false,
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        rolePermissions: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ customers: [] }), { status: 200 }))

    const fallbackResult = await client?.getStokaPermissions('auth-user-1')

    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls.slice(1).map(([url]) => url)).toEqual([
      'http://127.0.0.1:3000/internal/platform/users/auth-user-1/business-permissions?targetIsPlatformAdmin=false',
      'http://127.0.0.1:3000/internal/platform/users/auth-user-1/profile',
      'http://127.0.0.1:3000/internal/platform/customers',
    ])
    expect(fallbackResult?.profile?.authUserId).toBe('auth-user-1')
  })

  it('normalizes module permission responses to the shared DTO shape', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        profile: {
          authUserId: 'auth-formdesk',
          id: 'fd-user',
          username: 'formdesk-user',
          displayName: 'FormDesk User',
          role: 'user',
          customerIds: [],
          modulePermissions: {
            mode: 'role-defaults-plus-overrides',
            role: 'user',
            locked: false,
            defaultPermissionKeys: ['formdesk.page.draft'],
            overrides: { allow: [], deny: [] },
            effectivePermissionKeys: ['formdesk.page.draft'],
          },
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        permissionCatalog: [{ key: 'formdesk.page.draft', label: '制单台', group: '页面' }],
        rolePermissionDefaults: [
          { role: 'user', label: '普通用户', defaultPermissionKeys: ['formdesk.page.draft'] },
        ],
        pagePermissions: {
          catalog: [{ key: 'formdesk.page.draft', label: '制单台', group: '页面' }],
          role: 'user',
          roleLabel: '普通用户',
          roleDefaultPermissionKeys: ['formdesk.page.draft'],
          overrides: { allow: [], deny: [] },
          effectivePermissionKeys: ['formdesk.page.draft'],
          locked: false,
        },
        customers: [],
      }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        profile: {
          authUserId: 'auth-seal',
          username: 'seal-user',
          displayName: 'Seal User',
          role: 'operator',
          status: 'active',
          createdAt: '2026-05-01T00:00:00.000Z',
          updatedAt: '2026-05-01T00:00:00.000Z',
        },
        permissionCatalog: [{ key: 'page.workbench', label: '工作台', group: '页面' }],
        roles: [{ role: 'operator', label: '用印员', defaultPermissions: ['page.workbench'] }],
        role: 'operator',
        overrides: [],
        effectivePermissions: ['page.workbench'],
        locked: false,
        note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
      }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const client = createHttpModuleAdminClient({
      formdeskBaseUrl: 'http://127.0.0.1:8791/internal/platform',
      sealBaseUrl: 'http://127.0.0.1:8792/internal/platform',
      internalToken: 'internal-secret',
    })

    const formdesk = await client?.getFormDeskPermissions('auth-formdesk')
    const seal = await client?.getSealPermissions?.('auth-seal')

    expect(formdesk).toEqual({
      profile: {
        authUserId: 'auth-formdesk',
        id: 'fd-user',
        username: 'formdesk-user',
        displayName: 'FormDesk User',
        role: 'user',
        customerIds: [],
        updatedAt: '2026-05-01T00:00:00.000Z',
      },
      customers: [],
      pagePermissions: {
        catalog: [{ key: 'formdesk.page.draft', label: '制单台', group: '页面' }],
        role: 'user',
        roleLabel: '普通用户',
        roleDefaultPermissionKeys: ['formdesk.page.draft'],
        overrides: { allow: [], deny: [] },
        effectivePermissionKeys: ['formdesk.page.draft'],
        locked: false,
      },
      rolePermissionDefaults: [
        { role: 'user', label: '普通用户', defaultPermissionKeys: ['formdesk.page.draft'] },
      ],
    })
    expect(seal).toEqual({
      profile: {
        authUserId: 'auth-seal',
        username: 'seal-user',
        displayName: 'Seal User',
        role: 'operator',
        status: 'active',
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
      },
      pagePermissions: {
        catalog: [{ key: 'page.workbench', label: '工作台', group: '页面' }],
        role: 'operator',
        roleLabel: '用印员',
        roleDefaultPermissionKeys: ['page.workbench'],
        overrides: { allow: [], deny: [] },
        effectivePermissionKeys: ['page.workbench'],
        locked: false,
      },
      rolePermissionDefaults: [
        { role: 'operator', label: '用印员', defaultPermissionKeys: ['page.workbench'] },
      ],
      note: 'Seal 的用印权限、印章库、签名库和审计记录由 Seal 模块独立管理。',
    })
  })
})
