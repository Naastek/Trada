import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SealCaseRecord } from '../shared/types'
import type { BootstrapPayload } from './api/client'
import App from './App'

vi.mock('./components/PdfWorkspace', () => ({ PdfWorkspace: () => <div aria-label="PDF 用印预览" /> }))

const base: SealCaseRecord = {
  id: 'attachment-1', title: '合同一.pdf、合同二.pdf', sealReason: '采购合同用印\n盖章后寄回', status: 'ready',
  operatorAuthUserId: 'operator-inbox', operatorUsername: 'operator', operatorDisplayName: '经办人',
  approvalProofFileName: '', sourceFileName: '合同一.pdf', archivedPdfPath: '',
  pageCount: 1, layers: [], oaExternalRef: '', summaryJson: {},
  createdAt: '2026-09-30T00:00:00Z', updatedAt: '2026-09-30T00:00:00Z', archivedAt: '', source: 'feishu',
  companyName: '验收公司', companyFolderId: 'folder', feishuConnectionId: 'tenant', feishuInstanceCode: 'approval',
  feishuBatchId: 'batch', allowedStampAssetIds: [], layersRevision: 1, feishuAttachmentIndex: 1,
  feishuCompletionStatus: 'pending',
}
const second: SealCaseRecord = { ...base, id: 'attachment-2', sourceFileName: '补充协议二.pdf', feishuAttachmentIndex: 2 }
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), {status, headers: {'content-type':'application/json'}})
const payload = (cases: SealCaseRecord[]): BootstrapPayload => ({
  currentUser: {authUserId:'operator-inbox', username:'operator', displayName:'经办人', role:'operator', effectivePermissionKeys:['page.drafts','page.workbench','page.archive','case.read','case.delete_draft']},
  manualCaseCreationEnabled:false, assets:[], assetFolders:[], cases,
})

beforeEach(() => { window.history.replaceState({}, '', '/') })
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

