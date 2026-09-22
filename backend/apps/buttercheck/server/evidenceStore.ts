export interface UploadReservation { byteLength: number; closed: boolean }

/** Session-owned memory only. No attachment or derived image is written to disk. */
export class EvidenceStore {
 private readonly tasks=new Map<string,Map<string,Buffer>>()
 private bytes=0
 private uploadBytes=0
 constructor(private readonly maxBytes=256*1024*1024){}
 createUploadReservation():UploadReservation{return {byteLength:0,closed:false}}
 reserveUpload(reservation:UploadReservation,size:number):boolean {if(reservation.closed||size<0||this.bytes+this.uploadBytes+size>this.maxBytes)return false;reservation.byteLength+=size;this.uploadBytes+=size;return true}
 releaseUpload(reservation:UploadReservation,size=reservation.byteLength):void {const released=Math.min(reservation.byteLength,Math.max(0,size));reservation.byteLength-=released;this.uploadBytes-=released}
 closeUpload(reservation:UploadReservation):void {this.releaseUpload(reservation);reservation.closed=true}
 activateTask(taskId:string):void {if(!this.tasks.has(taskId))this.tasks.set(taskId,new Map())}
 put(taskId:string,fileId:string,key:string,data:Buffer):void {
  const task=this.tasks.get(taskId);if(!task)throw new Error('核对任务已经清除')
  const name=`${fileId}/${key}`,old=task.get(name)?.length??0
  if(this.bytes+this.uploadBytes-old+data.length>this.maxBytes)throw new Error('临时处理空间已满，请清除不再需要的任务')
  // Store privately owned bytes. Caller cannot later alter the source behind a screenshot.
  const copy=Buffer.from(data);task.set(name,copy);this.bytes+=copy.length-old
 }
 get(taskId:string,fileId:string,key:string):Buffer|undefined {return this.tasks.get(taskId)?.get(`${fileId}/${key}`)}
 has(taskId:string,fileId:string,key:string):boolean {return this.tasks.get(taskId)?.has(`${fileId}/${key}`)??false}
 isActive(taskId:string):boolean{return this.tasks.has(taskId)}
 deleteFile(taskId:string,fileId:string):void {const task=this.tasks.get(taskId);if(!task)return;for(const [key,data] of task){if(key.startsWith(`${fileId}/`)){this.bytes-=data.length;data.fill(0);task.delete(key)}}}
 deleteTask(taskId:string):void {const task=this.tasks.get(taskId);if(!task)return;for(const data of task.values()){this.bytes-=data.length;data.fill(0)}this.tasks.delete(taskId)}
 clear():void {for(const id of this.tasks.keys())this.deleteTask(id)}
 get byteLength():number{return this.bytes}
 get reservedUploadByteLength():number{return this.uploadBytes}
}
