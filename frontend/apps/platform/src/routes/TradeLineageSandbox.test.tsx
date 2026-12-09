import '@testing-library/jest-dom/vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_SANDBOX_MODULES,
  WorkflowDataflowPage,
  type SandboxModuleKey,
} from '../../../../integrations/tradeLineage'
import { render } from '../App.testHelpers'

function countChineseChars(text: string): number {
  const matches = text.match(/[\u4e00-\u9fff]/g)
  return matches ? matches.length : 0
}

describe('WorkflowDataflowPage (minimal composite topology, 5 role lenses, progressive drawer & permission gating)', () => {
  afterEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('renders clean first screen with <= 260 Chinese chars, zero demo yellow banner, zero retired apps/jargon, and 11 core nodes', () => {
    render(
      <WorkflowDataflowPage
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        onReturn={() => {}}
      />,
    )

    const root = screen.getByTestId('workflow-dataflow-page')
    expect(screen.getByRole('heading', { name: '工作流' })).toBeInTheDocument()
    expect(within(root).getByText('Flow')).toBeInTheDocument()

    // No legacy sandbox noise, retired apps, or internal abbreviations on first screen
    expect(screen.queryByText(/虚构教学演示数据/)).not.toBeInTheDocument()
    expect(screen.queryByText(/业财规则沙盘/)).not.toBeInTheDocument()
    expect(screen.queryByText(/一句话结论/)).not.toBeInTheDocument()
    expect(screen.queryByRole('tab', { name: /① 合同与额度/ })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-node-drawer')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重置基准' })).not.toBeInTheDocument()

    const firstScreenText = root.textContent ?? ''
    expect(firstScreenText).not.toMatch(/FormDesk|Calculator|Seal|用印|报价测算|利润测算|\bFE\b|\bFG\b|MWAC|POD|Hamilton|M:N/)

    // All 11 core topology nodes present (N3 removed)
    const nodes = root.querySelectorAll('[data-node-id]')
    expect(nodes).toHaveLength(11)
    expect(document.querySelector('[data-node-id="N3"]')).toBeNull()

    // 4 lanes top-to-bottom: 合同与费用 -> 订单与交票 -> 财务与归拢 -> 资料与库存 (Folio & Stoka at bottom laneD)
    const lanes = Array.from(root.querySelectorAll<HTMLElement>('[data-lane-id]'))
    expect(lanes.map((lane) => lane.dataset.laneId)).toEqual(['laneA', 'laneB', 'laneC', 'laneD'])
    expect(lanes.map((lane) => lane.querySelector('.wf-lane-rail__title')?.textContent)).toEqual([
      '合同与费用',
      '订单与交票',
      '财务与归拢',
      '资料与库存',
    ])
    const bottomLane = lanes[3]!
    expect(bottomLane.querySelector('[data-node-id="N1"]')).not.toBeNull()
    expect(bottomLane.querySelector('[data-node-id="N2"]')).not.toBeNull()

    // Scale badges (1→N / N→1) render cleanly on split and rollup nodes
    const scaleBadges = Array.from(root.querySelectorAll('[data-testid="workflow-node-scale-badge"]')).map(
      (el) => el.textContent,
    )
    expect(scaleBadges).toContain('1→N')
    expect(scaleBadges).toContain('N→1')

    // First-screen visible Chinese characters must stay strictly <= 260
    const visibleChineseCount = countChineseChars(firstScreenText)
    expect(visibleChineseCount).toBeLessThanOrEqual(260)
  })

  it('switches 5 role lenses in place with real masking/readonly states and highlights streams', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        onReturn={() => {}}
      />,
    )

    // Switch to 业务员 lens
    await user.click(screen.getByRole('tab', { name: '业务员' }))
    const n2 = document.querySelector('[data-node-id="N2"]')!
    const n9 = document.querySelector('[data-node-id="N9"]')!
    const n10 = document.querySelector('[data-node-id="N10"]')!
    const n11 = document.querySelector('[data-node-id="N11"]')!
    const n12 = document.querySelector('[data-node-id="N12"]')!

    expect(n2).toHaveAttribute('data-role-state', 'masked')
    expect(n9).toHaveAttribute('data-role-state', 'operate')
    expect(n9).toHaveTextContent('原件仅本人可见')
    expect(n10).toHaveAttribute('data-role-state', 'masked')
    expect(n11).toHaveAttribute('data-role-state', 'masked')
    expect(n12).toHaveAttribute('data-role-state', 'masked')

    // Switch to 制单与物流 lens
    await user.click(screen.getByRole('tab', { name: '制单与物流' }))
    expect(document.querySelector('[data-node-id="N6"]')).toHaveAttribute('data-role-state', 'operate')
    expect(document.querySelector('[data-node-id="N6"]')).toHaveTextContent('送货隐 /')
    expect(document.querySelector('[data-node-id="N8"]')).toHaveAttribute('data-role-state', 'masked')

    // Stream pill toggle dims unrelated nodes & toggles back on second click
    const costStreamBtn = screen.getByRole('button', { name: '费用与分摊' })
    await user.click(costStreamBtn)
    expect(costStreamBtn).toHaveAttribute('aria-pressed', 'true')
    expect(document.querySelector('[data-node-id="N8"]')).toHaveClass('is-highlighted')
    expect(document.querySelector('[data-node-id="N2"]')).toHaveClass('is-dimmed')

    await user.click(costStreamBtn)
    expect(costStreamBtn).toHaveAttribute('aria-pressed', 'false')
    expect(document.querySelector('[data-node-id="N2"]')).not.toHaveClass('is-dimmed')
  })

  it('opens on-demand right drawer on node click, cascades scenario presets with delta pills, keeps null as —, and enforces zero-403 links', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        authorizedApps={new Set<SandboxModuleKey>(['pacta'])}
        onReturn={() => {}}
      />,
    )

    // Click N7 -> opens right drawer with rollup path bar, visibility checklist, formula slip, scenarios, and collapsed tuner
    await user.click(screen.getByRole('button', { name: /订单实收归拢/ }))
    const drawer = await screen.findByTestId('workflow-node-drawer')
    expect(within(drawer).getByTestId('workflow-rollup-path')).toHaveTextContent('签收归拢')
    expect(within(drawer).getByText('✓ 可见 / 可操作')).toBeInTheDocument()
    expect(within(drawer).getByText('遮罩隔离 / 锁死边界')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: '动手微调参数 · 试算示例值' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // Click 在途破损锁采 scenario -> cascades delta pill & reveals 重置基准 button
    await user.click(within(drawer).getByRole('button', { name: '在途破损锁采' }))
    expect(within(drawer).getAllByTestId('workflow-delta-pill').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '重置基准' })).toBeInTheDocument()
    expect(document.querySelector('[data-node-id="N7"]')).toHaveTextContent('少40')

    // Hop to N12 via canvas click -> seamlessly updates drawer; verify 3-level rollup & 外币未锁汇 melts to — (never 0)
    await user.click(screen.getByRole('button', { name: /三级毛利总归拢/ }))
    const updatedDrawer = await screen.findByTestId('workflow-node-drawer')
    expect(within(updatedDrawer).getByTestId('workflow-rollup-path')).toHaveTextContent('单笔订单毛利')
    expect(within(updatedDrawer).getByRole('tab', { name: '签约预计（合同组）' })).toBeInTheDocument()
    expect(within(updatedDrawer).getByRole('tab', { name: '订单→归组毛利' })).toBeInTheDocument()
    expect(within(updatedDrawer).getByRole('tab', { name: '月度核实总毛利' })).toBeInTheDocument()
    await user.click(within(updatedDrawer).getByRole('button', { name: '外币未锁汇' }))
    expect(within(updatedDrawer).getByRole('alert')).toHaveTextContent('显示 —')
    expect(document.querySelector('[data-node-id="N12"]')).toHaveTextContent('—')

    // Pacta-only user sees readonly Richer owner note, zero 403 Richer links
    const dialog = screen.getByRole('dialog', { name: '三级毛利总归拢' })
    expect(within(dialog).getByText(/由财务团队在 Richer 财务台处理/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('link', { name: /Richer/ })).not.toBeInTheDocument()

    // Clicking N1 (基础资料基座) falls back to Pacta catalog link cleanly & shows zero FE/FG jargon
    await user.click(screen.getByRole('button', { name: /基础资料基座/ }))
    const n1Dialog = screen.getByRole('dialog', { name: '基础资料基座' })
    expect(n1Dialog.textContent ?? '').not.toMatch(/\bFE\b|\bFG\b|FE-|FG-/)
    expect(within(n1Dialog).getByRole('link', { name: /Pacta 往来集团/ })).toHaveAttribute(
      'href',
      '/trada/pacta/?view=folio-groups',
    )

    // Reset baseline hides 重置基准 again
    await user.click(screen.getByRole('button', { name: '重置基准' }))
    expect(screen.queryByRole('button', { name: '重置基准' })).not.toBeInTheDocument()
  })
})
