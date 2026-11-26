import type {
  ApiSettingsStatus,
  Bootstrap,
  BusinessHealth,
  ContractAnalysisSummary,
  Currency,
  ReportingSummary,
  TradeDeal,
} from './api'

export type RicherSummaryItem = {
  id: string
  label: string
  value: string
  unit?: string
  description?: string
  hint?: string
  severity?: 'critical' | 'warning' | 'attention' | 'info' | 'normal'
  state?: 'ready' | 'unknown' | 'stale' | 'error' | 'loading' | 'not-applicable'
  statusLabel?: string
  active?: boolean
  dueAt?: string
  priority?: number
}

const summaryDateTimeFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit',
})

function amount(value: string, currency: string) {
  const [whole = '0', fraction = ''] = value.split('.')
  return `${whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${fraction ? `.${fraction}` : ''} ${currency}`
}

function healthByDeal(rows: Array<{ dealId: string; health: BusinessHealth | null }>) {
  const severity: Record<BusinessHealth, number> = { healthy: 0, thin: 1, loss: 2 }
  const result = new Map<string, BusinessHealth>()
  for (const row of rows) {
    if (!row.health) continue
    const current = result.get(row.dealId)
    if (!current || severity[row.health] > severity[current]) result.set(row.dealId, row.health)
  }
  return result
}

export function businessSituationSummaryItems(
  boot: Bootstrap,
  deals: TradeDeal[],
  ledgerView: 'current' | 'full_cycle',
): RicherSummaryItem[] {
  const dealIds = new Set(deals.map((deal) => deal.id))
  const rows = ledgerView === 'current' ? boot.reporting.portfolio : boot.reporting.fullCyclePortfolio
  const health = [...healthByDeal(rows.filter((row) => dealIds.has(row.dealId))).values()]
  const loss = health.filter((value) => value === 'loss').length
  const thin = health.filter((value) => value === 'thin').length
  const healthy = health.filter((value) => value === 'healthy').length
  const pending = deals.length - health.length
  return [
    { id: 'loss', label: '亏损业务', value: `${loss} 笔`, description: '预估口径', severity: loss ? 'critical' : 'normal', active: loss > 0, priority: 0 },
    { id: 'thin', label: '薄利业务', value: `${thin} 笔`, description: '毛利为正但低于健康阈值', severity: thin ? 'warning' : 'normal', active: thin > 0, priority: 1 },
    { id: 'pending', label: '待分析', value: `${pending} 笔`, description: ledgerView === 'current' ? '尚无订单结果' : '尚无全周期结果', hint: ledgerView === 'current' ? '尚无已登记订单形成的利润快照。' : '尚无已生效采销合同形成的可用全周期结果。', severity: pending ? 'attention' : 'normal', active: pending > 0, priority: 2 },
    { id: 'healthy', label: '经营健康', value: `${healthy} 笔`, description: '毛利率达到健康阈值', severity: 'normal', active: false, priority: 3 },
    { id: 'total', label: '范围内业务', value: `${deals.length} 笔`, description: ledgerView === 'current' ? '已登记订单预计' : '合同全周期预计', severity: 'info', priority: 4 },
  ]
}

export function analysisSummaryItems(reporting: ReportingSummary, attentionDealCount: number): RicherSummaryItem[] {
  const marginKnown = reporting.currency !== 'MIXED' && reporting.estimatedContributionMarginAmount !== null
  const marginLoss = marginKnown && /^-/.test(reporting.estimatedContributionMarginAmount!.trim())
  const cash = reporting.estimatedPeakCashOccupation
  return [
    { id: 'attention', label: '需关注业务', value: `${attentionDealCount} 笔`, description: '合同、日期或经营结果待处理', severity: attentionDealCount ? 'critical' : 'normal', active: attentionDealCount > 0, priority: 0 },
    { id: 'margin', label: '预估经营毛利', value: marginKnown ? amount(reporting.estimatedContributionMarginAmount!, reporting.currency) : '待核对', description: reporting.currency === 'MIXED' ? '多币种不可汇总' : marginKnown ? '已登记订单预计' : '证据不足', hint: reporting.currency === 'MIXED' ? '不同币种不能合并为单一经营毛利。' : marginKnown ? '按已登记订单预估，不等同于核实利润。' : '当前证据不足，不能将经营毛利记为 0。', severity: marginLoss ? 'critical' : 'normal', state: marginKnown ? 'ready' : 'unknown', statusLabel: '待核对', active: marginLoss, priority: 1 },
    { id: 'cash', label: '预计最大现金占用', value: amount(cash.peakAmount, cash.currency), description: cash.peakDate ? `预计峰值 ${cash.peakDate}` : '当前无可确认的峰值日期', severity: cash.coverage === 'partial' ? 'warning' : 'normal', state: cash.coverage === 'partial' ? 'unknown' : 'ready', statusLabel: '待核对', active: cash.coverage === 'partial', dueAt: cash.peakDate ?? undefined, priority: 2 },
    { id: 'executions', label: '已登记订单', value: `${reporting.executionCount} 笔`, description: '利润与现金测算的当前执行范围', severity: 'info', priority: 3 },
    { id: 'generated', label: '结果更新时间', value: reporting.generatedAt ? summaryDateTimeFormatter.format(new Date(reporting.generatedAt)) : '待核对', description: '最新测算时间', severity: 'normal', state: reporting.generatedAt ? 'ready' : 'unknown', statusLabel: '待核对', active: !reporting.generatedAt, priority: 4 },
  ]
}

