import {compareDriverInformation} from './driverChecks.js'
import type {Association,Batch,Check,DocumentKind,DocumentRow,Material,Observation,SourceValue,Task} from './types.js'
import {normalizeDate} from './parser.js'
const labels:Record<DocumentKind,string>={delivery:'送货单',quarantine:'检验检疫证明',coa:'厂家 COA',customs:'报关单',seals:'铅封照片',driver:'司机信息',other:'其他资料'}
const titles:Record<'bill'|'date'|'batch'|'seals',string>={bill:'提运单号',date:'生产日期',batch:'批次号',seals:'铅封号'}
interface Candidate {file:Material;row:DocumentRow}
function values(m:Material,o:Observation|undefined):SourceValue[]{return o?[{label:labels[m.kind],fileId:m.id,raw:o.raw,value:o.value,evidence:o.evidence}]:[]}
export function activeMaterials(task:Task):Material[]{const replaced=new Set(task.materials.map(m=>m.supersedes).filter(Boolean));return task.materials.filter(m=>!replaced.has(m.id)&&!m.ignoredReason)}
export function reconcileTask(input:Task):Task {
 const task:Task=structuredClone(input);const old=task.checks;task.checks=[];task.batches=[];task.blockers=[]
 const materials=activeMaterials(task)
 task.driverChecks=compareDriverInformation(materials)
 for(const c of task.corrections){const m=materials.find(m=>m.id===c.fileId);if(!m)continue;const o=c.rowId?m.rows.find(r=>r.id===c.rowId)?.[c.field]:m.observations.find(o=>o.field===c.field);if(o)o.value=c.field==='date'?normalizeDate(c.value):c.field==='seals'?(c.value.match(/\d+/g)??[]).join(','):c.value.trim()}
 if(materials.some(m=>m.status==='processing'))task.blockers.push('资料正在识别')
 for(const m of materials.filter(m=>m.status==='failed'))task.blockers.push(`资料处理失败：${m.name}`)
 const delivery=materials.filter(m=>m.kind==='delivery'&&m.status==='ready')
 if(delivery.length!==1)task.blockers.push(delivery.length?'存在多张送货单，请明确更正版关系':'请上传一张送货单')
 const used=new Set<string>(delivery.map(m=>m.id))
 const pool=(kind:DocumentKind):Candidate[]=>materials.filter(m=>m.kind===kind&&m.status==='ready').flatMap(file=>file.rows.length?file.rows.map(row=>({file,row})):[{file,row:{id:'document',bill:file.observations.find(o=>o.field==='bill')}}])
 const qs=pool('quarantine'),cs=pool('coa'),customs=pool('customs');const seals=materials.filter(m=>m.kind==='seals'&&m.status==='ready')
 function select(batchId:string,kind:Association['kind'],candidates:Candidate[],number:string,bill?:string):{selected?:Candidate;ambiguous:boolean} {
  const manual=task.associations.find(a=>a.batchId===batchId&&a.kind===kind)
  if(manual){const selected=candidates.find(c=>c.file.id===manual.fileId&&c.row.id===manual.rowId);return {selected,ambiguous:!selected}}
  const exact=candidates.filter(c=>kind==='customs'?bill&&c.row.bill?.value===bill:c.row.batch?.value===number)
  return {selected:exact.length===1?exact[0]:undefined,ambiguous:exact.length>1||(!exact.length&&candidates.length>0)}
 }
 function add(batchId:string,field:'bill'|'date'|'batch'|'seals',sources:SourceValue[],count:number,ambiguous=false):Check{
  let status:Check['status']=ambiguous?'unlinked':sources.length<count?'missing':sources.some(s=>!s.value)?'conflict':new Set(sources.map(s=>s.value)).size===1?'consistent':'conflict'
  if(sources.some(s=>!s.evidence?.imageUrl))status='missing'
  const messages={consistent:'各来源一致',conflict:'各来源内容不一致',missing:'缺少完整证据',unlinked:'请选择对应资料',failed:'资料处理失败'}
  const check:Check={id:`${batchId}:${field}`,batchId,field,label:titles[field],status,message:messages[status],sources}
  task.checks.push(check);return check
 }
 for(const file of delivery){
  const groups=new Map<string,DocumentRow[]>()
  for(const row of file.rows){const n=row.batch?.value??'';const key=n||row.id;groups.set(key,[...(groups.get(key)??[]),row])}
  for(const [number,rows] of groups){
   const id=`${file.id}:${rows[0].id}`
   const batch:Batch={id,number:rows[0].batch?.value??'',date:rows[0].date?.value??'',rowIds:rows.map(r=>r.id),candidates:[...qs,...cs,...customs].map(c=>({fileId:c.file.id,rowId:c.row.id,kind:c.file.kind,batch:c.row.batch?.value??'',date:c.row.date?.value??''}))}
   task.batches.push(batch)
   const q=select(id,'quarantine',qs,number);const c=select(id,'coa',cs,number)
   if(q.selected)used.add(q.selected.file.id);if(c.selected)used.add(c.selected.file.id)
   const qb=q.selected?.file.observations.find(o=>o.field==='bill')
   const imp=select(id,'customs',customs,number,qb?.value);if(imp.selected)used.add(imp.selected.file.id)
   add(id,'bill',[...(q.selected?values(q.selected.file,qb):[]),...(imp.selected?values(imp.selected.file,imp.selected.row.bill):[])],2,q.ambiguous||imp.ambiguous)
   for(const field of ['date','batch'] as const)add(id,field,[...rows.flatMap(r=>values(file,r[field])),...(q.selected?values(q.selected.file,q.selected.row[field]):[]),...(c.selected?values(c.selected.file,c.selected.row[field]):[])],rows.length+2,q.ambiguous||c.ambiguous)
   const expected=rows.flatMap(r=>values(file,r.seals));const actual=seals.flatMap(s=>s.observations.filter(o=>o.field==='seals').flatMap(o=>values(s,o)))
   const check=add(id,'seals',[...expected,...actual],rows.length+1)
   if(expected.length===rows.length&&actual.length){
    const list=(s:SourceValue)=>s.value.split(',').filter(Boolean)
    const canonical=(items:string[])=>[...new Set(items)].sort().join(',')
    const target=canonical(list(expected[0]));const found=canonical(actual.flatMap(list))
    const duplicates=check.sources.some(s=>list(s).length!==new Set(list(s)).size)
    check.status=target&&expected.every(s=>canonical(list(s))===target)&&found===target&&!duplicates&&actual.every(s=>Boolean(s.value&&s.evidence?.imageUrl))?'consistent':'conflict'
    const missing=list(expected[0]).filter(n=>!actual.flatMap(list).includes(n));const extra=actual.flatMap(list).filter(n=>!list(expected[0]).includes(n))
    const photoValues=actual.flatMap(list);const repeatedAcrossPhotos=photoValues.length!==new Set(photoValues).size
    check.message=check.status==='consistent'?(repeatedAcrossPhotos?'铅封号码一致；部分号码在多张照片重复出现，请逐张核对':'铅封号码一致'):duplicates?'同一来源中有重复铅封号码':`铅封号码不一致${missing.length?'；缺少 '+missing.join('、'):''}${extra.length?'；多出 '+extra.join('、'):''}`
   }
   for(const s of seals)used.add(s.id)
  }
 }
 if(!task.batches.length)task.blockers.push('送货单尚未识别到有效批次，请检查原件或补充更正版')
 for(const m of materials.filter(m=>m.status==='ready'&&m.kind!=='driver'&&!used.has(m.id)))task.blockers.push(`资料尚未匹配：${m.name}`)
 // A document with multiple rows must not hide an unused or conflicting batch row.
 for(const m of materials.filter(m=>used.has(m.id)&&(m.kind==='coa'||m.kind==='quarantine'))){
  for(const r of m.rows){const referenced=task.checks.some(ch=>ch.sources.some(s=>s.fileId===m.id&&[r.batch?.evidence.id,r.date?.evidence.id].includes(s.evidence.id)));if(!referenced)task.blockers.push(`资料含未核对批次：${m.name}`)}
 }
 for(const ch of task.checks){const prior=old.find(c=>c.id===ch.id);if(prior&&JSON.stringify(prior.sources)===JSON.stringify(ch.sources)&&prior.status===ch.status){ch.problem=prior.problem;if(prior.confirmed?.revision===task.revision)ch.confirmed=prior.confirmed}}
 task.status=materials.some(m=>m.status==='processing')?'processing':task.completedAt?'complete':'review'
 return task
}
