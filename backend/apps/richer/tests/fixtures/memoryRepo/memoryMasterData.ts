import { isGlobalReader } from '../../../server/domain.js'
import { randomUUID } from 'node:crypto'
import type { MemoryRicherBusinessRepository } from './businessRepository.js'
import type {
BusinessPortfolioInput,
CreatePartyInput,
CreateProductInput,
CustomerGroupBusinessSettingsInput,
CustomerGroupInput,
CustomerTitleInput,
OwnEntityBusinessSettingsInput,
OwnEntityInput,
PartyBusinessSettingsInput,
ProductBusinessSettingsInput,
UpdateBusinessPortfolioInput,
UpdatePartyInput,
UpdateProductInput
} from '../../../server/businessRepositoryTypes.js'
import type {
BusinessPortfolio,
Category,
CustomerGroup,
CustomerTitle,
OwnEntity,
Party,
PartyRole,
Product,
RicherActor
} from '../../../server/domain.js'
import { HttpError } from '../../../server/httpError.js'
import { cleanText } from './memoryRepositoryHelpers.js'
import { nextProductCode } from '../../../server/productCode.js'

export async function repo_listParties(this: MemoryRicherBusinessRepository) { return [...this.parties.values()] }

export async function repo_listCustomerGroups(this: MemoryRicherBusinessRepository) { return [...this.customerGroups.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }

export async function repo_createCustomerGroup(this: MemoryRicherBusinessRepository, input: CustomerGroupInput, actor: RicherActor) {
    const name = cleanText(input.name, '客户集团名称')
    if ([...this.customerGroups.values()].some((row) => row.name === name)) throw new HttpError(409, '客户集团名称已存在')
    const now = new Date().toISOString()
    const group: CustomerGroup = { id: randomUUID(), name, status: 'active', createdAt: now, updatedAt: now }
    this.customerGroups.set(group.id, group); this.auditEvent('customer_group.created', 'customer_group', group.id, actor)
    return group
  }

export async function repo_updateCustomerGroup(this: MemoryRicherBusinessRepository, id: string, input: CustomerGroupInput & { status: CustomerGroup['status'] }, actor: RicherActor) {
    const current = this.customerGroups.get(id)
    if (!current) throw new HttpError(404, '客户集团不存在')
    const name = cleanText(input.name, '客户集团名称')
    if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户集团状态无效')
    if ([...this.customerGroups.values()].some((row) => row.id !== id && row.name === name)) throw new HttpError(409, '客户集团名称已存在')
    if (input.status === 'inactive' && ([...this.parties.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.businessPortfolios.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.deals.values()].some((row) => row.customerGroupId === id && row.status === 'active'))) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
    const group = { ...current, name, status: input.status, updatedAt: new Date().toISOString() }
    this.customerGroups.set(id, group)
    for (const [partyId, party] of this.parties) if (party.customerGroupId === id) this.parties.set(partyId, { ...party, customerGroupName: name, updatedAt: group.updatedAt })
    for (const [portfolioId, portfolio] of this.businessPortfolios) if (portfolio.customerGroupId === id) this.businessPortfolios.set(portfolioId, { ...portfolio, customerGroupName: name, updatedAt: group.updatedAt })
    for (const [dealId, deal] of this.deals) if (deal.customerGroupId === id) this.deals.set(dealId, { ...deal, customerGroupName: name, updatedAt: group.updatedAt })
    this.auditEvent('customer_group.updated', 'customer_group', id, actor)
    return group
  }

export async function repo_updateCustomerGroupBusinessSettings(this: MemoryRicherBusinessRepository, id: string, input: CustomerGroupBusinessSettingsInput, actor: RicherActor) {
    const current = this.customerGroups.get(id)
    if (!current) throw new HttpError(404, '客户集团不存在')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '客户集团状态无效')
    if (status === 'inactive' && ([...this.parties.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.businessPortfolios.values()].some((row) => row.customerGroupId === id && row.status === 'active') || [...this.deals.values()].some((row) => row.customerGroupId === id && row.status === 'active'))) throw new HttpError(409, '客户集团仍有关联的启用往来单位、启用业务组或进行中业务，不能停用')
    const group = { ...current, status, updatedAt: new Date().toISOString() }
    this.customerGroups.set(id, group)
    this.auditEvent('customer_group.updated', 'customer_group', id, actor)
    return group
  }

