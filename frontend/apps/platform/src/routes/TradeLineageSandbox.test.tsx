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

describe('WorkflowDataflowPage (6 workflows, stage-column overview <-> in-place focus lanes, role lenses & live cascade)', () => {
  afterEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('renders global workflow in 0-click stage-01 horizontal accordion focus mode, supports switching to 5-column overview with 11 4-layer cards, zero overlay drawer, and zero jargon', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        onReturn={() => {}}
      />,
    )

    const root = screen.getByTestId('workflow-dataflow-page')
    // 0-click first load: already in focus accordion mode on Stage 01 (lead node G2)
    expect(root).toHaveAttribute('data-view-mode', 'focus')
    expect(screen.getByRole('heading', { name: '全局业务总流程' })).toBeInTheDocument()

    // Zero legacy lane containers, zero overlay drawer
    expect(root.querySelectorAll('.wf-lanes, .wf-lane, [data-lane-id]')).toHaveLength(0)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重置试算基准' })).not.toBeInTheDocument()

    const board = screen.getByTestId('workflow-stage-board')
    expect(board).toHaveAttribute('data-mode', 'focus')
    expect(board).toHaveAttribute('data-cols', '5')
    expect(board).toHaveAttribute('data-focused-col', '1')
    const stageCols = screen.getAllByTestId('workflow-stage-col')
    expect(stageCols).toHaveLength(5)
    expect(stageCols[0]).toHaveAttribute('data-active', 'true')
    expect(stageCols[1]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[2]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[3]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[4]).toHaveAttribute('data-condensed', 'true')
    // Stage 01 expands ALL nodes in the stage (G2 Pacta upper primary + G1 Folio lower support) in full single-column detail
    const stage1Inspectors = screen.getAllByTestId('workflow-node-inspector')
    expect(stage1Inspectors.map((el) => el.dataset.nodeId)).toEqual(['G2', 'G1'])
    expect(stage1Inspectors[0]).toHaveAttribute('data-primary-focus', 'true')
    expect(screen.queryByTestId('workflow-sibling-strip')).not.toBeInTheDocument()

    // Active apps badges for global = Folio, Pacta, Stoka, Richer
    const activeApps = within(screen.getByTestId('workflow-active-apps'))
    expect(activeApps.getByText('Folio')).toBeInTheDocument()
    expect(activeApps.getByText('Pacta')).toBeInTheDocument()
    expect(activeApps.getByText('Stoka')).toBeInTheDocument()
    expect(activeApps.getByText('Richer')).toBeInTheDocument()

    // Zero forbidden jargon on default focus first screen
    expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)

    // Switch to 五列平铺 (overview) -> all 11 global 4-layer cards present
    await user.click(screen.getByRole('button', { name: '五列平铺' }))
    expect(board).toHaveAttribute('data-mode', 'overview')
    expect(screen.queryByTestId('workflow-node-inspector')).not.toBeInTheDocument()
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

    // Zero forbidden jargon across overview screen
    expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
  })

  it.each<{
    flowId: WorkflowId
    expectedNodeCount: number
    expectedStageCount: number
    expectedApps: readonly string[]
    forbiddenApps: readonly string[]
  }>([
    {
      flowId: 'plan_supply',
      expectedNodeCount: 5,
      expectedStageCount: 4,
      expectedApps: ['folio', 'stoka', 'pacta'],
      forbiddenApps: ['richer'],
    },
    {
      flowId: 'contract_alloc',
      expectedNodeCount: 5,
      expectedStageCount: 4,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
    },
    {
      flowId: 'dispatch_receipt',
      expectedNodeCount: 5,
      expectedStageCount: 4,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
    },
    {
      flowId: 'cost_alloc',
      expectedNodeCount: 5,
      expectedStageCount: 4,
      expectedApps: ['pacta', 'richer'],
      forbiddenApps: ['folio', 'stoka'],
    },
    {
      flowId: 'invoice_settle_margin',
      expectedNodeCount: 6,
      expectedStageCount: 4,
      expectedApps: ['folio', 'pacta', 'richer'],
      forbiddenApps: ['stoka'],
    },
  ])(
    'renders specialized workflow $flowId in 0-click stage-01 focus accordion with strict app scoping, stage columns, and zero jargon',
    async ({ flowId, expectedNodeCount, expectedStageCount, expectedApps, forbiddenApps }) => {
      const user = userEvent.setup()
      const def = getWorkflowDefinition(flowId)
      render(
        <WorkflowDataflowPage
          flowId={flowId}
          authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
        />,
      )

      const root = screen.getByTestId('workflow-dataflow-page')
      const board = screen.getByTestId('workflow-stage-board')
      expect(screen.getByRole('heading', { name: def.title })).toBeInTheDocument()
      expect(board).toHaveAttribute('data-mode', 'focus')
      expect(board).toHaveAttribute('data-focused-col', '1')
      expect(screen.getAllByTestId('workflow-node-inspector').length).toBeGreaterThanOrEqual(1)
      expect(screen.getAllByTestId('workflow-stage-col')).toHaveLength(expectedStageCount)

      const appBadges = Array.from(
        screen.getByTestId('workflow-active-apps').querySelectorAll<HTMLElement>('[data-app-badge]'),
      ).map((el) => el.dataset.appBadge)
      expect(appBadges).toEqual(expectedApps)

      // Strict app scoping holds even in 0-click focus mode
      for (const forbidden of forbiddenApps) {
        expect(appBadges).not.toContain(forbidden)
        const capitalName = forbidden[0]!.toUpperCase() + forbidden.slice(1)
        expect(root.textContent ?? '').not.toContain(capitalName)
      }
      expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)

      // Switch to 全列平铺 to verify every 4-layer node card in overview
      await user.click(screen.getByRole('button', { name: '全列平铺' }))
      const nodes = Array.from(root.querySelectorAll<HTMLElement>('[data-node-id]'))
      expect(nodes).toHaveLength(expectedNodeCount)

      const renderedNodeApps = new Set(nodes.map((el) => el.dataset.appKey))
      for (const forbidden of forbiddenApps) {
        expect(renderedNodeApps.has(forbidden)).toBe(false)
      }

      for (const nodeEl of nodes) {
        expect(nodeEl.querySelector('[data-testid="workflow-node-module"]')?.textContent?.trim()).toBeTruthy()
        expect(nodeEl.querySelector('[data-testid="workflow-node-actor"]')?.textContent?.trim()).toBeTruthy()
        expect(nodeEl.querySelector('[data-testid="workflow-node-action"]')?.textContent?.trim()).toBeTruthy()
      }

      expect(root.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
    },
  )

  it('expands all nodes of a focused stage column in full single-column detail with slim signal rails, switches cross-col stages, and exits via Esc or 五列平铺', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
      />,
    )

    // Click G3 in Stage 2 (配货与排车) -> expands ALL 3 nodes (G3, G4, G5) in full detail without any overlay dialog or collapsed sibling strips
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G3"]')!)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    const board = screen.getByTestId('workflow-stage-board')
    expect(board).toHaveAttribute('data-mode', 'focus')
    expect(board).toHaveAttribute('data-focused-col', '2')

    const stageCols = screen.getAllByTestId('workflow-stage-col')
    expect(stageCols[1]).toHaveAttribute('data-active', 'true')
    expect(stageCols[0]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[2]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[3]).toHaveAttribute('data-condensed', 'true')
    expect(stageCols[4]).toHaveAttribute('data-condensed', 'true')

    // Focused column shows full inspectors for G3, G4, and G5 (zero sibling strips)
    const stage2Inspectors = screen.getAllByTestId('workflow-node-inspector')
    expect(stage2Inspectors.map((el) => el.dataset.nodeId)).toEqual(['G3', 'G4', 'G5'])
    expect(stage2Inspectors[0]).toHaveAttribute('data-primary-focus', 'true')
    expect(screen.queryByTestId('workflow-sibling-strip')).not.toBeInTheDocument()

    // Other 4 columns show 8 slim signal rail micro-cards total (11 - 3 = 8)
    expect(screen.getAllByTestId('workflow-rail-card')).toHaveLength(8)

    // Click rail card G10 in column 5 -> switches focus cleanly to column 5 and unfolds both G10 and G11
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G10"]')!)
    const stage5Inspectors = screen.getAllByTestId('workflow-node-inspector')
    expect(stage5Inspectors.map((el) => el.dataset.nodeId)).toEqual(['G10', 'G11'])
    expect(stage5Inspectors[0]).toHaveAttribute('data-primary-focus', 'true')
    expect(board).toHaveAttribute('data-focused-col', '5')

    // Keyboard shortcut '1' focuses column 1 (unfolds G2 primary & G1 support in trackRow order)
    await user.keyboard('1')
    const backStage1 = screen.getAllByTestId('workflow-node-inspector')
    expect(backStage1.map((el) => el.dataset.nodeId)).toEqual(['G2', 'G1'])
    expect(backStage1[0]).toHaveAttribute('data-primary-focus', 'true')
    expect(board).toHaveAttribute('data-focused-col', '1')

    // Keyboard Escape returns to multi-column overview
    await user.keyboard('{Escape}')
    expect(board).toHaveAttribute('data-mode', 'overview')
    expect(screen.queryByTestId('workflow-node-inspector')).not.toBeInTheDocument()

    // Topbar button enters focus, and 五列平铺 exits back to overview
    await user.click(screen.getByRole('button', { name: '单阶段聚焦' }))
    expect(board).toHaveAttribute('data-mode', 'focus')
    await user.click(screen.getByRole('button', { name: '五列平铺' }))
    expect(board).toHaveAttribute('data-mode', 'overview')
  })

  it('switches 5 role lenses in place with inline operate/readonly/masked badges and explicit — isolation', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES)}
      />,
    )

    const roleLensTabs = screen.getByRole('tablist', { name: '岗位视角切换' })

    // Switch to 五列平铺 first to check full 4-layer cards under 业务员 lens
    await user.click(screen.getByRole('button', { name: '五列平铺' }))
    await user.click(within(roleLensTabs).getByRole('tab', { name: '业务员' }))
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
    expect(g9).toHaveTextContent('—')
    expect(g10).toHaveAttribute('data-role-state', 'masked')
    expect(g11).toHaveAttribute('data-role-state', 'masked')

    // Switch to 制单与物流 lens -> verify zero-amount isolation on financial nodes in both overview and focus rails
    await user.click(within(roleLensTabs).getByRole('tab', { name: '制单与物流' }))
    expect(document.querySelector('[data-node-id="G4"]')).toHaveAttribute('data-role-state', 'operate')
    expect(document.querySelector('[data-node-id="G4"]')).toHaveTextContent('送货隐 /')
    expect(document.querySelector('[data-node-id="G7"]')).toHaveAttribute('data-role-state', 'masked')
    expect(document.querySelector('[data-node-id="G11"]')).toHaveTextContent('零金额隔离 —')

    await user.click(document.querySelector<HTMLElement>('[data-node-id="G4"]')!)
    expect(document.querySelector('[data-node-id="G10"]')).toHaveTextContent('零金额隔离 —')
    expect(document.querySelector('[data-node-id="G11"]')).toHaveTextContent('零金额隔离 —')
  })

  it('cascades scenario presets and reverse financial locks live across collapsed signal rails, keeps null as —, and enforces zero-403 links', async () => {
    const user = userEvent.setup()
    render(
      <WorkflowDataflowPage
        flowId="global"
        authorizedApps={new Set<SandboxModuleKey>(['pacta'])}
        onReturn={() => {}}
      />,
    )

    // Click G6 (订单台账与签收) -> expands column 3 in place
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G6"]')!)
    const inspector = screen.getByTestId('workflow-node-inspector')
    expect(within(inspector).getByTestId('workflow-rollup-path')).toHaveTextContent('签收归拢')
    expect(within(inspector).getByText('✓ 可见 / 可操作')).toBeInTheDocument()
    expect(within(inspector).getByText('遮罩隔离 / 锁死边界')).toBeInTheDocument()
    expect(within(inspector).getByRole('button', { name: '动手微调参数 · 试算示例值' })).toHaveAttribute(
      'aria-expanded',
      'false',
    )

    // Trigger 在途破损锁采 -> updates G6 live AND updates collapsed signal rail G11 live
    const g11Before = document.querySelector('[data-node-id="G11"]')?.textContent
    await user.click(within(inspector).getByRole('button', { name: '在途破损锁采' }))
    expect(within(inspector).getAllByTestId('workflow-delta-pill').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '重置试算基准' })).toBeInTheDocument()
    expect(inspector).toHaveTextContent('少40')
    expect(document.querySelector('[data-node-id="G11"]')?.textContent).not.toBe(g11Before)

    // Switch to Stage 5 (G10 + G11 both expanded) -> trigger 对账锁死改单 on G10 -> upstream condensed rail cards light up with 已反锁
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G10"]')!)
    const g10Inspector = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="G10"]')!
    expect(g10Inspector).toBeTruthy()
    await user.click(within(g10Inspector).getByRole('button', { name: '对账锁死改单' }))
    expect(screen.getByTestId('workflow-lock-banner')).toHaveTextContent('财务反锁已激活')
    expect(document.querySelector('[data-node-id="G2"]')).toHaveAttribute('data-locked', 'true')
    expect(document.querySelector('[data-node-id="G4"]')).toHaveAttribute('data-locked', 'true')
    expect(document.querySelector('[data-node-id="G6"]')).toHaveAttribute('data-locked', 'true')
    expect(document.querySelector('[data-node-id="G7"]')).toHaveAttribute('data-locked', 'true')

    // Sibling G11 is ALREADY expanded right below G10 in Stage 5 -> verify 外币未锁汇 melts to — & zero 403 Richer links for Pacta-only user
    const g11Inspector = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="G11"]')!
    expect(g11Inspector).toBeTruthy()
    expect(within(g11Inspector).getByTestId('workflow-rollup-path')).toHaveTextContent('单笔订单毛利')
    await user.click(within(g11Inspector).getByRole('button', { name: '外币未锁汇' }))
    expect(within(g11Inspector).getByRole('alert')).toHaveTextContent('显示 —')
    expect(g11Inspector).toHaveTextContent('—')
    expect(within(g11Inspector).getByText(/由财务团队在 Richer 财务台处理/)).toBeInTheDocument()
    expect(within(g11Inspector).queryByRole('link', { name: /Richer/ })).not.toBeInTheDocument()

    // Click G1 on rail -> unfolds Stage 1 (G1 & G2) & falls back to Pacta catalog link cleanly & shows zero FE/FG jargon
    await user.click(document.querySelector<HTMLElement>('[data-node-id="G1"]')!)
    const g1Inspector = document.querySelector<HTMLElement>('[data-testid="workflow-node-inspector"][data-node-id="G1"]')!
    expect(g1Inspector).toBeTruthy()
    expect(g1Inspector.textContent ?? '').not.toMatch(FORBIDDEN_JARGON_PATTERN)
    expect(within(g1Inspector).getByRole('link', { name: /Pacta 往来公司/ })).toHaveAttribute(
      'href',
      '/trada/pacta/?view=folio-counterparties',
    )

    // Reset baseline hides 重置试算基准 and clears financial lock banner
    await user.click(screen.getByRole('button', { name: '重置试算基准' }))
    expect(screen.queryByRole('button', { name: '重置试算基准' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('workflow-lock-banner')).not.toBeInTheDocument()

    expect(VALID_WORKFLOW_IDS).toHaveLength(6)
  })
})
