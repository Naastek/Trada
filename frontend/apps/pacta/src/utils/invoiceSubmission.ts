import { api, ApiError } from '../api'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaContractDirection,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceMicroStatus,
  PactaInvoicePreviewField,
  PactaInvoicePreviewPayload,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
  PactaInvoiceSubmissionLinkKind,
  PactaInvoiceSubmissionStatus,
  PactaOrderFinanceMicroStatus,
  PactaSettlementMicroStatus,
  PactaTargetFinanceStatusBundle,
} from '../types'
import { BUSINESS_COST_TYPE_LABELS } from './businessExpense'

export const MAX_INVOICE_LINKS = 50

export interface InvoiceLinkOption {
  key: string
  linkKind: PactaInvoiceSubmissionLinkKind
  targetId: string
  code: string
  title: string
  meta: string
  searchText: string
}

export interface InvoiceOrderNode {
  fulfillmentLineId: string
  batchId: string
  batchCode: string
  productName: string
  qtyText: string
  vehicleCode: string | null
  vehicleNumber: string | null
  orderDate: string | null
  counterparty: string
  ownEntityNames: string[]
  contractIds: string[]
  contracts: Array<{
    contractId: string
    code: string
    title: string
    contractKind: string
    dealId?: string | null
    dealName?: string | null
  }>
  searchText: string
  pinyinInitials: string
}

export interface InvoiceContractNode {
  contractId: string
  code: string
  title: string
  contractKind: PactaContractSummary['contractKind']
  kindLabel: string
  dealId: string | null
  dealCode: string | null
  dealName: string | null
  counterpartyNames: string[]
  ownEntityNames: string[]
  counterpartyText: string
  orders: InvoiceOrderNode[]
  searchText: string
  pinyinInitials: string
}

export interface InvoiceExpenseNode {
  expenseId: string
  code: string
  label: string
  costTypeLabel: string
  payeePartyName: string | null
  ownEntityName: string | null
  contractSummary: string
  orderSummary: string
  meta: string
  searchText: string
  pinyinInitials: string
}

export interface InvoiceLinkGraph {
  contracts: InvoiceContractNode[]
  contractById: Map<string, InvoiceContractNode>
  orders: InvoiceOrderNode[]
  orderByLineId: Map<string, InvoiceOrderNode>
  expenses: InvoiceExpenseNode[]
  expenseById: Map<string, InvoiceExpenseNode>
}

const PINYIN_BOUNDARIES = [
  ['a', '吖'], ['b', '丷'], ['c', '嚓'], ['d', '咑'], ['e', '妸'], ['f', '发'], ['g', '旮'],
  ['h', '哈'], ['j', '丌'], ['k', '咔'], ['l', '垃'], ['m', '呣'], ['n', '拏'], ['o', '喔'],
  ['p', '妑'], ['q', '七'], ['r', '呥'], ['s', '仨'], ['t', '他'], ['w', '屲'], ['x', '夕'],
  ['y', '丫'], ['z', '帀'],
] as const

const pinyinCollator = new Intl.Collator('zh-CN-u-co-pinyin')

function charPinyinInitial(character: string): string {
  let initial = 'a'
  for (const [letter, boundary] of PINYIN_BOUNDARIES) {
    if (pinyinCollator.compare(character, boundary) < 0) break
    initial = letter
  }
  return initial
}

export function buildPinyinInitials(text: string): string {
  let result = ''
  for (const ch of text) {
    if (/[A-Za-z0-9]/.test(ch)) {
      result += ch.toLowerCase()
    } else if (/[\u3400-\u9fff]/.test(ch)) {
      result += charPinyinInitial(ch)
    }
  }
  return result
}

export function matchesSearchQuery(searchText: string, pinyinInitials: string, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase()
  if (!q) return true
  const tokens = q.split(/\s+/).filter(Boolean)
  return tokens.every((token) => searchText.includes(token) || pinyinInitials.includes(token))
}

function normalizePartyName(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s()（）[\]【】·.,，。、\-_]/g, '')
}

function stripCorporateSuffix(normalized: string): string {
  return normalized.replace(/(?:有限责任公司|股份有限公司|有限公司|集团|公司)$/g, '')
}

function computeNameSimilarity(recognizedName: string, candidateNames: ReadonlyArray<string>): number {
  const normRec = normalizePartyName(recognizedName)
  if (!normRec || normRec.length < 2) return 0
  const shortRec = stripCorporateSuffix(normRec)

  let best = 0
  for (const candidate of candidateNames) {
    const normCand = normalizePartyName(candidate)
    if (!normCand || normCand.length < 2) continue
    if (normCand === normRec) return 100
    if (normCand.includes(normRec) || normRec.includes(normCand)) {
      best = Math.max(best, 80)
      continue
    }
    const shortCand = stripCorporateSuffix(normCand)
    if (shortRec.length >= 2 && shortCand.length >= 2) {
      if (shortCand === shortRec) {
        best = Math.max(best, 75)
      } else if (shortCand.includes(shortRec) || shortRec.includes(shortCand)) {
        best = Math.max(best, 60)
      }
    }
  }
  return best
}

export interface PartyMatchScore {
  matched: boolean
  score: number
  reason: string | null
}