describe('Seal inbox task presentation and cleanup', () => {
  it('refreshes new notices on focus and preserves them with an explicit refresh error', async () => {
    let unavailable = false
    const failures = [{ id: 'new-notice', instanceCode: 'synthetic-new', operatorAuthUserId: 'operator-inbox', companyName: '', sealReason: '新审批', attempts: 1, errorMessage: '审批字段需管理员检查', updatedAt: '2026-10-15T00:00:00Z', status: 'terminal', canRetry: true }]
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('/feishu/import-failures')) {
        if (unavailable) throw new Error('network unavailable')
        return json({ failures })
      }
      return json(payload([]))
    })
    vi.stubGlobal('fetch', fetchMock)
    render(<App />)
    await screen.findByRole('region', { name: '收件箱' })
    expect(screen.queryByText('审批字段需管理员检查')).not.toBeInTheDocument()
    fireEvent(window, new Event('focus'))
    await screen.findByText('审批字段需管理员检查')
    expect(screen.getByText('审批通知，1 条待处理')).toBeInTheDocument()
    unavailable = true
    fireEvent(window, new Event('focus'))
    await screen.findByText('审批通知暂未更新，请稍后检查状态。')
    expect(screen.getByText('审批字段需管理员检查')).toBeInTheDocument()
  })

  it('shows offline-only approvals as normal notices with next steps, without retry or false completion', async () => {
    const data = payload([])
    data.feishuImportFailures = [{ id: 'offline-notice', instanceCode: 'synthetic-offline', applicantFeishuUserId: 'synthetic-user', operatorAuthUserId: 'operator-inbox', tradaUsername: 'operator', feishuUserName: '经办人', companyName: '', sealReason: '线下办理', attempts: 1, errorMessage: '', updatedAt: '2026-10-15T00:00:00Z', status: 'complete', outcomeCode: 'offline_only', offlineStampNames: ['财务专用章'], canRetry: false }]
    vi.stubGlobal('fetch', vi.fn(async () => json(data)))
    render(<App />)
    const inbox = await screen.findByRole('region', { name: '收件箱' })
    expect(within(inbox).getByText('仅线下用章，未创建 Seal 任务')).toBeInTheDocument()
    expect(within(inbox).getByText(/请按已通过的飞书审批线下办理/)).toBeInTheDocument()
    expect(within(inbox).queryByRole('button', { name: '重新导入' })).not.toBeInTheDocument()
    expect(within(inbox).queryByText('导入已完成，请检查收件箱')).not.toBeInTheDocument()
    expect(within(inbox).queryByText('飞书审批导入失败')).not.toBeInTheDocument()
    expect(screen.getByText('审批通知，1 条待处理')).toBeInTheDocument()
  })

  it('uses the reason and lists every file in attachment order, including search hits on the second file', async () => {
    vi.stubGlobal('fetch',vi.fn(async () => json(payload([second,base]))))
    render(<App />)
    const inbox=await screen.findByRole('region',{name:'收件箱'})
    expect(within(inbox).getByRole('columnheader',{name:'用印事由'})).toBeInTheDocument()
    expect(within(inbox).queryByRole('columnheader',{name:'标题'})).not.toBeInTheDocument()
    const row=within(inbox).getByRole('row',{name:/采购合同用印/})
    expect(row.querySelector('.inbox-task-reason')?.textContent).toBe(base.sealReason)
    const names=row.querySelectorAll('.task-attachment-names > span')
    expect(Array.from(names).map((node)=>node.textContent)).toEqual(['合同一.pdf','补充协议二.pdf'])
    expect(row.querySelector('.task-attachment-names')?.children).toHaveLength(2)
    fireEvent.change(within(inbox).getByRole('searchbox'),{target:{value:'补充协议二'}})
    expect(within(inbox).getByText('合同一.pdf')).toBeInTheDocument()
    expect(within(inbox).getByText('补充协议二.pdf')).toBeInTheDocument()
  })

  it('removes all completed attachments from the inbox while retaining every file in history', async () => {
    const records=[base,second].map((item)=>({...item,feishuCompletionStatus:'completed' as const}))
    const closed=records.map((item)=>({...item,status:'closed' as const,summaryJson:{closeReason:'已完成，移出收件箱'}}))
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>String(input).endsWith('/dismiss')&&init?.method==='POST'
      ? json({case:closed[0],cases:closed}) : json(payload(records)))
    vi.stubGlobal('fetch',fetchMock)
    render(<App />)
    const inbox=await screen.findByRole('region',{name:'收件箱'})
    expect(within(inbox).getByText('已完成')).toBeInTheDocument()
    fireEvent.click(within(inbox).getByRole('button',{name:/移出收件箱 /}))
    const dialog=await screen.findByRole('dialog',{name:'移出收件箱'})
    fireEvent.click(within(dialog).getByRole('button',{name:'移出收件箱'}))
    await within(inbox).findByText('暂无待办用印任务')
    expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/cases/attachment-1/dismiss',expect.objectContaining({method:'POST'}))
    fireEvent.click(screen.getByRole('button',{name:'用印归档'}))
    const history=await screen.findByRole('region',{name:'用印归档'})
    expect(within(history).getByText('合同一.pdf')).toBeInTheDocument()
    expect(within(history).getByText('补充协议二.pdf')).toBeInTheDocument()
    expect(within(history).getAllByText('关闭原因：已完成，移出收件箱')).toHaveLength(2)
    expect(within(history).getAllByRole('link', {name:'查看附件'})).toHaveLength(2)
    expect(fetchMock.mock.calls.some(([,init])=>init?.method==='DELETE')).toBe(false)
  })

  it('does not present a partially visible batch as completed or removable', async () => {
    const data = payload([{...base, feishuCompletionStatus:'completed', feishuBatchAttachmentCount:2, feishuBatchHasSplitOwners:true}])
    data.currentUser.effectivePermissionKeys?.push('case.update')
    vi.stubGlobal('fetch', vi.fn(async () => json(data)))
    render(<App />)
    const inbox = await screen.findByRole('region', {name:'收件箱'})
    expect(within(inbox).getByText('需管理员统一负责人')).toBeInTheDocument()
    expect(within(inbox).queryByRole('button', {name:/移出收件箱 /})).not.toBeInTheDocument()
    expect(within(inbox).queryByRole('button', {name:/关闭任务 /})).not.toBeInTheDocument()
    expect(within(inbox).queryByRole('group', {name:/转交/})).not.toBeInTheDocument()
  })

  it('hides workbench close when inbox permission is denied', async () => {
    window.history.replaceState({}, '', '/?view=workbench&case=attachment-1')
    const data = payload([{...base, feishuBatchId:undefined, summaryJson:{workingPaperVersion:'Trada Seal A4 working paper v1'}}])
    data.currentUser.effectivePermissionKeys = ['page.workbench', 'page.archive', 'case.read', 'case.delete_draft']
    vi.stubGlobal('fetch', vi.fn(async () => json(data)))
    render(<App />)
    await screen.findByRole('region', {name:'Seal 工作台'})
    expect(screen.queryByRole('button', {name:'关闭任务'})).not.toBeInTheDocument()
  })

  it('keeps batch files in one selector and uses a standard close button in the workbench', async () => {
    const records = [base, second].map((record) => ({...record, summaryJson:{workingPaperVersion:'Trada Seal A4 working paper v1'}}))
    const batch = {batchId:'batch', archiveStatus:'active', totalCount:2, completedCount:0, allCompleted:false, canFinalize:false,
      attachments:records.map((record) => ({case:record, attachmentIndex:record.feishuAttachmentIndex, completionStatus:'pending', completedAt:'', completedLayersRevision:0}))}
    vi.stubGlobal('fetch', vi.fn(async (input:RequestInfo|URL) => json(String(input).endsWith('/api/feishu/batches/batch') ? {batch} : payload(records))))
    render(<App />)
    fireEvent.click(await screen.findByRole('button', {name:/开始用印 /}))
    const selector = await screen.findByRole('tablist', {name:'飞书审批附件列表'})
    expect(within(selector).getAllByRole('tab')).toHaveLength(2)
    expect(within(screen.getByRole('complementary', {name:'操作细节'})).queryByText('审批附件')).not.toBeInTheDocument()
    expect(screen.getByRole('button', {name:'关闭任务'})).toHaveClass('danger-subtle-button')
  })

  it('keeps a split batch represented in each administrator owner column', async () => {
    const data = payload([base, {...second, operatorAuthUserId:'operator-two', operatorDisplayName:'第二位经办人'}])
    data.currentUser = {...data.currentUser, role:'admin'}
    data.sealUsers = [
      {authUserId:'operator-inbox', displayName:'经办人'},
      {authUserId:'operator-two', displayName:'第二位经办人'},
    ]
    vi.stubGlobal('fetch', vi.fn(async () => json(data)))
    render(<App />)
    fireEvent.click(await screen.findByRole('button', {name:'查看其他人的收件箱'}))
    for (const name of ['经办人的收件箱', '第二位经办人的收件箱']) {
      const column = screen.getByRole('region', {name})
      expect(within(column).getByRole('button', {name:/关闭任务 /})).toBeInTheDocument()
    }
  })

  it.each(['实体印章已用印', '不需要了', '文件上传错误，重新走流程'].flatMap((reason) => [
    { reason, fails: true }, { reason, fails: false },
  ]))('closes a whole batch with $reason and retains the selection on failure: $fails',async({reason,fails})=>{
    const records=[{...base,feishuCompletionStatus:'completed' as const},second]
    const closed=records.map((item)=>({...item,status:'closed' as const,summaryJson:{closeReason:reason}}))
    const fetchMock=vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>String(input).endsWith('/close')&&init?.method==='POST'
      ? fails?json({message:'任务正在归档，请稍后重试'},409):json({case:closed[0],cases:closed})
      :json(payload(records)))
    vi.stubGlobal('fetch',fetchMock)
    render(<App />)
    const inbox=await screen.findByRole('region',{name:'收件箱'})
    expect(within(inbox).queryByRole('button',{name:/移出收件箱 /})).not.toBeInTheDocument()
    fireEvent.click(within(inbox).getByRole('button',{name:/关闭任务 /}))
    const dialog=await screen.findByRole('dialog',{name:'关闭任务'})
    expect(within(dialog).getByText('合同一.pdf')).toBeInTheDocument()
    expect(within(dialog).getByText('补充协议二.pdf')).toBeInTheDocument()
    expect(within(dialog).getByRole('button',{name:'关闭任务'})).toBeDisabled()
    expect(within(dialog).queryByRole('textbox',{name:'关闭原因'})).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox',{name:'关闭原因'})).toHaveTextContent('请选择关闭原因')
    fireEvent.click(within(dialog).getByRole('combobox',{name:'关闭原因'}))
    const options=await screen.findAllByRole('option')
    expect(options.map((option)=>option.textContent)).toEqual(['实体印章已用印', '不需要了', '文件上传错误，重新走流程'])
    fireEvent.click(screen.getByRole('option',{name:reason}))
    expect(within(dialog).getByRole('button',{name:'关闭任务'})).toBeEnabled()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(within(dialog).getByRole('button',{name:'关闭任务'}), { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()
    await waitFor(()=>expect(fetchMock).toHaveBeenCalledWith('/trada/seal/api/cases/attachment-1/close',expect.objectContaining({method:'POST',body:JSON.stringify({reason})})))
    if(fails){
      expect(await within(dialog).findByText('任务正在归档，请稍后重试')).toBeInTheDocument()
      expect(within(dialog).getByRole('combobox',{name:'关闭原因'})).toHaveTextContent(reason)
      expect(within(inbox).getByText('合同一.pdf')).toBeInTheDocument()
      expect(within(inbox).getByText('补充协议二.pdf')).toBeInTheDocument()
    }else{
      await within(inbox).findByText('暂无待办用印任务')
      fireEvent.click(screen.getByRole('button',{name:'用印归档'}))
      const history=await screen.findByRole('region',{name:'用印归档'})
      expect(within(history).getByText('合同一.pdf')).toBeInTheDocument()
      expect(within(history).getByText('补充协议二.pdf')).toBeInTheDocument()
      expect(within(history).getAllByText(`关闭原因：${reason}`)).toHaveLength(2)
    }
  })
})

