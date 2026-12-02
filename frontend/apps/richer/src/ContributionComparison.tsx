import { useMemo, useState, type CSSProperties } from 'react'
import { TextAction } from '@trada/ui/controls'
import { EmptyState } from '@trada/ui/states'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { Currency } from './api'
import { buildContributionSegments, contributionRatio, contributionUsesSignedAmounts, type ContributionItem, type ContributionSegment } from './contributionModel'
import { formatAmount } from './workspaceModel'
import './contributionComparison.css'

const PALETTE = ['#17664e', '#447f9a', '#90743c', '#796591', '#a76648', '#6e7d80']

function amount(value: bigint, currency: Currency) {
  return formatAmount(value, currency)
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
    <DataTable
      ariaLabel="贡献金额明细"
      tableId="richer.contribution.comparison"
      viewMode="compact"
      columns={[
        {
          key: 'subject',
          title: '对比对象',
          width: 'identity',
          minWidth: '10.5rem',
          getValue: (row) => row.label,
          render: (row) => <TextAction onClick={() => choose(row)}>{row.label}{row.members.length > 1 ? `（${row.members.length} 项）` : ''}</TextAction>,
        },
        { key: 'sales', title: '销售额', width: 'amount', numeric: true, filterType: 'number', getValue: (row) => Number(row.sales), render: (row) => amount(row.sales, currency) },
        { key: 'salesRatio', title: '销售占比', width: 'status', minWidth: '6.5rem', numeric: true, filterType: 'number', getValue: (row) => totals.sales > 0n && !hasNegativeSales ? contributionRatio(row.sales, totals.sales) : null, render: (row) => totals.sales > 0n && !hasNegativeSales ? `${contributionRatio(row.sales, totals.sales).toFixed(2)}%` : '不适用' },
        {
          key: 'profit',
          title: '业务利润',
          width: 'amount',
          numeric: true,
          filterType: 'number',
          getValue: (row) => Number(row.profit),
          getCellProps: (row) => row.profit < 0n ? { className: 'richer-contribution-negative' } : undefined,
          render: (row) => amount(row.profit, currency),
        },
        { key: 'profitRatio', title: '利润占比', width: 'status', minWidth: '6.5rem', numeric: true, filterType: 'number', getValue: (row) => totals.profit > 0n && !hasNegativeProfit ? contributionRatio(row.profit, totals.profit) : null, render: (row) => totals.profit > 0n && !hasNegativeProfit ? `${contributionRatio(row.profit, totals.profit).toFixed(2)}%` : '不适用' },
        { key: 'profitRate', title: '利润率', width: 'status', minWidth: '6.5rem', numeric: true, filterType: 'number', getValue: (row) => row.sales > 0n ? contributionRatio(row.profit, row.sales) : null, render: (row) => row.sales > 0n ? `${contributionRatio(row.profit, row.sales).toFixed(2)}%` : '不适用' },
      ] satisfies DataTableColumn<(typeof tableRows)[number]>[]}
      rowClassName={(row) => highlighted === row.id || row.members.includes(highlighted ?? '') ? 'is-highlighted' : undefined}
      rowKey={(row) => row.id}
      rows={tableRows}
      stickyFirstColumn
      tableClassName="richer-contribution-table"
      viewportClassName="richer-contribution-table-scroll"
      viewportProps={{ 'aria-label': '贡献金额明细', tabIndex: 0 }}
    />
    {items.length > 5 ? <TextAction onClick={() => setShowAll(value => !value)}>{showAll ? '收起明细' : `查看全部 ${items.length} 项`}</TextAction> : null}
  </div>
}
