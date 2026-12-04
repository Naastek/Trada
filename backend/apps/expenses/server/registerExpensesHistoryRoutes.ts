import type express from 'express'
import type { AuthenticatedRequest } from './auth.js'
import { stringParam } from './expensesFields.js'
import type { ExpensesRouteContext } from './expensesRouteContext.js'
import { HttpError } from './httpError.js'

function isTruthyParam(value: unknown, defaultValue: boolean) {
  if (value === undefined || value === null || value === '') return defaultValue
  const normalized = String(value).trim().toLowerCase()
  if (normalized === '1' || normalized === 'true') return true
  if (normalized === '0' || normalized === 'false') return false
  return defaultValue
}

function setPdfPrintHeaders(
  response: express.Response,
  filename: string,
  download: boolean,
  warnings: string[],
  readonlyPreview: boolean,
) {
  response.type('application/pdf')
  response.set('Content-Disposition', `${download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(filename)}`)
  response.set('X-Content-Type-Options', 'nosniff')
  response.set('X-Expenses-Print-Warnings', encodeURIComponent(JSON.stringify(warnings)))
  if (readonlyPreview) response.set('Cache-Control', 'no-store')
}

export function registerExpensesHistoryRoutes(
  app: express.Express,
  ctx: Pick<ExpensesRouteContext, 'requireActor' | 'options' | 'storageDir' | 'pdfFontPath' | 'readPdfFile'>,
) {
  const { requireActor, options, storageDir, pdfFontPath, readPdfFile } = ctx

  if (options.feishuIntegration && typeof options.feishuIntegration.configureHistoryRuntime === 'function') {
    options.feishuIntegration.configureHistoryRuntime({ storageDir, pdfFontPath, readPdfFile })
  }

  app.get('/api/history/submissions', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const requestedOwner = request.query.ownerAuthUserId
      if (requestedOwner !== undefined) {
        const ownerStr = typeof requestedOwner === 'string' ? requestedOwner.trim() : ''
        if (Array.isArray(requestedOwner) || typeof requestedOwner !== 'string' || (ownerStr && ownerStr !== actor.authUserId)) {
          throw new HttpError(404, '未找到该报销记录')
        }
      }
      let refreshStatus: {
        ok: boolean
        status: 'ok' | 'partial' | 'failed'
        checkedCount: number
        updatedCount: number
        failedCount: number
        unconfirmedCount: number
        message?: string
      } | undefined
      if (!readonlyPreview && isTruthyParam(request.query.refresh, false)) {
        const integration = options.feishuIntegration
        try {
          if (typeof integration.refreshSubmittedStatusesForUser === 'function') {
            refreshStatus = await integration.refreshSubmittedStatusesForUser(actor.authUserId)
          } else {
            await integration.refreshSubmittedStatuses()
            refreshStatus = { ok: true, status: 'ok', checkedCount: 0, updatedCount: 0, failedCount: 0, unconfirmedCount: 0 }
          }
        } catch {
          refreshStatus = {
            ok: false,
            status: 'failed',
            checkedCount: 0,
            updatedCount: 0,
            failedCount: 1,
            unconfirmedCount: 0,
            message: '读取飞书审批状态失败，当前展示的仍是上次同步结果，请稍后重试。',
          }
        }
      }
      if (readonlyPreview) response.set('Cache-Control', 'no-store')
      const result = options.feishuIntegration.history().listHistorySubmissions(actor)
      response.json(refreshStatus ? { ...result, refreshStatus } : result)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/history/submissions/:id', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const detail = await options.feishuIntegration.history().getHistorySubmissionDetail(
        stringParam(request, 'id'),
        actor,
        { readonlyPreview },
      )
      if (readonlyPreview) response.set('Cache-Control', 'no-store')
      response.json(detail)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/history/submissions/:id/approval-form.pdf', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const result = await options.feishuIntegration.history().buildApprovalFormPdf(stringParam(request, 'id'), actor)
      setPdfPrintHeaders(response, result.filename, isTruthyParam(request.query.download, false), result.warnings, readonlyPreview)
      response.send(result.buffer)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/history/submissions/:id/print.pdf', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const includeApprovalForm = isTruthyParam(request.query.includeApprovalForm, true)
      const result = await options.feishuIntegration.history().buildMergedPrintPdf(
        stringParam(request, 'id'),
        actor,
        { includeApprovalForm, readonlyPreview },
      )
      setPdfPrintHeaders(response, result.filename, isTruthyParam(request.query.download, false), result.warnings, readonlyPreview)
      response.send(result.buffer)
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/history/submissions/:id/files/:category/:fileId', async (request, response, next) => {
    try {
      const actor = requireActor(request as AuthenticatedRequest)
      const readonlyPreview = Boolean((request as AuthenticatedRequest).readonlyPreview)
      if (!options.feishuIntegration) throw new HttpError(503, '飞书集成尚未启用')
      const category = stringParam(request, 'category')
      if (category !== 'artifact' && category !== 'invoice' && category !== 'attachment') {
        throw new HttpError(404, '未找到该文件')
      }
      const file = await options.feishuIntegration.history().getDownloadableFile({
        submissionId: stringParam(request, 'id'),
        category,
        fileId: stringParam(request, 'fileId'),
        actor,
        readonlyPreview,
      })
      const download = isTruthyParam(request.query.download, false)
      const disposition = file.isNativeInline && !download ? 'inline' : 'attachment'
      response.type(file.mediaType)
      response.set('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(file.filename)}`)
      response.set('X-Content-Type-Options', 'nosniff')
      if (readonlyPreview) response.set('Cache-Control', 'no-store')
      response.send(file.buffer)
    } catch (error) {
      next(error)
    }
  })
}
