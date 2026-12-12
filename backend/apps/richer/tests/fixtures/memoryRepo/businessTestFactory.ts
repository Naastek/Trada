import { randomUUID } from 'node:crypto'

import { MemoryRicherBusinessRepository, type CreateTradeDealInput, type RicherBusinessRepository } from './businessRepository.js'
import type { Currency, RicherActor, TradeDeal } from '../../../server/domain.js'
import { DecimalValue } from '../../../server/decimal.js'
import { HttpError } from '../../../server/httpError.js'
import { dateString, decimalString } from '../../../server/validation.js'

export type LegacyDealTermsFixtureInput = {
  taxBasis: 'tax_inclusive' | 'tax_exclusive'
  purchasePartyId: string
  salePartyId: string
  purchaseUnitPrice: string
  saleUnitPrice: string
  purchaseTaxRate: string
  saleTaxRate: string
  purchasePriceBasis: 'delivered' | 'ex_works'
  salePriceBasis: 'delivered' | 'ex_works'
  purchasePaymentDays?: number
  salePaymentDays?: number
  directCosts?: Array<{ label: string; amount: string }>
}
export type LegacyDealFixtureInput = {
  currency?: Currency
  committedQuantity: string
  executionStartDate: string
  executionEndDate: string
  terms: LegacyDealTermsFixtureInput
}
export type LegacyDealFixtureSeeder = {
  seed(dealId: string, input: LegacyDealFixtureInput, actor: RicherActor): Promise<void>
  append(dealId: string, input: LegacyDealTermsFixtureInput, actor: RicherActor): Promise<void>
}
type TestCreateTradeDealInput = Omit<CreateTradeDealInput, 'businessPortfolioId'> & {
  businessPortfolioId?: string
  code?: string
} & Partial<LegacyDealFixtureInput>

type TestDealOptions = { legacyFixture?: LegacyDealFixtureSeeder }

function fixtureDecimal(value: string, field: string, positive = false, scale = 6) {
  try {
    return DecimalValue.parse(decimalString(value, field, scale, { positive, nonNegative: !positive }), { field, positive, nonNegative: !positive })
  } catch (error) {
    throw new HttpError(400, error instanceof Error ? error.message : `${field} 无效`)
  }
}

function fixtureTaxRate(value: string, field: string) {
  const rate = fixtureDecimal(value, field, false, 2)
  if (rate.isGreaterThan(DecimalValue.parse('100'))) throw new HttpError(400, `${field} 不能超过 100%`)
  return rate.toString(2)
}

function normalizeTerms(repository: MemoryRicherBusinessRepository, deal: TradeDeal, input: LegacyDealTermsFixtureInput, version: number) {
  if (!['tax_inclusive', 'tax_exclusive'].includes(input.taxBasis)) throw new HttpError(400, 'taxBasis 无效')
  if (!['delivered', 'ex_works'].includes(input.purchasePriceBasis) || !['delivered', 'ex_works'].includes(input.salePriceBasis)) throw new HttpError(400, 'priceBasis 无效')
  const purchaseParty = repository.parties.get(input.purchasePartyId)
  const saleParty = repository.parties.get(input.salePartyId)
  if (!purchaseParty || purchaseParty.status !== 'active' || !purchaseParty.roles.includes('supplier')) throw new HttpError(400, '所选往来单位不具备 supplier 角色')
  if (!saleParty || saleParty.status !== 'active' || !saleParty.roles.includes('customer')) throw new HttpError(400, '所选往来单位不具备 customer 角色')
  if (!deal.customerGroupId || saleParty.customerGroupId !== deal.customerGroupId) throw new HttpError(400, '销售条款往来单位必须属于业务客户集团')
  const paymentDays = [input.purchasePaymentDays ?? 0, input.salePaymentDays ?? 0]
  if (paymentDays.some((days) => !Number.isInteger(days) || days < 0 || days > 3650)) throw new HttpError(400, '账期天数无效')
  return {
    version,
    taxBasis: input.taxBasis,
    purchasePartyId: input.purchasePartyId,
    salePartyId: input.salePartyId,
    purchaseUnitPrice: fixtureDecimal(input.purchaseUnitPrice, '采购单价').toString(6),
    saleUnitPrice: fixtureDecimal(input.saleUnitPrice, '销售单价').toString(6),
    purchaseTaxRate: fixtureTaxRate(input.purchaseTaxRate, '采购税点'),
    saleTaxRate: fixtureTaxRate(input.saleTaxRate, '销售税点'),
    purchasePriceBasis: input.purchasePriceBasis,
    salePriceBasis: input.salePriceBasis,
    purchasePaymentDays: input.purchasePaymentDays ?? 0,
    salePaymentDays: input.salePaymentDays ?? 0,
    directCosts: (input.directCosts ?? []).map((cost) => ({ id: randomUUID(), label: requiredFixtureText(cost.label, '费用名称', 80), amount: fixtureDecimal(cost.amount, '其他费用', false, 2).toString(2), allocationPolicy: 'quantity' as const })),
    createdAt: new Date().toISOString(),
  }
}