export async function repo_deleteCustomerGroup(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.customerGroups.has(id)) throw new HttpError(404, '客户集团不存在')
    if ([...this.parties.values()].some((party) => party.customerGroupId === id) || [...this.businessPortfolios.values()].some((portfolio) => portfolio.customerGroupId === id) || [...this.deals.values()].some((deal) => deal.customerGroupId === id)) throw new HttpError(409, '客户集团已有往来单位、业务组或业务引用，不能删除')
    this.customerGroups.delete(id)
    this.auditEvent('customer_group.deleted', 'customer_group', id, actor)
  }

export async function repo_listBusinessPortfolios(this: MemoryRicherBusinessRepository, actor: RicherActor) {
    return [...this.businessPortfolios.values()].filter((portfolio) => {
      if (isGlobalReader(actor)) return true
      const portfolioDeals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === portfolio.id)
      return portfolioDeals.some((deal) => this.visibleDeal(deal, actor)) || (portfolio.createdByAuthUserId === actor.authUserId && portfolioDeals.length === 0)
    }).map((portfolio) => {
      const visibleDeals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === portfolio.id && this.visibleDeal(deal, actor))
      return { ...portfolio, dealCount: visibleDeals.length, activeDealCount: visibleDeals.filter((deal) => deal.status === 'active').length }
    }).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }

export async function repo_createBusinessPortfolio(this: MemoryRicherBusinessRepository, input: BusinessPortfolioInput, actor: RicherActor) {
    const customerGroupId = cleanText(input.customerGroupId, '客户集团', 120)
    const customerGroup = this.customerGroups.get(customerGroupId)
    if (!customerGroup || customerGroup.status !== 'active') throw new HttpError(400, '请选择启用的客户集团')
    const name = cleanText(input.name, '业务组名称')
    if ([...this.businessPortfolios.values()].some((row) => row.customerGroupId === customerGroupId && row.name === name)) throw new HttpError(409, '该客户集团下业务组名称已存在')
    const now = new Date().toISOString()
    const portfolio: BusinessPortfolio = { id: randomUUID(), customerGroupId, customerGroupName: customerGroup.name, name, status: 'active', createdByAuthUserId: actor.authUserId, dealCount: 0, activeDealCount: 0, createdAt: now, updatedAt: now }
    this.businessPortfolios.set(portfolio.id, portfolio)
    this.auditEvent('business_portfolio.created', 'business_portfolio', portfolio.id, actor)
    return portfolio
  }

export async function repo_updateBusinessPortfolio(this: MemoryRicherBusinessRepository, id: string, input: UpdateBusinessPortfolioInput, actor: RicherActor) {
    const current = this.businessPortfolios.get(id)
    if (!current) throw new HttpError(404, '业务组不存在')
    const name = cleanText(input.name, '业务组名称')
    if (!['active', 'archived'].includes(input.status)) throw new HttpError(400, '业务组状态无效')
    if (input.status === 'active' && this.customerGroups.get(current.customerGroupId)?.status !== 'active') throw new HttpError(409, '停用客户集团下的业务组不能启用')
    if ([...this.businessPortfolios.values()].some((row) => row.id !== id && row.customerGroupId === current.customerGroupId && row.name === name)) throw new HttpError(409, '该客户集团下业务组名称已存在')
    const portfolio = { ...current, name, status: input.status, updatedAt: new Date().toISOString() }
    this.businessPortfolios.set(id, portfolio)
    for (const [dealId, deal] of this.deals) if (deal.businessPortfolioId === id) this.deals.set(dealId, { ...deal, businessPortfolioName: name })
    this.auditEvent('business_portfolio.updated', 'business_portfolio', id, actor)
    const deals = [...this.deals.values()].filter((deal) => deal.businessPortfolioId === id)
    return { ...portfolio, dealCount: deals.length, activeDealCount: deals.filter((deal) => deal.status === 'active').length }
  }

