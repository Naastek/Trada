import { rm } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FeishuCreateRejected, createExpensesFeishuApi, type FeishuConnection } from './feishuIntegration.js'
import { createFeishuIntegrationFixture } from '../tests/fixtures/feishuIntegrationFixture.js'

const { directories, testServers, config } = createFeishuIntegrationFixture()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

describe('Feishu API client', () => {
  it.each([99999999, '0', undefined, 60012])('keeps unproven create response code %s ambiguous after an empty receipt lookup', async (code) => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token', expire: 3600 }))
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [] } }))
      return new Response(JSON.stringify({ code, msg: 'internal error', data: { instance_code: 'untrusted' } }))
    })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).createInstance(connection, { userId: 'u1', uuid: 'original-uuid', form: [] })).rejects.toMatchObject({ status: 504 })
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances?'))).toHaveLength(1)
  })

  it('recognizes tenant-token failure as definitely before the create boundary', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('credential endpoint unavailable') })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).createInstance(connection, { userId: 'u1', uuid: 'original-uuid', form: [] })).rejects.toBeInstanceOf(FeishuCreateRejected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each(['user', 'approval', 'missing'])('rejects matching UUID receipts with %s scope mismatch without creating', async (mismatch) => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token', expire: 3600 }))
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'candidate', user_id: 'u1' } }] } }))
      const detail = { uuid: 'original-uuid', user_id: mismatch === 'user' ? 'foreign' : 'u1', approval_code: mismatch === 'approval' ? 'foreign' : 'approval-1' }
      return new Response(JSON.stringify({ code: 0, data: mismatch === 'missing' ? { uuid: 'original-uuid' } : detail }))
    })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).recoverInstance(connection, { userId: 'u1', uuid: 'original-uuid' })).resolves.toBe('')
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('/instances?'))).toBe(true)
  })

  it('queries approved instances for the current Feishu user with pagination', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      const secondPage = target.includes('page_token=next-page')
      return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ instance: { code: secondPage ? 'instance-2' : 'instance-1' } }], has_more: !secondPage, page_token: secondPage ? '' : 'next-page' } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.queryApprovalInstances(connection, 'feishu-user-1')).resolves.toEqual([
      { instance: { code: 'instance-1' } }, { instance: { code: 'instance-2' } },
    ])
    const queries = fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))
    expect(queries).toHaveLength(2)
    expect(JSON.parse(String(queries[0]?.[1]?.body))).toEqual({ user_id: 'feishu-user-1', instance_status: 'APPROVED', locale: 'zh-CN' })
  })

  it('bounds cached instance queries while retaining recently used users', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, data: { instance_list: [], has_more: false } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    for (let index = 0; index <= 100; index += 1) await api.queryApprovalInstances(connection, `feishu-user-${index}`)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(101)

    await api.queryApprovalInstances(connection, 'feishu-user-100')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(101)

    await api.queryApprovalInstances(connection, 'feishu-user-0')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(102)
  })

  it('uses multipart approval uploads and a uuid when creating the instance', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/file/upload')) return new Response(JSON.stringify({ code: 0, data: { code: 'file-code' } }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, data: { instance_code: 'instance-code' } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    expect(await api.uploadFile(connection, '报销明细.xlsx', Buffer.from('xlsx'), 'application/octet-stream')).toBe('file-code')
    await expect(api.getApprovalInstance(connection, 'manual-instance')).resolves.toMatchObject({ instance_code: 'instance-code' })
    await expect(api.subscribeApproval(connection)).resolves.toBeUndefined()
    expect(await api.createInstance(connection, { userId: 'u1', uuid: 'uuid-1', form: [] })).toBe('instance-code')
    const upload = fetchMock.mock.calls.find(([url]) => String(url).includes('/file/upload'))
    expect(upload?.[1]?.body).toBeInstanceOf(FormData)
    const create = fetchMock.mock.calls.find(([url]) => String(url).includes('/approval/v4/instances?user_id_type=user_id'))
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ user_id: 'u1', uuid: 'uuid-1', form: '[]' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/approval/v4/instances/manual-instance?user_id_type=user_id'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/approval/v4/approvals/approval-1/subscribe'))).toBe(true)
  })

  it('serializes returned-task resubmission with the official identifiers and nested form JSON', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    const form = [{ id: 'reason', type: 'textarea', value: '修正后的报销事由' }]

    await expect(api.resubmitTask(connection, {
      approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1', form, comment: '已按退回意见修正',
    })).resolves.toBeUndefined()

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/approval/v4/tasks/resubmit?user_id_type=user_id'))
    expect(call?.[1]?.method).toBe('POST')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      approval_code: 'approval-1', instance_code: 'instance-returned', user_id: 'feishu-user-1', task_id: 'returned-task-1',
      form: JSON.stringify(form), comment: '已按退回意见修正',
    })
  })

  it('distinguishes a structured Feishu resubmit rejection from an ambiguous gateway response', async () => {
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    const input = { approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1', form: [] }
    const rejectedFetch = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      if (String(args[0]).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 1390003, msg: 'task status is invalid' }), { status: 400 })
    })
    await expect(createExpensesFeishuApi(rejectedFetch as typeof fetch).resubmitTask(connection, input))
      .rejects.toMatchObject({ status: 409, message: 'task status is invalid' })

    const ambiguousFetch = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      if (String(args[0]).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response('upstream disconnected', { status: 502 })
    })
    await expect(createExpensesFeishuApi(ambiguousFetch as typeof fetch).resubmitTask(connection, input))
      .rejects.toMatchObject({ status: 504, message: expect.stringContaining('重新提交结果待确认') })
  })

  it('returns an actionable gateway timeout when a Feishu attachment upload times out', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.uploadFile(connection, '报销附件.pdf', Buffer.from('pdf'), 'application/pdf'))
      .rejects.toMatchObject({ status: 504, message: '飞书附件上传超时，请稍后重试' })
  })

  it('returns the same actionable timeout when the Feishu upload gateway responds with HTTP 504', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response('Gateway Timeout', { status: 504, headers: { 'content-type': 'text/plain' } })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.uploadFile(connection, '报销附件.pdf', Buffer.from('pdf'), 'application/pdf'))
      .rejects.toMatchObject({ status: 504, message: '飞书附件上传超时，请稍后重试' })
  })

  it('recovers an already-created approval by listing real instance codes after Feishu reports an idempotency conflict', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url, init] = args; const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'real-instance-code', start_time: '1784509200000', user_id: 'u1' } }], has_more: false } }), { status: 200 })
      if (init?.method === 'POST') return new Response(JSON.stringify({ code: 60012, msg: 'uuid conflict' }), { status: 200 })
      if (target.includes('/instances/real-instance-code?')) return new Response(JSON.stringify({ code: 0, data: { instance_code: 'real-instance-code', uuid: 'uuid-1', approval_code: 'approval-1', user_id: 'u1' } }), { status: 200 })
      return new Response(JSON.stringify({ code: 1390003, msg: 'instance code not found' }), { status: 400 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(api.createInstance(connection, { userId: 'u1', uuid: 'uuid-1', createdAt: '2026-07-19T01:00:00.000Z', form: [] })).resolves.toBe('real-instance-code')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/query'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/real-instance-code?user_id_type=user_id'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/uuid-1?user_id_type=user_id'))).toBe(false)
  })

  it('returns an actionable gateway timeout when Feishu neither completes creation nor exposes a matching uuid', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url, init] = args; const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'stalled-instance', start_time: '1784422800000', user_id: 'u1' } }], has_more: false } }), { status: 200 })
      if (target.includes('/instances/stalled-instance?')) return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
      if (init?.method === 'POST') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
      throw new Error(`unexpected Feishu request: ${target}`)
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch, { instanceRecoveryBudgetMs: 25 })
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.createInstance(connection, { userId: 'u1', uuid: 'uuid-timeout', createdAt: '2026-07-19T01:00:00.000Z', form: [] }))
      .rejects.toMatchObject({ status: 504, message: '飞书提交结果待确认，请核对回执' })
  })

  it('auto-detects open_id in getContactUser, does not trip permission backoff on generic 400, and extracts missing scopes on 99991672', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const target = String(args[0])
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/contact/v3/users/bad-id?user_id_type=user_id')) {
        return new Response(JSON.stringify({ code: 41051, msg: 'invalid user id' }), { status: 400 })
      }
      if (target.includes('/contact/v3/users/ou_abc123?user_id_type=open_id')) {
        return new Response(JSON.stringify({ code: 0, data: { user: { user_id: 'u-99', open_id: 'ou_abc123', name: '张审批' } } }), { status: 200 })
      }
      if (target.includes('/contact/v3/users/u-denied?user_id_type=user_id')) {
        return new Response(JSON.stringify({
          code: 99991672,
          msg: 'Access denied. One of the following scopes is required: [contact:contact.base:readonly, contact:contact:readonly_as_app]',
          error: { permission_violations: [{ subject: 'contact:contact.base:readonly' }] },
        }), { status: 400 })
      }
      throw new Error(`unexpected request: ${target}`)
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    // Generic 400 must not mark permissionDenied or block subsequent lookups
    const invalidRes = await api.getContactUser(connection, 'bad-id')
    expect(invalidRes).toEqual({ data: null, permissionDenied: false })

    // ou_ ID automatically uses user_id_type=open_id
    const openIdRes = await api.getContactUser(connection, 'ou_abc123')
    expect(openIdRes).toEqual({ data: { userId: 'ou_abc123', name: '张审批', departmentIds: [] }, permissionDenied: false })

    // 99991672 marks permissionDenied and surfaces exact missingScopes
    const deniedRes = await api.getContactUser(connection, 'u-denied')
    expect(deniedRes.permissionDenied).toBe(true)
    expect(deniedRes.missingScopes).toContain('contact:contact.base:readonly')
  })
})
