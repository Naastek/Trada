// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import { FormulaValue } from './FormulaValue'

describe('FormulaValue', () => {
  it('renders a compact top-layer hover formula tooltip for numeric and dated values', async () => {
    const user = userEvent.setup()
    render(
      <FormulaValue label="期末余量" formula="期末余量 = 期初库存 + 入仓补充 - 订单消耗 - 计划消耗。">
        -100 吨
      </FormulaValue>,
    )

    const value = screen.getByText('-100 吨').closest('.formula-value')
    expect(value).toBeInTheDocument()
    expect(value).toHaveAttribute('aria-describedby')
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()

    const tooltipId = value?.getAttribute('aria-describedby') ?? ''
    await user.hover(screen.getByText('-100 吨'))

    const tooltip = screen.getByRole('tooltip')
    expect(tooltip).toHaveAttribute('id', tooltipId)
    expect(tooltip.parentElement).toBe(document.body)
    expect(tooltip).toHaveClass('formula-value__bubble--layer')
    expect(tooltip).toHaveStyle({ position: 'fixed' })
    expect(within(tooltip).getByText('期末余量：')).toBeInTheDocument()
    expect(tooltip).toHaveTextContent('期初库存 + 入仓补充 - 订单消耗 - 计划消耗')
  })
})
