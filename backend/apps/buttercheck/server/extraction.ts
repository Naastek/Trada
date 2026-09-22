import {parseSupplementalText} from './supplementalText.js'
import {createHash} from 'node:crypto'
import sharp from 'sharp'
import {extractDocumentEvidence,recognizeDocumentRegion,type DocumentMimeType} from '@trada/document-text'
import {normalizeDate,parseDocument,type LocatedValue} from './parser.js'
import type {Material,Observation,PageEvidence} from './types.js'
import type {EvidenceStore} from './evidenceStore.js'

export async function extractMaterial(input:{id:string;name:string;mimeType:string;data:Buffer;taskId:string;store:EvidenceStore;signal?:AbortSignal}):Promise<Material>{
 input.signal?.throwIfAborted()
 if(!input.store.isActive(input.taskId))throw new Error('核对任务已经清除')
 if(!input.store.has(input.taskId,input.id,'original'))input.store.put(input.taskId,input.id,'original',input.data)
 const base=`/api/tasks/${input.taskId}/files/${input.id}`
 const material:Material={id:input.id,name:input.name,digest:createHash('sha256').update(input.data).digest('hex'),mimeType:input.mimeType,kind:'other',status:'ready',pages:1,rows:[],observations:[],driverObservations:[],originalUrl:`${base}/original`}
 if(input.mimeType==='text/plain'){
  const text=input.data.toString('utf8').replace(/^\uFEFF/,'')
  if(text.length>80000)throw new Error('文字信息过长，请控制在 80000 字以内')
  return {...material,...parseSupplementalText(text)}
 }
 const result=await extractDocumentEvidence({data:input.data,mimeType:input.mimeType as DocumentMimeType,maxPages:12,maxCharacters:80000,signal:input.signal})
 input.signal?.throwIfAborted()
 const pages=result.pages as PageEvidence[];material.pages=pages.length
 for(const p of pages){input.signal?.throwIfAborted();input.store.put(input.taskId,input.id,`page-${p.page}.png`,p.image)}
 let parsed=parseDocument(pages,input.mimeType.startsWith('image/'))
 // The supplied seal template has four fixed horizontal strips. The template only
 // selects pixels to recognize; candidate values never come from the delivery note.
 if(input.mimeType.startsWith('image/')&&(parsed.kind==='other'||parsed.kind==='seals')){
  const p=pages[0]
  if(p&&/ROKIN/i.test(p.text)&&Math.abs(p.width/p.height-568/288)<.08){
   const regions=[];let completeTemplate=true
   for(const top of [25,83,141,199]){
    input.signal?.throwIfAborted()
    const result=await recognizeDocumentRegion(p.image,{region:{x:180*p.width/568,y:top*p.height/288,width:115*p.width/568,height:36*p.height/288},mode:'numeric',signal:input.signal})
    const candidates=result.regions.filter(r=>/^\d{6}$/.test(r.text.trim()))
    if(candidates.length!==1)completeTemplate=false
    regions.push(...candidates)
   }
   if(completeTemplate&&regions.length===4){
    parsed=parseDocument([{...p,text:'ROKIN '+regions.map(r=>r.text).join('\n'),regions}],true)
    for(const o of parsed.observations)o.sourceRegions=regions
   }
  }
 }
 // A recognised quarantine template has a fixed bill cell and a wrapped
 // date/batch column. Sparse OCR can omit Chinese field labels; bounded pixel
 // recognition recovers the values without consulting another document.
 if(parsed.kind==='quarantine'){
  for(const p of pages){
   input.signal?.throwIfAborted()
   if(Math.abs(p.width/p.height-2585/3654)>.025)continue
   const heading=p.regions.filter(r=>r.x>1400*p.width/2585&&r.x<1775*p.width/2585&&r.y>1900*p.height/3654&&r.y<2010*p.height/3654&&/^[生产日期批号（）()]+$/.test(r.text)).sort((a,b)=>a.x-b.x).map(r=>r.text).join('')
   if(!/生产日期/.test(heading)||!/批号/.test(heading))continue
   const scaled=(x:number,y:number,width:number,height:number)=>({text:'',x:x*p.width/2585,y:y*p.height/3654,width:width*p.width/2585,height:height*p.height/3654})
   if(!parsed.observations.some(o=>o.field==='bill'&&o.page===p.page)){
    const box=scaled(245,1390,620,130)
    const candidates=p.regions.filter(r=>/^\d{6,20}$/.test(r.text)&&r.x>=550*p.width/2585&&r.x+r.width<860*p.width/2585&&r.y>1420*p.height/3654&&r.y+r.height<1510*p.height/3654)
    const values=[...new Set(candidates.map(r=>r.text))]
    parsed.observations.push({field:'bill',page:p.page,raw:values.join(' / '),value:values.length===1?values[0]:'',box,sourceRegions:candidates})
   }
   if(!parsed.rows.some(r=>r.date?.page===p.page)){
    const pixels=scaled(1430,2015,340,100)
    const recognized=await recognizeDocumentRegion(p.image,{region:pixels,mode:'numeric',signal:input.signal})
    const digits=recognized.text.replace(/\s/g,'')
    const match=/^(20\d{6})(\d{8})$/.exec(digits)
    const box=scaled(1430,1930,345,185)
    const date=match?normalizeDate(match[1]):''
    parsed.rows.push({id:`p${p.page}-template-row`,date:{field:'date',page:p.page,raw:match?.[1]??recognized.text,value:date,box,sourceRegions:recognized.regions},batch:{field:'batch',page:p.page,raw:match?.[2]??recognized.text,value:date?match?.[2]??'':'',box,sourceRegions:recognized.regions}})
   }
  }
 }
 input.signal?.throwIfAborted()
 material.kind=parsed.kind
 let serial=0
 async function convert(v:LocatedValue|undefined):Promise<Observation|undefined>{
  if(!v)return undefined
  input.signal?.throwIfAborted()
  const p=pages.find(p=>p.page===v.page)!
  if(!Number.isFinite(v.box.x)||!Number.isFinite(v.box.y)||v.box.width<=0||v.box.height<=0||v.box.x<0||v.box.y<0||v.box.x+v.box.width>p.width+1||v.box.y+v.box.height>p.height+1)throw new Error('证据区域超出原件范围')
  const x=Math.max(0,Math.floor(v.box.x-20)),y=Math.max(0,Math.floor(v.box.y-14))
  const width=Math.max(1,Math.min(p.width-x,Math.ceil(v.box.x+v.box.width+20)-x)),height=Math.max(1,Math.min(p.height-y,Math.ceil(v.box.y+v.box.height+14)-y))
  const origins=v.sourceRegions??p.regions.filter(r=>r.x+r.width/2>=v.box.x&&r.x+r.width/2<=v.box.x+v.box.width&&r.y+r.height/2>=v.box.y&&r.y+r.height/2<=v.box.y+v.box.height)
  if(v.value){
   const text=origins.map(r=>r.text).join('').normalize('NFKC').replace(/\s/g,'')
   const tokens=v.raw.normalize('NFKC').match(/[\p{L}]+|\d+/gu)??[]
   if(!origins.length||!tokens.length||tokens.some(token=>!text.includes(token))||origins.some(r=>r.x<x-1||r.y<y-1||r.x+r.width>x+width+1||r.y+r.height>y+height+1))throw new Error('识别值与原件截图位置不一致，请重新处理')
  }
  const id=`e${++serial}`
  const crop=await sharp(p.image).extract({left:x,top:y,width,height}).png().toBuffer()
  input.signal?.throwIfAborted()
  const stats=await sharp(crop).stats();if(stats.channels.every(channel=>channel.stdev<.1))throw new Error('证据区域没有可见内容')
  input.signal?.throwIfAborted()
  input.store.put(input.taskId,input.id,`evidence-${id}.png`,crop)
  return {field:v.field,raw:v.raw,value:v.value,evidence:{sourceDigest:material.digest,renderVersion:'document-evidence-v1',id,fileId:input.id,page:v.page,x,y,width,height,pageWidth:p.width,pageHeight:p.height,imageUrl:`${base}/evidence/${id}.png`,pageUrl:`${base}/pages/${v.page}.png`}}
 }
 for(const row of parsed.rows)material.rows.push({id:row.id,batch:await convert(row.batch),date:await convert(row.date),bill:await convert(row.bill),seals:await convert(row.seals)})
 for(const v of parsed.observations){const o=await convert(v);if(o)material.observations.push(o)}
 for(const v of parsed.driverObservations){const o=await convert(v);if(o)material.driverObservations?.push(o)}
 return material
}
