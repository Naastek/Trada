/**
 * Prepares isolated, non-production data for the Richer workspace-redesign
 * acceptance session. It deliberately refuses any database except the local
 * `richer_ux_demo` instance on port 15432.
 *
 * It does not create PassAuth accounts or passwords. The generated manifest
 * contains fixed non-secret authUserIds for the local PassAuth coordinator to
 * provision and grant. Keeping account creation outside this script prevents
 * the Richer fixture from acquiring a platform/auth data boundary.
 */
import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'

import { FileDocumentStorage, type DocumentStorage } from '../server/documentStorage.js'
import { PostgresRicherBusinessRepository } from '../server/postgresBusinessRepository.js'
import { PostgresProfileRepository } from '../server/profileRepository.js'
import type { ContractEvidenceDocumentInput, ContractMainDocumentInput } from '../server/businessRepository.js'
import type { Currency, RicherActor } from '../server/domain.js'

const DEMO_PREFIX = 'RICHER-UX-DEMO'
const DATABASE_NAME = 'richer_ux_demo'
const DATABASE_USER = 'richer_ux_demo'
const DATABASE_PORT = '15432'
const DEMO_ROOT = path.resolve(process.env.RICHER_UX_DEMO_ROOT ?? '/private/tmp/richer-ux-demo')
const MANIFEST_PATH = path.join(DEMO_ROOT, 'actors.json')
function createSyntheticPdfBase64() {
  const content = 'BT\n/F1 18 Tf\n72 760 Td\n(Richer UX demo evidence) Tj\n0 -30 Td\n/F1 11 Tf\n(Synthetic local-only contract or expense evidence.) Tj\nET\n'
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(content, 'utf8')} >>\nstream\n${content}endstream`,
  ]
  let pdf = '%PDF-1.4\n% RICHER-UX-DEMO\n'
  const offsets = [0]
  for (const [index, object] of objects.entries()) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'))
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`
  }
  const xrefOffset = Buffer.byteLength(pdf, 'utf8')
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  pdf += offsets.slice(1).map(offset => `${String(offset).padStart(10, '0')} 00000 n \n`).join('')
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return Buffer.from(pdf, 'utf8').toString('base64')
}

const PDF_BASE64 = createSyntheticPdfBase64()

type DemoActors = {
  admin: RicherActor
  finance: RicherActor
  sales: RicherActor
  unprovisionedAuthUserId: string
}

let actors: DemoActors

function fail(message: string): never { throw new Error(`[${DEMO_PREFIX}] ${message}`) }

async function assertDemoEnvironment() {
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? 'development')) fail('NODE_ENV 只能是 development 或 test')
  if (process.env.RICHER_UX_DEMO_WRITE !== 'yes') fail('需要显式设置 RICHER_UX_DEMO_WRITE=yes 才会写入演示库')
  let urlText = process.env.RICHER_UX_DEMO_DATABASE_URL?.trim()
  if (!urlText) {
    try {
      const connection = JSON.parse(await readFile(path.join(DEMO_ROOT, 'connection.json'), 'utf8')) as { databaseUrl?: unknown }
      if (typeof connection.databaseUrl === 'string') urlText = connection.databaseUrl
    } catch { /* The explicit environment variable remains available for CI. */ }
  }
  if (!urlText) fail('缺少 RICHER_UX_DEMO_DATABASE_URL')
  const url = new URL(urlText)
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) fail('演示库必须是 PostgreSQL URL')
  if (!['127.0.0.1', 'localhost'].includes(url.hostname) || url.port !== DATABASE_PORT) fail(`演示库只能是 127.0.0.1:${DATABASE_PORT}`)
  if (decodeURIComponent(url.pathname.slice(1)) !== DATABASE_NAME || decodeURIComponent(url.username) !== DATABASE_USER) fail(`演示库身份必须是 ${DATABASE_USER}@${DATABASE_NAME}`)
  if (!DEMO_ROOT.startsWith('/private/tmp/richer-ux-demo')) fail('RICHER_UX_DEMO_ROOT 只能位于 /private/tmp/richer-ux-demo 下')
  return urlText
}

