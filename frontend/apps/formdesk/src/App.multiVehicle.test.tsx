import { fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { createBlankDraftValues } from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import { type BootstrapPayload, type DraftFormValues, type DraftLineItem } from '../shared/types'
import { selectChoice } from './testChoice'
import { render, createBootstrap, installAppTestMocks, appStyles, CARGO_RAW_INPUT_TEMPLATE_FOR_TEST, VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST } from '../tests/fixtures/appTestFixtures'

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

  it('exposes manual cargo additions and synchronized multi-line controls in both panels', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })

    expect(screen.queryByRole('button', { name: '添加车辆' })).not.toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(recognitionPanel).queryByRole('button', { name: '添加货物填写框' })).not.toBeInTheDocument()
    expect(within(cargoPanel).getByRole('button', { name: '添加货物' })).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' })).toBeInTheDocument()
    expect(within(cargoPanel).getByRole('button', { name: '添加货物' })).toBeInTheDocument()

    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(2)
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.queryAllByLabelText(/第1车货物\d+车号/)).toHaveLength(0)

    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(3)
    expect(screen.getByLabelText('第1车货物3原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    expect(screen.getByRole('button', { name: '添加车辆' })).toBeInTheDocument()
    expect(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' })).toHaveAttribute('aria-pressed', 'false')
    expect(within(recognitionPanel).queryByRole('button', { name: '添加货物填写框' })).not.toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const multiVehicleCargoButtons = within(recognitionPanel).getAllByRole('button', { name: '添加货物填写框' })
    expect(multiVehicleCargoButtons.length).toBeGreaterThan(1)
    await userEvent.click(multiVehicleCargoButtons[1])
    expect(screen.getByLabelText('第2车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第2车货物2产品')).toBeInTheDocument()
  })

  it('adds a manual second product after partial recognition without losing the first cargo or vehicle', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    fireEvent.change(screen.getByLabelText('原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三\n产品：起酥油\n装运数量：194件\n批次：FIRST-001' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    const firstProduct = (screen.getByLabelText('第1车货物1产品') as HTMLElement).textContent
    fireEvent.change(screen.getByLabelText('第1车货物1提货件数'), { target: { value: '195' } })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))

    expect(screen.getAllByRole('button', { name: '关闭多行模式' })).toHaveLength(2)
    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')
    expect(screen.getByLabelText('第1车司机')).toHaveValue('张三')
    expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent(firstProduct || '')
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('195')
    expect(screen.getByLabelText('第1车货物1批次')).toHaveValue('FIRST-001')
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue('产品：起酥油\n装运数量：194件\n批次：FIRST-001')
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('')
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    fireEvent.change(screen.getByLabelText('第1车货物2提货件数'), { target: { value: '20' } })
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getAllByRole('button', { name: '开启多行模式' })).toHaveLength(2)
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
    for (let count = 2; count < 5; count += 1) {
      await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    }
    expect(screen.getAllByLabelText(/第1车货物\d+提货件数/)).toHaveLength(5)
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    expect(screen.getByText('最多可维护 5 条货物，请先删除不需要的货物。')).toBeInTheDocument()
    expect(screen.getAllByLabelText(/第1车货物\d+提货件数/)).toHaveLength(5)
    expect(screen.getByLabelText('第1车货物1提货件数')).toHaveValue('195')
    expect(screen.getByLabelText('第1车货物2提货件数')).toHaveValue('20')
  })

  it('puts fill-in templates in multi-line boxes and copies each box separately', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const headerCopyButton = screen.getByRole('button', { name: '复制模板' })
    expect(headerCopyButton.parentElement).toHaveClass('recognition-action-stack')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    expect(within(recognitionPanel).queryByRole('button', { name: '复制模板' })).not.toBeInTheDocument()
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveAttribute(
      'placeholder',
      VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST,
    )
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveAttribute(
      'placeholder',
      CARGO_RAW_INPUT_TEMPLATE_FOR_TEST,
    )

    await userEvent.click(screen.getByRole('button', { name: '复制第1车车辆信息模板' }))
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(screen.getByRole('button', { name: '复制第1车货物1模板' }))
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0]).toBe(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    await userEvent.click(screen.getByRole('button', { name: '复制第1车车辆信息模板' }))
    expect(vi.mocked(navigator.clipboard.writeText).mock.calls.at(-1)?.[0]).toBe(
      '车号：沪A10001\n司机姓名：张三',
    )

    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByRole('button', { name: '复制第1车货物2模板' })).toBeInTheDocument()

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByRole('button', { name: '复制模板' }).parentElement).toHaveClass('recognition-action-stack')
    expect(screen.getByLabelText('原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
  })

  it('does not treat unfilled multi-line templates as pasted recognition text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByText('请先粘贴原始信息。')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(VEHICLE_RAW_INPUT_TEMPLATE_FOR_TEST)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByLabelText('原文识别')).toHaveValue('')
    expect(screen.getByRole('button', { name: '复制模板' })).toBeInTheDocument()
  })

  it('writes right-side product selections into the matching raw input without replacing manual text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const firstRawInput = screen.getByLabelText('原文识别')
    fireEvent.change(firstRawInput, {
      target: { value: '提货日期：2026/09/02\n车号：沪A10001\n产品：旧产品\n批次：MANUAL-001' },
    })

    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    expect(firstRawInput).toHaveValue(
      '提货日期：2026/09/02\n车号：沪A10001\n产品：维艺起酥油\n批次：MANUAL-001',
    )

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    const secondRawInput = screen.getByLabelText('第1车货物2原文识别')
    fireEvent.change(secondRawInput, { target: { value: '批次：MANUAL-002' } })

    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')

    expect(secondRawInput).toHaveValue('批次：MANUAL-002\n产品：维艺起酥油')
  })

  it('keeps vehicle information separate from cargo raw inputs in multi-line mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const combinedRawInput = screen.getByLabelText('原文识别')
    const vehicleText = '提货日期：2026/09/02\n车号：沪A10001\n车型：9.6米厢式车\n司机姓名：张三\n电话：13800000001'
    const cargoText = '产品：旧产品\n装运数量：100件\n批次：MANUAL-001'
    fireEvent.change(combinedRawInput, {
      target: {
        value: '提货日期：2026/09/02\n车号：沪A10001\n车型：9.6米厢式车\n产品：旧产品\n装运数量：100件\n司机姓名：张三\n电话：13800000001\n批次：MANUAL-001',
      },
    })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const vehicleRawInput = screen.getByLabelText('第1车车辆信息原文识别')
    const firstCargoRawInput = screen.getByLabelText('第1车货物1原文识别')

    expect(vehicleRawInput).toHaveValue(vehicleText)
    expect(firstCargoRawInput).toHaveValue(cargoText)

    selectChoice(screen.getByLabelText('产品'), 'product-butter')

    expect(vehicleRawInput).toHaveValue(vehicleText)
    expect(firstCargoRawInput).toHaveValue(
      '产品：维艺起酥油\n装运数量：100件\n批次：MANUAL-001',
    )
    expect((vehicleRawInput as HTMLTextAreaElement).value).not.toContain('产品：')
    expect((firstCargoRawInput as HTMLTextAreaElement).value).not.toContain('车号：')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    expect(screen.getByLabelText('原文识别')).toHaveValue(
      `${vehicleText}\n\n产品：维艺起酥油\n装运数量：100件\n批次：MANUAL-001`,
    )
  })

  it('keeps each multi-vehicle raw input attached to its own cargo during recognition', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: '产品：起酥油\n装运数量：100件\n批次：A-001' },
    })
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: '车号：苏B20002\n司机姓名：李四' },
    })
    fireEvent.change(screen.getByLabelText('第2车货物1原文识别'), {
      target: { value: '产品：起酥油\n装运数量：80件\n批次：B-001' },
    })

    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')
    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('100')
    await userEvent.click(screen.getByRole('button', { name: '展开第2车明细' }))
    expect(screen.getByLabelText('第2车车号')).toHaveValue('苏B20002')
    expect(screen.getByLabelText('第2车货物1送货件数')).toHaveValue('80')
    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue('车号：苏B20002\n司机姓名：李四')
  })

  it('preserves separate vehicle and cargo raw inputs after closing and reopening multi-line mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(recognitionPanel).getAllByRole('button', { name: '添加货物填写框' })[0])

    const expectedRawInputs = {
      vehicle1: '车号：沪A10001\n司机姓名：张三',
      vehicle1Cargo1: '产品：起酥油\n装运数量：100件\n批次：A-001',
      vehicle1Cargo2: '产品：奶油芝士\n装运数量：50件\n批次：A-002',
      vehicle2: '车号：苏B20002\n司机姓名：李四',
      vehicle2Cargo1: '产品：起酥油\n装运数量：80件\n批次：B-001',
    }
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: expectedRawInputs.vehicle1 },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: expectedRawInputs.vehicle1Cargo1 },
    })
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: expectedRawInputs.vehicle1Cargo2 },
    })
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: expectedRawInputs.vehicle2 },
    })
    fireEvent.change(screen.getByLabelText('第2车货物1原文识别'), {
      target: { value: expectedRawInputs.vehicle2Cargo1 },
    })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '关闭多行模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))

    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue(expectedRawInputs.vehicle1)
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue(expectedRawInputs.vehicle1Cargo1)
    expect(screen.getByLabelText('第1车货物2原文识别')).toHaveValue(expectedRawInputs.vehicle1Cargo2)
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue(expectedRawInputs.vehicle2)
    expect(screen.getByLabelText('第2车货物1原文识别')).toHaveValue(expectedRawInputs.vehicle2Cargo1)
  })

  it('preserves vehicle raw text when the first cargo is removed', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: { value: '车号：沪A10001\n司机姓名：张三' },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: { value: '产品：起酥油\n批次：FIRST-001' },
    })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: '产品：起酥油\n批次：SECOND-002' },
    })

    const removeCargoButtons = within(cargoPanel).getAllByRole('button', { name: '删除货物' })
    expect(removeCargoButtons).toHaveLength(2)
    removeCargoButtons.forEach((button) => {
      expect(button).toHaveClass('icon-button', 'icon-button--danger', 'cargo-row__remove')
      expect(button).toHaveTextContent('')
      expect(button).toHaveAttribute('title', '删除货物')
    })
    await userEvent.click(removeCargoButtons[0])

    expect(screen.getByLabelText('第1车车辆信息原文识别')).toHaveValue('车号：沪A10001\n司机姓名：张三')
    expect(screen.getByLabelText('第1车货物1原文识别')).toHaveValue('产品：起酥油\n批次：SECOND-002')
    expect(screen.queryByLabelText('第1车货物2原文识别')).not.toBeInTheDocument()
  })

  it('does not hide an unrecognized vehicle raw input when switching back to single mode', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    fireEvent.change(screen.getByLabelText('第2车车辆信息原文识别'), {
      target: { value: '车号：苏B20002\n司机姓名：李四' },
    })

    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))

    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByLabelText('第2车车辆信息原文识别')).toHaveValue('车号：苏B20002\n司机姓名：李四')
    expect(screen.getByText('当前已有多辆车，请先删除多余车辆后再切换单车模式。')).toBeInTheDocument()
  })

  it('reuses an earlier freed vehicle slot for later cargo without reordering the remaining vehicles', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    for (let index = 0; index < 4; index += 1) {
      await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    }
    await userEvent.type(screen.getByLabelText('第5车车号'), '沪A50005')
    await userEvent.click(screen.getAllByRole('button', { name: '删除车辆' })[1])
    expect(screen.getByLabelText('第4车车号')).toHaveValue('沪A50005')

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getAllByRole('button', { name: '添加货物' }).at(-1) as HTMLElement)

    expect(screen.getByLabelText('第4车车号')).toHaveValue('沪A50005')
    expect(screen.getByLabelText('第4车货物2产品')).toBeInTheDocument()
    expect(screen.getByLabelText('第4车货物2原文识别')).toHaveValue(CARGO_RAW_INPUT_TEMPLATE_FOR_TEST)
  })

  it('recognizes two cargo inputs into the same vehicle with independent products and quantities', async () => {
    const multiProductBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          {
            id: 'product-cheese',
            officialName: '安佳奶油芝士',
            aliasName: '奶油芝士',
            specification: '12kg/箱',
            unit: '箱',
            requiresContract: true,
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(multiProductBootstrap), { status: 200 }))

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const recognitionPanel = screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(within(recognitionPanel).getByRole('button', { name: '添加货物填写框' }))
    fireEvent.change(screen.getByLabelText('第1车车辆信息原文识别'), {
      target: {
        value: `提货日期：2026/09/02
起止地：青岛-徐州
车号：沪A10001
司机姓名：张三`,
      },
    })
    fireEvent.change(screen.getByLabelText('第1车货物1原文识别'), {
      target: {
        value: `产品：起酥油
装运数量：100件
批次：BUTTER-001`,
      },
    })
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: {
        value: `产品：奶油芝士
装运数量：50件
批次：CHEESE-002`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('安佳奶油芝士')
    })
    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('100')
    expect(screen.getByLabelText('第1车货物2送货件数')).toHaveValue('50')
    expect(screen.getByLabelText('第1车货物1批次')).toHaveValue('BUTTER-001')
    expect(screen.getByLabelText('第1车货物2批次')).toHaveValue('CHEESE-002')
    expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(1)
  })

  it('keeps an existing first cargo aligned when only the newly added cargo has recognition text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    fireEvent.change(screen.getByLabelText('第1车货物1送货件数'), { target: { value: '77' } })
    const cargoPanel = screen.getByRole('region', { name: '产品和运输信息' })
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(within(cargoPanel).getByRole('button', { name: '添加货物' }))
    fireEvent.change(screen.getByLabelText('第1车货物2原文识别'), {
      target: { value: '产品：起酥油\n装运数量：50件\n批次：ONLY-SECOND' },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('77')
    expect(screen.getByLabelText('第1车货物2送货件数')).toHaveValue('50')
    expect(screen.getByLabelText('第1车货物2批次')).toHaveValue('ONLY-SECOND')
  })

  it('keeps batch separators inside the same cargo cell and exposes draft tools through shared surfaces', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    const batch = screen.getByLabelText('第1车货物1批次')
    expect(batch).toHaveAttribute('rows', '1')
    fireEvent.change(batch, { target: { value: '20260101 100袋；20260102 94袋;20260103 20袋' } })
    expect(batch).toHaveValue('20260101 100袋\n20260102 94袋\n20260103 20袋')
    expect(screen.getAllByLabelText(/第1车货物\d+批次/)).toHaveLength(1)

    const toolbar = screen.getByRole('group', { name: '制单工具' })
    const checkButton = within(toolbar).getByRole('button', { name: '制单检查' })
    const signingButton = within(toolbar).getByRole('button', { name: '签章设置' })
    expect(container.querySelector('.draft-floating-export')).toBeNull()
    expect(appStyles).not.toContain('draft-signing-panel--floating')
    expect(appStyles).not.toMatch(/\.draft-completion\s*\{[^}]*position:\s*fixed/)
    expect(appStyles).toMatch(/\.draft-delivery-dock\s*\{[\s\S]*position:\s*sticky[\s\S]*bottom:\s*0/)
    expect(appStyles).not.toContain('.draft-completion__missing-badge')
    expect(appStyles).toMatch(/\.cargo-row \.line-item__batch-input\s*\{[\s\S]*height:\s*var\(--control-height\)/)

    checkButton.focus()
    await userEvent.keyboard('{Enter}')
    const completion = screen.getByRole('dialog', { name: '制单完成度' })
    expect(within(toolbar).getByRole('status', { name: /缺少 \d+ 项必填信息/ })).toHaveTextContent(/^\d+$/)
    expect(within(completion).getByRole('button', { name: '定位第一个缺失字段' })).toHaveFocus()

    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(checkButton).toHaveFocus())

    await userEvent.click(signingButton)
    const signingDialog = screen.getByRole('dialog', { name: '签章设置' })
    expect(within(signingDialog).getByRole('heading', { name: '个人默认信息' })).toBeInTheDocument()
    expect(within(signingDialog).getByRole('heading', { name: '本单用章' })).toBeInTheDocument()
    expect(within(signingDialog).getByRole('heading', { name: '图层微调' })).toBeInTheDocument()
    expect(within(signingDialog).getByLabelText('负责人联系电话')).toHaveValue('13800000000')
    await userEvent.keyboard('{Escape}')
    await waitFor(() => expect(signingButton).toHaveFocus())
  })

  it('groups same-key cargo into one delivery preview while keeping different vehicles isolated', () => {
    const values = createBlankDraftValues(bootstrap, new Date('2026-04-29T00:00:00+08:00'))
    const line = values.lineItems[0]
    const resolved = resolveDocument(bootstrap, {
      ...values,
      lineItems: [
        { ...line, vehicleKey: 'vehicle-a', productId: 'product-butter', vehicleNumber: '沪A12345', driverName: '张三', pickupQuantity: '100', deliveryQuantity: '100', batch: '20260101 100袋' },
        { ...line, vehicleKey: 'vehicle-a', productId: 'product-butter', vehicleNumber: '沪A12345', driverName: '张三', pickupQuantity: '94', deliveryQuantity: '94', batch: '20260102 94袋' },
        { ...line, vehicleKey: 'vehicle-b', productId: 'product-butter', vehicleNumber: '苏B56789', driverName: '李四', pickupQuantity: '80', deliveryQuantity: '80', batch: '20260103 80袋' },
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments[0].lineItems.filter((item) => item.productId !== '')).toHaveLength(2)
    expect(resolved.deliveryDocuments[0].totalShipmentQuantity).toBe('194')
    expect(resolved.deliveryDocuments[1].vehicleNumber).toBe('苏B56789')
  })

  it('keeps separate vehicles in multi mode, blocks collapsing them to single mode, and assigns the next unique vehicle key', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    fireEvent.change(screen.getByLabelText('第1车原文识别'), { target: { value: '车号：沪A10001\n装运数量：100件' } })
    fireEvent.change(screen.getByLabelText('第2车原文识别'), { target: { value: '车号：沪A10002\n装运数量：100件' } })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(screen.getAllByText(/第[12]车/).length).toBeGreaterThanOrEqual(2)
    await userEvent.click(screen.getByRole('button', { name: '展开第2车明细' }))
    selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-butter')
    expect(screen.getByLabelText('第2车原文识别')).toHaveValue(
      '车号：沪A10002\n装运数量：100件\n产品：维艺起酥油',
    )
    await userEvent.click(screen.getByRole('button', { name: '单车模式' }))
    expect(screen.getByRole('button', { name: '多车模式' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('当前已有多辆车，请先删除多余车辆后再切换单车模式。')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    expect(screen.getByLabelText('第3车车号')).toBeInTheDocument()
  })

  it('keeps vehicle delivery details and repeated-cargo fields separately labelled', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.getByLabelText('第1车身份证')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车提货备注')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车送达仓')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货人')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货电话')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车客户收货时间')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车收货地址')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车送货备注')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车货物1提货吨数')).toBeInTheDocument()
    expect(screen.getByLabelText('第1车货物1送货吨数')).toBeInTheDocument()

    fireEvent.change(screen.getByLabelText('第1车送达仓'), { target: { value: '西安二仓' } })
    fireEvent.change(screen.getByLabelText('第1车收货人'), { target: { value: '李收货' } })
    fireEvent.change(screen.getByLabelText('第1车收货电话'), { target: { value: '13800000008' } })
    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    await userEvent.click(screen.getAllByRole('button', { name: '删除货物' })[0])

    const delivery = container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement
    expect(within(delivery).getByRole('button', { name: '送达仓：西安二仓' })).toBeInTheDocument()
    expect(within(delivery).getByRole('button', { name: '收货人：李收货' })).toBeInTheDocument()
    expect(within(delivery).getByRole('button', { name: '收货电话：13800000008' })).toBeInTheDocument()
  })

  it('keeps multi-vehicle products local to each cargo without creating vehicles from empty rows', async () => {
    const multiProductBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          {
            id: 'product-oil',
            officialName: '特级食用油',
            aliasName: '食用油',
            specification: '20L/桶',
            unit: '桶',
            requiresContract: true,
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(multiProductBootstrap), { status: 200 }))

    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    expect(screen.queryByLabelText('产品')).not.toBeInTheDocument()
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    })
    expect(screen.queryByLabelText('第2车车号')).not.toBeInTheDocument()
    await userEvent.type(screen.getByLabelText('第1车车号'), '沪A10001')
    expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await userEvent.type(screen.getByLabelText('第2车车号'), '沪A20002')
    expect(screen.getByLabelText('第2车车号')).toHaveValue('沪A20002')
    selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-oil')
    await waitFor(() => {
      expect(screen.getByLabelText('第2车货物1产品')).toHaveTextContent('特级食用油')
      expect(screen.getByLabelText('第2车车号')).toHaveValue('沪A20002')
    })

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(2)
    })
    const deliverySheets = container.querySelectorAll('.paper-sheet.delivery-sheet')
    expect(deliverySheets).toHaveLength(2)
    expect(deliverySheets[0]).toHaveTextContent('维艺起酥油')
    expect(deliverySheets[1]).toHaveTextContent('特级食用油')
  })

  it('synchronizes shared same-vehicle delivery fields edited from the formal preview before export', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    fireEvent.change(screen.getByLabelText('第1车原文识别'), {
      target: {
        value: `客户：塔斯汀
合同编号：UP-2026-001
提货日期：2026/06/13
起止地：天津-苏州
车号：陕B3217挂
车型：13米高栏
装运数量：1500件
司机姓名：温永杰
电话：13514729809`,
      },
    })
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(1)
    })
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    const sharedVehicleInputs = [
      ['第1车送达仓', '原送达仓'],
      ['第1车收货人', '原接收人'],
      ['第1车收货电话', '13800000008'],
      ['第1车客户收货时间', '09:00-11:00'],
      ['第1车收货地址', '原收货地址'],
    ] as const
    for (const [label, value] of sharedVehicleInputs) {
      await userEvent.clear(screen.getByLabelText(label))
      await userEvent.type(screen.getByLabelText(label), value)
    }

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('维艺起酥油')
    })

    const deliveryPreview = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    const previewChanges = [
      ['送达仓：原送达仓', '快速填写-送达仓', '新送达仓', '送达仓：新送达仓'],
      ['目的地城市：新送达仓', '快速填写-目的地城市', '新目的地', '目的地城市：新目的地'],
      ['收货人：原接收人', '快速填写-收货人', '新接收人', '收货人：新接收人'],
      ['收货电话：13800000008', '快速填写-收货电话', '13900000009', '收货电话：13900000009'],
      ['客户收货时间：09:00-11:00', '快速填写-客户收货时间', '14:00-16:00', '客户收货时间：14:00-16:00'],
      ['收货地址：原收货地址', '快速填写-收货地址', '新收货地址', '收货地址：新收货地址'],
    ] as const
    for (const [buttonName, editorLabel, value, updatedButtonName] of previewChanges) {
      await userEvent.click(deliveryPreview.getByRole('button', { name: buttonName }))
      const editor = deliveryPreview.getByLabelText(editorLabel)
      await userEvent.clear(editor)
      await userEvent.type(editor, value)
      await userEvent.tab()
      await waitFor(() => {
        expect(deliveryPreview.getByRole('button', { name: updatedButtonName })).toBeInTheDocument()
      })
    }

    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true)
    })

    const deliveryCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const exportedDraft = JSON.parse(String(deliveryCall?.[1]?.body)).draft as DraftFormValues
    const sameVehicleCargoes = exportedDraft.lineItems.slice(0, 2)

    expect(sameVehicleCargoes).toHaveLength(2)
    expect(new Set(sameVehicleCargoes.map((lineItem) => lineItem.vehicleKey)).size).toBe(1)
    for (const lineItem of sameVehicleCargoes) {
      expect(lineItem).toMatchObject({
        destinationName: '新目的地',
        receiverWarehouseName: '新目的地',
        receiverName: '新接收人',
        receiverPhone: '13900000009',
        receiverAddress: '新收货地址',
        customerReceivingTime: '14:00-16:00',
      })
    }

    const resolvedExport = resolveDocument(bootstrap, exportedDraft)
    expect(resolvedExport.deliveryDocuments).toHaveLength(1)
    expect(resolvedExport.deliveryDocuments[0]).toMatchObject({
      destinationName: '新目的地',
      receiverWarehouseName: '新目的地',
      receiverName: '新接收人',
      receiverPhone: '13900000009',
      receiverAddress: '新收货地址',
      customerReceivingTime: '14:00-16:00',
    })
  })

  it('backfills single-draft delivery details into the first multi-vehicle group without replacing its overrides', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    selectChoice(screen.getByLabelText('上游公司'), '星双耀食品供应链有限公司')
    selectChoice(screen.getByLabelText('产品'), 'product-butter')
    await userEvent.type(screen.getByLabelText('原文识别'), `客户：塔斯汀
合同编号：UP-2026-001
提货日期：2026/06/13
车号：陕B3217挂
车型：13米高栏
装运数量：1500件
司机姓名：温永杰
电话：13514729809`)
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    const wholeDraftFields = [
      ['提货仓', '天津'],
      ['收货仓', '整单送达仓'],
      ['收货人', '整单接收人'],
      ['收货电话', '13800000008'],
      ['收货地址', '整单收货地址'],
      ['客户收货时间', '09:00-11:00'],
    ] as const
    for (const [label, value] of wholeDraftFields) {
      await userEvent.clear(screen.getByLabelText(label))
      await userEvent.type(screen.getByLabelText(label), value)
    }

    const deliveryPreview = within(container.querySelector('.paper-sheet.delivery-sheet') as HTMLElement)
    await userEvent.click(deliveryPreview.getByRole('button', { name: '收货人：整单接收人' }))
    const receiverEditor = deliveryPreview.getByLabelText('快速填写-收货人')
    await userEvent.clear(receiverEditor)
    await userEvent.type(receiverEditor, '首车接收人')
    await userEvent.tab()
    await waitFor(() => {
      expect(deliveryPreview.getByRole('button', { name: '收货人：首车接收人' })).toBeInTheDocument()
    })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    const firstVehicleVisibleFields = [
      ['第1车送达仓', '整单送达仓'],
      ['第1车收货人', '首车接收人'],
      ['第1车收货电话', '13800000008'],
      ['第1车客户收货时间', '09:00-11:00'],
      ['第1车收货地址', '整单收货地址'],
    ] as const
    for (const [label, value] of firstVehicleVisibleFields) {
      expect(screen.getByLabelText(label)).toHaveValue(value)
    }

    await userEvent.click(within(screen.getByRole('heading', { name: '自动识别' }).closest('section') as HTMLElement).getByRole('button', { name: '开启多行模式' }))
    await userEvent.click(screen.getByRole('button', { name: '添加货物' }))
    selectChoice(screen.getByLabelText('第1车货物2产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物2产品')).toHaveTextContent('维艺起酥油')
    })
    await userEvent.click(screen.getByRole('button', { name: '制单导出' }))
    await waitFor(() => {
      expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))).toBe(true)
    })

    const deliveryCall = vi.mocked(fetch).mock.calls.find(([url]) => String(url).endsWith('/api/document-export/pdf/delivery'))
    const exportedDraft = JSON.parse(String(deliveryCall?.[1]?.body)).draft as DraftFormValues
    const sameVehicleCargoes = exportedDraft.lineItems.slice(0, 2)
    const expectedSharedFields: Record<string, string> = {
      destinationName: '整单送达仓',
      receiverWarehouseName: '整单送达仓',
      receiverName: '首车接收人',
      receiverPhone: '13800000008',
      receiverAddress: '整单收货地址',
      customerReceivingTime: '09:00-11:00',
    }

    for (const lineItem of sameVehicleCargoes) {
      for (const [field, value] of Object.entries(expectedSharedFields)) {
        expect(lineItem[field as keyof DraftLineItem]).toBe(value)
      }
    }
  })

  it('renders and edits second-vehicle delivery sheets independently without slot collisions', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    await userEvent.type(screen.getByLabelText('第1车车号'), '沪A10001')
    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))

    await waitFor(() => {
      expect(container.querySelectorAll('.paper-sheet.delivery-sheet')).toHaveLength(2)
    })

    const deliverySheets = container.querySelectorAll('.paper-sheet.delivery-sheet')
    const secondSheet = within(deliverySheets[1] as HTMLElement)

    await userEvent.click(secondSheet.getByRole('button', { name: /车号：/ }))
    const vehicleEditor = secondSheet.getByLabelText('快速填写-车号')
    await userEvent.clear(vehicleEditor)
    await userEvent.type(vehicleEditor, '沪B20002')
    await userEvent.tab()
    await waitFor(() => {
      expect(screen.getByLabelText('第2车车号')).toHaveValue('沪B20002')
      expect(screen.getByLabelText('第1车车号')).toHaveValue('沪A10001')
    })

    await userEvent.click(secondSheet.getByRole('button', { name: /收货人：/ }))
    const receiverEditor = secondSheet.getByLabelText('快速填写-收货人')
    await userEvent.clear(receiverEditor)
    await userEvent.type(receiverEditor, '二车收货人')
    await userEvent.tab()
    await waitFor(() => {
      expect(screen.getByLabelText('第2车收货人')).toHaveValue('二车收货人')
    })

    await userEvent.click(secondSheet.getByRole('button', { name: /送货单第1行送货件数/ }))
    const qtyEditor = secondSheet.getByLabelText('快速填写-送货单第1行送货件数')
    await userEvent.type(qtyEditor, '300')
    await userEvent.tab()
    await waitFor(() => {
      expect(screen.getByLabelText('第2车货物1送货件数')).toHaveValue('300')
      expect(screen.getByLabelText('第1车货物1送货件数')).toHaveValue('')
    })
  })

  it('defaults subsequent vehicles to the first vehicle product while allowing independent edits', async () => {
    const multiProductBootstrap: BootstrapPayload = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          {
            id: 'product-oil',
            officialName: '特级食用油',
            aliasName: '食用油',
            specification: '20L/桶',
            unit: '桶',
            requiresContract: true,
          },
        ],
      },
    }
    vi.mocked(fetch).mockImplementationOnce(async () => new Response(JSON.stringify(multiProductBootstrap), { status: 200 }))

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))

    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-butter')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await waitFor(() => {
      expect(screen.getByLabelText('第2车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    await userEvent.click(screen.getByRole('button', { name: '添加车辆' }))
    await waitFor(() => {
      expect(screen.getByLabelText('第3车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    selectChoice(screen.getByLabelText('第2车货物1产品'), 'product-oil')
    await waitFor(() => {
      expect(screen.getByLabelText('第2车货物1产品')).toHaveTextContent('特级食用油')
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('维艺起酥油')
      expect(screen.getByLabelText('第3车货物1产品')).toHaveTextContent('维艺起酥油')
    })

    // Changing vehicle 1 updates vehicle 3 (still following default) but keeps vehicle 2's override.
    selectChoice(screen.getByLabelText('第1车货物1产品'), 'product-oil')
    await waitFor(() => {
      expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('特级食用油')
      expect(screen.getByLabelText('第2车货物1产品')).toHaveTextContent('特级食用油')
      expect(screen.getByLabelText('第3车货物1产品')).toHaveTextContent('特级食用油')
    })
  })

})
