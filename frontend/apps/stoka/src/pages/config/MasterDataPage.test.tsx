import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData } from '../../types'
import { postJson } from '../../api/client'
import { ProductPage, WarehousePage } from './MasterDataPage'

const folioModalSpy = vi.fn()

vi.mock('../../../../../integrations/folioCatalog', () => ({
  FolioRecordEditorModal: (props: {
    open: boolean
    catalogKey: string
    recordId?: string | null
    onClose: () => void
    onSaved?: (record: { id: string; kind: string; fields: Record<string, unknown> }) => void
  }) => {
    folioModalSpy(props)
    if (!props.open) return null
    return (
      <div role="dialog" aria-label={`folio-modal-${props.catalogKey}-${props.recordId ?? 'create'}`}>
        <button
          type="button"
          onClick={() => {
            props.onSaved?.({
              id: props.recordId ?? `new-${props.catalogKey}`,
              kind: props.catalogKey,
              fields: props.catalogKey === 'locations' ? { 仓库名称: '南沙大仓' } : { 产品全名: '新棕榈油' },
            })
            props.onClose()
          }}
        >
          模拟保存 Folio
        </button>
      </div>
    )
  },
}))

vi.mock('../../api/client', () => ({
  patchJson: vi.fn(),
  postJson: vi.fn(async () => ({ row: {} })),
  requestErrorMessage: vi.fn((err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback)),
  requestErrorStatus: vi.fn(() => null),
  requestJson: vi.fn(async () => ({ records: [], mappings: [] })),
}))

const data: AppData = {
  ...emptyData,
  products: [
    {
      id: 'SKU-001',
      folio_record_id: 'folio-prod-001',
      product_code: 'SKU-001',
      product_name: '棕榈液油',
      product_family: '棕榈油',
      specification: '16 kg/箱',
      box_weight_kg: '16',
      box_conversion_rate: '62.5',
      shelf_life_days: null,
      min_production_qty: null,
      status: 'active',
    },
  ],
  warehouses: [
    {
      id: 'WH-001',
      folio_record_id: 'folio-wh-001',
      warehouse_code: 'WH-001',
      warehouse_name: '上海仓',
      port_name: '上海港',
      region: '华东',
      warehouse_type: '普通仓库',
      status: 'active',
    },
  ],
}

describe('MasterDataPage', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.clearAllMocks()
  })

  it('opens native Folio modal for creating and editing products without external Folio jump', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    render(<ProductPage data={data} reload={reload} />)

    expect(screen.getAllByText('棕榈液油').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: '去 Folio 新增' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑业务资料' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '新增产品' }))
    expect(screen.getByRole('dialog', { name: 'folio-modal-products-create' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '模拟保存 Folio' }))
    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith('/api/folio-catalog/products/adopt', { recordId: 'new-products' })
      expect(reload).toHaveBeenCalledTimes(1)
    })

    await user.click(screen.getByRole('button', { name: '编辑 Folio 资料' }))
    expect(screen.getByRole('dialog', { name: 'folio-modal-products-folio-prod-001' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '模拟保存 Folio' }))
    await waitFor(() => {
      expect(reload).toHaveBeenCalledTimes(2)
      expect(postJson).toHaveBeenCalledTimes(1)
    })
  })

  it('surfaces Stoka adoption failure separately with retry using the saved Folio record ID', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    vi.mocked(postJson)
      .mockRejectedValueOnce(new Error('核心数据库 Folio 主档表不可用'))
      .mockResolvedValueOnce({ row: { id: 'new-products' } })

    render(<ProductPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '新增产品' }))
    await user.click(screen.getByRole('button', { name: '模拟保存 Folio' }))

    expect(await screen.findByText('Folio 资料已保存，但接入 Stoka 失败')).toBeInTheDocument()
    expect(screen.getByText(/new-products/)).toBeInTheDocument()
    expect(reload).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '重试接入 Stoka' }))
    await waitFor(() => {
      expect(postJson).toHaveBeenNthCalledWith(2, '/api/folio-catalog/products/adopt', { recordId: 'new-products' })
      expect(reload).toHaveBeenCalledTimes(1)
    })
  })

  it('collects required Stoka warehouse attributes after Folio save and retains local business settings', async () => {
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    render(<WarehousePage data={data} reload={reload} />)

    expect(screen.getByText('上海仓')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '去 Folio 新增' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '编辑业务资料' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '新增仓库' }))
    expect(screen.getByRole('dialog', { name: 'folio-modal-locations-create' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '模拟保存 Folio' }))

    const adoptDialog = await screen.findByRole('dialog', { name: '补全 Stoka 仓库业务资料' })
    expect(adoptDialog).toBeInTheDocument()
    expect(postJson).not.toHaveBeenCalled()

    await user.type(within(adoptDialog).getByLabelText(/港口/), '南沙港')
    await user.click(within(adoptDialog).getByRole('button', { name: '完成接入 Stoka' }))

    await waitFor(() => {
      expect(postJson).toHaveBeenCalledWith('/api/folio-catalog/warehouses/adopt', {
        recordId: 'new-locations',
        configuration: { portName: '南沙港', warehouseType: '普通仓库' },
      })
      expect(reload).toHaveBeenCalledTimes(1)
    })

    await user.click(screen.getByRole('button', { name: '编辑 Folio 资料' }))
    expect(screen.getByRole('dialog', { name: 'folio-modal-locations-folio-wh-001' })).toBeInTheDocument()
  })
})
