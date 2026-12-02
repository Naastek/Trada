import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { LogsPage } from './LogsPage'

const data: AppData = {
  ...emptyData,
  logs: [
    {
      id: 'LOG-001',
      username: 'jessie',
      display_name: '金洁华',
      action_type: 'create',
      object_type: 'customer_plan',
      object_id: 'PLAN-001',
      reason: '新增客户计划',
      created_at: '2026-06-01T08:12:00.000Z',
    },
    {
      id: 'LOG-002',
      username: null,
      display_name: null,
      new_value: {
        platformActor: {
          actorDisplayName: '平台管理员',
        },
      },
      action_type: 'restore',
      object_type: 'backup',
      object_id: 'BACKUP-001',
      reason: null,
      created_at: '2026-06-02T09:30:00.000Z',
    },
  ],
}

describe('LogsPage', () => {
  afterEach(() => {
    window.history.replaceState(null, '', '/')
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('filters through the server by a readable operation-user option and renders Chinese audit details', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const rows = url === '/api/operation-logs/actors'
        ? [{ key: 'user:USER-JESSIE', kind: 'user', label: '金洁华（jessie）' }]
        : url === '/api/operation-logs?page=1&pageSize=50&actor=user%3AUSER-JESSIE'
          ? [data.logs[0]]
          : data.logs
      return new Response(JSON.stringify({ rows, pagination: { page: 1, pageSize: 50, total: rows.length, totalPages: 1 } }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<LogsPage />)

    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.getByText('操作记录')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出本页' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '按操作人筛选' })).toHaveTextContent('全部操作人')

    const table = await screen.findByRole('table', { name: '操作日志' })
    expect(within(table).getByRole('columnheader', { name: /^动作/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /^模块/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /^对象/ })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: /^变更内容/ })).toBeInTheDocument()
    expect(within(table).getByText('2026-06-01 16:12:00')).toBeInTheDocument()
    expect(within(table).getByText('客户计划')).toBeInTheDocument()
    expect(within(table).getByText('新增')).toHaveClass('operation-action-chip')
    expect(container.querySelector('.operation-object-cell')).toHaveTextContent('PLAN-001')

    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: '按操作人筛选' }))
    await user.click(screen.getByRole('option', { name: '金洁华（jessie）' }))

    await screen.findByText('PLAN-001')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs?page=1&pageSize=50&actor=user%3AUSER-JESSIE',
      expect.objectContaining({ credentials: 'include' }),
    )
  })

  it('clears stale rows and shows the request error when a selected actor log request fails', async () => {
    let selected = false
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url === '/api/operation-logs/actors') {
        return new Response(JSON.stringify({ rows: [{ key: 'user:USER-JESSIE', kind: 'user', label: '金洁华（jessie）' }] }), { status: 200 })
      }
      if (selected) return new Response(JSON.stringify({ message: '操作日志服务暂不可用' }), { status: 503, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify({ rows: data.logs, pagination: { page: 1, pageSize: 50, total: 2, totalPages: 1 } }), { status: 200 })
    }))
    render(<LogsPage />)
    await screen.findByRole('table', { name: '操作日志' })

    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: '按操作人筛选' }))
    selected = true
    await user.click(screen.getByRole('option', { name: '金洁华（jessie）' }))

    const alert = await screen.findByRole('alert')
    expect(alert).toHaveTextContent('操作日志服务暂不可用')
    expect(screen.queryByRole('table', { name: '操作日志' })).not.toBeInTheDocument()
  })
  it('pages beyond 300, preserves URL context, opens details and restores its page', async () => {
    window.history.replaceState(null, '', '/?view=logs&keep=yes#anchor')
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input), 'http://localhost')
      if (url.pathname.endsWith('/actors')) return new Response(JSON.stringify({ rows: [] }))
      const page = Number(url.searchParams.get('page'))
      return new Response(JSON.stringify({ rows: [{ ...data.logs[0], id: `LOG-${page}`, object_id: `PLAN-${page}`, new_value: { qtyTon: 3, source: 'feishu_bitable:private-source', token: 'hidden-secret' } }], pagination: { page, pageSize: 50, total: 351, totalPages: 8 } }))
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    const mounted = render(<LogsPage />)
    await screen.findByText('PLAN-1')
    await user.click(screen.getByRole('button', { name: '末页' }))
    await screen.findByText('PLAN-8')
    expect(screen.getByText('第 8 / 8 页，共 351 条')).toBeInTheDocument()
    expect(window.location.search).toContain('keep=yes')
    expect(window.location.search).toContain('logPage=8')
    expect(window.location.hash).toBe('#anchor')
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '详情' }))
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveTextContent('飞书计划与订单')
    expect(dialog).toHaveTextContent('3 吨')
    expect(dialog).not.toHaveTextContent('hidden-secret')
    expect(dialog).not.toHaveTextContent('private-source')
    mounted.unmount()
    render(<LogsPage />)
    await screen.findByText('PLAN-8')
    await user.click(screen.getByRole('button', { name: '上一页' }))
    await screen.findByText('PLAN-7')
  })

})