export function scorePartyMatchForContract(
  preview: PactaInvoicePreviewPayload | null | undefined,
  submissionKind: PactaInvoiceSubmissionKind,
  contract: Pick<InvoiceContractNode, 'counterpartyNames' | 'ownEntityNames' | 'contractKind'>,
): PartyMatchScore {
  const seller = preview?.sellerName.value?.trim() || ''
  const buyer = preview?.buyerName.value?.trim() || ''
  if (!seller && !buyer) return { matched: false, score: 0, reason: null }

  const primaryCounterparty = submissionKind === 'purchase_invoice' ? seller : buyer
  const secondaryCounterparty = submissionKind === 'purchase_invoice' ? buyer : seller

  const primaryScore = computeNameSimilarity(primaryCounterparty, contract.counterpartyNames)
  const secondaryScore = computeNameSimilarity(secondaryCounterparty, contract.counterpartyNames)
  const ownScore = Math.max(
    computeNameSimilarity(seller, contract.ownEntityNames),
    computeNameSimilarity(buyer, contract.ownEntityNames),
  )

  let score = 0
  let reason: string | null = null
  if (primaryScore > 0) {
    score = primaryScore + 20
    reason = submissionKind === 'purchase_invoice' ? '匹配销方/供应商' : '匹配购方/客户'
  } else if (secondaryScore > 0) {
    score = secondaryScore
    reason = '匹配往来方'
  } else if (ownScore >= 75) {
    score = Math.round(ownScore * 0.4)
    reason = '匹配我方主体'
  }

  if (score > 0) {
    if (
      (submissionKind === 'sale_invoice' && contract.contractKind === 'sale') ||
      (submissionKind === 'purchase_invoice' && contract.contractKind === 'purchase')
    ) {
      score += 10
    }
  }

  return { matched: score >= 40, score, reason }
}

export function scorePartyMatchForOrder(
  preview: PactaInvoicePreviewPayload | null | undefined,
  submissionKind: PactaInvoiceSubmissionKind,
  order: Pick<InvoiceOrderNode, 'counterparty' | 'ownEntityNames' | 'contracts'>,
): PartyMatchScore {
  const seller = preview?.sellerName.value?.trim() || ''
  const buyer = preview?.buyerName.value?.trim() || ''
  if (!seller && !buyer) return { matched: false, score: 0, reason: null }

  const primaryCounterparty = submissionKind === 'purchase_invoice' ? seller : buyer
  const secondaryCounterparty = submissionKind === 'purchase_invoice' ? buyer : seller

  const candidates = order.counterparty ? [order.counterparty] : []
  const primaryScore = computeNameSimilarity(primaryCounterparty, candidates)
  const secondaryScore = computeNameSimilarity(secondaryCounterparty, candidates)
  const ownScore = Math.max(
    computeNameSimilarity(seller, order.ownEntityNames),
    computeNameSimilarity(buyer, order.ownEntityNames),
  )

  let score = 0
  let reason: string | null = null
  if (primaryScore > 0) {
    score = primaryScore + 20
    reason = submissionKind === 'purchase_invoice' ? '匹配销方/供应商' : '匹配购方/客户'
  } else if (secondaryScore > 0) {
    score = secondaryScore
    reason = '匹配往来方'
  } else if (ownScore >= 75) {
    score = Math.round(ownScore * 0.4)
    reason = '匹配我方主体'
  }

  if (score > 0 && order.contracts.length > 0) {
    const matchesDir = order.contracts.some(
      (c) =>
        (submissionKind === 'sale_invoice' && c.contractKind === 'sale') ||
        (submissionKind === 'purchase_invoice' && c.contractKind === 'purchase'),
    )
    if (matchesDir) score += 10
  }

  return { matched: score >= 40, score, reason }
}

export function scorePartyMatchForExpense(
  preview: PactaInvoicePreviewPayload | null | undefined,
  expense: Pick<InvoiceExpenseNode, 'payeePartyName' | 'ownEntityName'>,
): PartyMatchScore {
  const seller = preview?.sellerName.value?.trim() || ''
  const buyer = preview?.buyerName.value?.trim() || ''
  if (!seller && !buyer) return { matched: false, score: 0, reason: null }

  const payeeScore = expense.payeePartyName
    ? Math.max(
        computeNameSimilarity(seller, [expense.payeePartyName]),
        computeNameSimilarity(buyer, [expense.payeePartyName]),
      )
    : 0
  const ownScore = expense.ownEntityName
    ? Math.max(
        computeNameSimilarity(buyer, [expense.ownEntityName]),
        computeNameSimilarity(seller, [expense.ownEntityName]),
      )
    : 0

  if (payeeScore > 0) {
    return { matched: true, score: payeeScore + 20, reason: '匹配服务商' }
  }
  if (ownScore >= 75) {
    return { matched: true, score: Math.round(ownScore * 0.4), reason: '匹配我方主体' }
  }
  return { matched: false, score: 0, reason: null }
}

function contractKindLabel(kind: PactaContractSummary['contractKind']): string {
  if (kind === 'purchase') return '采购合同'
  if (kind === 'sale') return '销售合同'
  if (kind === 'transport') return '运输合同'
  if (kind === 'tripartite') return '三方合同'
  return '合同'
}

