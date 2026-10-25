import type express from 'express'
import { HttpError } from './httpError.js'
import type { FeishuApprovalImporter } from './feishuIntegration.js'
import type { CanonicalSealPromotionInput, VerifiedSealEvent } from './feishuStoreContracts.js'

type Dependencies = {
  importer?: FeishuApprovalImporter
  requireInternalToken(request: express.Request): void
  stringParam(request: express.Request, key: string): string
}

export function registerSealFeishuEventRoutes(app: express.Express, deps: Dependencies) {
  const importer = () => {
    if (!deps.importer) throw new HttpError(404, '飞书集成未配置')
    return deps.importer
  }
  app.post('/api/integrations/feishu/:connectionId/events', async (request, response, next) => {
    try {
      const service = importer()
      const connectionId=deps.stringParam(request,'connectionId')
      const connection=service.legacyEventConnection(connectionId)
      const payload=service.verifyEvent(connection,request.body)
      const challenge=typeof payload.challenge==='string'?payload.challenge.trim():''
      if (challenge) {response.json({challenge});return}
      const queued=service.queueEvent(connectionId,request.body)
      response.json({code:0})
      if (queued) setImmediate(()=>{void service.processQueuedEvent(queued).catch((error:unknown)=>{
        console.error('Seal 飞书审批导入失败',{connectionId,message:error instanceof Error?error.message:'未知错误'})
      })})
    }catch(error){next(error)}
  })

  app.get('/internal/feishu/event-targets',(request,response)=>{
    deps.requireInternalToken(request)
    response.set('Cache-Control','no-store').json(importer().canonicalEventTargets())
  })
  app.post('/internal/feishu/verified-events/:connectionId',async(request,response,next)=>{
    try {
      deps.requireInternalToken(request)
      const service=importer()
      const connectionId=deps.stringParam(request,'connectionId')
      const input=request.body as VerifiedSealEvent
      if (!input || input.connectionId!==connectionId) throw new HttpError(409,'飞书事件连接不匹配')
      const result=service.queueVerifiedEvent(input)
      response.set('Cache-Control','no-store').json({durable:true,eventId:result.eventId,idempotencyKey:result.idempotencyKey,configRevision:result.configRevision})
      setImmediate(()=>{
        const work=result.queued?service.processQueuedEvent(result.queued):service.processPendingVerifiedEvent(result.idempotencyKey)
        void work.catch((error:unknown)=>{
          console.error('Seal 已验证飞书事件处理失败',{connectionId,message:error instanceof Error?error.message:'未知错误'})
        })
      })
    }catch(error){next(error)}
  })
  app.get('/internal/feishu/promotion-plan/:connectionId',(request,response)=>{
    deps.requireInternalToken(request)
    response.set('Cache-Control','no-store').json(importer().canonicalPromotionPlan(deps.stringParam(request,'connectionId')))
  })
  app.post('/internal/feishu/promote/:connectionId',(request,response)=>{
    deps.requireInternalToken(request)
    const connectionId=deps.stringParam(request,'connectionId')
    const body=request.body as CanonicalSealPromotionInput & {confirmConnectionId?:string}
    if (!body || body.connectionId!==connectionId || body.confirmConnectionId!==connectionId)
      throw new HttpError(400,'请确认要切换的飞书连接 ID')
    response.set('Cache-Control','no-store').json(importer().promoteCanonical(body))
  })
}
