import '@testing-library/jest-dom/vitest'
import { screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it } from 'vitest'
import {
  TradeLineageSandbox,
  allocateCentsByHamilton,
  computeTopic1,
  computeTopic2,
  computeTopic3,
  computeTopic4,
  computeTopic5,
  computeTopic6,
  createDefaultSandboxState,
  type SandboxTopicId,
} from '../../../../integrations/tradeLineage'
import { useState } from 'react'
import { render } from '../App.testHelpers'

function SandboxHarness({ initialTopic = 'overview' }: { initialTopic?: SandboxTopicId }) {
  const [topic, setTopic] = useState<SandboxTopicId>(initialTopic)
  return (
    <TradeLineageSandbox
      mode="fullscreen"
      topic={topic}
      onTopicChange={setTopic}
      onReturnToOverview={() => {}}
    />
  )
}

describe('TradeLineageSandbox UI & 1:1 formula regression', () => {
  it('renders 3-lane overview, filters by role perspective, and updates bottom live-location bar', async () => {
    const user = userEvent.setup()
    render(<SandboxHarness initialTopic="overview" />)

    expect(screen.getByRole('region', { name: 'Folio Pacta Richer 三泳道业财总览' })).toBeInTheDocument()
    expect(screen.getByText('泳道 1 · 资料底座（唯一主数据与底层合同源）')).toBeInTheDocument()
    expect(screen.getByText('泳道 2 · 合同履约工作台（业务员 100% 闭环）')).toBeInTheDocument()
    expect(screen.getByText('泳道 3 · 管理会计与贸易 BI（含税账本与 5 类锁账护栏）')).toBeInTheDocument()

    // Switch role perspective to 业务员 -> switches overview cards to zero-amount mode
    await user.click(screen.getByRole('tab', { name: '业务员' }))
    expect(screen.getByText('仅 8 项票头 · 本人隔离')).toBeInTheDocument()
    expect(screen.getByRole('contentinfo', { name: '当前节点现网落点指引' })).toBeInTheDocument()
  })

  it('switches across Topics 1-6 and verifies dual-screen lock 409 block vs upload_pod allow', async () => {
    const user = userEvent.setup()
    render(<SandboxHarness initialTopic="1" />)

    // Topic 1: trying framework contract shows hard block alert
    await user.click(screen.getByRole('tab', { name: '框架合同 FW-1000' }))
    expect(screen.getByRole('alert')).toHaveTextContent('禁止直挂订单')

    // Topic 3: switch to 3-way 100 CNY remainder test
    await user.click(screen.getByRole('tab', { name: '③ 业务费用' }))
    await user.click(screen.getByRole('button', { name: '一键测 100 元 3 单尾差' }))
    expect(screen.getAllByText(/33\.34 CNY/).length).toBeGreaterThanOrEqual(1)

    // Topic 4: dual-screen invoice red-offset 409 guard
    await user.click(screen.getByRole('tab', { name: '④ 发票协同' }))
    expect(screen.getByText('左端：Pacta 业务端（物理零金额区）')).toBeInTheDocument()
    expect(screen.getByText('右端：Richer 财务端（含税账本与多对多拆挂）')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '试红冲 70 万 (409)' }))
    expect(screen.getByRole('alert')).toHaveTextContent('409 拦截')

    // Topic 5: dual-screen lock test -> edit blocked 409, upload_pod allowed 200
    await user.click(screen.getByRole('tab', { name: '⑤ 对账与锁账' }))
    await user.click(screen.getByRole('button', { name: '改实收箱数' }))
    expect(screen.getByRole('alert')).toHaveTextContent('409 财务锁账拦截')
    await user.click(screen.getByRole('button', { name: '补传签收单' }))
    expect(screen.getByRole('alert')).toHaveTextContent('200 放行')

    // Topic 6: missing purchase price melts margin to — (never 0)
    await user.click(screen.getByRole('tab', { name: '⑥ 毛利核算' }))
    await user.click(screen.getByRole('switch', { name: '清空采购单价或备库未定价' }))
    expect(screen.getByRole('alert')).toHaveTextContent('严禁补 0 虚增利润')
  })

  it('keeps core sandboxEngine production formula invariants green inside platform suite', () => {
    const state = createDefaultSandboxState()
    expect(computeTopic1({ ...state.topic1, addendumMode: 'override' }).frameworkRemainingTons).toBe(30)
    expect(computeTopic2({ ...state.topic2, returnDisposition: 'damaged_loss' }).purchaseContractDeductedCartons).toBe(1000)
    expect(allocateCentsByHamilton(10000, [
      { lineKey: 'line:B', orderCode: 'PD-2', dealLabel: 'B', weightDeciKg: 100000 },
      { lineKey: 'line:A', orderCode: 'PD-1', dealLabel: 'A', weightDeciKg: 100000 },
      { lineKey: 'line:C', orderCode: 'PD-3', dealLabel: 'C', weightDeciKg: 100000 },
    ]).find((r) => r.lineKey === 'line:A')?.allocatedCents).toBe(3334)
    expect(computeTopic3(state.topic3).totalMayCrossMonthDeltaCny).toBe(-500)
    expect(computeTopic4({ ...state.topic4, redInvoiceAmountCny: 700000 }).redInvoiceBlockedReason).toContain('409')
    expect(computeTopic5({
      ...state.topic5,
      paymentScenario: 'unbilled_then_invoiced',
      unbilledDirectPaidCny: 400000,
      paymentAmountCny: 800000,
    }).dualPathInvoiceAllocCapCny).toBe(600000)
    expect(computeTopic6({ ...state.topic6, missingPurchaseUnitPrice: true }).layers[1]?.grossMarginCny).toBeNull()
  })
})
