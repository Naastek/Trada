import {beforeEach,describe,expect,it,vi} from 'vitest'
import sharp from 'sharp'
import {extractDocumentEvidence,recognizeDocumentRegion} from '@trada/document-text'
import {extractMaterial} from './extraction.js'
import {EvidenceStore} from './evidenceStore.js'
vi.mock('@trada/document-text',()=>({extractDocumentEvidence:vi.fn(),recognizeDocumentRegion:vi.fn()}))
async function raster(width:number,height:number){return sharp(Buffer.from(`<svg width="${width}" height="${height}"><defs><pattern id="p" width="20" height="20" patternUnits="userSpaceOnUse"><rect width="10" height="10" fill="black"/></pattern></defs><rect width="100%" height="100%" fill="white"/><rect width="100%" height="100%" fill="url(#p)"/></svg>`)).png().toBuffer()}
beforeEach(()=>{vi.resetAllMocks();vi.mocked(recognizeDocumentRegion).mockResolvedValue({text:'',regions:[]});vi.mocked(extractDocumentEvidence).mockResolvedValue({pages:[],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false})})
describe('bounded original-pixel template extraction',()=>{
 it('recovers a wrapped quarantine cell from pixels and bill from content regardless of filename',async()=>{
  const image=await raster(2585,3654);vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:2585,height:3654,image,text:'入境货物检验检疫证明',regions:[{text:'生产日期(批号)',x:1440,y:1960,width:310,height:40,confidence:.9},{text:'987654321',x:580,y:1440,width:190,height:30,confidence:.9}]}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false});vi.mocked(recognizeDocumentRegion).mockResolvedValue({text:'2026022212345\n678',regions:[{text:'2026022212345',x:1445,y:2020,width:300,height:35,confidence:.9},{text:'678',x:1445,y:2070,width:80,height:35,confidence:.9}]});
  const store=new EvidenceStore();store.activateTask('t');const m=await extractMaterial({id:'f',name:'wrong-batch-00000000.jpg',mimeType:'application/pdf',data:Buffer.from('fake fixture PDF'),taskId:'t',store});
  expect(m.kind).toBe('quarantine');expect(m.rows[0].batch?.value).toBe('12345678');expect(m.rows[0].date?.value).toBe('2026-02-22');expect(m.observations[0].value).toBe('987654321');expect(store.has('t','f','evidence-e1.png')).toBe(true);store.clear()
 })
 it('keeps missing fields and real screenshot regions when fixed-cell OCR is incomplete',async()=>{
  const image=await raster(2585,3654);vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:2585,height:3654,image,text:'入境货物检验检疫证明',regions:[{text:'生产日期(批号)',x:1440,y:1960,width:310,height:40,confidence:.9}]}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false});vi.mocked(recognizeDocumentRegion).mockResolvedValue({text:'2026022212345',regions:[]});const store=new EvidenceStore();store.activateTask('t');const m=await extractMaterial({id:'f',name:'987654321.pdf',mimeType:'application/pdf',data:Buffer.from('fixture'),taskId:'t',store});expect(m.rows[0].batch?.value).toBe('');expect(m.observations[0].value).toBe('');expect(m.rows[0].batch?.evidence.page).toBe(1);store.clear()
 })
 it('does not apply the fixed quarantine layout without the production-column anchor',async()=>{
  const image=await raster(2585,3654);vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:2585,height:3654,image,text:'入境货物检验检疫证明',regions:[]}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false});const store=new EvidenceStore();store.activateTask('t');const m=await extractMaterial({id:'f',name:'20260222.pdf',mimeType:'application/pdf',data:Buffer.from('fixture'),taskId:'t',store});expect(m.rows).toHaveLength(0);expect(recognizeDocumentRegion).not.toHaveBeenCalled();store.clear()
 })
 it('does not classify an unanchored numeric image as seals',async()=>{
  const image=await raster(568,288);vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:568,height:288,image,text:'000001\n000002',regions:[{text:'000001',x:180,y:25,width:90,height:20,confidence:1},{text:'000002',x:180,y:83,width:90,height:20,confidence:1}]}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false});const store=new EvidenceStore();store.activateTask('t');const m=await extractMaterial({id:'f',name:'铅封.jpg',mimeType:'image/jpeg',data:Buffer.from('fixture'),taskId:'t',store});expect(m.kind).toBe('other');expect(extractDocumentEvidence).toHaveBeenCalledTimes(5);store.clear()
 })
 it('extracts a single seal without a fixed template and preserves the original evidence',async()=>{
  const image=await raster(800,600)
  vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:800,height:600,image,text:'SEAL 036001',regions:[{text:'SEAL',x:200,y:150,width:80,height:20,confidence:1},{text:'036001',x:200,y:180,width:120,height:20,confidence:1}]}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false})
  const store=new EvidenceStore();store.activateTask('t')
  const m=await extractMaterial({id:'f',name:'unrelated.jpg',mimeType:'image/jpeg',data:Buffer.from('fixture'),taskId:'t',store})
  expect(m.kind).toBe('seals');expect(m.observations[0].value).toBe('036001')
  expect(m.observations[0].evidence).toMatchObject({x:180,y:166,pageWidth:800,pageHeight:600})
  expect(store.has('t','f','evidence-e1.png')).toBe(true);store.clear()
 })
 it('keeps pasted driver text and repeated fields without creating screenshot evidence',async()=>{
  const store=new EvidenceStore();store.activateTask('t')
  const text='司机：张三\n司机姓名：李四\n司机电话：13800138000\n车牌号：沪A12345\n备注：原文继续展示'
  const m=await extractMaterial({id:'text',name:'司机信息.txt',mimeType:'text/plain',data:Buffer.from(text),taskId:'t',store})
  expect(m.kind).toBe('driver')
  expect(m.textContent).toBe(text)
  expect(m.supplementalFields?.filter(field=>field.field==='driverName').map(field=>field.value)).toEqual(['张三','李四'])
  expect(m.driverObservations).toEqual([])
  expect(store.has('t','text','evidence-e1.png')).toBe(false)
  expect(store.has('t','text','page-1.png')).toBe(false)
  store.clear()
 })
 it('rejects pasted text over the extraction character limit',async()=>{
  const store=new EvidenceStore();store.activateTask('t')
  await expect(extractMaterial({id:'text',name:'司机信息.txt',mimeType:'text/plain',data:Buffer.from('字'.repeat(80_001)),taskId:'t',store})).rejects.toThrow('文字信息过长，请控制在 80000 字以内')
  store.clear()
 })
 it('crops real delivery-page evidence for driver name, explicit driver phone and plate',async()=>{
  const image=await raster(800,600)
  const regions=[
   {text:'送货单',x:40,y:30,width:100,height:28,confidence:1},
   {text:'收货电话：13900000000',x:40,y:90,width:250,height:24,confidence:1},
   {text:'司机信息',x:40,y:130,width:100,height:24,confidence:1},
   {text:'司机姓名：张三',x:40,y:180,width:180,height:24,confidence:1},
   {text:'司机电话：13800138000',x:40,y:230,width:250,height:24,confidence:1},
   {text:'车号：沪A-12345',x:40,y:280,width:180,height:24,confidence:1}
  ]
  vi.mocked(extractDocumentEvidence).mockResolvedValueOnce({pages:[{page:1,width:800,height:600,image,text:regions.map(region=>region.text).join('\n'),regions}],method:'ocr',pagesTotal:1,pagesProcessed:1,truncated:false})
  const store=new EvidenceStore();store.activateTask('t')
  const m=await extractMaterial({id:'pdf',name:'物流资料.pdf',mimeType:'application/pdf',data:Buffer.from('fixture'),taskId:'t',store})
  expect(m.kind).toBe('delivery')
  expect(m.driverObservations?.map(item=>[item.field,item.value])).toEqual([['driverName','张三'],['driverPhone','13800138000'],['vehiclePlate','沪A12345']])
  expect(m.driverObservations?.some(item=>item.raw.includes('13900000000'))).toBe(false)
  expect(m.driverObservations?.every(item=>item.evidence.sourceDigest===m.digest&&item.evidence.page===1)).toBe(true)
  expect(store.has('t','pdf','page-1.png')).toBe(true)
  expect(store.has('t','pdf','evidence-e1.png')).toBe(true)
  expect(store.has('t','pdf','evidence-e2.png')).toBe(true)
  expect(store.has('t','pdf','evidence-e3.png')).toBe(true)
  store.clear()
 })
})
