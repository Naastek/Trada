import {it,expect} from 'vitest'
import {EvidenceStore} from './evidenceStore.js'
it('keeps only session memory and revokes late extraction writes after clearing',()=>{const store=new EvidenceStore(20);store.activateTask('a');const bytes=Buffer.from('original');store.put('a','f','original',bytes);bytes.fill(0);expect(store.get('a','f','original')?.toString()).toBe('original');store.deleteTask('a');expect(store.byteLength).toBe(0);expect(store.get('a','f','original')).toBeUndefined();expect(()=>store.put('a','f','late',Buffer.from('x'))).toThrow('已经清除')})
it('bounds aggregate memory including derived images',()=>{const store=new EvidenceStore(10);store.activateTask('a');store.put('a','f','original',Buffer.alloc(8));expect(()=>store.put('a','f','crop',Buffer.alloc(3))).toThrow('已满');expect(store.byteLength).toBe(8);store.clear();expect(store.byteLength).toBe(0)})
it('admits concurrent upload buffers against one global budget and releases failed requests',()=>{
 const store=new EvidenceStore(10)
 const first=store.createUploadReservation(),second=store.createUploadReservation()
 expect(store.reserveUpload(first,6)).toBe(true)
 expect(store.reserveUpload(second,5)).toBe(false)
 expect(store.reservedUploadByteLength).toBe(6)
 store.closeUpload(first)
 expect(store.reservedUploadByteLength).toBe(0)
 expect(store.reserveUpload(second,10)).toBe(true)
 store.closeUpload(second)
 store.releaseUpload(first,6)
 expect(store.reservedUploadByteLength).toBe(0)
})
