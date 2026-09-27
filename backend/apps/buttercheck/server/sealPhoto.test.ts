import {beforeEach,describe,expect,it,vi} from 'vitest'
import sharp from 'sharp'
import {extractDocumentEvidence} from '@trada/document-text'
import {originalRegion,recognizeSealPhoto} from './sealPhoto.js'
import {parseDocument} from './parser.js'
import type {PageEvidence,Region} from './types.js'

const {recognize}=vi.hoisted(()=>({recognize:vi.fn()}))
vi.mock('@trada/document-text',()=>({extractDocumentEvidence:vi.fn(async()=>{const result=await recognize();return {pages:[result]}})}))
beforeEach(()=>{vi.mocked(extractDocumentEvidence).mockClear();recognize.mockReset().mockResolvedValue({text:'',regions:[]})})
async function page(count:number):Promise<PageEvidence>{
 const regions:Region[]=Array.from({length:count},(_,i)=>[{text:'SEAL',x:40+i%3*180,y:70+Math.floor(i/3)*100,width:60,height:20},{text:`03600${i}`,x:40+i%3*180,y:100+Math.floor(i/3)*100,width:100,height:20}]).flat()
 return {page:1,width:800,height:600,image:await sharp({create:{width:800,height:600,channels:3,background:'blue'}}).png().toBuffer(),text:regions.map(r=>r.text).join('\n'),regions}
}
describe('seal photos without layout or color assumptions',()=>{
 for(let count=1;count<=9;count++)it(`retains ${count} seals including side-by-side strips`,async()=>{
  const p=await page(count)
  expect(parseDocument([p],true).kind).toBe('seals')
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value.split(',')).toHaveLength(count)
 })
 it('maps clockwise rotations back to original pixels',()=>{
  const r={text:'036001',x:30,y:40,width:100,height:20}
  expect(originalRegion(r,90,800,600)).toMatchObject({x:40,y:470,width:20,height:100})
  expect(originalRegion(r,180,800,600)).toMatchObject({x:670,y:540,width:100,height:20})
  expect(originalRegion(r,270,800,600)).toMatchObject({x:740,y:30,width:20,height:100})
 })
 it('recovers an upside-down single seal and keeps evidence on the original page',async()=>{
  const p=await page(0);p.text='';p.regions=[]
  recognize.mockResolvedValueOnce({text:'',regions:[]}).mockResolvedValueOnce({text:'',regions:[]}).mockResolvedValueOnce({text:'',regions:[]}).mockResolvedValueOnce({text:'SEAL 036001',regions:[{text:'SEAL',x:30,y:10,width:60,height:20,confidence:1},{text:'036001',x:30,y:40,width:100,height:20,confidence:1}]})
  const result=await recognizeSealPhoto(p)
  expect(result?.page.image).toBe(p.image)
  expect(result?.parsed.observations[0]).toMatchObject({value:'036001',box:{x:670,y:540,width:100,height:20}})
 })
 it('preserves equal numbers on distinct physical seals',async()=>{
  const p=await page(2);p.regions[3].text=p.regions[1].text
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value).toBe('036000,036000')
 })
 it('deduplicates the same physical number across orientations',async()=>{
  const p=await page(1)
  recognize.mockResolvedValueOnce({text:'SEAL 036000',regions:[{text:'SEAL',x:480,y:10,width:60,height:20,confidence:1},{text:'036000',x:480,y:40,width:20,height:100,confidence:1}]})
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value).toBe('036000')
 })
 it('leaves inconsistent readings unresolved',async()=>{
  const p=await page(1)
  recognize.mockResolvedValueOnce({text:'SEAL 036999',regions:[{text:'SEAL',x:480,y:10,width:60,height:20,confidence:1},{text:'036999',x:480,y:40,width:20,height:100,confidence:1}]})
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value).toBe('')
 })
 it('does not truncate more than nine seals into a successful result',async()=>{
  expect((await recognizeSealPhoto(await page(10)))?.parsed.observations[0].value).toBe('')
 })
 it('does not treat an unlabelled numeric image as proof of seals',async()=>{
  const p=await page(2);p.regions=p.regions.filter(r=>r.text!=='SEAL');p.text='036000 036001'
  expect(await recognizeSealPhoto(p)).toBeUndefined()
 })
 it('excludes distant date watermarks and freight numbers',async()=>{
  const p=await page(1)
  p.regions.push({text:'20260923',x:600,y:500,width:100,height:20},{text:'123456789',x:550,y:300,width:110,height:20})
  p.text+=' 20260923 123456789'
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value).toBe('036000')
 })
 it('does not collect a second nearby watermark after the seal number',async()=>{
  const p=await page(0)
  p.text='SEAL 036001 20260923'
  p.regions=[{text:'SEAL',x:40,y:100,width:60,height:20},{text:'036001',x:110,y:100,width:60,height:20},{text:'20260923',x:190,y:100,width:80,height:20}]
  expect((await recognizeSealPhoto(p))?.parsed.observations[0].value).toBe('036001')
 })
 it('does not launch further OCR after cancellation',async()=>{
  const controller=new AbortController();controller.abort()
  await expect(recognizeSealPhoto(await page(1),controller.signal)).rejects.toThrow()
  expect(extractDocumentEvidence).not.toHaveBeenCalled()
 })
})
