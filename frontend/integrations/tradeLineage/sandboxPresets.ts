import { createDefaultSandboxState } from './sandboxEngine'
import type { EngineNodeKey, NodeScenarioPreset } from './types'

/**
 * 各节点抽屉内的 4~6 字紧凑情景胶囊：一键驱动 sandboxEngine 级联重算。
 */
export const NODE_SCENARIO_PRESETS: Partial<Record<EngineNodeKey, readonly NodeScenarioPreset[]>> = {
  N2: [
    {
      id: 'n2-base',
      label: '标准基准',
      apply: (prev) => ({ ...prev, planAmplify: createDefaultSandboxState().planAmplify }),
    },
    {
      id: 'n2-peak',
      label: '旺季放大1.35倍',
      apply: (prev) => ({
        ...prev,
        planAmplify: { ...prev.planAmplify, baseDemandTons: 95, amplifyFactor: 1.35 },
      }),
    },
    {
      id: 'n2-delay',
      label: '船期延迟缺口',
      apply: (prev) => ({
        ...prev,
        planAmplify: { ...prev.planAmplify, inTransitTons: 12, warehouseStockTons: 20 },
      }),
    },
  ],
  N4: [
    {
      id: 'n4-base',
      label: '标准基准',
      apply: (prev) => ({ ...prev, topic1: createDefaultSandboxState().topic1 }),
    },
    {
      id: 'n4-framework-block',
      label: '框架禁直提',
      apply: (prev) => ({
        ...prev,
        topic1: { ...prev.topic1, attemptTarget: 'framework_parent' },
      }),
    },
    {
      id: 'n4-override',
      label: '调价不改在途',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          addendumMode: 'override',
          retroactiveInTransit: false,
          attemptTarget: 'executable_sale',
        },
      }),
    },
    {
      id: 'n4-spill',
      label: '超额顺延增量',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          addendumMode: 'incremental',
          attemptTarget: 'executable_sale',
          orderCartons: 1200,
          enableCrossContractSplit: true,
        },
      }),
    },
  ],
  N5: [
    {
      id: 'n5-base',
      label: '标准直发',
      apply: (prev) => ({ ...prev, topic1: createDefaultSandboxState().topic1 }),
    },
    {
      id: 'n5-spill',
      label: '超额顺延200箱',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          addendumMode: 'incremental',
          attemptTarget: 'executable_sale',
          orderCartons: 1200,
          enableCrossContractSplit: true,
          supplyMode: 'direct',
        },
      }),
    },
    {
      id: 'n5-stock',
      label: '备库不扣采额',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          attemptTarget: 'executable_sale',
          supplyMode: 'inventory_cost_trace',
          mwacHasUnpricedInbound: false,
        },
      }),
    },
    {
      id: 'n5-mwac-null',
      label: '冷库缺价熔断',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          attemptTarget: 'executable_sale',
          supplyMode: 'warehouse_pool_mwac',
          mwacHasUnpricedInbound: true,
        },
      }),
    },
  ],
  N6: [
    {
      id: 'n6-base',
      label: '标准出单',
      apply: (prev) => ({ ...prev, topic2: createDefaultSandboxState().topic2 }),
    },
    {
      id: 'n6-freeze',
      label: '改名调价冻结',
      apply: (prev) => ({
        ...prev,
        topic2: {
          ...prev.topic2,
          stage: 'dispatched_pdf',
          folioEntityRenamed: true,
          parentPriceRevised: true,
          shortageCartons: 0,
          lifecycle: 'active',
        },
      }),
    },
    {
      id: 'n6-restored',
      label: '回收站防复活',
      apply: (prev) => ({
        ...prev,
        topic2: { ...prev.topic2, lifecycle: 'restored' },
      }),
    },
  ],
  N7: [
    {
      id: 'n7-base',
      label: '标准基准',
      apply: (prev) => ({ ...prev, topic2: createDefaultSandboxState().topic2 }),
    },
    {
      id: 'n7-good-return',
      label: '少收40箱退回',
      apply: (prev) => ({
        ...prev,
        topic2: {
          ...prev.topic2,
          stage: 'received',
          shortageCartons: 40,
          varianceDisposition: 'keep_open',
          returnDisposition: 'reusable',
          damageClaimAmountCny: 0,
          lifecycle: 'active',
        },
      }),
    },
    {
      id: 'n7-damage-loss',
      label: '在途破损锁采',
      apply: (prev) => ({
        ...prev,
        topic2: {
          ...prev.topic2,
          stage: 'received',
          shortageCartons: 40,
          varianceDisposition: 'keep_open',
          returnDisposition: 'damaged_loss',
          damageClaimAmountCny: 25000,
          lifecycle: 'active',
        },
      }),
    },
    {
      id: 'n7-close-short',
      label: '少收完结不补',
      apply: (prev) => ({
        ...prev,
        topic2: {
          ...prev.topic2,
          stage: 'received',
          shortageCartons: 40,
          varianceDisposition: 'close_as_fulfilled',
          returnDisposition: 'reusable',
          lifecycle: 'active',
        },
      }),
    },
  ],
  N8: [
    {
      id: 'n8-base',
      label: '标准基准',
      apply: (prev) => ({ ...prev, topic3: createDefaultSandboxState().topic3 }),
    },
    {
      id: 'n8-external',
      label: '拼10吨表外切分',
      apply: (prev) => ({
        ...prev,
        topic3: {
          ...prev.topic3,
          borneBy: 'company',
          allocationScope: 'order_allocated',
          grossEstimateCny: 10000,
          externalTons: 10,
          aprilLocked: false,
          mayReconciled: false,
          equalThreeWayTest: false,
        },
      }),
    },
    {
      id: 'n8-cross-month',
      label: '锁月跨月追平',
      apply: (prev) => ({
        ...prev,
        topic2: { ...prev.topic2, stage: 'received', shortageCartons: 40, lifecycle: 'active' },
        topic3: {
          ...prev.topic3,
          borneBy: 'company',
          allocationScope: 'order_allocated',
          grossEstimateCny: 10000,
          externalTons: 10,
          aprilLocked: true,
          mayReconciled: true,
          mayActualCompanyCny: 7500,
          equalThreeWayTest: false,
        },
      }),
    },
    {
      id: 'n8-cent',
      label: '100元3单尾差',
      apply: (prev) => ({
        ...prev,
        topic3: {
          ...prev.topic3,
          borneBy: 'company',
          allocationScope: 'order_allocated',
          equalThreeWayTest: true,
        },
      }),
    },
  ],
  N9: [
    {
      id: 'n9-base',
      label: '正常交票入账',
      apply: (prev) => ({ ...prev, topic4: createDefaultSandboxState().topic4 }),
    },
    {
      id: 'n9-return',
      label: '零金额退回',
      apply: (prev) => ({
        ...prev,
        topic4: {
          ...prev.topic4,
          submittedBySales: true,
          financeAction: 'returned',
          returnReason: 'wrong_amount',
          redInvoiceAmountCny: 0,
          invoiceVoided: false,
        },
      }),
    },
    {
      id: 'n9-pending',
      label: '待财务核验',
      apply: (prev) => ({
        ...prev,
        topic4: { ...prev.topic4, submittedBySales: true, financeAction: 'pending', invoiceVoided: false },
      }),
    },
  ],
  N10: [
    {
      id: 'n10-base',
      label: '标准拆挂',
      apply: (prev) => ({ ...prev, topic4: createDefaultSandboxState().topic4 }),
    },
    {
      id: 'n10-red-guard',
      label: '红冲护底拦截',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...prev.topic5,
          includeAlphaOrder: true,
          includeBetaOrder: true,
          paymentScenario: 'regular_partial',
          paymentAmountCny: 600000,
          locks: { ...prev.topic5.locks, paymentAllocated: true },
        },
        topic4: {
          ...prev.topic4,
          submittedBySales: true,
          financeAction: 'booked',
          redInvoiceAmountCny: 700000,
          invoiceVoided: false,
        },
      }),
    },
    {
      id: 'n10-void',
      label: '作废余额回退',
      apply: (prev) => ({
        ...prev,
        topic4: {
          ...prev.topic4,
          submittedBySales: true,
          financeAction: 'booked',
          redInvoiceAmountCny: 0,
          invoiceVoided: true,
        },
      }),
    },
  ],
  N11: [
    {
      id: 'n11-base',
      label: '未锁可改',
      apply: (prev) => ({
        ...prev,
        topic5: { ...createDefaultSandboxState().topic5, lastPactaAction: 'edit_qty' },
      }),
    },
    {
      id: 'n11-lock-block',
      label: '对账锁死改单',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...prev.topic5,
          includeAlphaOrder: true,
          includeBetaOrder: true,
          includeEstimatedFreight: true,
          statementConfirmed: true,
          paymentScenario: 'regular_partial',
          paymentAmountCny: 600000,
          locks: {
            ...prev.topic5.locks,
            statementConfirmed: true,
            paymentAllocated: true,
            businessCostReconciled: true,
          },
          lastPactaAction: 'edit_qty',
        },
      }),
    },
    {
      id: 'n11-pod',
      label: '锁后放行签收单',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...prev.topic5,
          statementConfirmed: true,
          locks: {
            ...prev.topic5.locks,
            statementConfirmed: true,
            paymentAllocated: true,
            verifiedProfitDeclared: true,
          },
          lastPactaAction: 'upload_pod',
        },
      }),
    },
    {
      id: 'n11-dual-cap',
      label: '双路径防超收',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...prev.topic5,
          paymentScenario: 'unbilled_then_invoiced',
          unbilledDirectPaidCny: 400000,
          paymentAmountCny: 800000,
          lastPactaAction: null,
        },
      }),
    },
  ],
  N12: [
    {
      id: 'n12-base',
      label: '标准基准',
      apply: (prev) => ({
        ...prev,
        topic1: { ...prev.topic1, mwacHasUnpricedInbound: false },
        topic6: createDefaultSandboxState().topic6,
      }),
    },
    {
      id: 'n12-no-fx',
      label: '外币未锁汇',
      apply: (prev) => ({
        ...prev,
        topic6: {
          ...prev.topic6,
          activeLayer: 'L2',
          purchaseUsdNoFxRate: true,
          missingPurchaseUnitPrice: false,
          includeForeignUsdCost: false,
        },
      }),
    },
    {
      id: 'n12-usd',
      label: '异币500USD',
      apply: (prev) => ({
        ...prev,
        topic6: {
          ...prev.topic6,
          activeLayer: 'L2',
          includeForeignUsdCost: true,
          purchaseUsdNoFxRate: false,
          missingPurchaseUnitPrice: false,
        },
      }),
    },
    {
      id: 'n12-anti-double',
      label: '仅挂合同防双计',
      apply: (prev) => ({
        ...prev,
        topic3: { ...prev.topic3, allocationScope: 'contract_only' },
        topic6: {
          ...prev.topic6,
          activeLayer: 'L2',
          highlightAntiDoubleCount: true,
          purchaseUsdNoFxRate: false,
          missingPurchaseUnitPrice: false,
        },
      }),
    },
  ],
}
