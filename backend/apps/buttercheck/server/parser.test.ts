import {describe,it,expect} from 'vitest'
import {normalizeDate,parseDocument} from './parser.js'
import type {PageEvidence} from './types.js'
function page(lines:string[]):PageEvidence {return {page:1,width:1200,height:1600,image:Buffer.alloc(0),text:lines.join('\n'),regions:lines.map((text,i)=>({text,x:100,y:100+i*50,width:text.length*12,height:20}))}}
describe('content-driven document parsing',()=>{
 it('normalizes dates with the agreed day/month/year certificate convention',()=>{expect(normalizeDate('2026/2/22')).toBe('2026-02-22');expect(normalizeDate('20260222')).toBe('2026-02-22');expect(normalizeDate('22February2026')).toBe('2026-02-22');expect(normalizeDate('2026/2/30')).toBe('');expect(normalizeDate('02/03/2026')).toBe('2026-03-02');expect(normalizeDate('31/02/2026')).toBe('')})
 it('reads variable delivery rows and preserves combined date/batch source',()=>{const r=parseDocument([page(['送货单','2026/2/22批次号12345678','2026/02/23 批次号 12345679','/ / /'])]);expect(r.kind).toBe('delivery');expect(r.rows).toHaveLength(2);expect(r.rows[0].batch?.value).toBe('12345678');expect(r.rows[1].date?.value).toBe('2026-02-23');expect(r.rows[0].batch?.box).toEqual(r.rows[0].date?.box)})
 it('reads only explicitly labelled driver fields from a delivery note',()=>{
  const r=parseDocument([page(['送货单','收货电话：13900000000','司机信息','司机姓名：张 三','司机联系电话：138-0013-8000','车号：沪A-12345'])])
  expect(r.driverObservations.map(item=>[item.field,item.raw,item.value])).toEqual([
   ['driverName','张三','张三'],
   ['driverPhone','138-0013-8000','13800138000'],
   ['vehiclePlate','沪A-12345','沪A12345']
  ])
  expect(r.driverObservations.some(item=>item.raw.includes('13900000000'))).toBe(false)
  expect(r.driverObservations.some(item=>item.raw.includes('信息'))).toBe(false)
 })
 it('stops a driver name at the next field cell on the same physical row',()=>{
  const p=page(['送货单'])
  p.regions=[
   {text:'送货单',x:40,y:20,width:80,height:20},
   {text:'司机',x:100,y:100,width:40,height:20},
   {text:'测试员',x:160,y:100,width:70,height:20},
   {text:'司机电话',x:300,y:100,width:80,height:20},
   {text:'15200001111',x:400,y:100,width:140,height:20}
  ]
  const r=parseDocument([p])
  const name=r.driverObservations.find(item=>item.field==='driverName')
  expect(name?.raw).toBe('测试员')
  expect(name?.value).toBe('测试员')
  expect(name?.box.x+name!.box.width).toBeLessThan(300)
  expect(name?.box.text).not.toContain('司机电话')
  expect(r.driverObservations.find(item=>item.field==='driverPhone')?.value).toBe('15200001111')
 })
 it('extracts COA by content and ignores signature page as another batch',()=>{const r=parseDocument([page(['Certificate of Analysis','Batch: 12345678','Manufacture Date: 22 February 2026']),{...page(['Certificate of Analysis','Signatory: A Person']),page:2}]);expect(r.kind).toBe('coa');expect(r.rows).toHaveLength(1);expect(r.rows[0].date?.value).toBe('2026-02-22')})
 it('reads numeric COA dates in day/month/year order',()=>{const r=parseDocument([page(['Certificate of Analysis','Batch: 12345678','Manufacture Date: 22/02/2026'])]);expect(r.rows[0].date?.value).toBe('2026-02-22')})
 it('retains leading zeroes and duplicate seal observations',()=>{const r=parseDocument([page(['铅封号码 036001','铅封号码 036002','铅封号码 036001','铅封号码 036004'])],true);expect(r.kind).toBe('seals');expect(r.observations[0].value).toBe('036001,036002,036001,036004')})
 it('does not create numeric photo evidence for an unknown text document',()=>{expect(parseDocument([page(['12345678','12345679'])]).kind).toBe('other')})
 it('keeps a populated physical row when its batch label is missing',()=>{
  const p=page(['送货单']);p.regions=[{text:'送货单',x:100,y:20,width:90,height:20},{text:'序号',x:20,y:100,width:40,height:20},{text:'品名',x:100,y:100,width:40,height:20},{text:'批次',x:600,y:100,width:40,height:20},{text:'1',x:20,y:150,width:10,height:20},{text:'黄油',x:100,y:150,width:40,height:20},{text:'2026/2/22批次号12345678',x:600,y:150,width:270,height:20},{text:'2',x:20,y:250,width:10,height:20},{text:'黄油',x:100,y:250,width:40,height:20},{text:'错误填写',x:600,y:250,width:100,height:20},{text:'3',x:20,y:350,width:10,height:20},{text:'/',x:100,y:350,width:10,height:20},{text:'合计',x:20,y:450,width:40,height:20}];
  const r=parseDocument([p]);expect(r.rows).toHaveLength(2);expect(r.rows[1].batch?.value).toBe('');expect(r.rows[1].batch?.box.text).toContain('错误填写')
 })

})