export function buildInvoiceLinkGraph(
  contracts: ReadonlyArray<PactaContractSummary>,
  batches: ReadonlyArray<PactaDispatchBatch>,
  expenses: ReadonlyArray<PactaBusinessExpenseView> = [],
): InvoiceLinkGraph {
  const activeContracts = contracts.filter((c) => c.status !== 'deleted')
  const contractMetaById = new Map<string, PactaContractSummary>()
  for (const c of activeContracts) contractMetaById.set(c.contractId, c)

  const orderByLineId = new Map<string, InvoiceOrderNode>()
  const ordersByContractId = new Map<string, Map<string, InvoiceOrderNode>>()

  const ensureOrder = (seed: {
    fulfillmentLineId: string
    batchId: string
    batchCode: string
    productName: string
    qtyText: string
    vehicleCode: string | null
    vehicleNumber: string | null
    orderDate: string | null
    counterparty: string
  }): InvoiceOrderNode => {
    let existing = orderByLineId.get(seed.fulfillmentLineId)
    if (!existing) {
      const baseText = `${seed.batchCode} ${seed.productName} ${seed.counterparty} ${seed.vehicleNumber || ''} ${seed.vehicleCode || ''} ${seed.orderDate || ''}`.toLowerCase()
      existing = {
        ...seed,
        ownEntityNames: [],
        contractIds: [],
        contracts: [],
        searchText: baseText,
        pinyinInitials: buildPinyinInitials(baseText),
      }
      orderByLineId.set(seed.fulfillmentLineId, existing)
    } else {
      if (!existing.counterparty && seed.counterparty) existing.counterparty = seed.counterparty
      if (!existing.vehicleNumber && seed.vehicleNumber) existing.vehicleNumber = seed.vehicleNumber
      if (!existing.vehicleCode && seed.vehicleCode) existing.vehicleCode = seed.vehicleCode
      if (!existing.orderDate && seed.orderDate) existing.orderDate = seed.orderDate
    }
    return existing
  }

  const attachOrderToContract = (order: InvoiceOrderNode, contractId: string) => {
    const c = contractMetaById.get(contractId)
    if (!c) return
    const cDealName = (c.dealName?.trim() || c.dealCode) ?? null
    if (!order.contractIds.includes(contractId)) {
      order.contractIds.push(contractId)
      order.contracts.push({
        contractId: c.contractId,
        code: c.code,
        title: c.title || c.code,
        contractKind: c.contractKind,
        dealId: c.dealId ?? null,
        dealName: cDealName,
      })
      for (const own of c.ownEntityNames) {
        if (!order.ownEntityNames.includes(own)) order.ownEntityNames.push(own)
      }
      const enrichedText = `${order.searchText} ${c.code} ${c.title} ${cDealName ?? ''} ${c.dealCode ?? ''} ${c.counterpartyEntityNames.join(' ')}`.toLowerCase()
      order.searchText = enrichedText
      order.pinyinInitials = buildPinyinInitials(enrichedText)
    }
    let map = ordersByContractId.get(contractId)
    if (!map) {
      map = new Map()
      ordersByContractId.set(contractId, map)
    }
    map.set(order.fulfillmentLineId, order)
  }

  for (const batch of batches) {
    if (batch.deletedAt) continue
    const counterparty =
      batch.customerEntityName || batch.receivingCompanyName || batch.upstreamEntityName || batch.customerGroupName || ''
    for (const line of batch.lines) {
      const node = ensureOrder({
        fulfillmentLineId: line.id,
        batchId: batch.id,
        batchCode: batch.code,
        productName: line.productName,
        qtyText: `${line.orderedBoxQty}${line.packageUnit}`,
        vehicleCode: line.vehicleCode,
        vehicleNumber: line.vehicleNumber,
        orderDate: batch.orderDate,
        counterparty,
      })
      for (const alloc of line.allocations) {
        if (alloc.allocationStatus === 'cancelled' || !alloc.folioContractId) continue
        attachOrderToContract(node, alloc.folioContractId)
      }
    }
  }

  for (const contract of activeContracts) {
    const counterparty = contract.counterpartyEntityNames.join('、') || contract.customerGroupName || ''
    for (const order of contract.orders) {
      const node = ensureOrder({
        fulfillmentLineId: order.fulfillmentLineId,
        batchId: order.dispatchBatchId,
        batchCode: order.batchCode,
        productName: order.productName,
        qtyText: `${order.allocatedOrderedBoxQty}${order.packageUnit}`,
        vehicleCode: order.vehicleGroupCode,
        vehicleNumber: order.vehicleNumber,
        orderDate: order.orderDate,
        counterparty: order.counterpartyName || order.receivingCompanyName || counterparty,
      })
      attachOrderToContract(node, contract.contractId)
    }
  }

  const contractNodes: InvoiceContractNode[] = []
  const contractById = new Map<string, InvoiceContractNode>()

  for (const contract of activeContracts) {
    const counterpartyNames = [
      ...new Set([...contract.counterpartyEntityNames, ...(contract.customerGroupName ? [contract.customerGroupName] : [])]),
    ].filter(Boolean)
    const counterpartyText = contract.counterpartyEntityNames.join('、') || contract.customerGroupName || ''
    const childMap = ordersByContractId.get(contract.contractId)
    const childOrders = childMap ? [...childMap.values()] : []
    const kindLabel = contractKindLabel(contract.contractKind)
    const dealName = (contract.dealName?.trim() || contract.dealCode) ?? null
    const dealCode = contract.dealCode ?? null
    const searchText = `${contract.code} ${contract.title} ${kindLabel} ${dealName ?? ''} ${dealCode ?? ''} ${counterpartyNames.join(' ')} ${childOrders.map((o) => `${o.batchCode} ${o.productName}`).join(' ')}`.toLowerCase()
    const node: InvoiceContractNode = {
      contractId: contract.contractId,
      code: contract.code,
      title: contract.title || contract.code,
      contractKind: contract.contractKind,
      kindLabel,
      dealId: contract.dealId ?? null,
      dealCode,
      dealName,
      counterpartyNames,
      ownEntityNames: contract.ownEntityNames,
      counterpartyText,
      orders: childOrders,
      searchText,
      pinyinInitials: buildPinyinInitials(searchText),
    }
    contractNodes.push(node)
    contractById.set(node.contractId, node)
  }

  const expenseNodes: InvoiceExpenseNode[] = []
  const expenseById = new Map<string, InvoiceExpenseNode>()
  for (const exp of expenses) {
    if (exp.borneBy !== 'company' || exp.isScopeTruncated) continue
    const costTypeLabel = BUSINESS_COST_TYPE_LABELS[exp.costType] ?? exp.costType
    const contractSummary = exp.contracts
      .map((c) => [c.contractNumber, c.title].filter(Boolean).join(' '))
      .filter(Boolean)
      .join('、')
    const orderSummary = [
      ...new Set(
        exp.orderAllocations
          .map((a) => [a.batchCode, a.productName].filter(Boolean).join(' '))
          .filter(Boolean),
      ),
    ].join('、')
    const dealSummary = [
      ...new Set(
        [
          ...(exp.deals ?? []).map((d) => d.dealName),
          ...(exp.dealName ? [exp.dealName] : []),
        ].filter(Boolean),
      ),
    ].join('、')
    const code = exp.code ?? exp.id.slice(0, 8)
    // Strictly zero-amount: never include amounts or currency in labels or search text
    const searchText = `${code} ${exp.label} ${costTypeLabel} ${exp.referenceNo ?? ''} ${exp.payeePartyName ?? ''} ${exp.ownEntityName ?? ''} ${contractSummary} ${dealSummary} ${orderSummary}`.toLowerCase()
    const node: InvoiceExpenseNode = {
      expenseId: exp.id,
      code,
      label: exp.label,
      costTypeLabel,
      payeePartyName: exp.payeePartyName,
      ownEntityName: exp.ownEntityName,
      contractSummary: contractSummary || dealSummary || '',
      orderSummary,
      meta: [
        exp.payeePartyName ?? '待补服务商',
        contractSummary || dealSummary || '',
        dealSummary && contractSummary ? `归组 ${dealSummary}` : '',
        orderSummary,
      ]
        .filter(Boolean)
        .join(' · '),
      searchText,
      pinyinInitials: buildPinyinInitials(searchText),
    }
    expenseNodes.push(node)
    expenseById.set(node.expenseId, node)
  }

  return {
    contracts: contractNodes,
    contractById,
    orders: [...orderByLineId.values()],
    orderByLineId,
    expenses: expenseNodes,
    expenseById,
  }
}