export function contractAnalysisSummaryItems(
  analysis: ContractAnalysisSummary,
  selectedCurrency: Currency | '',
): RicherSummaryItem[] {
  const buckets = selectedCurrency
    ? analysis.byCurrency.filter(item => item.currency === selectedCurrency)
    : analysis.byCurrency
  const single = buckets.length === 1 ? buckets[0]! : null
  const mixed = buckets.length > 1

  const marginKnown = Boolean(single && single.estimatedContributionMarginAmount !== null)
  const marginLoss = marginKnown && /^-/.test(single!.estimatedContributionMarginAmount!.trim())
  const cashReady = Boolean(single && single.cash.coverage !== 'unavailable')
  const cashPartial = Boolean(single && single.cash.coverage === 'partial')
  const purchaseKnown = Boolean(single && single.estimatedPurchaseCostAmount !== null)

  return [
    {
      id: 'contract-margin',
      label: '整体预计毛利',
      value: mixed
        ? '多币种分列'
        : marginKnown
          ? amount(single!.estimatedContributionMarginAmount!, single!.currency)
          : '待配齐采销',
      description: mixed
        ? '不同币种不可直接相加'
        : marginKnown
          ? single!.estimatedContributionMarginRate ? `整体毛利率 ${single!.estimatedContributionMarginRate}%` : '已扣除挂接其他费用'
          : '需同时具备采购与销售合同条款',
      severity: marginLoss ? 'critical' : !marginKnown && analysis.totalContractCount > 0 ? 'attention' : 'normal',
      state: marginKnown ? 'ready' : 'unknown',
      statusLabel: mixed ? '多币种' : '待配齐',
      active: marginLoss,
      priority: 0,
    },
    {
      id: 'contract-peak-cash',
      label: '所需资金（最大占用）',
      value: mixed
        ? '多币种分列'
        : cashReady
          ? amount(single!.cash.peakCashOccupationAmount, single!.currency)
          : '待补日期/账期',
      description: mixed
        ? '请在下方切换单一币种查看峰值'
        : cashReady
          ? single!.cash.peakDate ? `预计峰值日 ${single!.cash.peakDate}` : '当前时间线无资金垫付峰值'
          : '缺少履行/生效日期或账期',
      severity: cashPartial ? 'warning' : !cashReady && analysis.totalContractCount > 0 ? 'attention' : 'normal',
      state: mixed || !cashReady ? 'unknown' : 'ready',
      statusLabel: mixed ? '多币种' : '待补齐',
      active: cashPartial || (!cashReady && analysis.totalContractCount > 0),
      dueAt: single?.cash.peakDate ?? undefined,
      priority: 1,
    },
    {
      id: 'contract-purchase-outflow',
      label: '预计采购与费用流出',
      value: mixed
        ? '多币种分列'
        : single
          ? amount(single.cash.totalPurchaseOutflowAmount, single.currency)
          : '—',
      description: mixed
        ? '不同币种不合并汇总'
        : purchaseKnown
          ? `合同采购 ${amount(single!.estimatedPurchaseCostAmount!, single!.currency)}${single!.estimatedOtherCostAmount && single!.estimatedOtherCostAmount !== '0.00' ? ` · 其他费用 ${amount(single!.estimatedOtherCostAmount, single!.currency)}` : ''}`
          : '暂无已计价采购合同',
      severity: 'info',
      state: mixed || !single ? 'unknown' : 'ready',
      priority: 2,
    },
    {
      id: 'contract-count',
      label: '已录入合同',
      value: `${analysis.totalContractCount} 份`,
      description: `已生效 ${analysis.effectiveContractCount} · 待核对 ${analysis.draftContractCount}${analysis.frameworkContractCount ? ` · 框架 ${analysis.frameworkContractCount}` : ''}`,
      severity: 'info',
      priority: 3,
    },
    {
      id: 'contract-gaps',
      label: '存在条款/日期缺口',
      value: `${analysis.gapContractCount} 份`,
      description: analysis.unscheduledContracts.length
        ? `${analysis.unscheduledContracts.length} 份暂无法排入资金时间线`
        : '所有已录入合同均可进入测算',
      severity: analysis.gapContractCount ? 'warning' : 'normal',
      active: analysis.gapContractCount > 0,
      priority: 4,
    },
  ]
}

