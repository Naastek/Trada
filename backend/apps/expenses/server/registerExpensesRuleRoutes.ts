import express from 'express'
import { rm } from 'node:fs/promises'


import type { AuthenticatedRequest } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import { HttpError } from './httpError.js'
import { extractPdfText } from './pdfTextExtractor.js'
import { classify } from './ruleEngine.js'

import { download,requireReviewForTruncatedScan,sanitizeFilename,sharedAuditActions,stringParam } from './expensesFields.js'
import type { ExpensesRouteContext } from './expensesRouteContext.js'

export function registerExpensesRuleRoutes(app: express.Express, ctx: Pick<ExpensesRouteContext, 'requireActor' | 'requireRuleAdministrator' | 'repository' | 'options' | 'ruleTestUpload' | 'ruleState' | 'userCategoryFolders' | 'finalizeRuleChange' | 'upload'>) {
  const { requireActor, requireRuleAdministrator, repository, options, ruleTestUpload, ruleState, userCategoryFolders, finalizeRuleChange, upload } = ctx
  app.get('/api/rules/state', (request, response) => {
    requireActor(request as AuthenticatedRequest)
    sendConditionalJson(request, response, ruleState(), { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
  })
  app.put('/api/rules/categories', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const category = repository.saveCategory(request.body, actor); response.json({ category, ...finalizeRuleChange(actor) }) })
  app.delete('/api/rules/categories/:name', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const name = stringParam(request, 'name'); repository.deleteCategory(name, actor); finalizeRuleChange(actor); response.json({ deleted: name }) })
  app.put('/api/rules/item-types', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const itemType = repository.saveItemType(request.body, actor); response.json({ item_type: itemType, ...finalizeRuleChange(actor) }) })
  app.patch('/api/rules/item-types/:key/category', (request, response) => {
    void response
    requireRuleAdministrator(request as AuthenticatedRequest)
    throw new HttpError(410, '开票项目拖拽移动已退役，请在规则工作区编辑并保存默认分类。')
  })
  app.delete('/api/rules/item-types/:key', (request, response) => { const actor = requireRuleAdministrator(request as AuthenticatedRequest); const key = stringParam(request, 'key'); repository.deleteItemType(key, actor); finalizeRuleChange(actor); response.json({ deleted: key }) })
  app.get('/api/rules/backups', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); response.json({ backups: repository.listRuleBackups() }) })
  app.get('/api/rules/backups/:id/download', (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    const backup = repository.getRuleBackup(stringParam(request, 'id'))
    if (!backup) throw new HttpError(404, '未找到该规则备份')
    const timestamp = backup.createdAt.replace(/[:.]/gu, '-')
    download(response, `规则备份-${timestamp}.json`, { version: 1, created_at: backup.createdAt, reason: backup.reason, ...backup.snapshot })
  })
  app.get('/api/rules/export/current', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); download(response, '当前规则备份.json', { categories: repository.customCategories(), item_types: repository.itemTypes() }) })
  app.get('/api/rules/export/effective', (request, response) => { requireRuleAdministrator(request as AuthenticatedRequest); download(response, '当前有效规则.json', repository.effectiveRules()) })
  const ruleAdminOnly: express.RequestHandler = (request, _response, next) => {
    try { requireRuleAdministrator(request as AuthenticatedRequest); next() }
    catch (error) { next(error) }
  }
  app.post('/api/rules/import', ruleAdminOnly, upload.single('file'), (request, response) => {
    const actor = requireRuleAdministrator(request as AuthenticatedRequest)
    let payload: unknown = request.body
    if (request.file) { try { payload = JSON.parse(request.file.buffer.toString('utf8')) } catch { throw new HttpError(400, '规则备份文件不是有效 JSON') } }
    const imported = repository.replaceCustomRules(payload, actor)
    response.json({ ...imported, ...finalizeRuleChange(actor) })
  })
  app.post('/api/rules/test', ruleAdminOnly, ruleTestUpload.single('file'), async (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    if (!request.file) throw new HttpError(400, '请选择一个 PDF 文件')
    const filename = sanitizeFilename(request.file.originalname)
    try {
      const extraction = await extractPdfText(request.file.path, options.ocrPage, filename)
      const classified = classify(extraction.text, filename, filename, repository.effectiveRules(), userCategoryFolders())
      response.json({
        extraction: { method: extraction.method, text_chars: extraction.text.length, pages_processed: extraction.pagesProcessed, pages_total: extraction.pagesTotal, truncated: extraction.truncated },
        extracted_text_preview: extraction.text.slice(0, 2_000),
        result: requireReviewForTruncatedScan(classified, extraction),
      })
    } finally { await rm(request.file.path, { force: true }) }
  })
  app.get('/api/audit', (request, response) => {
    requireRuleAdministrator(request as AuthenticatedRequest)
    sendConditionalJson(
      request,
      response,
      { audit: repository.listAudit(sharedAuditActions).map((entry) => ({ ...entry, who: { authUserId: entry.actorAuthUserId, displayName: entry.actorDisplayName }, when: entry.createdAt })) },
      { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) },
    )
  })
  app.get('/api/settings/pdf-export', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以查看 PDF 导出设置')
    response.json({ config: repository.getPdfExportSettings(), can_manage: true })
  })
  app.patch('/api/settings/pdf-export', (request, response) => {
    const actor = requireActor(request as AuthenticatedRequest)
    if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以修改 PDF 导出设置')
    response.json({ config: repository.updatePdfExportSettings(request.body, actor), can_manage: true })
  })
}
