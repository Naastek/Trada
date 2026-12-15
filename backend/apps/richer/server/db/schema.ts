import { sql } from 'drizzle-orm'
import { boolean, check, date, foreignKey, index, integer, jsonb, numeric, pgTable, primaryKey, smallint, text, timestamp, uniqueIndex } from 'drizzle-orm/pg-core'

const timestamps = {
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}

export const richerProfiles = pgTable('richer_profiles', {
  id: text('id').primaryKey(), authUserId: text('auth_user_id').notNull().unique(), displayName: text('display_name').notNull(),
  role: text('role').notNull(), status: text('status').notNull().default('active'), permissionOverrides: jsonb('permission_overrides').notNull().default({ allow: [], deny: [] }), ...timestamps,
}, (table) => [check('chk_richer_profiles_role', sql`${table.role} in ('admin', 'finance', 'sales')`), check('chk_richer_profiles_status', sql`${table.status} in ('active', 'inactive')`)])

export const customerGroups = pgTable('customer_groups', {
  id: text('id').primaryKey(), name: text('name').notNull(), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [uniqueIndex('uq_customer_groups_name').on(table.name), check('chk_customer_groups_status', sql`${table.status} in ('active', 'inactive')`)])

export const businessPortfolios = pgTable('business_portfolios', {
  id: text('id').primaryKey(), customerGroupId: text('customer_group_id').notNull().references(() => customerGroups.id), name: text('name').notNull(), status: text('status').notNull().default('active'), createdByAuthUserId: text('created_by_auth_user_id').notNull(), ...timestamps,
}, (table) => [
  uniqueIndex('uq_business_portfolios_group_name').on(table.customerGroupId, table.name),
  uniqueIndex('uq_business_portfolios_group_id').on(table.customerGroupId, table.id),
  index('idx_business_portfolios_customer_group').on(table.customerGroupId),
  check('chk_business_portfolios_status', sql`${table.status} in ('active', 'archived')`),
])

export const parties = pgTable('parties', {
  id: text('id').primaryKey(), name: text('name').notNull(), taxId: text('tax_id'), customerGroupId: text('customer_group_id').references(() => customerGroups.id), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [uniqueIndex('uq_parties_name').on(table.name), uniqueIndex('uq_parties_tax_id').on(table.taxId).where(sql`${table.taxId} is not null`), index('idx_parties_customer_group').on(table.customerGroupId), check('chk_parties_status', sql`${table.status} in ('active', 'inactive')`)])

export const partyRoles = pgTable('party_roles', {
  id: text('id').primaryKey(), partyId: text('party_id').notNull().references(() => parties.id), role: text('role').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_party_roles_party_role').on(table.partyId, table.role), index('idx_party_roles_party_id').on(table.partyId), check('chk_party_roles_role', sql`${table.role} in ('customer', 'supplier', 'carrier')`)])

export const partyContacts = pgTable('party_contacts', {
  id: text('id').primaryKey(), partyId: text('party_id').notNull().references(() => parties.id), name: text('name').notNull().default(''), phone: text('phone').notNull().default(''), isPrimary: integer('is_primary').notNull().default(1), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_party_contacts_party_id').on(table.partyId)])

export const customerTitles = pgTable('customer_titles', {
  id: text('id').primaryKey(), customerPartyId: text('customer_party_id').notNull().references(() => parties.id), name: text('name').notNull(), taxId: text('tax_id'), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [uniqueIndex('uq_customer_titles_id_customer').on(table.id, table.customerPartyId), uniqueIndex('uq_customer_titles_customer_name').on(table.customerPartyId, table.name), uniqueIndex('uq_customer_titles_tax_id').on(table.taxId).where(sql`${table.taxId} is not null`), index('idx_customer_titles_customer').on(table.customerPartyId), check('chk_customer_titles_status', sql`${table.status} in ('active', 'inactive')`)])

export const categories = pgTable('categories', {
  id: text('id').primaryKey(), name: text('name').notNull().unique(), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [check('chk_categories_status', sql`${table.status} in ('active', 'inactive')`)])

export const ownEntities = pgTable('own_entities', {
  id: text('id').primaryKey(), name: text('name').notNull(), shortName: text('short_name'), taxId: text('tax_id'), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [uniqueIndex('uq_own_entities_name').on(table.name), uniqueIndex('uq_own_entities_tax_id').on(table.taxId).where(sql`${table.taxId} is not null`), check('chk_own_entities_status', sql`${table.status} in ('active', 'inactive')`)])

export const products = pgTable('products', {
  id: text('id').primaryKey(), code: text('code').notNull(), name: text('name').notNull(), categoryId: text('category_id').notNull().references(() => categories.id), specification: text('specification'), unit: text('unit').notNull().default(''), status: text('status').notNull().default('active'), ...timestamps,
}, (table) => [uniqueIndex('uq_products_code').on(table.code), index('idx_products_category').on(table.categoryId), index('idx_products_status').on(table.status), check('chk_products_status', sql`${table.status} in ('active', 'inactive')`)])

export const tradeDeals = pgTable('trade_deals', {
  id: text('id').primaryKey(), code: text('code').notNull().unique(), name: text('name'), tradeType: text('trade_type'), categoryId: text('category_id').references(() => categories.id), productId: text('product_id').references(() => products.id), customerGroupId: text('customer_group_id').references(() => customerGroups.id), businessPortfolioId: text('business_portfolio_id'), customerPartyId: text('customer_party_id').references(() => parties.id), ownerAuthUserId: text('owner_auth_user_id').notNull(),
  committedQuantity: numeric('committed_quantity', { precision: 18, scale: 3 }), executionStartDate: date('execution_start_date'), executionEndDate: date('execution_end_date'),
  currency: text('currency'), status: text('status').notNull().default('active'), currentTermsVersion: integer('current_terms_version').notNull().default(0), ...timestamps,
}, (table) => [index('idx_trade_deals_owner').on(table.ownerAuthUserId), index('idx_trade_deals_trade_type').on(table.tradeType), index('idx_trade_deals_category').on(table.categoryId), index('idx_trade_deals_product').on(table.productId), index('idx_trade_deals_customer_group').on(table.customerGroupId), index('idx_trade_deals_business_portfolio').on(table.businessPortfolioId), index('idx_trade_deals_customer').on(table.customerPartyId), foreignKey({ name: 'fk_trade_deals_business_portfolio_group', columns: [table.customerGroupId, table.businessPortfolioId], foreignColumns: [businessPortfolios.customerGroupId, businessPortfolios.id] }), check('chk_trade_deals_portfolio_requires_group', sql`${table.businessPortfolioId} is null or ${table.customerGroupId} is not null`), check('chk_trade_deals_quantity', sql`${table.committedQuantity} is null or ${table.committedQuantity} > 0`), check('chk_trade_deals_dates', sql`${table.executionStartDate} is null or ${table.executionEndDate} is null or ${table.executionEndDate} >= ${table.executionStartDate}`), check('chk_trade_deals_currency', sql`${table.currency} is null or ${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`), check('chk_trade_deals_status', sql`${table.status} in ('draft', 'active', 'closed')`)])

export const dealTermsVersions = pgTable('deal_terms_versions', {
  id: text('id').primaryKey(), dealId: text('deal_id').notNull().references(() => tradeDeals.id), version: integer('version').notNull(), taxBasis: text('tax_basis').notNull(), createdByAuthUserId: text('created_by_auth_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_deal_terms_deal_version').on(table.dealId, table.version), index('idx_deal_terms_deal').on(table.dealId), check('chk_deal_terms_tax_basis', sql`${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`)])

export const dealLegTerms = pgTable('deal_leg_terms', {
  id: text('id').primaryKey(), termsVersionId: text('terms_version_id').notNull().references(() => dealTermsVersions.id), direction: text('direction').notNull(), partyId: text('party_id').notNull().references(() => parties.id),
  unitPrice: numeric('unit_price', { precision: 18, scale: 6 }).notNull(), taxRate: numeric('tax_rate', { precision: 5, scale: 2 }), priceBasis: text('price_basis').notNull(), paymentDays: integer('payment_days').notNull().default(0),
}, (table) => [uniqueIndex('uq_deal_leg_terms_direction').on(table.termsVersionId, table.direction), index('idx_deal_leg_terms_terms').on(table.termsVersionId), index('idx_deal_leg_terms_party').on(table.partyId), check('chk_deal_leg_direction', sql`${table.direction} in ('purchase', 'sale')`), check('chk_deal_leg_price', sql`${table.unitPrice} >= 0`), check('chk_deal_leg_tax_rate', sql`${table.taxRate} is null or ${table.taxRate} between 0 and 100`), check('chk_deal_leg_price_basis', sql`${table.priceBasis} in ('delivered', 'ex_works')`), check('chk_deal_leg_payment_days', sql`${table.paymentDays} between 0 and 3650`)])

export const legalContracts = pgTable('legal_contracts', {
  id: text('id').primaryKey(), dealId: text('deal_id').references(() => tradeDeals.id), direction: text('direction').notNull(), folioContractKind: text('folio_contract_kind'), ownEntityId: text('own_entity_id').references(() => ownEntities.id), partyId: text('party_id').references(() => parties.id), customerTitleId: text('customer_title_id').references(() => customerTitles.id), contractNumber: text('contract_number').notNull(),
  title: text('title'),
  documentNature: text('document_nature'),
  contractStructure: text('contract_structure').notNull().default('complete'),
  parentContractId: text('parent_contract_id'),
  addendumMode: text('addendum_mode'),
  effectiveBoundaryDate: date('effective_boundary_date'),
  settlementCycle: text('settlement_cycle'),
  reconciliationDay: smallint('reconciliation_day'),
  reconciliationDaySecondary: smallint('reconciliation_day_secondary'),
  paymentAnchor: text('payment_anchor'),
  currency: text('currency'), quantity: numeric('quantity', { precision: 18, scale: 3 }), quantityUnit: text('quantity_unit'), pricingMode: text('pricing_mode').notNull().default('unit_price'), unitPrice: numeric('unit_price', { precision: 18, scale: 6 }), totalAmount: numeric('total_amount', { precision: 18, scale: 2 }), taxBasis: text('tax_basis'), taxRate: numeric('tax_rate', { precision: 5, scale: 2 }), priceBasis: text('price_basis'), tradeTerm: text('trade_term'), paymentDays: integer('payment_days'), executionStartDate: date('execution_start_date'), executionEndDate: date('execution_end_date'),
  signedDate: date('signed_date'), effectiveDate: date('effective_date'), expiryDate: date('expiry_date'), status: text('status').notNull().default('draft'), currentRevision: integer('current_revision').notNull().default(1), ownerAuthUserId: text('owner_auth_user_id').notNull().default('system'), folioContractId: text('folio_contract_id'), folioCode: text('folio_code'), quotaDeductionBasis: text('quota_deduction_basis').notNull().default('auto_direction'), ...timestamps,
}, (table) => [uniqueIndex('uq_legal_contracts_folio_contract_id').on(table.folioContractId).where(sql`${table.folioContractId} is not null`), uniqueIndex('uq_legal_contracts_deal_id_id').on(table.dealId, table.id), index('idx_legal_contracts_deal').on(table.dealId), index('idx_legal_contracts_entity').on(table.ownEntityId), index('idx_legal_contracts_party').on(table.partyId), index('idx_legal_contracts_customer_title').on(table.customerTitleId), index('idx_legal_contracts_status').on(table.status), index('idx_legal_contracts_folio_contract').on(table.folioContractId), foreignKey({ name: 'fk_legal_contracts_customer_title_party', columns: [table.customerTitleId, table.partyId], foreignColumns: [customerTitles.id, customerTitles.customerPartyId] }), check('chk_legal_contracts_direction', sql`${table.direction} in ('purchase', 'sale', 'other')`), check('chk_legal_contracts_folio_contract_kind', sql`${table.folioContractKind} is null or ${table.folioContractKind} in ('purchase', 'sale', 'transport', 'tripartite', 'other')`), check('chk_legal_contracts_structure', sql`${table.contractStructure} in ('complete', 'framework')`), check('chk_legal_contracts_document_nature', sql`${table.documentNature} is null or ${table.documentNature} in ('formal', 'framework', 'addendum', 'quotation', 'other')`), check('chk_legal_contracts_status', sql`${table.status} in ('draft', 'effective', 'terminated', 'expired', 'archived')`), check('chk_legal_contracts_customer_title_direction', sql`(${table.direction} <> 'sale' and ${table.customerTitleId} is null) or ${table.direction} = 'sale'`), check('chk_legal_contracts_dates', sql`${table.expiryDate} is null or ${table.effectiveDate} is null or ${table.expiryDate} >= ${table.effectiveDate}`), check('chk_legal_contracts_execution_dates', sql`${table.executionStartDate} is null or ${table.executionEndDate} is null or ${table.executionEndDate} >= ${table.executionStartDate}`), check('chk_legal_contracts_quantity', sql`${table.quantity} is null or ${table.quantity} > 0`), check('chk_legal_contracts_pricing_mode', sql`${table.pricingMode} in ('unit_price', 'total_amount')`), check('chk_legal_contracts_total_amount', sql`${table.totalAmount} is null or ${table.totalAmount} >= 0`), check('chk_legal_contracts_currency', sql`${table.currency} is null or ${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`), check('chk_legal_contracts_tax_basis', sql`${table.taxBasis} is null or ${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`), check('chk_legal_contracts_tax_rate', sql`${table.taxRate} is null or ${table.taxRate} between 0 and 100`), check('chk_legal_contracts_price_basis', sql`${table.priceBasis} is null or ${table.priceBasis} in ('delivered', 'ex_works')`), check('chk_legal_contracts_trade_term', sql`${table.tradeTerm} is null or ${table.tradeTerm} in ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP')`), check('chk_legal_contracts_payment_days', sql`${table.paymentDays} is null or ${table.paymentDays} between 0 and 3650`), check('chk_legal_contracts_quota_deduction_basis', sql`${table.quotaDeductionBasis} in ('auto_direction', 'outbound', 'received')`)])

export const contractLines = pgTable('contract_lines', {
  id: text('id').primaryKey(),
  contractId: text('contract_id').notNull().references(() => legalContracts.id, { onDelete: 'cascade' }),
  productId: text('product_id').notNull().references(() => products.id),
  folioContractProductId: text('folio_contract_product_id'),
  tierIndex: integer('tier_index').notNull().default(0),
  tierLabel: text('tier_label'),
  ratioPercent: numeric('ratio_percent', { precision: 7, scale: 4 }),
  quantity: numeric('quantity', { precision: 18, scale: 3 }),
  quantityUnit: text('quantity_unit'),
  unitWeightKg: numeric('unit_weight_kg', { precision: 18, scale: 4 }),
  pricingMode: text('pricing_mode').notNull().default('unit_price'),
  unitPrice: numeric('unit_price', { precision: 18, scale: 6 }),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }),
  taxRate: numeric('tax_rate', { precision: 5, scale: 2 }),
  taxBasis: text('tax_basis'),
  tradeTerm: text('trade_term'),
  priceBasis: text('price_basis'),
  paymentDays: integer('payment_days'),
  validFrom: date('valid_from'),
  validTo: date('valid_to'),
  sourceFileId: text('source_file_id'),
  changeReason: text('change_reason').notNull().default(''),
  sortOrder: integer('sort_order').notNull().default(0),
  ...timestamps,
}, (table) => [
  index('idx_contract_lines_contract').on(table.contractId, table.sortOrder),
  index('idx_contract_lines_product').on(table.productId),
  check('chk_contract_lines_pricing_mode', sql`${table.pricingMode} in ('unit_price', 'total_amount')`),
  check('chk_contract_lines_quantity', sql`${table.quantity} is null or ${table.quantity} > 0`),
  check('chk_contract_lines_unit_weight', sql`${table.unitWeightKg} is null or ${table.unitWeightKg} > 0`),
  check('chk_contract_lines_unit_price', sql`${table.unitPrice} is null or ${table.unitPrice} >= 0`),
  check('chk_contract_lines_total_amount', sql`${table.totalAmount} is null or ${table.totalAmount} >= 0`),
  check('chk_contract_lines_tax_rate', sql`${table.taxRate} is null or ${table.taxRate} between 0 and 100`),
  check('chk_contract_lines_tax_basis', sql`${table.taxBasis} is null or ${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`),
  check('chk_contract_lines_trade_term', sql`${table.tradeTerm} is null or ${table.tradeTerm} in ('EXW', 'FCA', 'FAS', 'FOB', 'CFR', 'CIF', 'CPT', 'CIP', 'DAP', 'DPU', 'DDP')`),
  check('chk_contract_lines_price_basis', sql`${table.priceBasis} is null or ${table.priceBasis} in ('delivered', 'ex_works')`),
  check('chk_contract_lines_payment_days', sql`${table.paymentDays} is null or ${table.paymentDays} between 0 and 3650`),
  check('chk_contract_lines_dates', sql`${table.validFrom} is null or ${table.validTo} is null or ${table.validTo} >= ${table.validFrom}`),
])

export const legalContractRevisions = pgTable('legal_contract_revisions', {
  id: text('id').primaryKey(), contractId: text('contract_id').notNull().references(() => legalContracts.id), revisionNumber: integer('revision_number').notNull(), amendmentType: text('amendment_type').notNull(), changeReason: text('change_reason').notNull().default(''), contractNumber: text('contract_number').notNull(),
  ownEntityId: text('own_entity_id').references(() => ownEntities.id), partyId: text('party_id').references(() => parties.id), customerTitleId: text('customer_title_id').references(() => customerTitles.id), currency: text('currency'), quantity: numeric('quantity', { precision: 18, scale: 3 }), quantityUnit: text('quantity_unit'), pricingMode: text('pricing_mode').notNull().default('unit_price'), unitPrice: numeric('unit_price', { precision: 18, scale: 6 }), totalAmount: numeric('total_amount', { precision: 18, scale: 2 }), taxBasis: text('tax_basis'), taxRate: numeric('tax_rate', { precision: 5, scale: 2 }), priceBasis: text('price_basis'), tradeTerm: text('trade_term'), paymentDays: integer('payment_days'), executionStartDate: date('execution_start_date'), executionEndDate: date('execution_end_date'),
  signedDate: date('signed_date'), effectiveDate: date('effective_date'), expiryDate: date('expiry_date'), status: text('status').notNull(), createdByAuthUserId: text('created_by_auth_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_legal_contract_revisions_number').on(table.contractId, table.revisionNumber), uniqueIndex('uq_legal_contract_revisions_contract_id_id').on(table.contractId, table.id), index('idx_legal_contract_revisions_contract').on(table.contractId), index('idx_legal_contract_revisions_customer_title').on(table.customerTitleId), foreignKey({ name: 'fk_legal_contract_revisions_customer_title_party', columns: [table.customerTitleId, table.partyId], foreignColumns: [customerTitles.id, customerTitles.customerPartyId] }), check('chk_legal_contract_revisions_type', sql`${table.amendmentType} in ('initial', 'administrative', 'content_update', 'renewal', 'termination')`), check('chk_legal_contract_revisions_status', sql`${table.status} in ('draft', 'effective', 'terminated', 'expired', 'archived')`), check('chk_legal_contract_revisions_pricing_mode', sql`${table.pricingMode} in ('unit_price', 'total_amount')`), check('chk_legal_contract_revisions_total_amount', sql`${table.totalAmount} is null or ${table.totalAmount} >= 0`)])

export const legalContractProducts = pgTable('legal_contract_products', {
  contractId: text('contract_id').notNull().references(() => legalContracts.id),
  productId: text('product_id').notNull().references(() => products.id),
  sortOrder: integer('sort_order').notNull(),
}, (table) => [uniqueIndex('uq_legal_contract_products_product').on(table.contractId, table.productId), uniqueIndex('uq_legal_contract_products_order').on(table.contractId, table.sortOrder), index('idx_legal_contract_products_product').on(table.productId), check('chk_legal_contract_products_order', sql`${table.sortOrder} >= 0`)])

export const legalContractRevisionProducts = pgTable('legal_contract_revision_products', {
  contractRevisionId: text('contract_revision_id').notNull().references(() => legalContractRevisions.id),
  productId: text('product_id').notNull().references(() => products.id),
  sortOrder: integer('sort_order').notNull(),
}, (table) => [uniqueIndex('uq_legal_contract_revision_products_product').on(table.contractRevisionId, table.productId), uniqueIndex('uq_legal_contract_revision_products_order').on(table.contractRevisionId, table.sortOrder), index('idx_legal_contract_revision_products_product').on(table.productId), check('chk_legal_contract_revision_products_order', sql`${table.sortOrder} >= 0`)])

export const executionBases = pgTable('execution_bases', {
  id: text('id').primaryKey(), contractId: text('contract_id').notNull().references(() => legalContracts.id), basisNumber: text('basis_number').notNull(), sourceType: text('source_type').notNull(), sourceDocumentId: text('source_document_id').notNull(), contractRevisionId: text('contract_revision_id').notNull().references(() => legalContractRevisions.id), purpose: text('purpose').notNull().default('independent'), targetBasisId: text('target_basis_id'), entryStatus: text('entry_status').notNull().default('draft'),
  quantity: numeric('quantity', { precision: 18, scale: 3 }), quantityUnit: text('quantity_unit'), validFrom: date('valid_from'), validTo: date('valid_to'), createdByAuthUserId: text('created_by_auth_user_id').notNull(), completedAt: timestamp('completed_at', { withTimezone: true }), ...timestamps,
}, (table) => [
  uniqueIndex('uq_execution_bases_contract_number').on(table.contractId, table.basisNumber),
  index('idx_execution_bases_contract').on(table.contractId),
  index('idx_execution_bases_revision').on(table.contractRevisionId),
  index('idx_execution_bases_target').on(table.targetBasisId),
  foreignKey({ name: 'fk_execution_bases_revision_contract', columns: [table.contractId, table.contractRevisionId], foreignColumns: [legalContractRevisions.contractId, legalContractRevisions.id] }),
  foreignKey({ name: 'fk_execution_bases_target', columns: [table.targetBasisId], foreignColumns: [table.id] }),
  check('chk_execution_bases_source_type', sql`${table.sourceType} in ('contract', 'quotation', 'addendum', 'confirmed_order')`),
  check('chk_execution_bases_purpose', sql`${table.purpose} in ('independent', 'price_change')`),
  check('chk_execution_bases_entry_status', sql`${table.entryStatus} in ('draft', 'completed', 'applied')`),
  check('chk_execution_bases_quantity', sql`${table.quantity} is null or ${table.quantity} > 0`),
  check('chk_execution_bases_dates', sql`${table.validFrom} is null or ${table.validTo} is null or ${table.validTo} >= ${table.validFrom}`),
])

export const priceIntervals = pgTable('price_intervals', {
  id: text('id').primaryKey(), basisId: text('basis_id').notNull().references(() => executionBases.id), originDraftBasisId: text('origin_draft_basis_id').references(() => executionBases.id), contractRevisionId: text('contract_revision_id').notNull().references(() => legalContractRevisions.id), sourceDocumentId: text('source_document_id').notNull(), startDate: date('start_date'), endDate: date('end_date'), currency: text('currency'), pricingMode: text('pricing_mode').notNull().default('unit_price'), unitPrice: numeric('unit_price', { precision: 18, scale: 6 }), totalAmount: numeric('total_amount', { precision: 18, scale: 2 }), taxBasis: text('tax_basis'), taxRate: numeric('tax_rate', { precision: 5, scale: 2 }), priceBasis: text('price_basis'), paymentDays: integer('payment_days'), directCosts: jsonb('direct_costs').notNull().default([]), entryStatus: text('entry_status').notNull().default('draft'), changeReason: text('change_reason').notNull().default(''), createdByAuthUserId: text('created_by_auth_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_price_intervals_basis').on(table.basisId),
  index('idx_price_intervals_revision').on(table.contractRevisionId),
  index('idx_price_intervals_origin_draft').on(table.originDraftBasisId),
  check('chk_price_intervals_dates', sql`${table.startDate} is null or ${table.endDate} is null or ${table.endDate} >= ${table.startDate}`),
  check('chk_price_intervals_currency', sql`${table.currency} is null or ${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_price_intervals_pricing_mode', sql`${table.pricingMode} in ('unit_price', 'total_amount')`),
  check('chk_price_intervals_amount', sql`(${table.pricingMode} = 'unit_price' and ${table.unitPrice} is not null and ${table.unitPrice} >= 0 and ${table.totalAmount} is null) or (${table.pricingMode} = 'total_amount' and ${table.totalAmount} is not null and ${table.totalAmount} >= 0 and ${table.unitPrice} is null) or ${table.entryStatus} = 'draft'`),
  check('chk_price_intervals_tax_basis', sql`${table.taxBasis} is null or ${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`),
  check('chk_price_intervals_tax_rate', sql`${table.taxRate} is null or ${table.taxRate} between 0 and 100`),
  check('chk_price_intervals_price_basis', sql`${table.priceBasis} is null or ${table.priceBasis} in ('delivered', 'ex_works')`),
  check('chk_price_intervals_payment_days', sql`${table.paymentDays} is null or ${table.paymentDays} between 0 and 3650`),
  check('chk_price_intervals_entry_status', sql`${table.entryStatus} in ('draft', 'completed')`),
])

export const contractLegalEvents = pgTable('contract_legal_events', {
  id: text('id').primaryKey(), contractId: text('contract_id').notNull().references(() => legalContracts.id), eventType: text('event_type').notNull(), lastExecutableDate: date('last_executable_date').notNull(), reason: text('reason').notNull(), evidenceDocumentId: text('evidence_document_id').notNull(), createdByAuthUserId: text('created_by_auth_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_contract_legal_events_contract').on(table.contractId), check('chk_contract_legal_events_type', sql`${table.eventType} in ('termination', 'rescission')`)])

export const contractLinks = pgTable('contract_links', {
  id: text('id').primaryKey(),
  dealId: text('deal_id').notNull().references(() => tradeDeals.id),
  purchaseContractId: text('purchase_contract_id').notNull().references(() => legalContracts.id),
  saleContractId: text('sale_contract_id').notNull().references(() => legalContracts.id),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_contract_links_pair').on(table.purchaseContractId, table.saleContractId),
  index('idx_contract_links_deal').on(table.dealId),
  index('idx_contract_links_purchase').on(table.purchaseContractId),
  index('idx_contract_links_sale').on(table.saleContractId),
  check('chk_contract_links_distinct', sql`${table.purchaseContractId} <> ${table.saleContractId}`),
])

export const otherCostItems = pgTable('other_cost_items', {
  id: text('id').primaryKey(),
  code: text('code'),
  referenceNo: text('reference_no').notNull().default(''),
  dealId: text('deal_id').references(() => tradeDeals.id),
  contractId: text('contract_id').references(() => legalContracts.id),
  contractLinkId: text('contract_link_id').references(() => contractLinks.id),
  costType: text('cost_type').notNull(),
  label: text('label').notNull(),
  currency: text('currency').notNull(),
  allocationScope: text('allocation_scope').notNull().default('contract_only'),
  allocationBasis: text('allocation_basis'),
  borneBy: text('borne_by').notNull().default('company'),
  ownEntityId: text('own_entity_id').references(() => ownEntities.id),
  payeePartyId: text('payee_party_id').references(() => parties.id),
  grossAmount: numeric('gross_amount', { precision: 18, scale: 2 }),
  externalSharedTonnage: numeric('external_shared_tonnage', { precision: 12, scale: 3 }),
  externalSharedAmount: numeric('external_shared_amount', { precision: 18, scale: 2 }),
  externalTonnageNote: text('external_tonnage_note'),
  legacyFreightOrderId: text('legacy_freight_order_id'),
  legacyVehicleGroupId: text('legacy_vehicle_group_id'),
  periodStart: date('period_start'),
  periodEnd: date('period_end'),
  expectedPaymentDate: date('expected_payment_date'),
  notes: text('notes').notNull().default(''),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedByAuthUserId: text('deleted_by_auth_user_id'),
  deletedReason: text('deleted_reason'),
  ...timestamps,
}, (table) => [
  uniqueIndex('uq_other_cost_items_code').on(table.code).where(sql`${table.code} is not null`),
  uniqueIndex('uq_other_cost_items_legacy_freight').on(table.legacyFreightOrderId).where(sql`${table.legacyFreightOrderId} is not null`),
  index('idx_other_cost_items_deal').on(table.dealId),
  index('idx_other_cost_items_contract').on(table.contractId),
  index('idx_other_cost_items_link').on(table.contractLinkId),
  index('idx_other_cost_items_type').on(table.costType),
  index('idx_other_cost_items_payee').on(table.payeePartyId),
  index('idx_other_cost_items_own_entity').on(table.ownEntityId),
  index('idx_other_cost_items_legacy_vg').on(table.legacyVehicleGroupId),
  check('chk_other_cost_items_type', sql`${table.costType} in ('freight', 'warehousing', 'handling', 'customs', 'inspection', 'insurance', 'commission', 'sample', 'other')`),
  check('chk_other_cost_items_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_other_cost_items_allocation_scope', sql`${table.allocationScope} in ('contract_only', 'order_allocated')`),
  check('chk_other_cost_items_allocation_basis', sql`${table.allocationBasis} is null or ${table.allocationBasis} in ('auto_tonnage', 'received_tonnage', 'dispatched_tonnage', 'manual_override', 'quantity')`),
  check('chk_other_cost_items_borne_by', sql`${table.borneBy} in ('company', 'supplier', 'customer')`),
  check('chk_other_cost_items_gross_amount', sql`${table.grossAmount} is null or ${table.grossAmount} >= 0`),
  check('chk_other_cost_items_ext_tonnage', sql`${table.externalSharedTonnage} is null or ${table.externalSharedTonnage} >= 0`),
  check('chk_other_cost_items_ext_amount', sql`${table.externalSharedAmount} is null or ${table.externalSharedAmount} >= 0`),
  check('chk_other_cost_items_dates', sql`${table.periodStart} is null or ${table.periodEnd} is null or ${table.periodEnd} >= ${table.periodStart}`),
])

export const otherCostEntries = pgTable('other_cost_entries', {
  id: text('id').primaryKey(),
  costItemId: text('cost_item_id').notNull().references(() => otherCostItems.id),
  entryType: text('entry_type').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  occurredOn: date('occurred_on').notNull(),
  evidenceDocumentId: text('evidence_document_id'),
  sourceStatementId: text('source_statement_id').references(() => arApStatements.id),
  sourceStatementRevision: integer('source_statement_revision'),
  reversalOfEntryId: text('reversal_of_entry_id'),
  notes: text('notes').notNull().default(''),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_other_cost_entries_item').on(table.costItemId),
  index('idx_other_cost_entries_statement').on(table.sourceStatementId, table.sourceStatementRevision),
  index('idx_other_cost_entries_reversal').on(table.reversalOfEntryId),
  uniqueIndex('uq_other_cost_entries_idempotency').on(table.costItemId, table.idempotencyKey, table.entryType),
  check('chk_other_cost_entries_type', sql`${table.entryType} in ('estimate', 'actual', 'offset')`),
  check('chk_other_cost_entries_amount', sql`${table.amount} >= 0`),
])

export const otherCostOrderAllocations = pgTable('other_cost_order_allocations', {
  id: text('id').primaryKey(),
  costItemId: text('cost_item_id').notNull().references(() => otherCostItems.id, { onDelete: 'cascade' }),
  dispatchBatchId: text('dispatch_batch_id'),
  fulfillmentLineId: text('fulfillment_line_id'),
  legacyExecutionId: text('legacy_execution_id').references(() => executions.id),
  weightTon: numeric('weight_ton', { precision: 18, scale: 4 }),
  weightSource: text('weight_source').notNull().default('received_tonnage'),
  allocatedAmount: numeric('allocated_amount', { precision: 18, scale: 2 }).notNull(),
  isManualOverride: boolean('is_manual_override').notNull().default(false),
  effectiveMonth: text('effective_month'),
  ...timestamps,
}, (table) => [
  uniqueIndex('uq_other_cost_order_alloc_line').on(table.costItemId, table.fulfillmentLineId).where(sql`${table.fulfillmentLineId} is not null`),
  uniqueIndex('uq_other_cost_order_alloc_exec').on(table.costItemId, table.legacyExecutionId).where(sql`${table.legacyExecutionId} is not null`),
  index('idx_other_cost_order_alloc_cost').on(table.costItemId),
  index('idx_other_cost_order_alloc_batch').on(table.dispatchBatchId),
  index('idx_other_cost_order_alloc_line').on(table.fulfillmentLineId),
  index('idx_other_cost_order_alloc_exec').on(table.legacyExecutionId),
  check('chk_other_cost_order_alloc_target', sql`${table.fulfillmentLineId} is not null or ${table.legacyExecutionId} is not null`),
  check('chk_other_cost_order_alloc_weight_src', sql`${table.weightSource} in ('received_tonnage', 'dispatched_tonnage', 'ordered_tonnage', 'manual', 'legacy_quantity')`),
  check('chk_other_cost_order_alloc_amount', sql`${table.allocatedAmount} >= 0`),
])

export const otherCostAllocationLedger = pgTable('other_cost_allocation_ledger', {
  id: text('id').primaryKey(),
  costItemId: text('cost_item_id').notNull().references(() => otherCostItems.id, { onDelete: 'cascade' }),
  targetKey: text('target_key').notNull(),
  dispatchBatchId: text('dispatch_batch_id'),
  fulfillmentLineId: text('fulfillment_line_id'),
  executionId: text('execution_id').references(() => executions.id),
  dealId: text('deal_id').references(() => tradeDeals.id),
  currency: text('currency').notNull(),
  effectiveMonth: text('effective_month').notNull(),
  deltaAmount: numeric('delta_amount', { precision: 18, scale: 2 }).notNull(),
  entryKind: text('entry_kind').notNull(),
  sourceEntryId: text('source_entry_id').references(() => otherCostEntries.id),
  sourceStatementId: text('source_statement_id').references(() => arApStatements.id),
  sourceStatementRevision: integer('source_statement_revision'),
  idempotencyKey: text('idempotency_key').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_other_cost_alloc_ledger_idem').on(table.costItemId, table.idempotencyKey, table.targetKey, table.effectiveMonth),
  index('idx_other_cost_alloc_ledger_cost').on(table.costItemId, table.effectiveMonth),
  index('idx_other_cost_alloc_ledger_exec_month').on(table.executionId, table.currency, table.effectiveMonth),
  index('idx_other_cost_alloc_ledger_line_month').on(table.fulfillmentLineId, table.currency, table.effectiveMonth),
  check('chk_other_cost_alloc_ledger_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_other_cost_alloc_ledger_kind', sql`${table.entryKind} in ('initial', 'reallocation', 'reconcile_delta', 'reopen_reversal', 'void_reversal', 'migration')`),
])

export const otherCostContracts = pgTable('other_cost_contracts', {
  costItemId: text('cost_item_id').notNull().references(() => otherCostItems.id, { onDelete: 'cascade' }),
  legalContractId: text('legal_contract_id').notNull().references(() => legalContracts.id),
  folioContractId: text('folio_contract_id'),
  sourceRole: text('source_role').notNull().default('derived_from_order'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  primaryKey({ name: 'pk_other_cost_contracts', columns: [table.costItemId, table.legalContractId] }),
  index('idx_other_cost_contracts_legal').on(table.legalContractId),
  index('idx_other_cost_contracts_folio').on(table.folioContractId),
  check('chk_other_cost_contracts_role', sql`${table.sourceRole} in ('explicit_contract', 'derived_from_order')`),
])

export const directCosts = pgTable('direct_costs', {
  id: text('id').primaryKey(), termsVersionId: text('terms_version_id').references(() => dealTermsVersions.id), contractRevisionId: text('contract_revision_id').references(() => legalContractRevisions.id), label: text('label').notNull(), amount: numeric('amount', { precision: 18, scale: 2 }).notNull(), allocationPolicy: text('allocation_policy').notNull().default('quantity'), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_direct_costs_terms').on(table.termsVersionId), index('idx_direct_costs_contract_revision').on(table.contractRevisionId), check('chk_direct_costs_owner', sql`(${table.termsVersionId} is not null)::int + (${table.contractRevisionId} is not null)::int = 1`), check('chk_direct_costs_amount', sql`${table.amount} >= 0`), check('chk_direct_costs_policy', sql`${table.allocationPolicy} = 'quantity'`)])

export const executions = pgTable('executions', {
  id: text('id').primaryKey(), dealId: text('deal_id').references(() => tradeDeals.id), termsVersionId: text('terms_version_id').references(() => dealTermsVersions.id),
  purchaseContractId: text('purchase_contract_id').references(() => legalContracts.id), saleContractId: text('sale_contract_id').references(() => legalContracts.id), purchaseContractRevisionId: text('purchase_contract_revision_id').references(() => legalContractRevisions.id), saleContractRevisionId: text('sale_contract_revision_id').references(() => legalContractRevisions.id),
  purchaseExecutionBasisId: text('purchase_execution_basis_id').references(() => executionBases.id), saleExecutionBasisId: text('sale_execution_basis_id').references(() => executionBases.id), purchasePriceIntervalId: text('purchase_price_interval_id').references(() => priceIntervals.id), salePriceIntervalId: text('sale_price_interval_id').references(() => priceIntervals.id),
  pactaSyncKey: text('pacta_sync_key'),
  pactaFulfillmentLineId: text('pacta_fulfillment_line_id'),
  pactaPurchaseAllocationId: text('pacta_purchase_allocation_id'),
  pactaSaleAllocationId: text('pacta_sale_allocation_id'),
  purchaseFulfillmentRole: text('purchase_fulfillment_role').notNull().default('direct_fulfillment'),
  costSourceMode: text('cost_source_mode').notNull().default('contract_tier'),
  explicitFxRate: numeric('explicit_fx_rate', { precision: 18, scale: 6 }),
  targetWarehouseFolioId: text('target_warehouse_folio_id'),
  frozenPurchasePaymentDays: integer('frozen_purchase_payment_days'),
  frozenSalePaymentDays: integer('frozen_sale_payment_days'),
  frozenPurchaseSettlementJson: jsonb('frozen_purchase_settlement_json'),
  frozenSaleSettlementJson: jsonb('frozen_sale_settlement_json'),
  frozenPurchaseUnitPrice: numeric('frozen_purchase_unit_price', { precision: 18, scale: 6 }),
  frozenSaleUnitPrice: numeric('frozen_sale_unit_price', { precision: 18, scale: 6 }),
  overrideRetroactiveAddendumId: text('override_retroactive_addendum_id'),
  overrideRetroactiveAuthorizedAt: timestamp('override_retroactive_authorized_at', { withTimezone: true }),
  pactaVehicleGroupId: text('pacta_vehicle_group_id'),
  pactaBatchCode: text('pacta_batch_code'),
  pactaVehicleGroupCode: text('pacta_vehicle_group_code'),
  productId: text('product_id').references(() => products.id),
  purchaseContractLineId: text('purchase_contract_line_id').references(() => contractLines.id),
  saleContractLineId: text('sale_contract_line_id').references(() => contractLines.id),
  orderedQuantity: numeric('ordered_quantity', { precision: 18, scale: 3 }),
  pickupQuantity: numeric('pickup_quantity', { precision: 18, scale: 3 }),
  receivedQuantity: numeric('received_quantity', { precision: 18, scale: 3 }),
  quantityUnit: text('quantity_unit'),
  unitWeightKg: numeric('unit_weight_kg', { precision: 18, scale: 4 }),
  settlementQtyStatus: text('settlement_qty_status'),
  pickupDate: date('pickup_date'),
  arrivalDate: date('arrival_date'),
  actualReceivedDate: date('actual_received_date'),
  varianceQuantity: numeric('variance_quantity', { precision: 18, scale: 3 }),
  varianceReason: text('variance_reason'),
  varianceResolvedAmountItemId: text('variance_resolved_amount_item_id'),
  executionDate: date('execution_date').notNull(), quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(), reference: text('reference').notNull().default(''), status: text('status').notNull().default('posted'), createdByAuthUserId: text('created_by_auth_user_id').notNull(), idempotencyKey: text('idempotency_key').notNull().unique(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_executions_deal_date').on(table.dealId, table.executionDate),
  index('idx_executions_terms').on(table.termsVersionId),
  index('idx_executions_purchase_contract').on(table.purchaseContractId),
  index('idx_executions_sale_contract').on(table.saleContractId),
  index('idx_executions_purchase_basis').on(table.purchaseExecutionBasisId),
  index('idx_executions_sale_basis').on(table.saleExecutionBasisId),
  uniqueIndex('uq_executions_pacta_sync_key').on(table.pactaSyncKey).where(sql`${table.pactaSyncKey} is not null`),
  index('idx_executions_pacta_line').on(table.pactaFulfillmentLineId),
  index('idx_executions_pacta_vehicle_group').on(table.pactaVehicleGroupId),
  foreignKey({ name: 'fk_executions_purchase_revision_contract', columns: [table.purchaseContractId, table.purchaseContractRevisionId], foreignColumns: [legalContractRevisions.contractId, legalContractRevisions.id] }),
  foreignKey({ name: 'fk_executions_sale_revision_contract', columns: [table.saleContractId, table.saleContractRevisionId], foreignColumns: [legalContractRevisions.contractId, legalContractRevisions.id] }),
  check('chk_executions_source', sql`(${table.termsVersionId} is not null and ${table.purchaseContractId} is null and ${table.saleContractId} is null and ${table.purchaseContractRevisionId} is null and ${table.saleContractRevisionId} is null) or (${table.termsVersionId} is null and ${table.purchaseContractId} is not null and ${table.saleContractId} is not null and ${table.purchaseContractRevisionId} is not null and ${table.saleContractRevisionId} is not null) or (${table.pactaFulfillmentLineId} is not null and (${table.purchaseContractId} is not null or ${table.saleContractId} is not null))`),
  check('chk_executions_quantity', sql`${table.quantity} > 0`),
  check('chk_executions_status', sql`${table.status} = 'posted'`),
  check('chk_executions_settlement_qty_status', sql`${table.settlementQtyStatus} is null or ${table.settlementQtyStatus} in ('estimated_in_transit', 'actual_received')`),
])

export const freightOrders = pgTable('freight_orders', {
  id: text('id').primaryKey(),
  carrierPartyId: text('carrier_party_id').notNull().references(() => parties.id),
  reference: text('reference').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  currency: text('currency').notNull().default('CNY'),
  borneBy: text('borne_by').notNull().default('company'),
  expectedPaymentDate: date('expected_payment_date'),
  allocationBasis: text('allocation_basis').notNull().default('quantity'),
  pactaVehicleGroupId: text('pacta_vehicle_group_id'),
  pactaVehicleGroupCode: text('pacta_vehicle_group_code'),
  grossVehicleAmount: numeric('gross_vehicle_amount', { precision: 18, scale: 2 }),
  externalSharedTonnage: numeric('external_shared_tonnage', { precision: 12, scale: 3 }),
  externalSharedAmount: numeric('external_shared_amount', { precision: 18, scale: 2 }),
  externalTonnageNote: text('external_tonnage_note'),
  status: text('status').notNull().default('allocated'),
  deletedAt: timestamp('deleted_at', { withTimezone: true }),
  deletedReason: text('deleted_reason'),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_freight_orders_carrier').on(table.carrierPartyId),
  index('idx_freight_orders_pacta_vehicle_group').on(table.pactaVehicleGroupId),
  check('chk_freight_orders_amount', sql`${table.amount} > 0`),
  check('chk_freight_orders_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_freight_orders_borne_by', sql`${table.borneBy} in ('company', 'supplier', 'customer')`),
  check('chk_freight_orders_allocation_basis', sql`${table.allocationBasis} in ('quantity', 'received_tonnage', 'dispatched_tonnage')`),
])

export const freightAllocations = pgTable('freight_allocations', {
  id: text('id').primaryKey(),
  freightOrderId: text('freight_order_id').notNull().references(() => freightOrders.id),
  executionId: text('execution_id').notNull().references(() => executions.id),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  basis: text('basis').notNull().default('quantity'),
  weightValue: numeric('weight_value', { precision: 18, scale: 4 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_freight_allocations_order_execution').on(table.freightOrderId, table.executionId),
  index('idx_freight_allocations_order').on(table.freightOrderId),
  index('idx_freight_allocations_execution').on(table.executionId),
  check('chk_freight_allocations_amount', sql`${table.amount} >= 0`),
  check('chk_freight_allocations_basis', sql`${table.basis} in ('quantity', 'received_tonnage', 'dispatched_tonnage')`),
])

export const profitSnapshots = pgTable('profit_snapshots', {
  id: text('id').primaryKey(), executionId: text('execution_id').notNull().references(() => executions.id), revision: integer('revision').notNull(), policyVersion: text('policy_version').notNull(), termsVersion: integer('terms_version'), taxBasis: text('tax_basis').notNull(), quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(), revenueAmount: numeric('revenue_amount', { precision: 18, scale: 2 }).notNull(), purchaseCostAmount: numeric('purchase_cost_amount', { precision: 18, scale: 2 }).notNull(), freightCostAmount: numeric('freight_cost_amount', { precision: 18, scale: 2 }).notNull(), allocatedDirectCostAmount: numeric('allocated_direct_cost_amount', { precision: 18, scale: 2 }).notNull(), contributionMarginAmount: numeric('contribution_margin_amount', { precision: 18, scale: 2 }).notNull(), contributionMarginRate: numeric('contribution_margin_rate', { precision: 12, scale: 2 }).notNull(), inputHash: text('input_hash').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_profit_snapshots_execution_revision').on(table.executionId, table.revision), index('idx_profit_snapshots_execution').on(table.executionId)])

export const settlementPeriods = pgTable('settlement_periods', {
  id: text('id').primaryKey(), dealId: text('deal_id').references(() => tradeDeals.id), legalContractId: text('legal_contract_id').references(() => legalContracts.id), partyId: text('party_id').notNull().references(() => parties.id), direction: text('direction').notNull(), periodStart: date('period_start').notNull(), periodEnd: date('period_end').notNull(), status: text('status').notNull().default('open'), currentRevision: integer('current_revision').notNull().default(0), ...timestamps,
}, (table) => [uniqueIndex('uq_settlement_period_contract_identity').on(table.legalContractId, table.periodStart, table.periodEnd).where(sql`${table.legalContractId} is not null`), uniqueIndex('uq_settlement_period_legacy_identity').on(table.dealId, table.direction, table.periodStart, table.periodEnd).where(sql`${table.legalContractId} is null`), index('idx_settlement_periods_deal').on(table.dealId), index('idx_settlement_periods_contract').on(table.legalContractId), index('idx_settlement_periods_party').on(table.partyId), check('chk_settlement_periods_direction', sql`${table.direction} in ('receivable', 'payable')`), check('chk_settlement_periods_dates', sql`${table.periodEnd} >= ${table.periodStart}`), check('chk_settlement_periods_status', sql`${table.status} in ('open', 'under_review', 'confirmed', 'reopened')`)])

export const settlementRevisions = pgTable('settlement_revisions', {
  id: text('id').primaryKey(), periodId: text('period_id').notNull().references(() => settlementPeriods.id), revisionNumber: integer('revision_number').notNull(), totalConfirmedAmount: numeric('total_confirmed_amount', { precision: 18, scale: 2 }).notNull(), confirmedByAuthUserId: text('confirmed_by_auth_user_id').notNull(), idempotencyKey: text('idempotency_key').notNull(), confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_settlement_revisions_number').on(table.periodId, table.revisionNumber), uniqueIndex('uq_settlement_revisions_idempotency').on(table.periodId, table.idempotencyKey), index('idx_settlement_revisions_period').on(table.periodId)])

export const settlementLines = pgTable('settlement_lines', {
  id: text('id').primaryKey(), revisionId: text('revision_id').notNull().references(() => settlementRevisions.id), executionId: text('execution_id').notNull().references(() => executions.id), estimatedAmount: numeric('estimated_amount', { precision: 18, scale: 2 }).notNull(), confirmedAmount: numeric('confirmed_amount', { precision: 18, scale: 2 }).notNull(), adjustmentAmount: numeric('adjustment_amount', { precision: 18, scale: 2 }).notNull().default('0'),
}, (table) => [uniqueIndex('uq_settlement_lines_revision_execution').on(table.revisionId, table.executionId), index('idx_settlement_lines_revision').on(table.revisionId), index('idx_settlement_lines_execution').on(table.executionId)])

export const adjustments = pgTable('adjustments', {
  id: text('id').primaryKey(), periodId: text('period_id').notNull().references(() => settlementPeriods.id), executionId: text('execution_id').notNull().references(() => executions.id), amount: numeric('amount', { precision: 18, scale: 2 }).notNull(), reason: text('reason').notNull(), createdByAuthUserId: text('created_by_auth_user_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_adjustments_period').on(table.periodId), index('idx_adjustments_execution').on(table.executionId)])

export const contractAmountItems = pgTable('contract_amount_items', {
  id: text('id').primaryKey(),
  contractId: text('contract_id').references(() => legalContracts.id),
  partyId: text('party_id').references(() => parties.id),
  ownEntityId: text('own_entity_id').references(() => ownEntities.id),
  dealId: text('deal_id').references(() => tradeDeals.id),
  fulfillmentLineId: text('fulfillment_line_id'),
  legalEventId: text('legal_event_id').references(() => contractLegalEvents.id),
  executionId: text('execution_id').references(() => executions.id),
  settlementPeriodId: text('settlement_period_id').references(() => settlementPeriods.id),
  amountType: text('amount_type').notNull(),
  financialEffect: text('financial_effect').notNull(),
  amount: numeric('amount', { precision: 18, scale: 2 }).notNull(),
  currency: text('currency').notNull(),
  occurredOn: date('occurred_on').notNull(),
  expectedPaymentDate: date('expected_payment_date'),
  status: text('status').notNull().default('expected'),
  reason: text('reason').notNull(),
  notes: text('notes').notNull().default(''),
  evidenceDocumentId: text('evidence_document_id'),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_contract_amount_items_contract').on(table.contractId),
  index('idx_contract_amount_items_party').on(table.partyId),
  index('idx_contract_amount_items_deal').on(table.dealId),
  index('idx_contract_amount_items_fulfillment_line').on(table.fulfillmentLineId),
  index('idx_contract_amount_items_legal_event').on(table.legalEventId),
  index('idx_contract_amount_items_execution').on(table.executionId),
  index('idx_contract_amount_items_settlement').on(table.settlementPeriodId),
  check('chk_contract_amount_items_owner', sql`${table.contractId} is not null or ${table.partyId} is not null`),
  check('chk_contract_amount_items_type', sql`${table.amountType} in ('compensation', 'penalty', 'price_difference', 'discount_refund', 'termination_compensation', 'rescission_compensation', 'other')`),
  check('chk_contract_amount_items_effect', sql`${table.financialEffect} in ('increase_receivable', 'decrease_receivable', 'increase_payable', 'decrease_payable')`),
  check('chk_contract_amount_items_amount', sql`${table.amount} > 0`),
  check('chk_contract_amount_items_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_contract_amount_items_status', sql`${table.status} in ('expected', 'confirmed', 'received', 'paid')`),
])

export const reportingProjections = pgTable('reporting_projections', {
  id: text('id').primaryKey(), ownerAuthUserId: text('owner_auth_user_id').notNull(), projectionType: text('projection_type').notNull(), payload: jsonb('payload').notNull(), rebuiltAt: timestamp('rebuilt_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_reporting_projection_owner_type').on(table.ownerAuthUserId, table.projectionType), index('idx_reporting_projection_owner').on(table.ownerAuthUserId)])

export const verifiedProfitDeclarations = pgTable('verified_profit_declarations', {
  id: text('id').primaryKey(),
  dealId: text('deal_id').notNull().references(() => tradeDeals.id),
  month: date('month').notNull(),
  currency: text('currency').notNull(),
  revision: integer('revision').notNull(),
  components: jsonb('components').notNull(),
  reason: text('reason').notNull(),
  evidenceDocumentIds: jsonb('evidence_document_ids').notNull().default([]),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  inputHash: text('input_hash').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_verified_profit_declarations_revision').on(table.dealId, table.month, table.currency, table.revision),
  uniqueIndex('uq_verified_profit_declarations_idempotency').on(table.dealId, table.idempotencyKey),
  index('idx_verified_profit_declarations_scope').on(table.dealId, table.month, table.currency),
  check('chk_verified_profit_declarations_month', sql`extract(day from ${table.month}) = 1`),
  check('chk_verified_profit_declarations_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_verified_profit_declarations_revision', sql`${table.revision} > 0`),
])

export const idempotencyRequests = pgTable('idempotency_requests', {
  id: text('id').primaryKey(), operation: text('operation').notNull(), idempotencyKey: text('idempotency_key').notNull(),
  actorAuthUserId: text('actor_auth_user_id').notNull(), requestFingerprint: text('request_fingerprint').notNull(), resourceId: text('resource_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_idempotency_requests_operation_key').on(table.operation, table.idempotencyKey), index('idx_idempotency_requests_actor').on(table.actorAuthUserId, table.createdAt)])

export const documents = pgTable('documents', {
  id: text('id').primaryKey(), fileName: text('file_name').notNull(), mimeType: text('mime_type').notNull(), byteSize: integer('byte_size').notNull(), sha256: text('sha256').notNull(), storageKey: text('storage_key').notNull().unique(), ownerAuthUserId: text('owner_auth_user_id').notNull(), contractRevisionId: text('contract_revision_id').references(() => legalContractRevisions.id), rootDocumentId: text('root_document_id'), version: integer('version').notNull().default(1), isCurrent: integer('is_current').notNull().default(1), documentKind: text('document_kind').notNull().default('supporting'), changeReason: text('change_reason').notNull().default(''), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_documents_owner').on(table.ownerAuthUserId), index('idx_documents_contract_revision').on(table.contractRevisionId), index('idx_documents_root_version').on(table.rootDocumentId, table.version), check('chk_documents_size', sql`${table.byteSize} > 0`), check('chk_documents_version', sql`${table.version} > 0`), check('chk_documents_current', sql`${table.isCurrent} in (0, 1)`), check('chk_documents_kind', sql`${table.documentKind} in ('main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement')`)])

export const inputDrafts = pgTable('input_drafts', {
  id: text('id').primaryKey(),
  ownerAuthUserId: text('owner_auth_user_id').notNull(),
  formKind: text('form_kind').notNull(),
  dealId: text('deal_id').references(() => tradeDeals.id),
  targetId: text('target_id'),
  schemaVersion: integer('schema_version').notNull().default(1),
  version: integer('version').notNull().default(1),
  baseVersion: text('base_version'),
  status: text('status').notNull().default('editing'),
  fields: jsonb('fields').notNull().default({}),
  completedResourceType: text('completed_resource_type'),
  completedResourceId: text('completed_resource_id'),
  ...timestamps,
}, (table) => [
  index('idx_input_drafts_owner_updated').on(table.ownerAuthUserId, table.updatedAt),
  index('idx_input_drafts_owner_kind').on(table.ownerAuthUserId, table.formKind),
  index('idx_input_drafts_deal').on(table.dealId),
  check('chk_input_drafts_form_kind', sql`${table.formKind} in ('trade_deal', 'legal_contract', 'execution_basis', 'execution', 'freight', 'other_cost', 'settlement', 'attachment_note')`),
  check('chk_input_drafts_schema_version', sql`${table.schemaVersion} > 0`),
  check('chk_input_drafts_version', sql`${table.version} > 0`),
  check('chk_input_drafts_status', sql`${table.status} in ('editing', 'submitting', 'completed', 'archived')`),
  check('chk_input_drafts_completion', sql`(${table.status} = 'completed' and ${table.completedResourceType} is not null and ${table.completedResourceId} is not null) or (${table.status} <> 'completed' and ${table.completedResourceType} is null and ${table.completedResourceId} is null)`),
])

export const inputDraftAttachments = pgTable('input_draft_attachments', {
  id: text('id').primaryKey(),
  draftId: text('draft_id').notNull().references(() => inputDrafts.id),
  ownerAuthUserId: text('owner_auth_user_id').notNull(),
  rootAttachmentId: text('root_attachment_id').notNull(),
  generation: integer('generation').notNull().default(1),
  role: text('role').notNull(),
  fileName: text('file_name').notNull(),
  mimeType: text('mime_type').notNull(),
  byteSize: integer('byte_size').notNull(),
  sha256: text('sha256').notNull(),
  storageKey: text('storage_key').notNull().unique(),
  isCurrent: integer('is_current').notNull().default(1),
  removedAt: timestamp('removed_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_input_draft_attachments_generation').on(table.rootAttachmentId, table.generation),
  index('idx_input_draft_attachments_draft').on(table.draftId, table.createdAt),
  index('idx_input_draft_attachments_owner').on(table.ownerAuthUserId),
  check('chk_input_draft_attachments_generation', sql`${table.generation} > 0`),
  check('chk_input_draft_attachments_role', sql`${table.role} in ('main_contract', 'quotation', 'addendum', 'order', 'supporting', 'reconciliation_statement')`),
  check('chk_input_draft_attachments_mime', sql`${table.mimeType} in ('application/pdf', 'image/png', 'image/jpeg')`),
  check('chk_input_draft_attachments_size', sql`${table.byteSize} > 0 and ${table.byteSize} <= 10485760`),
  check('chk_input_draft_attachments_current', sql`${table.isCurrent} in (0, 1)`),
])

export const inputDraftRequests = pgTable('input_draft_requests', {
  id: text('id').primaryKey(),
  operation: text('operation').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  actorAuthUserId: text('actor_auth_user_id').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  draftId: text('draft_id').notNull().references(() => inputDrafts.id),
  resultVersion: integer('result_version').notNull(),
  attachmentId: text('attachment_id').references(() => inputDraftAttachments.id),
  completedResourceType: text('completed_resource_type'),
  completedResourceId: text('completed_resource_id'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_input_draft_requests_operation_key').on(table.operation, table.idempotencyKey),
  index('idx_input_draft_requests_actor').on(table.actorAuthUserId, table.createdAt),
  index('idx_input_draft_requests_draft').on(table.draftId, table.createdAt),
  check('chk_input_draft_requests_result_version', sql`${table.resultVersion} > 0`),
])

export const documentLinks = pgTable('document_links', {
  id: text('id').primaryKey(), documentId: text('document_id').notNull().references(() => documents.id), linkedType: text('linked_type').notNull(), linkedId: text('linked_id').notNull(), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [uniqueIndex('uq_document_links_identity').on(table.documentId, table.linkedType, table.linkedId), index('idx_document_links_document').on(table.documentId), index('idx_document_links_target').on(table.linkedType, table.linkedId), check('chk_document_links_type', sql`${table.linkedType} in ('party', 'trade_deal', 'execution', 'settlement_period', 'legal_contract')`)])

export const contractDocumentHeads = pgTable('contract_document_heads', {
  contractId: text('contract_id').primaryKey().references(() => legalContracts.id), documentId: text('document_id').notNull().unique().references(() => documents.id), updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
})

// Folio owns shared identity and field values.  Richer owns the local business
// configuration and records the binding without ever matching on display name.
export const folioSourceBindings = pgTable('folio_source_bindings', {
  id: text('id').primaryKey(), sourceTable: text('source_table').notNull(), sourceId: text('source_id').notNull(),
  folioRecordId: text('folio_record_id').notNull(), fieldBindings: jsonb('field_bindings').notNull(), recordVersions: jsonb('record_versions').notNull(), createdByAuthUserId: text('created_by_auth_user_id'), bindingFingerprint: text('binding_fingerprint'),
  status: text('status').notNull().default('pending'), ...timestamps,
}, (table) => [
  uniqueIndex('uq_folio_source_bindings_source').on(table.sourceTable, table.sourceId),
  uniqueIndex('uq_folio_source_bindings_folio').on(table.sourceTable, table.folioRecordId),
  index('idx_folio_source_bindings_active_source').on(table.status, table.sourceTable, table.sourceId),
  check('chk_folio_source_bindings_status', sql`${table.status} in ('pending', 'active')`),
])

export const folioSourceAvailability = pgTable('folio_source_availability', {
  sourceTable: text('source_table').notNull(), sourceId: text('source_id').notNull(), availability: text('availability').notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.sourceTable, table.sourceId] }), check('chk_folio_source_availability', sql`${table.availability} in ('available', 'archived')`)])

// These rows are Richer historical evidence. They intentionally retain the
// selected Folio revision payload after the source projection moves on.
export const folioReferenceSnapshots = pgTable('folio_reference_snapshots', {
  id: text('id').primaryKey(),
  ownerType: text('owner_type').notNull(),
  ownerId: text('owner_id').notNull(),
  sourceTable: text('source_table').notNull(),
  sourceRecordId: text('source_record_id').notNull(),
  selectionMode: text('selection_mode').notNull(),
  snapshot: jsonb('snapshot').notNull(),
  isCurrent: boolean('is_current').notNull().default(true),
  selectedAt: timestamp('selected_at', { withTimezone: true }).notNull(),
}, (table) => [
  uniqueIndex('uq_folio_reference_snapshot_owner_source_current').on(table.ownerType, table.ownerId, table.sourceTable, table.sourceRecordId).where(sql`${table.isCurrent}`),
  index('idx_folio_reference_snapshot_owner').on(table.ownerType, table.ownerId),
  check('chk_folio_reference_snapshot_owner', sql`${table.ownerType} in ('trade_deal', 'legal_contract_revision', 'freight_order', 'other_cost_item', 'input_draft')`),
  check('chk_folio_reference_snapshot_mode', sql`${table.selectionMode} in ('initial', 'reselect')`),
])

export const documentCleanupJobs = pgTable('document_cleanup_jobs', {
  id: text('id').primaryKey(), storageKey: text('storage_key').notNull().unique(), attempts: integer('attempts').notNull().default(0), lastError: text('last_error').notNull().default(''), ...timestamps,
}, (table) => [index('idx_document_cleanup_jobs_created').on(table.createdAt)])

export const auditEvents = pgTable('audit_events', {
  id: text('id').primaryKey(), action: text('action').notNull(), actorAuthUserId: text('actor_auth_user_id').notNull(), targetType: text('target_type').notNull(), targetId: text('target_id').notNull(), reason: text('reason').notNull().default(''), createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_audit_events_actor_created').on(table.actorAuthUserId, table.createdAt), index('idx_audit_events_target').on(table.targetType, table.targetId)])

export const paymentReminderSettlements = pgTable('payment_reminder_settlements', {
  reminderKey: text('reminder_key').primaryKey(),
  direction: text('direction').notNull(),
  settledAt: timestamp('settled_at', { withTimezone: true }).notNull().defaultNow(),
  settledByAuthUserId: text('settled_by_auth_user_id').notNull(),
  note: text('note').notNull().default(''),
}, (table) => [
  index('idx_payment_reminder_settlements_direction').on(table.direction),
  check('chk_payment_reminder_settlements_direction', sql`${table.direction} in ('payable', 'receivable')`),
])

export const warehousePoolCostLedgers = pgTable('warehouse_pool_cost_ledgers', {
  id: text('id').primaryKey(),
  warehouseFolioId: text('warehouse_folio_id').notNull(),
  productId: text('product_id').notNull(),
  currency: text('currency').notNull(),
  taxBasis: text('tax_basis').notNull(),
  eventType: text('event_type').notNull(),
  sourceContractId: text('source_contract_id').references(() => legalContracts.id),
  sourceExecutionId: text('source_execution_id').references(() => executions.id),
  quantity: numeric('quantity', { precision: 18, scale: 3 }).notNull(),
  unitCost: numeric('unit_cost', { precision: 18, scale: 6 }),
  totalCost: numeric('total_cost', { precision: 18, scale: 2 }),
  runningPoolQty: numeric('running_pool_qty', { precision: 18, scale: 3 }).notNull(),
  runningMwacUnitCost: numeric('running_mwac_unit_cost', { precision: 18, scale: 6 }),
  occurredOn: date('occurred_on').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_wh_pool_cost_ledgers_bucket').on(table.warehouseFolioId, table.productId, table.currency, table.taxBasis, table.occurredOn, table.createdAt),
  check('chk_wh_pool_cost_ledgers_tax_basis', sql`${table.taxBasis} in ('tax_inclusive', 'tax_exclusive')`),
  check('chk_wh_pool_cost_ledgers_event_type', sql`${table.eventType} in ('inbound_stockpile', 'outbound_consumption', 'settlement_adjustment')`),
])

export const arApImportBatches = pgTable('ar_ap_import_batches', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  direction: text('direction').notNull(),
  ownEntityId: text('own_entity_id').notNull().references(() => ownEntities.id),
  currency: text('currency').notNull(),
  cutoffDate: date('cutoff_date').notNull(),
  fileName: text('file_name').notNull(),
  fileSha256: text('file_sha256').notNull(),
  status: text('status').notNull().default('committed'),
  summary: jsonb('summary').$type<Record<string, unknown>>().notNull().default({}),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  revertedByAuthUserId: text('reverted_by_auth_user_id'),
  revertedAt: timestamp('reverted_at', { withTimezone: true }),
  revertReason: text('revert_reason'),
  ...timestamps,
}, (table) => [
  index('idx_ar_ap_import_batches_sha256').on(table.fileSha256),
  check('chk_ar_ap_import_batches_direction', sql`${table.direction} in ('receivable', 'payable')`),
  check('chk_ar_ap_import_batches_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_ar_ap_import_batches_status', sql`${table.status} in ('committed', 'reverted')`),
])

export const arApStatements = pgTable('ar_ap_statements', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  direction: text('direction').notNull(),
  ownEntityId: text('own_entity_id').notNull().references(() => ownEntities.id),
  partyId: text('party_id').notNull().references(() => parties.id),
  customerTitleId: text('customer_title_id').references(() => customerTitles.id),
  currency: text('currency').notNull(),
  periodStart: date('period_start').notNull(),
  periodEnd: date('period_end').notNull(),
  dueDate: date('due_date'),
  dueDateBasis: text('due_date_basis'),
  status: text('status').notNull().default('draft'),
  currentRevision: integer('current_revision').notNull().default(0),
  confirmedGrossAmount: numeric('confirmed_gross_amount', { precision: 18, scale: 2 }),
  invoicedAmount: numeric('invoiced_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  settledAmount: numeric('settled_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  statementDocumentId: text('statement_document_id').references(() => documents.id),
  notes: text('notes').notNull().default(''),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  confirmedByAuthUserId: text('confirmed_by_auth_user_id'),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
  ...timestamps,
}, (table) => [
  index('idx_ar_ap_statements_scope').on(table.direction, table.ownEntityId, table.partyId, table.currency, table.status),
  index('idx_ar_ap_statements_period').on(table.periodStart, table.periodEnd),
  check('chk_ar_ap_statements_direction', sql`${table.direction} in ('receivable', 'payable')`),
  check('chk_ar_ap_statements_currency', sql`${table.currency} in ('CNY', 'USD', 'HKD', 'EUR')`),
  check('chk_ar_ap_statements_dates', sql`${table.periodEnd} >= ${table.periodStart}`),
  check('chk_ar_ap_statements_status', sql`${table.status} in ('draft', 'under_review', 'confirmed', 'reopened', 'voided')`),
  check('chk_ar_ap_statements_revision', sql`${table.currentRevision} >= 0`),
  check('chk_ar_ap_statements_invoiced', sql`${table.invoicedAmount} >= 0`),
  check('chk_ar_ap_statements_settled', sql`${table.settledAmount} >= 0`),
])

export const arApStatementRevisions = pgTable('ar_ap_statement_revisions', {
  id: text('id').primaryKey(),
  statementId: text('statement_id').notNull().references(() => arApStatements.id, { onDelete: 'cascade' }),
  revisionNumber: integer('revision_number').notNull(),
  totalConfirmedAmount: numeric('total_confirmed_amount', { precision: 18, scale: 2 }).notNull(),
  reason: text('reason').notNull().default(''),
  confirmedByAuthUserId: text('confirmed_by_auth_user_id').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  confirmedAt: timestamp('confirmed_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_ar_ap_statement_revisions_ver').on(table.statementId, table.revisionNumber),
  uniqueIndex('uq_ar_ap_statement_revisions_idem').on(table.statementId, table.idempotencyKey),
  check('chk_ar_ap_statement_revisions_num', sql`${table.revisionNumber} >= 1`),
])

export const arApStatementLines = pgTable('ar_ap_statement_lines', {
  id: text('id').primaryKey(),
  statementId: text('statement_id').notNull().references(() => arApStatements.id, { onDelete: 'cascade' }),
  revisionNumber: integer('revision_number').notNull().default(0),
  isActiveHead: boolean('is_active_head').notNull().default(true),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id').notNull(),
  canonicalSourceKey: text('canonical_source_key'),
  legalContractId: text('legal_contract_id').references(() => legalContracts.id),
  dealId: text('deal_id').references(() => tradeDeals.id),
  settledQuantity: numeric('settled_quantity', { precision: 18, scale: 3 }),
  quantityUnit: text('quantity_unit'),
  unitPrice: numeric('unit_price', { precision: 18, scale: 6 }),
  systemEstimatedAmount: numeric('system_estimated_amount', { precision: 18, scale: 2 }).notNull(),
  adjustmentAmount: numeric('adjustment_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  adjustmentReason: text('adjustment_reason').notNull().default(''),
  confirmedLineAmount: numeric('confirmed_line_amount', { precision: 18, scale: 2 }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_ar_ap_statement_active_source').on(table.sourceType, table.sourceId).where(sql`${table.isActiveHead}`),
  uniqueIndex('uq_ar_ap_statement_active_canonical_source').on(table.canonicalSourceKey).where(sql`${table.isActiveHead} and ${table.canonicalSourceKey} is not null`),
  index('idx_ar_ap_statement_lines_statement').on(table.statementId, table.revisionNumber),
  index('idx_ar_ap_statement_lines_source').on(table.sourceType, table.sourceId),
  check('chk_ar_ap_statement_lines_source_type', sql`${table.sourceType} in ('execution_sale', 'execution_purchase', 'freight_order', 'other_cost_entry', 'other_cost_item', 'contract_amount_item')`),
  check('chk_ar_ap_statement_lines_revision', sql`${table.revisionNumber} >= 0`),
])

export const arApInvoices = pgTable('ar_ap_invoices', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  direction: text('direction').notNull(),
  invoiceNature: text('invoice_nature').notNull().default('normal'),
  originalInvoiceId: text('original_invoice_id'),
  invoiceKind: text('invoice_kind').notNull(),
  invoiceCode: text('invoice_code'),
  invoiceNumber: text('invoice_number').notNull(),
  domesticUniqueKey: text('domestic_unique_key'),
  overseasUniqueKey: text('overseas_unique_key'),
  issueDate: date('issue_date'),
  issueDateStatus: text('issue_date_status').notNull().default('confirmed'),
  dueDate: date('due_date'),
  ownEntityId: text('own_entity_id').notNull().references(() => ownEntities.id),
  partyId: text('party_id').notNull().references(() => parties.id),
  customerTitleId: text('customer_title_id').references(() => customerTitles.id),
  currency: text('currency').notNull(),
  taxExclusiveAmount: numeric('tax_exclusive_amount', { precision: 18, scale: 2 }),
  taxAmount: numeric('tax_amount', { precision: 18, scale: 2 }),
  taxRate: numeric('tax_rate', { precision: 5, scale: 2 }),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }),
  totalAmountStatus: text('total_amount_status').notNull().default('confirmed'),
  importedAllocatedSum: numeric('imported_allocated_sum', { precision: 18, scale: 2 }),
  allocatedAmount: numeric('allocated_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  settledAmount: numeric('settled_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  status: text('status').notNull().default('posted'),
  isLive: boolean('is_live').notNull().default(true),
  sourceChannel: text('source_channel').notNull(),
  pactaSubmissionId: text('pacta_submission_id'),
  openingBatchId: text('opening_batch_id').references(() => arApImportBatches.id),
  folioFileId: text('folio_file_id'),
  documentId: text('document_id').references(() => documents.id),
  recognitionSnapshot: jsonb('recognition_snapshot').$type<Record<string, unknown> | null>(),
  notes: text('notes').notNull().default(''),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  voidReason: text('void_reason'),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidedByAuthUserId: text('voided_by_auth_user_id'),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  ...timestamps,
}, (table) => [
  uniqueIndex('uq_ar_ap_invoices_domestic_live').on(table.domesticUniqueKey).where(sql`${table.domesticUniqueKey} is not null`),
  uniqueIndex('uq_ar_ap_invoices_overseas_live').on(table.overseasUniqueKey).where(sql`${table.overseasUniqueKey} is not null`),
  uniqueIndex('uq_ar_ap_invoices_pacta_submission').on(table.pactaSubmissionId).where(sql`${table.pactaSubmissionId} is not null`),
  index('idx_ar_ap_invoices_scope').on(table.direction, table.ownEntityId, table.partyId, table.currency, table.status),
  index('idx_ar_ap_invoices_opening_batch').on(table.openingBatchId),
  index('idx_ar_ap_invoices_original_invoice').on(table.originalInvoiceId),
])

export const arApInvoiceItems = pgTable('ar_ap_invoice_items', {
  id: text('id').primaryKey(),
  invoiceId: text('invoice_id').notNull().references(() => arApInvoices.id, { onDelete: 'cascade' }),
  lineNo: integer('line_no').notNull(),
  itemName: text('item_name').notNull(),
  specification: text('specification'),
  unit: text('unit'),
  quantity: numeric('quantity', { precision: 18, scale: 4 }),
  unitPrice: numeric('unit_price', { precision: 18, scale: 6 }),
  amount: numeric('amount', { precision: 18, scale: 2 }),
  taxRate: numeric('tax_rate', { precision: 5, scale: 2 }),
  taxAmount: numeric('tax_amount', { precision: 18, scale: 2 }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [index('idx_ar_ap_invoice_items_invoice').on(table.invoiceId, table.lineNo)])

export const arApInvoiceAllocations = pgTable('ar_ap_invoice_allocations', {
  id: text('id').primaryKey(),
  invoiceId: text('invoice_id').notNull().references(() => arApInvoices.id, { onDelete: 'cascade' }),
  allocationMode: text('allocation_mode').notNull(),
  statementId: text('statement_id').references(() => arApStatements.id),
  statementLineId: text('statement_line_id').references(() => arApStatementLines.id),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  legalContractId: text('legal_contract_id').references(() => legalContracts.id),
  allocatedAmount: numeric('allocated_amount', { precision: 18, scale: 2 }).notNull(),
  isActive: boolean('is_active').notNull().default(true),
  supersededById: text('superseded_by_id'),
  openingBatchId: text('opening_batch_id').references(() => arApImportBatches.id),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_ar_ap_invoice_allocations_invoice').on(table.invoiceId, table.isActive),
  index('idx_ar_ap_invoice_allocations_source').on(table.sourceType, table.sourceId, table.isActive),
  index('idx_ar_ap_invoice_allocations_contract').on(table.legalContractId, table.isActive),
  index('idx_ar_ap_invoice_allocations_statement').on(table.statementId, table.isActive),
])

export const arApPayments = pgTable('ar_ap_payments', {
  id: text('id').primaryKey(),
  code: text('code').notNull().unique(),
  direction: text('direction').notNull(),
  paymentKind: text('payment_kind').notNull().default('regular'),
  originalPaymentId: text('original_payment_id'),
  paymentDate: date('payment_date').notNull(),
  ownEntityId: text('own_entity_id').notNull().references(() => ownEntities.id),
  partyId: text('party_id').notNull().references(() => parties.id),
  currency: text('currency').notNull(),
  totalAmount: numeric('total_amount', { precision: 18, scale: 2 }).notNull(),
  allocatedAmount: numeric('allocated_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  refundedAmount: numeric('refunded_amount', { precision: 18, scale: 2 }).notNull().default('0'),
  prelinkedContractId: text('prelinked_contract_id').references(() => legalContracts.id),
  paymentMethod: text('payment_method').notNull().default('bank_transfer'),
  bankReference: text('bank_reference').notNull().default(''),
  folioFileId: text('folio_file_id'),
  status: text('status').notNull().default('unallocated'),
  sourceChannel: text('source_channel').notNull().default('manual'),
  openingBatchId: text('opening_batch_id').references(() => arApImportBatches.id),
  notes: text('notes').notNull().default(''),
  idempotencyKey: text('idempotency_key').notNull().unique(),
  voidReason: text('void_reason'),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidedByAuthUserId: text('voided_by_auth_user_id'),
  createdByAuthUserId: text('created_by_auth_user_id').notNull(),
  ...timestamps,
}, (table) => [
  index('idx_ar_ap_payments_scope').on(table.direction, table.ownEntityId, table.partyId, table.currency, table.status),
  index('idx_ar_ap_payments_opening_batch').on(table.openingBatchId),
])

export const arApPaymentAllocations = pgTable('ar_ap_payment_allocations', {
  id: text('id').primaryKey(),
  paymentId: text('payment_id').notNull().references(() => arApPayments.id, { onDelete: 'cascade' }),
  targetKind: text('target_kind').notNull(),
  entryKind: text('entry_kind').notNull().default('settlement'),
  invoiceId: text('invoice_id').references(() => arApInvoices.id),
  statementId: text('statement_id').references(() => arApStatements.id),
  sourceType: text('source_type'),
  sourceId: text('source_id'),
  targetPaymentId: text('target_payment_id').references(() => arApPayments.id),
  targetAllocationId: text('target_allocation_id'),
  transferredToAllocationId: text('transferred_to_allocation_id'),
  explicitSourceBreakdown: jsonb('explicit_source_breakdown').$type<Array<{ sourceType: string; sourceId: string; amount: string }> | null>(),
  openingSettlementStatus: text('opening_settlement_status').notNull().default('confirmed'),
  allocatedAmount: numeric('allocated_amount', { precision: 18, scale: 2 }).notNull(),
  effectiveDate: date('effective_date').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  openingBatchId: text('opening_batch_id').references(() => arApImportBatches.id),
  voidReason: text('void_reason'),
  voidedAt: timestamp('voided_at', { withTimezone: true }),
  voidedByAuthUserId: text('voided_by_auth_user_id'),
  reverseEffectiveDate: date('reverse_effective_date'),
  allocatedByAuthUserId: text('allocated_by_auth_user_id').notNull(),
  allocatedAt: timestamp('allocated_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index('idx_ar_ap_payment_allocations_payment').on(table.paymentId, table.isActive),
  index('idx_ar_ap_payment_allocations_invoice').on(table.invoiceId, table.isActive),
  index('idx_ar_ap_payment_allocations_source').on(table.sourceType, table.sourceId, table.isActive),
  index('idx_ar_ap_payment_allocations_statement').on(table.statementId, table.isActive),
])

export const arApImportRowIdentities = pgTable('ar_ap_import_row_identities', {
  id: text('id').primaryKey(),
  batchId: text('batch_id').notNull().references(() => arApImportBatches.id, { onDelete: 'cascade' }),
  identityKey: text('identity_key').notNull(),
  erpDocNo: text('erp_doc_no').notNull(),
  lineKey: text('line_key').notNull(),
  invoiceNumber: text('invoice_number'),
  sourceType: text('source_type').notNull(),
  sourceId: text('source_id').notNull(),
  isActive: boolean('is_active').notNull().default(true),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex('uq_ar_ap_import_row_identities_active').on(table.identityKey).where(sql`${table.isActive}`),
  index('idx_ar_ap_import_row_identities_batch').on(table.batchId),
])

export const arApIdempotencyKeys = pgTable('ar_ap_idempotency_keys', {
  scope: text('scope').notNull(),
  idempotencyKey: text('idempotency_key').notNull(),
  actorAuthUserId: text('actor_auth_user_id').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  responseJson: jsonb('response_json').$type<Record<string, unknown>>().notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
}, (table) => [primaryKey({ columns: [table.scope, table.idempotencyKey] })])