export function nonReadyAnalysisSummaryItems(
  items: RicherSummaryItem[],
  state: 'loading' | 'error',
): RicherSummaryItem[] {
  const statusLabel = state === 'loading' ? '正在更新' : '读取失败'
  return items.map(({ id, label, priority }) => ({
    id,
    label,
    value: '',
    state,
    statusLabel,
    active: true,
    priority,
  }))
}

export function contractLedgerSummaryItems(boot: Bootstrap): RicherSummaryItem[] {
  const activeContracts = boot.legalContracts.filter((contract) => contract.status !== 'archived' && contract.status !== 'terminated')
  const ungrouped = activeContracts.filter((contract) => !contract.dealId).length
  const needsAttention = activeContracts.filter((contract) => {
    if (contract.status === 'draft') return true
    const hasPricedLines = Boolean(contract.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null))
    if (contract.contractStructure === 'framework') return !hasPricedLines
    return !hasPricedLines && !(contract.quantity && (contract.unitPrice || contract.totalAmount))
  }).length
  const documents = boot.documents.filter((document) => document.isCurrent).length
  return [
    { id: 'contracts-needing-attention', label: '待核对 / 待补报价', value: `${needsAttention} 份`, description: '草稿或尚未补齐产品报价行', severity: needsAttention ? 'warning' : 'normal', active: needsAttention > 0, priority: 0 },
    { id: 'contracts-ungrouped', label: '未归组合同', value: `${ungrouped} 份`, description: ungrouped ? '勾选合同即可一键归组' : '所有有效合同均已归组', severity: ungrouped ? 'attention' : 'normal', active: ungrouped > 0, priority: 1 },
    { id: 'documents', label: '当前资料', value: `${documents} 份`, description: '当前可见版本，不含已替换版本', severity: 'normal', active: false, priority: 2 },
  ]
}

export function globalLedgerSummaryItems(boot: Bootstrap): RicherSummaryItem[] {
  const contractsNeedingEvidence = boot.legalContracts.filter((contract) => contract.entryStatus === 'draft' || contract.executionStatus === 'no_basis' || contract.executionStatus === 'no_current_price').length
  const unsettled = boot.settlementPeriods.filter((period) => period.status !== 'confirmed').length
  const costsToReconcile = boot.otherCosts.filter((cost) => cost.status !== 'reconciled').length
  const scheduled = boot.legalContracts.flatMap((contract) => contract.scheduledLegalEvent ? [contract.scheduledLegalEvent] : [])
  const earliestScheduled = scheduled.map((event) => event.lastExecutableDate).sort()[0]
  return [
    { id: 'contracts-needing-evidence', label: '合同待补依据', value: `${contractsNeedingEvidence} 份`, description: '草稿或当前不可执行', hint: '包括合同草稿、无执行依据或当前无有效价格。', severity: contractsNeedingEvidence ? 'warning' : 'normal', active: contractsNeedingEvidence > 0, priority: 0 },
    { id: 'settlements-open', label: '对账待处理', value: `${unsettled} 个`, description: '尚未确认的应收或应付周期', severity: unsettled ? 'warning' : 'normal', active: unsettled > 0, priority: 1 },
    { id: 'costs-unreconciled', label: '费用待对账', value: `${costsToReconcile} 项`, description: '其他成本尚未完成实际金额冲抵', severity: costsToReconcile ? 'attention' : 'normal', active: costsToReconcile > 0, priority: 2 },
    { id: 'scheduled-legal-events', label: '计划法律事件', value: `${scheduled.length} 项`, description: earliestScheduled ? `最早最后可执行日 ${earliestScheduled}` : '当前没有计划终止或解约事件', severity: scheduled.length ? 'warning' : 'normal', active: scheduled.length > 0, dueAt: earliestScheduled, priority: 3 },
    { id: 'orders', label: '已登记订单', value: `${boot.executions.length} 笔`, description: '已冻结采销价格与利润快照', severity: 'info', priority: 4 },
    { id: 'documents', label: '当前资料', value: `${boot.documents.filter((document) => document.isCurrent).length} 份`, description: '当前可见版本，不含已替换版本', severity: 'normal', active: false, priority: 5 },
  ]
}

