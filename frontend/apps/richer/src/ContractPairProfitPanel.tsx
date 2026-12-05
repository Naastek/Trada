import { DataTable, type DataTableColumn } from '@trada/ui/table';
import type { Bootstrap, ContractLink, Currency } from './api';
import { contractPairProfit } from './contractPairProfit';
import { formatAmount } from './workspaceModel';

function amount(value: string | null, currency: Currency) {
  return value === null ? '待补充' : formatAmount(value, currency);
}
export function ContractPairProfit({ boot, link }: { boot: Bootstrap; link: ContractLink }) {
  const result = contractPairProfit(boot, link);
  return <div className="richer-pair-profit">
    <strong>本组经营毛利，当前已执行预估</strong>
    <p className="richer-cell-muted">{result.executions.length ? `${result.start} 至 ${result.end}，${result.executions.length} 笔订单` : '尚无本组订单，暂无法计算已执行毛利。'} 按订单冻结快照归集，扣除本组已录入其他成本当前有效额；未登记费用与特殊损失未纳入，不代表结算确认利润。</p>
    {result.rows.map(row => <div key={row.currency}>
      <p><strong>{row.currency}，{row.margin === null ? '经营毛利待确认' : `预估经营毛利 ${amount(row.margin, row.currency)}`}</strong>{row.foreignCosts.length > 0 ? <span className="richer-cell-muted"> · 另含异币种费用 {row.foreignCosts.map(fc => formatAmount(fc.amount, fc.currency)).join(' / ')}（不跨币种混减）</span> : null}</p>
      {row.warning ? <p className="richer-cell-muted">{row.warning}</p> : null}
      <details><summary>查看利润构成，{row.executionCount} 笔订单</summary>
        <dl className="richer-pair-profit__breakdown">
          {([['预估销售收入', row.revenue], ['采购成本', row.purchase], ['本公司承担运费', row.freight], ['订单直接费用', row.direct], ['订单快照毛利', row.snapshotMargin], ['本组其他成本（预估＋实际－冲抵）', row.otherCosts]] as const).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{amount(value, row.currency)}</dd></div>)}
        </dl>
      </details>
    </div>)}
    {result.unresolvedCount > 0 ? <p className="richer-cell-muted">{result.unresolvedCount} 笔订单缺少冻结币种依据或采销币种不同，不能合计关系毛利。</p> : null}
    {result.costOnlyCurrencies.length ? <p className="richer-cell-muted">{result.costOnlyCurrencies.join('、')} 已登记费用，但尚无同币种订单利润依据；请在本组费用记录中查看。</p> : null}
    {result.hasAdjustments ? <p className="richer-cell-muted">本组合同另有折让、赔偿等金额事项，当前快照及全周期预计均未合并这些事项，请结合合同金额记录及对账确认。</p> : null}
    <details><summary>全周期预计</summary>
      {!result.solePair ? <p className="richer-cell-muted">待明确关联口径：本业务含多份合同或多组关系，不能把整份合同金额重复计入本组。</p> : result.fullCycle.length === 0 ? <p className="richer-cell-muted">暂无全周期测算依据，请补齐有效合同及商业条款。</p> : <DataTable
        ariaLabel="本组全周期预计"
        tableId="richer.business_pairs.full_cycle_profit"
        viewMode="compact"
        columns={[
          { key: 'currencyUnit', title: '币种 / 单位', width: 'identity', minWidth: '9.5rem', getValue: (row) => `${row.currency} / ${row.quantityUnit}`, render: (row) => `${row.currency} / ${row.quantityUnit}` },
          { key: 'revenue', title: '预计销售收入', width: 'amount', numeric: true, filterType: 'number', getValue: (row) => row.revenueAmount, render: (row) => amount(row.revenueAmount, row.currency) },
          { key: 'cost', title: '预计采购成本', width: 'amount', numeric: true, filterType: 'number', getValue: (row) => row.purchaseCostAmount, render: (row) => amount(row.purchaseCostAmount, row.currency) },
          { key: 'margin', title: '预计经营毛利', width: 'amount', numeric: true, filterType: 'number', getValue: (row) => result.hasAdjustments ? null : row.contributionMarginAmount, render: (row) => result.hasAdjustments ? '待纳入合同金额事项' : row.contributionMarginAmount !== null ? amount(row.contributionMarginAmount, row.currency) : '待补齐测算依据' },
          { key: 'notes', title: '依据与缺口', width: 'wide-content', getValue: (row) => [...row.notes, ...row.warnings].join('；') || '来自当前业务全周期报表', render: (row) => [...row.notes, ...row.warnings].join('；') || '来自当前业务全周期报表' },
        ] satisfies DataTableColumn<(typeof result.fullCycle)[number]>[]}
        rowKey={(row, index) => `${row.currency}-${row.quantityUnit}-${index}`}
        rows={result.fullCycle}
        stickyFirstColumn
        tableClassName="richer-table"
        viewportProps={{ "aria-label": "本组全周期预计", tabIndex: 0 }}
      />}
    </details>
  </div>;
}