export function expandInitialInvoiceLinks(
  initialLinks: ReadonlyArray<PactaInvoiceSubmissionLink>,
  graph: InvoiceLinkGraph,
): {
  links: PactaInvoiceSubmissionLink[]
  wholeContractIds: Set<string>
} {
  const dedup = new Map<string, PactaInvoiceSubmissionLink>()
  const addLink = (link: PactaInvoiceSubmissionLink) => {
    const key = `${link.linkKind}:${link.targetId}`
    if (!dedup.has(key) && dedup.size < MAX_INVOICE_LINKS) {
      dedup.set(key, link)
    }
  }

  for (const link of initialLinks) {
    if (link.linkKind === 'fulfillment_line') {
      const order = graph.orderByLineId.get(link.targetId)
      if (order) {
        for (const cId of order.contractIds) {
          addLink({ linkKind: 'folio_contract', targetId: cId })
        }
      }
    }
    addLink(link)
  }

  const expanded = [...dedup.values()]
  const selectedLineIds = new Set(
    expanded.filter((l) => l.linkKind === 'fulfillment_line').map((l) => l.targetId),
  )
  const wholeContractIds = new Set<string>()
  for (const link of expanded) {
    if (link.linkKind !== 'folio_contract') continue
    const contract = graph.contractById.get(link.targetId)
    const hasSelectedOrder = Boolean(contract?.orders.some((o) => selectedLineIds.has(o.fulfillmentLineId)))
    if (!hasSelectedOrder) {
      wholeContractIds.add(link.targetId)
    }
  }

  return { links: expanded, wholeContractIds }
}

export function applyOrderLinkToggle(params: {
  selectedLinks: ReadonlyArray<PactaInvoiceSubmissionLink>
  wholeContractIds: ReadonlySet<string>
  lineId: string
  graph: InvoiceLinkGraph
}): {
  links: PactaInvoiceSubmissionLink[]
  wholeContractIds: Set<string>
  limitReached?: boolean
} {
  const { selectedLinks, wholeContractIds, lineId, graph } = params
  const order = graph.orderByLineId.get(lineId)
  const parentContractIds = order?.contractIds ?? []
  const isSelected = selectedLinks.some((l) => l.linkKind === 'fulfillment_line' && l.targetId === lineId)

  if (isSelected) {
    const nextWithoutOrder = selectedLinks.filter(
      (l) => !(l.linkKind === 'fulfillment_line' && l.targetId === lineId),
    )
    const remainingLineIds = new Set(
      nextWithoutOrder.filter((l) => l.linkKind === 'fulfillment_line').map((l) => l.targetId),
    )
    const contractsToRemove = new Set<string>()
    for (const cId of parentContractIds) {
      if (wholeContractIds.has(cId)) continue
      const c = graph.contractById.get(cId)
      const stillHasOrder = Boolean(c?.orders.some((o) => remainingLineIds.has(o.fulfillmentLineId)))
      if (!stillHasOrder) contractsToRemove.add(cId)
    }
    return {
      links: nextWithoutOrder.filter(
        (l) => !(l.linkKind === 'folio_contract' && contractsToRemove.has(l.targetId)),
      ),
      wholeContractIds: new Set(wholeContractIds),
    }
  }

  const next = [...selectedLinks]
  const seen = new Set(next.map((l) => `${l.linkKind}:${l.targetId}`))
  const toAdd: PactaInvoiceSubmissionLink[] = []
  for (const cId of parentContractIds) {
    if (!seen.has(`folio_contract:${cId}`)) {
      toAdd.push({ linkKind: 'folio_contract', targetId: cId })
    }
  }
  if (!seen.has(`fulfillment_line:${lineId}`)) {
    toAdd.push({ linkKind: 'fulfillment_line', targetId: lineId })
  }
  if (next.length + toAdd.length > MAX_INVOICE_LINKS) {
    return {
      links: [...selectedLinks],
      wholeContractIds: new Set(wholeContractIds),
      limitReached: true,
    }
  }
  return {
    links: [...next, ...toAdd],
    wholeContractIds: new Set(wholeContractIds),
  }
}

