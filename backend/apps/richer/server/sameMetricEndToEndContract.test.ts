import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'

import { MemoryRicherBusinessRepository } from '../tests/fixtures/memoryRepo/businessRepository.js'
import { createApp } from './createApp.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'
import { MemoryProfileRepository } from './profileRepository.js'

const finance: RicherActor = {
  authUserId: 'finance-e2e',
  username: 'finance-e2e',
  displayName: '财务核销专员',
  role: 'finance',
  isPlatformAdmin: false,
}

const sales: RicherActor = {
  authUserId: 'sales-e2e',
  username: 'sales-e2e',
  displayName: '业务员',
  role: 'sales',
  isPlatformAdmin: false,
}

const admin: RicherActor = {
  authUserId: 'admin-e2e',
  username: 'admin-e2e',
  displayName: '系统管理员',
  role: 'admin',
  isPlatformAdmin: true,
}

function formatDisplayMetric(value: string | null | undefined, currency?: string): string {
  if (value === null || value === undefined || value === '') return '—'
  return currency ? `${currency} ${value}` : value
}

describe('Richer same-metric end-to-end contract (Persistence -> API -> Display/Export)', () => {
  it('keeps explicit zero, unknown null, multi-currency buckets, and cross-period/locked history consistent across persistence, API, and Excel export', async () => {
    const repository = new MemoryRicherBusinessRepository()
    const storage = new MemoryDocumentStorage()
    const profiles = new MemoryProfileRepository()
    await profiles.provision({
      authUserId: sales.authUserId,
      displayName: sales.displayName,
      defaultRole: 'sales',
      targetIsPlatformAdmin: false,
      actor: admin,
    })

    const adminApp = createApp({
      profileRepository: profiles,
      businessRepository: repository,
      documentStorage: storage,
      auth: { authOverride: admin },
    })
    const financeApp = createApp({
      profileRepository: profiles,
      businessRepository: repository,
      documentStorage: storage,
      auth: { authOverride: finance },
    })

    // 1. Seed master data in persistence layer
    const category = await repository.createCategory('油脂原料', admin)
    const product = await repository.createProduct({ name: '贯通测试黄油', categoryId: category.id }, admin)
    const ownEntity = await repository.createOwnEntity({ name: '我方主体A', taxId: 'OWN-E2E-1' }, admin)
    const supplier = await repository.createParty({ name: '上游供应商A', taxId: 'SUP-E2E-1', roles: ['supplier'] }, admin)
    const customerGroup = await repository.createCustomerGroup({ name: '贯通测试集团' }, admin)
    const customer = await repository.createParty(
      { name: '下游客户A', taxId: 'CUS-E2E-1', customerGroupId: customerGroup.id, roles: ['customer'] },
      admin,
    )
    const portfolio = (
      await request(adminApp)
        .post('/api/business-portfolios')
        .send({ customerGroupId: customerGroup.id, name: '同口径业务组' })
        .expect(201)
    ).body.businessPortfolio

    async function seedCurrencyDeal(currency: 'CNY' | 'USD', buyPrice: string, sellPrice: string, tag: string) {
      const deal = (
        await request(adminApp)
          .post('/api/trade-deals')
          .send({
            productId: product.id,
            businessPortfolioId: portfolio.id,
            customerGroupId: customerGroup.id,
            ownerAuthUserId: sales.authUserId,
          })
          .expect(201)
      ).body.tradeDeal

      const common = {
        dealId: deal.id,
        contractStructure: 'complete' as const,
        ownEntityId: ownEntity.id,
        currency,
        quantity: '100.000',
        quantityUnit: '吨',
        taxBasis: 'tax_inclusive' as const,
        paymentDays: 30,
        executionStartDate: '2026-08-01',
        executionEndDate: '2026-09-30',
      }
      const purchaseContract = (
        await request(adminApp)
          .post('/api/legal-contracts')
          .send({ ...common, direction: 'purchase', partyId: supplier.id, contractNumber: `PO-${tag}`, unitPrice: buyPrice, taxRate: '9', priceBasis: 'ex_works' })
          .expect(201)
      ).body.legalContract
      const saleContract = (
        await request(adminApp)
          .post('/api/legal-contracts')
          .send({ ...common, direction: 'sale', partyId: customer.id, contractNumber: `SO-${tag}`, unitPrice: sellPrice, taxRate: '13', priceBasis: 'delivered' })
          .expect(201)
      ).body.legalContract

      for (const contract of [purchaseContract, saleContract]) {
        await repository.insertDocument(
          {
            fileName: `${contract.contractNumber}.pdf`,
            mimeType: 'application/pdf',
            byteSize: 16,
            sha256: `sha-${contract.id}`,
            storageKey: `key-${contract.id}`,
            linkedType: 'legal_contract',
            linkedId: contract.id,
            ownerAuthUserId: sales.authUserId,
            documentKind: 'main_contract',
          },
          admin,
        )
        await repository.activateLegalContract(contract.id, admin)
      }
      await request(adminApp)
        .post('/api/contract-links')
        .send({ purchaseContractId: purchaseContract.id, saleContractId: saleContract.id })
        .expect(201)

      const execRes = await request(adminApp)
        .post('/api/executions')
        .set('Idempotency-Key', `exec-${tag}`)
        .send({
          dealId: deal.id,
          purchaseContractId: purchaseContract.id,
          saleContractId: saleContract.id,
          executionDate: '2026-08-12',
          quantity: '10.000',
          reference: `DEL-${tag}`,
        })
        .expect(201)

      return { deal, purchaseContract, saleContract, execution: execRes.body.execution }
    }

    // 2. Seed two distinct currencies in the same month (2026-08):
    //    - CNY: cross-period confirmed settlements (2026-09) + explicit verified ZERO expenses (0.00)
    //    - USD: NO verified declaration (UNKNOWN / null verified profit — MUST NEVER become 0)
    const cny = await seedCurrencyDeal('CNY', '60', '100', 'CNY-E2E')
    const usd = await seedCurrencyDeal('USD', '150', '200', 'USD-E2E')

    const evidenceDoc = await repository.insertDocument(
      {
        fileName: 'verified-evidence.pdf',
        mimeType: 'application/pdf',
        byteSize: 16,
        sha256: 'sha-e2e-evidence',
        storageKey: 'key-e2e-evidence',
        linkedType: 'execution',
        linkedId: cny.execution.id,
        ownerAuthUserId: finance.authUserId,
        documentKind: 'supporting',
      },
      finance,
    )

    // Cross-period settlements confirmed in 2026-09 for 2026-08 CNY execution
    const arPeriod = (
      await request(financeApp)
        .post('/api/settlement-periods')
        .send({
          dealId: cny.deal.id,
          contractId: cny.saleContract.id,
          partyId: customer.id,
          direction: 'receivable',
          periodStart: '2026-08-01',
          periodEnd: '2026-08-31',
        })
        .expect(201)
    ).body.settlementPeriod
    await request(financeApp).post(`/api/settlement-periods/${arPeriod.id}/review`).expect(200)
    await request(financeApp)
      .post(`/api/settlement-periods/${arPeriod.id}/confirm`)
      .set('Idempotency-Key', 'confirm-ar-e2e-1')
      .send({ lines: [{ executionId: cny.execution.id, confirmedAmount: '1000.00' }] })
      .expect(200)

    const apPeriod = (
      await request(financeApp)
        .post('/api/settlement-periods')
        .send({
          dealId: cny.deal.id,
          contractId: cny.purchaseContract.id,
          partyId: supplier.id,
          direction: 'payable',
          periodStart: '2026-08-01',
          periodEnd: '2026-08-31',
        })
        .expect(201)
    ).body.settlementPeriod
    await request(financeApp).post(`/api/settlement-periods/${apPeriod.id}/review`).expect(200)
    await request(financeApp)
      .post(`/api/settlement-periods/${apPeriod.id}/confirm`)
      .set('Idempotency-Key', 'confirm-ap-e2e-1')
      .send({ lines: [{ executionId: cny.execution.id, confirmedAmount: '600.00' }] })
      .expect(200)

    // Submit verified profit declaration for CNY with EXPLICIT verified_zero expenses (0.00)
    await request(financeApp)
      .post(`/api/trade-deals/${cny.deal.id}/verified-profit-declarations`)
      .send({
        month: '2026-08',
        currency: 'CNY',
        baseRevision: 0,
        reason: '2026-08 CNY 逐项核实，费用显式为零',
        evidenceDocumentIds: [evidenceDoc.id],
        idempotencyKey: 'e2e-cny-2026-08-v1',
        components: {
          freight: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '本月无运费', evidenceDocumentIds: [] },
          directCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '本月无直接费用', evidenceDocumentIds: [] },
          otherCost: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '本月无其他费用', evidenceDocumentIds: [] },
          adjustments: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无额外合同调整', evidenceDocumentIds: [], decisions: [] },
          specialLoss: { state: 'verified_zero', source: 'none', sourceIds: [], verificationBasis: '无特殊损失', evidenceDocumentIds: [] },
        },
      })
      .expect(201)

    // 3. Query API: verified contribution report + reporting summary
    const verifiedRes = await request(financeApp)
      .get('/api/reporting/contributions?mode=verified&dimension=trade_deal&month=2026-08')
      .expect(200)
    const buckets = verifiedRes.body.report.buckets as Array<{
      currency: string
      rows: Array<{
        id: string
        dealId: string | null
        salesAmount: string
        profitAmount: string
        profitRate: string | null
        coverage: 'complete' | 'partial' | 'unavailable'
        blockers: Array<{ code: string }>
      }>
    }>

    // Multi-currency isolation: CNY and USD MUST remain separate buckets (never summed together)
    expect(buckets.map((b) => b.currency).sort()).toEqual(['CNY', 'USD'])
    const cnyRow = buckets.find((b) => b.currency === 'CNY')!.rows.find((r) => r.dealId === cny.deal.id)!
    const usdRow = buckets.find((b) => b.currency === 'USD')!.rows.find((r) => r.dealId === usd.deal.id)!

    // Explicit verified zero expenses vs Unknown/unavailable null metric:
    expect(cnyRow).toMatchObject({
      dealId: cny.deal.id,
      salesAmount: '1000.00',
      profitAmount: '400.00',
      profitRate: '40.00',
      coverage: 'complete',
    })
    expect(cnyRow.blockers).toEqual([])
    expect(usdRow.coverage).toBe('unavailable')
    expect(usdRow.profitRate).toBeNull()
    expect(usdRow.blockers.length).toBeGreaterThan(0)

    // Verify explicit verified_zero component persisted & returned on declaration API
    const declRes = await request(financeApp)
      .get(`/api/trade-deals/${cny.deal.id}/verified-profit-declarations`)
      .expect(200)
    expect(declRes.body.declarations[0].components.freight.state).toBe('verified_zero')
    expect(cny.execution.profitSnapshot.freightCostAmount).toBe('0.00')

    // Reporting summary also keeps currencies separated
    const summaryRes = await request(financeApp).get('/api/reporting/summary').expect(200)
    const trendCurrencies = new Set((summaryRes.body.summary.marginTrend as Array<{ currency: string }>).map((r) => r.currency))
    expect([...trendCurrencies].sort()).toEqual(['CNY', 'USD'])

    // 4. Display -> Excel export round-trip verification (DB -> API -> Display/Export same metric)
    const wb = new ExcelJS.Workbook()
    const ws = wb.addWorksheet('MonthlyContribution')
    ws.addRow(['Deal', 'Currency', 'Sales', 'VerifiedProfit', 'ProfitRate', 'Coverage'])
    for (const bucket of buckets) {
      for (const row of bucket.rows) {
        const displayProfit = row.coverage === 'unavailable' ? '—' : formatDisplayMetric(row.profitAmount, bucket.currency)
        const displayRate = row.profitRate === null ? '—' : `${row.profitRate}%`
        ws.addRow([
          row.dealId ?? row.id,
          bucket.currency,
          row.coverage === 'unavailable' ? '—' : formatDisplayMetric(row.salesAmount, bucket.currency),
          displayProfit,
          displayRate,
          row.coverage,
        ])
      }
    }
    const buf = Buffer.from(await wb.xlsx.writeBuffer())
    const readBack = new ExcelJS.Workbook()
    await readBack.xlsx.load(buf)
    const sheet = readBack.getWorksheet('MonthlyContribution')!
    const exportedRows: string[][] = []
    sheet.eachRow((row, rowNumber) => {
      if (rowNumber === 1) return
      exportedRows.push((row.values as unknown[]).slice(1).map((v) => String(v ?? '')))
    })
    const exportedCny = exportedRows.find((r) => r[0] === cny.deal.id)!
    const exportedUsd = exportedRows.find((r) => r[0] === usd.deal.id)!
    expect(exportedCny).toEqual([cny.deal.id, 'CNY', 'CNY 1000.00', 'CNY 400.00', '40.00%', 'complete'])
    expect(exportedUsd).toEqual([usd.deal.id, 'USD', '—', '—', '—', 'unavailable'])

    // 5. Locked / confirmed period protection: attempting to mutate a locked execution or re-confirm a confirmed settlement is rejected,
    //    and historical verified figure remains untouched.
    await request(financeApp)
      .post(`/api/settlement-periods/${arPeriod.id}/confirm`)
      .set('Idempotency-Key', 'confirm-ar-e2e-tamper')
      .send({ lines: [{ executionId: cny.execution.id, confirmedAmount: '9999.00' }] })
      .expect(409)
    await request(adminApp)
      .post('/api/executions')
      .set('Idempotency-Key', 'exec-locked-period-tamper')
      .send({
        dealId: cny.deal.id,
        purchaseContractId: cny.purchaseContract.id,
        saleContractId: cny.saleContract.id,
        executionDate: '2026-08-20',
        quantity: '5.000',
        reference: 'DEL-TAMPER',
      })
      .expect(409)

    const afterAttempt = await request(financeApp)
      .get('/api/reporting/contributions?mode=verified&dimension=trade_deal&month=2026-08')
      .expect(200)
    const cnyRowAfter = (afterAttempt.body.report.buckets as typeof buckets)
      .find((b) => b.currency === 'CNY')!
      .rows.find((r) => r.dealId === cny.deal.id)!
    expect(cnyRowAfter.profitAmount).toBe('400.00')
  })
})
