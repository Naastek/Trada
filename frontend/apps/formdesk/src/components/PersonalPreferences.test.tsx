import { fireEvent, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { PersonalPreferences } from './PersonalPreferences'
import { createBootstrap, installAppTestMocks, render } from '../../tests/fixtures/appTestFixtures'
import { MasterDataPreferencesContext, emptyHiddenKeys } from './masterDataPreferences'

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

it('按选中的客户保存本人默认，保存失败如实显示', async () => {
  const bootstrap = createBootstrap()
  installAppTestMocks(bootstrap)
  const fetcher = vi.mocked(fetch), original = fetcher.getMockImplementation()!
  const saved = vi.fn()
  fetcher.mockImplementation((input, init) => String(input).includes('/api/customer-header-preferences/')
    ? Promise.resolve(Response.json({ defaults: { 'customer-fresh': { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' } } }))
    : original(input, init))
  render(<PersonalPreferences bootstrap={bootstrap} onBootstrapChange={saved} />)
  await userEvent.click(screen.getByRole('button', { name: '个人偏好' }))
  await userEvent.click(screen.getByRole('combobox', { name: '配置客户' }))
  await userEvent.click(screen.getByRole('option', { name: '鲜生活' }))
  await userEvent.click(screen.getByRole('button', { name: '保存我的默认' }))
  await waitFor(() => expect(saved).toHaveBeenCalledWith(expect.objectContaining({ customerHeaderDefaults: { 'customer-fresh': { pickupServiceCompanyId: '', deliveryServiceCompanyId: '' } } })))
  expect(fetcher).toHaveBeenCalledWith(expect.stringContaining('/api/customer-header-preferences/customer-fresh'), expect.objectContaining({ method: 'PUT', body: JSON.stringify({ pickupServiceCompanyId: '', deliveryServiceCompanyId: '' }) }))
  fetcher.mockResolvedValue(Response.json({ message: '保存失败示例' }, { status: 503 }))
  await userEvent.click(screen.getByRole('button', { name: '保存我的默认' }))
  expect(await screen.findByText('默认抬头保存失败，请重试。')).toBeInTheDocument()
  expect(screen.queryByText('我的默认已保存，当前草稿保持原样。')).not.toBeInTheDocument()
})

it('隐藏默认后提示冲突，恢复显示不改写个人默认', async () => {
  const bootstrap = createBootstrap()
  installAppTestMocks(bootstrap)
  function Harness() {
    const [hiddenKeys, setHidden] = useState({ ...emptyHiddenKeys(), serviceCompanies: ['folio:company'] })
    return <MasterDataPreferencesContext.Provider value={{ hiddenKeys, loading: false, error: '', saving: false, showAll: false, setShowAll: vi.fn(), reload: vi.fn(), options: { customers: [], products: [], upstreamCompanies: [], contracts: [], warehouses: [], serviceCompanies: [{ keys: ['local:service-giverny', 'folio:company'], label: '吉维尼' }] }, setVisible: async () => setHidden(emptyHiddenKeys()) }}><PersonalPreferences bootstrap={bootstrap} onBootstrapChange={vi.fn()} /></MasterDataPreferencesContext.Provider>
  }
  render(<Harness />)
  await userEvent.click(screen.getByRole('button', { name: '个人偏好' }))
  await userEvent.click(screen.getByRole('combobox', { name: '配置客户' }))
  await userEvent.click(screen.getByRole('option', { name: '塔斯汀' }))
  expect(screen.getByText(/默认抬头已隐藏、归档或失效/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '保存我的默认' })).toBeDisabled()
  await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
  fireEvent.click(screen.getByRole('button', { name: '恢复该类型全部显示' }))
  await waitFor(() => expect(screen.queryByText(/默认抬头已隐藏、归档或失效/)).not.toBeInTheDocument())
  expect(bootstrap.customerHeaderDefaults?.['customer-tastient'].pickupServiceCompanyId).toBe('service-giverny')
})

it('切换客户取消时保留草稿，确认后应用新客户默认并保留其他内容', async () => {
  const { default: App } = await import('../App')
  const bootstrap = createBootstrap()
  bootstrap.currentUser.username = 'jessie'
  installAppTestMocks(bootstrap)
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  const customer = screen.getByRole('combobox', { name: '客户' })
  await waitFor(() => expect(customer).toBeEnabled())
  fireEvent.change(screen.getByRole('textbox', { name: '收货人' }), { target: { value: '保留收货人' } })
  await userEvent.click(customer)
  await userEvent.click(screen.getByRole('option', { name: '鲜生活（鲜生活冷链有限公司）' }))
  await userEvent.click(await screen.findByRole('button', { name: '保留当前草稿' }))
  expect(customer).toHaveTextContent('塔斯汀')
  expect(screen.getByRole('combobox', { name: '提货抬头' })).toHaveTextContent('吉维尼')
  await userEvent.click(customer)
  await userEvent.click(screen.getByRole('option', { name: '鲜生活（鲜生活冷链有限公司）' }))
  await userEvent.click(await screen.findByRole('button', { name: '切换并应用默认' }))
  await waitFor(() => expect(customer).toHaveTextContent('鲜生活'))
  expect(screen.getByRole('combobox', { name: '提货抬头' })).not.toHaveTextContent('吉维尼')
  expect(screen.getByRole('textbox', { name: '收货人' })).toHaveValue('保留收货人')
})

it('识别切客户时按当前隐藏偏好留空默认，不使用旧 bootstrap 的可见状态', async () => {
  const { default: App } = await import('../App')
  const bootstrap = createBootstrap()
  bootstrap.hiddenServiceCompanyIds = []
  installAppTestMocks(bootstrap)
  const original = vi.mocked(fetch).getMockImplementation()!
  vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/api/master-data-preferences')
    ? Promise.resolve(Response.json({ hiddenKeys: { ...emptyHiddenKeys(), serviceCompanies: ['local:service-giverny'] } }))
    : original(input, init))
  render(<App />)
  await screen.findByRole('heading', { name: '制单台' })
  await userEvent.type(screen.getByLabelText('原文识别'), '客户：塔斯汀')
  await userEvent.click(screen.getByRole('button', { name: '识别填入' }))
  await waitFor(() => expect(screen.getByRole('combobox', { name: '客户' })).toHaveTextContent('塔斯汀'))
  expect(screen.getByRole('combobox', { name: '提货抬头' })).not.toHaveTextContent('吉维尼')
  expect(screen.getByText(/此客户的个人默认抬头已隐藏/)).toBeInTheDocument()
})

it('保存请求未完成时锁定配置，避免把未提交的新选择标成已保存', async () => {
  const bootstrap = createBootstrap()
  installAppTestMocks(bootstrap)
  const original = vi.mocked(fetch).getMockImplementation()!
  let finish!: (value: Response) => void
  vi.mocked(fetch).mockImplementation((input, init) => String(input).includes('/api/customer-header-preferences/')
    ? new Promise<Response>(resolve => { finish = resolve }) : original(input, init))
  render(<PersonalPreferences bootstrap={bootstrap} onBootstrapChange={vi.fn()} />)
  await userEvent.click(screen.getByRole('button', { name: '个人偏好' }))
  await userEvent.click(screen.getByRole('combobox', { name: '配置客户' }))
  await userEvent.click(screen.getByRole('option', { name: '塔斯汀' }))
  await userEvent.click(screen.getByRole('button', { name: '保存我的默认' }))
  for (const name of ['配置客户', '默认提货抬头', '默认送货抬头']) expect(screen.getByRole('combobox', { name })).toBeDisabled()
  finish(Response.json({ defaults: bootstrap.customerHeaderDefaults }))
  expect(await screen.findByText('我的默认已保存，当前草稿保持原样。')).toBeInTheDocument()
})
