import express from 'express'
import { readFile,rm } from 'node:fs/promises'
import type {
SealCaseRecord
} from '../shared/types.js'
import { type AuthenticatedRequest } from './auth.js'
import { sendConditionalJson } from './conditionalJson.js'
import type { CreateAppOptions } from './createApp.js'
import { isSupportedContractFile,type PdfConverter } from './documentConverter.js'
import { HttpError } from './httpError.js'
import type { PassAuthSealUser } from './passauthUsers.js'
import { saveNormalizedPdf,type Repository,type SealActor } from './repository.js'
import { actorWithPermission,fileFromRequest,imageContentType,isPlainObject,layersFromPayload,stringParam,trimmedString,upload } from './sealFields.js'

export function registerSealCaseRoutes(app: express.Express, ctx: {
  repository: Repository
  options: CreateAppOptions
  pdfConverter: PdfConverter
  isSealAdmin: (actor: SealActor) => boolean
  eligibleTransferUsers: () => Promise<(PassAuthSealUser & { isAdmin: boolean })[]>
  refreshFeishuPreview: (record: SealCaseRecord) => Promise<Buffer | null>
  requireManualUploads: express.RequestHandler
}) {
  const { repository, options, pdfConverter, isSealAdmin, eligibleTransferUsers, refreshFeishuPreview, requireManualUploads } = ctx
  app.get('/api/cases', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.read')
    const query = typeof request.query.query === 'string' ? request.query.query : ''
    if (query.trim()) {
      repository.requirePermission(actor, 'case.search')
    }
    sendConditionalJson(request, response, {
      cases: repository.listCases(
        {
          query,
          status: typeof request.query.status === 'string' ? request.query.status : '',
        },
        actor,
      ),
    }, { readonlyPreview: Boolean((request as AuthenticatedRequest).readonlyPreview) })
  })

  app.post('/api/cases', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.create')
    if (options.allowManualCases === false) {
      throw new HttpError(403, 'Seal 只接受飞书审批通过后自动推送的用印任务')
    }
    response.status(201).json({ case: repository.createCase(request.body, actor) })
  })

  app.patch('/api/cases/:id', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.update')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
    if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
      throw new HttpError(409, '只能从收件箱开始待办用印任务')
    }
    response.json({ case: repository.updateCaseInfo(stringParam(request, 'id'), request.body, actor) })
  })

  app.post('/api/cases/:id/verify-stamp-requirements', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.update')
      if (!options.feishuImporter) throw new HttpError(404, '飞书集成未配置')
      response.json(await options.feishuImporter.verifyStampRequirements(stringParam(request, 'id'), actor))
    } catch (error) {
      next(error)
    }
  })

  app.patch('/api/cases/:id/assignee', async (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.update')
    repository.requirePermission(actor, 'page.drafts')
    const body = isPlainObject(request.body) ? request.body : {}
    const targetAuthUserId = trimmedString(body.authUserId)
    if (!targetAuthUserId) {
      throw new HttpError(400, '请选择要转交的 Seal 用户')
    }
    const target = (await eligibleTransferUsers()).find((user) => user.authUserId === targetAuthUserId)
    if (!target) {
      throw new HttpError(409, '目标用户未开通或已停用 Seal')
    }
    if (target.isAdmin && !isSealAdmin(actor)) {
      throw new HttpError(403, '普通用户不能将待办转交给 Seal 管理员')
    }
    response.json({
      case: repository.transferInboxCase(
        stringParam(request, 'id'),
        targetAuthUserId,
        actor,
      ),
    })
  })

  app.post('/api/cases/:id/close', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    response.json(repository.closeInboxCase(stringParam(request, 'id'), actor, trimmedString(request.body?.reason)))
  })

  app.post('/api/cases/:id/dismiss', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    response.json(repository.dismissInboxCase(stringParam(request, 'id'), actor))
  })

  app.delete('/api/cases/:id', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.delete_draft')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'delete')
    if (options.allowManualCases === false && record.source !== 'feishu') {
      throw new HttpError(409, '历史用印记录已转入归档，不能再从工作台修改或删除')
    }
    response.json(repository.deleteCase(stringParam(request, 'id'), actor))
  })

  app.post('/api/cases/:id/approval-proof', requireManualUploads, upload.single('file'), (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.approval_proof.manage')
    response.json({ case: repository.setApprovalProof(stringParam(request, 'id'), fileFromRequest(request), actor) })
  })

  app.get('/api/cases/:id/approval-proof', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.read')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'download')
      if (!record?.approvalProofPath) {
        throw new HttpError(404, 'OA 审批截图不存在')
      }
      response.setHeader('content-type', imageContentType(record.approvalProofFileName || record.approvalProofPath))
      response.send(await readFile(record.approvalProofPath))
    } catch (error) {
      next(error)
    }
  })

  app.delete('/api/cases/:id/approval-proof', (request, response) => {
    if (options.allowManualCases === false) throw new HttpError(403, 'Seal 已停用自定义上传')
    const actor = actorWithPermission(request, repository, 'case.approval_proof.manage')
    response.json({ case: repository.clearApprovalProof(stringParam(request, 'id'), actor) })
  })

  app.post('/api/pdf-preview', requireManualUploads, upload.single('file'), async (request, response, next) => {
    try {
      actorWithPermission(request, repository, 'case.source_file.manage')
      const file = fileFromRequest(request)

      if (!isSupportedContractFile(file.originalName, file.mimeType)) {
        throw new HttpError(400, '合同文件仅支持 PDF、Word 或 PNG/JPEG 图片')
      }

      const pdfBytes = await pdfConverter(file.buffer, file.originalName, file.mimeType)
      response.setHeader('content-type', 'application/pdf')
      response.send(pdfBytes)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/cases/:id/source-file', requireManualUploads, upload.single('file'), async (request, response, next) => {
    let pendingNormalizedPath = ''
    try {
      const actor = actorWithPermission(request, repository, 'case.source_file.manage')
      const file = fileFromRequest(request)
      const caseId = stringParam(request, 'id')
      const record = repository.requireCaseForActor(caseId, actor, 'edit')
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档后不能修改')
      }
      if (!isSupportedContractFile(file.originalName, file.mimeType)) {
        throw new HttpError(400, '合同文件仅支持 PDF、Word 或 PNG/JPEG 图片')
      }

      const pdfBytes = await pdfConverter(file.buffer, file.originalName, file.mimeType)
      const { pageCount, path } = await saveNormalizedPdf({
        repository,
        caseId,
        pdfBytes,
      })
      pendingNormalizedPath = path

      response.json({ case: repository.setSourceFile(caseId, file, path, pageCount, actor, true, record.layersRevision, record.normalizedPdfPath) })
      pendingNormalizedPath = ''
    } catch (error) {
      if (pendingNormalizedPath) {
        await rm(pendingNormalizedPath, { force: true }).catch(() => undefined)
      }
      next(error)
    }
  })

  app.delete('/api/cases/:id/source-file', (request, response) => {
    if (options.allowManualCases === false) throw new HttpError(403, 'Seal 已停用自定义上传')
    const actor = actorWithPermission(request, repository, 'case.source_file.manage')
    response.json({ case: repository.clearSourceFile(stringParam(request, 'id'), actor) })
  })

  app.get('/api/cases/:id/pdf', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.read')
      const caseId = stringParam(request, 'id')
      const record = repository.requireCaseForActor(caseId, actor, 'download')
      const refreshedPreview = (request as AuthenticatedRequest).readonlyPreview ? null : await refreshFeishuPreview(record)
      const pdfBytes = refreshedPreview ?? await repository.casePdfBytes(caseId, actor)
      response.setHeader('content-type', 'application/pdf')
      response.setHeader('content-disposition', 'inline')
      response.setHeader('cache-control', 'private, no-store')
      response.send(pdfBytes)
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/cases/:id/workspace', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.layers.manage')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
      if (options.allowManualCases === false && record.source !== 'feishu') throw new HttpError(409, '只能从收件箱开始待办用印任务')
      response.json({ case: await repository.prepareA4WorkingPaper(record.id, actor, options.previewPdfRenderer) })
    } catch (error) {
      next(error)
    }
  })

  app.put('/api/cases/:id/layers', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.layers.manage')
    const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'edit')
    if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
      throw new HttpError(409, '只能从收件箱开始待办用印任务')
    }
    const revision = request.body?.expectedLayersRevision
    if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) throw new HttpError(400, '图层版本无效')
    response.json({ case: repository.setLayers(stringParam(request, 'id'), layersFromPayload(request.body), actor, revision) })
  })

}