export async function repo_deleteBusinessPortfolio(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.businessPortfolios.has(id)) throw new HttpError(404, '业务组不存在')
    if ([...this.deals.values()].some((deal) => deal.businessPortfolioId === id)) throw new HttpError(409, '业务组已有业务引用，不能删除')
    this.businessPortfolios.delete(id)
    this.auditEvent('business_portfolio.deleted', 'business_portfolio', id, actor)
  }

export async function repo_listCategories(this: MemoryRicherBusinessRepository) { return [...this.categories.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }

export async function repo_createCategory(this: MemoryRicherBusinessRepository, value: string, actor: RicherActor) {
    const name = cleanText(value, '品类名称', 120)
    if ([...this.categories.values()].some((row) => row.name === name)) throw new HttpError(409, '品类已存在')
    const category = { id: randomUUID(), name, status: 'active' as const }
    this.categories.set(category.id, category); this.auditEvent('category.created', 'category', category.id, actor)
    return category
  }

export async function repo_updateCategory(this: MemoryRicherBusinessRepository, id: string, value: string, status: Category['status'], actor: RicherActor) {
    const current = this.categories.get(id)
    if (!current) throw new HttpError(404, '品类不存在')
    const name = cleanText(value, '品类名称', 120)
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '品类状态无效')
    if ([...this.categories.values()].some((row) => row.id !== id && row.name === name)) throw new HttpError(409, '品类已存在')
    if (status === 'inactive' && ([...this.deals.values()].some((deal) => deal.category === current.name && deal.status === 'active') || [...this.products.values()].some((product) => product.categoryId === id && product.status === 'active'))) throw new HttpError(409, '品类仍被进行中业务或启用产品使用，不能停用')
    for (const [dealId, deal] of this.deals) if (deal.category === current.name) this.deals.set(dealId, { ...deal, category: name, updatedAt: new Date().toISOString() })
    const category = { ...current, name, status }
    this.categories.set(id, category); this.auditEvent('category.updated', 'category', id, actor)
    return category
  }

export async function repo_deleteCategory(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    const category = this.categories.get(id)
    if (!category) throw new HttpError(404, '品类不存在')
    if ([...this.products.values()].some((product) => product.categoryId === id) || [...this.deals.values()].some((deal) => deal.category === category.name)) throw new HttpError(409, '品类已有产品或业务引用，不能删除')
    this.categories.delete(id)
    this.auditEvent('category.deleted', 'category', id, actor)
  }

export async function repo_listOwnEntities(this: MemoryRicherBusinessRepository) { return [...this.ownEntities.values()].sort((a, b) => a.name.localeCompare(b.name, 'zh-CN')) }

export async function repo_createOwnEntity(this: MemoryRicherBusinessRepository, input: OwnEntityInput, actor: RicherActor) {
    const entity = this.buildOwnEntity(randomUUID(), input)
    if ([...this.ownEntities.values()].some((row) => row.name === entity.name || (entity.taxId && row.taxId === entity.taxId))) throw new HttpError(409, '自有主体名称或税号已存在')
    this.ownEntities.set(entity.id, entity); this.auditEvent('own_entity.created', 'own_entity', entity.id, actor)
    return entity
  }

