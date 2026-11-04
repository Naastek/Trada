import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { SealCaseRecord, SealLayer } from '../../shared/types'
import { createCase, deleteCaseFile, saveLayers, updateCaseInfo, uploadCaseFile, type BootstrapPayload } from '../api/client'
import { hasSealPermission, type LocalDraftFiles } from '../appHelpers'
import { caseInfoMatchesRecord } from '../appPresentation'
import { caseInfoInputFromReason, PENDING_CASE_INPUT } from '../casePresentation'

type DraftPersistenceOptions = {
  activeCase: SealCaseRecord | null
  bootstrap: BootstrapPayload | null
  caseForm: { sealReason: string }
  clearLocalDraftFiles: () => void
  layers: SealLayer[]
  layersDirty: boolean
  localDraftFiles: LocalDraftFiles
  paperReady: boolean
  pendingCreatedCaseRef: RefObject<SealCaseRecord | null>
  replaceCase: (record: SealCaseRecord) => void
  setHasPendingCreatedCase: Dispatch<SetStateAction<boolean>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
}

export function useDraftPersistence({ activeCase, bootstrap, caseForm, clearLocalDraftFiles, layers, layersDirty, localDraftFiles, paperReady, pendingCreatedCaseRef, replaceCase, setHasPendingCreatedCase, setLayersDirty }: DraftPersistenceOptions) {
  async function persistCurrentDraft(options: { requireCaseInfo?: boolean } = {}) {
    if (!paperReady && !localDraftFiles.sourcePreviewUrl) throw new Error('纸张尺寸尚未校准，请重新打开附件')
    const input = caseInfoInputFromReason(caseForm.sealReason)
    if (options.requireCaseInfo && !input) {
      throw new Error('请先填写用印标题与事由')
    }

    const checkpointCreatedCase = (record: SealCaseRecord) => {
      if (!pendingCreatedCaseRef.current) return
      pendingCreatedCaseRef.current = record
      setHasPendingCreatedCase(true)
      replaceCase(record)
    }

    let targetCase = activeCase ?? pendingCreatedCaseRef.current
    if (targetCase) {
      if (targetCase.source !== 'feishu' && input && !caseInfoMatchesRecord(targetCase, input)) {
        const response = await updateCaseInfo(targetCase.id, input)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
    } else {
      if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'case.create')) {
        throw new Error('无权新建用印')
      }
      const response = await createCase(input ?? PENDING_CASE_INPUT)
      targetCase = response.case
      pendingCreatedCaseRef.current = targetCase
      setHasPendingCreatedCase(true)
      replaceCase(targetCase)
    }

    if (targetCase.source !== 'feishu') {
      if (localDraftFiles.sourceRemoved && targetCase.sourceFileName) {
        const response = await deleteCaseFile(targetCase.id, 'source-file')
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.sourceFile) {
        const response = await uploadCaseFile(targetCase.id, 'source-file', localDraftFiles.sourceFile)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.approvalProofRemoved && targetCase.approvalProofFileName) {
        const response = await deleteCaseFile(targetCase.id, 'approval-proof')
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.approvalProofFile) {
        const response = await uploadCaseFile(targetCase.id, 'approval-proof', localDraftFiles.approvalProofFile)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
    }

    if (targetCase.source === 'feishu' && !layersDirty) {
      clearLocalDraftFiles()
      return targetCase
    }

    const response = await saveLayers(targetCase.id, layers, targetCase.layersRevision ?? 0)
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    replaceCase(response.case)
    setLayersDirty(false)
    clearLocalDraftFiles()

    return response.case
  }

  return { persistCurrentDraft }
}
