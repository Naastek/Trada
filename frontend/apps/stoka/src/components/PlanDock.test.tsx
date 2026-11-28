import { render, screen, within } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import { PlanDock } from './PlanDock'
import type { Customer, CustomerPlanRow } from '../types'

const customers: Customer[] = [
  { id: 'CUST-1', customer_code: 'CUST-1', customer_name: '华东新能源' },
  { id: 'CUST-2', customer_code: 'CUST-2', customer_name: '华南储能科技' },
]

const basePlan = (overrides: Partial<CustomerPlanRow>): CustomerPlanRow => ({
  id: 'PLAN-1',
  customerId: 'CUST-1',
  productId: 'PROD-1',
  planStartDate: '2026-11-01',
  planEndDate: '2026-11-30',
  totalQtyTon: '100',
  totalBoxQty: 0,
  amplificationPct: '100.00',
  amplificationRevision: 1,
  source: 'manual',
  status: 'active',
  createdBy: null,
  createdAt: '2026-11-01T00:00:00Z',
  updatedAt: '2026-11-01T00:00:00Z',
  splits: [],
  ...overrides,
})

describe('PlanDock', () => {
  it('hides completely when neither scenario control nor plan model selector is visible', () => {
    const { container } = render(
      <PlanDock
        customers={customers}
        loading={false}
        personal={false}
        planModel="iso_week_linear"
        plans={[]}
        showPlanModel={false}
        showPlanScenario={false}
      />,
    )
    expect(container).toBeEmptyDOMElement()
    expect(screen.queryByRole('group', { name: '全局计划工具' })).not.toBeInTheDocument()
  })

  it('renders baseline status and inline rail when all plans are 100%', () => {
    render(
      <PlanDock
        customers={customers}
        loading={false}
        modelSelector={<button type="button">计划口径：周线性</button>}
        personal={false}
        planModel="iso_week_linear"
        plans={[basePlan({ amplificationPct: '100.00' })]}
        scenarioControl={<button type="button">计划放大</button>}
        showPlanModel
        showPlanScenario
      />,
    )

    const dock = screen.getByRole('group', { name: '全局计划工具' })
    expect(within(dock).getByText('当前按原始客户计划（100%）运行')).toBeInTheDocument()
    expect(within(dock).getByRole('button', { name: '计划放大' })).toBeInTheDocument()
    expect(within(dock).getByRole('button', { name: '计划口径：周线性' })).toBeInTheDocument()
  })

  it('highlights amplified simulation summary and personal scope', () => {
    render(
      <PlanDock
        customers={customers}
        loading={false}
        personal
        planModel="daily_linear"
        plans={[
          basePlan({ id: 'PLAN-1', customerId: 'CUST-1', amplificationPct: '120.00' }),
          basePlan({ id: 'PLAN-2', customerId: 'CUST-2', amplificationPct: '115.00' }),
        ]}
        scenarioControl={<button type="button">计划放大</button>}
        showPlanModel={false}
        showPlanScenario
      />,
    )

    const summary = screen.getByText('当前为放大模拟态：华东新能源 120%、华南储能科技 115%（个人临时）')
    expect(summary).toHaveClass('stoka-plan-dock__status--warn')
  })

  it('shows plan model summary when only plan model selector is visible', () => {
    render(
      <PlanDock
        customers={customers}
        loading={false}
        modelSelector={<button type="button">计划口径：日线性</button>}
        personal={false}
        planModel="daily_linear"
        plans={[]}
        showPlanModel
        showPlanScenario={false}
      />,
    )

    expect(screen.getByText('当前计算口径：日线性')).toBeInTheDocument()
  })
})
