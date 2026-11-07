import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { todayInputValue } from '../shared/draftModel'
import { type BootstrapPayload } from '../shared/types'
import { selectChoice } from './testChoice'
import { render, createBootstrap, installAppTestMocks } from '../tests/fixtures/appTestFixtures'

describe('App', () => {
  let bootstrap: BootstrapPayload

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    bootstrap = createBootstrap()
    installAppTestMocks(bootstrap)
  })

  it('keeps master-data headers and renders the shared table empty state for an empty dataset', async () => {
    const emptyMasterDataBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        customers: [],
        upstreamCompanies: [],
        serviceCompanies: [],
        products: [],
        contracts: [],
        warehouses: [],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(emptyMasterDataBootstrap), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))

    expect(screen.getByRole('columnheader', { name: '主体名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: 'Folio 资料编号' })).toBeInTheDocument()
    const emptyCell = container.querySelector('.trada-table-empty-state__cell')
    expect(emptyCell).toHaveAttribute('colspan', '8')
    expect(emptyCell).toHaveTextContent('暂无往来主体')
    expect(emptyCell).toHaveTextContent('共同资料对所有用户可见，可在个人偏好整理选单；业务操作仍按原权限。')
  })

  it('distinguishes empty warehouse filters from an empty warehouse dataset', async () => {
    const warehouseBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        warehouses: [bootstrap.masterData.warehouses[0]],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(warehouseBootstrap), { status: 200 })
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    selectChoice(screen.getByLabelText('筛选客户'), 'customer-fresh')

    expect(screen.getByText('该客户暂无仓库')).toBeInTheDocument()
    expect(screen.getByText('切换其他客户或新增仓库。')).toBeInTheDocument()
  })

  it('filters warehouses and saves only their local service-customer setting', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    selectChoice(screen.getByLabelText('筛选客户'), 'customer-tastient')
    expect(screen.getByText('徐州')).toBeInTheDocument()
    expect(screen.queryByText('上海')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '编辑仓库自定义 徐州' }))
    const editor = screen.getByRole('region', { name: '编辑仓库 徐州' })
    selectChoice(within(editor).getByLabelText('服务客户'), 'customer-fresh')
    await userEvent.click(within(editor).getByRole('button', { name: '保存修改' }))
    expect(fetchMock).toHaveBeenCalledWith('/trada/formdesk/api/warehouse-settings/warehouse-xuzhou', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ customerId: 'customer-fresh' }) }))
  })
  it('does not expose Folio-managed warehouse fields for local editing', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑仓库自定义 徐州' }))
    const editor = screen.getByRole('region', { name: '编辑仓库 徐州' })
    expect(within(editor).getByLabelText('服务客户')).toBeInTheDocument()
    expect(within(editor).queryByLabelText('收货电话')).not.toBeInTheDocument()
    expect(within(editor).queryByRole('link', { name: '共同资料' })).not.toBeInTheDocument()
  })

  it('overlays published Folio warehouse fields, including 编号 and 所属集团, without a FormDesk create flow', async () => {
    let failCatalog = false
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(bootstrap), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=warehouses')) {
        if (failCatalog) return new Response(JSON.stringify({ message: 'QA 网络中断，正在重试。' }), { status: 503 })
        return new Response(JSON.stringify({
          records: [
            {
              id: 'folio-loc-xuzhou',
              kind: 'locations',
              version: 1,
              availability: 'available',
              code: 'FL-000061',
              fields: {
                仓库名称: '徐州',
                所属集团: ['folio-group-tastient'],
                所在地区: '江苏徐州',
                详细地址: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
                联系人: '塔斯汀单证室',
                联系电话: '19306220816',
                资料状态: '使用中',
              },
            },
            {
              id: 'folio-group-tastient',
              kind: 'groups',
              version: 1,
              availability: 'available',
              code: 'G-0001',
              fields: { 集团名称: '塔斯汀集团', 资料状态: '使用中' },
            },
          ],
          boundRecordIds: ['folio-loc-xuzhou'],
          bindings: [{ folioRecordId: 'folio-loc-xuzhou', sourceRecordId: 'warehouse-xuzhou' }],
        }), { status: 200 })
      }
      if (url.startsWith('/trada/folio/api/source?')) {
        return new Response(JSON.stringify({ message: '来源映射未建立' }), { status: 404 })
      }
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '仓库' }))
    expect(await screen.findByText('FL-000061')).toBeInTheDocument()
    expect(screen.getByText('塔斯汀集团')).toBeInTheDocument()
    expect(screen.getByText('江苏徐州')).toBeInTheDocument()
    const folioEntry = screen.getByRole('link', { name: '查看仓库资料' })
    expect(folioEntry).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=locations'))
    expect(folioEntry).toHaveAttribute('target', '_blank')
    expect(screen.queryByRole('button', { name: '新建仓库' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 仓库' })).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/api/folio-bindings/warehouses'))).toBe(false)
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/trada/richer'))).toBe(false)
    failCatalog = true
    window.dispatchEvent(new Event('focus'))
    expect(await screen.findByText('QA 网络中断，正在重试。')).toBeInTheDocument()
    expect(screen.getByText('FL-000061')).toBeInTheDocument()
    failCatalog = false
    window.dispatchEvent(new Event('focus'))
    await waitFor(() => expect(screen.queryByText('QA 网络中断，正在重试。')).not.toBeInTheDocument())
  })

  it('opens the warehouse page for non-admin users with their responsible customer selected by default', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              phone: '',
              customerIds: ['customer-tastient'],
              createdAt: '',
              updatedAt: '',
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '仓库' }))

    expect(screen.getByRole('heading', { name: '仓库' })).toBeInTheDocument()
    expect(screen.getByLabelText('筛选客户')).toHaveValue('customer-tastient')
    expect(screen.getByText('徐州')).toBeInTheDocument()
    expect(screen.queryByText('上海')).not.toBeInTheDocument()
  })

  it('merges identical route fields into one control per value', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByLabelText('提货仓', { selector: 'input' })).toBeInTheDocument()
    expect(screen.getByLabelText('收货仓', { selector: 'input' })).toBeInTheDocument()
    expect(screen.queryByLabelText('发货仓', { selector: 'input', exact: true })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('目的地', { selector: 'input', exact: true })).not.toBeInTheDocument()

    await userEvent.type(screen.getByLabelText('提货仓'), '青岛')
    await userEvent.type(screen.getByLabelText('收货仓'), '徐州')

    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByRole('button', { name: '提货单第1行提货仓：青岛' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发货仓：青岛' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '送达仓：徐州' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '目的地城市：徐州' })).toBeInTheDocument()
  })

  it('fills receiver data when a typed receiving warehouse matches the selected customer', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    await userEvent.type(screen.getByLabelText('收货仓'), '徐州')

    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByLabelText('收货人')).toHaveValue('塔斯汀单证室')
    expect(screen.getByLabelText('收货电话')).toHaveValue('19306220816')
    expect(screen.getByLabelText('收货地址')).toHaveValue('江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）')
  })

  it('shows contract added dates in draft options and syncs preview-entered upstream contracts', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    fireEvent.click(screen.getByRole('combobox', { name: '合同编号' }))
    expect(screen.getByRole('option', {
      name: 'UP-2026-001（采购合同） - 2026/04/28',
    })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '合同编号' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    await userEvent.click(screen.getByRole('button', { name: '上游采购合同编号：/' }))
    const contractInput = screen.getByLabelText('快速填写-上游采购合同编号')
    await userEvent.type(contractInput, 'UP-2026-NEW')

    expect(fetchMock.mock.calls.some((call) => call[0] === '/trada/formdesk/api/master-data/contracts')).toBe(false)

    await userEvent.tab()

    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        '/trada/formdesk/api/master-data/contracts',
        expect.objectContaining({ method: 'POST' }),
      )
    })

    const createContractCall = fetchMock.mock.calls.find((call) => call[0] === '/trada/formdesk/api/master-data/contracts')
    expect(JSON.parse(String(createContractCall?.[1]?.body))).toMatchObject({
      customerId: 'customer-tastient',
      contractNumber: 'UP-2026-NEW',
      contractType: 'upstream',
      addedDate: todayInputValue(),
      description: '',
    })

    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    const leaveDialog = await screen.findByRole('dialog', { name: '放弃未保存的制单内容？' })
    await userEvent.click(within(leaveDialog).getByRole('button', { name: '放弃并继续' }))

    expect(await screen.findByRole('button', { name: '删除合同 UP-2026-NEW' })).toBeInTheDocument()
    expect(screen.getByText(todayInputValue().replaceAll('-', '/'))).toBeInTheDocument()
  })

  it('recognizes labeled driver text and explains extracted fields versus data matches', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
运价：待定
批次：20260101 100 袋；20260102 94 袋
备注：随货 COA`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByText('识别填入 10/10 项，还有 0 项未填入。')).toBeInTheDocument()
    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-02')
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-03')
    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(1)
    expect(screen.getByLabelText('提货仓')).toHaveValue('青岛')
    expect(screen.queryByLabelText('发货仓', { selector: 'input', exact: true })).not.toBeInTheDocument()
    expect(screen.getByLabelText('收货仓')).toHaveValue('徐州')
    expect(screen.getByLabelText('收货人')).toHaveValue('')
    expect(screen.getByLabelText('收货电话')).toHaveValue('')
    expect(screen.getByLabelText('收货地址')).toHaveValue('')
    expect(screen.getByPlaceholderText('车型')).toHaveValue('12.5米箱车')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('李德彬')
    expect(screen.getByPlaceholderText('电话')).toHaveValue('15376122555')
    expect(screen.getByPlaceholderText('身份证')).toHaveValue('372926198610073915')
    expect(screen.getByPlaceholderText('批次')).toHaveValue('20260101 100 袋\n20260102 94 袋')
    expect(screen.getByPlaceholderText('备注')).toHaveValue('随货 COA')
    const pickupSheet = container.querySelector('.pickup-sheet') as HTMLElement
    expect(within(pickupSheet).getByRole('button', { name: /提货单第1行批次：20260101 100 袋\s+20260102 94 袋/ }).textContent).toBe('20260101 100 袋\n20260102 94 袋')
    expect(pickupSheet.querySelector('.paper-cell--batch')).toBeInTheDocument()
    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('')
    expect(screen.getAllByPlaceholderText('送货吨数')[0]).toHaveValue('')
    expect(screen.getAllByPlaceholderText('提货件数')[0]).toHaveValue('1875')
    expect(screen.getAllByPlaceholderText('送货件数')[0]).toHaveValue('1875')
    expect(screen.getByLabelText('客户').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('产品').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('合同编号').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('收货人').closest('.field')).toHaveClass('field--missing')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).toHaveClass('field--optional')
    expect(screen.getByLabelText('客户收货时间').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByLabelText('提货仓').closest('.field')).not.toHaveClass('field--missing')
    expect(screen.getByRole('button', { name: '上游采购合同编号：/' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '提货单第1行产品：点击选择' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '送货单第1行产品：点击选择' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '收货人：/' })).toHaveClass(
      'paper-field-button--missing',
    )
    expect(screen.getByRole('button', { name: '客户收货时间：/' })).toHaveClass(
      'paper-field-button--optional',
    )
    expect(screen.getByRole('button', { name: '客户收货时间：/' })).not.toHaveClass(
      'paper-field-button--missing',
    )
    expect(container.querySelector('.draft-info-panel')).toHaveClass('panel--needs-attention')
    expect(container.querySelector('.draft-lines-panel')).toHaveClass('panel--needs-attention')
    expect(screen.getByLabelText('产品').closest('.field')).toHaveClass('field--missing')
  })

  it('recognizes each paste into a fresh draft instead of keeping values from the previous paste', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    const rawInput = screen.getByLabelText('原文识别')

    await userEvent.type(
      rawInput,
      `日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByPlaceholderText('车号')).toHaveValue('鲁BH3059')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('李德彬')

    await userEvent.clear(rawInput)
    await userEvent.type(
      rawInput,
      `日期：4月3日
起止地：青岛-徐州
装运数量：2000件`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-03')
    expect(screen.getByPlaceholderText('车号')).toHaveValue('')
    expect(screen.getByPlaceholderText('车型')).toHaveValue('')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('')
    expect(screen.getByPlaceholderText('电话')).toHaveValue('')
    expect(screen.getByPlaceholderText('身份证')).toHaveValue('')
  })

  it('shows a dialog for labeled content that cannot be recognized', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：不存在客户
日期：4月2日
起止地：青岛-徐州
装运数量：1875件`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const dialog = screen.getByRole('dialog', { name: '未识别信息' })
    expect(dialog).toHaveClass('modal-panel')
    expect(dialog.closest('.modal-backdrop')).not.toBeNull()
    expect(within(dialog).getByText('客户：不存在客户')).toBeInTheDocument()

    await userEvent.click(within(dialog).getByRole('button', { name: '知道了' }))
    expect(screen.queryByRole('dialog', { name: '未识别信息' })).not.toBeInTheDocument()
  })

  it('allows export without a contract for products configured as no-contract', async () => {
    const noContractBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: bootstrap.masterData.products.map((product) => ({
          ...product,
          requiresContract: false,
        })),
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => (
      new Response(JSON.stringify(noContractBootstrap), { status: 200 })
    ))

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：塔斯汀
日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('合同编号（选填）')).toHaveValue('')
    expect(screen.getByText('关联上游采购合同编号（选填）：')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
  })

  it('previews captured Folio fields and keeps them until the selected identity changes', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let currentName = '版本产品 A'
    const captures: unknown[] = []
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        const body = JSON.parse(String(init?.body))
        captures.push(body)
        return new Response(JSON.stringify({ snapshots: body.sources.map((source: { sourceTable: string; sourceRecordId: string }) => ({
          ...source,
          fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version: currentName.endsWith('A') ? 1 : 2, fieldName: '产品名称' } },
          fields: { officialName: source.sourceRecordId === 'product-other' ? '另一产品' : currentName },
        })) }), { status: 200 })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：版本产品 A' })
    expect(screen.getByRole('button', { name: '送货单第1行产品：版本产品 A' })).toBeInTheDocument()
    expect(screen.getAllByText('16kg/箱').length).toBeGreaterThan(0)

    currentName = '版本产品 B'
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    fireEvent.change(screen.getByPlaceholderText('司机'), { target: { value: '验收司机' } })
    expect(screen.getByRole('button', { name: '提货单第1行产品：版本产品 A' })).toBeInTheDocument()
    expect(captures).toHaveLength(1)

    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    await screen.findByRole('button', { name: '提货单第1行产品：另一产品' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：版本产品 B' })
    expect(screen.getByRole('button', { name: '送货单第1行产品：版本产品 B' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '提货单第1行产品：版本产品 A' })).not.toBeInTheDocument()
  })

  it('ignores a late Folio response after the same product is selected again', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let finishOld: (response: Response) => void = () => { throw new Error('old capture missing') }
    let captures = 0
    const captureResponse = (name: string, version: number) => new Response(JSON.stringify({ snapshots: [{
      sourceTable: 'products', sourceRecordId: 'product-butter', fields: { officialName: name },
      fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version, fieldName: '产品名称' } },
    }] }), { status: 200 })
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        if (JSON.parse(String(init?.body)).sources[0].sourceRecordId === 'product-other') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        captures += 1
        if (captures === 1) return new Promise<Response>(resolve => { finishOld = resolve })
        return captureResponse('新选择 B', 2)
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    await screen.findByRole('button', { name: '提货单第1行产品：新选择 B' })
    await act(async () => { finishOld(captureResponse('旧请求 A', 1)) })
    expect(screen.getByRole('button', { name: '提货单第1行产品：新选择 B' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '提货单第1行产品：旧请求 A' })).not.toBeInTheDocument()
  })

  it('ignores a failed Folio capture after its product is deselected', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let failOld: (error: Error) => void = () => { throw new Error('old capture missing') }
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        if (JSON.parse(String(init?.body)).sources[0].sourceRecordId === 'product-other') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        return new Promise<Response>((_resolve, reject) => { failOld = reject })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-butter')
    selectChoice(screen.getByRole('combobox', { name: '产品' }), 'product-other')
    await screen.findByRole('button', { name: '提货单第1行产品：另一产品' })
    await act(async () => { failOld(new Error('旧请求失败')) })
    expect(screen.queryByText(/旧请求失败|共同资料版本核对失败/)).not.toBeInTheDocument()
  })

  it.each([false, true])('keeps each selected Folio source independent across vehicles (first failure: %s)', async (failFirst) => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    let currentName = '固定产品 A'
    let fail = failFirst
    const captures: string[] = []
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, { ...bootstrap.masterData.products[0], id: 'product-other', officialName: '另一产品', aliasName: '另一产品' }] } }), { status: 200 })
      }
      if (String(input).endsWith('/api/folio-document-snapshots')) {
        const source = JSON.parse(String(init?.body)).sources[0]
        if (source.sourceTable !== 'products') return new Response(JSON.stringify({ snapshots: [] }), { status: 200 })
        captures.push(source.sourceRecordId)
        if (fail && source.sourceRecordId === 'product-butter') return new Response(JSON.stringify({ message: '资料 A 暂不可用' }), { status: 503 })
        return new Response(JSON.stringify({ snapshots: [{ ...source, fields: { officialName: source.sourceRecordId === 'product-other' ? '另一产品' : currentName }, fieldRefs: { officialName: { recordId: 'folio-product-1', kind: 'products', version: 1, fieldName: '产品名称' } } }] }), { status: 200 })
      }
      return baseImplementation(input, init)
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    fireEvent.change(screen.getByLabelText('第1车原文识别'), { target: { value: '提货日期：4月2日\n起止地：天津-徐州\n车号：验A12345\n司机姓名：验收司机\n装运数量：100件' } })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), { target: { value: '提货日期：4月2日\n起止地：天津-苏州\n车号：验A12346\n司机姓名：验收司机乙\n装运数量：100件' } })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    if (failFirst) {
      await screen.findByText('资料 A 暂不可用')
      selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-other')
      await screen.findByRole('button', { name: '提货单第2行产品：另一产品' })
      expect(screen.getByRole('button', { name: '制单导出' })).toBeDisabled()
      fail = false
      selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
      await screen.findByRole('button', { name: '提货单第1行产品：固定产品 A' })
      await waitFor(() => expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled())
    } else {
      await screen.findByRole('button', { name: '提货单第1行产品：固定产品 A' })
      currentName = '当前产品 B'
      selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-butter')
      await screen.findByRole('button', { name: '提货单第2行产品：固定产品 A' })
      expect(captures).toEqual(['product-butter'])
      expect(screen.getByRole('button', { name: '提货单第1行产品：固定产品 A' })).toBeInTheDocument()
    }
  })

  it('clears draft fields and raw input after a successful document export', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `客户：塔斯汀
合同编号：UP-2026-001
日期：4月2日
起止地：青岛-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/trada/formdesk/api/document-export/pdf/delivery',
        expect.objectContaining({ method: 'POST' }),
      )
    })

    const documentExportCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).includes('/api/document-export/pdf/'))
    const deliveryCall = documentExportCalls.find(([url]) => String(url).endsWith('/delivery'))

    expect(documentExportCalls).toHaveLength(2)
    expect(JSON.parse(String(deliveryCall?.[1]?.body))).not.toHaveProperty('deliveryIndex')
    const exportIds = documentExportCalls.map(([, init]) => JSON.parse(String(init?.body)).exportId)
    expect([...new Set(exportIds)]).toHaveLength(1)
    expect(exportIds[0]).toMatch(/^[a-zA-Z0-9_-]{16,120}$/)

    expect(screen.getByLabelText('原文识别')).toHaveValue('')
    expect(screen.getByLabelText('产品')).toHaveValue('')
    expect(screen.getByLabelText('提货仓')).toHaveValue('')
    expect(screen.getByPlaceholderText('车号')).toHaveValue('')
    expect(screen.getByPlaceholderText('司机')).toHaveValue('')
    expect(screen.getByRole('button', { name: '制单导出' })).toBeDisabled()
  })


})
