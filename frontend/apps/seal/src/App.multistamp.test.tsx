import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import type { BootstrapPayload } from './api/client'
import App from './App'

vi.mock('./components/PdfWorkspace', () => ({ PdfWorkspace: ({onPageSizesChange}: {onPageSizesChange: (sizes: {widthMm:number;heightMm:number}[])=>void}) => <button onClick={()=>onPageSizesChange([{widthMm:210,heightMm:297}])}>加载合成预览</button> }))
const asset=(assetId:string,folderId='company'):SealAssetVersion=>({id:`v-${assetId}`,assetId,kind:'stamp',name:assetId,folderId,ownerAuthUserId:'',imageHash:'test',widthPx:200,heightPx:200,defaultRotation:0,enabled:true,createdAt:'2026-10-01T00:00:00Z'})
const layer=(assetId:string):SealLayer=>({id:`layer-${assetId}`,assetId,assetVersionId:`v-${assetId}`,assetName:assetId,type:'stamp',placement:'normal',pageIndex:0,xRatio:.2,yRatio:.2,widthRatio:.2,heightRatio:.2,rotation:0})
const record:SealCaseRecord={id:'task',title:'多章合成合同',sealReason:'多章合同验收',status:'ready',operatorAuthUserId:'operator',operatorUsername:'operator',operatorDisplayName:'测试用户',approvalProofFileName:'',sourceFileName:'合成合同.pdf',archivedPdfPath:'',pageCount:1,layers:[],oaExternalRef:'',summaryJson:{workingPaperVersion:'Trada Seal A4 working paper v1'},createdAt:'2026-10-08T00:00:00Z',updatedAt:'2026-10-08T00:00:00Z',archivedAt:'',source:'feishu',companyName:'合成公司',companyFolderId:'company',allowedStampAssetIds:['合同章','公章'],requiredStampAssetIds:['合同章','公章'],stampRequirementStatus:'verified',layersRevision:1,feishuCompletionStatus:'pending'}
const data=(task:SealCaseRecord):BootstrapPayload=>({currentUser:{authUserId:'operator',username:'operator',displayName:'测试用户',role:'operator',effectivePermissionKeys:['page.drafts','page.workbench','case.read','case.update','case.finalize']},manualCaseCreationEnabled:false,assets:[asset('合同章'),asset('公章'),asset('其它公司章','other')],assetFolders:[],cases:[task]})
const json=(body:unknown)=>new Response(JSON.stringify(body),{headers:{'content-type':'application/json'}})
beforeEach(()=>window.history.replaceState({},'', '/?view=workbench&case=task'))
afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks()})

it('keeps archive blocked for zero or one required stamp and enables it after both are placed',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>json(data(record))));render(<App />)
 expect(await screen.findByText('当前附件待盖：合同章、公章')).toBeInTheDocument()
 const archive=screen.getByRole('button',{name:'正式提交并归档'})
 expect(archive).toBeDisabled();fireEvent.click(screen.getByRole('button',{name:'加载合成预览'}))
 fireEvent.click(screen.getByRole('button',{name:'添加普通章 合同章'}))
 expect(screen.getByText('当前附件待盖：公章')).toBeInTheDocument();expect(archive).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'添加骑缝章 公章'}))
 expect(screen.getByText('当前附件已盖齐审批要求的电子印章。')).toBeInTheDocument();expect(archive).toBeEnabled()
})

it.each([undefined,[]])('does not infer all-required coverage for verified single-choice or absent explicit requirements: %s',async(requiredStampAssetIds)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>json(data({...record,requiredStampAssetIds,layers:[layer('合同章')]}))));render(<App />)
 await screen.findByRole('button',{name:'添加普通章 合同章'})
 expect(screen.queryByText(/当前附件待盖/)).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeEnabled()
})

it('does not count a date or wrong-version layer toward required stamp coverage',async()=>{
 const task={...record,layers:[{...layer('合同章'),type:'date' as const},{...layer('公章'),assetVersionId:'old-version'}]}
 vi.stubGlobal('fetch',vi.fn(async()=>json(data(task))));render(<App />)
 expect(await screen.findByText('当前附件待盖：合同章、公章')).toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeDisabled()
})

it('checks requirements per attachment and keeps partial drafts saveable',async()=>{
 const task={...record,feishuBatchId:'batch',layers:[layer('合同章')]}
 const second={...task,id:'other',layers:[layer('合同章'),layer('公章')],feishuCompletionStatus:'completed' as const}
 const payload=data(task);payload.cases.push(second)
 const batch={batchId:'batch',archiveStatus:'active',totalCount:2,completedCount:1,allCompleted:false,canFinalize:false,attachments:[task,second].map((item,index)=>({case:item,attachmentIndex:index+1,completionStatus:item.feishuCompletionStatus,completedAt:'',completedLayersRevision:1}))}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>json(String(input).endsWith('/batches/batch')?{batch}:payload)));render(<App />)
 expect(await screen.findByText('当前附件待盖：公章')).toBeInTheDocument()
 const complete=await screen.findByRole('button',{name:'完成当前附件并继续'});expect(complete).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'加载合成预览'}));fireEvent.click(screen.getByRole('button',{name:'添加普通章 合同章'}))
 expect(screen.getByRole('button',{name:'保存当前附件'})).toBeEnabled();expect(complete).toBeDisabled()
 fireEvent.click(screen.getByRole('button',{name:'添加普通章 公章'}))
 await waitFor(()=>expect(complete).toBeEnabled())
 expect(screen.getByRole('button',{name:'批量归档并输出 2 个 PDF'})).toBeDisabled()
})

