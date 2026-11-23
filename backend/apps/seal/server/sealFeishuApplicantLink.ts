import type { DatabaseSync } from 'node:sqlite'
import type { FeishuIdentityLink } from '../shared/types.js'
import type { SealCredentialDao } from './sealFeishuCredentialDao.js'
import type { LegacyApplicantProof } from './feishuStoreContracts.js'
import { HttpError } from './httpError.js'

type LinkRow={id:string;connection_id:string;feishu_user_id:string;feishu_user_name:string;
  auth_user_id:string;created_at:string;updated_at:string}
type LookupDeps={
  db:DatabaseSync
  credentialDao:SealCredentialDao
  projectionState():{ready:boolean;validated:boolean}
  connection(id:string):{tenantKey:string;appId:string}|null
  mapLink(row:LinkRow):FeishuIdentityLink
}

export function mapSealFeishuLink(row:LinkRow):FeishuIdentityLink {
  return {id:row.id,connectionId:row.connection_id,feishuUserId:row.feishu_user_id,
    feishuUserName:row.feishu_user_name,authUserId:row.auth_user_id,
    createdAt:row.created_at,updatedAt:row.updated_at}
}

export function createSealFeishuApplicantLookup(deps:LookupDeps) {
  const {db,credentialDao,mapLink}=deps
  const rowFor=(connectionId:string,feishuUserId:string)=>db.prepare(
    'select * from seal_feishu_identity_links where connection_id=? and feishu_user_id=?',
  ).get(connectionId.trim(),feishuUserId.trim()) as LinkRow|undefined
  function sharedLinkAllowed(row:LinkRow, requireValidated = true) {
    const state=deps.projectionState()
    if (!state.ready) return true
    const shared=db.prepare('select * from seal_shared_identity_projection where connection_id=? and auth_user_id=?')
      .get(row.connection_id,row.auth_user_id) as {status:string;user_id:string;tenant_key:string;app_id:string}|undefined
    if (!shared) return true
    if (requireValidated && !state.validated) return false
    const c=deps.connection(row.connection_id)
    const active=credentialDao.canonicalActive(row.connection_id)
    return shared.status==='active' && shared.user_id===row.feishu_user_id &&
      (!c || ((active?.tenantKey??c.tenantKey)===shared.tenant_key && (active?.appId??c.appId)===shared.app_id))
  }
  function findLink(connectionId:string,feishuUserId:string) {
    const row=rowFor(connectionId,feishuUserId)
    return row && sharedLinkAllowed(row)?mapLink(row):null
  }
  function noticeRecipient(connectionId:string,userId:string,authUserId:string) {
    const link=findLink(connectionId,userId)
    if (!link || link.authUserId!==authUserId) return false
    const active=credentialDao.canonicalActive(connectionId)
    if (!active) return true
    const state=deps.projectionState()
    if (!state.ready || !state.validated) return false
    const shared=db.prepare('select status,user_id,tenant_key,app_id from seal_shared_identity_projection where connection_id=? and auth_user_id=?')
      .get(connectionId,authUserId) as {status:string;user_id:string;tenant_key:string;app_id:string}|undefined
    return shared?.status==='active' && shared.user_id===userId && shared.tenant_key===active.tenantKey && shared.app_id===active.appId
  }
  function legacyOfflineNotice(failureId:string,authUserId:string) {
    const event=db.prepare(`select e.connection_id,e.approval_code,e.instance_code,e.applicant_feishu_user_id
      from seal_feishu_events e left join seal_feishu_approval_batches b on b.connection_id=e.connection_id and b.instance_code=e.instance_code
      where coalesce(b.id,e.id)=? and e.status='complete' and e.outcome_code='offline_only'`).get(failureId) as
      {connection_id:string;approval_code:string;instance_code:string;applicant_feishu_user_id:string}|undefined
    if (!event || findLink(event.connection_id,event.applicant_feishu_user_id)?.authUserId!==authUserId) return null
    const active=credentialDao.canonicalActive(event.connection_id),legacy=credentialDao.legacyWebhook(event.connection_id)
    if (!active || !legacy) return null
    const owner=credentialDao.owner({connectionId:event.connection_id,tenantKey:active.tenantKey,approvalCode:event.approval_code,instanceCode:event.instance_code})
    if (!owner || owner.ownerAppId!==legacy.appId) return null
    return {tenantKey:active.tenantKey,userId:event.applicant_feishu_user_id,authUserId}
  }
  function findApplicantLink(connectionId:string,approvalCode:string,instanceCode:string,feishuUserId:string,proof?:LegacyApplicantProof) {
    const row=rowFor(connectionId,feishuUserId)
    if (!row) return null
    const active=credentialDao.canonicalActive(connectionId)
    if (!active) return sharedLinkAllowed(row)?mapLink(row):null
    const owner=credentialDao.owner({connectionId,tenantKey:active.tenantKey,approvalCode,instanceCode})
    if (!owner) return null
    const legacy=proof?credentialDao.legacyWebhook(connectionId):null
    const verifiedLegacy=Boolean(proof && legacy && proof.connectionId===connectionId && proof.instanceCode===instanceCode &&
      proof.tenantKey===active.tenantKey && proof.tenantKey===legacy.tenantKey && proof.credentialVersionId===legacy.versionId &&
      proof.userId===feishuUserId && proof.authUserId===row.auth_user_id && proof.linkId===row.id && proof.linkUpdatedAt===row.updated_at && sharedLinkAllowed(row, false))
    if (owner.ownerAppId!==active.appId) {
      if (owner.evidenceKind==='native-verified-legacy-event' || owner.evidenceKind==='native-created-before-cutover') return verifiedLegacy?mapLink(row):null
      return sharedLinkAllowed(row)?mapLink(row):null
    }
    const state=deps.projectionState()
    if (!state.ready || !state.validated) return verifiedLegacy?mapLink(row):null
    const shared=db.prepare('select * from seal_shared_identity_projection where connection_id=? and auth_user_id=?')
      .get(connectionId,row.auth_user_id) as {status:string;user_id:string;tenant_key:string;app_id:string}|undefined
    if (shared?.status==='active' && shared.user_id===feishuUserId && shared.tenant_key===active.tenantKey && shared.app_id===active.appId) return mapLink(row)
    return verifiedLegacy?mapLink(row):null
  }
  function legacyApplicantCandidate(connectionId:string,instanceCode:string,userId:string):LegacyApplicantProof|null {
    const legacy=credentialDao.legacyWebhook(connectionId)
    const row=rowFor(connectionId,userId)
    // PassAuth verifies this candidate live. A restart may leave a matching
    // projection unvalidated in memory, but blocked or conflicting rows still fail.
    if (!legacy || !row || !sharedLinkAllowed(row, false)) return null
    return {connectionId,instanceCode,tenantKey:legacy.tenantKey,userId,authUserId:row.auth_user_id,
      linkId:row.id,linkUpdatedAt:row.updated_at,credentialVersionId:legacy.versionId}
  }
  function applicantLinkFailure(connectionId:string, userId:string) {
    if (!userId.trim()) return '无法识别飞书审批申请人'
    return rowFor(connectionId,userId)
      ? '飞书申请人已有 Trada 绑定，但未通过本次审批的身份核验'
      : '飞书申请人尚未绑定 Trada 用户'
  }
  const hasVerifiedApplicant=(connectionId:string,approvalCode:string,instanceCode:string,userId:string) =>
    Boolean(findApplicantLink(connectionId,approvalCode,instanceCode,userId))
  function rememberApplicant(connectionId:string,instanceCode:string,applicantFeishuUserId:string) {
    const event=db.prepare('select applicant_feishu_user_id from seal_feishu_events where connection_id=? and instance_code=?').get(connectionId,instanceCode) as {applicant_feishu_user_id:string}|undefined
    if (event?.applicant_feishu_user_id && event.applicant_feishu_user_id!==applicantFeishuUserId)
      throw new HttpError(409, '飞书审批申请人已变更，无法重新导入')
    db.prepare("update seal_feishu_events set applicant_feishu_user_id = ? where connection_id = ? and instance_code = ? and applicant_feishu_user_id = ''")
      .run(applicantFeishuUserId,connectionId,instanceCode)
  }
  return {findLink,applicantLinkFailure,noticeRecipient,legacyOfflineNotice,findApplicantLink,sharedLinkAllowed,legacyApplicantCandidate,hasVerifiedApplicant,rememberApplicant}
}
