import type express from 'express'
import { requireActor, type AuthenticatedRequest } from './auth.js'
import type { FeishuApprovalImporter } from './feishuIntegration.js'
import { HttpError } from './httpError.js'
import type { Repository } from './repository.js'

export function registerSealFeishuIdentityRoutes(app: express.Express, repository: Repository, importer?: FeishuApprovalImporter) {
  app.get('/api/identity-connections',(request,response)=>{
    const actor=requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能管理飞书身份')
    const profile=repository.getProfileByAuthUserId(actor.authUserId)
    const required=['page.workbench','page.drafts','case.read','case.layers.manage','case.finalize','case.download_pdf','asset.read','asset.stamp.use'] as const
    const effective=new Set(repository.getPermissionState(actor.authUserId).effectivePermissions)
    const eligible=profile?.status==='active'&&required.every(permission=>effective.has(permission))
    response.set('Cache-Control','no-store').json({
      enabled:importer?.sharedIdentityEnabled()??false,
      connections:(importer?.personalIdentityConnections()??[]).map(connection=>({
        ...connection,selfBindAllowed:connection.enabled&&eligible,
        ...(!connection.enabled?{reason:'unavailable'}:!eligible?{reason:'missing_permissions'}:{}),
      })),
    })
  })

  app.get('/api/identity-connections/:connectionId/authorize',(request,response)=>{
    const actor=requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能绑定飞书身份')
    if (!importer) throw new HttpError(503,'飞书连接未配置')
    const connectionId=request.params.connectionId
    if (typeof connectionId!=='string' || !connectionId) throw new HttpError(400,'飞书连接 ID 无效')
    const expectedTenant=request.query.tenantKey
    if (expectedTenant!==undefined) {
      const current=importer.personalIdentityConnections().find(connection=>connection.connectionId===connectionId)
      if (typeof expectedTenant!=='string' || !expectedTenant.trim() || expectedTenant!==current?.tenantKey)
        throw new HttpError(409,'飞书连接所属组织已变化，请刷新后重试')
    }
    response.redirect(importer.authorizeUrl(connectionId,actor,request.query.popup==='1'))
  })
}
