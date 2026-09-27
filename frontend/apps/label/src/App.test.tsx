import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import App from './App'
import { api, ApiError } from './api'
vi.mock('./api', async importOriginal => ({...await importOriginal<typeof import('./api')>(),api:{bootstrap:vi.fn(),template:vi.fn(),catalog:vi.fn(),save:vi.fn(),refreshPassAuthSession:vi.fn(),logout:vi.fn()},toast:vi.fn()}))
beforeEach(() => { vi.clearAllMocks(); window.history.replaceState(null,'','/trada/label/?filter=mine#latest'); vi.mocked(api.bootstrap).mockResolvedValue({actor:{displayName:'QA',isPlatformAdmin:false}}); vi.mocked(api.template).mockResolvedValue({template:null,version:0}); vi.mocked(api.catalog).mockResolvedValue({entities:[],contacts:[]}) })
it('keeps the current navigation value in the URL while editing custom fields', async () => {
  render(<App />); await screen.findByText('标签字段')
  expect(window.location.search).toBe('?filter=mine&view=editor'); expect(window.location.hash).toBe('#latest')
  fireEvent.click(screen.getByRole('button',{name:'添加字段'}))
  const group=screen.getByRole('region',{name:'自定义输入框字段'})
  fireEvent.change(within(group).getByLabelText('自定义'),{target:{value:'请勿销售'}})
  expect(screen.getAllByText('请勿销售').length).toBeGreaterThan(0)
  fireEvent.click(within(group).getByRole('button',{name:'上移自定义'}))
  fireEvent.click(within(group).getByRole('button',{name:'删除字段'}))
  expect(screen.queryByRole('region',{name:'自定义输入框字段'})).not.toBeInTheDocument()
})
it('uses date control and persists versioned defaults, surfacing save failures', async () => {
  render(<App />); await screen.findByText('标签字段')
  fireEvent.click(screen.getByLabelText('生产日期',{exact:true})); expect(screen.getByRole('button',{name:'上一月'})).toBeInTheDocument(); fireEvent.keyDown(screen.getByLabelText('生产日期',{exact:true}),{key:'Escape'})
  vi.mocked(api.save).mockRejectedValue(new ApiError('模板已在其他页面修改',409))
  fireEvent.click(screen.getByRole('button',{name:'保存默认模板'}))
  await screen.findByText('模板已在其他页面修改')
  expect(api.save).toHaveBeenCalledWith(expect.objectContaining({fields:expect.any(Array)}),0)
})
it('does not expose the editor to an account lacking module access', async () => {
  vi.mocked(api.bootstrap).mockRejectedValue(new ApiError('未授权',403))
  render(<App />); await screen.findByText('尚未开通 Label'); expect(screen.queryByText('标签字段')).not.toBeInTheDocument(); expect(api.catalog).not.toHaveBeenCalled()
})
it('blocks printing if referenced catalog records are unavailable', async () => {
  const {makeTemplate}=await import('./model'); const template=makeTemplate(); template.fields[1]={...template.fields[1],value:'旧主体',sourceId:'missing',sourceVersion:1}
  vi.mocked(api.template).mockResolvedValue({template,version:2}); render(<App />)
  await waitFor(()=>expect(screen.getByRole('button',{name:'打印 A4'})).toBeDisabled())
  expect(screen.getAllByText('已选资料不再可用或未能加载，请重新选择后打印。').length).toBeGreaterThan(0)
})
it('requires explicit refresh when a Folio source version has changed', async () => {
  const {makeTemplate}=await import('./model'); const template=makeTemplate(); template.fields[1]={...template.fields[1],value:'旧主体',sourceId:'entity',sourceVersion:1}
  vi.mocked(api.template).mockResolvedValue({template,version:2}); vi.mocked(api.catalog).mockResolvedValue({entities:[{id:'entity',version:2,name:'新主体',usage:['我方主体']}],contacts:[]})
  render(<App />); await screen.findAllByText('Folio 资料已更新，请重新选择对应资料后打印。')
  expect(screen.getByRole('button',{name:'打印 A4'})).toBeDisabled()
  fireEvent.click(screen.getByRole('button',{name:'更新所选资料'}))
  expect(screen.getByRole('button',{name:'打印 A4'})).toBeEnabled()
})
it('refreshes referenced data immediately before printing and blocks a concurrent source edit', async () => {
  const {makeTemplate}=await import('./model'); const template=makeTemplate(); template.fields[1]={...template.fields[1],value:'原主体',sourceId:'entity',sourceVersion:1}
  vi.mocked(api.template).mockResolvedValue({template,version:2}); vi.mocked(api.catalog).mockResolvedValueOnce({entities:[{id:'entity',version:1,name:'原主体',usage:['我方主体']}],contacts:[]}).mockResolvedValue({entities:[{id:'entity',version:2,name:'新主体',usage:['我方主体']}],contacts:[]})
  const print=vi.spyOn(window,'print').mockImplementation(()=>undefined)
  render(<App />); await waitFor(()=>expect(screen.getByRole('button',{name:'打印 A4'})).toBeEnabled())
  fireEvent.click(screen.getByRole('button',{name:'打印 A4'})); await screen.findByText('Folio 资料已变化，请更新所选资料后打印。')
  expect(print).not.toHaveBeenCalled(); print.mockRestore()
})
it('only mounts printable labels for an explicit, current-catalog print and revokes them after printing', async () => {
  const print = vi.spyOn(window, 'print').mockImplementation(() => {
    window.dispatchEvent(new Event('beforeprint'))
    expect(document.body.querySelector('.label-print-root')).toHaveAttribute('data-print-authorized', 'true')
    window.dispatchEvent(new Event('afterprint'))
  })
  render(<App />); await screen.findByText('标签字段')
  expect(document.body.querySelector('.label-print-root')).toBeNull()
  window.dispatchEvent(new Event('beforeprint'))
  expect(document.body.querySelector('.label-print-root')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: '打印 A4' }))
  await waitFor(() => expect(print).toHaveBeenCalledTimes(1))
  await waitFor(() => expect(document.body.querySelector('.label-print-root')).toBeNull())
  print.mockRestore()
})
