export type DocumentKind = 'delivery' | 'quarantine' | 'coa' | 'customs' | 'seals' | 'driver' | 'other'
export type CheckStatus = 'consistent' | 'conflict' | 'missing' | 'unlinked' | 'failed'
export type CoreCheckField = 'bill' | 'date' | 'batch' | 'seals'
export type DriverField = 'driverName' | 'driverPhone' | 'vehiclePlate'
export type CheckField = CoreCheckField | DriverField
export interface Region { text: string; x: number; y: number; width: number; height: number }
export interface Evidence { sourceDigest?:string; renderVersion?:string; id: string; fileId: string; page: number; x: number; y: number; width: number; height: number; pageWidth: number; pageHeight: number; imageUrl: string; pageUrl: string }
export interface Observation { field: CheckField; raw: string; value: string; evidence: Evidence }
export interface DocumentRow { id: string; batch?: Observation; date?: Observation; bill?: Observation; seals?: Observation }
export interface SupplementalField { label: string; value: string; field?: DriverField }
export interface Material { textContent?: string; supplementalFields?: SupplementalField[]; driverObservations?: Observation[]; id: string; name: string; digest: string; mimeType: string; kind: DocumentKind; status: 'processing' | 'ready' | 'failed'; error?: string; pages: number; rows: DocumentRow[]; observations: Observation[]; originalUrl: string; supersedes?: string; ignoredReason?: string }
export interface SourceValue { label: string; fileId: string; raw: string; value: string; evidence: Evidence }
export interface Check { id: string; batchId: string; field: CoreCheckField; label: string; status: CheckStatus; message: string; sources: SourceValue[]; confirmed?: { actorId: string; actorName: string; at: string; revision: number }; problem?: string }
export interface SupplementalCheck { id: string; field: DriverField; label: string; status: CheckStatus; message: string; sources: Array<{fileId:string;label:string;raw:string;value:string;evidence?:Evidence}> }
export interface Batch { id: string; number: string; date: string; rowIds: string[]; candidates: {fileId:string; rowId:string; kind:DocumentKind; batch:string; date:string}[] }
export interface Association { batchId: string; kind: 'coa' | 'quarantine' | 'customs'; fileId: string; rowId: string }
export interface Correction {fileId:string; rowId?:string; field:CoreCheckField; value:string; reason:string}
export interface Audit { id: string; action: string; actorId: string; actorName: string; at: string; revision: number; note?: string }
export interface Task { id: string; name: string; ownerId: string; revision: number; createdAt: string; updatedAt: string; completedAt?: string; status: 'processing' | 'review' | 'complete'; materials: Material[]; batches: Batch[]; checks: Check[]; driverChecks?: SupplementalCheck[]; associations: Association[]; corrections: Correction[]; audit: Audit[]; blockers: string[] }
export interface Actor { authUserId:string; username:string; displayName:string; isPlatformAdmin:boolean }
export interface PageEvidence {page:number;width:number;height:number;image:Buffer;text:string;regions:Region[]}
