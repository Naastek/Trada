import sharp from 'sharp'
import {extractDocumentEvidence} from '@trada/document-text'
import {parseDocument,sealNumberRegions,union,type ParsedDocument} from './parser.js'
import type {PageEvidence,Region} from './types.js'

type Rotation=0|90|180|270

// Coordinates always refer to the unmodified evidence page, including upside-down photos.
export function originalRegion(region:Region,rotation:Rotation,width:number,height:number):Region {
 const {x,y,width:w,height:h}=region
 if(rotation===90)return {...region,x:y,y:height-x-w,width:h,height:w}
 if(rotation===180)return {...region,x:width-x-w,y:height-y-h}
 if(rotation===270)return {...region,x:width-y-h,y:x,width:h,height:w}
 return region
}

function overlaps(a:Region,b:Region):boolean {
 const area=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y))
 return area/Math.min(a.width*a.height,b.width*b.height)>.5
}

export async function recognizeSealPhoto(page:PageEvidence|undefined,parentSignal?:AbortSignal):Promise<{page:PageEvidence;parsed:ParsedDocument}|undefined> {
 if(!page)return undefined
 const deadline=AbortSignal.timeout(90_000)
 const signal=parentSignal?AbortSignal.any([parentSignal,deadline]):deadline
 const candidates:Region[]=[]
 let ambiguous=false
 for(const rotation of [0,90,180,270] as const){
  signal?.throwIfAborted()
  let view=page
  if(rotation){
   const rotated=await sharp(page.image).rotate(rotation).png().toBuffer({resolveWithObject:true})
   signal?.throwIfAborted()
   const recognized=await extractDocumentEvidence({data:rotated.data,mimeType:'image/png',maxPages:1,maxCharacters:80000,signal})
   const evidence=recognized.pages[0]
   if(!evidence)continue
   view={...page,width:rotated.info.width,height:rotated.info.height,image:rotated.data,text:evidence.text,regions:evidence.regions}
  }
  if(parseDocument([view],true).kind!=='seals'){
   // Contrast fallback is based on luminance, never on the strip's hue.
   const contrasted=await sharp(view.image).grayscale().normalize({lower:0,upper:100}).threshold(128).png().toBuffer()
   signal?.throwIfAborted()
   const result=await extractDocumentEvidence({data:contrasted,mimeType:'image/png',maxPages:1,maxCharacters:80000,signal})
   const recognized=result.pages[0]
   if(recognized)view={...view,text:recognized.text,regions:recognized.regions}
  }
  // Numeric photos alone are not proof of seals; never consult filenames or delivery values.
  if(parseDocument([view],true).kind!=='seals')continue
  for(const region of sealNumberRegions(view)){
   const mapped=originalRegion(region,rotation,page.width,page.height)
   const same=candidates.find(candidate=>overlaps(candidate,mapped))
   if(same){if(same.text!==mapped.text)ambiguous=true}
   else candidates.push(mapped)
  }
 }
 signal?.throwIfAborted()
 if(!candidates.length)return undefined
 candidates.sort((a,b)=>a.y-b.y||a.x-b.x)
 // Disagreement or an out-of-scope count remains unresolved, never truncated into a match.
 const raw=candidates.map(region=>region.text).join(' ')
 const observation={field:'seals' as const,raw,value:ambiguous||candidates.length>9?'':candidates.map(region=>region.text).join(','),page:page.page,box:union(candidates),sourceRegions:candidates}
 return {page:{...page,regions:[...page.regions,...candidates]},parsed:{kind:'seals',rows:[],observations:[observation],driverObservations:[]}}
}
