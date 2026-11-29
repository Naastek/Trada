import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { FeishuBatchFinalizeFile, FeishuBatchWorkbench, SealCaseRecord, SealLayer } from '../../shared/types'
import { completeFeishuBatchItem, fetchFeishuBatch, finalizeCase, finalizeFeishuBatch, reexportArchivedCase, requestErrorMessage, verifyCaseStampRequirements, type BootstrapPayload } from '../api/client'
import { caseFormText, caseInfoInputFromReason } from '../casePresentation'
import { dispatchToast } from '../components/toastEvents'
import type { PageSizeMillimeters } from '../layerGeometry'

type DraftInboxOptions = {
  activeCase: SealCaseRecord | null
  activeFeishuBatch: FeishuBatchWorkbench | null
  applyFeishuBatch: (batch: FeishuBatchWorkbench) => void
  approvedStampsBlocked: boolean
  batchStampRequirementsBlocked: boolean
  canFinalizeCases: boolean | null
  canOpenView: (view: 'archive') => boolean
  canTransferCases: boolean | null
  caseForm: { sealReason: string }
  clearLocalDraftFiles: () => void
  currentAuthUserId: string
  hasEffectiveApprovalProof: boolean
  hasEffectiveSourceFile: boolean
  isSaving: boolean
  isSealAdmin: boolean
  layers: SealLayer[]
  layersDirty: boolean
  loadBootstrap: (background?: boolean) => Promise<void>
  persistCurrentDraft: (options?: { requireCaseInfo?: boolean }) => Promise<SealCaseRecord>
  replaceCase: (record: SealCaseRecord) => void
  resetWorkbenchLocalState: () => void
  setActiveCaseId: Dispatch<SetStateAction<string>>
  setActiveView: (view: 'archive') => void
  setBlockerError: (message: string) => void
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setCaseForm: Dispatch<SetStateAction<{ sealReason: string }>>
  setError: Dispatch<SetStateAction<string>>
  setFeishuBatch: Dispatch<SetStateAction<FeishuBatchWorkbench | null>>
  setFinalizedBatchFiles: Dispatch<SetStateAction<FeishuBatchFinalizeFile[] | null>>
  setFinalizedCase: Dispatch<SetStateAction<SealCaseRecord | null>>
  setFinalizedMode: Dispatch<SetStateAction<'finalize' | 'reexport'>>
  setIsSaving: Dispatch<SetStateAction<boolean>>
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
  setStampVerificationError: Dispatch<SetStateAction<{ caseId: string; message: string } | null>>
  setVerifyingStampCaseId: Dispatch<SetStateAction<string>>
  stampRequirementsNeedReview: boolean
  stampVerificationRef: RefObject<boolean>
  writeCaseIdToUrl: (id: string) => void
}