export function applyContractLinkToggle(params: {
  selectedLinks: ReadonlyArray<PactaInvoiceSubmissionLink>
  wholeContractIds: ReadonlySet<string>
  contractId: string
  graph: InvoiceLinkGraph
}): {
  links: PactaInvoiceSubmissionLink[]
  wholeContractIds: Set<string>
  limitReached?: boolean
} {
  const { selectedLinks, wholeContractIds, contractId, graph } = params
  const isSelected = selectedLinks.some((l) => l.linkKind === 'folio_contract' && l.targetId === contractId)
  const nextWhole = new Set(wholeContractIds)

  if (isSelected) {
    nextWhole.delete(contractId)
    const remainingContracts = new Set(
      selectedLinks
        .filter((l) => l.linkKind === 'folio_contract' && l.targetId !== contractId)
        .map((l) => l.targetId),
    )
    const contract = graph.contractById.get(contractId)
    const contractLineIds = new Set(contract?.orders.map((o) => o.fulfillmentLineId) ?? [])

    const nextLinks = selectedLinks.filter((l) => {
      if (l.linkKind === 'folio_contract' && l.targetId === contractId) return false
      if (l.linkKind === 'fulfillment_line' && contractLineIds.has(l.targetId)) {
        const ord = graph.orderByLineId.get(l.targetId)
        const keptByOtherContract = Boolean(ord?.contractIds.some((cId) => remainingContracts.has(cId)))
        return keptByOtherContract
      }
      return true
    })
    return { links: nextLinks, wholeContractIds: nextWhole }
  }

  if (selectedLinks.length + 1 > MAX_INVOICE_LINKS) {
    return { links: [...selectedLinks], wholeContractIds: nextWhole, limitReached: true }
  }
  nextWhole.add(contractId)
  return {
    links: [...selectedLinks, { linkKind: 'folio_contract', targetId: contractId }],
    wholeContractIds: nextWhole,
  }
}

export function applyGenericLinkToggle(params: {
  selectedLinks: ReadonlyArray<PactaInvoiceSubmissionLink>
  wholeContractIds: ReadonlySet<string>
  link: PactaInvoiceSubmissionLink
}): {
  links: PactaInvoiceSubmissionLink[]
  wholeContractIds: Set<string>
  limitReached?: boolean
} {
  const { selectedLinks, wholeContractIds, link } = params
  const key = `${link.linkKind}:${link.targetId}`
  const exists = selectedLinks.some((l) => `${l.linkKind}:${l.targetId}` === key)
  if (exists) {
    return {
      links: selectedLinks.filter((l) => `${l.linkKind}:${l.targetId}` !== key),
      wholeContractIds: new Set(wholeContractIds),
    }
  }
  if (selectedLinks.length >= MAX_INVOICE_LINKS) {
    return {
      links: [...selectedLinks],
      wholeContractIds: new Set(wholeContractIds),
      limitReached: true,
    }
  }
  return {
    links: [...selectedLinks, link],
    wholeContractIds: new Set(wholeContractIds),
  }
}

export interface SelectedContractGroupView {
  contractId: string
  contract: InvoiceContractNode | null
  code: string
  title: string
  dealName: string | null
  meta: string
  selectedOrders: InvoiceOrderNode[]
  isWholeContract: boolean
}

export interface GroupedSelectedLinksView {
  contractGroups: SelectedContractGroupView[]
  standaloneOrders: InvoiceOrderNode[]
  expenses: Array<{ targetId: string; node: InvoiceExpenseNode | null }>
  otherLinks: PactaInvoiceSubmissionLink[]
}

