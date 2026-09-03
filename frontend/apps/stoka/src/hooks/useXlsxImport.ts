import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { requestJson } from '../api/client'

export type ImportRowError = {
  rowNumber: number
  message: string
  sheetName?: string
  sourceWarehouseValue?: string
}

export type XlsxImportPreview<Summary> = {
  summary: Summary
  errors: ImportRowError[]
  confirmationToken?: string
}

export type XlsxImportPreviewStatus = 'idle' | 'loading' | 'ready' | 'error'

type BoundPreview<Summary> = {
  file: File
  bindingKey: string
  requestId: number
  preview: XlsxImportPreview<Summary>
}

export function useXlsxImport<Summary extends { errorRows: number }>({
  previewEndpoint,
  confirmEndpoint,
  previewErrorFallback,
  confirmErrorFallback,
  onMessage,
  buildFormData,
  bindingKey = '',
  canPreview = true,
}: {
  previewEndpoint: () => string
  confirmEndpoint: () => string
  previewErrorFallback: string
  confirmErrorFallback: string
  onMessage: (message: string) => void
  /** Extra multipart fields that are part of the server-issued preview token. */
  buildFormData?: (file: File) => FormData
  /** Any non-file input that invalidates a preview token. */
  bindingKey?: string
  /** Gate automatic and manual preview until required fields are ready. */
  canPreview?: boolean
}) {
  const [file, setFile] = useState<File | null>(null)
  const [boundPreview, setBoundPreview] = useState<BoundPreview<Summary> | null>(null)
  const [busy, setBusy] = useState(false)
  const [previewStatus, setPreviewStatus] = useState<XlsxImportPreviewStatus>('idle')
  const selectedFileRef = useRef<File | null>(null)
  const previewRequestIdRef = useRef(0)
  const previewEndpointRef = useRef(previewEndpoint)
  const confirmEndpointRef = useRef(confirmEndpoint)
  const buildFormDataRef = useRef(buildFormData)
  const onMessageRef = useRef(onMessage)
  const previewErrorFallbackRef = useRef(previewErrorFallback)
  const confirmErrorFallbackRef = useRef(confirmErrorFallback)
  const canPreviewRef = useRef(canPreview)
  const bindingKeyRef = useRef(bindingKey)
  useLayoutEffect(() => {
    previewEndpointRef.current = previewEndpoint
    confirmEndpointRef.current = confirmEndpoint
    buildFormDataRef.current = buildFormData
    onMessageRef.current = onMessage
    previewErrorFallbackRef.current = previewErrorFallback
    confirmErrorFallbackRef.current = confirmErrorFallback
    canPreviewRef.current = canPreview
    bindingKeyRef.current = bindingKey
  }, [
    previewEndpoint,
    confirmEndpoint,
    buildFormData,
    onMessage,
    previewErrorFallback,
    confirmErrorFallback,
    canPreview,
    bindingKey,
  ])
  const preview = boundPreview?.file === file && boundPreview.bindingKey === bindingKey ? boundPreview.preview : null

  function formData(sourceFile: File) {
    if (buildFormDataRef.current) return buildFormDataRef.current(sourceFile)
    const body = new FormData()
    body.append('file', sourceFile)
    return body
  }

  async function runPreviewForFile(previewFile: File) {
    if (!canPreviewRef.current) return
    const requestId = previewRequestIdRef.current + 1
    previewRequestIdRef.current = requestId
    const currentBindingKey = bindingKeyRef.current
    onMessageRef.current('')
    setBusy(true)
    setPreviewStatus('loading')
    setBoundPreview(null)
    try {
      const nextPreview = await requestJson<XlsxImportPreview<Summary>>(previewEndpointRef.current(), {
        method: 'POST',
        body: formData(previewFile),
      })
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        setBoundPreview({ file: previewFile, bindingKey: currentBindingKey, requestId, preview: nextPreview })
        setPreviewStatus('ready')
      }
    } catch (error) {
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        onMessageRef.current(error instanceof Error ? error.message : previewErrorFallbackRef.current)
        setPreviewStatus('error')
      }
    } finally {
      if (selectedFileRef.current === previewFile && previewRequestIdRef.current === requestId) {
        setBusy(false)
      }
    }
  }

  function selectFile(next: File | null) {
    selectedFileRef.current = next
    previewRequestIdRef.current += 1
    setFile(next)
    setBoundPreview(null)
    if (!next || !canPreviewRef.current) {
      setBusy(false)
      setPreviewStatus('idle')
      return
    }
    void runPreviewForFile(next)
  }

  function reset() {
    selectedFileRef.current = null
    previewRequestIdRef.current += 1
    setFile(null)
    setBoundPreview(null)
    setBusy(false)
    setPreviewStatus('idle')
  }

  async function runPreview(event?: React.FormEvent) {
    event?.preventDefault()
    const previewFile = selectedFileRef.current
    if (!previewFile) return
    await runPreviewForFile(previewFile)
  }

  useEffect(() => {
    const current = selectedFileRef.current
    if (!current || !canPreview) {
      if (current && !canPreview) {
        previewRequestIdRef.current += 1
        setBusy(false)
        setBoundPreview(null)
        setPreviewStatus('idle')
      }
      return
    }
    void runPreviewForFile(current)
    // File changes go through selectFile; this effect only re-runs preview when bindings become valid.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bindingKey, canPreview])

  async function runConfirm<Result>(): Promise<Result | null> {
    if (!file || !boundPreview || boundPreview.file !== file || boundPreview.bindingKey !== bindingKey || boundPreview.preview.summary.errorRows > 0) return null
    onMessageRef.current('')
    setBusy(true)
    try {
      const init: RequestInit = { method: 'POST', body: formData(file) }
      if (boundPreview.preview.confirmationToken) {
        init.headers = { 'X-Import-Preview-Token': boundPreview.preview.confirmationToken }
      }
      return await requestJson<Result>(confirmEndpointRef.current(), init)
    } catch (error) {
      setBoundPreview(null)
      setPreviewStatus('error')
      onMessageRef.current(error instanceof Error ? error.message : confirmErrorFallbackRef.current)
      return null
    } finally {
      setBusy(false)
    }
  }

  return { file, preview, previewStatus, busy, selectFile, reset, runPreview, runConfirm }
}