export async function repo_updateOwnEntity(this: MemoryRicherBusinessRepository, id: string, input: OwnEntityInput & { status: OwnEntity['status'] }, actor: RicherActor) {
    const current = this.ownEntities.get(id)
    if (!current) throw new HttpError(404, '自有主体不存在')
    const entity = this.buildOwnEntity(id, input, current.createdAt)
    if ([...this.ownEntities.values()].some((row) => row.id !== id && (row.name === entity.name || (entity.taxId && row.taxId === entity.taxId)))) throw new HttpError(409, '自有主体名称或税号已存在')
    if (entity.status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.ownEntityId === id && contract.status === 'effective')) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
    this.ownEntities.set(id, entity); this.auditEvent('own_entity.updated', 'own_entity', id, actor)
    return entity
  }

export async function repo_updateOwnEntityBusinessSettings(this: MemoryRicherBusinessRepository, id: string, input: OwnEntityBusinessSettingsInput, actor: RicherActor) {
    const current = this.ownEntities.get(id)
    if (!current) throw new HttpError(404, '自有主体不存在')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
    if (status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.ownEntityId === id && contract.status === 'effective')) throw new HttpError(409, '自有主体仍被生效合同作为抬头使用，不能停用')
    const entity = { ...current, status, updatedAt: new Date().toISOString() }
    this.ownEntities.set(id, entity)
    this.auditEvent('own_entity.updated', 'own_entity', id, actor)
    return entity
  }

export async function repo_deleteOwnEntity(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.ownEntities.has(id)) throw new HttpError(404, '自有主体不存在')
    if ([...this.legalContracts.values()].some((contract) => contract.ownEntityId === id || contract.revisions.some((revision) => revision.ownEntityId === id))) throw new HttpError(409, '自有主体已有合同引用，不能删除')
    this.ownEntities.delete(id)
    this.auditEvent('own_entity.deleted', 'own_entity', id, actor)
  }

export function repo_buildOwnEntity(this: MemoryRicherBusinessRepository, id: string, input: OwnEntityInput, createdAt = new Date().toISOString()): OwnEntity {
    const status = input.status ?? 'active'
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '自有主体状态无效')
    return { id, name: cleanText(input.name, '主体名称'), shortName: input.shortName?.trim() || null, taxId: input.taxId?.trim() || null, status, createdAt, updatedAt: new Date().toISOString() }
  }

export async function repo_listProducts(this: MemoryRicherBusinessRepository) { return [...this.products.values()].sort((a, b) => a.code.localeCompare(b.code, 'zh-CN')) }

export async function repo_createProduct(this: MemoryRicherBusinessRepository, input: CreateProductInput, actor: RicherActor) {
    const product = this.buildProduct(randomUUID(), nextProductCode([...this.products.values()].map((row) => row.code)), input)
    this.products.set(product.id, product); this.auditEvent('product.created', 'product', product.id, actor)
    return product
  }

export async function repo_updateProduct(this: MemoryRicherBusinessRepository, id: string, input: UpdateProductInput, actor: RicherActor) {
    const current = this.products.get(id)
    if (!current) throw new HttpError(404, '产品不存在')
    const product = this.buildProduct(id, current.code, input, current.createdAt)
    this.products.set(id, product)
    for (const [dealId, deal] of this.deals) if (deal.productId === id) this.deals.set(dealId, { ...deal, productName: product.name, updatedAt: new Date().toISOString() })
    this.auditEvent('product.updated', 'product', id, actor)
    return product
  }

export async function repo_updateProductBusinessSettings(this: MemoryRicherBusinessRepository, id: string, input: ProductBusinessSettingsInput, actor: RicherActor) {
    const current = this.products.get(id)
    if (!current) throw new HttpError(404, '产品不存在')
    const categoryId = input.categoryId ?? current.categoryId
    const category = this.categories.get(categoryId)
    if (!category || category.status !== 'active') throw new HttpError(400, '请选择有效品类')
    const status = input.status ?? current.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
    const product = { ...current, categoryId, status, updatedAt: new Date().toISOString() }
    this.products.set(id, product)
    this.auditEvent('product.updated', 'product', id, actor)
    return product
  }