export function groupSelectedLinksForDisplay(
  selectedLinks: ReadonlyArray<PactaInvoiceSubmissionLink>,
  wholeContractIds: ReadonlySet<string>,
  graph: InvoiceLinkGraph,
  optionByKey: ReadonlyMap<string, InvoiceLinkOption>,
): GroupedSelectedLinksView {
  const selectedLineIds = new Set(
    selectedLinks.filter((l) => l.linkKind === 'fulfillment_line').map((l) => l.targetId),
  )
  const selectedContractIds = new Set(
    selectedLinks.filter((l) => l.linkKind === 'folio_contract').map((l) => l.targetId),
  )

  const contractGroups: SelectedContractGroupView[] = []
  const placedLineIds = new Set<string>()

  for (const link of selectedLinks) {
    if (link.linkKind !== 'folio_contract') continue
    const contract = graph.contractById.get(link.targetId) ?? null
    const fallbackOpt = optionByKey.get(`folio_contract:${link.targetId}`)
    const selectedOrders = contract
      ? contract.orders.filter((o) => selectedLineIds.has(o.fulfillmentLineId))
      : []
    for (const o of selectedOrders) placedLineIds.add(o.fulfillmentLineId)

    contractGroups.push({
      contractId: link.targetId,
      contract,
      code: contract?.code ?? fallbackOpt?.code ?? link.targetId.slice(0, 8),
      title: contract?.title ?? fallbackOpt?.title ?? '关联合同',
      dealName: contract?.dealName ?? null,
      meta: contract ? [contract.kindLabel, contract.counterpartyText].filter(Boolean).join(' · ') : fallbackOpt?.meta ?? '',
      selectedOrders,
      isWholeContract: selectedOrders.length === 0 && (wholeContractIds.has(link.targetId) || !contract?.orders.length),
    })
  }

  const standaloneOrders: InvoiceOrderNode[] = []
  const otherLinks: PactaInvoiceSubmissionLink[] = []
  const expenses: Array<{ targetId: string; node: InvoiceExpenseNode | null }> = []

  for (const link of selectedLinks) {
    if (link.linkKind === 'folio_contract') continue
    if (link.linkKind === 'fulfillment_line') {
      if (placedLineIds.has(link.targetId)) continue
      const ord = graph.orderByLineId.get(link.targetId)
      if (ord) {
        const hasSelectedContract = ord.contractIds.some((cId) => selectedContractIds.has(cId))
        if (!hasSelectedContract) {
          standaloneOrders.push(ord)
        }
      } else {
        otherLinks.push(link)
      }
      continue
    }
    if (link.linkKind === 'other_cost_item') {
      expenses.push({
        targetId: link.targetId,
        node: graph.expenseById.get(link.targetId) ?? null,
      })
      continue
    }
    otherLinks.push(link)
  }

  return {
    contractGroups,
    standaloneOrders,
    expenses,
    otherLinks,
  }
}

export function buildInvoiceLinkOptions(
  contracts: ReadonlyArray<PactaContractSummary>,
  batches: ReadonlyArray<PactaDispatchBatch>,
  expenses: ReadonlyArray<PactaBusinessExpenseView> = [],
): InvoiceLinkOption[] {
  const options: InvoiceLinkOption[] = []
  const seen = new Set<string>()

  const pushOption = (opt: InvoiceLinkOption) => {
    if (seen.has(opt.key)) return
    seen.add(opt.key)
    options.push(opt)
  }

  for (const exp of expenses) {
    if (exp.borneBy !== 'company' || exp.isScopeTruncated) continue
    const costLabel = BUSINESS_COST_TYPE_LABELS[exp.costType] ?? exp.costType
    const contractCodes = exp.contracts.map((c) => c.contractNumber || c.title).filter(Boolean).join('、')
    const dealNames = [
      ...new Set(
        [
          ...(exp.deals ?? []).map((d) => d.dealName),
          ...(exp.dealName ? [exp.dealName] : []),
        ].filter(Boolean),
      ),
    ].join('、')
    const batchCodes = [...new Set(exp.orderAllocations.map((a) => a.batchCode).filter(Boolean))].join('、')
    const code = exp.code ?? exp.id.slice(0, 8)
    // Strictly zero-amount: never include金额 in link option labels or search text
    pushOption({
      key: `other_cost_item:${exp.id}`,
      linkKind: 'other_cost_item',
      targetId: exp.id,
      code,
      title: `${exp.label}（${costLabel}）`,
      meta: [
        exp.payeePartyName ?? '待补服务商',
        contractCodes || dealNames,
        dealNames && contractCodes ? `归组 ${dealNames}` : '',
        batchCodes,
      ]
        .filter(Boolean)
        .join(' · '),
      searchText: `${code} ${exp.label} ${costLabel} ${exp.referenceNo ?? ''} ${exp.payeePartyName ?? ''} ${contractCodes} ${dealNames} ${batchCodes}`.toLowerCase(),
    })
  }

  for (const batch of batches) {
    if (batch.deletedAt) continue
    const counterparty =
      batch.customerEntityName || batch.receivingCompanyName || batch.upstreamEntityName || batch.customerGroupName || ''
    for (const line of batch.lines) {
      const key = `fulfillment_line:${line.id}`
      const qtyText = `${line.orderedBoxQty}${line.packageUnit}`
      pushOption({
        key,
        linkKind: 'fulfillment_line',
        targetId: line.id,
        code: batch.code,
        title: `${line.productName}（${qtyText}）`,
        meta: [counterparty, batch.orderDate || ''].filter(Boolean).join(' · ') || '订单明细',
        searchText: `${batch.code} ${line.productName} ${counterparty} ${line.vehicleNumber || ''} ${batch.orderDate || ''}`.toLowerCase(),
      })
    }
    pushOption({
      key: `dispatch_batch:${batch.id}`,
      linkKind: 'dispatch_batch',
      targetId: batch.id,
      code: batch.code,
      title: `整批发运（${batch.lines.length} 项）`,
      meta: [counterparty, batch.orderDate || ''].filter(Boolean).join(' · ') || '发运批次',
      searchText: `${batch.code} ${counterparty} ${batch.orderDate || ''} ${batch.lines.map((l) => l.productName).join(' ')}`.toLowerCase(),
    })
    for (const vehicle of batch.vehicles) {
      pushOption({
        key: `vehicle_group:${vehicle.id}`,
        linkKind: 'vehicle_group',
        targetId: vehicle.id,
        code: vehicle.code,
        title: vehicle.vehicleNumber ? `车牌 ${vehicle.vehicleNumber}` : '待定车牌',
        meta: [batch.code, counterparty].filter(Boolean).join(' · '),
        searchText: `${vehicle.code} ${vehicle.vehicleNumber || ''} ${batch.code} ${counterparty}`.toLowerCase(),
      })
    }
  }

  for (const contract of contracts) {
    if (contract.status === 'deleted') continue
    const counterparty = contract.counterpartyEntityNames.join('、') || contract.customerGroupName || ''
    pushOption({
      key: `folio_contract:${contract.contractId}`,
      linkKind: 'folio_contract',
      targetId: contract.contractId,
      code: contract.code,
      title: contract.title || contract.code,
      meta: [
        contract.contractKind === 'purchase' ? '采购合同' : contract.contractKind === 'sale' ? '销售合同' : '合同',
        counterparty,
      ]
        .filter(Boolean)
        .join(' · '),
      searchText: `${contract.code} ${contract.title} ${counterparty}`.toLowerCase(),
    })
    for (const order of contract.orders) {
      const lineKey = `fulfillment_line:${order.fulfillmentLineId}`
      if (!seen.has(lineKey)) {
        pushOption({
          key: lineKey,
          linkKind: 'fulfillment_line',
          targetId: order.fulfillmentLineId,
          code: order.batchCode,
          title: `${order.productName}（${order.allocatedOrderedBoxQty}${order.packageUnit}）`,
          meta: [counterparty, order.orderDate || ''].filter(Boolean).join(' · ') || '订单明细',
          searchText: `${order.batchCode} ${order.productName} ${counterparty} ${order.vehicleNumber || ''}`.toLowerCase(),
        })
      }
    }
  }

  return options
}

