import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import App from './App'
import { createBootstrap, installAppTestMocks, render } from '../tests/fixtures/appTestFixtures'
import { selectChoice } from './testChoice'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('fills group receiving details after recognition, protects edits and chosen headers across customer changes', async () => {
  const b = createBootstrap()
  b.currentUser.username = 'lizizhao'
  b.currentUser.customerIds = []
  b.masterData.warehouses = [{ id: 'group-nanchang', customerId: 'legacy-group', destinationName: '南昌', warehouseName: '正新南昌仓', receiverName: '示例仓管', receiverPhone: '示例收货电话', receiverAddress: '示例南昌地址' }]
  b.receivingRelations = [{ customerId: 'customer-tastient', groupNames: ['示例集团'], warehouseIds: ['group-nanchang'] }, { customerId: 'customer-fresh', groupNames: [], warehouseIds: [] }]
  installAppTestMocks(b)
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toBeEnabled())
  fireEvent.change(screen.getByLabelText('原文识别'), { target: { value: '日期：11月8日\n起止：武汉-南昌\n车号：鄂A12345\n司机：示例司机\n电话：13800000000\n身份证号码：420100199001010000\n件数：1100\n备注：刷标签；随货coa' } })
  await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
  expect(screen.getByLabelText('收货仓')).toHaveValue('南昌')
  expect(screen.getByLabelText('收货人')).toHaveValue('')
  selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')
  await waitFor(() => expect(screen.getByLabelText('收货人')).toHaveValue('示例仓管'))
  selectChoice(screen.getByRole('combobox', { name: '提货抬头' }), 'service-giverny')
  fireEvent.change(screen.getByLabelText('收货人'), { target: { value: '手工收货员' } })
  fireEvent.change(screen.getByLabelText('收货电话'), { target: { value: '' } })
  selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-fresh')
  await waitFor(() => expect(screen.getByLabelText('收货地址')).toHaveValue(''))
  expect(screen.getByLabelText('收货人')).toHaveValue('手工收货员')
  expect(screen.getByLabelText('收货电话')).toHaveValue('')
  expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveValue('service-giverny')
  expect(screen.queryByRole('dialog', { name: '切换客户' })).not.toBeInTheDocument()
  selectChoice(screen.getByRole('combobox', { name: '客户' }), 'customer-tastient')
  await waitFor(() => expect(screen.getByLabelText('收货地址')).toHaveValue('示例南昌地址'))
  expect(screen.getByLabelText('收货人')).toHaveValue('手工收货员')
})

it('换客户后按目的地重新匹配，不沿用上个客户的自动仓名', async () => {
  const b = createBootstrap()
  b.masterData.warehouses = [
    { id: 'first', customerId: 'customer-tastient', destinationName: '南昌', warehouseName: '第一客户南昌库', receiverName: '第一仓管', receiverPhone: '第一电话', receiverAddress: '第一地址' },
    { id: 'second', customerId: 'customer-fresh', destinationName: '南昌', warehouseName: '第二客户南昌库', receiverName: '第二仓管', receiverPhone: '第二电话', receiverAddress: '第二地址' },
  ]
  b.receivingRelations = [{ customerId:'customer-tastient',groupNames:[],warehouseIds:[] },{ customerId:'customer-fresh',groupNames:[],warehouseIds:[] }]
  installAppTestMocks(b)
  render(<App />)
  await screen.findByRole('heading', { name:'制单台' })
  await waitFor(()=>expect(screen.getByRole('combobox',{name:'客户'})).toBeEnabled())
  fireEvent.change(screen.getByLabelText('原文识别'),{target:{value:'起止：武汉-南昌\n件数：100'}})
  await userEvent.click(screen.getByRole('button',{name:'识别填入'}))
  selectChoice(screen.getByRole('combobox',{name:'客户'}),'customer-tastient')
  await waitFor(()=>expect(screen.getByLabelText('收货地址')).toHaveValue('第一地址'))
  selectChoice(screen.getByRole('combobox',{name:'客户'}),'customer-fresh')
  await waitFor(()=>expect(screen.getByLabelText('收货地址')).toHaveValue('第二地址'))
  expect(screen.getByLabelText('收货人')).toHaveValue('第二仓管')
})

it('空白和仅粘贴时不提示，执行识别后才提示缺少目的地', async () => {
  installAppTestMocks(createBootstrap())
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  expect(screen.queryByText('未识别到目的地，请填写收货仓或到达城市。')).not.toBeInTheDocument()
  fireEvent.change(screen.getByLabelText('原文识别'), { target: { value: '日期：11月8日\n件数：1100' } })
  expect(screen.queryByText('未识别到目的地，请填写收货仓或到达城市。')).not.toBeInTheDocument()
  await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
  expect(await screen.findByText('未识别到目的地，请填写收货仓或到达城市。')).toBeInTheDocument()
})
