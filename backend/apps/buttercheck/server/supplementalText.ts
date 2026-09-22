import type {DocumentKind,DriverField,SupplementalField} from './types.js'

const MAX_TEXT_CHARACTERS=80_000

const labels:Record<string,{label:string;field?:DriverField}>={
 '装货日期':{label:'装货日期'},'发货日期':{label:'发货日期'},'到货日期':{label:'到货日期'},'路线':{label:'路线'},
 '车牌号':{label:'车牌号',field:'vehiclePlate'},'车牌':{label:'车牌号',field:'vehiclePlate'},'车号':{label:'车牌号',field:'vehiclePlate'},
 '司机姓名':{label:'司机',field:'driverName'},'驾驶员姓名':{label:'司机',field:'driverName'},'司机':{label:'司机',field:'driverName'},'驾驶员':{label:'司机',field:'driverName'},
 '司机联系电话':{label:'电话',field:'driverPhone'},'驾驶员联系电话':{label:'电话',field:'driverPhone'},'司机电话':{label:'电话',field:'driverPhone'},'驾驶员电话':{label:'电话',field:'driverPhone'},'司机手机':{label:'电话',field:'driverPhone'},'驾驶员手机':{label:'电话',field:'driverPhone'},'联系电话':{label:'电话',field:'driverPhone'},'电话':{label:'电话',field:'driverPhone'},'手机':{label:'电话',field:'driverPhone'},
 '身份证号':{label:'身份证'},'身份证':{label:'身份证'},'车型':{label:'车型'}
}
const labelPattern=Object.keys(labels).sort((a,b)=>b.length-a.length).join('|')
const fieldLabel=new RegExp(`(^|\\s+)(${labelPattern})(?:(?:\\s*[:：=]\\s*)|(?:\\s+))`,'gu')

export function normalizeDriverField(field:DriverField,raw:string):string{
 const text=raw.normalize('NFKC').trim()
 if(field==='driverPhone'){
  return text.replace(/[\s()（）-]/g,'')
 }
 if(field==='vehiclePlate')return text.replace(/[\s-]/g,'').toUpperCase()
 return text.replace(/\s/g,'').toUpperCase()
}

// Text input remains original user content. Its structured fields have no
// Evidence because there is no rendered source page to crop.
export function parseSupplementalText(textContent:string):{kind:DocumentKind;textContent:string;supplementalFields:SupplementalField[]}{
 if(textContent.length>MAX_TEXT_CHARACTERS)throw new Error('文字信息过长，请控制在 80000 字以内')
 const supplementalFields:SupplementalField[]=[]
 for(const line of textContent.split(/\r?\n/)){
  const matches=[...line.matchAll(fieldLabel)]
  if(!matches.length||matches[0].index!==0)continue
  for(let index=0;index<matches.length;index+=1){
   const match=matches[index]
   const descriptor=labels[match[2]]
   const value=line.slice((match.index??0)+match[0].length,matches[index+1]?.index??line.length).trim()
   if(value)supplementalFields.push({...descriptor,value})
  }
 }
 const isDriver=supplementalFields.some(item=>item.field!==undefined)
 return {kind:isDriver?'driver':'other',textContent,supplementalFields}
}