export function useDraftInbox({ activeCase, activeFeishuBatch, applyFeishuBatch, approvedStampsBlocked, batchStampRequirementsBlocked, canFinalizeCases, canOpenView, canTransferCases, caseForm, clearLocalDraftFiles, currentAuthUserId, hasEffectiveApprovalProof, hasEffectiveSourceFile, isSaving, isSealAdmin, layers, layersDirty, loadBootstrap, persistCurrentDraft, replaceCase, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setBlockerError, setBootstrap, setCaseForm, setError, setFeishuBatch, setFinalizedBatchFiles, setFinalizedCase, setFinalizedMode, setIsSaving, setLayers, setLayersDirty, setPageSizes, setSelectedLayerId, setStampVerificationError, setVerifyingStampCaseId, stampRequirementsNeedReview, stampVerificationRef, writeCaseIdToUrl }: DraftInboxOptions) {
  async function finalizeCurrentCase() {
    if (approvedStampsBlocked) return
    if (!canFinalizeCases) {
      setBlockerError('无权正式提交归档')
      return
    }
    if (activeCase?.source !== 'feishu' && !caseInfoInputFromReason(caseForm.sealReason)) {
      setBlockerError('请先填写用印标题与事由')
      return
    }
    if (activeCase?.source !== 'feishu' && !hasEffectiveApprovalProof) {
      setBlockerError('请先上传 OA 审批截图')
      return
    }
    if (!hasEffectiveSourceFile) {
      setBlockerError('请先上传合同文件')
      return
    }
    if (layers.length === 0) {
      setBlockerError('请先放置至少一个印章、签名或日期')
      return
    }

    setIsSaving(true)
    setBlockerError('')
    setError('')
    try {

      const targetCase = await persistCurrentDraft({ requireCaseInfo: true })
      const response = await finalizeCase(targetCase.id)
      replaceCase(response.case)
      if (canOpenView('archive')) {
        setActiveView('archive')
      } else {
        setActiveCaseId('')
        resetWorkbenchLocalState()
      }
      setFinalizedMode('finalize')
      setFinalizedCase(response.case)
      void loadBootstrap(true)
    } catch (finalizeError) {
      setError(requestErrorMessage(finalizeError, '归档失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function reexportCurrentArchivedCase() {
    if (!activeCase || activeCase.status !== 'archived' || approvedStampsBlocked) return
    if (!canFinalizeCases) {
      setBlockerError('无权重新导出归档 PDF')
      return
    }
    if (layers.length === 0) {
      setBlockerError('请先放置至少一个印章、签名或日期')
      return
    }

    setIsSaving(true)
    setBlockerError('')
    setError('')
    try {
      const response = await reexportArchivedCase(activeCase.id, layers, activeCase.layersRevision ?? 0)
      replaceCase(response.case)
      setLayersDirty(false)
      writeCaseIdToUrl('')
      setActiveCaseId('')
      resetWorkbenchLocalState()
      if (canOpenView('archive')) {
        setActiveView('archive')
      }
      setFinalizedMode('reexport')
      setFinalizedCase(response.case)
    } catch (reexportError) {
      setError(requestErrorMessage(reexportError, '重新导出失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function reopenSavedBatchItem(batch: FeishuBatchWorkbench, savedCase: SealCaseRecord): FeishuBatchWorkbench {
    const attachments = batch.attachments.map((attachment) => attachment.case.id === savedCase.id ? {
      ...attachment,
      case: savedCase,
      completionStatus: 'pending' as const,
      completedAt: '',
      completedLayersRevision: 0,
    } : attachment)
    const completedCount = attachments.filter((attachment) => attachment.completionStatus !== 'pending').length
    return {
      ...batch,
      archiveStatus: batch.archiveStatus === 'archived' ? 'active' : batch.archiveStatus,
      attachments,
      completedCount,
      allCompleted: false,
      canFinalize: false,
    }
  }

  async function saveCurrentFeishuAttachment(options: { announce?: boolean } = {}) {
    if (!activeCase?.feishuBatchId || !activeFeishuBatch) return activeFeishuBatch
    if (!layersDirty) return activeFeishuBatch
    const savedCase = await persistCurrentDraft()
    const safePendingBatch = reopenSavedBatchItem(activeFeishuBatch, savedCase)
    applyFeishuBatch(safePendingBatch)
    setLayersDirty(false)
    try {
      const { batch } = await fetchFeishuBatch(activeCase.feishuBatchId)
      if (batch.batchId !== activeCase.feishuBatchId) {
        setError('附件已保存，但批次状态返回异常。请稍后刷新后再批量归档。')
        return safePendingBatch
      }
      applyFeishuBatch(batch)
      if (options.announce) dispatchToast(`已保存“${savedCase.sourceFileName || savedCase.title}”。`, 'success')
      return batch
    } catch (refreshError) {
      const detail = requestErrorMessage(refreshError, '批次状态刷新失败')
      setError(`附件已保存，但${detail}。请稍后刷新后再批量归档。`)
      return safePendingBatch
    }
  }

  async function saveCurrentFeishuAttachmentFromFooter() {
    if (!layersDirty) return
    setIsSaving(true)
    setError('')
    try {
      await saveCurrentFeishuAttachment({ announce: true })
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '保存当前附件失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function switchFeishuBatchAttachment(caseId: string) {
    if (!activeCase || !activeFeishuBatch || caseId === activeCase.id || isSaving) return
    const next = activeFeishuBatch.attachments.find((attachment) => attachment.case.id === caseId)?.case
    if (!next) {
      setBlockerError('该飞书附件已不可访问')
      return
    }
    setIsSaving(true)
    setBlockerError('')
    setError('')
    try {
      const refreshedBatch = layersDirty ? await saveCurrentFeishuAttachment() : activeFeishuBatch
      const refreshedNext = refreshedBatch?.attachments.find((attachment) => attachment.case.id === caseId)?.case ?? next
      clearLocalDraftFiles()
      setActiveCaseId(refreshedNext.id)
      setCaseForm({ sealReason: caseFormText(refreshedNext) })
      setLayers(refreshedNext.layers)
      setLayersDirty(false)
      setPageSizes([])
      setSelectedLayerId(null)
      writeCaseIdToUrl(refreshedNext.id)
    } catch (switchError) {
      setError(requestErrorMessage(switchError, '附件切换前保存失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function verifyCurrentStampRequirements() {
    if (stampVerificationRef.current || isSaving || !activeCase || !stampRequirementsNeedReview || !canTransferCases
      || (!isSealAdmin && activeCase.operatorAuthUserId !== currentAuthUserId)
      || activeCase.status === 'archived' || activeCase.status === 'closed') return
    const caseId = activeCase.id
    const batchId = activeCase.feishuBatchId
    stampVerificationRef.current = true
    setVerifyingStampCaseId(caseId)
    setStampVerificationError(null)
    setIsSaving(true)
    try {
      const response = await verifyCaseStampRequirements(caseId)
      const records = new Map(response.cases.map((record) => [record.id, record]))
      setBootstrap((current) => current ? {
        ...current,
        cases: current.cases.map((record) => {
          const verified = records.get(record.id)
          // The verification endpoint changes approval evidence only. Keep local unsaved layers intact.
          return verified ? { ...verified, layers: record.layers } : record
        }),
      } : current)
      if (batchId) {
        try {
          const { batch } = await fetchFeishuBatch(batchId)
          setFeishuBatch(batch)
        } catch (refreshError) {
          setStampVerificationError({ caseId, message: requestErrorMessage(refreshError, '审批用章已核验，附件状态刷新失败，请重新打开任务。') })
        }
      }
    } catch (verifyError) {
      setStampVerificationError({ caseId, message: requestErrorMessage(verifyError, '核验审批用章失败') })
    } finally {
      stampVerificationRef.current = false
      setVerifyingStampCaseId('')
      setIsSaving(false)
    }
  }

  async function completeCurrentFeishuAttachment() {
    if (approvedStampsBlocked || !activeCase?.feishuBatchId || !activeFeishuBatch || !canFinalizeCases) return
    if (layers.length === 0) {
      setBlockerError('请先放置至少一个印章、签名或日期')
      return
    }
    setIsSaving(true)
    setBlockerError('')
    setError('')
    try {
      const targetCase = await persistCurrentDraft()
      const response = await completeFeishuBatchItem(activeCase.feishuBatchId, targetCase.id, targetCase.layersRevision ?? 0)
      applyFeishuBatch(response.batch)
      setLayersDirty(false)
      const ordered = [...response.batch.attachments].sort((left, right) => left.attachmentIndex - right.attachmentIndex)
      const currentIndex = ordered.findIndex((attachment) => attachment.case.id === targetCase.id)
      const next = ordered.slice(currentIndex + 1).find((attachment) => attachment.completionStatus === 'pending')
        ?? ordered.find((attachment) => attachment.completionStatus === 'pending')
      if (next) {
        setActiveCaseId(next.case.id)
        setCaseForm({ sealReason: caseFormText(next.case) })
        setLayers(next.case.layers)
        setPageSizes([])
        setSelectedLayerId(null)
        writeCaseIdToUrl(next.case.id)
      }
    } catch (completeError) {
      setError(requestErrorMessage(completeError, '完成当前附件失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function finalizeCurrentFeishuBatch() {
    if (batchStampRequirementsBlocked || !activeCase?.feishuBatchId || !activeFeishuBatch || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases) return
    setIsSaving(true)
    setError('')
    try {
      const response = await finalizeFeishuBatch(activeCase.feishuBatchId)
      applyFeishuBatch(response.batch)
      setLayersDirty(false)
      setFinalizedBatchFiles(response.files)
      writeCaseIdToUrl('')
      if (canOpenView('archive')) {
        setActiveView('archive')
      } else {
        resetWorkbenchLocalState()
      }
      void loadBootstrap(true)
    } catch (finalizeError) {
      setError(requestErrorMessage(finalizeError, '批量归档失败'))
    } finally {
      setIsSaving(false)
    }
  }

  return { finalizeCurrentCase, reexportCurrentArchivedCase, saveCurrentFeishuAttachmentFromFooter, switchFeishuBatchAttachment, verifyCurrentStampRequirements, completeCurrentFeishuAttachment, finalizeCurrentFeishuBatch }
}