it.each(['needs_review',undefined] as const)('blocks ambiguous historical multiple-asset tasks without inferring requirements: %s',async(stampRequirementStatus)=>{
 vi.stubGlobal('fetch',vi.fn(async()=>json(data({...record,requiredStampAssetIds:[],stampRequirementStatus,layers:[layer('合同章'),layer('公章')]}))));render(<App />)
 expect(await screen.findByText('此任务的审批用章要求待核验，暂不能完成或归档。')).toBeInTheDocument()
 expect(screen.queryByText(/当前附件待盖/)).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeDisabled()
})

it('keeps a single legacy electronic stamp and offline options outside multi-stamp requirements',async()=>{
 vi.stubGlobal('fetch',vi.fn(async()=>json(data({...record,allowedStampAssetIds:['合同章'],requiredStampAssetIds:[],stampRequirementStatus:'legacy_single',summaryJson:{...record.summaryJson,offlineStampOptionIds:['offline']},layers:[layer('合同章')]}))));render(<App />)
 await screen.findByRole('button',{name:'添加普通章 合同章'})
 expect(screen.queryByText(/当前附件待盖/)).not.toBeInTheDocument()
 expect(screen.queryByText(/审批用章要求待核验/)).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeEnabled()
})

it('verifies an eligible historical task once and preserves unsaved stamp placement',async()=>{
 const historical={...record,requiredStampAssetIds:[],stampRequirementStatus:'needs_review' as const}
 let resolve!:(response:Response)=>void
 const fetchMock=vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/verify-stamp-requirements')?new Promise<Response>(r=>{resolve=r}):json(data(historical)))
 vi.stubGlobal('fetch',fetchMock);render(<App />)
 const verify=await screen.findByRole('button',{name:'核验审批用章'})
 fireEvent.click(screen.getByRole('button',{name:'加载合成预览'}));fireEvent.click(screen.getByRole('button',{name:'添加普通章 合同章'}))
 fireEvent.click(verify);fireEvent.click(verify)
 expect(screen.getByRole('button',{name:'正在核验…'})).toBeDisabled()
 expect(fetchMock.mock.calls.filter(([input])=>String(input).endsWith('/verify-stamp-requirements'))).toHaveLength(1)
 resolve(json({case:record,cases:[record]}))
 expect(await screen.findByText('当前附件待盖：公章')).toBeInTheDocument()
 expect(screen.queryByRole('button',{name:'核验审批用章'})).not.toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeDisabled()
})

it('keeps historical requirements blocked and exposes verification errors',async()=>{
 const historical={...record,requiredStampAssetIds:[],stampRequirementStatus:'needs_review' as const}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>String(input).endsWith('/verify-stamp-requirements')?new Response(JSON.stringify({message:'审批选章与原任务不一致，请检查源审批'}),{status:409,headers:{'content-type':'application/json'}}):json(data(historical))))
 render(<App />);fireEvent.click(await screen.findByRole('button',{name:'核验审批用章'}))
 expect(await screen.findByText('审批选章与原任务不一致，请检查源审批')).toBeInTheDocument()
 expect(screen.getByRole('button',{name:'正式提交并归档'})).toBeDisabled()
 expect(screen.getByRole('button',{name:'核验审批用章'})).toBeEnabled()
})

it('does not show verification without update permission',async()=>{
 const payload=data({...record,requiredStampAssetIds:[],stampRequirementStatus:'needs_review'})
 payload.currentUser.effectivePermissionKeys=payload.currentUser.effectivePermissionKeys!.filter(key=>key!=='case.update')
 vi.stubGlobal('fetch',vi.fn(async()=>json(payload)));render(<App />)
 await screen.findByText('此任务的审批用章要求待核验，暂不能完成或归档。')
 expect(screen.queryByRole('button',{name:'核验审批用章'})).not.toBeInTheDocument()
})

it('does not make an immutable archived legacy attachment block the remaining completed batch',async()=>{
 const task={...record,feishuBatchId:'batch',layers:[layer('合同章'),layer('公章')],feishuCompletionStatus:'completed' as const}
 const archived={...task,id:'archived',status:'archived' as const,stampRequirementStatus:'needs_review' as const,requiredStampAssetIds:[],layers:[]}
 const payload=data(task);payload.cases.push(archived)
 const batch={batchId:'batch',archiveStatus:'active',totalCount:2,completedCount:2,allCompleted:true,canFinalize:true,attachments:[task,archived].map((item,index)=>({case:item,attachmentIndex:index+1,completionStatus:item.status==='archived'?'archived':'completed',completedAt:'',completedLayersRevision:1}))}
 vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL)=>json(String(input).endsWith('/batches/batch')?{batch}:payload)));render(<App />)
 expect(await screen.findByRole('button',{name:'批量归档并输出 2 个 PDF'})).toBeEnabled()
})
