import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SelectField } from '@trada/ui/form'
import { PageActions, Stack } from '@trada/ui/layout'
import { Panel } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type { Bootstrap, Currency, TradeDeal } from './api'
import { contributionApi, type ContributionFilters, type ContributionReport } from './contributionApi'
import { ContributionComparison } from './ContributionComparison'

const CURRENCIES: Currency[] = ['CNY', 'USD', 'HKD', 'EUR']
const DIMENSIONS = [
  { value: 'customer_group', label: '客户集团' },
  { value: 'business_portfolio', label: '业务组' },
  { value: 'trade_deal', label: '具体业务' },
] as const

function currentMonth() {
  const parts = new Intl.DateTimeFormat('en', { timeZone: 'Asia/Shanghai', year: 'numeric', month: '2-digit' }).formatToParts(new Date())
  return `${parts.find(row => row.type === 'year')?.value}-${parts.find(row => row.type === 'month')?.value}`
}

function initialFilters(boot: Bootstrap): ContributionFilters {
  const query = new URLSearchParams(window.location.search)
  const month = query.get('contributionMonth') ?? ''
  const dimension = query.get('contributionDimension')
  const currency = query.get('contributionCurrency')
  const group = query.get('contributionGroup')
  const portfolio = query.get('contributionPortfolio')
  return {
    mode: query.get('contributionMode') === 'estimated' ? 'estimated' : 'verified',
    dimension: DIMENSIONS.find(row => row.value === dimension)?.value ?? 'customer_group',
    month: /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : currentMonth(),
    currency: CURRENCIES.includes(currency as Currency) ? currency as Currency : 'CNY',
    customerGroupId: boot.deals.some(row => row.customerGroupId === group) ? group! : undefined,
    businessPortfolioId: boot.deals.some(row => row.businessPortfolioId === portfolio && (!group || row.customerGroupId === group)) ? portfolio! : undefined,
  }
}

function writeFilters(filters: ContributionFilters) {
  const query = new URLSearchParams(window.location.search)
  const fields = { contributionMode: filters.mode, contributionDimension: filters.dimension, contributionCurrency: filters.currency, contributionMonth: filters.month, contributionGroup: filters.customerGroupId, contributionPortfolio: filters.businessPortfolioId }
  for (const [key, value] of Object.entries(fields)) {
    if (value) query.set(key, value)
    else query.delete(key)
  }
  window.history.replaceState(null, '', `${window.location.pathname}?${query}${window.location.hash}`)
}