async function loadDemoActors(): Promise<DemoActors> {
  const actorPath = path.join(DEMO_ROOT, 'passauth', 'actors.json')
  let value: unknown
  try { value = JSON.parse(await readFile(actorPath, 'utf8')) } catch { fail(`缺少 ${actorPath}；请先运行专用 PassAuth fixture`) }
  if (!value || typeof value !== 'object') fail('PassAuth actor manifest 无效')
  const record = value as Record<string, unknown>
  const actor = (key: 'admin' | 'finance' | 'sales', role: RicherActor['role']) => {
    const candidate = record[key]
    if (!candidate || typeof candidate !== 'object') fail(`PassAuth actor manifest 缺少 ${key}`)
    const fields = candidate as Record<string, unknown>
    if (typeof fields.authUserId !== 'string' || typeof fields.username !== 'string' || typeof fields.displayName !== 'string') fail(`PassAuth actor manifest 的 ${key} 无效`)
    return { authUserId: fields.authUserId, username: fields.username, displayName: fields.displayName, role, isPlatformAdmin: key === 'admin' }
  }
  if (typeof record.unprovisionedAuthUserId !== 'string') fail('PassAuth actor manifest 缺少无授权账号')
  return { admin: actor('admin', 'admin'), finance: actor('finance', 'finance'), sales: actor('sales', 'sales'), unprovisionedAuthUserId: record.unprovisionedAuthUserId }
}

async function saveEvidence(storage: DocumentStorage, name: string, documentKind: ContractEvidenceDocumentInput['documentKind']): Promise<ContractEvidenceDocumentInput> {
  const stored = await storage.save({ base64: PDF_BASE64, mimeType: 'application/pdf' })
  return { fileName: name, mimeType: 'application/pdf', documentKind, ...stored }
}

async function addMainDocument(repository: PostgresRicherBusinessRepository, storage: DocumentStorage, contractId: string, fileName: string, actor: RicherActor) {
  const evidence = await saveEvidence(storage, fileName, 'main_contract')
  const input: ContractMainDocumentInput = { ...evidence, documentKind: 'main_contract' }
  await repository.insertDocument({ ...input, linkedType: 'legal_contract', linkedId: contractId, ownerAuthUserId: actor.authUserId }, actor)
}

type ContractPairInput = { dealId: string; customerId: string; supplierId: string; ownEntityId: string; productId: string; code: string; purchaseUnitPrice: string; saleUnitPrice: string; quantity: string; executionDate: string; owner: RicherActor }

async function createContractPair(repository: PostgresRicherBusinessRepository, storage: DocumentStorage, input: ContractPairInput) {
  const common = {
    dealId: input.dealId, productIds: [input.productId], contractStructure: 'complete' as const, ownEntityId: input.ownEntityId,
    currency: 'CNY' as Currency, quantity: input.quantity, quantityUnit: '箱', pricingMode: 'unit_price' as const,
    taxBasis: 'tax_inclusive' as const, taxRate: '13', paymentDays: 30,
    executionStartDate: '2026-09-01', executionEndDate: '2026-12-31', effectiveDate: '2026-09-01', expiryDate: '2026-12-31',
  }
  const purchase = await repository.createLegalContract({ ...common, direction: 'purchase', partyId: input.supplierId, contractNumber: `${input.code}-PO`, unitPrice: input.purchaseUnitPrice, priceBasis: 'ex_works' }, input.owner)
  const sale = await repository.createLegalContract({ ...common, direction: 'sale', partyId: input.customerId, contractNumber: `${input.code}-SO`, unitPrice: input.saleUnitPrice, priceBasis: 'delivered' }, input.owner)
  const link = await repository.createContractLink({ purchaseContractId: purchase.id, saleContractId: sale.id }, input.owner)
  await addMainDocument(repository, storage, purchase.id, `${input.code}-采购合同.pdf`, input.owner)
  await addMainDocument(repository, storage, sale.id, `${input.code}-销售合同.pdf`, input.owner)
  await repository.activateLegalContract(purchase.id, actors.finance)
  await repository.activateLegalContract(sale.id, actors.finance)
  const execution = await repository.createExecution({ dealId: input.dealId, purchaseContractId: purchase.id, saleContractId: sale.id, executionDate: input.executionDate, quantity: input.quantity, reference: `${DEMO_PREFIX}-${input.code}-执行`, idempotencyKey: randomUUID() }, input.owner)
  return { purchase, sale, link, execution }
}

async function confirmBothDirections(repository: PostgresRicherBusinessRepository, pair: Awaited<ReturnType<typeof createContractPair>>) {
  for (const [contractId, direction] of [[pair.purchase.id, 'payable'], [pair.sale.id, 'receivable']] as const) {
    const period = await repository.createSettlementPeriod({ dealId: pair.execution.dealId, contractId, direction, periodStart: '2026-09-01', periodEnd: '2026-09-30' }, actors.finance)
    await repository.markSettlementUnderReview(period.id, actors.finance)
    await repository.confirmSettlement(period.id, { idempotencyKey: randomUUID() }, actors.finance)
  }
}

