import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { richerLineageApi, type TradeLineageGraphDto } from '../../lineageApi'
import { TradeLineageCanvas } from './TradeLineageCanvas'

const sampleGraph: TradeLineageGraphDto = {
  anchor: {
    anchorType: 'statement',
    anchorId: 'st-9',
    nodeId: 'statement:st-9',
    code: 'RS-000009',
    title: '应收对账单 · RS-000009',
  },
  scopeMode: 'reporting_tree',
  hasMaskedNodes: true,
  nodes: [
    {
      id: 'contract:c-sale-a',
      kind: 'contract',
      entityId: 'c-sale-a',
      lane: 'folio',
      dimension: 'contract',
      isAnchor: false,
      masked: false,
      partiallyMasked: false,
      code: 'FC-2001',
      title: '华东销售主合同',
      subtitle: '销售正式合同',
      statusLabel: '已生效',
      statusTone: 'ok',
      dateLabel: '2026-04-02',
      ownEntityName: '广荟食品',
      counterpartyName: '华东烘焙',
      currency: 'CNY',
      isForeignCurrency: false,
      hasMissingValue: false,
      waterline: {
        label: '履约额度',
        unit: '吨',
        total: '60.000',
        filled: '24.00',
        remaining: '36.00',
        percent: 40,
      },
      amounts: [{ label: '合同总额', amount: '2880000.00', currency: 'CNY', emphasis: 'primary' }],
      locks: [],
      badges: [{ label: '销售 · 正式合同', tone: 'ok' }],
      details: [{ label: '合同编号', value: 'SALE-2001' }],
    },
    {
      id: 'masked:execution:0a1b2c3d4e5f',
      kind: 'execution',
      entityId: null,
      lane: 'pacta',
      dimension: 'fulfillment',
      isAnchor: false,
      masked: true,
      partiallyMasked: false,
      code: '已脱敏关联单',
      title: '关联履约单据（跨汇报树已遮罩）',
      subtitle: null,
      statusLabel: '权限遮罩',
      statusTone: 'neutral',
      dateLabel: null,
      ownEntityName: null,
      counterpartyName: null,
      currency: null,
      isForeignCurrency: false,
      hasMissingValue: false,
      waterline: null,
      amounts: [],
      locks: [],
      badges: [{ label: '跨权限已脱敏', tone: 'neutral' }],
      details: [{ label: '可见范围', value: '超出当前账号及下属汇报树范围' }],
    },
    {
      id: 'statement:st-9',
      kind: 'statement',
      entityId: 'st-9',
      lane: 'richer',
      dimension: 'settlement',
      isAnchor: true,
      masked: false,
      partiallyMasked: true,
      code: 'RS-000009',
      title: '应收对账单 · RS-000009',
      subtitle: '2026-04-01 ~ 2026-04-30',
      statusLabel: '已确认锁账',
      statusTone: 'ok',
      dateLabel: '2026-04-30',
      ownEntityName: '广荟食品',
      counterpartyName: '华东烘焙',
      currency: 'CNY',
      isForeignCurrency: false,
      hasMissingValue: false,
      waterline: null,
      amounts: [
        { label: '本权限范围对账额', amount: '1152000.00', currency: 'CNY', emphasis: 'primary' },
        { label: '对账单总额', amount: null, currency: 'CNY', missingReason: '跨归组合包对账单，整单总额已局部遮罩' },
      ],
      locks: [{ code: 'statement_confirmed', label: '已确认锁账 v1' }],
      badges: [{ label: '跨组合包局部遮罩', tone: 'warning' }],
      details: [{ label: '对账单号', value: 'RS-000009' }],
    },
    {
      id: 'collapsed:execution:all',
      kind: 'collapsed_group',
      entityId: null,
      lane: 'pacta',
      dimension: 'fulfillment',
      isAnchor: false,
      masked: false,
      partiallyMasked: false,
      code: '其余 7 笔履约订单',
      title: '同构履约订单汇总折叠卡',
      subtitle: '已展示前 5 笔，共 12 笔',
      statusLabel: '可展开 +7',
      statusTone: 'info',
      dateLabel: null,
      ownEntityName: null,
      counterpartyName: null,
      currency: 'CNY',
      isForeignCurrency: false,
      hasMissingValue: false,
      waterline: null,
      amounts: [{ label: '可见小计 (CNY)', amount: '70000.00', currency: 'CNY', emphasis: 'primary' }],
      locks: [],
      badges: [{ label: '折叠 7 笔', tone: 'info' }],
      details: [{ label: '剩余待展开', value: '7' }],
      collapsed: {
        groupKey: 'execution:all',
        collapsedKind: 'execution',
        totalCount: 12,
        shownCount: 5,
        remainingCount: 7,
        maskedCount: 0,
        totalsByCurrency: [{ currency: 'CNY', amount: '70000.00' }],
      },
    },
  ],
  edges: [
    {
      id: 'e1',
      source: 'contract:c-sale-a',
      target: 'statement:st-9',
      relation: 'statement_includes_source',
      label: '1152000.00 CNY',
      style: 'solid',
      dimension: 'settlement',
      masked: false,
    },
  ],
  summary: {
    totalDiscoveredNodes: 10,
    returnedNodes: 4,
    collapsedNodeCount: 7,
    maskedNodeCount: 2,
    truncated: false,
    truncationReason: null,
    isMultiCurrency: true,
    currencies: ['CNY', 'USD'],
    hasMissingValuation: true,
    revenueByCurrency: [{ currency: 'CNY', amount: '1152000.00' }],
    purchaseCostByCurrency: [{ currency: 'CNY', amount: '960000.00' }],
    businessCostByCurrency: [
      { currency: 'CNY', amount: '4800.00' },
      { currency: 'USD', amount: '500.00' },
    ],
    grossMarginByCurrency: [{ currency: 'CNY', amount: null, missingReason: '存在待补定价单据' }],
    invoicedByCurrency: [{ currency: 'CNY', amount: '800000.00' }],
    settledByCurrency: [{ currency: 'CNY', amount: '600000.00' }],
    profitLayers: {
      estimated: {
        layer: 'estimated',
        label: '预计毛利（合同/计划层）',
        revenueByCurrency: [{ currency: 'CNY', amount: '2880000.00' }],
        purchaseCostByCurrency: [{ currency: 'CNY', amount: '2400000.00' }],
        businessCostByCurrency: [{ currency: 'CNY', amount: '4800.00' }],
        grossMarginByCurrency: [{ currency: 'CNY', amount: '475200.00' }],
        hasMissingValuation: false,
        note: null,
      },
      fulfillment: {
        layer: 'fulfillment',
        label: '履约动态毛利（执行快照层）',
        revenueByCurrency: [{ currency: 'CNY', amount: null, missingReason: '存在待补定价单据' }],
        purchaseCostByCurrency: [{ currency: 'CNY', amount: null, missingReason: '存在待补定价单据' }],
        businessCostByCurrency: [
          { currency: 'CNY', amount: '4800.00' },
          { currency: 'USD', amount: '500.00' },
        ],
        grossMarginByCurrency: [{ currency: 'CNY', amount: null, missingReason: '存在待补定价单据' }],
        hasMissingValuation: true,
        note: '存在待补定价单据',
      },
      verified: {
        layer: 'verified',
        label: '核定实绩毛利（月度核实申报层）',
        revenueByCurrency: [],
        purchaseCostByCurrency: [],
        businessCostByCurrency: [],
        grossMarginByCurrency: [],
        hasMissingValuation: true,
        note: '当前链路尚无月度已核实利润申报',
      },
    },
  },
}

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('TradeLineageCanvas', () => {
  it('renders 3 lanes, multi-currency summary, missing value as —, masking banner, and supports paginated expansion & re-anchoring', async () => {
    const getSpy = vi.spyOn(richerLineageApi, 'getLineage').mockResolvedValue(sampleGraph)
    const expandSpy = vi.spyOn(richerLineageApi, 'expandLineageGroup').mockResolvedValue({
      groupKey: 'execution:all',
      offset: 5,
      limit: 20,
      totalCount: 12,
      remainingCount: 0,
      nodes: [
        {
          id: 'execution:ex-extra-1',
          kind: 'execution',
          entityId: 'ex-extra-1',
          lane: 'pacta',
          dimension: 'fulfillment',
          isAnchor: false,
          masked: false,
          partiallyMasked: false,
          code: 'PD-BIG-06',
          title: 'PD-BIG-06',
          subtitle: '数量 1 吨',
          statusLabel: '已实收',
          statusTone: 'ok',
          dateLabel: '2026-04-06',
          ownEntityName: '广荟食品',
          counterpartyName: '华东烘焙',
          currency: 'CNY',
          isForeignCurrency: false,
          hasMissingValue: false,
          waterline: null,
          amounts: [{ label: '确认收入', amount: '10000.00', currency: 'CNY', emphasis: 'primary' }],
          locks: [],
          badges: [],
          details: [],
        },
      ],
      edges: [],
    })

    render(<TradeLineageCanvas anchorType="statement" anchorId="st-9" initialTitle="RS-000009" />)

    await waitFor(() => {
      expect(screen.getByTestId('richer-trade-lineage')).toBeTruthy()
    })

    // Multi-currency & masking & missing value notices
    expect(screen.getByText(/多币种分列/)).toBeTruthy()
    expect(screen.getByText(/自动执行单号与金额局部遮罩/)).toBeTruthy()
    expect(screen.getByText(/严格显示为「—」/)).toBeTruthy()
    expect(screen.getByText('已脱敏关联单')).toBeTruthy()

    // Click collapsed group card and expand
    fireEvent.click(screen.getByText('其余 7 笔履约订单'))
    fireEvent.click(screen.getByRole('button', { name: /展开下 7 笔同构单据/ }))

    await waitFor(() => {
      expect(expandSpy).toHaveBeenCalledWith({
        anchorType: 'statement',
        anchorId: 'st-9',
        groupKey: 'execution:all',
        offset: 5,
        limit: 20,
      })
      expect(screen.getAllByText('PD-BIG-06').length).toBeGreaterThan(0)
    })

    // Re-anchor on contract node
    fireEvent.click(screen.getByText('FC-2001'))
    fireEvent.click(screen.getByRole('button', { name: /以此单为新锚点穿透展开全链路/ }))

    await waitFor(() => {
      expect(getSpy).toHaveBeenCalledWith(
        { anchorType: 'contract', anchorId: 'c-sale-a' },
        expect.any(AbortSignal),
      )
      expect(screen.getByRole('button', { name: /返回上一锚点/ })).toBeTruthy()
    })
  })
})
