import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { ContractFulfillmentPanel } from '../../../integrations/folioCatalog/ContractFulfillmentPanel'
import { CatalogEditorFields } from './EntityEditorFields'
import { folioTableColumns } from './folioTable'
import type { Catalog, ContractFulfillmentProgress } from './api'

const contractsCatalog: Catalog = {
  key: 'contracts',
  label: '合同',
  nameField: '合同名称',
  fields: [
    { name: '合同名称', type: 'text', required: true },
    { name: '合同原编号', type: 'text' },
    { name: '合同类型', type: 'select', required: true, options: ['采购合同', '销售合同', '运输合同', '三方协议', '合作/其他协议'] },
    { name: '合同种类', type: 'select', required: true, options: ['正式合同', '框架合同', '补充协议', '报价单', '其他'] },
    { name: '我方主体', type: 'link', target: 'entities', required: true },
    { name: '签约相对方', type: 'link', target: 'entities', required: true },
    { name: '签约角色摘要', type: 'text' },
    { name: '客户集团', type: 'link', target: 'groups', single: true },
    { name: '涉及产品', type: 'link', target: 'products' },
    { name: '前序合同', type: 'link', target: 'contracts', single: true },
    { name: '签署日期', type: 'date' },
    { name: '约定生效日', type: 'date' },
    { name: '合同到期日', type: 'date' },
    { name: '币种', type: 'select', options: ['CNY', 'USD', 'HKD', 'EUR'] },
    { name: '合同约定金额', type: 'number' },
    { name: '合同原件', type: 'attachment' },
    { name: '备注', type: 'text' },
    { name: '资料状态', type: 'select', options: ['正常', '归档'] },
  ],
}

