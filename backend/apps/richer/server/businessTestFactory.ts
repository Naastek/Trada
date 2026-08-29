import type { CreateTradeDealInput, RicherBusinessRepository } from './businessRepository.js'
import type { RicherActor } from './domain.js'
import { HttpError } from './httpError.js'

type LegacyCreateTradeDealInput = Omit<CreateTradeDealInput, 'businessPortfolioId'> & { businessPortfolioId?: string }

export async function createTestDeal(repository: RicherBusinessRepository, input: LegacyCreateTradeDealInput, actor: RicherActor) {
  if (input.businessPortfolioId) return repository.createDeal(input as CreateTradeDealInput, actor)
  const customerGroupId = input.customerGroupId ?? (input.customerPartyId
    ? (await repository.listParties(actor)).find((party) => party.id === input.customerPartyId)?.customerGroupId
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
  return repository.createDeal({ ...input, businessPortfolioId: portfolio.id }, actor)
}
