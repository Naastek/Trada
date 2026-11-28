import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './Primitives'

describe('SegmentedControl', () => {
  it('reuses the shared @trada/ui/controls SegmentedControl with tablist semantics and option descriptions', async () => {
    const onChange = vi.fn()

    const { container } = render(
      <SegmentedControl
        ariaLabel="工作台视角"
        mode="tablist"
        onChange={onChange}
        options={[
          { value: 'overview', label: '总览', description: '查看周期供货概况' },
          { value: 'matrix', label: '矩阵' },
          { value: 'warehouse_pool', label: '仓库产品池' },
        ]}
        value="matrix"
      />,
    )

    const root = screen.getByRole('tablist', { name: '工作台视角' })
    expect(root).toHaveClass('trada-segmented-control')
    expect(container.querySelector('.trada-segmented-control__pill')).toBeInTheDocument()

    const overviewTab = screen.getByRole('tab', { name: '总览' })
    const matrixTab = screen.getByRole('tab', { name: '矩阵' })

    expect(matrixTab).toHaveAttribute('aria-selected', 'true')
    expect(matrixTab).toHaveAttribute('tabindex', '0')
    expect(matrixTab).not.toHaveAttribute('aria-pressed')
    expect(overviewTab).toHaveAttribute('aria-selected', 'false')
    expect(overviewTab).toHaveAttribute('tabindex', '-1')

    await userEvent.hover(overviewTab)
    expect(screen.getByRole('tooltip', { name: '总览说明' })).toHaveTextContent('查看周期供货概况')

    await userEvent.click(overviewTab)

    expect(onChange).toHaveBeenCalledWith('overview')
  })
})
