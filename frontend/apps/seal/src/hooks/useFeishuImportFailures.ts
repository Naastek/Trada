import type { Dispatch, RefObject, SetStateAction } from 'react'
import type { FeishuImportFailure } from '../../shared/types'
import { acknowledgeFeishuImportFailure, fetchBootstrap, fetchFeishuImportFailures, requestErrorMessage, retryFeishuImportFailure, type BootstrapPayload } from '../api/client'

type ImportFailureOptions = {
  importFailureActionRef: RefObject<boolean>
  noticeReadEpochRef: RefObject<number>
  setAcknowledgingImportFailureId: Dispatch<SetStateAction<string>>
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setFailureAcknowledgeError: Dispatch<SetStateAction<string>>
  setImportFailureAction: Dispatch<SetStateAction<{ id: string; kind: 'retry' | 'check' } | null>>
  setImportFailureErrors: Dispatch<SetStateAction<Record<string, string>>>
  setImportFailureHistoryError: Dispatch<SetStateAction<string>>
  setNoticeRefreshError: Dispatch<SetStateAction<string>>
  setShowHiddenImportFailures: Dispatch<SetStateAction<boolean>>
  showHiddenImportFailures: boolean
}

export function useFeishuImportFailures({ importFailureActionRef, noticeReadEpochRef, setAcknowledgingImportFailureId, setBootstrap, setFailureAcknowledgeError, setImportFailureAction, setImportFailureErrors, setImportFailureHistoryError, setNoticeRefreshError, setShowHiddenImportFailures, showHiddenImportFailures }: ImportFailureOptions) {
  async function toggleHiddenImportFailures() {
    if (importFailureActionRef.current) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setImportFailureAction({ id: 'history', kind: 'check' })
    setImportFailureHistoryError('')
    const includeAcknowledged = !showHiddenImportFailures
    try {
      const result = await fetchFeishuImportFailures(includeAcknowledged)
      setBootstrap((current) => current ? { ...current, feishuImportFailures: result.failures, feishuImportFailuresIncomplete: false } : current)
      setNoticeRefreshError(''); setShowHiddenImportFailures(includeAcknowledged)
    } catch (historyError) {
      setImportFailureHistoryError(requestErrorMessage(historyError, '读取失败记录失败'))
    } finally {
      importFailureActionRef.current = false
      setImportFailureAction(null)
    }
  }
  async function actOnImportFailure(failure: FeishuImportFailure, kind: 'retry' | 'check') {
    if (importFailureActionRef.current || (kind === 'retry' && !failure.canRetry)) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setImportFailureAction({ id: failure.id, kind })
    setImportFailureErrors((current) => ({ ...current, [failure.id]: '' }))
    try {
      if (kind === 'check') {
        const [next, history] = await Promise.all([fetchBootstrap(), showHiddenImportFailures ? fetchFeishuImportFailures(true) : Promise.resolve(null)])
        setBootstrap(history ? { ...next, feishuImportFailures: history.failures, feishuImportFailuresIncomplete: false } : next)
        if (history || !next.feishuImportFailuresIncomplete) setNoticeRefreshError('')
      } else {
        const result = await retryFeishuImportFailure(failure.id, failure.updatedAt)
        setBootstrap((current) => current ? {
          ...current,
          feishuImportFailures: (current.feishuImportFailures ?? []).map((item) => item.id === failure.id
            ? { ...item, status: result.status, attempts: result.attempts, retryCount: result.retryCount, updatedAt: result.updatedAt, canRetry: false }
            : item),
        } : current)
      }
    } catch (failureError) {
      if (kind === 'retry') setBootstrap((current) => current ? {
        ...current, feishuImportFailures: (current.feishuImportFailures ?? []).map((item) => item.id === failure.id ? { ...item, canRetry: false } : item),
      } : current)
      setImportFailureErrors((current) => ({ ...current, [failure.id]: requestErrorMessage(failureError, kind === 'retry' ? '重新导入失败' : '检查状态失败') }))
    } finally {
      importFailureActionRef.current = false
      setImportFailureAction(null)
    }
  }
  async function acknowledgeImportFailure(failureId: string) {
    if (!failureId || importFailureActionRef.current) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setAcknowledgingImportFailureId(failureId)
    setFailureAcknowledgeError('')
    try {
      await acknowledgeFeishuImportFailure(failureId)
      setBootstrap((current) => current ? {
        ...current,
        feishuImportFailures: (current.feishuImportFailures ?? []).filter(
          (failure) => failure.id !== failureId,
        ),
      } : current)
    } catch (acknowledgeError) {
      setFailureAcknowledgeError(
        requestErrorMessage(acknowledgeError, '确认通知失败，请稍后重试'),
      )
    } finally {
      importFailureActionRef.current = false
      setAcknowledgingImportFailureId('')
    }
  }

  return { toggleHiddenImportFailures, actOnImportFailure, acknowledgeImportFailure }
}
