import '@testing-library/jest-dom/vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ALL_SANDBOX_MODULES,
  VALID_WORKFLOW_IDS,
  WorkflowDataflowPage,
  getWorkflowDefinition,
  type SandboxModuleKey,
  type WorkflowId,
} from '../../../../integrations/tradeLineage'
import { render } from '../App.testHelpers'

const FORBIDDEN_JARGON_PATTERN =
  /FormDesk|Calculator|Seal|用印|报价测算|利润测算|盈利测算|FE-|FG-|BC-|\bFE\b|\bFG\b|\bFC\b|\bFW\b|\bPD\b|\bPV\b|\bBC\b|\bPI\b|MWAC|POD|Hamilton|M:N|M2M|ISO\s*周|\b1B\b/

describe('WorkflowDataflowPage (6 workflows, lane-free clean DAG, 4-layer guidance cards, role lenses & drawer)', () => {
  afterEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('renders global workflow with 0 horizontal lanes, 0 redundant stream pills, 11 4-layer guidance cards, and zero jargon', () => {
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        onReturn={() => {}}
      />,
    )

    const root = screen.getByTestId('workflow-dataflow-page')
    expect(screen.getByRole('heading', { name: '全局业务总流程' })).toBeInTheDocument()

    // Zero horizontal lane containers & zero legacy stream filter pills
    expect(root.querySelectorAll('.wf-lanes, .wf-lane, [data-lane-id]')).toHaveLength(0)
    expect(screen.queryByRole('button', { name: '全部流向' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '费用与分摊' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-node-drawer')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重置试算基准' })).not.toBeInTheDocument()

    // Active apps badges for global = Folio, Pacta, Stoka, Richer
    const activeApps = within(screen.getByTestId('workflow-active-apps'))
    expect(activeApps.getByText('Folio')).toBeInTheDocument()
    expect(activeApps.getByText('Pacta')).toBeInTheDocument()
    expect(activeApps.getByText('Stoka')).toBeInTheDocument()
    expect(activeApps.getByText('Richer')).toBeInTheDocument()

    // All 11 global nodes present and each renders modulePath, actorRole, and workAction
    const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-node-id]'))
    expect(nodes).toHaveLength(11)
    for (const nodeEl of nodes) {
      expect(nodeEl.querySelector('[data-testid="workflow-node-module"]')?.textContent?.trim()).toBeTruthy()
      expect(nodeEl.querySelector('[data-testid="workflow-node-actor"]')?.textContent?.trim()).toBeTruthy()
      expect(nodeEl.querySelector('[data-testid="workflow-node-action"]')?.textContent?.trim()).toBeTruthy()
    }

    // Support nodes marked cleanly on G1 (Folio) and G5 (Stoka)
    expect(root.querySelector('[data-node-id="G1"]')).toHaveAttribute('data-support', 'true')
    expect(root.querySelector('[data-node-id="G5"]')).toHaveAttribute('data-support', 'true')

    // Zero forbidden jargon across entire first screen
    expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
  })

  it.each<
    {
      flowId: WorkflowId
      expectedNodeCount: number
      expectedApps: readonly string[]
      forbiddenApps: readonly string[]
      expectedTrackRows: string
    }
  >([
    {
      flowId: 'plan_supply',
      expectedNodeCount: 5,
      expectedApps: ['folio', 'stoka', 'pacta'],
      forbiddenApps: ['richer'],
      expectedTrackRows: 'upper,main,lower',
    },
    {
      flowId: 'contract_alloc',
      expectedNodeCount: 5,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
      expectedTrackRows: 'main,lower',
    },
    {
      flowId: 'dispatch_receipt',
      expectedNodeCount: 5,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
      expectedTrackRows: 'upper,main,lower',
    },
    {
      flowId: 'cost_alloc',
      expectedNodeCount: 5,
      expectedApps: ['pacta', 'richer'],
      forbiddenApps: ['folio', 'stoka'],
      expectedTrackRows: 'upper,main,lower',
    },
    {
      flowId: 'invoice_settle_margin',
      expectedNodeCount: 6,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
      expectedTrackRows: 'upper,main,lower',
    },
  ])(
    'renders specialized workflow $flowId with strict app scoping, dynamic track rows, 0 lanes, and zero jargon',
    ({ flowId, expectedNodeCount, expectedApps, forbiddenApps, expectedTrackRows }) => {
      const def = getWorkflowDefinition(flowId)
      render(
        <WorkflowDataflowPage
          flowId={flowId}
          authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        />,
      )

      const root = screen.getByTestId('workflow-dataflow-page')
      expect(screen.getByRole('heading', { name: def.title })).toBeInTheDocument()
      expect(root.querySelectorAll('.wf-lanes, .wf-lane, [data-lane-id]')).toHaveLength(0)
      expect(screen.getByTestId('workflow-dag-grid')).toHaveAttribute('data-track-rows', expectedTrackRows)

      const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-node-id]'))
      expect(nodes).toHaveLength(expectedNodeCount)

      const appBadges = Array.from(
        screen.getByTestId('workflow-active-apps').querySelectorAll<HTMLElement>('[data-app-badge]'),
      ).map((el) => el.dataset.appBadge)
      expect(appBadges).toEqual(expectedApps)

      const renderedNodeApps = new Set(nodes.map((el) => el.dataset.appKey))
      for (const forbidden of forbiddenApps) {
        expect(appBadges).not.toContain(forbidden)
        expect(renderedNodeApps.has(forbidden)).toBe(false)
        const capitalName = forbidden[0]!.toUpperCase() + forbidden.slice(1)
        expect(root.textContent ?? '').not.toContain(capitalName)
      }

      for (const nodeEl of nodes) {
        expect(nodeEl.querySelector('[data-testid="workflow-node-module"]')?.textContent?.trim()).toBeTruthy()
        expect(nodeEl.querySelector('[data-testid="workflow-node-actor"]')?.textContent?.trim()).toBeTruthy()
        expect(nodeEl.querySelector('[data-testid="workflow-node-action"]')?.textContent?.trim()).toBeTruthy()
      }

      expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
    },
  )

  it('switches 5 role lenses in place with inline operate/readonly/masked badges', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
      />,
    )

    // Switch to 业务员 lens
    await user.click(screen.getByRole('tab', { name: '业务员' }))
    const g5 = document.querySelector('[data-node-id="G5"]')!
    const g8 = document.querySelector('[data-node-id="G8"]')!
    const g9 = document.querySelector('[data-node-id="G9"]')!
    const g10 = document.querySelector('[data-node-id="G10"]')!
    const g11 = document.querySelector('[data-node-id="G11"]')!

    expect(g5).toHaveAttribute('data-role-state', 'masked')
    expect(g8).toHaveAttribute('data-role-state', 'operate')
    expect(g8).toHaveTextContent('本岗操作')
    expect(g8).toHaveTextContent('原件仅本人可见')
    expect(g9).toHaveAttribute('data-role-state', 'masked')
    expect(g9).toHaveTextContent('零金额隔离')
    expect(g10).toHaveAttribute('data-role-state', 'masked')
    expect(g11).toHaveAttribute('data-role-state', 'masked')

    // Switch to 制单与物流 lens
    await user.click(screen.getByRole('tab', { name: '制单与物流' }))
    expect(document.querySelector('[data-node-id="G4"]')).toHaveAttribute('data-role-state', 'operate')
    expect(document.querySelector('[data-node-id="G4"]')).toHaveTextContent('送货隐 /')
    expect(document.querySelector('[data-node-id="G7"]')).toHaveAttribute('data-role-state', 'masked')
  })

  it('opens on-demand right drawer on node click, cascades scenario presets, keeps null as —, and enforces zero-403 links', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(['pacta'])}
        onReturn={() => {}}
      />,
    )

    // Click G6 (订单管理 › 订单台账) -> opens right drawer
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G6"]')!)
    const drawer = await screen.findByTestId('workflow-node-drawer')
    expect(within(drawer).getByTestId('workflow-rollup-path')).toHaveTextContent('签收归拢')
    expect(within(drawer).getByText('✓ 可见 / 可操作')).toBeInTheDocument()
    expect(within(drawer).getByText('遮罩隔离 / 锁死边界')).toBeInTheDocument()
    expect(within(drawer).getByRole('button', { name: '动手微调参数 · 试算示例值' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // Click 在途破损锁采 scenario -> cascades delta pill & reveals 重置试算基准 button
    await user.click(within(drawer).getByRole('button', { name: '在途破损锁采' }))
    expect(within(drawer).getAllByTestId('workflow-delta-pill').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '重置试算基准' })).toBeInTheDocument()
    expect(document.querySelector('[data-node-id="G6"]')).toHaveTextContent('少40')

    // Hop to G11 (经营透视 · 配货与毛利看板) -> verify 3-level rollup & 外币未锁汇 melts to —
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G11"]')!)
    const updatedDrawer = await screen.findByTestId('workflow-node-drawer')
    expect(within(updatedDrawer).getByTestId('workflow-rollup-path')).toHaveTextContent('单笔订单毛利')
    await user.click(within(updatedDrawer).getByRole('button', { name: '外币未锁汇' }))
    expect(within(updatedDrawer).getByRole('alert')).toHaveTextContent('显示 —')
    expect(document.querySelector('[data-node-id="G11"]')).toHaveTextContent('—')

    // Pacta-only user sees readonly Richer owner note, zero 403 Richer links
    const dialog = screen.getByRole('dialog', { name: '经营透视与毛利' })
    expect(within(dialog).getByText(/由财务团队在 Richer 财务台处理/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('link', { name: /Richer/ })).not.toBeInTheDocument()

    // Clicking G1 falls back to Pacta catalog link cleanly & shows zero FE/FG jargon
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G1"]')!)
    const g1Dialog = screen.getByRole('dialog', { name: '共同基础资料' })
    expect(g1Dialog.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
    expect(within(g1Dialog).getByRole('link', { name: /Pacta 往来公司/ })).toHaveAttribute(
      'href',
      '/trada/pacta/?view=folio-counterparties',
    )

    // Reset baseline hides 重置试算基准 again
    await user.click(screen.getByRole('button', { name: '重置试算基准' }))
    expect(screen.queryByRole('button', { name: '重置试算基准' })).not.toBeInTheDocument()

    expect(VALID_WORKFLOW_IDS).toHaveLength(6)
  })
})
