import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
vi.mock('./components/PdfWorkspace', () => ({ PdfWorkspace: () => <div aria-label="PDF 用印预览" /> }))
import App from './App'
import type { BootstrapPayload } from './api/client'
const failure = {id:'failure-a',instanceCode:'approval-a',applicantFeishuUserId:'feishu-user',operatorAuthUserId:'operator',tradaUsername:'operator',feishuUserName:'测试用户',companyName:'测试公司',sealReason:'合同用印',attempts:10,errorMessage:'附件下载失败',updatedAt:'2026-10-08T00:00:00Z',canRetry:true,retryCount:0,status:'terminal' as const}
const data = (): BootstrapPayload => ({currentUser:{authUserId:'operator',username:'operator',displayName:'测试用户',role:'operator',effectivePermissionKeys:['page.drafts','case.read']},manualCaseCreationEnabled:false,assets:[],assetFolders:[],cases:[],feishuImportFailures:[{...failure}]})
const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}})
beforeEach(()=>window.history.replaceState({},'', '/?view=drafts'))
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})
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
 fireEvent.click(await screen.findByRole('button',{name:'查看已隐藏失败'}))
 expect(await screen.findByRole('button',{name:'重新导入'})).toBeEnabled()
 expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/feishu/import-failures?includeAcknowledged=true',expect.any(Object))
 fireEvent.click(screen.getByRole('button',{name:'只看未隐藏失败'}))
 await waitFor(()=>expect(screen.queryByRole('button',{name:'重新导入'})).not.toBeInTheDocument())
})
