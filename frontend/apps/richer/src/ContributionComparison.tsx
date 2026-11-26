import { useMemo, useState, type CSSProperties } from 'react'
import { TextAction } from '@trada/ui/controls'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState } from '@trada/ui/states'
import { DataTableColumnGroup, type DataTableColumnSpec } from '@trada/ui/table'
import type { Currency } from './api'
import { buildContributionSegments, contributionMoney, contributionRatio, contributionUsesSignedAmounts, type ContributionItem, type ContributionSegment } from './contributionModel'
import './contributionComparison.css'

const PALETTE = ['#17664e', '#447f9a', '#90743c', '#796591', '#a76648', '#6e7d80']

const CONTRIBUTION_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'subject', width: 'identity', minWidth: '10.5rem' },
  { key: 'sales', width: 'amount' },
  { key: 'salesRatio', width: 'status', minWidth: '6.5rem' },
  { key: 'profit', width: 'amount' },
  { key: 'profitRatio', width: 'status', minWidth: '6.5rem' },
  { key: 'profitRate', width: 'status', minWidth: '6.5rem' },
]

function amount(value: bigint, currency: Currency) {
  const raw = contributionMoney(value)
  const [whole, fraction] = raw.split('.')
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}.${fraction} ${currency}`
}

export function ContributionComparison({ items, currency, onSelect }: {
  items: ContributionItem[]
  currency: Currency
  onSelect: (id: string) => void
}) {
  const segments = useMemo(() => buildContributionSegments(items), [items])
  const [highlighted, setHighlighted] = useState<string | null>(null)
  const [showAll, setShowAll] = useState(false)
  const totals = useMemo(() => ({
    sales: segments.reduce((sum, row) => sum + row.sales, 0n),
    profit: segments.reduce((sum, row) => sum + row.profit, 0n),
  }), [segments])
  const orderedItems = useMemo(() => buildContributionSegments(items, items.length), [items])
  const colorFor = (id: string) => PALETTE[segments.find(row => row.members.includes(id))?.colorIndex ?? 0]
  const choose = (row: ContributionSegment) => {
    if (row.members.length > 1) setShowAll(true)
    else onSelect(row.members[0])
  }
  if (!items.length) return <EmptyState title="暂无可比较的业务" message="调整筛选范围，或先补齐业务依据。" />

  const bar = (metric: 'sales' | 'profit', title: string) => {
    const signed = contributionUsesSignedAmounts(items, metric)
    const total = totals[metric]
    const maxAbsolute = orderedItems.reduce((maximum, row) => {
      const value = row[metric] < 0n ? -row[metric] : row[metric]
      return value > maximum ? value : maximum
    }, 0n)
    return <section className="richer-contribution-metric" aria-label={title}>
      <div className="richer-contribution-heading"><strong>{title}</strong><span>{amount(total, currency)}</span></div>
      {signed ? <>
        <p className="richer-contribution-note">含负金额，按正负金额比较</p>
        <div className="richer-contribution-signed" role="group" aria-label={`${title}正负金额图`}>
          {orderedItems.map(row => {
            const value = row[metric]
            const magnitude = value < 0n ? -value : value
            const width = contributionRatio(magnitude, maxAbsolute) / 2
            return <button type="button" key={row.id} onClick={() => onSelect(row.id)} onMouseEnter={() => setHighlighted(row.id)} onMouseLeave={() => setHighlighted(null)} onFocus={() => setHighlighted(row.id)} onBlur={() => setHighlighted(null)} className="richer-contribution-signed-row">
              <span>{row.label}</span>
              <span className="richer-contribution-axis"><span style={{ background: colorFor(row.id), width: `${width}%`, left: `${value < 0n ? 50 - width : 50}%` }} /></span>
              <span className={value < 0n ? 'richer-contribution-negative' : ''}>{amount(value, currency)}</span>
            </button>
          })}
        </div>
      </> : total === 0n ? <div className="richer-contribution-zero">本范围{title}合计为零，占比不适用</div> : <div className="richer-contribution-track" role="group" aria-label={`${title}占比图`}>
        {segments.filter(row => row[metric] > 0n).map(row => {
          const percent = contributionRatio(row[metric], total)
          return <button type="button" key={row.id} style={{ flexGrow: Number(row[metric] * 1000000n / total) || 0.000001, background: PALETTE[row.colorIndex] } as CSSProperties} aria-label={`${row.label}，${amount(row[metric], currency)}，${percent.toFixed(2)}%`} onClick={() => choose(row)} onMouseEnter={() => setHighlighted(row.id)} onMouseLeave={() => setHighlighted(null)} onFocus={() => setHighlighted(row.id)} onBlur={() => setHighlighted(null)} className={highlighted && highlighted !== row.id && !row.members.includes(highlighted) ? 'is-muted' : ''} title={`${row.label}，${amount(row[metric], currency)}，${percent.toFixed(2)}%`}>
            {percent >= 10 ? <><span>{row.label}</span><b>{percent.toFixed(1)}%</b></> : percent >= 4 ? <b>{percent.toFixed(1)}%</b> : null}
          </button>
        })}
      </div>}
    </section>
  }

  const tableRows = showAll ? orderedItems : segments
  const hasNegativeProfit = contributionUsesSignedAmounts(items, 'profit')
  const hasNegativeSales = contributionUsesSignedAmounts(items, 'sales')
  return <div className="richer-contribution-comparison">
    {bar('sales', '销售额贡献')}
    {bar('profit', '业务利润贡献')}
    <div className="richer-contribution-legend" aria-label="对比对象">{segments.map(row => <button type="button" key={row.id} onClick={() => choose(row)} onMouseEnter={() => setHighlighted(row.id)} onMouseLeave={() => setHighlighted(null)} onFocus={() => setHighlighted(row.id)} onBlur={() => setHighlighted(null)}><i style={{ background: PALETTE[row.colorIndex] }} />{row.label}</button>)}</div>
    <p className="richer-contribution-note">两条分别表示各自总额的构成；相同颜色对应同一对象。</p>
    <ScrollArea className="trada-table-scroll-area richer-contribution-table-scroll" viewportClassName="table-viewport" viewportProps={{ 'aria-label': '贡献金额明细', tabIndex: 0 }}>
      <table className="trada-data-table richer-contribution-table">
        <DataTableColumnGroup columns={CONTRIBUTION_TABLE_COLUMNS} stickyFirstColumn />
        <thead><tr><th>对比对象</th><th>销售额</th><th>销售占比</th><th>业务利润</th><th>利润占比</th><th>利润率</th></tr></thead>
        <tbody>{tableRows.map(row => <tr key={row.id} className={highlighted === row.id || row.members.includes(highlighted ?? '') ? 'is-highlighted' : ''}>
          <td><TextAction onClick={() => choose(row)}>{row.label}{row.members.length > 1 ? `（${row.members.length} 项）` : ''}</TextAction></td>
          <td>{amount(row.sales, currency)}</td><td>{totals.sales > 0n && !hasNegativeSales ? `${contributionRatio(row.sales, totals.sales).toFixed(2)}%` : '不适用'}</td>
          <td className={row.profit < 0n ? 'richer-contribution-negative' : ''}>{amount(row.profit, currency)}</td><td>{totals.profit > 0n && !hasNegativeProfit ? `${contributionRatio(row.profit, totals.profit).toFixed(2)}%` : '不适用'}</td>
          <td>{row.sales > 0n ? `${contributionRatio(row.profit, row.sales).toFixed(2)}%` : '不适用'}</td>
        </tr>)}</tbody>
      </table>
    </ScrollArea>
    {items.length > 5 ? <TextAction onClick={() => setShowAll(value => !value)}>{showAll ? '收起明细' : `查看全部 ${items.length} 项`}</TextAction> : null}
  </div>
}
