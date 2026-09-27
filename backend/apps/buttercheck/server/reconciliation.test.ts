import {describe,it,expect} from 'vitest'
import {reconcileTask} from './reconciliation.js'
import type {CheckField,Material,Observation,Task} from './types.js'
function obs(fileId:string,field:CheckField,value:string):Observation{return {field,raw:value,value,evidence:{id:field,fileId,page:1,x:0,y:0,width:20,height:20,pageWidth:100,pageHeight:100,imageUrl:'/image',pageUrl:'/page'}}}
function fixture():Task{
 const materials:Material[]=(['delivery','quarantine','coa','customs','seals'] as const).map((kind,i)=>({id:String(i),name:'arbitrary',digest:String(i),mimeType:'application/pdf',kind,status:'ready',pages:1,originalUrl:'/original',observations:[],rows:[]}))
 for(const m of materials.slice(0,3))m.rows=[{id:'row1',batch:obs(m.id,'batch','12345678'),date:obs(m.id,'date','2026-02-22')}]
 materials[0].rows[0].seals=obs('0','seals','036001,036002,036003,036004')
 for(const i of [1,3])materials[i].observations=[obs(String(i),'bill','721000001')]
 materials[4].observations=[obs('4','seals','036004,036003,036002,036001')]
 return {id:'task',name:'Test',ownerId:'owner',revision:1,createdAt:'',updatedAt:'',status:'review',materials,batches:[],checks:[],associations:[],corrections:[],audit:[],blockers:[]}
}
describe('evidence chain reconciliation',()=>{
 it('compares every source and provides all four results including consistent ones',()=>{const r=reconcileTask(fixture());expect(r.checks.map(c=>c.status)).toEqual(['consistent','consistent','consistent','consistent']);expect(r.checks[1].sources).toHaveLength(3);expect(r.blockers).toEqual([])})
 it('does not match COA by same production date when batch was mistyped',()=>{const f=fixture();f.materials[2].rows[0].batch!.value='12345679';const r=reconcileTask(f);expect(r.checks[2].status).toBe('unlinked');expect(r.batches[0].candidates).toHaveLength(3);expect(r.blockers.length).toBeGreaterThan(0)})
 it('manual association reveals conflict instead of overriding mismatched batch',()=>{const f=fixture();f.materials[2].rows[0].batch!.value='12345679';f.associations=[{batchId:'0:row1',kind:'coa',fileId:'2',rowId:'row1'}];expect(reconcileTask(f).checks[2].status).toBe('conflict')})
 it('does not silently choose among duplicate matching COAs',()=>{const f=fixture();f.materials.push({...structuredClone(f.materials[2]),id:'duplicate'});expect(reconcileTask(f).checks[2].status).toBe('unlinked')})
 it('detects wrong, missing and duplicated seals while ignoring order',()=>{for(const value of ['036001,036002,036003','036001,036002,036003,036005','036001,036002,036003,036004,036004']){const f=fixture();f.materials[4].observations[0].value=value;expect(reconcileTask(f).checks[3].status).toBe('conflict')}})
 it('does not hide an unresolved photo behind another complete photo',()=>{const f=fixture();f.materials.push({...structuredClone(f.materials[4]),id:'uncertain',observations:[obs('uncertain','seals','')]});expect(reconcileTask(f).checks[3].status).toBe('conflict')})
 it('does not hide extra materials or unmatched batch rows',()=>{const f=fixture();const extra=obs('1','batch','99999999');extra.evidence.id='extra-batch';f.materials[1].rows.push({id:'row2',batch:extra});f.materials.push({...f.materials[4],id:'unknown',kind:'other'});const r=reconcileTask(f);expect(r.blockers.some(b=>b.includes('尚未匹配'))).toBe(true);expect(r.blockers.some(b=>b.includes('未核对批次'))).toBe(true)})
 it('retains driver text as delivery context without calling it an unmatched batch document',()=>{const f=fixture();f.materials.push({...f.materials[4],id:'driver',kind:'driver',observations:[],textContent:'司机：测试司机',supplementalFields:[{label:'司机',value:'测试司机'}]});const result=reconcileTask(f);expect(result.blockers).toEqual([]);expect(result.driverChecks).toHaveLength(3);expect(result.driverChecks?.every(c=>c.status==='missing')).toBe(true)})
 it('does not reuse a human confirmation after evidence revision',()=>{const f=reconcileTask(fixture());f.checks[0].confirmed={actorId:'a',actorName:'a',revision:1,at:''};f.revision=2;expect(reconcileTask(f).checks[0].confirmed).toBeUndefined()})
 it('replacing a source removes old source from current comparisons only',()=>{const f=fixture();const replacement={...structuredClone(f.materials[2]),id:'replacement',supersedes:'2'};replacement.rows[0].date!.value='2026-02-23';f.materials.push(replacement);const r=reconcileTask(f);expect(r.checks[1].status).toBe('conflict');expect(r.materials).toHaveLength(6)})
 it('retains repeated seal-photo sources and explicitly calls them out',()=>{const f=fixture();f.materials.push({...structuredClone(f.materials[4]),id:'photo2'});const c=reconcileTask(f).checks[3];expect(c.status).toBe('consistent');expect(c.sources).toHaveLength(3);expect(c.message).toContain('多张照片重复')})

})
