// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { requestJson } from '../../api/client'
import { CustomerPlanMatrixWorkspace } from './CustomerPlanMatrixWorkspace'
import { addMonthColumn, type CustomerPlanMatrixPayload } from './customerPlanMatrixModel'

vi.mock('../../api/client', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../api/client')>()
  return {
    ...actual,
    requestJson: vi.fn(),
    postJson: vi.fn(),
  }
})

const payloadFixture: CustomerPlanMatrixPayload = {
  today: '2026-12-01',
  currentMonth: '2026-12',
  permissions: { canReadPlans: true, canWritePlans: true },
  customer: { id: 'CUST-001', customerCode: 'CUST-001', customerName: '塔斯汀' },
  products: [
    {
      productId: 'SKU-001',
      productCode: 'SKU-001',
      productName: '紫维艺起酥油',
      productFamily: '起酥油',
      specification: '16kg/箱',
      packageUnit: '箱',
      boxWeightKg: '16',
      matrixVersion: 'ver-initial-1',
      nonMonthlyPlanCount: 0,
      lockedMonths: {},
      months: [
        addMonthColumn(2026, 12, 0),
        addMonthColumn(2026, 12, 1),
        addMonthColumn(2026, 12, 2),
      ],
      rows: [
        {
          warehouseId: 'WH-001',
          warehouseCode: 'WH-001',
          warehouseName: '上海仓',
          portName: '上海',
          cellsByMonth: {
            '2026-12': { boxQty: 500, qtyTon: '8.000' },
          },
        },
        {
          warehouseId: 'WH-002',
          warehouseCode: 'WH-002',
          warehouseName: '广州仓',
          portName: '广州',
          cellsByMonth: {},
        },
      ],
    },
  ],
  availableWarehouses: [],
}

describe('CustomerPlanMatrixWorkspace', () => {
  beforeEach(() => {
    vi.mocked(requestJson).mockReset()
    vi.mocked(requestJson).mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/customer-plan-matrix?customerId=')) {
        return payloadFixture
      }
      if (url.startsWith('/api/customer-plan-matrix/customers/') && init?.method === 'PUT') {
        return {
          customerId: 'CUST-001',
          productId: 'SKU-001',
          savedMonths: ['2026-12', '2027-01'],
          createdCount: 1,
          updatedCount: 1,
          deletedCount: 0,
          calculation: { calculationRunId: 'CALC-PLAN-1' },
        }
      }
      throw new Error(`Unexpected request: ${url}`)
    })
  })

  it('switches between ton and box, accepts Excel paste, and saves only changed months with expectedVersion', async () => {
    const user = userEvent.setup()
    const onSaved = vi.fn(async () => undefined)

    render(<CustomerPlanMatrixWorkspace customerId="CUST-001" canEdit onSaved={onSaved} />)

    const decInput = await screen.findByLabelText('上海仓 2026-12 计划（吨）')
    expect(decInput).toHaveValue('8')

    // Switch to box unit
    await user.click(screen.getByRole('radio', { name: '箱' }))
    const decBoxInput = screen.getByLabelText('上海仓 2026-12 计划（箱）')
    expect(decBoxInput).toHaveValue('500')

    // Paste 2x2 Excel block starting at 上海仓 2026-12 (only 2026-12 and 2027-01 change; 2027-02 untouched)
    fireEvent.paste(decBoxInput, {
      clipboardData: {
        getData: () => '600\t1000\n200\t300',
      },
    })
    expect(screen.getByLabelText('上海仓 2026-12 计划（箱）')).toHaveValue('600')
    expect(screen.getByLabelText('上海仓 2027-01 计划（箱）')).toHaveValue('1000')
    expect(screen.getByLabelText('广州仓 2026-12 计划（箱）')).toHaveValue('200')
    expect(screen.getByLabelText('广州仓 2027-01 计划（箱）')).toHaveValue('300')

    // Save
    await user.click(screen.getByRole('button', { name: '保存计划' }))
    await waitFor(() => {
      expect(onSaved).toHaveBeenCalledTimes(1)
    })

    const putCall = vi.mocked(requestJson).mock.calls.find(([, init]) => init?.method === 'PUT')
    expect(putCall).toBeTruthy()
    const sentBody = JSON.parse(String(putCall![1]?.body))
    expect(sentBody.expectedVersion).toBe('ver-initial-1')
    expect(sentBody.months).toEqual(['2026-12', '2027-01'])
    expect(sentBody.cells).toEqual(
      expect.arrayContaining([
        { warehouseId: 'WH-001', month: '2026-12', boxQty: 600 },
        { warehouseId: 'WH-001', month: '2027-01', boxQty: 1000 },
        { warehouseId: 'WH-002', month: '2026-12', boxQty: 200 },
        { warehouseId: 'WH-002', month: '2027-01', boxQty: 300 },
      ]),
    )
  })

  it('preserves user draft when save fails with 409 conflict', async () => {
    const user = userEvent.setup()
    vi.mocked(requestJson).mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.startsWith('/api/customer-plan-matrix?customerId=')) {
        return payloadFixture
      }
      if (url.startsWith('/api/customer-plan-matrix/customers/') && init?.method === 'PUT') {
        throw new Error('该产品计划已被其他人更新，请刷新后重试')
      }
      throw new Error(`Unexpected request: ${url}`)
    })

    render(<CustomerPlanMatrixWorkspace customerId="CUST-001" canEdit onSaved={async () => undefined} />)
    const janInput = await screen.findByLabelText('上海仓 2027-01 计划（吨）')
    await user.type(janInput, '16')
    await user.click(screen.getByRole('button', { name: '保存计划' }))

    await waitFor(() => {
      expect(screen.getByLabelText('上海仓 2027-01 计划（吨）')).toHaveValue('16')
    })
  })
})
