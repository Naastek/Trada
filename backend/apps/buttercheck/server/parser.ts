import type { CheckField, DocumentKind, PageEvidence, Region } from './types.js'
import {normalizeDriverField} from './supplementalText.js'

export interface LocatedValue {field:CheckField;raw:string;value:string;page:number;box:Region;sourceRegions?:Region[]}
export interface ParsedRow {id:string;batch?:LocatedValue;date?:LocatedValue;bill?:LocatedValue;seals?:LocatedValue}
export interface ParsedDocument {kind:DocumentKind;rows:ParsedRow[];observations:LocatedValue[];driverObservations:LocatedValue[]}
interface TextLine {text:string;regions:Region[];box:Region}
const compact=(s:string)=>s.normalize('NFKC').replace(/\s/g,'')
export function normalizeDate(raw:string):string {
 const text=raw.normalize('NFKC').trim()
 let y=0,m=0,d=0
 const numeric=text.match(/^(\d{4})[-/年.]?(\d{1,2})[-/月.]?(\d{1,2})日?$/)
 if(numeric){y=+numeric[1];m=+numeric[2];d=+numeric[3]}
 else if (/^\d{1,2}[/.-]\d{1,2}[/.-]\d{4}$/.test(text)) {const parts=text.split(/[/.-]/);d=+parts[0];m=+parts[1];y=+parts[2]}
 else {const named=text.match(/^(\d{1,2})\s*(January|February|March|April|May|June|July|August|September|October|November|December)\s*(\d{4})$/i);if(named){d=+named[1];m=['january','february','march','april','may','june','july','august','september','october','november','december'].indexOf(named[2].toLowerCase())+1;y=+named[3]}}
 if(!y||!m||!d)return ''
 const date=new Date(Date.UTC(y,m-1,d))
 return date.getUTCFullYear()===y&&date.getUTCMonth()===m-1&&date.getUTCDate()===d?`${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`:''
}
export function union(regions:Region[]):Region {
 if(!regions.length)return {text:'',x:0,y:0,width:1,height:1}
 const x=Math.min(...regions.map(r=>r.x)),y=Math.min(...regions.map(r=>r.y))
 return {text:regions.map(r=>r.text).join(' '),x,y,width:Math.max(...regions.map(r=>r.x+r.width))-x,height:Math.max(...regions.map(r=>r.y+r.height))-y}
}
function lines(page:PageEvidence):TextLine[]{
 const groups:Region[][]=[]
 for(const r of [...page.regions].sort((a,b)=>(a.y+a.height/2)-(b.y+b.height/2)||a.x-b.x)){
  const g=groups.find(g=>Math.abs((g[0].y+g[0].height/2)-(r.y+r.height/2))<=Math.max(3,Math.min(g[0].height,r.height)*.55))
  if(g)g.push(r);else groups.push([r])
 }
 return groups.map(g=>{g.sort((a,b)=>a.x-b.x);return {text:g.map(r=>compact(r.text)).join(''),regions:g,box:union(g)}}).sort((a,b)=>a.box.y-b.box.y)
}
function span(line:TextLine,start:number,end:number):Region {
 let pos=0;const picked:Region[]=[]
 for(const r of line.regions){const n=compact(r.text).length;if(pos+n>start&&pos<end){const a=Math.max(0,start-pos),b=Math.min(n,end-pos);picked.push({...r,x:r.x+r.width*a/Math.max(1,n),width:r.width*(b-a)/Math.max(1,n)})}pos+=n}
 return union(picked)
}
function locate(page:PageEvidence,field:CheckField,raw:string,box:Region):LocatedValue {
 const value=field==='date'?normalizeDate(raw):field==='seals'?raw.match(/\d+/g)?.join(',')??'':field==='driverName'||field==='driverPhone'||field==='vehiclePlate'?normalizeDriverField(field,raw):compact(raw)
 return {field,raw,value,page:page.page,box}
}
function named(page:PageEvidence,label:RegExp,value:RegExp,field:CheckField):LocatedValue|undefined {
 const ls=lines(page)
 for(const l of ls){const anchor=label.exec(l.text);if(!anchor)continue
  const suffix=l.text.slice(anchor.index+anchor[0].length);const found=value.exec(suffix)
  if(found&&found.index<5){const start=anchor.index+anchor[0].length+found.index;return locate(page,field,found[0],union([span(l,anchor.index,anchor.index+anchor[0].length),span(l,start,start+found[0].length)]))}
  const ab=span(l,anchor.index,anchor.index+anchor[0].length)
  for(const below of ls.filter(t=>t.box.y>l.box.y+l.box.height*.5&&t.box.y<l.box.y+page.height*.08)){
   const near=below.regions.filter(r=>r.x+r.width>ab.x-page.width*.015&&r.x<ab.x+Math.max(ab.width,page.width*.11))
   const raw=near.map(r=>compact(r.text)).join('');const match=value.exec(raw)
   if(match&&match.index<4)return locate(page,field,match[0],union([ab,...near]))
  }
 }
 return undefined
}
const datePattern=/(?:\d{4}[/.年-]\d{1,2}[/.月-]\d{1,2}日?|\d{1,2}[/.-]\d{1,2}[/.-]\d{4}|(?:19|20)\d{6}|\d{1,2}(?:January|February|March|April|May|June|July|August|September|October|November|December)\d{4})/i
// A delivery form commonly lays several cells on one physical row. Stop a
// driver's name at the next field label so adjacent phone text cannot become
// part of the name or its evidence crop.
const driverNamePattern=/[一-鿿A-Za-z·]{2,30}?(?=(?:司机联系电话|驾驶员联系电话|司机电话|驾驶员电话|司机手机|驾驶员手机|联系电话|电话|手机|车牌号|车牌|车号|$))/u
function kindOf(pages:PageEvidence[],isImage:boolean):DocumentKind {
 const text=compact(pages.map(p=>p.text+' '+p.regions.map(r=>r.text).join(' ')).join('\n'))
 if(/送货单/.test(text))return 'delivery'
 if(/入境货物检验检疫证明|检验检疫证明/.test(text))return 'quarantine'
 if(/CertificateofAnalysis/i.test(text))return 'coa'
 if(/进口货物报关单/.test(text))return 'customs'
 if(isImage&&/(?:铅封|签封|封签|seal|ROKIN)/i.test(text)&&pages.some(p=>sealNumberRegions(p).length>=1))return 'seals'
 return 'other'
}
// Preserve OCR word boundaries: adjacent strips may share one visual row.
export function sealNumberRegions(page:PageEvidence):Region[] {
 const anchors=page.regions.flatMap(region=>[...region.text.normalize('NFKC').matchAll(/铅封(?:号(?:码)?)?|签封(?:号)?|封签(?:号)?|\bseal\b|\bROKIN\b/giu)].map(match=>({...region,x:region.x+region.width*match.index/region.text.normalize('NFKC').length,width:region.width*match[0].length/region.text.normalize('NFKC').length})))
 const numbers=page.regions.flatMap(region=>[...region.text.normalize('NFKC').matchAll(/(?<![\p{L}\d])\d{6,12}(?![\p{L}\d])/gu)].map(match=>({...region,text:match[0],x:region.x+region.width*match.index/region.text.normalize('NFKC').length,width:region.width*match[0].length/region.text.normalize('NFKC').length})))
 const selected=new Set<Region>()
 for(const anchor of anchors){
  const nearby=numbers.filter(number=>{
   const lineHeight=Math.max(anchor.height,number.height)
   const sameLine=Math.abs(number.y+number.height/2-anchor.y-anchor.height/2)<=lineHeight*.6
   if(sameLine)return number.x>=anchor.x&&number.x<=anchor.x+anchor.width+lineHeight*6
   return number.y>=anchor.y&&number.y<=anchor.y+anchor.height+lineHeight*3
    &&number.x+number.width>anchor.x-lineHeight&&number.x<anchor.x+anchor.width+lineHeight
  })
  const distance=(number:Region)=>Math.hypot(Math.max(0,number.x-anchor.x-anchor.width,anchor.x-number.x-number.width),Math.max(0,number.y-anchor.y-anchor.height,anchor.y-number.y-number.height))
  nearby.sort((a,b)=>distance(a)-distance(b))
  // One printed seal marker identifies one number, not every numeric watermark nearby.
  if(nearby[0]&&(!nearby[1]||distance(nearby[1])-distance(nearby[0])>Math.max(anchor.height,nearby[0].height)*.25))selected.add(nearby[0])
 }
 return [...selected]

}
export function parseDocument(pages:PageEvidence[],isImage=false):ParsedDocument {
 const kind=kindOf(pages,isImage);const rows:ParsedRow[]=[];const observations:LocatedValue[]=[];const driverObservations:LocatedValue[]=[]
 for(const page of pages){
  const ls=lines(page)
  if(kind==='customs'||kind==='quarantine'){
   const bill=named(page,/(?:提[/／]?运单号|提单号)[:：]?/,/\d{6,20}/,'bill');if(bill)observations.push(bill)
  }
  if(kind==='delivery'){
   const driverName=named(page,/(?:司机姓名|驾驶员姓名|驾驶员|司机)(?!电话|手机|信息|联系)[:：]?/u,driverNamePattern,'driverName')
   const driverPhone=named(page,/(?:司机联系电话|驾驶员联系电话|司机电话|驾驶员电话|司机手机|驾驶员手机)[:：]?/u,/(?:\+?86-?)?1[3-9]\d(?:-?\d){8}|(?:0\d{2,3}-?)?\d{7,8}/u,'driverPhone')
   const vehiclePlate=named(page,/(?:车牌号|车牌|车号)[:：]?/u,/(?:[京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼][A-Z]-?[A-Z0-9挂学警港澳]{5,6}|[A-Z]{1,3}-?[A-Z0-9]{4,8})/iu,'vehiclePlate')
   if(driverName)driverObservations.push(driverName);if(driverPhone)driverObservations.push(driverPhone);if(vehiclePlate)driverObservations.push(vehiclePlate)
   const starts=ls.flatMap(l=>[...l.text.matchAll(/(\d{4}[/.年-]\d{1,2}[/.月-]\d{1,2}日?)批次号[:：]?([A-Za-z0-9-]{1,30})/g)].map(m=>({l,m})))
   for(const {l,m} of starts){
    const box=span(l,m.index,m.index+m[0].length);const date=locate(page,'date',m[1],box);const batch=locate(page,'batch',m[2],box)
    const next=starts.find(s=>s.l.box.y>l.box.y+2)?.l.box.y??l.box.y+page.height*.065
    const regionLines=ls.filter(s=>s.box.y>=l.box.y-3&&s.box.y<next-3)
    const sealAnchor=regionLines.find(s=>/铅封号|签封号|封签号/.test(s.text))
    let seals:LocatedValue|undefined
    if(sealAnchor){
     const a=/(?:铅封号|签封号|封签号)[:：]?/.exec(sealAnchor.text)!
     const ab=span(sealAnchor,a.index,a.index+a[0].length)
     const sealRegions=regionLines.flatMap(s=>s.regions).filter(r=>r.x>=ab.x-page.width*.005)
     const sealRaw=sealRegions.map(r=>r.text).join(' ')
     // Token boundaries come from original positioned words; never split a long number by guessed widths.
     const numbers=sealRaw.match(/(?<!\d)\d{5,12}(?!\d)/g)??[]
     if(numbers.length)seals=locate(page,'seals',numbers.join(' '),union(sealRegions))
    }
    rows.push({id:`p${page.page}-r${rows.length+1}`,batch,date,seals})
   }
   // Multi-line cells: a date and the explicit batch label can be on adjacent lines.
   for(let i=0;i<ls.length;i++){if(starts.some(s=>s.l===ls[i]))continue;const b=/批次号[:：]?([A-Za-z0-9-]{1,30})?/.exec(ls[i].text);if(!b)continue;const prev=ls[Math.max(0,i-1)];const d=datePattern.exec(ls[i].text)??datePattern.exec(prev.text);const box=union([ls[i].box,...(d?[prev.box]:[])]);rows.push({id:`p${page.page}-r${rows.length+1}`,batch:b[1]?locate(page,'batch',b[1],box):undefined,date:d?locate(page,'date',d[0],box):undefined})}
  }
  if(kind==='delivery'){
   // Enumerate the physical table rows independently of successful field parsing.
   // A populated row with a missing/mistyped batch label must not disappear.
   const header=ls.find(l=>/序号/.test(l.text)&&/批次/.test(l.text))
   if(header){
    const start=/序号/.exec(header.text)!;const column=span(header,start.index,start.index+2)
    const footer=ls.find(l=>l.box.y>header.box.y&&/合计|客户盖章/.test(l.text))?.box.y??page.height
    const numbers=page.regions.filter(r=>/^\d{1,3}$/.test(compact(r.text))&&r.x<column.x+column.width+page.width*.025&&r.y>header.box.y+header.box.height&&r.y<footer).sort((a,b)=>a.y-b.y)
    for(let i=0;i<numbers.length;i++){
     const r=numbers[i];const before=i?numbers[i-1].y:header.box.y;const after=numbers[i+1]?.y??footer
     const top=(before+r.y)/2,bottom=(r.y+after)/2
     const content=page.regions.filter(t=>t.y+t.height/2>=top&&t.y+t.height/2<bottom&&t.x>column.x+column.width)
     if(!content.some(t=>/[\p{L}\p{N}]/u.test(t.text)))continue
     const parsed=rows.some(row=>row.batch?.page===page.page&&row.batch.box.y>=top&&row.batch.box.y<bottom)
     if(!parsed){const box=union([r,...content]);rows.push({id:`p${page.page}-unparsed-${i+1}`,batch:locate(page,'batch','',box),date:locate(page,'date','',box)})}
    }
   }
  }
  if(kind==='coa'){
   const batch=named(page,/Batch[:：]?/i,/\d{5,20}/,'batch');const date=named(page,/ManufactureDate[:：]?/i,datePattern,'date')
   if(batch||date)rows.push({id:`p${page.page}-r${rows.length+1}`,batch,date})
  }
  if(kind==='quarantine'){
   const header=ls.find(l=>/生产日期/.test(l.text))
   if(header){
    const h=/生产日期(?:[（(]批[号次][）)])?/.exec(header.text)!
    const anchor=span(header,h.index,h.index+h[0].length)
    const end=/保质期/.exec(header.text);const right=end?span(header,end.index,end.index+3).x:anchor.x+page.width*.16
    const bottom=ls.find(l=>l.box.y>header.box.y&&/上述货物|检验检疫合格/.test(l.text))?.box.y??header.box.y+page.height*.1
    const regions=page.regions.filter(r=>r.y>header.box.y+header.box.height*.7&&r.y<bottom&&r.x+r.width>anchor.x-page.width*.01&&r.x<right-page.width*.004)
    const colLines=lines({...page,regions})
    for(let i=0;i<colLines.length;i++){
     const d=datePattern.exec(colLines[i].text);if(!d)continue
     const continuation=colLines.slice(i+1).findIndex(l=>datePattern.test(l.text));const till=continuation<0?colLines.length:i+1+continuation
     const group=colLines.slice(i,till);const text=group.map(l=>l.text).join('');const after=text.slice(text.indexOf(d[0])+d[0].length)
     const b=/[（(]?(\d{5,20})[）)]?/.exec(after);const box=union([anchor,...group.map(l=>l.box)])
     rows.push({id:`p${page.page}-r${rows.length+1}`,date:locate(page,'date',d[0],box),batch:b?locate(page,'batch',b[1],box):undefined})
    }
   }
  }
  if(kind==='seals'){
   const rs=sealNumberRegions(page).map(box=>({raw:box.text,box}))
   if(rs.length)observations.push(locate(page,'seals',rs.map(r=>r.raw).join(' '),union(rs.map(r=>r.box))))
  }
 }
 return {kind,rows,observations,driverObservations}
}