export const MAX_INVOICE_FILE_BYTES = 10 * 1024 * 1024

export const INVOICE_SUBMISSION_KIND_LABELS: Record<PactaInvoiceSubmissionKind, string> = {
  sale_invoice: '销售开票',
  purchase_invoice: '采购收票',
  freight_invoice: '费用收票',
}

export const INVOICE_SUBMISSION_STATUS_META: Record<
  PactaInvoiceSubmissionStatus,
  { label: string; tone: 'info' | 'ok' | 'danger' | 'neutral' }
> = {
  pending_verification: { label: '待财务核验', tone: 'info' },
  posted: { label: '已入账', tone: 'ok' },
  returned: { label: '已退回', tone: 'danger' },
  withdrawn: { label: '已撤回', tone: 'neutral' },
}

export const INVOICE_PREVIEW_KIND_LABELS: Record<string, string> = {
  vat_digital_special: '电子专票',
  vat_digital_normal: '电子普票',
  vat_paper_special: '纸质专票',
  vat_paper_normal: '纸质普票',
  overseas_commercial: '境外商业发票',
  other: '其他票据',
}

export const ORDER_INVOICE_MICRO_STATUS_META: Record<
  PactaInvoiceMicroStatus,
  { label: string; tone: 'neutral' | 'warning' | 'ok' }
> = {
  uninvoiced: { label: '未开票', tone: 'neutral' },
  partially_invoiced: { label: '部分开票', tone: 'warning' },
  invoiced: { label: '已开票', tone: 'ok' },
}

export const ORDER_SETTLEMENT_MICRO_STATUS_META: Record<
  PactaSettlementMicroStatus,
  { label: string; tone: 'neutral' | 'warning' | 'ok' }
> = {
  unsettled: { label: '未收付', tone: 'neutral' },
  partially_settled: { label: '部分收付', tone: 'warning' },
  settled: { label: '已结清', tone: 'ok' },
}

export function canSubmitInvoices(actor: PactaActor | null | undefined): boolean {
  if (!actor) return false
  if (actor.isPlatformAdmin) return true
  if (Array.isArray(actor.permissionKeys)) {
    return actor.permissionKeys.includes('pacta.invoices.submit')
  }
  return actor.role === 'admin' || actor.role === 'dispatcher'
}

export function resolveOrderFinanceMicroStatus(
  direction: PactaContractDirection,
  bundle: PactaTargetFinanceStatusBundle | null | undefined,
): Pick<PactaOrderFinanceMicroStatus, 'reconciliationStatus' | 'invoiceStatus' | 'settlementStatus' | 'isLocked'> {
  const side = direction === 'purchase' ? bundle?.payable : bundle?.receivable
  if (!side) {
    return {
      reconciliationStatus: 'unreconciled',
      invoiceStatus: 'uninvoiced',
      settlementStatus: 'unsettled',
      isLocked: false,
    }
  }
  return {
    reconciliationStatus: side.reconciliationStatus,
    invoiceStatus: side.invoiceStatus,
    settlementStatus: side.settlementStatus,
    isLocked: Boolean(side.isLocked),
  }
}

export function inferInvoiceMimeType(file: File): 'application/pdf' | 'image/png' | 'image/jpeg' | null {
  const rawType = file.type.trim().toLowerCase()
  if (rawType === 'application/pdf' || rawType === 'image/png' || rawType === 'image/jpeg') {
    return rawType
  }
  if (rawType === 'image/jpg') return 'image/jpeg'
  const lowerName = file.name.trim().toLowerCase()
  if (lowerName.endsWith('.pdf')) return 'application/pdf'
  if (lowerName.endsWith('.png')) return 'image/png'
  if (lowerName.endsWith('.jpg') || lowerName.endsWith('.jpeg')) return 'image/jpeg'
  return null
}

