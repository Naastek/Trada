import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./components/PdfWorkspace', () => ({ PdfWorkspace: () => <div aria-label="PDF 用印预览" /> }))
import App from './App'
import type { BootstrapPayload } from './api/client'
const failure = {id:'failure-a',instanceCode:'approval-a',applicantFeishuUserId:'feishu-user',operatorAuthUserId:'operator',tradaUsername:'operator',feishuUserName:'测试用户',companyName:'测试公司',sealReason:'合同用印',attempts:10,errorMessage:'附件下载失败',updatedAt:'2026-10-08T00:00:00Z',canRetry:true,retryCount:0,status:'terminal' as const}
const data = (): BootstrapPayload => ({currentUser:{authUserId:'operator',username:'operator',displayName:'测试用户',role:'operator',effectivePermissionKeys:['page.drafts','case.read']},manualCaseCreationEnabled:false,assets:[],assetFolders:[],cases:[],feishuImportFailures:[{...failure}]})
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
beforeEach(()=>window.history.replaceState({},'', '/?view=drafts'))
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})
it('warns when the initial approval notice list is incomplete',async()=>{
 const payload=data();payload.feishuImportFailures=[];payload.feishuImportFailuresIncomplete=true
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>String(input).includes('/import-failures')?json({failures:[]}):json(payload)));render(<App />)
 expect(await screen.findByRole('alert')).toHaveTextContent('审批通知暂未更新，请稍后检查状态。')
 fireEvent.click(screen.getByRole('button',{name:'查看已隐藏通知'}))
 await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument())
})
it('clears a failed notice refresh only after receiving a complete result',async()=>{
 const payload=data()
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>String(input).includes('/import-failures')?json({message:'暂不可用'},503):json(payload)))
 render(<App />);await screen.findByRole('button',{name:'检查状态'})
 fireEvent(window,new Event('focus'))
 expect(await screen.findByRole('alert')).toHaveTextContent('审批通知暂未更新')
 payload.feishuImportFailuresIncomplete=true
 fireEvent.click(screen.getByRole('button',{name:'检查状态'}))
 await waitFor(()=>expect(screen.getByRole('button',{name:'检查状态'})).toBeEnabled())
 expect(screen.getByRole('alert')).toHaveTextContent('审批通知暂未更新')
 payload.feishuImportFailuresIncomplete=false
 fireEvent.click(screen.getByRole('button',{name:'检查状态'}))
 await waitFor(()=>expect(screen.queryByRole('alert')).not.toBeInTheDocument())
})
it.each(['acknowledge', 'retry', 'check', 'history'])('discards an older poll after %s updates the notification feed', async (action) => {
 let resolvePoll!: (response: Response) => void
 let feedRead = false
 let bootstrapReads = 0
 const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.endsWith('/acknowledge')) return json({ ok: true })
  if (url.endsWith('/retry')) return json({ failureId: failure.id, status: 'queued', attempts: 0, retryCount: 1 })
  if (url.includes('/import-failures')) {
   if (!feedRead) { feedRead = true; return new Promise<Response>(resolve => { resolvePoll = resolve }) }
   return json({ failures: [] })
  }
  const result = data()
  if (bootstrapReads++ > 0) result.feishuImportFailures = []
  return json(result)
 })
 vi.stubGlobal('fetch', fetchMock)
 render(<App />)
 await screen.findByText('审批编号 approval-a')
 fireEvent(window, new Event('focus'))
 await waitFor(() => expect(resolvePoll).toBeTypeOf('function'), { timeout: 5_000 })
 const button = { acknowledge: '我知道了，隐藏提醒', retry: '重新导入', check: '检查状态', history: '查看已隐藏通知' }[action]!
 fireEvent.click(screen.getByRole('button', { name: button }))
 if (action === 'retry') await screen.findByText('已排队，等待导入')
 else await waitFor(() => expect(screen.queryByText('审批编号 approval-a')).not.toBeInTheDocument())
 await act(async () => { resolvePoll(json({ failures: [failure] })) })
 if (action === 'retry') {
  expect(screen.getByText('已排队，等待导入')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '重新导入' })).not.toBeInTheDocument()
 } else {
  expect(screen.queryByText('审批编号 approval-a')).not.toBeInTheDocument()
  expect(screen.queryByText('审批通知，1 条待处理')).not.toBeInTheDocument()
 }
})
it('locks duplicate requests and reports queued separately from imported, then checks current state',async()=>{
 let resolve!: (value:Response)=>void
 const payload=data()
 const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/retry')?new Promise<Response>(r=>{resolve=r}):json(payload))
 vi.stubGlobal('fetch',fetchMock);render(<App />)
 const retry=await screen.findByRole('button',{name:'重新导入'})
 fireEvent.click(retry);fireEvent.click(retry)
 expect(screen.getByRole('button',{name:'正在提交…'})).toBeDisabled()
 await waitFor(()=>expect(fetchMock.mock.calls.filter(([input])=>String(input).endsWith('/retry'))).toHaveLength(1))
 expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/import-failures/failure-a/retry', expect.objectContaining({body:JSON.stringify({expectedUpdatedAt:failure.updatedAt})}))
 resolve(json({failureId:'failure-a',status:'queued',attempts:0,retryCount:1}))
 expect(await screen.findByText('已排队，等待导入')).toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'重新导入'})).not.toBeInTheDocument()
 payload.feishuImportFailures=[]
 fireEvent.click(screen.getByRole('button',{name:'检查状态'}))
 await waitFor(()=>expect(screen.queryByText('审批编号 approval-a')).not.toBeInTheDocument())
})
it('keeps terminal error actionable and never reports success on rejected retry',async()=>{
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/retry')?json({message:'绑定关系已变化，请重新检查'},409):json(data())))
 render(<App />);fireEvent.click(await screen.findByRole('button',{name:'重新导入'}))
 expect(await screen.findByText('绑定关系已变化，请重新检查')).toBeInTheDocument()
 expect(screen.queryByText('已排队，等待导入')).not.toBeInTheDocument()
})
it('offers no retry without server eligibility, and refreshes eligibility after later binding',async()=>{
 const payload=data();payload.feishuImportFailures![0].canRetry=false
 vi.stubGlobal('fetch',vi.fn(async()=>json(payload)));render(<App />)
 const check=await screen.findByRole('button',{name:'检查状态'})
 expect(screen.queryByRole('button',{name:'重新导入'})).not.toBeInTheDocument()
 payload.feishuImportFailures![0].canRetry=true
 fireEvent.click(check)
 expect(await screen.findByRole('button',{name:'重新导入'})).toBeEnabled()
})

