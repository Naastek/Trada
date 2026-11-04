import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { FeishuBatchWorkbench, SealCaseRecord, SealLayer } from '../../shared/types'
import type { BootstrapPayload } from '../api/client'
import { revokeLocalDraftFileUrls, type LocalDraftFiles } from '../appHelpers'
import type { PageSizeMillimeters } from '../layerGeometry'

type WorkbenchStateOptions = {
  activeCaseId: string
  emptyLocalDraftFiles: LocalDraftFiles
  pendingCreatedCaseRef: RefObject<SealCaseRecord | null>
  setActiveCaseId: Dispatch<SetStateAction<string>>
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setCaseForm: Dispatch<SetStateAction<{ sealReason: string }>>
  setError: Dispatch<SetStateAction<string>>
  setFeishuBatch: Dispatch<SetStateAction<FeishuBatchWorkbench | null>>
  setHasPendingCreatedCase: Dispatch<SetStateAction<boolean>>
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setLocalDraftFiles: Dispatch<SetStateAction<LocalDraftFiles>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
}

export function useWorkbenchState({ activeCaseId, emptyLocalDraftFiles, pendingCreatedCaseRef, setActiveCaseId, setBootstrap, setCaseForm, setError, setFeishuBatch, setHasPendingCreatedCase, setLayers, setLayersDirty, setLocalDraftFiles, setPageSizes, setSelectedLayerId }: WorkbenchStateOptions) {
  function replaceCase(record: SealCaseRecord) {
    setBootstrap((current) =>
      current
        ? {
            ...current,
            cases: [record, ...current.cases.filter((item) => item.id !== record.id)],
          }
        : current,
    )
    setActiveCaseId(record.id)
  }

  function applyFeishuBatch(batch: FeishuBatchWorkbench) {
    setFeishuBatch(batch)
    setBootstrap((current) => current ? {
      ...current,
      cases: (() => {
        const recordsById = new Map(batch.attachments.map((attachment) => [attachment.case.id, attachment.case]))
        const existingIds = new Set(current.cases.map((record) => record.id))
        return [
          ...current.cases.map((record) => recordsById.get(record.id) ?? record),
          ...batch.attachments.filter((attachment) => !existingIds.has(attachment.case.id)).map((attachment) => attachment.case),
        ]
      })(),
    } : current)
  }

  function removeCase(deletedCaseId: string) {
    setBootstrap((current) => current ? {
      ...current,
      cases: current.cases.filter((record) => record.id !== deletedCaseId),
    } : current)
    if (activeCaseId === deletedCaseId) {
      setActiveCaseId('')
      setLayers([])
      setPageSizes([])
      setSelectedLayerId(null)
    }
  }

  function clearLocalDraftFiles() {
    setLocalDraftFiles((current) => {
      revokeLocalDraftFileUrls(current)
      return emptyLocalDraftFiles
    })
  }

  function resetWorkbenchLocalState() {
    clearLocalDraftFiles()
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    setCaseForm({ sealReason: '' })
    setError('')
    setLayers([])
    setLayersDirty(false)
    setPageSizes([])
    setSelectedLayerId(null)
  }

  return { replaceCase, applyFeishuBatch, removeCase, clearLocalDraftFiles, resetWorkbenchLocalState }
}
