// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { confirmActualPickupImport } from '../../server/modules/actualPickup/actualPickupXlsxService'
import type { Queryable } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

async function actualPickupWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('实际提货')
  sheet.addRow(['客户名称', '仓库名称', '产品名称', 'SKU 名称', '发货日期', '提货吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', 'SKU-001', '20260508', 1.6, '批量导入'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

type TransactionClientLike = Queryable & { connect: () => Promise<never>; release: () => void }
type ProductionLikePool = Queryable & { connect: () => Promise<TransactionClientLike> }

function productionLikePool(pool: Queryable): ProductionLikePool {
  const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
  return {
    query: connectable.query.bind(connectable),
    connect: async () => {
      const client = await connectable.connect()
      return new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'connect') {
            return async () => {
              throw new Error('nested connect attempted')
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as TransactionClientLike
    },
  }
}

describe('actual pickup xlsx import', () => {
  it('does not reconnect a transaction client while confirming filled pickup data', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-XLSX',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 10,
        balanceDate: '2026-05-08',
      })
      .expect(201)

    const result = await confirmActualPickupImport(productionLikePool(pool), 'USER-ADMIN', await actualPickupWorkbook())

    expect(result.summary).toMatchObject({
      importRows: 1,
      errorRows: 0,
    })
  })
})