it('offers explicit retry for a server-eligible legacy failed import',async()=>{
 const payload=data();payload.feishuImportFailures![0].status='failed'
 vi.stubGlobal('fetch',vi.fn(async()=>json(payload)));render(<App />)
 expect(await screen.findByRole('button',{name:'重新导入'})).toBeEnabled()
 expect(screen.queryByText('导入失败，等待自动重试')).not.toBeInTheDocument()
})
it('makes hidden failure recovery discoverable when all reminders are hidden',async()=>{
 const payload=data();payload.feishuImportFailures=[]
 const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).includes('/import-failures')?json({failures:String(input).includes('?')?[failure]:[]}):json(payload))
 vi.stubGlobal('fetch',fetchMock);render(<App />)
 fireEvent.click(await screen.findByRole('button',{name:'查看已隐藏通知'}))
 expect(await screen.findByRole('button',{name:'重新导入'})).toBeEnabled()
 expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/import-failures?includeAcknowledged=true',expect.any(Object))
 fireEvent.click(screen.getByRole('button',{name:'只看未隐藏通知'}))
 await waitFor(()=>expect(screen.queryByRole('button',{name:'重新导入'})).not.toBeInTheDocument())
})

it('does not count acknowledged history as pending notifications', async () => {
 const payload = data(); payload.feishuImportFailures = []
 vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => String(input).includes('/import-failures')
  ? json({ failures: [{ ...failure, acknowledged: true }] }) : json(payload)))
 render(<App />)
 fireEvent.click(await screen.findByRole('button', { name: '查看已隐藏通知' }))
 await screen.findByText('审批编号 approval-a')
 expect(screen.queryByText('审批通知，1 条待处理')).not.toBeInTheDocument()
})

it('polls a submitted retry, hides the unavailable action and refreshes the inbox when it finishes', async () => {
 const payload = data()
 let status: 'queued' | 'processing' | 'complete' = 'queued'
 const imported = {
  id: 'imported-case', title: '首次自动刷新的用印任务', sealReason: '首次自动刷新的用印任务', status: 'ready',
  operatorAuthUserId: 'operator', operatorUsername: 'operator', operatorDisplayName: '测试用户',
  approvalProofFileName: '', sourceFileName: '合同.pdf', archivedPdfPath: '', pageCount: 1, layers: [],
  oaExternalRef: '', summaryJson: {}, createdAt: failure.updatedAt, updatedAt: failure.updatedAt,
  archivedAt: '', source: 'feishu', companyName: '测试公司', companyFolderId: 'folder',
  feishuConnectionId: 'tenant', feishuInstanceCode: failure.instanceCode, feishuBatchId: 'batch', allowedStampAssetIds: [],
 } as const
 vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input)
  if (url.endsWith('/retry')) return json({ failureId: failure.id, status: 'queued', attempts: 0, retryCount: 1, updatedAt: failure.updatedAt })
  if (url.includes('/import-failures')) return json({ failures: status === 'complete' ? [] : [{ ...failure, status, canRetry: false }] })
  return status === 'complete' ? json({ ...payload, cases: [imported], feishuImportFailures: [] }) : json(payload)
 }))
 render(<App />)
 const retry = await screen.findByRole('button', { name: '重新导入' })
 vi.useFakeTimers()
 try {
  await act(async () => { fireEvent.click(retry) })
  expect(screen.getByText('已排队，等待导入')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '我知道了，隐藏提醒' })).not.toBeInTheDocument()
  status = 'processing'
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
  expect(screen.getByText('正在导入，请稍候')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '我知道了，隐藏提醒' })).not.toBeInTheDocument()
  status = 'complete'
  await act(async () => { await vi.advanceTimersByTimeAsync(3_000) })
  expect(screen.queryByText('审批编号 approval-a')).not.toBeInTheDocument()
  expect(screen.getByRole('row', { name: /首次自动刷新的用印任务/ })).toBeInTheDocument()
 } finally {
  vi.useRealTimers()
 }
})