it.each(['subset', 'empty', 'missing-folder', 'disabled-latest'])('restricts the approved tools to this task and company: %s', async (scenario) => {
  window.history.replaceState({}, '', '/?view=workbench&case=attachment-1')
  const asset = (assetId: string, folderId = 'folder') => ({id:`v-${assetId}`,assetId,kind:'stamp' as const,name:assetId,folderId,ownerAuthUserId:'',imageHash:'test',widthPx:200,heightPx:200,defaultRotation:0,enabled:true,createdAt:'2026-10-01T00:00:00Z'})
  const data=payload([{...base,feishuBatchId:undefined,companyFolderId:scenario==='missing-folder'?'': 'folder',allowedStampAssetIds:scenario==='empty'?[]:['本任务章','跨公司章'],summaryJson:{workingPaperVersion:'Trada Seal A4 working paper v1'}}])
  data.assets=[asset('本任务章',scenario==='missing-folder'?'':'folder'),asset('另一任务章'),asset('跨公司章','other')]
  if(scenario==='disabled-latest') data.assets.push({...asset('本任务章'),id:'v-new',createdAt:'2026-10-08T00:00:00Z',enabled:false})
  vi.stubGlobal('fetch',vi.fn(async()=>json(data)));render(<App />)
  await screen.findByRole('region',{name:'Seal 工作台'})
  expect(screen.queryByRole('button',{name:'添加普通章 另一任务章'})).not.toBeInTheDocument()
  expect(screen.queryByRole('button',{name:'添加普通章 跨公司章'})).not.toBeInTheDocument()
  if(scenario==='subset') expect(await screen.findByRole('button',{name:'添加普通章 本任务章'})).toBeInTheDocument()
  else {expect(screen.queryByRole('button',{name:'添加普通章 本任务章'})).not.toBeInTheDocument();expect(await screen.findByText('当前任务没有可用的审批印章，无法继续用印。请联系管理员检查公司与印章映射。')).toBeInTheDocument()}
})
