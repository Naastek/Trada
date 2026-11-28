import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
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

  it('downloads one pickup PDF and five indexed delivery PDFs for five distinct vehicle inputs', async () => {
    const downloadedFilenames: string[] = []
    const showDirectoryPicker = vi.fn()
    vi.stubGlobal('showDirectoryPicker', showDirectoryPicker)
    vi.spyOn(document, 'createElement').mockImplementation(((tagName: string) => {
      const element = document.createElementNS('http://www.w3.org/1999/xhtml', tagName) as HTMLElement

      if (tagName.toLowerCase() === 'a') {
        Object.defineProperty(element, 'click', {
          value: () => downloadedFilenames.push((element as HTMLAnchorElement).download),
        })
      }

      return element
    }) as typeof document.createElement)
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    for (let vehicleIndex = 2; vehicleIndex <= 5; vehicleIndex += 1) {
      await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    }
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '天津')
    expect(screen.queryByLabelText('产品')).not.toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1000件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-苏州
接收人：苏州收货人
收货电话：13900000002
收货地址：苏州市冷链园
客户收货时间：下午收货
车号：鲁BH3060
车型：13米箱车
装运数量：875件
司机姓名：王强
电话：18663574696
身份证：371522198510295117
批次：20260103 80 袋；20260104 76 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-南京
接收人：南京收货人
收货电话：13900000003
收货地址：南京市冷链园3号库
客户收货时间：上午十点
车号：苏C3061
车型：9.6米厢式车
装运数量：760件
司机姓名：张伟
电话：13800000003
身份证：320102199001011233
批次：20260105 72 袋；20260106 68 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第4车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-杭州
接收人：杭州收货人
收货电话：13900000004
收货地址：杭州市冷链园4号库
客户收货时间：下午一点
车号：浙D3062
车型：13米高栏车
装运数量：645件
司机姓名：赵磊
电话：13800000004
身份证：330102199001011234
批次：20260107 64 袋；20260108 60 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第5车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-合肥
接收人：合肥收货人
收货电话：13900000005
收货地址：合肥市冷链园5号库
客户收货时间：下午三点
车号：皖E3063
车型：17.5米平板车
装运数量：530件
司机姓名：陈浩
电话：13800000005
身份证：340102199001011235
批次：20260109 56 袋；20260110 52 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(5)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    expect(container.querySelector('.paper-sheet.pickup-sheet')).toBeInTheDocument()
    const topRight = container.querySelector('.draft-top__right') as HTMLElement
    const lineEditor = within(topRight).getByRole('region', { name: '产品和运输信息' })
    expect(lineEditor).toHaveTextContent('徐州')
    expect(lineEditor).toHaveTextContent('苏州')
    expect(lineEditor).toHaveTextContent('南京')
    expect(lineEditor).toHaveTextContent('杭州')
    expect(lineEditor).toHaveTextContent('合肥')
    expect(lineEditor).toHaveTextContent('鲁BH3059')
    expect(lineEditor).toHaveTextContent('起酥油（维艺起酥油）')
    expect(lineEditor).toHaveTextContent('苏州')

    const deliveryVehicleNumbers = ['鲁BH3059', '鲁BH3060', '苏C3061', '浙D3062', '皖E3063']
    vi.mocked(fetch).mockImplementation(async (input, init) => {
      const url = String(input)

      if (url.includes('/api/document-export/pdf/')) {
        const body = JSON.parse(String(init?.body)) as { deliveryIndex?: number }
        const isPickup = url.endsWith('/pickup')
        const filename = isPickup
          ? '提货单-五车验收.pdf'
          : `送货单-车${Number(body.deliveryIndex) + 1}-${deliveryVehicleNumbers[Number(body.deliveryIndex)]}.pdf`

        return new Response('%PDF-1.4 test', {
          status: 200,
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(filename)}`,
            ...(typeof body.deliveryIndex === 'number'
              ? { 'X-Formdesk-Delivery-Index': String(body.deliveryIndex) }
              : {}),
          },
        })
      }

      return new Response('{}', { status: 200 })
    })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      const deliveryCalls = vi
        .mocked(fetch)
        .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
      expect(deliveryCalls).toHaveLength(5)
    })

    const pickupCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/pickup'))
    const deliveryCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const deliveryBodies = deliveryCalls.map(([, init]) => JSON.parse(String(init?.body)))

    expect(pickupCalls).toHaveLength(1)
    expect(deliveryBodies.map((body) => body.deliveryIndex)).toEqual([0, 1, 2, 3, 4])
    expect(showDirectoryPicker).not.toHaveBeenCalled()
    expect(downloadedFilenames).toEqual([
      '提货单-五车验收.pdf',
      '送货单-车1-鲁BH3059.pdf',
      '送货单-车2-鲁BH3060.pdf',
      '送货单-车3-苏C3061.pdf',
      '送货单-车4-浙D3062.pdf',
      '送货单-车5-皖E3063.pdf',
    ])
    expect(
      vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf-bundle')),
    ).toBe(false)
  })

  it('stops multi-vehicle export and preserves the draft when a delivery response lacks its vehicle index', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '天津')

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-徐州
车号：鲁BH3059
车型：12.5米箱车
装运数量：1000件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-苏州
车号：鲁BH3060
车型：13米箱车
装运数量：875件
司机姓名：王强
电话：18663574696
身份证：371522198510295117
批次：20260103 80 袋；20260104 76 袋`,
      },
    })
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: {
        value: `提货日期：4月2日
起止地：天津-南京
车号：鲁BH3061
车型：9.6米箱车
装运数量：600件
司机姓名：张伟
电话：13800000003
身份证：320102199001011234
批次：20260105 72 袋；20260106 68 袋`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(3)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')

    vi.mocked(fetch).mockImplementation(async (url, init) => {
      if (String(url).endsWith('/api/document-export/pdf/delivery')) {
        const deliveryIndex = JSON.parse(String(init?.body)).deliveryIndex
        return new Response('{}', {
          status: 200,
          headers: deliveryIndex === 1 ? {} : { 'X-Formdesk-Delivery-Index': String(deliveryIndex) },
        })
      }

      return new Response('{}', { status: 200 })
    })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))

    await waitFor(() => {
      expect(screen.getByText(/服务端版本过旧或不支持多车送货单导出/)).toBeInTheDocument()
    })

    const deliveryCalls = vi
      .mocked(fetch)
      .mock.calls.filter(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))

    expect(deliveryCalls.map(([, init]) => JSON.parse(String(init?.body)).deliveryIndex)).toEqual([0, 1])
    expect(screen.getByLabelText('客户')).toHaveValue('customer-tastient')
    expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    expect(screen.getByLabelText('提货仓')).toHaveValue('天津')
    expect(screen.getByRole('button', { name: '制单导出' })).toBeEnabled()
    expect(screen.queryByText(/份 PDF 已导出/)).not.toBeInTheDocument()
  })

  it('splits shared-delivery multi-vehicle details into separate delivery previews', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.clear(screen.getByLabelText('提货仓'))
    await userEvent.type(screen.getByLabelText('提货仓'), '重庆')
    await userEvent.clear(screen.getByLabelText('收货仓'))
    await userEvent.type(screen.getByLabelText('收货仓'), '西安')
    await userEvent.clear(screen.getByLabelText('收货人'))
    await userEvent.type(screen.getByLabelText('收货人'), '刘亚彬')
    await userEvent.clear(screen.getByLabelText('收货电话'))
    await userEvent.type(screen.getByLabelText('收货电话'), '13592511662')

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `提货日期：2026/06/13
车号：陕B3217挂
车型：13米高栏
目的地：宝鸡
接收人：第一车原接收人
装运数量：1500件
司机姓名：温永杰
电话：13514729809
批次：20260101 100 袋；20260102 94 袋
备注：随货coa`,
      },
    })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), {
      target: {
        value: `提货日期：2026/06/13
车号：豫K02272
车型：6.8米高栏
目的地：渭南
接收人：第二车原接收人
装运数量：700件
司机姓名：崔斯睿
电话：15503919013
批次：20260103 80 袋；20260104 76 袋
备注：随货coa`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(2)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')

    const deliverySheets = Array.from(container.querySelectorAll('.paper-sheet.delivery-sheet'))

    expect(deliverySheets[0]).toHaveTextContent('1500')
    expect(deliverySheets[0]).toHaveTextContent('批次')
    expect(deliverySheets[0]).toHaveTextContent('20260101 100 袋 20260102 94 袋')
    expect(deliverySheets[0]).not.toHaveTextContent('20260103 80 袋')
    expect(within(deliverySheets[0] as HTMLElement).getByRole('button', { name: /送货单第1行批次/ }).textContent).toBe(
      '20260101 100 袋\n20260102 94 袋',
    )
    expect(deliverySheets[0]).toHaveTextContent(/陕B3217挂|13米高栏|温永杰|13514729809/)
    expect(deliverySheets[0]).not.toHaveTextContent(/豫K02272|6.8米高栏|崔斯睿|15503919013/)
    expect(deliverySheets[1]).toHaveTextContent('700')
    expect(deliverySheets[1]).toHaveTextContent('批次')
    expect(deliverySheets[1]).toHaveTextContent('20260103 80 袋 20260104 76 袋')
    expect(deliverySheets[1]).not.toHaveTextContent('20260101 100 袋')
    expect(within(deliverySheets[1] as HTMLElement).getByRole('button', { name: /送货单第1行批次/ }).textContent).toBe(
      '20260103 80 袋\n20260104 76 袋',
    )
    expect(deliverySheets[1]).toHaveTextContent(/豫K02272|6.8米高栏|崔斯睿|15503919013/)
    expect(deliverySheets[1]).not.toHaveTextContent(/陕B3217挂|13米高栏|温永杰|13514729809/)

    const secondDelivery = within(deliverySheets[1] as HTMLElement)
    await userEvent.click(secondDelivery.getByRole('button', { name: '收货人：第二车原接收人' }))
    const secondReceiver = secondDelivery.getByRole('textbox', { name: '快速填写-收货人' })
    expect(secondReceiver).toHaveValue('第二车原接收人')
    await userEvent.clear(secondReceiver)
    await userEvent.type(secondReceiver, '第二车收货人')
    await userEvent.tab()

    expect(deliverySheets[0]).toHaveTextContent('刘亚彬')
    expect(deliverySheets[0]).not.toHaveTextContent('第二车收货人')
    expect(deliverySheets[1]).toHaveTextContent('第二车收货人')

    await userEvent.click(secondDelivery.getByRole('button', { name: '发货日期：2026/06/13' }))
    const secondShippingDate = secondDelivery.getByLabelText('快速填写-发货日期')
    await userEvent.click(secondShippingDate)
    await userEvent.click(screen.getByRole('button', { name: '选择 2026-06-20' }))

    await waitFor(() => {
      expect(within(deliverySheets[0] as HTMLElement).getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
      expect(secondDelivery.getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
    })

    await userEvent.click(screen.getByRole('button', { name: '放大送货单预览：第2份，渭南' }))
    const expandedSecondDelivery = within(screen.getByRole('dialog', { name: '送货单放大审阅：第2份，渭南' }))
    expect(expandedSecondDelivery.getByRole('button', { name: '发货日期：2026/06/20' })).toBeInTheDocument()
    await userEvent.click(expandedSecondDelivery.getByRole('button', { name: '关闭放大预览' }))

    await userEvent.click(secondDelivery.getByRole('button', { name: '目的地城市：渭南' }))
    const secondDestination = secondDelivery.getByRole('textbox', { name: '快速填写-目的地城市' })
    expect(secondDestination).toHaveValue('渭南')
    await userEvent.clear(secondDestination)
    await userEvent.type(secondDestination, '咸阳')
    await userEvent.tab()

    expect(deliverySheets[0]).toHaveTextContent('目的地城市宝鸡')
    expect(deliverySheets[0]).not.toHaveTextContent('目的地城市咸阳')
    expect(deliverySheets[1]).toHaveTextContent('目的地城市咸阳')
  })

  it('adjusts arrival date from the pickup date offset controls and reverse-syncs manual edits', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.clear(screen.getByLabelText('提货日期'))
    await userEvent.type(screen.getByLabelText('提货日期'), '2026-04-02')

    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-03')
    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(1)

    await userEvent.click(screen.getByRole('button', { name: '到货日期减少一天' }))

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(0)
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-02')

    await userEvent.click(screen.getByRole('button', { name: '到货日期增加一天' }))
    await userEvent.click(screen.getByRole('button', { name: '到货日期增加一天' }))

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(2)
    expect(screen.getByLabelText('到货日期')).toHaveValue('2026-04-04')

    await userEvent.clear(screen.getByLabelText('到货日期'))
    await userEvent.type(screen.getByLabelText('到货日期'), '2026-04-05')

    expect(screen.getByLabelText('到货偏移天数')).toHaveValue(3)
  })

  it('copies the single-vehicle raw input template from the recognition panel', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    expect(screen.getByRole('button', { name: '单车模式' })).toHaveAttribute('aria-pressed', 'true')
    const rawInput = screen.getByLabelText('原文识别')
    expect(rawInput).toHaveValue('')
    expect(rawInput).toHaveAttribute('placeholder', `提货日期：2026/09/01
起止地：青岛-徐州
车号：京A12345
车型：9.6米厢式车
产品：维艺起酥油
装运数量：194件
司机姓名：张三
电话：13900000001
身份证：110101199001010012
批次：20260101 100袋；20260102 94袋

备注：随货 COA
本车实装194件，需要换纸箱2个`)
    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(`提货日期：
起止地：
车号：
车型：
产品：
装运数量：
司机姓名：
电话：
身份证：
批次：；

备注：随货 COA
本车实装*件，需要换纸箱*个`)
    expect(rawInput).toHaveValue('')
    expect(screen.getByText('模板已复制。')).toBeInTheDocument()
  })

  it('keeps the raw-input example as placeholder-only guidance', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const rawInput = screen.getByLabelText('原文识别')
    const placeholder = rawInput.getAttribute('placeholder')

    expect(placeholder).toContain('起止地：青岛-徐州')
    expect(placeholder).toContain('批次：20260101 100袋；20260102 94袋')
    expect(placeholder).not.toContain('运价：')
    expect(rawInput).toHaveValue('')

    await userEvent.type(rawInput, '提货日期：2026/09/02')
    expect(rawInput).toHaveValue('提货日期：2026/09/02')

    await userEvent.clear(rawInput)
    expect(rawInput).toHaveValue('')
    expect(rawInput).toHaveAttribute('placeholder', placeholder)
  })

  it('shows all multi-vehicle recognition slots before vehicles are added on the right', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByLabelText('原文识别')).not.toBeInTheDocument()
    expect(screen.getAllByLabelText(/第\d车原文识别/)).toHaveLength(5)
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    expect(screen.getAllByLabelText(/第\d车原文识别/)).toHaveLength(5)
    expect(screen.getByLabelText('第2车车号')).toBeInTheDocument()
    expect(screen.queryByLabelText('第1车识别结果')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选择第1车产品' })).not.toBeInTheDocument()
    expect(container.querySelector('.draft-top__right')).toContainElement(
      screen.getByRole('heading', { name: '产品和运输信息' }),
    )
    for (const textarea of screen.getAllByLabelText(/第\d车原文识别/)) {
      const placeholder = textarea.getAttribute('placeholder') ?? ''
      expect(placeholder).toContain('提货日期：2026/09/01')
      expect(placeholder).toContain('起止地：青岛-徐州')
      expect(placeholder).toContain('批次：20260101 100袋；20260102 94袋')
      expect(placeholder).not.toContain('运价：')
      expect(placeholder).toContain('产品：维艺起酥油')
    }

    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    const copiedTemplate = vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0] ?? ''
    expect(copiedTemplate).toContain('提货日期：')
    expect(copiedTemplate).toContain('起止地：')
    expect(copiedTemplate).toContain('车号：')
    expect(copiedTemplate).toContain('装运数量：')
    expect(copiedTemplate).toContain('批次：；')
    expect(copiedTemplate).not.toContain('运价：')
    expect(copiedTemplate).toContain('产品：')
    expect(copiedTemplate).not.toContain('客户：')
    expect(copiedTemplate).not.toContain('送达仓：')
    expect(copiedTemplate).not.toContain('接收人：')

    const removeVehicleButtons = screen.getAllByRole('button', { name: '删除车辆' })
    expect(removeVehicleButtons[1]).toHaveClass('danger-subtle-button')
    await userEvent.click(removeVehicleButtons[1])
    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))

    expect(screen.getByLabelText('原文识别')).toHaveValue('')
  })

  it('compacts a later multi-vehicle recognition slot into the first parsed vehicle without losing its raw text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    fireEvent.change(screen.getByLabelText('第3车原文识别'), {
      target: { value: '车号：沪A30003\n装运数量：100件' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A30003')
    expect(screen.getByLabelText('第1车原文识别')).toHaveValue('车号：沪A30003\n装运数量：100件')
  })

  it('recognizes actual loaded packages as pickup values and keeps shipment quantity for delivery', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    await userEvent.type(
      screen.getByLabelText('原文识别'),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
本车实装1800件，需要换纸箱75个`,
    )
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getAllByPlaceholderText('提货件数')[0]).toHaveValue('1800')
    expect(screen.getAllByPlaceholderText('送货件数')[0]).toHaveValue('1875')
    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('28.8吨')
    expect(screen.getAllByPlaceholderText('送货吨数')[0]).toHaveValue('30吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('28.8吨')
    expect(container.querySelector('.pickup-sheet')).toHaveTextContent('1800 箱')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('30吨')
    expect(container.querySelector('.delivery-sheet__detail')).toHaveTextContent('1875')
  })

  it('falls back to legacy copy when the Clipboard API is unavailable', async () => {
    const execCommand = vi.fn(() => true)
    Object.defineProperty(document, 'execCommand', {
      configurable: true,
      value: execCommand,
    })
    vi.stubGlobal('navigator', {
      ...navigator,
      clipboard: undefined,
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '复制模板' }))

    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(screen.getByText('模板已复制。')).toBeInTheDocument()
  })

  it('syncs pickup date with delivery shipping date and calculates tonnage by product specification', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.clear(screen.getAllByPlaceholderText('提货件数')[0])
    await userEvent.type(screen.getAllByPlaceholderText('提货件数')[0], '1875')

    expect(screen.getAllByPlaceholderText('提货吨数')[0]).toHaveValue('30吨')

    await userEvent.clear(screen.getByLabelText('提货日期'))
    await userEvent.type(screen.getByLabelText('提货日期'), '2026-04-02')

    expect(screen.getByLabelText('提货日期')).toHaveValue('2026-04-02')
    expect(container.querySelector('.delivery-sheet__meta--dispatch')).toHaveTextContent('2026/04/02')
  })

  it('shows only the current FormDesk profile and lets the account update its own signature', async () => {
    const accountBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        signatureImage: 'data:image/png;base64,junyu-signature',
        customerIds: ['customer-tastient', 'customer-fresh'],
      },
    }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(accountBootstrap), { status: 200 })
      }

      if (url.endsWith('/api/account/signature') && init?.method === 'PUT') {
        const body = JSON.parse(String(init.body))

        return new Response(
          JSON.stringify({
            ...accountBootstrap,
            currentUser: {
              ...accountBootstrap.currentUser,
              signatureImage: body.signatureImage,
            },
            authenticatedUser: {
              ...accountBootstrap.currentUser,
              signatureImage: body.signatureImage,
            },
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: init?.method === 'GET' ? 404 : 200 })
    })
    const fetchMock = vi.mocked(fetch)
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '偏好设置' }))
    expect(await screen.findByRole('heading', { name: '偏好设置' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '个人签名' }))

    expect(container.querySelector('.accounts-layout')).toHaveClass('accounts-layout--single')
    expect(screen.getByRole('heading', { name: '当前账号' })).toBeInTheDocument()
    expect(screen.getAllByText(accountBootstrap.currentUser.username).length).toBeGreaterThan(0)
    expect(within(container.querySelector('.accounts-layout') as HTMLElement).getByText('管理员')).toBeInTheDocument()
    expect(screen.getByText(/塔斯汀/)).toBeInTheDocument()
    expect(screen.getByText(/鲜生活/)).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '当前账号签名' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑账号/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改密码/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重置初始密码/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /模拟账号/i })).not.toBeInTheDocument()

    expect(screen.getByRole('button', { name: '移除签名' })).toHaveClass('danger-subtle-button')
    await userEvent.click(screen.getByRole('button', { name: '移除签名' }))
    await userEvent.click(screen.getByRole('button', { name: '保存签名' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/account/signature',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ signatureImage: '' }),
      }),
    )
    expect(fetchMock).not.toHaveBeenCalledWith('/trada/formdesk/api/users', expect.anything())
  })

  it('lets non-admin users view their own FormDesk profile without account management controls', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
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

      return new Response('{}', { status: init?.method === 'GET' ? 403 : 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '偏好设置' }))
    expect(await screen.findByRole('heading', { name: '偏好设置' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '个人签名' }))
    expect(screen.getAllByText('Jessie').length).toBeGreaterThan(0)
    expect(screen.getByText('普通用户', { selector: 'dd' })).toBeInTheDocument()
    expect(screen.getByText(/塔斯汀/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /创建账号/i })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /修改密码/i })).not.toBeInTheDocument()
  })

  it('preserves selected contract numbers across next-order reset in the same session and resets on fresh load', async () => {
    const firstRender = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('客户'), 'customer-tastient')
    selectChoice(screen.getByLabelText('合同编号'), 'UP-2026-001')
    await userEvent.type(screen.getByLabelText('原文识别'), `客户：塔斯汀
提货日期：2026/06/13
起止地：天津-徐州
接收人：徐州收货人
车号：陕B3217挂
装运数量：1500件
司机姓名：温永杰
电话：13514729809`)
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    vi.mocked(fetch).mockImplementation(async (input) => {
      const url = String(input)
      if (url.includes('/api/document-export/pdf/')) {
        return new Response('%PDF-1.4 test', {
          status: 200,
          headers: {
            'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent('单据.pdf')}`,
          },
        })
      }
      return new Response(JSON.stringify(bootstrap), { status: 200 })
    })

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true)
    })

    await waitFor(() => {
      expect(screen.getByLabelText('合同编号')).toHaveTextContent('UP-2026-001')
      expect(screen.getByLabelText('第1车车号')).toHaveValue('')
    })

    firstRender.unmount()

    // Returning in the same tab restores the next-order draft from sessionStorage.
    const sameTabRender = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    expect(screen.getByLabelText('合同编号')).toHaveTextContent('UP-2026-001')
    sameTabRender.unmount()

    // Simulating a fresh tab / re-login starts with an unselected contract number.
    window.sessionStorage.clear()
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    expect(screen.getByLabelText('合同编号')).not.toHaveTextContent('UP-2026-001')
  })

})
