import express from 'express'
import { randomUUID } from 'node:crypto'
import { mkdir,readFile,rm,writeFile } from 'node:fs/promises'
import { dirname,join } from 'node:path'
import type { SealCoreSigningAssetStore } from './coreSigningAssets.js'
import type { CreateAppOptions } from './createApp.js'
import { HttpError } from './httpError.js'
import { publicFeishuBatch,publicFeishuBatchFinalizeResponse } from './publicResponse.js'
import { type Repository } from './repository.js'
import { actorWithPermission,archivedPdfFileName,expectedLayersRevisionFromPayload,hasPendingCaseInfo,layersFromPayload,stringParam } from './sealFields.js'
import { assertStampCoverage } from './stampRequirements.js'
import { renderSealedPdf } from './sealPdf.js'
import { isA4WorkingPaper,WORKING_PAPER_VERSION } from './workingPaper.js'

export function registerSealFinalizeRoutes(app: express.Express, ctx: {
  repository: Repository
  options: CreateAppOptions
  pdfRenderer: typeof renderSealedPdf
  coreSigningAssets?: SealCoreSigningAssetStore
}) {
  const { repository, options, pdfRenderer, coreSigningAssets } = ctx
  app.get('/api/feishu/batches/:batchId', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.read')
    response.json({ batch: publicFeishuBatch(repository.getFeishuBatchWorkbench(stringParam(request, 'batchId'), actor, 'read')) })
  })

  app.put('/api/feishu/batches/:batchId/items/:caseId/completion', (request, response) => {
    const actor = actorWithPermission(request, repository, 'case.finalize')
    response.json({ batch: publicFeishuBatch(repository.completeFeishuBatchItem(
      stringParam(request, 'batchId'),
      stringParam(request, 'caseId'),
      expectedLayersRevisionFromPayload(request.body),
      actor,
    )) })
  })

  app.post('/api/feishu/batches/:batchId/finalize', async (request, response, next) => {
    const batchId = stringParam(request, 'batchId')
    let attemptId = ''
    let pendingDirectory = ''
    try {
      const actor = actorWithPermission(request, repository, 'case.finalize')
      const claimed = repository.claimFeishuBatchForFinalization(batchId, actor)
      if (!claimed.attemptId) {
        const batch = repository.getFeishuBatchWorkbench(batchId, actor, 'download')
        response.json({
          batch: publicFeishuBatch(batch),
          files: batch.attachments.map((item) => ({
            caseId: item.case.id,
            attachmentIndex: item.attachmentIndex,
            fileName: archivedPdfFileName(item.case),
          })),
        })
        return
      }
      attemptId = claimed.attemptId
      pendingDirectory = repository.storagePath('archive', '.pending', batchId, attemptId)
      await mkdir(pendingDirectory, { recursive: true })
      const pendingFiles: Array<{ caseId: string; attachmentIndex: number; path: string }> = []
      for (const item of claimed.cases) {
        if (item.record.status === 'archived') continue
        const pdfBytes = await readFile(item.record.normalizedPdfPath)
        if (!await isA4WorkingPaper(pdfBytes)) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
        const validatedLayers = coreSigningAssets
          ? await coreSigningAssets.requireLayerAssetsForActor(item.record.layers, actor)
          : repository.requireLayerAssetsForActor(item.record.layers, actor, item.record.id)
        const sealed = await pdfRenderer({ pdfBytes, layers: validatedLayers.layers, assetVersions: validatedLayers.assetVersions, coordinateBox: 'media' })
        const path = join(pendingDirectory, `${item.record.id}.pdf`)
        await writeFile(path, sealed)
        pendingFiles.push({ caseId: item.record.id, attachmentIndex: item.attachmentIndex, path })
      }
      response.json(publicFeishuBatchFinalizeResponse(repository.finalizeFeishuBatch(batchId, attemptId, pendingFiles, actor)))
    } catch (error) {
      if (attemptId) {
        try {
          repository.releaseFeishuBatchFinalization(batchId, attemptId)
        } catch (cleanupError) {
          next(cleanupError)
          return
        }
      }
      next(error)
    }
  })

  app.post('/api/cases/:id/finalize', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.finalize')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'finalize')
      if (options.allowManualCases === false && (record.source !== 'feishu' || record.status === 'archived')) {
        throw new HttpError(409, '只能从收件箱开始待办用印任务')
      }
      if (record.status === 'archived') {
        throw new HttpError(409, '正式归档后不能修改')
      }
      if (record.source === 'feishu' && record.feishuBatchId) throw new HttpError(409, '飞书审批任务必须通过批次工作台归档')
      if (hasPendingCaseInfo(record)) {
        throw new HttpError(400, '请先填写用印标题与事由')
      }
      if (record.source === 'manual' && !record.approvalProofPath) {
        throw new HttpError(400, '请先上传 OA 审批截图')
      }
      if (!record.normalizedPdfPath) {
        throw new HttpError(400, '请先上传合同文件')
      }
      if (record.summaryJson.workingPaperVersion !== WORKING_PAPER_VERSION) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
      if (record.layers.length === 0) {
        throw new HttpError(400, '请先放置至少一个印章、签名或日期')
      }

      const pdfBytes = await readFile(record.normalizedPdfPath)
      if (!await isA4WorkingPaper(pdfBytes)) throw new HttpError(409, '请重新打开工作台，完成 A4 工作文档准备后再归档')
      const validatedLayers = coreSigningAssets
        ? await coreSigningAssets.requireLayerAssetsForActor(record.layers, actor)
        : repository.requireLayerAssetsForActor(record.layers, actor, record.id)
      const sealed = await pdfRenderer({
        pdfBytes,
        layers: validatedLayers.layers,
        assetVersions: validatedLayers.assetVersions,
        coordinateBox: record.source === 'feishu' ? 'media' : 'crop',
      })
      const archivedPath = repository.storagePath('archive', `${record.id}-${randomUUID()}.pdf`)
      try {
        await mkdir(dirname(archivedPath), { recursive: true })
        await writeFile(archivedPath, sealed, { flag: 'wx' })
        response.json({ case: repository.finalizeCase(record.id, archivedPath, actor, record.layersRevision, record.normalizedPdfPath) })
      } catch (error) {
        await rm(archivedPath, { force: true })
        throw error
      }
    } catch (error) {
      next(error)
    }
  })

  app.post('/api/cases/:id/reexport', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.layers.manage')
      repository.requirePermission(actor, 'case.finalize')
      const caseId = stringParam(request, 'id')
      const record = repository.getCase(caseId)
      if (!record) {
        throw new HttpError(404, '用印记录不存在')
      }
      repository.assertCanReeditArchivedCase(record, actor)

      const revision = request.body?.expectedLayersRevision
      if (revision !== undefined && (!Number.isInteger(revision) || revision < 0)) {
        throw new HttpError(400, '图层版本无效')
      }
      if (revision !== undefined && record.layersRevision !== revision) {
        throw new HttpError(409, '原记录或图层版本已变更，请刷新后重试')
      }
      const nextLayers = layersFromPayload(request.body)
      if (nextLayers.length === 0) {
        throw new HttpError(400, '请先放置至少一个印章、签名或日期')
      }

      const pdfBytes = await readFile(record.normalizedPdfPath)
      const validatedLayers = coreSigningAssets
        ? await coreSigningAssets.requireLayerAssetsForActor(nextLayers, actor)
        : repository.requireLayerAssetsForActor(nextLayers, actor, record.id, 'reedit')
      if (coreSigningAssets) {
        const assetByVersionId = new Map(validatedLayers.assetVersions.map((asset) => [asset.id, asset]))
        const allowedAssetIds = new Set(record.allowedStampAssetIds ?? [])
        if (record.source === 'feishu' && (!record.companyFolderId || allowedAssetIds.size === 0)) {
          throw new HttpError(409, '无法核验该任务获批的电子印章，请联系管理员检查历史映射')
        }
        for (const layer of validatedLayers.layers) {
          if (layer.type === 'date') {
            if (record.source === 'feishu') {
              throw new HttpError(400, '飞书审批任务只能使用流程指定的印章')
            }
            continue
          }
          const asset = layer.assetVersionId ? assetByVersionId.get(layer.assetVersionId) : undefined
          if (!asset || !asset.enabled) {
            throw new HttpError(400, '图层引用的印章或签名已停用')
          }
          if (asset.kind !== layer.type) {
            throw new HttpError(400, '图层类型与素材类型不匹配')
          }
          if (asset.kind === 'stamp') repository.requirePermission(actor, 'asset.stamp.use')
          if (asset.kind === 'signature') {
            repository.requirePermission(actor, 'asset.signature.use')
            if (asset.ownerAuthUserId !== actor.authUserId) {
              throw new HttpError(403, '无权使用其他用户的签名')
            }
          }
          if (record.source === 'feishu' && (asset.kind !== 'stamp' || !allowedAssetIds.has(asset.assetId))) {
            throw new HttpError(403, '只能使用飞书审批流程指定的印章')
          }
          if (record.source === 'feishu' && asset.folderId !== record.companyFolderId) {
            throw new HttpError(409, '流程指定的印章已不在对应公司文件夹，请联系管理员检查映射')
          }
        }
      }
      assertStampCoverage(record, validatedLayers.layers)

      const sealed = await pdfRenderer({
        pdfBytes,
        layers: validatedLayers.layers,
        assetVersions: validatedLayers.assetVersions,
        coordinateBox: record.source === 'feishu' ? 'media' : 'crop',
      })
      const archivedPath = repository.storagePath('archive', `${record.id}-${randomUUID()}.pdf`)
      try {
        await mkdir(dirname(archivedPath), { recursive: true })
        await writeFile(archivedPath, sealed, { flag: 'wx' })
        response.json({
          case: repository.reexportArchivedCase(
            record.id,
            nextLayers,
            archivedPath,
            actor,
            revision ?? record.layersRevision,
            record.normalizedPdfPath,
            coreSigningAssets ? validatedLayers.layers : undefined,
          ),
        })
      } catch (error) {
        await rm(archivedPath, { force: true })
        throw error
      }
    } catch (error) {
      next(error)
    }
  })

  app.get('/api/cases/:id/sealed-pdf', async (request, response, next) => {
    try {
      const actor = actorWithPermission(request, repository, 'case.download_pdf')
      const record = repository.requireCaseForActor(stringParam(request, 'id'), actor, 'download')
      if (!record?.archivedPdfPath) {
        throw new HttpError(404, '归档 PDF 不存在')
      }
      response.setHeader('content-type', 'application/pdf')
      response.setHeader('content-disposition', `attachment; filename*=UTF-8''${encodeURIComponent(archivedPdfFileName(record))}`)
      response.setHeader('cache-control', 'private, no-store')
      response.send(await readFile(record.archivedPdfPath))
    } catch (error) {
      next(error)
    }
  })

}
