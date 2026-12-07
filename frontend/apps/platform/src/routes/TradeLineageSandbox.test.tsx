import '@testing-library/jest-dom/vitest'
import { screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import {
  ALL_SANDBOX_MODULES,
  SandboxEntryButton,
  TradeLineageSandbox,
  computeSandboxChain,
  createDefaultSandboxState,
  type SandboxModuleKey,
  type SandboxTopicId,
} from '../../../../integrations/tradeLineage'
import { render } from '../App.testHelpers'

function SandboxHarness({
  initialTopic = 'overview',
  authorizedApps = new Set<SandboxModuleKey>(ALL_SANDBOX_MODULES),
}: {
  initialTopic?: SandboxTopicId
  authorizedApps?: ReadonlySet<SandboxModuleKey>
}) {
  const [topic, setTopic] = useState<SandboxTopicId>(initialTopic)
  return (
    <TradeLineageSandbox
      mode="fullscreen"
      topic={topic}
      authorizedApps={authorizedApps}
      onTopicChange={setTopic}
      onReturn={() => {}}
    />
  )
}

describe('TradeLineageSandbox UI, Q&A presets, delta highlight, drawer, and permission gating', () => {
  afterEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('renders clear demo disclaimer, 3-lane overview with inspector panel, and hides 403 Richer links for Pacta-only users', async () => {
    const user = userEvent.setup()
    render(
      <SandboxHarness
        initialTopic="overview"
        authorizedApps={new Set<SandboxModuleKey>(['pacta'])}
      />,
    )

    expect(screen.getByTestId('sandbox-demo-banner')).toHaveTextContent('虚构教学演示数据')
    const canvas = screen.getByRole('region', { name: 'Folio Pacta Richer 三泳道业财总览' })
    expect(canvas).toBeInTheDocument()

    // Clicking a Richer overview card updates the right-side inspector without rendering a 403 Richer link
    await user.click(within(canvas).getByRole('button', { name: /打包对账、核销与反向锁账/ }))
    const inspector = screen.getByTestId('sandbox-overview-inspector')
    expect(within(inspector).getByRole('heading', { name: '打包对账、核销与反向锁账' })).toBeInTheDocument()
    expect(within(inspector).getByText(/由财务团队在 Richer 财务台处理/)).toBeInTheDocument()
    expect(within(inspector).queryByRole('link', { name: /Richer/ })).not.toBeInTheDocument()

    // Clicking a Folio card falls back cleanly to Pacta catalog link
    await user.click(within(canvas).getByRole('button', { name: /往来集团与签约主体/ }))
    expect(within(inspector).getByRole('link', { name: /Pacta 往来集团/ })).toHaveAttribute(
      'href',
      '/trada/pacta/?view=folio-groups',
    )

    // Role perspective switches cards to zero-amount view
    await user.click(screen.getByRole('tab', { name: '业务员' }))
    expect(screen.getByText('仅 8 项票头 · 本人原件隔离')).toBeInTheDocument()
  })

  it('runs one-click business Q&A presets with Before -> After delta pills and cross-topic cascade', async () => {
    const user = userEvent.setup()
    render(<SandboxHarness initialTopic="1" />)

    // Topic 1: click cross-contract split Q&A -> updates headline, delta pill, and live thread strip
    await user.click(screen.getByRole('button', { name: /这单发 1,200 箱超出主合同上限/ }))
    expect(screen.getByTestId('sandbox-headline')).toHaveTextContent('自动顺延到增量补充协议')
    expect(screen.getAllByTestId('sandbox-delta-pill').length).toBeGreaterThan(0)
    expect(screen.getByTestId('sandbox-thread-strip')).toHaveTextContent('1200 箱')

    // Topic 2: damaged loss Q&A cascades shortage into live thread strip
    await user.click(screen.getByRole('tab', { name: '② 履约与签收' }))
    await user.click(screen.getByRole('button', { name: /货在路上损坏 40 箱/ }))
    expect(screen.getByTestId('sandbox-headline')).toHaveTextContent('采购额度不退')
    expect(screen.getByTestId('sandbox-thread-strip')).toHaveTextContent('1160 箱')

    // Topic 3: 100 CNY 3-way remainder Q&A
    await user.click(screen.getByRole('tab', { name: '③ 同车费用' }))
    await user.click(screen.getByRole('button', { name: /100 元均分 3 张等重订单/ }))
    expect(screen.getAllByText(/33\.34 CNY/).length).toBeGreaterThanOrEqual(1)

    // Topic 4: red-invoice guard Q&A (plain language, no raw 409)
    await user.click(screen.getByRole('tab', { name: '④ 交票协同' }))
    await user.click(screen.getByRole('button', { name: /财务想红冲 70 万为什么被系统拦住/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('系统已拦截')
    expect(screen.getByRole('alert')).not.toHaveTextContent('409')

    // Topic 5: locked edit blocked vs upload POD allowed
    await user.click(screen.getByRole('tab', { name: '⑤ 对账与锁账' }))
    await user.click(screen.getByRole('button', { name: /财务对账确认后，业务去改箱数或删单会怎样/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('已被财务锁账拦截')
    await user.click(screen.getByRole('button', { name: /业务还能补传客户签收单吗/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('允许上传')

    // Topic 6: unlocked FX melts margin to — without coercing to 0
    await user.click(screen.getByRole('tab', { name: '⑥ 毛利核算' }))
    await user.click(screen.getByRole('button', { name: /外币采购没锁汇率时/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('显示 —')
  })

  it('opens an in-place right Drawer from SandboxEntryButton without calling window.open', async () => {
    const user = userEvent.setup()
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    render(<SandboxEntryButton topic="3" sourceApp="pacta" isPlatformAdmin={false} />)
    await user.click(screen.getByRole('button', { name: '业财规则沙盘' }))

    expect(openSpy).not.toHaveBeenCalled()
    const dialog = await screen.findByRole('dialog', { name: '业财规则沙盘' })
    expect(within(dialog).getByTestId('sandbox-demo-banner')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '全屏打开完整沙盘' })).toBeInTheDocument()
    // Non-admin Pacta user never sees 403 Richer links inside drawer
    expect(within(dialog).queryByRole('link', { name: /Richer/ })).not.toBeInTheDocument()

    // Baseline invariant sanity check
    expect(computeSandboxChain(createDefaultSandboxState()).topic5.isAnyLockActive).toBe(false)
  })
})
