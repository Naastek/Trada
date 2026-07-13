import { render, screen, within } from '@testing-library/react'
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
      action_type: 'create_plan',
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
      action_type: 'restore_backup',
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

  it('renders operation logs with design-system action semantics and export affordance', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ rows: data.logs }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })))
    const { container } = render(<LogsPage />)

    expect(container.querySelector('.eyebrow')).not.toBeInTheDocument()
    expect(await screen.findByRole('heading', { name: '操作日志' })).toBeInTheDocument()
    expect(screen.getByText('当前账号可访问范围内最近 300 条')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '导出日志' })).toBeInTheDocument()

    const table = await screen.findByRole('table', { name: '操作日志' })
    expect(within(table).getByRole('columnheader', { name: '动作' })).toBeInTheDocument()
    expect(within(table).getByText('新增')).toHaveClass('operation-action-chip', 'operation-action-chip--create')
    expect(within(table).getByText('恢复')).toHaveClass('operation-action-chip', 'operation-action-chip--restore')
    expect(container.querySelector('.operation-actor-avatar')).toHaveTextContent('金')
    expect(container.querySelector('.operation-object-cell')).toHaveTextContent('customer_plan')
  })
})