function requiredFixtureText(value: string, field: string, max: number) {
  const result = value.trim()
  if (!result) throw new HttpError(400, `${field} 不能为空`)
  if (result.length > max) throw new HttpError(400, `${field} 过长`)
  return result
}

async function seedMemoryLegacyDeal(repository: MemoryRicherBusinessRepository, dealId: string, input: LegacyDealFixtureInput) {
  const deal = repository.deals.get(dealId)
  if (!deal) throw new HttpError(404, '业务不存在')
  if (deal.currentTermsVersion !== 0 || deal.terms.length > 0) throw new HttpError(409, '测试历史业务已包含条款证据')
  const committedQuantity = fixtureDecimal(input.committedQuantity, '承诺数量', true, 3).toString(3)
  const executionStartDate = dateString(input.executionStartDate, '执行开始日期')
  const executionEndDate = dateString(input.executionEndDate, '执行结束日期')
  if (executionStartDate > executionEndDate) throw new HttpError(400, '执行结束日期不能早于开始日期')
  const currency = input.currency ?? 'CNY'
  const now = new Date().toISOString()
  const terms = normalizeTerms(repository, deal, input.terms, 1)
  Object.assign(deal, { committedQuantity, executionStartDate, executionEndDate, currency, currentTermsVersion: 1, terms: [terms], updatedAt: now })
}

async function appendMemoryLegacyTerms(repository: MemoryRicherBusinessRepository, dealId: string, input: LegacyDealTermsFixtureInput) {
  const deal = repository.deals.get(dealId)
  if (!deal) throw new HttpError(404, '业务不存在')
  if (deal.status === 'closed') throw new HttpError(409, '已关闭业务不能新增条款版本')
  if ([...repository.settlements.values()].some((period) => period.dealId === dealId && period.currentRevision > 0)) throw new HttpError(409, '已确认结算期间的业务不能直接修改条款')
  if (!deal.customerGroupId) throw new HttpError(409, '历史业务必须先补绑客户集团，才能新增销售条款')
  const version = deal.currentTermsVersion + 1
  deal.terms.push(normalizeTerms(repository, deal, input, version))
  deal.currentTermsVersion = version
  deal.updatedAt = new Date().toISOString()
}

export async function createTestDeal(repository: RicherBusinessRepository, input: TestCreateTradeDealInput, actor: RicherActor, options: TestDealOptions = {}) {
  const { code, currency, committedQuantity, executionStartDate, executionEndDate, terms, ...runtimeInput } = input
  void code
  const legacyValues = [committedQuantity, executionStartDate, executionEndDate, terms]
  if (legacyValues.some((value) => value !== undefined) && legacyValues.some((value) => value === undefined)) throw new HttpError(400, '测试历史业务必须完整提供条款、数量和执行区间')
  const legacy = terms === undefined ? null : { currency, committedQuantity: committedQuantity!, executionStartDate: executionStartDate!, executionEndDate: executionEndDate!, terms }
  let businessPortfolioId = runtimeInput.businessPortfolioId
  if (!businessPortfolioId) {
    const customerGroupId = runtimeInput.customerGroupId ?? (runtimeInput.customerPartyId
      ? (await repository.listParties(actor)).find((party) => party.id === runtimeInput.customerPartyId)?.customerGroupId
    : null)
    if (!customerGroupId) throw new HttpError(400, '测试业务必须提供可解析的客户集团')
    let portfolio = (await repository.listBusinessPortfolios(actor)).find((row) => row.customerGroupId === customerGroupId && row.status === 'active')
    if (!portfolio) {
      try {
        portfolio = await repository.createBusinessPortfolio({ customerGroupId, name: `测试业务组-${customerGroupId.slice(0, 8)}` }, actor)
      } catch (error) {
        if (!(error instanceof HttpError) || error.status !== 409) throw error
        portfolio = (await repository.listBusinessPortfolios(actor)).find((row) => row.customerGroupId === customerGroupId && row.status === 'active')
      }
    }
    if (!portfolio) throw new HttpError(409, '测试业务组准备失败')
    businessPortfolioId = portfolio.id
  }
  const deal = await repository.createDeal({ ...runtimeInput, businessPortfolioId }, actor)
  if (!legacy) return deal
  if (repository instanceof MemoryRicherBusinessRepository) await seedMemoryLegacyDeal(repository, deal.id, legacy)
  else if (options.legacyFixture) await options.legacyFixture.seed(deal.id, legacy, actor)
  else throw new Error('测试仓库未提供历史业务夹具')
  return (await repository.getDeal(deal.id, actor))!
}

export async function appendLegacyTestTerms(repository: RicherBusinessRepository, dealId: string, input: LegacyDealTermsFixtureInput, actor: RicherActor, options: TestDealOptions = {}) {
  if (repository instanceof MemoryRicherBusinessRepository) await appendMemoryLegacyTerms(repository, dealId, input)
  else if (options.legacyFixture) await options.legacyFixture.append(dealId, input, actor)
  else throw new Error('测试仓库未提供历史条款夹具')
  return (await repository.getDeal(dealId, actor))!
}