export function ContributionDashboard({ boot, onOpenDeal }: { boot: Bootstrap; onOpenDeal: (deal: TradeDeal) => void }) {
  const [filters, setFilters] = useState(() => initialFilters(boot))
  const [result, setResult] = useState<ContributionReport | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [refresh, setRefresh] = useState(0)
  const requestId = useRef(0)
  const updateFilters = useCallback((patch: Partial<ContributionFilters>) => {
    setFilters(current => {
      const next = { ...current, ...patch }
      writeFilters(next)
      return next
    })
  }, [])

  useEffect(() => {
    const id = ++requestId.current
    setLoading(true)
    setError('')
    setResult(null)
    void contributionApi.report(filters).then(report => {
      if (id === requestId.current) setResult(report)
    }).catch(cause => {
      if (id === requestId.current) setError(cause instanceof Error ? cause.message : '经营贡献加载失败')
    }).finally(() => {
      if (id === requestId.current) setLoading(false)
    })
    return () => { requestId.current += 1 }
  }, [filters, refresh])

  const groups = boot.customerGroups.filter(group => boot.deals.some(deal => deal.customerGroupId === group.id))
  const portfolios = boot.businessPortfolios.filter(portfolio => (!filters.customerGroupId || portfolio.customerGroupId === filters.customerGroupId) && boot.deals.some(deal => deal.businessPortfolioId === portfolio.id))
  const group = groups.find(row => row.id === filters.customerGroupId)
  const portfolio = portfolios.find(row => row.id === filters.businessPortfolioId)
  const bucket = result?.buckets.find(row => row.currency === filters.currency)
  const blockers = bucket?.rows.flatMap(row => row.blockers) ?? []
  const missingDeals = new Set(blockers.map(row => row.dealId).filter(Boolean))

  const choose = (id: string) => {
    const row = bucket?.rows.find(item => item.id === id)
    if (!row) return
    if (filters.dimension === 'customer_group') updateFilters({ customerGroupId: row.customerGroupId ?? undefined, businessPortfolioId: undefined, dimension: 'business_portfolio' })
    else if (filters.dimension === 'business_portfolio') updateFilters({ customerGroupId: row.customerGroupId ?? undefined, businessPortfolioId: row.businessPortfolioId ?? undefined, dimension: 'trade_deal' })
    else {
      const deal = boot.deals.find(item => item.id === row.dealId)
      if (deal) onOpenDeal(deal)
    }
  }

  return <Panel title="销售额与业务利润" titleHint="按同一范围查看哪些业务贡献了销售额和利润。">
    <Stack>
      <FormGrid onSubmit={event => event.preventDefault()}>
        <SelectField label="计算口径" value={filters.mode} onChange={value => updateFilters({ mode: value as ContributionFilters['mode'] })} options={[{ value: 'verified', label: '已核实业务利润' }, { value: 'estimated', label: '已执行预估' }]} sortOptions={false} />
        <Field label="业务月份" type="month" value={filters.month} onChange={month => { if (/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) updateFilters({ month }) }} />
        <SelectField label="币种" value={filters.currency ?? 'CNY'} onChange={value => updateFilters({ currency: value as Currency })} options={CURRENCIES.map(value => ({ value, label: value }))} sortOptions={false} />
        <SelectField label="比较层级" value={filters.dimension} onChange={value => updateFilters({ dimension: value as ContributionFilters['dimension'] })} options={[...DIMENSIONS]} sortOptions={false} />
        <SelectField label="客户集团" emptyLabel="全部可见集团" value={filters.customerGroupId ?? ''} onChange={value => updateFilters({ customerGroupId: value || undefined, businessPortfolioId: undefined })} options={[{ value: '', label: '全部可见集团' }, ...groups.map(row => ({ value: row.id, label: row.name }))]} />
        <SelectField label="业务组" emptyLabel="全部可见业务组" value={filters.businessPortfolioId ?? ''} onChange={value => updateFilters({ businessPortfolioId: value || undefined })} options={[{ value: '', label: '全部可见业务组' }, ...portfolios.map(row => ({ value: row.id, label: row.name }))]} />
      </FormGrid>
      <PageActions>
        {group || portfolio ? <TextAction icon={<ArrowLeft size={14} />} onClick={() => updateFilters(portfolio ? { businessPortfolioId: undefined, dimension: 'business_portfolio' } : { customerGroupId: undefined, dimension: 'customer_group' })}>{group?.name}{portfolio ? ` / ${portfolio.name}` : ''} · 返回上层</TextAction> : <span className="richer-contribution-note">全部可见业务</span>}
        <Button icon={<RefreshCw size={14} />} disabled={loading} onClick={() => setRefresh(value => value + 1)}>刷新结果</Button>
      </PageActions>
      {filters.mode === 'verified' ? <p className="richer-contribution-note">按业务月份核实整笔业务；利润仅扣业务直接成本和费用。缺少确认或费用依据的业务暂不纳入两条比较。</p> : <p className="richer-contribution-note">当前为已登记订单的预估口径，金额尚未全部核实。</p>}
      {loading ? <LoadingState message="正在加载经营贡献…" /> : error ? <ErrorState message={error} action={<Button onClick={() => setRefresh(value => value + 1)}>重试</Button>} /> : bucket ? <>
        <div className="richer-contribution-coverage">本范围已纳入 {bucket.includedDealCount} / {bucket.selectedDealCount} 笔业务、{bucket.includedExecutionCount} / {bucket.selectedExecutionCount} 条执行</div>
        <ContributionComparison items={bucket.rows.filter(row => row.includedDealCount > 0)} currency={bucket.currency} onSelect={choose} />
        {blockers.length ? <details className="richer-contribution-gaps"><summary>{missingDeals.size} 笔业务待补依据</summary><ul>{blockers.map((item, index) => {
          const deal = boot.deals.find(row => row.id === item.dealId)
          return <li key={`${item.dealId}-${item.code}-${item.executionId ?? item.sourceId ?? index}`}>{deal ? <TextAction onClick={() => onOpenDeal(deal)}>{deal.code}</TextAction> : null}<span>{item.message}</span></li>
        })}</ul></details> : null}
      </> : <EmptyState title="该月份暂无业务数据" message="选择其他月份或币种后重试。" />}
    </Stack>
  </Panel>
}
