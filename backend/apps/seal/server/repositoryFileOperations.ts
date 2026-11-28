import { randomUUID } from 'node:crypto'
import { constants,copyFileSync,existsSync,mkdirSync,renameSync,writeFileSync } from 'node:fs'
import { mkdir,writeFile } from 'node:fs/promises'
import { dirname,extname,join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { FeishuBatchFinalizeFile,FeishuBatchWorkbench,SealCaseRecord,SealLayer } from '../shared/types.js'
import { HttpError } from './httpError.js'
import type { SealActor,SealCaseAction,StoredFileInput } from './repository.js'
import { usedAssetDetails } from './repositoryAssetModel.js'
import { indexCase } from './repositoryCaseModel.js'
import { assertStampCoverage } from './stampRequirements.js'
import { WORKING_PAPER_VERSION } from './workingPaper.js'

import type { SealRuntimeRepository } from './repositoryRuntime.js'
import { assertDraft,assertManualCase,assertWorkingPaperPrepared,createId,nowIso,safeFileName } from './repositoryRuntimeHelpers.js'

export async function writeStoredFile(this: SealRuntimeRepository, scope: string, input: StoredFileInput): Promise<string> {
      const id = createId(scope)
      const extension = extname(input.originalName) || ''
      const target = this.storagePath(scope, `${id}${extension}`)

      await mkdir(dirname(target), { recursive: true })
      await writeFile(target, input.buffer)

      return target
    }

export function setApprovalProof(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, file: StoredFileInput, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      if (!file.mimeType.startsWith('image/')) {
        throw new HttpError(400, 'OA 审批截图必须是图片')
      }

      const path = this.storagePath('approval', `${record.id}-${safeFileName(file.originalName)}`)
      mkdirSync(dirname(path), { recursive: true })
      if (record.approvalProofPath !== path) {
        this.removeStoredPath(record.approvalProofPath)
      }
      writeFileSync(path, file.buffer)
      db.prepare(
        `update seal_cases
         set approval_proof_path = ?, approval_proof_file_name = ?, updated_at = ?
         where id = ?`,
      ).run(path, safeFileName(file.originalName), nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(db, updated)
      this.recordAuditLog(record.id, actor, 'approval_proof_uploaded', { fileName: file.originalName })

      return updated
    }

export function clearApprovalProof(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      this.removeStoredPath(record.approvalProofPath)
      db.prepare(
        `update seal_cases
         set approval_proof_path = '',
             approval_proof_file_name = '',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(db, updated)
      this.recordAuditLog(record.id, actor, 'approval_proof_cleared')

      return updated
    }

export function setSourceFile(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, file: StoredFileInput, normalizedPdfPath: string, pageCount: number, actor: SealActor, preparedWorkingPaper = false, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      const identifier = randomUUID()
      const sourcePath = this.storagePath('source', `${record.id}-${identifier}-${safeFileName(file.originalName)}`)
      const normalizedTargetPath = this.storagePath('normalized', `${record.id}-${identifier}.pdf`)
      let sourceCreated = false
      let normalizedCreated = false
      let committed = false
      try {
        mkdirSync(dirname(sourcePath), { recursive: true })
        mkdirSync(dirname(normalizedTargetPath), { recursive: true })
        copyFileSync(normalizedPdfPath, normalizedTargetPath, constants.COPYFILE_EXCL)
        normalizedCreated = true
        writeFileSync(sourcePath, file.buffer, { flag: 'wx' })
        sourceCreated = true
        db.exec('begin immediate')
        try {
          const current = this.requireCaseForActor(caseId, actor, 'edit')
          assertDraft(current)
          assertManualCase(current)
          if ((expectedLayersRevision !== undefined && current.layersRevision !== expectedLayersRevision) || (expectedNormalizedPdfPath !== undefined && current.normalizedPdfPath !== expectedNormalizedPdfPath) || current.layersRevision !== record.layersRevision || current.normalizedPdfPath !== record.normalizedPdfPath) throw new HttpError(409, '工作文档或图层已变更，请刷新后重新上传')
          if (current.feishuBatchId) {
            const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(current.feishuBatchId) as { archive_status: string } | undefined
            if (batch?.archive_status === 'finalizing' || batch?.archive_status === 'archived') throw new HttpError(409, '该批次正在归档或已归档，不能替换附件')
          }
          const replacing = Boolean(current.sourceFilePath || current.normalizedPdfPath)
          const summary = { ...current.summaryJson, workingPaperVersion: preparedWorkingPaper ? WORKING_PAPER_VERSION : undefined, workingPaperResizedLayerIds: [] }
          const result = db.prepare(
            `update seal_cases set source_file_path = ?, source_file_name = ?, normalized_pdf_path = ?, preview_pdf_path = '', page_count = ?, layers_json = ?, layers_revision = layers_revision + 1, summary_json = ?, updated_at = ? where id = ? and layers_revision = ? and normalized_pdf_path = ? and status = ?`,
          ).run(sourcePath, safeFileName(file.originalName), normalizedTargetPath, Math.max(1, pageCount), JSON.stringify(replacing ? [] : current.layers), JSON.stringify(summary), nowIso(), current.id, current.layersRevision, current.normalizedPdfPath, current.status)
          if (result.changes !== 1) throw new HttpError(409, '工作文档已变更，请刷新后重新上传')
          if (current.feishuBatchId) db.prepare(`update seal_feishu_batch_items set completion_status = 'pending', completed_layers_revision = 0, completed_at = '' where batch_id = ? and case_id = ?`).run(current.feishuBatchId, current.id)
          const updated = this.updateCaseStatus(this.requireCase(current.id))
          indexCase(db, updated)
          this.recordAuditLog(current.id, actor, 'source_file_uploaded', { fileName: file.originalName, pageCount, replaced: replacing })
          db.exec('commit')
          committed = true
        } catch (error) {
          db.exec('rollback')
          throw error
        }
      } finally {
        if (!committed) {
          if (sourceCreated) this.removeStoredPath(sourcePath)
          if (normalizedCreated) this.removeStoredPath(normalizedTargetPath)
        }
      }
      // Only consume a task-created pending input; historical files remain immutable.
      if (normalizedPdfPath !== record.normalizedPdfPath && normalizedPdfPath.startsWith(this.storagePath('normalized', '.pending-'))) this.removeStoredPath(normalizedPdfPath)
      return this.requireCase(record.id)
    }

export function clearSourceFile(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, actor: SealActor): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      assertManualCase(record)
      this.removeStoredPath(record.sourceFilePath)
      this.removeStoredPath(record.normalizedPdfPath)
      db.prepare(
        `update seal_cases
         set source_file_path = '',
             source_file_name = '',
             normalized_pdf_path = '',
             page_count = 0,
             layers_json = '[]',
             updated_at = ?
         where id = ?`,
      ).run(nowIso(), record.id)

      const updated = this.updateCaseStatus(this.requireCase(record.id))
      indexCase(db, updated)
      this.recordAuditLog(record.id, actor, 'source_file_cleared')

      return updated
    }

export function setLayers(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, layers: SealLayer[], actor: SealActor, expectedLayersRevision?: number): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'edit')
      assertDraft(record)
      const checkRevision = (current: SealCaseRecord) => {
        if (current.summaryJson.workingPaperVersion === WORKING_PAPER_VERSION && expectedLayersRevision === undefined) throw new HttpError(409, '工作文档版本已更新，请刷新工作台后再保存')
        if (expectedLayersRevision !== undefined && (!Number.isInteger(expectedLayersRevision) || expectedLayersRevision < 0)) throw new HttpError(400, '图层版本无效')
        if (expectedLayersRevision !== undefined && current.layersRevision !== expectedLayersRevision) throw new HttpError(409, '图层已变更，请刷新工作台后再保存')
      }
      checkRevision(record)
      const validated = this.requireLayerAssetsForActor(layers, actor, record.id)
      const nextLayersJson = JSON.stringify(validated.layers)
      if (nextLayersJson === JSON.stringify(record.layers)) return record
      if (record.source === 'feishu' && record.feishuBatchId) {
        const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
        if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
      }
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const current = this.requireCaseForActor(caseId, actor, 'edit')
        assertDraft(current)
        checkRevision(current)
        this.requireLayerAssetsForActor(layers, actor, current.id)
        if (record.source === 'feishu' && record.feishuBatchId) {
          const batch = db.prepare('select archive_status from seal_feishu_approval_batches where id = ?').get(record.feishuBatchId) as { archive_status: string } | undefined
          if (batch?.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档，暂不能修改附件')
        }
        db.prepare('update seal_cases set layers_json = ?, layers_revision = layers_revision + 1, updated_at = ? where id = ?').run(nextLayersJson, timestamp, record.id)
        if (record.source === 'feishu' && record.feishuBatchId) {
          db.prepare(
            `update seal_feishu_batch_items
             set completion_status = 'pending', completed_layers_revision = 0, completed_at = ''
             where batch_id = ? and case_id = ?`,
          ).run(record.feishuBatchId, record.id)
        }
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      const updated = this.requireCase(record.id)
      indexCase(db, updated)
      this.recordAuditLog(record.id, actor, 'layers_updated', { layerCount: layers.length })

      return updated
    }

export function finalizeCase(this: SealRuntimeRepository, db: DatabaseSync, caseId: string, archivedPdfPath: string, actor: SealActor, expectedLayersRevision?: number, expectedNormalizedPdfPath?: string): SealCaseRecord {
      const record = this.requireCaseForActor(caseId, actor, 'finalize')
      db.exec('begin immediate')
      try {
        this.requirePermission(actor, 'case.finalize')
        const current = this.requireCaseForActor(caseId, actor, 'finalize')
        assertDraft(current)
        assertWorkingPaperPrepared(current)
        if (current.status !== record.status || current.sourceFilePath !== record.sourceFilePath || current.source !== record.source || current.layersRevision !== record.layersRevision || current.normalizedPdfPath !== record.normalizedPdfPath
          || (expectedLayersRevision !== undefined && expectedLayersRevision !== current.layersRevision) || (expectedNormalizedPdfPath !== undefined && expectedNormalizedPdfPath !== current.normalizedPdfPath)) throw new HttpError(409, '工作文档或图层已变更，请保存后重新归档')
        if (current.source === 'manual' && !current.approvalProofPath) throw new HttpError(400, '请先上传 OA 审批截图')
        if (!current.normalizedPdfPath) throw new HttpError(400, '请先上传合同文件')
        if (current.layers.length === 0) throw new HttpError(400, '请先放置至少一个印章、签名或日期')
        const validated = this.requireLayerAssetsForActor(current.layers, actor, current.id)
        assertStampCoverage(current, validated.layers)
        const timestamp = nowIso()
        const result = db.prepare(
          `update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ? and status = ? and layers_revision = ? and normalized_pdf_path = ? and source_file_path = ?`,
        ).run(archivedPdfPath, timestamp, timestamp, current.id, current.status, current.layersRevision, current.normalizedPdfPath, current.sourceFilePath)
        if (result.changes !== 1) throw new HttpError(409, '工作文档或图层已变更，请保存后重新归档')
        const updated = this.requireCase(current.id)
        indexCase(db, updated)
        this.recordAuditLog(current.id, actor, 'case_finalized', { archivedPdfPath, usedAssets: usedAssetDetails(validated.layers) })
        db.exec('commit')
        return { ...updated, canReeditArchived: this.canReeditArchivedCase(updated, actor) }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

export function reexportArchivedCase(
  this: SealRuntimeRepository,
  db: DatabaseSync,
  caseId: string,
  layers: SealLayer[],
  archivedPdfPath: string,
  actor: SealActor,
  expectedLayersRevision?: number,
  expectedNormalizedPdfPath?: string,
  prevalidatedLayers?: SealLayer[],
): SealCaseRecord {
      const record = this.requireCase(caseId)
      this.assertCanReeditArchivedCase(record, actor)
      db.exec('begin immediate')
      try {
        const current = this.requireCase(caseId)
        this.assertCanReeditArchivedCase(current, actor)
        if (
          current.sourceFilePath !== record.sourceFilePath
          || current.normalizedPdfPath !== record.normalizedPdfPath
          || current.layersRevision !== record.layersRevision
          || (expectedLayersRevision !== undefined && expectedLayersRevision !== current.layersRevision)
          || (expectedNormalizedPdfPath !== undefined && expectedNormalizedPdfPath !== current.normalizedPdfPath)
        ) {
          throw new HttpError(409, '原记录或图层版本已变更，请刷新后重试')
        }
        if (layers.length === 0) {
          throw new HttpError(400, '请先放置至少一个印章、签名或日期')
        }
        const effectiveLayers = prevalidatedLayers
          ?? this.requireLayerAssetsForActor(layers, actor, current.id, 'reedit').layers
        assertStampCoverage(current, effectiveLayers)
        const timestamp = nowIso()
        const previousReexportCount = typeof current.summaryJson.reexportCount === 'number' && Number.isFinite(current.summaryJson.reexportCount)
          ? current.summaryJson.reexportCount
          : 0
        const summary = {
          ...current.summaryJson,
          reexportCount: previousReexportCount + 1,
          lastReexportedAt: timestamp,
        }
        const result = db.prepare(
          `update seal_cases
           set layers_json = ?,
               layers_revision = layers_revision + 1,
               archived_pdf_path = ?,
               summary_json = ?,
               updated_at = ?
           where id = ?
             and status = 'archived'
             and layers_revision = ?
             and normalized_pdf_path = ?
             and source_file_path = ?`,
        ).run(
          JSON.stringify(effectiveLayers),
          archivedPdfPath,
          JSON.stringify(summary),
          timestamp,
          current.id,
          current.layersRevision,
          current.normalizedPdfPath,
          current.sourceFilePath,
        )
        if (result.changes !== 1) {
          throw new HttpError(409, '原记录或图层版本已变更，请刷新后重试')
        }
        const updated = this.requireCase(current.id)
        indexCase(db, updated)
        this.recordAuditLog(current.id, actor, 'case_reexported', {
          previousArchivedPdfPath: current.archivedPdfPath,
          archivedPdfPath,
          previousLayersRevision: current.layersRevision,
          layersRevision: updated.layersRevision,
          usedAssets: usedAssetDetails(effectiveLayers),
        })
        db.exec('commit')
        return { ...updated, canReeditArchived: this.canReeditArchivedCase(updated, actor) }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

export function getFeishuBatchWorkbench(this: SealRuntimeRepository, batchId: string, actor: SealActor, action: SealCaseAction = 'read'): FeishuBatchWorkbench {
      const records = this.requireBatchRecords(batchId, actor, action)
      return this.workbenchFromRecords(batchId, records, actor)
    }

export function completeFeishuBatchItem(this: SealRuntimeRepository, db: DatabaseSync, batchId: string, caseId: string, expectedLayersRevision: number, actor: SealActor): FeishuBatchWorkbench {
      if (!Number.isInteger(expectedLayersRevision) || expectedLayersRevision < 0) throw new HttpError(400, '图层版本无效')
      const initial = this.requireBatchRecords(batchId, actor, 'finalize')
      const target = initial.find((item) => item.record.id === caseId)
      if (!target || target.record.source !== 'feishu' || target.record.feishuBatchId !== batchId) throw new HttpError(404, '飞书批次附件不存在')
      if (target.row.archive_status === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      assertDraft(target.record)
      assertWorkingPaperPrepared(target.record)
      if (!target.record.normalizedPdfPath || target.record.layers.length === 0) throw new HttpError(409, '请先放置至少一个印章、签名或日期')
      if (target.record.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
      const validated = this.requireLayerAssetsForActor(target.record.layers, actor, target.record.id)
      assertStampCoverage(target.record, validated.layers)
      const timestamp = nowIso()
      db.exec('begin immediate')
      try {
        const currentRecords = this.requireBatchRecords(batchId, actor, 'finalize')
        const currentItem = currentRecords.find((item) => item.record.id === caseId)
        if (!currentItem) throw new HttpError(404, '飞书批次附件不存在')
        if (currentItem.row.archive_status !== 'active') throw new HttpError(409, '该飞书批次正在归档或已归档，不能完成附件')
        const current = currentItem.record
        assertDraft(current)
        assertWorkingPaperPrepared(current)
        if (!current.normalizedPdfPath || current.layers.length === 0) throw new HttpError(409, '请先放置至少一个印章、签名或日期')
        if (current.layersRevision !== expectedLayersRevision) throw new HttpError(409, '附件图层已变更，请保存后重新完成')
        const currentValidated = this.requireLayerAssetsForActor(current.layers, actor, current.id)
        assertStampCoverage(current, currentValidated.layers)
        db.prepare(
          `update seal_feishu_batch_items
           set completion_status = 'completed', completed_layers_revision = ?, completed_at = ?
           where batch_id = ? and case_id = ?`,
        ).run(expectedLayersRevision, timestamp, batchId, caseId)
        this.recordAuditLog(caseId, actor, 'feishu_batch_item_completed', { batchId, layersRevision: expectedLayersRevision })
        db.exec('commit')
      } catch (error) {
        db.exec('rollback')
        throw error
      }
      return this.workbenchFromRecords(batchId, this.requireBatchRecords(batchId, actor, 'finalize'), actor)
    }

export function claimFeishuBatchForFinalization(this: SealRuntimeRepository, db: DatabaseSync, batchId: string, actor: SealActor): { attemptId: string; cases: Array<{ record: SealCaseRecord; attachmentIndex: number }> } {
      const initial = this.requireBatchRecords(batchId, actor, 'finalize')
      const workbench = this.workbenchFromRecords(batchId, initial, actor)
      if (workbench.archiveStatus === 'archived') return { attemptId: '', cases: initial.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      if (workbench.archiveStatus === 'finalizing') throw new HttpError(409, '该飞书批次正在批量归档')
      this.assertBatchFinalizable(initial, actor)
      const attemptId = createId('feishu-finalize')
      db.exec('begin immediate')
      try {
        const active = this.requireBatchRecords(batchId, actor, 'finalize')
        const current = this.workbenchFromRecords(batchId, active, actor)
        if (current.archiveStatus !== 'active') throw new HttpError(409, '该飞书批次状态已变更，请刷新后重试')
        this.assertBatchFinalizable(active, actor)
        db.prepare(
          `update seal_feishu_approval_batches
           set archive_status = 'finalizing', finalization_attempt_id = ?, updated_at = ?
           where id = ?`,
        ).run(attemptId, nowIso(), batchId)
        db.exec('commit')
        return { attemptId, cases: active.map(({ row, record }) => ({ record, attachmentIndex: row.attachment_index })) }
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

export function finalizeFeishuBatch(this: SealRuntimeRepository, db: DatabaseSync, batchId: string, attemptId: string, files: Array<{ caseId: string; path: string; attachmentIndex: number }>, actor: SealActor): { batch: FeishuBatchWorkbench; files: FeishuBatchFinalizeFile[] } {
      const fileByCaseId = new Map(files.map((file) => [file.caseId, file]))
      let publishedDirectory = ''
      let pendingDirectory = ''
      db.exec('begin immediate')
      try {
        const records = this.requireBatchRecords(batchId, actor, 'finalize')
        const batch = records[0]?.row
        if (!batch) throw new HttpError(404, '飞书用印批次不存在')
        if (batch.archive_status === 'archived') {
          db.exec('commit')
          return {
            batch: this.workbenchFromRecords(batchId, records, actor),
            files: records.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
          }
        }
        if (batch.archive_status !== 'finalizing' || batch.finalization_attempt_id !== attemptId) throw new HttpError(409, '批量归档任务已失效，请刷新后重试')
        this.assertBatchFinalizable(records, actor)
        const timestamp = nowIso()
        for (const { record } of records) {
          if (record.status !== 'archived') {
            const file = fileByCaseId.get(record.id)
            if (!file || !existsSync(file.path)) throw new HttpError(409, '批量归档输出不完整')
          }
        }
        const firstPending = files[0]
        if (!firstPending) throw new HttpError(409, '批量归档输出不完整')
        pendingDirectory = dirname(firstPending.path)
        const expectedPendingDirectory = this.storagePath('archive', '.pending', batchId, attemptId)
        if (pendingDirectory !== expectedPendingDirectory || files.some((file) => dirname(file.path) !== pendingDirectory)) {
          throw new HttpError(409, '批量归档输出位置无效')
        }
        publishedDirectory = this.storagePath('archive', 'batches', batchId, attemptId)
        mkdirSync(dirname(publishedDirectory), { recursive: true })
        if (existsSync(publishedDirectory)) throw new HttpError(409, '批量归档输出目录已存在')
        renameSync(pendingDirectory, publishedDirectory)
        for (const { row, record } of records) {
          if (record.status === 'archived') continue
          const finalPath = join(publishedDirectory, `${record.id}.pdf`)
          if (!existsSync(finalPath)) throw new HttpError(409, '批量归档文件不存在')
          db.prepare(`update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ?`).run(finalPath, timestamp, timestamp, record.id)
          db.prepare(`update seal_feishu_batch_items set completion_status = 'archived', archived_at = ? where batch_id = ? and case_id = ?`).run(timestamp, batchId, record.id)
          indexCase(db, this.requireCase(record.id))
          this.recordAuditLog(record.id, actor, 'feishu_batch_item_archived', { batchId, attachmentIndex: row.attachment_index })
        }
        db.prepare(`update seal_feishu_approval_batches set archive_status = 'archived', finalization_attempt_id = '', finalized_at = ?, updated_at = ? where id = ?`).run(timestamp, timestamp, batchId)
        db.exec('commit')
        const refreshed = this.requireBatchRecords(batchId, actor, 'download')
        return {
          batch: this.workbenchFromRecords(batchId, refreshed, actor),
          files: refreshed.map(({ row, record }) => ({ caseId: record.id, attachmentIndex: row.attachment_index, fileName: safeFileName(record.sourceFileName.replace(/\.[^.]+$/, '') + '-已盖章.pdf') })),
        }
      } catch (error) {
        db.exec('rollback')
        try {
          if (publishedDirectory && pendingDirectory && existsSync(publishedDirectory) && !existsSync(pendingDirectory)) {
            mkdirSync(dirname(pendingDirectory), { recursive: true })
            renameSync(publishedDirectory, pendingDirectory)
          }
        } catch {
          // The database remains unarchived; recovery on restart clears a stranded attempt.
        }
        throw error
      }
    }

export function releaseFeishuBatchFinalization(this: SealRuntimeRepository, db: DatabaseSync, removeBatchFinalizationDirectory: (path: string) => void, batchId: string, attemptId: string): void {
      const claimed = db.prepare(
        `select id from seal_feishu_approval_batches
         where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`,
      ).get(batchId, attemptId)
      if (!claimed) return
      removeBatchFinalizationDirectory(this.storagePath('archive', '.pending', batchId, attemptId))
      removeBatchFinalizationDirectory(this.storagePath('archive', 'batches', batchId, attemptId))
      db.prepare(`update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?`).run(nowIso(), batchId, attemptId)
    }
