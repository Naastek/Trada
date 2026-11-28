import type { Dispatch, SetStateAction } from 'react'
import { useConfirmDialog } from '@trada/ui/surfaces'
import type { SealCaseRecord, SealLayer } from '../../shared/types'
import { closeInboxCase, deleteCase, dismissCompletedInboxCase, fetchBootstrap, previewContractPdf, requestErrorMessage, transferInboxCase, type BootstrapPayload } from '../api/client'
import { createObjectUrl, revokeObjectUrl, type LocalDraftFiles } from '../appHelpers'
import { caseDisplayReason, caseDisplayTitle } from '../appPresentation'
import { dispatchToast } from '../components/toastEvents'
import type { PageSizeMillimeters } from '../layerGeometry'

type CaseActionsOptions = {
  activeCase: SealCaseRecord | null
  activeCaseId: string
  activeSealUsers: NonNullable<BootstrapPayload['sealUsers']>
  closeReason: string
  closingTask: SealCaseRecord | null
  confirm: ReturnType<typeof useConfirmDialog>['confirm']
  feishuBatchAttachmentCounts: Map<string, number>
  isMultiAttachmentFeishuBatch: (record: SealCaseRecord) => boolean
  layers: SealLayer[]
  layersDirty: boolean
  persistCurrentDraft: () => Promise<SealCaseRecord>
  removeCase: (id: string) => void
  resetWorkbenchLocalState: () => void
  setActiveCaseId: Dispatch<SetStateAction<string>>
  setActiveView: (view: 'drafts') => void
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setCloseReason: Dispatch<SetStateAction<string>>
  setCloseTaskError: Dispatch<SetStateAction<string>>
  setClosingTask: Dispatch<SetStateAction<SealCaseRecord | null>>
  setDraggedInboxCaseId: Dispatch<SetStateAction<string>>
  setError: Dispatch<SetStateAction<string>>
  setIsSaving: Dispatch<SetStateAction<boolean>>
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setLocalDraftFiles: Dispatch<SetStateAction<LocalDraftFiles>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
  setTransferTargets: Dispatch<SetStateAction<Record<string, string>>>
  transferTargets: Record<string, string>
}