export function dealSummaryItems(boot: Bootstrap, deal: TradeDeal, urgentCount: number, hasCriticalAction: boolean): RicherSummaryItem[] {
  const contracts = boot.legalContracts.filter((contract) => contract.dealId === deal.id)
  const executions = boot.executions.filter((execution) => execution.dealId === deal.id)
  const settlements = boot.settlementPeriods.filter((period) => period.dealId === deal.id)
  const openSettlements = settlements.filter((period) => period.status !== 'confirmed').length
  const relatedIds = new Set([deal.id, ...contracts.map((contract) => contract.id), ...executions.map((execution) => execution.id), ...settlements.map((period) => period.id)])
  const documents = boot.documents.filter((document) => document.isCurrent && relatedIds.has(document.linkedId)).length
  const rows = [...boot.reporting.portfolio, ...boot.reporting.fullCyclePortfolio].filter((row) => row.dealId === deal.id)
  const incompleteResults = rows.length === 0 || rows.some((row) => ('coverage' in row && (row.coverage !== 'complete' || row.contributionMarginAmount === null)) || row.cashOccupation.coverage !== 'complete')
  return [
    { id: 'next-actions', label: '待核对事项', value: `${urgentCount} 项`, description: '按合同、对账和证据状态生成', severity: hasCriticalAction ? 'critical' : urgentCount ? 'warning' : 'normal', active: urgentCount > 0, priority: 0 },
    { id: 'results', label: '经营结果口径', value: rows.length ? `${rows.length} 个` : '待核对', description: incompleteResults ? '证据或覆盖不完整' : '现有口径已覆盖', hint: incompleteResults ? '存在缺证据、缺收付日期或覆盖不完整的口径，不能将缺失利润记为 0。' : undefined, severity: incompleteResults ? 'attention' : 'normal', state: incompleteResults ? 'unknown' : 'ready', statusLabel: '待核对', active: incompleteResults, priority: 1 },
    { id: 'settlements', label: '对账待处理', value: `${openSettlements} 个`, description: `共 ${settlements.length} 个应收或应付周期`, severity: openSettlements ? 'warning' : 'normal', active: openSettlements > 0, priority: 2 },
    { id: 'contracts', label: '合同', value: `${contracts.length} 份`, description: '采购与销售合同独立计数', severity: contracts.length ? 'info' : 'warning', active: contracts.length === 0, priority: 3 },
    { id: 'orders', label: '已登记订单', value: `${executions.length} 笔`, description: '已冻结采销价格与利润快照', severity: 'info', priority: 4 },
    { id: 'documents', label: '当前资料', value: `${documents} 份`, description: '业务、合同、订单和对账的当前资料版本', severity: 'normal', active: false, priority: 5 },
  ]
}

export function settingsSummaryItems(boot: Bootstrap, status: ApiSettingsStatus): RicherSummaryItem[] {
  return [
    { id: 'recognition', label: '合同识别', value: status.enabled ? '可用' : '不可用', description: status.enabled ? 'Qwen 配置已启用' : status.configured ? '配置已停用' : '尚未配置', severity: status.enabled ? 'normal' : 'warning', active: !status.enabled, priority: 0 },
    { id: 'vision', label: '视觉输入', value: boot.capabilities.contractVisionInput ? '可用' : '不可用', description: '合同与订单文件识别', severity: boot.capabilities.contractVisionInput ? 'normal' : 'warning', active: !boot.capabilities.contractVisionInput, priority: 1 },
    { id: 'model', label: '当前模型', value: status.model || '待核对', description: '保存后立即生效', severity: 'info', state: status.model ? 'ready' : 'unknown', statusLabel: '待核对', active: !status.model, priority: 2 },
  ]
}