async function main() {
  const databaseUrl = await assertDemoEnvironment()
  actors = await loadDemoActors()
  const storageRoot = path.join(DEMO_ROOT, 'richer-storage')
  const reset = process.env.RICHER_UX_DEMO_RESET === 'yes'
  if (reset) await rm(storageRoot, { recursive: true, force: true })
  await mkdir(storageRoot, { recursive: true, mode: 0o700 })
  await mkdir(path.join(DEMO_ROOT, 'passauth'), { recursive: true, mode: 0o700 })
  const pool = new pg.Pool({ connectionString: databaseUrl })
  try {
    if (reset) {
      await pool.query('drop schema if exists public cascade')
      await pool.query('create schema public')
      await pool.query('drop schema if exists drizzle cascade')
      await rm(MANIFEST_PATH, { force: true })
    }
    await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
    const existing = await pool.query<{ count: string }>('select count(*)::text as count from customer_groups')
    if (existing.rows[0]?.count !== '0') {
      const marker = await pool.query<{ count: string }>('select count(*)::text as count from customer_groups where name like $1', [`${DEMO_PREFIX}%`])
      if (marker.rows[0]?.count !== '0' && await fileExists(MANIFEST_PATH)) {
        console.log(`${DEMO_PREFIX}: 已准备，未写入任何数据`)
        return
      }
      fail('演示库不是空库或是一次未完成的准备；在该专用库上显式设置 RICHER_UX_DEMO_RESET=yes 后可重建演示数据')
    }

    const repository = new PostgresRicherBusinessRepository(pool)
    const profiles = new PostgresProfileRepository(pool)
    const storage = new FileDocumentStorage(storageRoot)
    for (const actor of [actors.admin, actors.finance, actors.sales]) {
      await profiles.provision({ authUserId: actor.authUserId, displayName: actor.displayName, defaultRole: actor.role, targetIsPlatformAdmin: actor.isPlatformAdmin, actor: actors.admin })
    }

    const food = await repository.createCategory(`${DEMO_PREFIX}｜食品`, actors.finance)
    const daily = await repository.createCategory(`${DEMO_PREFIX}｜日化`, actors.finance)
    const chips = await repository.createProduct({ name: `${DEMO_PREFIX}｜薯条`, categoryId: food.id, specification: '10 kg/箱' }, actors.finance)
    const detergent = await repository.createProduct({ name: `${DEMO_PREFIX}｜洗涤用品`, categoryId: daily.id, specification: '12 kg/箱' }, actors.finance)
    const ownEntity = await repository.createOwnEntity({ name: `${DEMO_PREFIX}｜示例贸易有限公司`, shortName: '演示贸易' }, actors.finance)
    const eastGroup = await repository.createCustomerGroup({ name: `${DEMO_PREFIX}｜华东客户集团` }, actors.finance)
    const southGroup = await repository.createCustomerGroup({ name: `${DEMO_PREFIX}｜华南客户集团` }, actors.finance)
    const eastRetail = await repository.createBusinessPortfolio({ customerGroupId: eastGroup.id, name: `${DEMO_PREFIX}｜华东零售业务组` }, actors.finance)
    const eastFoodservice = await repository.createBusinessPortfolio({ customerGroupId: eastGroup.id, name: `${DEMO_PREFIX}｜华东餐饮业务组` }, actors.finance)
    const southChannel = await repository.createBusinessPortfolio({ customerGroupId: southGroup.id, name: `${DEMO_PREFIX}｜华南渠道业务组` }, actors.finance)
    const eastCustomer = await repository.createParty({ name: `${DEMO_PREFIX}｜华东商超客户`, customerGroupId: eastGroup.id, roles: ['customer'] }, actors.finance)
    const southCustomer = await repository.createParty({ name: `${DEMO_PREFIX}｜华南渠道客户`, customerGroupId: southGroup.id, roles: ['customer'] }, actors.finance)
    const supplier = await repository.createParty({ name: `${DEMO_PREFIX}｜示例供应商`, roles: ['supplier'] }, actors.finance)
    const carrier = await repository.createParty({ name: `${DEMO_PREFIX}｜示例物流商`, roles: ['carrier'] }, actors.finance)

    const highMargin = await repository.createDeal({ productId: chips.id, businessPortfolioId: eastRetail.id, customerPartyId: eastCustomer.id, ownerAuthUserId: actors.sales.authUserId }, actors.sales)
    const thinMargin = await repository.createDeal({ productId: chips.id, businessPortfolioId: eastFoodservice.id, customerPartyId: eastCustomer.id, ownerAuthUserId: actors.sales.authUserId }, actors.sales)
    const loss = await repository.createDeal({ productId: detergent.id, businessPortfolioId: southChannel.id, customerPartyId: southCustomer.id, ownerAuthUserId: actors.sales.authUserId }, actors.sales)
    const attention = await repository.createDeal({ productId: detergent.id, businessPortfolioId: southChannel.id, customerPartyId: southCustomer.id, ownerAuthUserId: actors.sales.authUserId }, actors.sales)

    const highPair = await createContractPair(repository, storage, { dealId: highMargin.id, customerId: eastCustomer.id, supplierId: supplier.id, ownEntityId: ownEntity.id, productId: chips.id, code: 'EAST-RETAIL', purchaseUnitPrice: '80', saleUnitPrice: '120', quantity: '40', executionDate: '2026-09-03', owner: actors.sales })
    const thinPair = await createContractPair(repository, storage, { dealId: thinMargin.id, customerId: eastCustomer.id, supplierId: supplier.id, ownEntityId: ownEntity.id, productId: chips.id, code: 'EAST-FOOD', purchaseUnitPrice: '92', saleUnitPrice: '100', quantity: '30', executionDate: '2026-09-08', owner: actors.sales })
    const lossPair = await createContractPair(repository, storage, { dealId: loss.id, customerId: southCustomer.id, supplierId: supplier.id, ownEntityId: ownEntity.id, productId: detergent.id, code: 'SOUTH-LOSS', purchaseUnitPrice: '96', saleUnitPrice: '90', quantity: '20', executionDate: '2026-09-12', owner: actors.sales })
    await repository.createFreight({ carrierPartyId: carrier.id, reference: `${DEMO_PREFIX}-运费-华东零售`, amount: '900', borneBy: 'company', executionIds: [highPair.execution.id], idempotencyKey: randomUUID() }, actors.finance)
    const estimatedCost = await repository.createOtherCost(highPair.link.id, { costType: 'warehousing', label: `${DEMO_PREFIX}｜仓储费`, currency: 'CNY', entryType: 'estimate', amount: '400', occurredOn: '2026-09-04', expectedPaymentDate: '2026-09-20', idempotencyKey: randomUUID() }, actors.finance)
    await repository.reconcileOtherCost(estimatedCost.otherCost.id, { actualAmount: '360', occurredOn: '2026-09-18', expectedPaymentDate: '2026-09-20', notes: '演示实际仓储费用', idempotencyKey: randomUUID() }, actors.finance, await saveEvidence(storage, '华东零售仓储费凭证.pdf', 'supporting'))
    await repository.createOtherCost(lossPair.link.id, { costType: 'handling', label: `${DEMO_PREFIX}｜装卸费（待核实）`, currency: 'CNY', entryType: 'estimate', amount: '250', occurredOn: '2026-09-12', expectedPaymentDate: '2026-09-25', idempotencyKey: randomUUID() }, actors.finance)
    await repository.createContractAmountItem(highPair.sale.id, { executionId: highPair.execution.id, amountType: 'discount_refund', financialEffect: 'decrease_receivable', amount: '120', currency: 'CNY', occurredOn: '2026-09-19', expectedPaymentDate: '2026-10-01', status: 'confirmed', reason: '演示客户折让' }, actors.finance, await saveEvidence(storage, '华东零售折让确认凭证.pdf', 'supporting'))
    await confirmBothDirections(repository, highPair)
    await confirmBothDirections(repository, thinPair)
    const summary = await repository.reportingSummary(actors.finance)
    if (summary.executionCount !== 3 || summary.portfolio.length !== 3) fail('fixture 汇总校验失败')
    await writeFile(MANIFEST_PATH, `${JSON.stringify({ prefix: DEMO_PREFIX, database: { host: '127.0.0.1', port: Number(DATABASE_PORT), name: DATABASE_NAME, user: DATABASE_USER }, storageDir: path.join(DEMO_ROOT, 'richer-storage'), passauthDir: path.join(DEMO_ROOT, 'passauth'), preparedAt: new Date().toISOString(), deals: { highMargin: highMargin.id, thinMargin: thinMargin.id, loss: loss.id, attention: attention.id } }, null, 2)}\n`, { mode: 0o600 })
    console.log(`${DEMO_PREFIX}: 已准备 2 个客户集团、3 个业务组、4 个业务、3 条执行、2 组双向确认结算，以及预估/实际费用与亏损样例`)
    console.log(`${DEMO_PREFIX}: PassAuth 协调者可读取 ${MANIFEST_PATH} 中的非敏感 actor ID；密码由其运行时随机生成，不写入本脚本或 manifest`)
  } finally {
    await pool.end()
  }
}

async function fileExists(file: string) {
  try { await readFile(file); return true } catch { return false }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error)
  process.exitCode = 1
})
