import { createHash } from 'node:crypto'
import type { FeishuApiClient, FeishuApprovalInstance, FeishuConnectionConfig } from './feishuIntegrationTypes.js'
import type { FeishuStore, LegacyApplicantProof, QueuedFeishuEvent } from './feishuStoreContracts.js'
import { HttpError } from './httpError.js'

const textValue = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export async function verifyOwnedNativeEvidence(input:{store:FeishuStore;api:FeishuApiClient;connection:FeishuConnectionConfig;active:FeishuConnectionConfig;instanceCode:string;instance:FeishuApprovalInstance;validateCurrentSource:()=>void}) {
  const {store,api,connection,active,instanceCode,instance,validateCurrentSource}=input
  const owner=active.tenantKey?store.instanceOwner({connectionId:connection.id,tenantKey:active.tenantKey,approvalCode:connection.approvalCode,instanceCode}):null
  if (!owner || !['native-created-before-cutover','native-verified-legacy-event'].includes(owner.evidenceKind)) return
  const userId=textValue(instance.user_id)
  const conflict=()=>new HttpError(409, '飞书应用之间的审批来源证据冲突')
  if (textValue(instance.instance_code)!==instanceCode || !userId) throw conflict()
  const timestamp=Number(instance.start_time)
  const hash=createHash('sha256').update(userId).digest('hex')
  if (owner.evidenceRef.endsWith(`:${timestamp}:${hash}`)) return
  const oldEvidence=owner.evidenceRef.match(/^([^:]+):(\d+)$/)
  if (!oldEvidence || Number(oldEvidence[2])!==timestamp || ![connection.appId,active.appId].includes(oldEvidence[1]!)) throw conflict()
  if (oldEvidence[1]===connection.appId) return
  const original=await api.getApprovalInstance(active,instanceCode)
  validateCurrentSource()
  if (textValue(original.instance_code)!==instanceCode || original.approval_code!==connection.approvalCode ||
      textValue(original.status).toUpperCase()!=='APPROVED' || textValue(original.user_id)!==userId || Number(original.start_time)!==timestamp) throw conflict()
}

export async function verifyCutoverRecoveryApplicant(input: {
  recovery:QueuedFeishuEvent|null
  api:FeishuApiClient
  legacyConnection:(connectionId:string)=>FeishuConnectionConfig
}): Promise<string|undefined> {
  if (!input.recovery) return undefined
  const recovery=input.recovery
  const connection=input.legacyConnection(recovery.connectionId)
  if (connection.approvalCode!==recovery.approvalCode) throw new HttpError(409, '飞书审批定义已变更，无法恢复原审批')
  const snapshot=JSON.stringify(connection)
  const instance=await input.api.getApprovalInstance(connection,recovery.instanceCode)
  if (JSON.stringify(input.legacyConnection(recovery.connectionId))!==snapshot) throw new HttpError(409, '飞书连接已变更，请重新导入')
  if (textValue(instance.instance_code)!==recovery.instanceCode || instance.approval_code!==recovery.approvalCode ||
      textValue(instance.status).toUpperCase()!=='APPROVED' || !textValue(instance.user_id))
    throw new HttpError(409, '无法验证原审批状态或申请人，请检查飞书审批')
  return textValue(instance.user_id)
}

export async function prepareLegacyApplicantEvidence(input: {
  connection: FeishuConnectionConfig
  active: FeishuConnectionConfig
  instance: FeishuApprovalInstance
  instanceCode: string
  store: FeishuStore
  api: FeishuApiClient
  legacyConnection: () => FeishuConnectionConfig
  validateCurrentSource: () => void
  verifyLegacyRecipient?: (value: {tenantKey:string;userId:string;authUserId:string}) => Promise<boolean>
}): Promise<{legacyApplicantProof?:LegacyApplicantProof;validateLegacyRecipient?:()=>Promise<void>}> {
  const {connection,active,instance,instanceCode,store,api,validateCurrentSource,verifyLegacyRecipient}=input
  const userId=textValue(instance.user_id)
  const owner=active.tenantKey ? store.instanceOwner({connectionId:connection.id,tenantKey:active.tenantKey,approvalCode:connection.approvalCode,instanceCode}) : null
  if (!userId || !verifyLegacyRecipient || !owner ||
      (owner.ownerAppId!==active.appId && !['native-verified-legacy-event','native-created-before-cutover'].includes(owner.evidenceKind)) ||
      store.hasVerifiedApplicant(connection.id,connection.approvalCode,instanceCode,userId)) return {}
  const candidate=store.legacyApplicantCandidate(connection.id,instanceCode,userId)
  if (!candidate) return {}
  const legacy=input.legacyConnection()
  const original=connection.appId===legacy.appId ? instance : await api.getApprovalInstance(legacy,instanceCode)
  validateCurrentSource()
  if (textValue(instance.instance_code)!==instanceCode || textValue(original.instance_code)!==instanceCode ||
      original.approval_code!==connection.approvalCode || textValue(original.status).toUpperCase()!=='APPROVED' ||
      textValue(original.user_id)!==userId || String(original.start_time)!==String(instance.start_time))
    throw new HttpError(409, '无法核实原飞书应用中的审批与申请人')
  const validateLegacyRecipient=async()=>{
    if (!await verifyLegacyRecipient({tenantKey:candidate.tenantKey,userId:candidate.userId,authUserId:candidate.authUserId}))
      throw new HttpError(409, '飞书申请人的账号状态或绑定有冲突')
    validateCurrentSource()
  }
  await validateLegacyRecipient()
  return {legacyApplicantProof:candidate,validateLegacyRecipient}
}
