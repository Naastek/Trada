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
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('filters through the server by a readable operation-user option and renders Chinese audit details', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      const rows = url === '/api/operation-logs/actors'
        ? [{ key: 'user:USER-JESSIE', kind: 'user', label: '金洁华（jessie）' }]
        : url === '/api/operation-logs?actor=user%3AUSER-JESSIE'
          ? [data.logs[0]]
          : data.logs
      return new Response(JSON.stringify({ rows }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { container } = render(<LogsPage />)

    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.getByText('当前账号可访问范围内最近 300 条')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出日志' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '按操作人筛选' })).toHaveTextContent('全部操作人')

    const table = await screen.findByRole('table', { name: '操作日志' })
    expect(within(table).getByRole('columnheader', { name: '动作' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '模块' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '对象' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '变更内容' })).toBeInTheDocument()
    expect(within(table).getByText('客户计划')).toBeInTheDocument()
    expect(within(table).getByText('新增')).toHaveClass('operation-action-chip')
    expect(container.querySelector('.operation-object-cell')).toHaveTextContent('PLAN-001')

    const user = userEvent.setup()
    await user.click(screen.getByRole('combobox', { name: '按操作人筛选' }))
    await user.click(screen.getByRole('option', { name: '金洁华（jessie）' }))

    await screen.findByText('PLAN-001')
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/operation-logs?actor=user%3AUSER-JESSIE',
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
      return new Response(JSON.stringify({ rows: data.logs }), { status: 200 })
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
})
