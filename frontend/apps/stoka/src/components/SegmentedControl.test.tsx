import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { SegmentedControl } from './SegmentedControl'

describe('SegmentedControl', () => {
  it('can render tablist semantics for view switching', async () => {
    const onChange = vi.fn()

    render(
      <SegmentedControl
        label="工作台视角"
        onChange={onChange}
        options={[
          { value: 'overview', label: '总览' },
          { value: 'matrix', label: '矩阵' },
          { value: 'warehouse_pool', label: '仓库产品池' },
        ]}
        role="tablist"
        value="matrix"
      />,
    )

    expect(screen.getByRole('tablist', { name: '工作台视角' })).toHaveAttribute('aria-orientation', 'horizontal')

    const overviewTab = screen.getByRole('tab', { name: '总览' })
    const matrixTab = screen.getByRole('tab', { name: '矩阵' })

    expect(matrixTab).toHaveAttribute('aria-selected', 'true')
    expect(matrixTab).toHaveAttribute('tabindex', '0')
    expect(matrixTab).not.toHaveAttribute('aria-pressed')
    expect(overviewTab).toHaveAttribute('aria-selected', 'false')
    expect(overviewTab).toHaveAttribute('tabindex', '-1')

    await userEvent.click(overviewTab)

    expect(onChange).toHaveBeenCalledWith('overview')
  })
})
