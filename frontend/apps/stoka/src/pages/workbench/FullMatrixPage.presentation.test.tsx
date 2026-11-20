import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FullMatrixPage } from './FullMatrixPage'
import { createFullMatrixFixtures, jsonResponse, redesignStyles, appStyles, lastCssRule, firstCssRule, appCssRules, appCssRuleContaining } from '../../../tests/fixtures/fullMatrixTestFixtures'

type MatrixFixtures = ReturnType<typeof createFullMatrixFixtures>
let data: MatrixFixtures['data']
let matrixResponse: MatrixFixtures['matrixResponse']

beforeEach(() => {
  const fixtures = createFullMatrixFixtures()
  data = fixtures.data
  matrixResponse = fixtures.matrixResponse
})

describe('FullMatrixPage', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
    window.history.replaceState(null, '', '/')
  })

  it('renders as an embedded matrix lens without its own page heading', async () => {
    const onSyncStatusChange = vi.fn()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        embedded
        onSyncStatusChange={onSyncStatusChange}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    expect(await screen.findByRole('table', { name: '全盘透视矩阵' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '矩阵视角' })).toHaveClass('full-matrix-page')
    expect(screen.queryByRole('heading', { name: '全盘透视', level: 1 })).not.toBeInTheDocument()
    expect(screen.queryByText(/矩阵：SKU x 大仓 x 周期 明细/)).not.toBeInTheDocument()
    expect(screen.queryByRole('status', { name: '数据读取状态' })).not.toBeInTheDocument()
    await waitFor(() => {
      expect(onSyncStatusChange).toHaveBeenCalledWith(expect.any(Object))
    })
  })

  it('uses the unified segmented-control active treatment for workbench tabs', () => {
    const resultTabRules = appCssRules('.result-tab')
    const segmentedButtonRule = appCssRuleContaining('.segmented-button--active', 'background: var(--color-brand-strong);')

    expect(resultTabRules).toHaveLength(0)
    expect(segmentedButtonRule).toContain('color: var(--color-brand-contrast);')
    expect(segmentedButtonRule).toContain('box-shadow: none;')
    expect(segmentedButtonRule).not.toContain('var(--color-accent)')
  })

  it('keeps the desktop shell fixed while the main content owns scrolling', () => {
    const shellRule = appCssRuleContaining('.app-shell', 'height: 100dvh;')
    const sidebarRule = appCssRuleContaining('.sidebar', 'height: 100dvh;')
    const mainScrollRule = appCssRuleContaining('.main-content', 'overflow-y: auto;')

    expect(shellRule).toContain('height: 100dvh;')
    expect(shellRule).toContain('overflow: hidden;')
    expect(sidebarRule).toContain('height: 100dvh;')
    expect(sidebarRule).toContain('overflow-y: auto;')
    expect(sidebarRule).toContain('overscroll-behavior: contain;')
    expect(appStyles).toContain('.main-area,\n  .main-content {')
    expect(mainScrollRule).toContain('.main-content')
    expect(mainScrollRule).toContain('min-height: 0;')
    expect(mainScrollRule).toContain('overflow-y: auto;')
    expect(mainScrollRule).toContain('overscroll-behavior: contain;')
  })

  it('keeps period status chips centered inside their background pills', () => {
    const periodHeaderRule = lastCssRule('.full-matrix-table thead th.full-matrix-period-heading,\n.full-matrix-table thead th.full-matrix-period-status')
    const identityHeaderRule = lastCssRule('.full-matrix-table thead th.full-matrix-sticky--identity')
    const periodHeadingLineRule = lastCssRule('.full-matrix-period-heading__line')
    const statusPillRule = lastCssRule('.full-matrix-period-status__pill')
    const statusHeaderPillRule = lastCssRule('.full-matrix-table thead th span.full-matrix-period-status__pill.full-matrix-period-status__pill')
    const okStatusHeaderRule = lastCssRule('.full-matrix-table thead th span.full-matrix-period-status__pill--ok.full-matrix-period-status__pill--ok')
    const statusDotRule = lastCssRule('.full-matrix-period-status__pill::before')
    const weekBadgeRule = lastCssRule('.full-matrix-table thead th .full-matrix-week-badge')
    const dateLabelRule = lastCssRule('.full-matrix-table thead th .full-matrix-period-date-label')

    expect(identityHeaderRule).toContain('color: var(--color-heading);')
    expect(identityHeaderRule).toContain('font-size: 12.5px;')
    expect(identityHeaderRule).toContain('padding: 6px 14px;')
    expect(identityHeaderRule).toContain('text-align: center;')
    expect(identityHeaderRule).toContain('text-transform: none;')
    expect(periodHeaderRule).toContain('text-align: center;')
    expect(periodHeaderRule).toContain('vertical-align: middle;')
    expect(periodHeaderRule).toContain('padding: 6px 14px;')
    expect(periodHeaderRule).toContain('color: var(--color-text-secondary);')
    expect(periodHeadingLineRule).toContain('display: inline-flex;')
    expect(periodHeadingLineRule).toContain('align-items: center;')
    expect(periodHeadingLineRule).toContain('gap: 6px;')
    expect(statusPillRule).toContain('display: inline-flex;')
    expect(statusPillRule).toContain('align-items: center;')
    expect(statusPillRule).toContain('justify-content: center;')
    expect(statusPillRule).toContain('width: calc(100% - 8px);')
    expect(statusPillRule).toContain('box-sizing: border-box;')
    expect(statusPillRule).toContain('line-height: 1;')
    expect(statusPillRule).toContain('white-space: nowrap;')
    expect(statusPillRule).toContain('border: 1px solid color-mix(in srgb, var(--color-text-muted) 12%, transparent);')
    expect(statusPillRule).toContain('border-radius: var(--radius);')
    expect(statusPillRule).toContain('font-weight: 700;')
    expect(statusHeaderPillRule).toContain('display: inline-flex;')
    expect(statusHeaderPillRule).toContain('justify-content: center;')
    expect(statusHeaderPillRule).toContain('margin-top: 0;')
    expect(statusHeaderPillRule).toContain('font-weight: 700;')
    expect(statusDotRule).toContain('flex: 0 0 auto;')
    expect(statusDotRule).toContain('background: currentColor;')
    expect(weekBadgeRule).toContain('display: inline-flex;')
    expect(weekBadgeRule).toContain('align-items: center;')
    expect(weekBadgeRule).toContain('justify-content: center;')
    expect(weekBadgeRule).toContain('box-sizing: border-box;')
    expect(weekBadgeRule).toContain('font-family: var(--font-numeric);')
    expect(weekBadgeRule).toContain('font-size: 12px;')
    expect(weekBadgeRule).toContain('min-height: 22px;')
    expect(weekBadgeRule).toContain('border: 1px solid color-mix(in srgb, var(--color-brand) 16%, transparent);')
    expect(dateLabelRule).toContain('font-family: var(--font-mono);')
    expect(dateLabelRule).toContain('color: var(--color-text-secondary);')
    expect(okStatusHeaderRule).toContain('border-color: color-mix(in srgb, var(--color-ok) 18%, var(--color-border-panel));')
    expect(okStatusHeaderRule).toContain('background: color-mix(in srgb, var(--color-ok) 10%, var(--color-surface));')
    expect(okStatusHeaderRule).toContain('color: var(--color-ok);')
  })

  it('keeps filter controls aligned and removes inherited board gaps', () => {
    const filterGridRule = firstCssRule('#full-matrix-filters-panel .full-matrix-filter-grid')
    const boardRule = lastCssRule('.full-matrix-board')

    expect(appStyles).not.toContain('#full-matrix-filters-panel .panel')
    expect(appStyles).not.toContain('#full-matrix-filters-panel .panel-heading')
    expect(filterGridRule).toContain('justify-content: start;')
    expect(filterGridRule).toContain('gap: 8px;')
    expect(boardRule).toContain('display: block;')
    expect(boardRule).toContain('gap: 0;')
  })

  it('keeps the drill drawer on the shared modal layer below floating plan controls', () => {
    const drawerRule = appCssRuleContaining('.drill-drawer', 'z-index:')

    expect(drawerRule).toContain('z-index: var(--trada-z-modal);')
    expect(appStyles).not.toContain('--trada-z-top-layer')
  })

  it('renders the matrix identity column with warehouse as the primary label', () => {
    const identityRule = lastCssRule('.full-matrix-sticky--identity')
    const dimensionRule = lastCssRule('.full-matrix-table th.full-matrix-dimension')
    const warehouseRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__warehouse')
    const warehouseTextRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__warehouse > span')
    const productRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__product')
    const productTextRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__product > span')
    const stockRule = lastCssRule('.full-matrix-table th.full-matrix-dimension .full-matrix-dimension__stock')

    expect(identityRule).toContain('width: 190px;')
    expect(identityRule).toContain('min-width: 190px;')
    expect(dimensionRule).toContain('padding: 14px 16px;')
    expect(dimensionRule).toContain('vertical-align: middle;')
    expect(warehouseRule).toContain('display: flex;')
    expect(warehouseRule).toContain('align-items: center;')
    expect(warehouseTextRule).toContain('margin: 0;')
    expect(warehouseTextRule).toContain('color: inherit;')
    expect(productRule).toContain('display: flex;')
    expect(productRule).toContain('align-items: baseline;')
    expect(productRule).toContain('margin-top: 6px;')
    expect(productTextRule).toContain('display: inline;')
    expect(productTextRule).toContain('margin: 0;')
    expect(stockRule).toContain('display: inline;')
    expect(stockRule).toContain('font-family: var(--font-mono);')
  })

  it('uses the design-system numeric treatment and spaced signs inside matrix cards', () => {
    const valueRule = lastCssRule('.full-matrix-cell .full-matrix-cell__value,\n.full-matrix-cell .full-matrix-cell__row span:last-child,\n.full-matrix-cell .full-matrix-cell__num--in,\n.full-matrix-cell .full-matrix-cell__num--neg')

    expect(valueRule).toContain('font-family: var(--font-mono);')
    expect(valueRule).toContain('font-variant-numeric: tabular-nums;')
  })

  it('renders legend swatches with the same state treatment as matrix cards', () => {
    const overviewRule = redesignStyles.match(/\.full-matrix-page,\s*\.matrix-risk-badges\s*\{[^}]+\}/)?.[0] ?? ''
    const swatchRule = lastCssRule('.full-matrix-legend__swatch')
    const okRule = lastCssRule('.full-matrix-legend__swatch--ok')
    const riskRule = lastCssRule('.full-matrix-legend__swatch--risk')
    const criticalRule = lastCssRule('.full-matrix-legend__swatch--critical')
    const missingRule = lastCssRule('.full-matrix-legend__swatch--missing')
    const riskCriticalCellRule = lastCssRule('.full-matrix-cell--risk,\n.full-matrix-cell--critical')
    const missingCellRule = lastCssRule('.full-matrix-cell--missing')
    const missingTextRule = lastCssRule('.full-matrix-cell--missing .full-matrix-cell__label,\n.full-matrix-cell--missing .full-matrix-cell__row,\n.full-matrix-cell--missing .full-matrix-cell__row span:last-child,\n.full-matrix-cell--missing .full-matrix-cell__unit,\n.full-matrix-cell--missing .full-matrix-cell__value,\n.full-matrix-cell--missing .full-matrix-cell__num--in,\n.full-matrix-cell--missing .full-matrix-cell__row:nth-child(4) span:last-child,\n.full-matrix-cell--missing .full-matrix-cell__row .full-matrix-cell__num--neg,\n.full-matrix-cell--missing .full-matrix-cell__runway')
    const finalMissingTextRule = lastCssRule('.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__headline,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__headline > *,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__label,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row > span,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__unit,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__value,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__num--in,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row .full-matrix-cell__num--neg,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__footer,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__runway,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__runway > *,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__stockout')
    const finalMissingInboundRule = lastCssRule('.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__num--in')
    const sidebarMissingRule = lastCssRule('.matrix-risk-badge--missing')
    const sidebarCriticalRule = lastCssRule('.matrix-risk-badge--critical')
    const sidebarRiskRule = lastCssRule('.matrix-risk-badge--risk')

    expect(overviewRule).toContain('--full-matrix-risk-line: color-mix(in srgb, var(--coverage-warning-fg) 30%, var(--coverage-warning-bg));')
    expect(overviewRule).toContain('.matrix-risk-badges')
    expect(overviewRule).not.toContain('padding:')
    expect(appStyles).not.toContain('.workspace:has(.full-matrix-overview)')
    expect(swatchRule).toContain('width: 28px;')
    expect(swatchRule).not.toContain('border-left-width: 4px;')
    expect(okRule).not.toContain('border-left-color')
    expect(riskRule).toContain('border-color: color-mix(in srgb, var(--full-matrix-risk-line) 68%, var(--color-border-panel));')
    expect(riskRule).toContain('border-left-color: var(--full-matrix-risk-line);')
    expect(riskRule).toContain('border-left-width: 4px;')
    expect(criticalRule).toContain('border-left-color: var(--full-matrix-critical-line);')
    expect(criticalRule).toContain('border-left-width: 4px;')
    expect(missingRule).not.toContain('border-left-color')
    expect(missingRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(riskCriticalCellRule).toContain('border-left-width: 4px;')
    expect(missingCellRule).not.toContain('border-left-color')
    expect(missingCellRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(missingTextRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(finalMissingTextRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(finalMissingInboundRule).toContain('color: var(--full-matrix-missing-fg) !important;')
    expect(sidebarMissingRule).toContain('background: var(--full-matrix-missing-bg);')
    expect(sidebarMissingRule).toContain('border-color: var(--full-matrix-missing-line);')
    expect(sidebarMissingRule).toContain('color: var(--full-matrix-missing-fg);')
    expect(sidebarCriticalRule).toContain('background: var(--full-matrix-critical-bg);')
    expect(sidebarCriticalRule).toContain('border-color: var(--full-matrix-critical-line);')
    expect(sidebarCriticalRule).toContain('color: var(--full-matrix-critical-fg);')
    expect(sidebarRiskRule).toContain('background: var(--full-matrix-risk-bg);')
    expect(sidebarRiskRule).toContain('border-color: var(--full-matrix-risk-line);')
    expect(sidebarRiskRule).toContain('color: var(--full-matrix-risk-fg);')
  })

  it('distinguishes a forecast lower bound and keeps ending values prominent on red cards', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], { runwayDays: 7, runwayCensored: true })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    expect(within(table).getByRole('button', { name: /可撑 ≥ 7 天/ })).toBeInTheDocument()
    expect(table.querySelector('.full-matrix-cell__ending .formula-value__content')).toHaveTextContent('-100')
    expect(lastCssRule('.full-matrix-cell .full-matrix-cell__ending .formula-value__content')).toContain('font-size: 24px')
    expect(lastCssRule('.full-matrix-cell.full-matrix-cell--missing .formula-value__content,\n.full-matrix-cell.full-matrix-cell--missing .formula-value__content span,\n.full-matrix-cell.full-matrix-cell--missing .full-matrix-cell__row span:last-child i')).toContain('color: var(--full-matrix-missing-fg)')
    expect(appCssRuleContaining('.full-matrix-scroll', '--trada-table-viewport-max-height: none')).toBeTruthy()
  })

  it('preserves the selected forecast model when switching display grain', async () => {
    const user = userEvent.setup()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} planModel="daily_linear" onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.click(within(screen.getByRole('group', { name: '颗粒度' })).getByRole('button', { name: /^日$/ }))
    await waitFor(() => {
      const query = new URL(String(fetchMock.mock.calls.at(-1)?.[0]), 'http://localhost').searchParams
      expect(query.get('grain')).toBe('day')
      expect(query.get('planModel')).toBe('daily_linear')
    })
  })

  it('leaves zero and missing flow quantities blank without chips or signs', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], {
      customerOrderQtyTon: '0.000', uncoveredPlannedQtyTon: '0.000', inboundQtyTon: null,
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    expect(card.querySelectorAll('.full-matrix-cell__flow')).toHaveLength(0)
    for (const label of ['订单', '计划余量', '入仓']) {
      expect(within(card as HTMLElement).getByText(label).parentElement).toHaveTextContent(new RegExp(`^${label}$`))
    }
  })

  it('uses inflow and outflow semantic colors independently of every risk background', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], { inboundQtyTon: '846.720', customerOrderQtyTon: '120.000' })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles + readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    document.head.append(style)
    try {
      // jsdom does not resolve variables in background shorthands. Check the
      // matching rule declaration while exercising each rendered risk state.
      const rules = Array.from(style.sheet!.cssRules).filter((rule): rule is CSSStyleRule => rule instanceof CSSStyleRule)
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        const incoming = card.querySelector('.full-matrix-cell__row--in > .formula-value')!
        const outgoing = card.querySelector('.full-matrix-cell__row--out > .formula-value')!
        expect(incoming).toHaveTextContent('+ 846.72')
        expect(outgoing).toHaveTextContent('− 120')
        expect(rules.some(rule => incoming.matches(rule.selectorText) && rule.style.getPropertyValue('background') === 'var(--color-ok-soft)'), status).toBe(true)
        expect(rules.some(rule => outgoing.matches(rule.selectorText) && rule.style.getPropertyValue('background') === 'var(--color-warning-soft)'), status).toBe(true)
        expect(getComputedStyle(incoming).getPropertyValue('--matrix-flow-ink'), status).toBe('var(--color-ok)')
        expect(getComputedStyle(incoming.querySelector('.formula-value__content > span')!).color, status).toBe('var(--matrix-flow-ink)')
        expect(getComputedStyle(outgoing).getPropertyValue('--matrix-flow-ink'), status).toBe('var(--color-warning)')
        expect(getComputedStyle(incoming).borderTopWidth, status).toBe('0px')
      }
    } finally {
      style.remove()
    }
  })

  it('keeps long balances and stockout details on one line with uniform card tracks', async () => {
    const response = structuredClone(matrixResponse)
    Object.assign(response.rows[0].cells['2026-06-01'], {
      projectedBalanceQtyTon: '-1777.766',
      intraPeriodStockoutDate: '2026-06-01',
      intraPeriodStockoutShortageQtyTon: '1777.766',
    })
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(response))
    render(<FullMatrixPage data={data} embedded />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles + readFileSync(resolve(__dirname, './FullMatrixPage.css'), 'utf8')
    document.head.append(style)
    try {
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        expect(getComputedStyle(card).gridTemplateColumns, status).toBe('minmax(0, 1fr)')
        const ending = card.querySelector('.full-matrix-cell__ending')!
        expect(getComputedStyle(ending).display, status).toBe('grid')
        expect(getComputedStyle(ending).alignSelf, status).toBe('stretch')
        expect(getComputedStyle(ending).gridTemplateRows, status).toBe('auto')
        expect(ending.querySelector('.full-matrix-cell__ending-label > i')).not.toBeNull()
        expect(ending.querySelector('.formula-value__content > i')).toBeNull()
        expect(getComputedStyle(ending.firstElementChild!).whiteSpace, status).toBe('nowrap')
        const number = ending.querySelector('.formula-value__content > span')!
        expect(number).toHaveTextContent('-1,777.766')
        expect(getComputedStyle(number).whiteSpace, status).toBe('nowrap')
        expect(getComputedStyle(number).overflowWrap, status).toBe('normal')
        const stockout = card.querySelector('.full-matrix-cell__stockout')!
        expect(getComputedStyle(stockout).whiteSpace, status).toBe('nowrap')
        expect(getComputedStyle(stockout).overflow, status).toBe('visible')
      }
    } finally {
      style.remove()
    }
  })

  it('pins both header rows together without fixed offsets that overlap taller date headings', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const style = document.createElement('style')
    style.textContent = [...appStyles.matchAll(/[^{}]*\.full-matrix-[^{}]*\{[^{}]*\}/g)]
      .map(([rule]) => rule).join('\n')
    document.head.appendChild(style)
    try {
      const header = table.querySelector('thead')!
      expect(header.rows).toHaveLength(2)
      expect(getComputedStyle(header).position).toBe('sticky')
      expect(getComputedStyle(header).top).toBe('0px')
      for (const cell of header.querySelectorAll('th:not(.full-matrix-sticky)')) {
        expect(getComputedStyle(cell).position).toBe('static')
        expect(getComputedStyle(cell).top).toBe('auto')
      }
      const corner = header.querySelector('.full-matrix-sticky')!
      expect(getComputedStyle(corner).position).toBe('sticky')
      expect(getComputedStyle(corner).left).toBe('0px')
      expect(getComputedStyle(corner).top).toBe('auto')
      const rowHeader = table.querySelector('tbody .full-matrix-sticky')!
      expect(Number(getComputedStyle(header).zIndex)).toBeGreaterThan(Number(getComputedStyle(rowHeader).zIndex))
    } finally {
      style.remove()
    }
  })

  it('prioritizes ending readings across every matrix background through the complete CSS cascade', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} embedded onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const card = table.querySelector('.full-matrix-cell')!
    const style = document.createElement('style')
    style.textContent = appStyles
    document.head.append(style)
    try {
      for (const status of ['ok', 'risk', 'critical', 'missing', 'pending']) {
        card.className = `full-matrix-cell full-matrix-cell--${status}`
        const opening = getComputedStyle(card.querySelector('.full-matrix-cell__value')!)
        const ending = getComputedStyle(card.querySelector('.full-matrix-cell__ending .formula-value__content')!)
        const endingNumber = getComputedStyle(card.querySelector('.full-matrix-cell__ending .formula-value__content > span')!)
        expect(parseFloat(ending.fontSize), status).toBeGreaterThan(parseFloat(opening.fontSize))
        expect(Number(ending.fontWeight), status).toBeGreaterThan(Number(opening.fontWeight))
        expect(opening.color, status).toBe('var(--matrix-opening-ink)')
        expect(ending.color, status).toBe('var(--matrix-ending-ink)')
        expect(endingNumber.color, status).toBe('var(--matrix-ending-ink)')
      }
    } finally {
      style.remove()
    }
  })

  it('shows opening balance as the card headline with order plan and ending balance details', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const matrixCell = within(table).getByRole('button', { name: /起酥油.*期初 200 吨/ })

    expect(screen.queryByLabelText('指标')).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '库存缺口' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择客户' })).not.toBeInTheDocument()
    expect(screen.queryByText('全部客户')).not.toBeInTheDocument()
    expect(within(table).queryByText('SKU-001')).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '大仓，产品' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '客户 / 产品' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '产品' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '大仓 / 当前库存' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '大仓库存' })).not.toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: 'W23 26/06/01-26/06/07' })).toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: 'W23' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: '26/06/01-26/06/07' })).not.toBeInTheDocument()
    expect(within(table).getByText('06/01-07')).toHaveClass('full-matrix-period-date-label')
    expect(within(table).queryByRole('columnheader', { name: '2026/06/01 至 2026/06/07' })).not.toBeInTheDocument()
    expect(within(table).queryByRole('columnheader', { name: 'W23 06-01~06-07' })).not.toBeInTheDocument()
    expect(within(table).getByText('W23')).toHaveClass('full-matrix-week-badge')
    expect(within(table).queryByText('塔斯汀')).not.toBeInTheDocument()
    expect(within(table).getByText('起酥油')).toBeInTheDocument()
    expect(within(table).getByText('南沙仓')).toBeInTheDocument()
    expect(within(table).getByText('200吨')).toHaveClass('full-matrix-dimension__stock')
    expect(within(table).queryByText(/日耗/)).not.toBeInTheDocument()
    expect(within(table).queryByText(/周转/)).not.toBeInTheDocument()
    expect(matrixCell).toHaveAccessibleName(/起酥油/)
    expect(matrixCell).toHaveAccessibleName(/南沙仓/)
    expect(matrixCell).toHaveAccessibleName(/26\/06\/01-26\/06\/07/)
    expect(matrixCell).toHaveAccessibleName(/断供/)
    expect(matrixCell).toHaveAccessibleName(/期初 200 吨/)
    expect(matrixCell).toHaveAccessibleName(/订单 − 80 吨/)
    expect(matrixCell).toHaveAccessibleName(/计划 − 220 吨/)
    expect(matrixCell).toHaveAccessibleName(/期末余量 -100 吨/)
    expect(matrixCell).toHaveAccessibleName(/可撑 0 天/)
    expect(matrixCell).toHaveClass('full-matrix-cell--missing')
    expect(matrixCell).toHaveTextContent('200 吨')
    expect(matrixCell).toHaveTextContent('期初')
    await user.hover(within(matrixCell).getByText('200'))
    const openingTooltip = screen.getByRole('tooltip', { name: /期初库存/ })
    expect(openingTooltip.parentElement).toHaveClass('trada-floating-layer')
    expect(openingTooltip).toHaveTextContent('上周期期末余量')
    await user.unhover(within(matrixCell).getByText('200'))
    expect(matrixCell).not.toHaveTextContent('300 吨')
    expect(matrixCell).not.toHaveTextContent('断供')
    expect(within(matrixCell).queryByText('客户需求')).not.toBeInTheDocument()
    expect(screen.queryByText('大数字：期初，明细：订单 / 计划 / 期末')).not.toBeInTheDocument()
    expect(within(matrixCell).getByText('订单')).toBeInTheDocument()
    expect(within(matrixCell).getByText('− 80')).toBeInTheDocument()
    expect(within(matrixCell).getByText('计划余量')).toBeInTheDocument()
    expect(within(matrixCell).getByText('− 220')).toBeInTheDocument()
    await user.hover(within(matrixCell).getByText('− 220'))
    expect(screen.getByRole('tooltip', { name: /计划消耗/ })).toHaveTextContent('完整计划先按当前设置放大，再扣除同周期已登记订单后的剩余需求')
    await user.unhover(within(matrixCell).getByText('− 220'))
    expect(within(matrixCell).getByText('可撑 0 天')).toBeInTheDocument()
    expect(within(matrixCell).getByText('期末')).toBeInTheDocument()
    expect(within(matrixCell).getByText('-100')).toBeInTheDocument()
    await user.hover(within(matrixCell).getByText('-100'))
    const endingTooltip = screen.getByRole('tooltip', { name: /期末余量/ })
    expect(endingTooltip.parentElement).toHaveClass('trada-floating-layer')
    expect(endingTooltip).toHaveTextContent('期初库存 + 入仓补充 - 订单消耗 - 计划消耗')
    expect(within(matrixCell).queryByText('库存缺口')).not.toBeInTheDocument()
    expect(matrixCell).not.toHaveTextContent('预警')

    const legend = screen.getByRole('group', { name: '颜色说明' })
    expect(within(legend).getAllByText(/没问题|风险|高风险|断供/)).toHaveLength(5)
    expect(legend).toHaveTextContent('没问题')
    expect(legend).toHaveTextContent('风险')
    expect(legend).toHaveTextContent('高风险')
    expect(legend).toHaveTextContent('断供')
    expect(legend).toHaveTextContent('计划风险')
    expect(legend).not.toHaveTextContent('读数')
    expect(legend).not.toHaveTextContent('订单 / 计划')
    expect(legend).not.toHaveTextContent('入仓 到货')
    expect(legend).not.toHaveTextContent('期末 较期初')
    expect(screen.queryByText('期末 = 期初 + 入仓 - 订单 - 计划')).not.toBeInTheDocument()
    expect(legend).not.toHaveTextContent('稳')
    expect(legend).not.toHaveTextContent('关注')
    expect(legend).not.toHaveTextContent('无变化')
  })

  it('keeps a single legend explanation full width across the complete CSS cascade', () => {
    const surfaceRules = appCssRules('.full-matrix-legend-detail').join('\n')
    const itemRules = appCssRules('.full-matrix-legend-detail__item').join('\n')
    expect(surfaceRules).toContain('grid-template-columns: minmax(0, 1fr)')
    expect(surfaceRules).not.toMatch(/grid-template-columns:\s*repeat\(/)
    expect(surfaceRules).not.toMatch(/flex:\s*1\s+0\s+100%/)
    expect(itemRules).toContain('grid-template-columns: auto minmax(0, 1fr)')
    expect(appCssRules('.full-matrix-legend-detail__item > span').join('\n')).toContain('grid-column: 1 / -1')
  })

  it.each(['没问题', '风险', '高风险', '断供'])('keeps %s explanation in a single status-scoped portal', async (label) => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))
    render(<FullMatrixPage data={data} onOpenShortage={vi.fn()} onOpenTrend={vi.fn()} />)
    await screen.findByRole('table', { name: '全盘透视矩阵' })
    await user.hover(screen.getByLabelText(`${label}状态说明`))
    const detail = await screen.findByRole('tooltip', { name: `${label}说明` })
    expect(detail.parentElement).toHaveClass('trada-floating-layer')
    expect(detail).toHaveClass('full-matrix-page', 'full-matrix-legend-detail')
    expect(detail.querySelectorAll('.full-matrix-legend-detail__item')).toHaveLength(1)
    expect(detail.querySelector('strong')).toHaveTextContent(label)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('tooltip', { name: `${label}说明` })).not.toBeInTheDocument())
  })

  it('shows each status explanation on hover without a click-opened legend panel', async () => {
    const user = userEvent.setup()
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse(matrixResponse))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    await screen.findByRole('table', { name: '全盘透视矩阵' })
    const legend = screen.getByRole('group', { name: '颜色说明' })
    const riskItem = within(legend).getByText('风险').closest('.full-matrix-legend__item')
    expect(riskItem).toBeTruthy()
    expect(within(legend).queryByRole('button', { name: '风险' })).not.toBeInTheDocument()
    expect(screen.queryByRole('note', { name: '颜色说明详情' })).not.toBeInTheDocument()

    await user.hover(riskItem as HTMLElement)

    const detail = await screen.findByRole('tooltip', { name: '风险说明' })
    expect(detail.parentElement).toHaveClass('trada-floating-layer')
    expect(detail).toHaveClass('full-matrix-page')
    expect(within(detail).getByText('风险')).toBeInTheDocument()
    expect(detail).not.toHaveTextContent('补货缺口')
    expect(detail).not.toHaveTextContent('未处理预警')
    expect(detail).toHaveTextContent('库存可撑 8-30 天')
    expect(detail).toHaveTextContent('30 天内可能断货')
    expect(detail).not.toHaveTextContent('库存可撑超过 30 天')
    expect(detail).not.toHaveTextContent('库存可撑 1-7 天')
    expect(detail).not.toHaveTextContent(/P[0-3]/)

    await user.unhover(riskItem as HTMLElement)
    await waitFor(() => expect(screen.queryByRole('tooltip', { name: '风险说明' })).not.toBeInTheDocument())
    expect(screen.queryByRole('tooltip', { name: '颜色说明' })).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '颜色说明' })).not.toBeInTheDocument()
  })

  it('labels dated arrivals before the word 到货 and uses the first stockout day gap', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async () => jsonResponse({
      ...matrixResponse,
      rows: [{
        ...matrixResponse.rows[0],
        cells: {
          '2026-06-01': {
            ...matrixResponse.rows[0].cells['2026-06-01'],
            inboundQtyTon: '726.000',
            inboundEvents: [{ date: '2026-06-26', qtyTon: '726.000' }],
            intraPeriodStockoutDate: '2026-06-24',
            intraPeriodStockoutGapQtyTon: '14.000',
            intraPeriodLowestBalanceQtyTon: '-51.000',
            projectedBalanceQtyTon: '675.000',
            shortageQtyTon: '0.000',
          },
        },
      }],
    }))

    render(
      <FullMatrixPage
        data={data}
        onOpenShortage={vi.fn()}
        onOpenTrend={vi.fn()}
      />,
    )

    const table = await screen.findByRole('table', { name: '全盘透视矩阵' })
    const matrixCell = within(table).getByRole('button', { name: /06\/26 到货 \+ 726 吨/ })

    expect(matrixCell).toHaveAccessibleName(/06\/24断货｜缺口 14吨/)
    expect(within(matrixCell).getByText('入仓')).toBeInTheDocument()
    expect(within(matrixCell).getByText('+ 726')).toBeInTheDocument()
    expect(matrixCell).toHaveTextContent('06/24断货｜缺口 14吨')
    expect(matrixCell).not.toHaveTextContent('周内 06/24 断货')
    expect(matrixCell).not.toHaveTextContent('，缺口 14 吨')
    expect(matrixCell).not.toHaveTextContent('缺口 51 吨')
    expect(matrixCell).not.toHaveTextContent('缺口 0 吨')
    expect(matrixCell).not.toHaveTextContent('到货 06/26')
    expect(matrixCell).not.toHaveTextContent('透支')
  })

})
