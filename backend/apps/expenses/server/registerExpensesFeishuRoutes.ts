import express from 'express'


import type { AuthenticatedRequest } from './auth.js'
import { sendFeishuOauthPopup } from './feishuOauthPopup.js'
import { assertOAuthRequestedTenant } from './feishuOauthTenantBinding.js'
import { explicitConnectionId } from './feishuTargetRoutes.js'
import { HttpError } from './httpError.js'

import { exportRows,isPlainObject,pdfExportSettingsRevision,reimbursementDate,stringParam,validateFeishuMappingTarget } from './expensesFields.js'
import type { ExpensesRouteContext } from './expensesRouteContext.js'

export function registerExpensesFeishuRoutes(app: express.Express, ctx: Pick<ExpensesRouteContext, 'requireActor' | 'repository' | 'options' | 'now'>) {
  const { requireActor, repository, options, now } = ctx
  app.get('/api/identity-connections', (request,response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403,'只读模拟中不能管理飞书身份')
    response.set('Cache-Control','no-store').json({enabled:Boolean(options.identityBridge),connections:(options.feishuIntegration?.personalIdentityConnections()??[]).map(connection=>({
      ...connection, ...options.feishuIntegration?.selfBindingCapability(actor.authUserId,connection.connectionId,Boolean(options.identityBridge)),
    }))})
  })
  app.get('/api/feishu/status', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    response.json(options.feishuIntegration.getStatus(actor))
  })
  app.get('/api/feishu/setup-status', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
    response.json(options.feishuIntegration.setupStatus(actor))
  })
  app.patch('/api/feishu/default-connection', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(options.feishuIntegration.setDefaultConnection(payload.connectionId, actor))
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/connection', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ connection: options.feishuIntegration.saveConnection(request.body, actor) })
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/connection/promote-canonical', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if ((request as AuthenticatedRequest).readonlyPreview) throw new HttpError(403, '只读模拟中不能切换飞书应用')
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.promoteCanonicalConnection(request.body, actor))
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/connection-draft', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ draft: options.feishuIntegration.saveConnectionDraft(request.body, actor) })
    } catch (error) { next(error) }
  })
  app.delete('/api/feishu/connection-draft/:connectionId', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(options.feishuIntegration.deleteConnectionDraft(request.params.connectionId, actor))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/connection/verify', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.verifyConnection(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/events/subscribe', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.subscribeApproval(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/definition/read', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json(await options.feishuIntegration.readDefinition(actor, payload.connectionId))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/options', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.availableOptions(actor, explicitConnectionId(request.query.connectionId)))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/oauth/authorize', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.redirect(options.feishuIntegration.authorizeUrl(actor, assertOAuthRequestedTenant(options.feishuIntegration, explicitConnectionId(request.query.connectionId), request.query), request.query.popup === '1', Boolean(options.identityBridge)))
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/oauth/callback', async (request, response, next) => {
    // This public callback remains registered because existing Feishu OAuth
    // configurations use it as their redirect URI.
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const state = options.feishuIntegration.oauthStateContext(request.query.state, actor)
      try {
        await options.feishuIntegration.completeBinding(request.query.code, request.query.state, actor, options.identityBridge?{bridge:options.identityBridge,cookie:request.headers.cookie??''}:undefined)
      } catch (error) {
        if (!state.popup) throw error
        sendFeishuOauthPopup(response, state.connectionId, false)
        return
      }
      if (state.popup) sendFeishuOauthPopup(response, state.connectionId, true)
      else response.redirect(options.identityBridge ? '/trada/passauth/?view=account&feishuSettings=1' : '/trada/expenses/?feishu=bound')
    } catch (error) { next(error) }
  })
  app.patch('/api/feishu/identity/account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json({ identity: options.feishuIntegration.updateAccountOption(payload.accountOptionId, actor, explicitConnectionId(payload.connectionId)) })
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/receipt-account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ setting: options.feishuIntegration.receiptAccountSetting(actor) })
    } catch (error) { next(error) }
  })
  app.patch('/api/feishu/receipt-account', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json({ setting: options.feishuIntegration.updateReceiptAccountSetting(payload.value, actor) })
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/workflow-defaults', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ setting: await options.feishuIntegration.workflowDefaultsSetting(actor, explicitConnectionId(request.query.connectionId)) })
    } catch (error) { next(error) }
  })
  app.patch('/api/feishu/workflow-defaults', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      response.json({ setting: options.feishuIntegration.updateWorkflowDefaultsSetting({
        connectionId: explicitConnectionId(payload.connectionId),
        companyOptionId: payload.companyOptionId,
        workflowValues: payload.workflowValues,
      }, actor) })
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/identity/native-account/sync', async (request, response, next) => {
    try {
      void response
      requireActor(request as AuthenticatedRequest)
      throw new HttpError(410, '飞书原生收款账户同步已退役。请把审批控件改为“报销款收款账户”多行文本，并在报销工作台维护收款账户。')
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/identity-links', (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json({ identityLinks: options.feishuIntegration.listIdentityLinks(actor, request.query.connectionId) })
    } catch (error) { next(error) }
  })
  app.get('/api/feishu/inbox', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const requestedOwner = request.query.ownerAuthUserId
      if (requestedOwner !== undefined) {
        const ownerStr = typeof requestedOwner === 'string' ? requestedOwner.trim() : ''
        if (Array.isArray(requestedOwner) || typeof requestedOwner !== 'string' || (ownerStr && ownerStr !== actor.authUserId)) {
          throw new HttpError(404, '未找到该报销记录')
        }
      }
      const integration = options.feishuIntegration
      const refreshStatus = typeof integration.refreshSubmittedStatusesForUser === 'function'
        ? await integration.refreshSubmittedStatusesForUser(actor.authUserId)
        : (await integration.refreshSubmittedStatuses(), undefined)
      response.json({
        approvals: integration.listInbox(actor),
        ...(refreshStatus ? { refreshStatus } : {}),
      })
    } catch (error) { next(error) }
  })
  app.post('/api/feishu/approvals/:id/revision', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.createRevision(stringParam(request, 'id'), actor))
    } catch (error) { next(error) }
  })
  app.put('/api/feishu/identity-links/:authUserId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      const authUserId = stringParam(request, 'authUserId')
      if (options.validateFeishuMappingTarget) await options.validateFeishuMappingTarget(authUserId)
      else if (!options.authOverride) await validateFeishuMappingTarget(authUserId, { platformAuthBaseUrl: options.platformAuthVerifyUrl, cookieHeader: request.headers.cookie })
      response.json({ identity: await options.feishuIntegration.upsertIdentityLink({
        connectionId: typeof payload.connectionId === 'string' ? payload.connectionId : 'primary',
        authUserId,
        feishuUserId: typeof payload.feishuUserId === 'string' ? payload.feishuUserId : '',
        feishuUserName: typeof payload.feishuUserName === 'string' ? payload.feishuUserName : '',
        accountOptionId: typeof payload.accountOptionId === 'string' ? payload.accountOptionId : '',
      }, actor) })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id/feishu/invoice-group-options', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const groupId = typeof request.query.groupId === 'string' ? request.query.groupId.trim() : ''
      const category = typeof request.query.category === 'string' ? request.query.category.trim() : ''
      if (!groupId && !category) throw new HttpError(400, '缺少发票组或费用分类')
      const preview = await options.feishuIntegration.preview(
        stringParam(request, 'id'),
        actor,
        explicitConnectionId(request.query.connectionId),
        { ...(groupId ? { groupId } : {}), ...(category ? { category } : {}) },
      )
      response.json({ connectFields: preview.connectFields })
    } catch (error) { next(error) }
  })
  app.get('/api/batches/:id/feishu/preview', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const pdfExportSettings = repository.getPdfExportSettings()
      response.json({
        ...await options.feishuIntegration.preview(stringParam(request, 'id'), actor, explicitConnectionId(request.query.connectionId)),
        pdfExportSettings,
        pdfExportSettingsRevision: pdfExportSettingsRevision(pdfExportSettings),
        exportDate: reimbursementDate(now()),
      })
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/feishu/reconcile', async (request, response, next) => {
    try {
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      response.json(await options.feishuIntegration.reconcileSubmission(stringParam(request, 'id'), requireActor(request as AuthenticatedRequest)))
    } catch (error) { next(error) }
  })
  app.post('/api/batches/:id/feishu/submit', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const payload = isPlainObject(request.body) ? request.body : {}
      const rawConnectSelections = isPlainObject(payload.connectSelections) ? payload.connectSelections : {}
      const rawWorkflowValues = isPlainObject(payload.workflowValues) ? payload.workflowValues : {}
      const pdfExportSettings = repository.getPdfExportSettings()
      if (typeof payload.pdfExportSettingsRevision !== 'string' || payload.pdfExportSettingsRevision !== pdfExportSettingsRevision(pdfExportSettings)) {
        throw new HttpError(409, 'PDF 信息栏设置已变化，请重新预览后提交')
      }
      const exportDate = typeof payload.exportDate === 'string' ? payload.exportDate : ''
      if (exportDate !== reimbursementDate(now())) throw new HttpError(409, '报销导出日期已变化，请重新预览后提交')
      const reviewedItemIds = Array.isArray(payload.reviewedItemIds)
        ? payload.reviewedItemIds.filter((value): value is string => typeof value === 'string' && value.length > 0)
        : []
      if (reviewedItemIds.length > 500) throw new HttpError(400, '复核发票数量过多')
      const detail = repository.getBatchExportDetail(stringParam(request, 'id'), actor.authUserId)
      if (!detail) throw new HttpError(404, '未找到该报销批次')
      const requiredReviewIds = exportRows(detail.items).map((item) => item.id)
      const reviewedIdSet = new Set(reviewedItemIds)
      if (requiredReviewIds.length === 0 || reviewedIdSet.size !== requiredReviewIds.length || requiredReviewIds.some((itemId) => !reviewedIdSet.has(itemId))) {
        throw new HttpError(400, '提交前必须逐张目视复核当前批次的全部发票')
      }
      const connectEntries = Object.entries(rawConnectSelections)
      if (connectEntries.length > 50) throw new HttpError(400, '关联审批选择项过多')
      const connectSelections = Object.fromEntries(connectEntries.flatMap(([widgetId, instanceCode]) => {
        if (widgetId.length > 500 || typeof instanceCode !== 'string' || instanceCode.length > 500) return []
        return [[widgetId, instanceCode]]
      }))
      const workflowEntries = Object.entries(rawWorkflowValues)
      if (workflowEntries.length > 100) throw new HttpError(400, '审批流程字段过多')
      const workflowValues = Object.fromEntries(workflowEntries.flatMap(([selectionKey, value]) => {
        if (selectionKey.length > 1_000 || typeof value !== 'string' || value.length > 2_000) return []
        return [[selectionKey, value]]
      }))
      if (typeof payload.reimbursementPurpose === 'string' && payload.reimbursementPurpose.length > 500) throw new HttpError(400, '报销用途说明不能超过 500 字')
      const reimbursementPurpose = typeof payload.reimbursementPurpose === 'string' ? payload.reimbursementPurpose.trim() : ''
      const result = await options.feishuIntegration.submit(stringParam(request, 'id'), actor, {
        connectionId: typeof payload.connectionId === 'string' ? payload.connectionId : '',
        batchUpdatedAt: typeof payload.batchUpdatedAt === 'string' ? payload.batchUpdatedAt : '',
        connectionRevision: typeof payload.connectionRevision === 'number' ? payload.connectionRevision : Number.NaN,
        definitionFingerprint: typeof payload.definitionFingerprint === 'string' && /^[a-f0-9]{64}$/u.test(payload.definitionFingerprint) ? payload.definitionFingerprint : '',
        feishuUserId: typeof payload.feishuUserId === 'string' ? payload.feishuUserId : '',
        accountOptionId: typeof payload.accountOptionId === 'string' ? payload.accountOptionId : '',
        accountBindingKey: typeof payload.accountBindingKey === 'string' ? payload.accountBindingKey : '',
        companyOptionId: typeof payload.companyOptionId === 'string' && payload.companyOptionId.length <= 500 ? payload.companyOptionId : '',
        exportDate,
        pdfExportSettings,
        reimbursementPurpose,
        connectSelections,
        workflowValues,
      })
      response.json(result)
    } catch (error) { next(error) }
  })

}