function bytesToBase64(bytes: Uint8Array): string {
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return btoa(binary)
}

export async function readValidatedInvoiceFile(file: File): Promise<{
  base64: string
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  fileName: string
  byteSize: number
}> {
  const mimeType = inferInvoiceMimeType(file)
  if (!mimeType) {
    throw new Error('仅支持上传 PDF、PNG 或 JPEG 格式发票文件')
  }
  if (file.size <= 0 || file.size > MAX_INVOICE_FILE_BYTES) {
    throw new Error('发票文件大小须在 1 字节至 10 MB 之间')
  }
  let buffer: ArrayBuffer
  if (typeof file.arrayBuffer === 'function') {
    buffer = await file.arrayBuffer()
  } else {
    buffer = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(reader.result as ArrayBuffer)
      reader.onerror = () => reject(new Error('读取发票文件失败'))
      reader.readAsArrayBuffer(file)
    })
  }
  const bytes = new Uint8Array(buffer)
  if (bytes.length <= 0 || bytes.length > MAX_INVOICE_FILE_BYTES) {
    throw new Error('发票文件大小须在 1 字节至 10 MB 之间')
  }
  return {
    base64: bytesToBase64(bytes),
    mimeType,
    fileName: file.name || `invoice.${mimeType === 'application/pdf' ? 'pdf' : mimeType === 'image/png' ? 'png' : 'jpg'}`,
    byteSize: bytes.length,
  }
}

const CLIENT_AMOUNT_LEAK_RE =
  /(?:价税合计|合计|小计|总计|税额|不含税|含税|总金额|总额|单价|税率|金额|应付|应收|实付|实收|付款|收款|折扣|尾款|人民币|美元|港币|欧元|CNY|USD|HKD|EUR|RMB|[¥￥$€]|(?:\d{1,3}(?:,\d{3})+|\d+)\.\d+|\d+\s*(?:元|圆|块|角|分)|[零一二三四五六七八九十百千万亿两壹贰叁肆伍陆柒捌玖拾佰仟萬億]+\s*(?:元|圆|块|角|分))/iu

function sanitizeClientPreviewField(raw: unknown, allowText: boolean): PactaInvoicePreviewField {
  const rec = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const rawVal = typeof rec.value === 'string' ? rec.value.trim() : ''
  const value =
    rawVal && (!allowText || !CLIENT_AMOUNT_LEAK_RE.test(rawVal.normalize('NFKC'))) ? rawVal : null
  const confidence =
    value !== null && (rec.confidence === 'high' || rec.confidence === 'medium' || rec.confidence === 'low')
      ? rec.confidence
      : 'low'
  return { value, sourceText: null, confidence }
}

/**
 * 1B client-side zero-amount allowlist guard:
 * Only preserves non-financial identity fields (invoiceKind, invoiceCode, invoiceNumber,
 * issueDate, sellerName, sellerTaxId, buyerName, buyerTaxId).
 */
export function sanitizeClientInvoicePreview(raw: unknown): PactaInvoicePreviewPayload | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  const rec = raw as Record<string, unknown>
  return {
    invoiceKind: sanitizeClientPreviewField(rec.invoiceKind, false),
    invoiceCode: sanitizeClientPreviewField(rec.invoiceCode, false),
    invoiceNumber: sanitizeClientPreviewField(rec.invoiceNumber, false),
    issueDate: sanitizeClientPreviewField(rec.issueDate, false),
    sellerName: sanitizeClientPreviewField(rec.sellerName, true),
    sellerTaxId: sanitizeClientPreviewField(rec.sellerTaxId, false),
    buyerName: sanitizeClientPreviewField(rec.buyerName, true),
    buyerTaxId: sanitizeClientPreviewField(rec.buyerTaxId, false),
    warnings: [],
    provider: 'qwen',
    model: typeof rec.model === 'string' && rec.model.trim() ? rec.model.trim() : 'qwen',
  }
}

export function formatInvoiceFileByteSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.ceil(bytes / 1024))} KB`
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

export interface InvoicePreviewState {
  preview: PactaInvoicePreviewPayload | null
  duplicateWarning: string | null
  fallbackToManual: boolean
  warning: string | null
}

export interface PreparedInvoiceFile {
  base64: string
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  fileName: string
  byteSize: number
}

export async function recognizePreparedInvoiceFile(
  prepared: PreparedInvoiceFile,
): Promise<{ result: InvoicePreviewState | null; fatalError: string | null }> {
  try {
    const res = await api.previewRecognizeInvoice({
      base64: prepared.base64,
      mimeType: prepared.mimeType,
      fileName: prepared.fileName,
    })
    return {
      result: {
        preview: sanitizeClientInvoicePreview(res.preview),
        duplicateWarning: res.duplicateWarning,
        fallbackToManual: res.fallbackToManual,
        warning: res.warning,
      },
      fatalError: null,
    }
  } catch (cause) {
    if (cause instanceof ApiError && (cause.status === 400 || cause.status === 403 || cause.status === 413)) {
      return { result: null, fatalError: cause.message }
    }
    return {
      result: {
        preview: null,
        duplicateWarning: null,
        fallbackToManual: true,
        warning: cause instanceof ApiError ? cause.message : '发票 AI 识票暂不可用，请核对原件后直接提交',
      },
      fatalError: null,
    }
  }
}