export function useSealCaseActions({ activeCase, activeCaseId, activeSealUsers, closeReason, closingTask, confirm, feishuBatchAttachmentCounts, isMultiAttachmentFeishuBatch, layers, layersDirty, persistCurrentDraft, removeCase, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setBootstrap, setCloseReason, setCloseTaskError, setClosingTask, setDraggedInboxCaseId, setError, setIsSaving, setLayers, setLayersDirty, setLocalDraftFiles, setPageSizes, setSelectedLayerId, setTransferTargets, transferTargets }: CaseActionsOptions) {
  async function uploadProofFile(file: File | undefined) {
    if (!file) return
    if (activeCase?.status === 'archived') {
      setError('历史记录重调模式不允许上传或替换文件')
      return
    }
    const previewUrl = createObjectUrl(file)
    setLocalDraftFiles((current) => {
      revokeObjectUrl(current.approvalProofPreviewUrl)
      return {
        ...current,
        approvalProofFile: file,
        approvalProofFileName: file.name,
        approvalProofPreviewUrl: previewUrl,
        approvalProofRemoved: false,
      }
    })
    setError('')
  }

  async function previewSourceFile(file: File | undefined) {
    if (!file) return
    if (activeCase?.status === 'archived') {
      setError('历史记录重调模式不允许上传或替换文件')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const pdfBlob = await previewContractPdf(file)
      const previewUrl = createObjectUrl(pdfBlob)
      setLocalDraftFiles((current) => {
        revokeObjectUrl(current.sourcePreviewUrl)
        return {
          ...current,
          sourceFile: file,
          sourceFileName: file.name,
          sourcePreviewUrl: previewUrl,
          sourceRemoved: false,
        }
      })
      setLayers([])
      setLayersDirty(true)
      setSelectedLayerId(null)
      setPageSizes([])
      if (layers.length > 0) dispatchToast('已更换合同，请重新放置印章。', 'info')
    } catch (uploadError) {
      setError(requestErrorMessage(uploadError, '合同预览生成失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteCurrentUpload(endpoint: 'approval-proof' | 'source-file') {
    if (activeCase?.status === 'archived') {
      setError('历史记录重调模式不允许删除原文件')
      return
    }
    setError('')
    if (endpoint === 'source-file') {
      setLocalDraftFiles((current) => {
        revokeObjectUrl(current.sourcePreviewUrl)
        return {
          ...current,
          sourceFile: null,
          sourceFileName: '',
          sourcePreviewUrl: '',
          sourceRemoved: Boolean(activeCase?.sourceFileName),
        }
      })
      setLayers([])
      setSelectedLayerId(null)
      setPageSizes([])
      return
    }

    setLocalDraftFiles((current) => {
      revokeObjectUrl(current.approvalProofPreviewUrl)
      return {
        ...current,
        approvalProofFile: null,
        approvalProofFileName: '',
        approvalProofPreviewUrl: '',
        approvalProofRemoved: Boolean(activeCase?.approvalProofFileName),
      }
    })
  }

  async function deleteDraftCase(record: SealCaseRecord) {
    const isFeishuTask = record.source === 'feishu'
    const itemLabel = isFeishuTask ? '待办' : '草稿'
    const confirmed = await confirm({
      title: `彻底删除${itemLabel}`,
      message: `确认彻底删除${itemLabel}「${caseDisplayTitle(record)}」？`,
      impact: [isFeishuTask
        ? '该飞书待办记录、合同文件和已放置的用印图层都会被清除，且不能恢复。'
        : '该草稿记录、上传文件和图层都会被清除，且不能恢复。'],
      confirmLabel: `删除${itemLabel}`,
      confirmMode: 'hold',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteCase(record.id)
      removeCase(response.deletedCaseId)
    } catch (deleteError) {
      setError(requestErrorMessage(deleteError, `${itemLabel}删除失败`))
    } finally {
      setIsSaving(false)
    }
  }

  function startClosingTask(record: SealCaseRecord) {
    setClosingTask(record)
    setCloseReason('')
    setCloseTaskError('')
  }

  function applyClosedCases(records: SealCaseRecord[]) {
    const updated = new Map(records.map((record) => [record.id, record]))
    setBootstrap((current) => current ? {
      ...current,
      cases: current.cases.map((item) => updated.get(item.id) ?? item),
    } : current)
    if (updated.has(activeCaseId)) {
      setActiveCaseId('')
      resetWorkbenchLocalState()
      setActiveView('drafts')
    }
  }

  async function closeFeishuTask() {
    if (!closingTask) return
    if (!closeReason.trim()) {
      setCloseTaskError('请选择关闭原因')
      return
    }
    setIsSaving(true)
    setCloseTaskError('')
    try {
      if (closingTask.id === activeCaseId && layersDirty) await persistCurrentDraft()
      const response = await closeInboxCase(closingTask.id, closeReason.trim())
      applyClosedCases(response.cases)
      setClosingTask(null)
      dispatchToast('任务已关闭。', 'success')
    } catch (closeError) {
      setCloseTaskError(requestErrorMessage(closeError, '任务关闭失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function dismissCompletedTask(record: SealCaseRecord) {
    const confirmed = await confirm({
      title: '移出收件箱',
      message: caseDisplayReason(record) || caseDisplayTitle(record),
      impact: ['整个任务将从收件箱移除，全部附件和用印记录保留在用印归档中。此操作不生成归档 PDF。'],
      confirmLabel: '移出收件箱',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await dismissCompletedInboxCase(record.id)
      applyClosedCases(response.cases)
      dispatchToast('已移出收件箱。', 'success')
    } catch (dismissError) {
      setError(requestErrorMessage(dismissError, '移出收件箱失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function transferCase(record: SealCaseRecord, targetAuthUserId?: string) {
    const nextAuthUserId = targetAuthUserId || transferTargets[record.id] || ''
    const target = activeSealUsers.find((user) => user.authUserId === nextAuthUserId)
    if (!target || nextAuthUserId === record.operatorAuthUserId) {
      setError('请选择另一位已开通 Seal 的同事')
      return
    }

    const transferWholeBatch = isMultiAttachmentFeishuBatch(record)
    if (transferWholeBatch) {
      const attachmentCount = feishuBatchAttachmentCounts.get(record.feishuBatchId ?? '') ?? 0
      const confirmed = await confirm({
        title: '转交整个附件批次',
        message: `确认将飞书审批的 ${attachmentCount} 个附件整体转交给${target.displayName}？`,
        impact: ['该批次的全部附件会同步变更负责人，不能只转交其中一份。'],
        confirmLabel: '转交整个批次',
      })
      if (!confirmed) return
    }

    setIsSaving(true)
    setError('')
    try {
      const response = await transferInboxCase(record.id, target.authUserId)
      if (transferWholeBatch) {
        try {
          setBootstrap(await fetchBootstrap())
        } catch (refreshError) {
          setBootstrap((current) => current ? {
            ...current,
            cases: current.cases.map((item) => item.id === response.case.id ? response.case : item),
          } : current)
          const detail = requestErrorMessage(refreshError, '收件箱刷新失败')
          setError(`整个附件批次已转交给${target.displayName}，但${detail}。请刷新后核对负责人。`)
        }
      } else {
        setBootstrap((current) => current ? {
          ...current,
          cases: current.cases.map((item) => item.id === response.case.id ? response.case : item),
        } : current)
      }
      setTransferTargets((current) => {
        const next = { ...current }
        delete next[record.id]
        return next
      })
      dispatchToast(transferWholeBatch ? `整个附件批次已转交给${target.displayName}。` : `待办已转交给${target.displayName}。`, 'success')
    } catch (transferError) {
      setError(requestErrorMessage(transferError, '待办转交失败'))
    } finally {
      setDraggedInboxCaseId('')
      setIsSaving(false)
    }
  }

  return { uploadProofFile, previewSourceFile, deleteCurrentUpload, deleteDraftCase, startClosingTask, closeFeishuTask, dismissCompletedTask, transferCase }
}