export async function repo_deleteProduct(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.products.has(id)) throw new HttpError(404, '产品不存在')
    if ([...this.deals.values()].some((deal) => deal.productId === id) || [...this.legalContracts.values()].some((contract) => contract.productIds.includes(id) || contract.revisions.some((revision) => revision.productIds.includes(id)))) throw new HttpError(409, '产品已有业务或合同引用，不能删除')
    this.products.delete(id)
    this.auditEvent('product.deleted', 'product', id, actor)
  }

export function repo_buildProduct(this: MemoryRicherBusinessRepository, id: string, code: string, input: CreateProductInput & { status?: Product['status'] }, createdAt = new Date().toISOString()): Product {
    const category = this.categories.get(input.categoryId)
    if (!category || category.status !== 'active') throw new HttpError(400, '请选择有效品类')
    const status = input.status ?? 'active'
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '产品状态无效')
    return { id, code, name: cleanText(input.name, '品名'), categoryId: category.id, specification: input.specification?.trim() || null, status, createdAt, updatedAt: new Date().toISOString() }
  }

export async function repo_createParty(this: MemoryRicherBusinessRepository, input: CreatePartyInput, actor: RicherActor) {
    const name = cleanText(input.name, '往来单位名称')
    if (!Array.isArray(input.roles) || input.roles.length === 0 || input.roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    if ([...this.parties.values()].some((party) => party.name === name || (input.taxId && party.taxId === input.taxId.trim()))) throw new HttpError(409, '往来单位名称或税号已存在')
    let customerGroup = input.customerGroupId ? this.customerGroups.get(input.customerGroupId) : undefined
    if (input.roles.includes('customer') && !input.customerGroupId) {
      customerGroup = [...this.customerGroups.values()].find((row) => row.name === name)
      if (!customerGroup) {
        const now = new Date().toISOString()
        customerGroup = { id: randomUUID(), name, status: 'active', createdAt: now, updatedAt: now }
        this.customerGroups.set(customerGroup.id, customerGroup)
      }
    }
    if (input.roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!input.roles.includes('customer') && input.customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    const now = new Date().toISOString()
    const party: Party = {
      id: randomUUID(), name, taxId: input.taxId?.trim() || null, customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles: [...new Set(input.roles)],
      contactName: input.contactName?.trim() || null, contactPhone: input.contactPhone?.trim() || null,
      status: 'active', createdAt: now, updatedAt: now,
    }
    this.parties.set(party.id, party)
    this.auditEvent('party.created', 'party', party.id, actor)
    return party
  }

export async function repo_updateParty(this: MemoryRicherBusinessRepository, id: string, input: UpdatePartyInput, actor: RicherActor) {
    const party = this.parties.get(id)
    if (!party) throw new HttpError(404, '往来单位不存在')
    const name = cleanText(input.name, '往来单位名称')
    const roles = [...new Set(input.roles)]
    if (!roles.length || roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    if (input.status !== 'active' && input.status !== 'inactive') throw new HttpError(400, '往来单位状态无效')
    if ([...this.parties.values()].some((row) => row.id !== id && (row.name === name || (input.taxId?.trim() && row.taxId === input.taxId.trim())))) throw new HttpError(409, '往来单位名称或税号已存在')
    const customerGroup = input.customerGroupId ? this.customerGroups.get(input.customerGroupId) : undefined
    if (roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!roles.includes('customer') && input.customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    if (party.customerGroupId && party.customerGroupId !== customerGroup?.id && [...this.legalContracts.values()].some((contract) => contract.direction === 'sale' && contract.partyId === id)) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
    const referencedRoles = new Set<PartyRole>()
    for (const deal of this.deals.values()) for (const terms of deal.terms) {
      if (terms.purchasePartyId === id) referencedRoles.add('supplier')
      if (terms.salePartyId === id) referencedRoles.add('customer')
    }
    if ([...this.deals.values()].some(deal => deal.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.customerTitles.values()].some((title) => title.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.freight.values()].some((row) => row.carrierPartyId === id)) referencedRoles.add('carrier')
    if ([...referencedRoles].some((role) => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
    if (input.status === 'inactive' && ([...this.deals.values()].some((deal) => deal.status === 'active' && (deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))) || [...this.legalContracts.values()].some((contract) => contract.partyId === id && contract.status === 'effective'))) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
    Object.assign(party, { name, taxId: input.taxId?.trim() || null, customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles, contactName: input.contactName?.trim() || null, contactPhone: input.contactPhone?.trim() || null, status: input.status, updatedAt: new Date().toISOString() })
    this.auditEvent('party.updated', 'party', party.id, actor)
    return party
  }

export async function repo_updatePartyBusinessSettings(this: MemoryRicherBusinessRepository, id: string, input: PartyBusinessSettingsInput, actor: RicherActor) {
    const party = this.parties.get(id)
    if (!party) throw new HttpError(404, '往来单位不存在')
    const roles = input.roles ?? party.roles
    if (!roles.length || roles.some((role) => !['customer', 'supplier', 'carrier'].includes(role))) throw new HttpError(400, '至少选择一个有效往来单位角色')
    const customerGroupId = input.customerGroupId === undefined ? party.customerGroupId : input.customerGroupId
    const customerGroup = customerGroupId ? this.customerGroups.get(customerGroupId) : undefined
    if (roles.includes('customer') && (!customerGroup || customerGroup.status !== 'active')) throw new HttpError(400, '客户往来单位必须归属启用的客户集团')
    if (!roles.includes('customer') && customerGroupId) throw new HttpError(400, '只有客户往来单位可以归属客户集团')
    if (party.customerGroupId && party.customerGroupId !== customerGroup?.id && [...this.legalContracts.values()].some((contract) => contract.direction === 'sale' && contract.partyId === id)) throw new HttpError(409, '该往来单位已有销售合同，不能更换客户集团')
    const referencedRoles = new Set<PartyRole>()
    for (const deal of this.deals.values()) for (const terms of deal.terms) {
      if (terms.purchasePartyId === id) referencedRoles.add('supplier')
      if (terms.salePartyId === id) referencedRoles.add('customer')
    }
    if ([...this.deals.values()].some(deal => deal.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.customerTitles.values()].some((title) => title.customerPartyId === id)) referencedRoles.add('customer')
    if ([...this.freight.values()].some((row) => row.carrierPartyId === id)) referencedRoles.add('carrier')
    if ([...referencedRoles].some((role) => !roles.includes(role))) throw new HttpError(409, '已被业务引用的单位角色不能移除')
    const status = input.status ?? party.status
    if (!['active', 'inactive'].includes(status)) throw new HttpError(400, '往来单位状态无效')
    if (status === 'inactive' && ([...this.deals.values()].some((deal) => deal.status === 'active' && (deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))) || [...this.legalContracts.values()].some((contract) => contract.partyId === id && contract.status === 'effective'))) throw new HttpError(409, '存在进行中业务或生效合同，不能停用该单位')
    Object.assign(party, { customerGroupId: customerGroup?.id ?? null, customerGroupName: customerGroup?.name ?? null, roles: [...new Set(roles)], contactName: input.contactName === undefined ? party.contactName : input.contactName, contactPhone: input.contactPhone === undefined ? party.contactPhone : input.contactPhone, status, updatedAt: new Date().toISOString() })
    this.auditEvent('party.updated', 'party', party.id, actor)
    return party
  }

export async function repo_deleteParty(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.parties.has(id)) throw new HttpError(404, '往来单位不存在')
    const referenced = [...this.deals.values()].some((deal) => deal.customerPartyId === id || deal.terms.some((terms) => terms.purchasePartyId === id || terms.salePartyId === id))
      || [...this.legalContracts.values()].some((contract) => contract.partyId === id || contract.revisions.some((revision) => revision.partyId === id))
      || [...this.customerTitles.values()].some((title) => title.customerPartyId === id)
      || [...this.freight.values()].some((row) => row.carrierPartyId === id)
      || [...this.settlements.values()].some((period) => period.partyId === id)
      || [...this.documents.values()].some((document) => document.linkedType === 'party' && document.linkedId === id)
    if (referenced) throw new HttpError(409, '往来单位已有业务、合同、对账或文件引用，不能删除')
    this.parties.delete(id)
    this.auditEvent('party.deleted', 'party', id, actor)
  }

export async function repo_listCustomerTitles(this: MemoryRicherBusinessRepository, _actor: RicherActor, customerPartyId?: string) {
    return [...this.customerTitles.values()].filter((title) => !customerPartyId || title.customerPartyId === customerPartyId).sort((left, right) => left.name.localeCompare(right.name, 'zh-CN'))
  }

export async function repo_createCustomerTitle(this: MemoryRicherBusinessRepository, input: CustomerTitleInput, actor: RicherActor) {
    const customer = this.requiredPartyRole(cleanText(input.customerPartyId, '客户', 120), 'customer')
    const name = cleanText(input.name, '客户抬头')
    const taxId = input.taxId?.trim() || null
    if ([...this.customerTitles.values()].some((title) => (title.customerPartyId === customer.id && title.name === name) || (taxId && title.taxId === taxId))) throw new HttpError(409, '该客户抬头或税号已存在')
    const now = new Date().toISOString()
    const title: CustomerTitle = { id: randomUUID(), customerPartyId: customer.id, name, taxId, status: 'active', createdAt: now, updatedAt: now }
    this.customerTitles.set(title.id, title)
    this.auditEvent('customer_title.created', 'customer_title', title.id, actor)
    return title
  }

export async function repo_updateCustomerTitle(this: MemoryRicherBusinessRepository, id: string, input: CustomerTitleInput & { status: CustomerTitle['status'] }, actor: RicherActor) {
    const current = this.customerTitles.get(id)
    if (!current) throw new HttpError(404, '客户抬头不存在')
    if (input.customerPartyId !== current.customerPartyId) throw new HttpError(409, '客户抬头创建后不能改归属客户')
    this.requiredPartyRole(current.customerPartyId, 'customer')
    if (!['active', 'inactive'].includes(input.status)) throw new HttpError(400, '客户抬头状态无效')
    if (input.status === 'inactive' && [...this.legalContracts.values()].some((contract) => contract.customerTitleId === id && contract.status === 'effective')) throw new HttpError(409, '客户抬头仍被生效合同使用，不能停用')
    const name = cleanText(input.name, '客户抬头')
    const taxId = input.taxId?.trim() || null
    if ((name !== current.name || taxId !== current.taxId) && [...this.legalContracts.values()].some((contract) => contract.customerTitleId === id)) throw new HttpError(409, '客户抬头已有合同引用，不能修改名称或税号；请新增抬头')
    if ([...this.customerTitles.values()].some((title) => title.id !== id && ((title.customerPartyId === current.customerPartyId && title.name === name) || (taxId && title.taxId === taxId)))) throw new HttpError(409, '该客户抬头或税号已存在')
    const title = { ...current, name, taxId, status: input.status, updatedAt: new Date().toISOString() }
    this.customerTitles.set(id, title)
    this.auditEvent('customer_title.updated', 'customer_title', id, actor)
    return title
  }

export async function repo_deleteCustomerTitle(this: MemoryRicherBusinessRepository, id: string, actor: RicherActor) {
    if (!this.customerTitles.has(id)) throw new HttpError(404, '客户抬头不存在')
    if ([...this.legalContracts.values()].some((contract) => contract.customerTitleId === id || contract.revisions.some((revision) => revision.customerTitleId === id))) throw new HttpError(409, '客户抬头已有合同引用，不能删除')
    this.customerTitles.delete(id)
    this.auditEvent('customer_title.deleted', 'customer_title', id, actor)
  }

