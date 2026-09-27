import {afterAll,expect,it} from 'vitest'
import sharp from 'sharp'
import {terminateChineseOcrWorker} from '@trada/document-text'
import {extractMaterial} from './extraction.js'
import {EvidenceStore} from './evidenceStore.js'

afterAll(async()=>{await terminateChineseOcrWorker()})

// Real OCR integration: no document-text mocks; all pixels and numbers are synthetic.
for(const [name,count,color,rotation] of [
 ['yellow upside-down',1,'#ffd447',180],
 ['blue sideways',3,'#88c8ef',90],
 ['white grid',9,'#eeeeee',0],
] as const){
 it(`reads ${name} and crops unchanged original pixels`,async()=>{
  const expected=Array.from({length:count},(_,i)=>String(36001+i).padStart(6,'0'))
  const strips=expected.map((number,i)=>`<g transform="translate(${30+i%3*420},${30+Math.floor(i/3)*170})"><rect width="390" height="130" rx="8" fill="${color}"/><text x="20" y="48" font-family="Arial" font-size="28" fill="black">ROKIN SEAL</text><text x="20" y="100" font-family="Arial" font-size="42" fill="black">${number}</text></g>`).join('')
  const data=await sharp(Buffer.from(`<svg width="${Math.min(count,3)*420+60}" height="${Math.ceil(count/3)*170+60}">${strips}</svg>`)).flatten({background:'white'}).rotate(rotation).jpeg({quality:95}).toBuffer()
  const store=new EvidenceStore();store.activateTask('synthetic')
  try{
   const result=await extractMaterial({id:'photo',name:'photo.jpg',mimeType:'image/jpeg',data,taskId:'synthetic',store})
   expect(result.kind).toBe('seals')
   expect(result.observations[0].value.split(',').sort()).toEqual(expected)
   const e=result.observations[0].evidence
   const page=store.get('synthetic','photo','page-1.png')!
   const crop=store.get('synthetic','photo',`evidence-${e.id}.png`)!
   const pixels=await sharp(page).extract({left:e.x,top:e.y,width:e.width,height:e.height}).raw().toBuffer()
   expect(await sharp(crop).raw().toBuffer()).toEqual(pixels)
  }finally{store.clear()}
 },30_000)
}
