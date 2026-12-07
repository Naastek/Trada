import { createDefaultSandboxState } from './sandboxEngine'
import type { SandboxQuestionPreset, SandboxTopicId } from './types'

export const SANDBOX_QUESTION_PRESETS: Record<
  Exclude<SandboxTopicId, 'overview'>,
  readonly SandboxQuestionPreset[]
> = {
  '1': [
    {
      id: 't1-standard',
      question: '标准一单怎么扣采购和销售额度？',
      tag: '基准态',
      apply: (prev) => ({
        ...prev,
        topic1: createDefaultSandboxState().topic1,
      }),
    },
    {
      id: 't1-override-price',
      question: '补充协议改成调价后，在途这批货按旧价还是新价？',
      tag: '调价规则',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          addendumMode: 'override',
          retroactiveInTransit: false,
          attemptTarget: 'executable_sale',
          supplyMode: 'direct',
          mwacHasUnpricedInbound: false,
        },
      }),
    },
    {
      id: 't1-cross-split',
      question: '这单发 1,200 箱超出主合同上限，系统怎么自动拆？',
      tag: '自动顺延',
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
      id: 't1-unpriced-pool',
      question: '混放冷库里有未定价入库货，成本怎么算？',
      tag: '缺价保护',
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
  '2': [
    {
      id: 't2-standard',
      question: '全部按时签收（无少收）怎么结算？',
      tag: '基准态',
      apply: (prev) => ({
        ...prev,
        topic2: createDefaultSandboxState().topic2,
      }),
    },
    {
      id: 't2-good-return',
      question: '客户少收 40 箱好货退回，采购与销售额度怎么变？',
      tag: '好货退回',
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
          folioEntityRenamed: false,
          parentPriceRevised: false,
        },
      }),
    },
    {
      id: 't2-damage-loss',
      question: '货在路上损坏 40 箱，为什么采购额度不退？',
      tag: '在途货损',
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
          folioEntityRenamed: false,
          parentPriceRevised: false,
        },
      }),
    },
    {
      id: 't2-snapshot-freeze',
      question: '客户改名或合同调价后，已出单的送货单会跟着变吗？',
      tag: '快照冻结',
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
  ],
  '3': [
    {
      id: 't3-standard',
      question: '同车混装两张合同，运费怎么按实收吨位分摊？',
      tag: '基准态',
      apply: (prev) => ({
        ...prev,
        topic3: createDefaultSandboxState().topic3,
      }),
    },
    {
      id: 't3-external-carpool',
      question: '同车拼了 10 吨表外货，怎么先把外部运费切出去？',
      tag: '表外切分',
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
      id: 't3-cross-month',
      question: '4 月锁账后 5 月实绩降到 7,500，会改 4 月报表吗？',
      tag: '跨月追平',
      apply: (prev) => ({
        ...prev,
        topic2: {
          ...prev.topic2,
          stage: 'received',
          shortageCartons: 40,
          lifecycle: 'active',
        },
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
      id: 't3-three-way-cent',
      question: '100 元均分 3 张等重订单，多出的 1 分钱尾差归谁？',
      tag: '精确到分',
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
  '4': [
    {
      id: 't4-standard',
      question: '业务交票后，财务怎么按未票余额自动拆给两笔订单？',
      tag: '基准态',
      apply: (prev) => ({
        ...prev,
        topic4: createDefaultSandboxState().topic4,
      }),
    },
    {
      id: 't4-returned',
      question: '票面信息有误被财务退回，业务端能看到金额吗？',
      tag: '零金额退回',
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
      id: 't4-red-guard',
      question: '已收款 60 万，财务想红冲 70 万为什么被系统拦住？',
      tag: '红冲防倒挂',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...prev.topic5,
          includeAlphaOrder: true,
          includeBetaOrder: true,
          paymentScenario: 'regular_partial',
          paymentAmountCny: 600000,
          locks: {
            ...prev.topic5.locks,
            paymentAllocated: true,
          },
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
      id: 't4-void',
      question: '发票作废后，关联订单的未票余额会怎么变？',
      tag: '作废回退',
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
  '5': [
    {
      id: 't5-unlocked',
      question: '还没对账收款前，业务能正常修改订单吗？',
      tag: '未锁可改',
      apply: (prev) => ({
        ...prev,
        topic5: {
          ...createDefaultSandboxState().topic5,
          lastPactaAction: 'edit_qty',
        },
      }),
    },
    {
      id: 't5-locked-block',
      question: '财务对账确认后，业务去改箱数或删单会怎样？',
      tag: '反向锁账',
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
      id: 't5-upload-pod',
      question: '财务对账确认锁死后，业务还能补传客户签收单吗？',
      tag: '补单放行',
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
      id: 't5-dual-cap',
      question: '无票先收 40 万后又开票 100 万，最多还能核销多少？',
      tag: '防超收封顶',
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
  '6': [
    {
      id: 't6-standard',
      question: '同一单在签约、履约、核实三阶段毛利有什么区别？',
      tag: '基准态',
      apply: (prev) => ({
        ...prev,
        topic1: {
          ...prev.topic1,
          mwacHasUnpricedInbound: false,
        },
        topic6: createDefaultSandboxState().topic6,
      }),
    },
    {
      id: 't6-anti-double',
      question: '单笔运费和合同杂费同时存在，会不会重复扣两次？',
      tag: '防双计',
      apply: (prev) => ({
        ...prev,
        topic6: {
          ...prev.topic6,
          activeLayer: 'L2',
          highlightAntiDoubleCount: true,
          includeForeignUsdCost: false,
          purchaseUsdNoFxRate: false,
          missingPurchaseUnitPrice: false,
        },
      }),
    },
    {
      id: 't6-no-fx',
      question: '外币采购没锁汇率时，毛利怎么算？',
      tag: '未锁汇显 —',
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
      id: 't6-mixed-usd',
      question: '混入 500 美元异币费用，人民币毛利会被污染吗？',
      tag: '异币分列',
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
  ],
}
