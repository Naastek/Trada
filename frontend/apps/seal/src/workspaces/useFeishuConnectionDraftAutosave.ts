import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { useCallback, useEffect, useRef, useState } from 'react'

import { requestErrorMessage, saveFeishuConnectionDraft, type FeishuConnectionDraft } from '../api/client'

export interface FeishuConnectionDraftForm {
  id: string
  expectedUpdatedAt: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
}

export type FeishuDraftSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'restored' | 'error'

export function feishuConnectionDraftSignature(form: FeishuConnectionDraftForm) {
  return JSON.stringify({
    id: form.id.trim(),
    name: form.name.trim(),
    appId: form.appId.trim(),
    appSecret: form.appSecret,
    verificationToken: form.verificationToken,
    tenantKey: form.tenantKey.trim(),
    approvalCode: form.approvalCode.trim(),
    oauthRedirectUrl: form.oauthRedirectUrl.trim(),
    enabled: form.enabled,
  })
}

export function hasFeishuConnectionDraftContent(form: FeishuConnectionDraftForm) {
  return Object.entries(form).some(([key, value]) => key !== 'enabled' && key !== 'expectedUpdatedAt' && String(value).trim())
}

interface Options {
  enabled: boolean
  form: FeishuConnectionDraftForm
  onDraftSaved: (draft: FeishuConnectionDraft) => void
  onError: (message: string) => void
}

/** Owns the server-side draft lifecycle; the parent only owns the displayed editor fields. */
export function useFeishuConnectionDraftAutosave({ enabled, form, onDraftSaved, onError }: Options) {
  const [status, setStatus] = useState<FeishuDraftSaveStatus>('idle')
  const [savedAt, setSavedAt] = useState('')
  const [secrets, setSecrets] = useState({ appSecretConfigured: false, verificationTokenConfigured: false })
  const formRef = useRef(form)
  const lastSavedSignatureRef = useRef('')
  const inFlightRef = useRef<Promise<boolean> | null>(null)
  const validationInFlightRef = useRef(false)

  useEffect(() => {
    formRef.current = form
    if (!enabled || isReadOnlyPreviewActive() || !hasFeishuConnectionDraftContent(form)) return
    if (feishuConnectionDraftSignature(form) !== lastSavedSignatureRef.current) setStatus('pending')
  }, [enabled, form])

  const persist = useCallback(async () => {
    if (isReadOnlyPreviewActive()) return false
    const current = formRef.current
    if (!hasFeishuConnectionDraftContent(current)) return true
    const signature = feishuConnectionDraftSignature(current)
    if (signature === lastSavedSignatureRef.current) return true
    if (inFlightRef.current) {
      const saved = await inFlightRef.current
      if (!saved || signature === lastSavedSignatureRef.current) return saved
    }
    setStatus('saving')
    const request = saveFeishuConnectionDraft(current).then(({ draft }) => {
      lastSavedSignatureRef.current = signature
      setSavedAt(draft.updatedAt)
      setSecrets({ appSecretConfigured: draft.appSecretConfigured, verificationTokenConfigured: draft.verificationTokenConfigured })
      onDraftSaved(draft)
      setStatus('saved')
      return true
    }).catch((error) => {
      setStatus('error')
      onError(requestErrorMessage(error, '飞书连接草稿保存失败'))
      return false
    }).finally(() => { inFlightRef.current = null })
    inFlightRef.current = request
    return request
  }, [onDraftSaved, onError])

  useEffect(() => {
    if (!enabled || isReadOnlyPreviewActive()) return
    const intervalId = window.setInterval(() => {
      if (validationInFlightRef.current) return
      void persist()
    }, 10_000)
    return () => window.clearInterval(intervalId)
  }, [enabled, persist])

  const restore = useCallback((draft: FeishuConnectionDraft | null, current: FeishuConnectionDraftForm) => {
    formRef.current = current
    lastSavedSignatureRef.current = draft ? feishuConnectionDraftSignature(current) : ''
    setSavedAt(draft?.updatedAt ?? '')
    setSecrets({ appSecretConfigured: draft?.appSecretConfigured ?? false, verificationTokenConfigured: draft?.verificationTokenConfigured ?? false })
    setStatus(draft ? 'restored' : 'idle')
  }, [])

  return {
    pendingRequestRef: inFlightRef,
    secrets,
    setValidating: (value: boolean) => { validationInFlightRef.current = value },
    persist,
    restore,
    savedAt,
    status,
  }
}
