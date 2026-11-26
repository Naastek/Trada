import { fireEvent, render, screen, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AuditLog } from './AuditLog'

const who = { authUserId: 'u-1', displayName: '操作员' }
const entries = [
  { id: '1', when: '2026-07-13T08:00:00.000Z', who, action: 'category_override_reset', categoryName: '交通费', summary: '恢复制度默认规则分类：交通费' },
  { id: '2', when: '2026-07-13T07:00:00.000Z', who, action: 'item_type_moved', categoryName: '出租车', summary: '拖拽调整默认类目：出租车 → 交通费' },
  { id: '3', when: '2026-07-13T06:00:00.000Z', who, action: 'item_type_override_reset', categoryName: '住宿服务', summary: '恢复制度默认开票项目：住宿服务' },
  { id: '4', when: '2026-07-13T05:00:00.000Z', who, action: 'custom_rules_imported', categoryName: null, summary: '导入并替换自定义规则' },
  { id: '5', when: '2026-07-13T04:00:00.000Z', who, action: 'pending_items_reclassified', categoryName: null, summary: '规则变更后自动重新分类 2 个待确认项目' },
]

describe('AuditLog', () => {
  it('uses production action labels and only links real category audit targets', () => {
    const onOpenCategory = vi.fn()
    render(<AuditLog entries={entries} onOpenCategory={onOpenCategory} />)
    const table = within(screen.getByRole('table'))

    expect(table.getByText('更新规则分类')).toBeInTheDocument()
    expect(table.getByText('调整开票项目分类')).toBeInTheDocument()
    expect(table.getByText('更新开票项目')).toBeInTheDocument()
    expect(table.getAllByText('导入规则备份')).toHaveLength(2)
    expect(table.getByText('重新分类待处理项目')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '交通费' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '出租车' })).not.toBeInTheDocument()
    expect(table.getByText('出租车')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '交通费' }))
    expect(onOpenCategory).toHaveBeenCalledWith('交通费')
  })

  it('filters dates using the same local calendar date shown to the user', () => {
    const value = '2026-07-13T23:30:00.000Z'
    render(<AuditLog entries={[{ ...entries[0], id: 'local-date', when: value }]} onOpenCategory={vi.fn()} />)

    const local = new Date(value)
    const pad = (part: number) => String(part).padStart(2, '0')
    const date = `${local.getFullYear()}-${pad(local.getMonth() + 1)}-${pad(local.getDate())}`
    fireEvent.click(screen.getByRole('button', { name: '时间筛选' }))
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: date } })
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: date } })

    expect(within(screen.getByRole('table')).getByText('更新规则分类：交通费')).toBeInTheDocument()
  })

  it('enables sticky first-column horizontal scrolling and truncated summary inspection', () => {
    const { container } = render(<AuditLog entries={[entries[0]]} onOpenCategory={vi.fn()} />)
    const table = screen.getByRole('table')
    expect(table).toHaveClass('trada-data-table')
    expect(table).toHaveAttribute('data-sticky-first-col', 'true')
    expect(table.style.getPropertyValue('--trada-data-table-auto-min-width')).toBe('52rem')
    expect(container.querySelector('.trada-truncated-cell')).toBeInTheDocument()
  })
})