describe('Folio contracts UI structure', () => {
  it('renders 3-section contract editor and shows role summary only for tripartite or 3+ party contracts', () => {
    const { rerender } = render(
      <CatalogEditorFields
        catalog={contractsCatalog}
        draft={{ 合同类型: '采购合同', 我方主体: ['e1'], 签约相对方: ['e2'] }}
        renderField={(field) => <div key={field.name}>{field.name}</div>}
      />,
    )

    expect(screen.getByRole('region', { name: '分类与签约方' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '期限、总额与状态' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '原件与备注' })).toBeInTheDocument()
    expect(screen.queryByText('签约角色摘要')).not.toBeInTheDocument()

    rerender(
      <CatalogEditorFields
        catalog={contractsCatalog}
        draft={{ 合同类型: '三方协议', 我方主体: ['e1'], 签约相对方: ['e2', 'e3'] }}
        renderField={(field) => <div key={field.name}>{field.name}</div>}
      />,
    )
    expect(within(screen.getByRole('region', { name: '分类与签约方' })).getByText('签约角色摘要')).toBeInTheDocument()
  })

  it('defines compact contracts table columns without Feishu sync column', () => {
    const keys = folioTableColumns(contractsCatalog).map((col) => col.key)
    expect(keys).toContain('code')
    expect(keys).toContain('合同名称')
    expect(keys).toContain('合同原件')
    expect(keys).not.toContain('sync')
    void userEvent
    void vi
  })

  it('renders contract fulfillment progress with agreed totals, unpicked orders, actual pickups, and receipts without sensitive prices', () => {
    const mockProgress: ContractFulfillmentProgress = {
      contractId: 'fc-1',
      code: 'FC-000008',
      title: '正新起酥油销售合同',
      originalContractNumber: 'HT-ZX-2026-01',
      contractKind: 'sale',
      documentNature: 'formal',
      status: 'active',
      customerGroupId: 'grp-1',
      parentContractId: null,
      effectiveDate: '2026-05-01',
      expiryDate: '2026-08-31',
      productProgress: [
        {
          quotaId: 'q-1',
          productId: 'p-1',
          productCode: 'FP-000001',
          productName: '紫维艺起酥油',
          productSpec: '16 kg/箱',
          packageUnit: '箱',
          unitWeightKg: 16,
          agreedQuantity: 1000,
          agreedUnit: '箱',
          agreedQtyTon: 16,
          isFrameworkUnlimited: false,
          quotaDeductionBasis: 'auto_direction',
          orderedPendingPickupBoxQty: 200,
          orderedPendingPickupTon: 3.2,
          pickedUpInTransitBoxQty: 100,
          pickedUpInTransitTon: 1.6,
          inTransitPendingBoxQty: 300,
          inTransitPendingTon: 4.8,
          actualPickedUpBoxQty: 400,
          actualPickedUpTon: 6.4,
          receivedBoxQty: 299,
          receivedTon: 4.784,
          closedVarianceBoxQty: 0,
          closedVarianceTon: 0,
          remainingAvailableQty: 401,
          remainingAvailableTon: 6.416,
        },
      ],
      orders: [
        {
          allocationId: 'a-1',
          fulfillmentLineId: 'fl-1',
          dispatchBatchId: 'db-1',
          batchCode: 'PD-000001',
          sourceKind: 'pacta_native',
          businessType: 'normal_trade',
          fulfillmentStatus: 'ordered',
          attributionStatus: 'matched',
          pickupStatus: 'pending_pickup',
          receiptStatus: 'pending_receipt',
          contractDirection: 'sale',
          allocationMode: 'single',
          splitSequence: 0,
          allocationStatus: 'confirmed',
          productId: 'p-1',
          productCode: 'FP-000001',
          productName: '紫维艺起酥油',
          productSpec: '16 kg/箱',
          packageUnit: '箱',
          unitWeightKg: 16,
          customerGroupName: '正新集团',
          counterpartyName: '上海正新',
          receivingCompanyName: '正新昆山分公司',
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipToLocationName: '正新昆山DC仓',
          destinationCity: '江苏昆山',
          vehicleGroupCode: null,
          vehicleNumber: null,
          orderDate: '2026-06-01',
          pickupDate: null,
          shippingDate: null,
          arrivalDate: '2026-06-05',
          actualReceivedDate: null,
          allocatedOrderedBoxQty: 200,
          allocatedOrderedQtyTon: 3.2,
          allocatedPickupBoxQty: null,
          allocatedPickupQtyTon: null,
          allocatedReceivedBoxQty: null,
          allocatedReceivedQtyTon: null,
          varianceBoxQty: null,
          varianceReason: null,
          varianceDisposition: 'keep_open',
          documentCount: 0,
          notes: null,
        },
        {
          allocationId: 'a-2',
          fulfillmentLineId: 'fl-2',
          dispatchBatchId: 'db-2',
          batchCode: 'PD-000002',
          sourceKind: 'pacta_native',
          businessType: 'normal_trade',
          fulfillmentStatus: 'received',
          attributionStatus: 'matched',
          pickupStatus: 'picked_up',
          receiptStatus: 'received_with_variance',
          contractDirection: 'sale',
          allocationMode: 'cross_contract_split',
          splitSequence: 0,
          allocationStatus: 'confirmed',
          productId: 'p-1',
          productCode: 'FP-000001',
          productName: '紫维艺起酥油',
          productSpec: '16 kg/箱',
          packageUnit: '箱',
          unitWeightKg: 16,
          customerGroupName: '正新集团',
          counterpartyName: '上海正新',
          receivingCompanyName: '正新昆山分公司',
          shipFromWarehouseName: '星双耀上海大仓',
          shipFromWarehouseKind: 'xsy_port_warehouse',
          shipToLocationName: '正新昆山DC仓',
          destinationCity: '江苏昆山',
          vehicleGroupCode: 'PV-000001',
          vehicleNumber: '沪A88888',
          orderDate: '2026-06-02',
          pickupDate: '2026-06-03',
          shippingDate: '2026-06-03',
          arrivalDate: '2026-06-05',
          actualReceivedDate: '2026-06-05',
          allocatedOrderedBoxQty: 300,
          allocatedOrderedQtyTon: 4.8,
          allocatedPickupBoxQty: 300,
          allocatedPickupQtyTon: 4.8,
          allocatedReceivedBoxQty: 299,
          allocatedReceivedQtyTon: 4.784,
          varianceBoxQty: 1,
          varianceReason: '途损1箱',
          varianceDisposition: 'keep_open',
          documentCount: 2,
          notes: null,
        },
      ],
      summary: {
        totalOrderLines: 2,
        pendingPickupLines: 1,
        pickedUpInTransitLines: 0,
        receivedLines: 1,
      },
    }

    render(<ContractFulfillmentPanel contractId="fc-1" active initialData={mockProgress} />)
    expect(screen.getByRole('region', { name: '分产品约定总量与履约进度' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '订单与实际提货明细' })).toBeInTheDocument()
    expect(screen.getByText('PD-000001')).toBeInTheDocument()
    expect(screen.getByText('已录订单·未提货')).toBeInTheDocument()
    expect(screen.getByText('PD-000002')).toBeInTheDocument()
    expect(screen.getByText('差异实收')).toBeInTheDocument()
    expect(screen.getByText('跨合同拆分')).toBeInTheDocument()
    expect(screen.getByText(/401 箱/)).toBeInTheDocument()
    expect(screen.queryByText(/单价|毛利|税率|金额/)).not.toBeInTheDocument()
  })
})
