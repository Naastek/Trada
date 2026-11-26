import { ScrollArea } from '@trada/ui/scrollArea';
import { DataTableColumnGroup, type DataTableColumnSpec } from '@trada/ui/table';
import type { Bootstrap, ContractLink } from './api';
import { contractPairProfit } from './contractPairProfit';

const PAIR_FULL_CYCLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'currencyUnit', width: 'identity', minWidth: '9.5rem' },
  { key: 'revenue', width: 'amount' },
  { key: 'cost', width: 'amount' },
  { key: 'margin', width: 'amount' },
  { key: 'notes', width: 'wide-content' },
];

function amount(value: string | null, currency: string) {
  if (value === null) return '待补充';
  const [whole, fraction] = value.split('.');
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''} ${currency}`;
}
export function ContractPairProfit({ boot, link }: { boot: Bootstrap; link: ContractLink }) {
  const result = contractPairProfit(boot, link);
  return <div className="richer-pair-profit">
    <strong>本组经营毛利，当前已执行预估</strong>
    <p className="richer-cell-muted">{result.executions.length ? `${result.start} 至 ${result.end}，${result.executions.length} 笔订单` : '尚无本组订单，暂无法计算已执行毛利。'} 按订单冻结快照归集，扣除本组已录入其他成本当前有效额；未登记费用与特殊损失未纳入，不代表结算确认利润。</p>
    {result.rows.map(row => <div key={row.currency}>
      <p><strong>{row.currency}，{row.margin === null ? '经营毛利待确认' : `预估经营毛利 ${amount(row.margin, row.currency)}`}</strong></p>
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
      {!result.solePair ? <p className="richer-cell-muted">待明确关联口径：本业务含多份合同或多组关系，不能把整份合同金额重复计入本组。</p> : result.fullCycle.length === 0 ? <p className="richer-cell-muted">暂无全周期测算依据，请补齐有效合同及商业条款。</p> : <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport" viewportProps={{ "aria-label": "本组全周期预计", tabIndex: 0 }}><table className="trada-data-table richer-table"><caption className="sr-only">本组全周期预计</caption><DataTableColumnGroup columns={PAIR_FULL_CYCLE_COLUMNS} stickyFirstColumn /><thead><tr><th>币种 / 单位</th><th>预计销售收入</th><th>预计采购成本</th><th>预计经营毛利</th><th>依据与缺口</th></tr></thead><tbody>{result.fullCycle.map((row, index) => <tr key={`${row.currency}-${row.quantityUnit}-${index}`}><td>{row.currency} / {row.quantityUnit}</td><td>{amount(row.revenueAmount, row.currency)}</td><td>{amount(row.purchaseCostAmount, row.currency)}</td><td>{result.hasAdjustments ? '待纳入合同金额事项' : row.contributionMarginAmount !== null ? amount(row.contributionMarginAmount, row.currency) : '待补齐测算依据'}</td><td>{[...row.notes, ...row.warnings].join('；') || '来自当前业务全周期报表'}</td></tr>)}</tbody></table></ScrollArea>}
    </details>
  </div>;
}
