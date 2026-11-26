import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import { errorMessage } from './errorMessage'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import { ApiError } from './api'
import {
  createInputDraftIdempotencyKey,
  inputDraftApi,
  type InputDraft,
  type InputDraftAttachment,
  type InputDraftAttachmentRole,
  type InputDraftAttachmentUsage,
  type InputDraftFormKind,
} from './inputDraftApi'

export type InputDraftSaveState = 'idle' | 'loading' | 'saving' | 'saved' | 'unsynced' | 'failed' | 'conflict'

export type UseInputDraftOptions = {
  /** Set false for existing modals that do not have a supported draft workflow. */
  enabled?: boolean
  /** Changes whenever the modal, selected business, or explicit draft changes. */
  contextKey: string
  /** Only a user-selected persisted draft is hydrated into the parent form. */
  draftId?: string | null
  formKind: InputDraftFormKind
  dealId?: string | null
  targetId?: string | null
  baseVersion?: string | null
  fields: Record<string, unknown>
  /** A stable serialization of the permitted field snapshot supplied by the form owner. */
  editRevision: string | number
  onHydrate?: (draft: InputDraft) => void
}

type DraftRequestContext = {
  enabled: boolean
  explicitDraftId: string | null
  formKind: InputDraftFormKind
  dealId: string | null
  targetId: string | null
  baseVersion: string | null
}
type Snapshot = { fields: Record<string, unknown>; context: DraftRequestContext; serialized: string }
type SubmissionAttempt = { contextKey: string; draftId: string; version: number; action: string; bindings: string; idempotencyKey: string }
const cancelled = new DOMException('草稿上下文已切换', 'AbortError')

function snapshotOf(options: Pick<UseInputDraftOptions, 'enabled' | 'draftId' | 'formKind' | 'dealId' | 'targetId' | 'baseVersion' | 'fields'>): Snapshot {
  // An async operation must use one immutable fields-and-context snapshot. In particular,
  // changing the deal selector while an earlier save is queued must not rebind old fields.
  const fields = structuredClone(options.fields)
  const context: DraftRequestContext = {
    enabled: options.enabled !== false,
    explicitDraftId: options.draftId ?? null,
    formKind: options.formKind,
    dealId: options.dealId ?? null,
    targetId: options.targetId ?? null,
    baseVersion: options.baseVersion ?? null,
  }
  return { fields, context, serialized: JSON.stringify({ fields, context }) }
}

function isVersionConflict(error: unknown) {
  return error instanceof ApiError && error.status === 409
}

export function useInputDraft(options: UseInputDraftOptions) {
  const { contextKey, draftId, editRevision, enabled = true } = options
  const snapshot = snapshotOf(options)
  const latestSnapshotRef = useRef(snapshot)
  const optionsRef = useRef(options)
  const contextRef = useRef(contextKey)
  const abortRef = useRef<AbortController | null>(null)
  const queueRef = useRef<Promise<void>>(Promise.resolve())
  const currentDraftRef = useRef<InputDraft | null>(null)
  const persistedSnapshotRef = useRef(snapshot.serialized)
  const [persistedSerialized, setPersistedSerialized] = useState(snapshot.serialized)
  const requestKeysRef = useRef(new Map<string, string>())
  const loadingRef = useRef(Boolean(draftId))
  const pendingOperationsRef = useRef(0)
  const submissionRef = useRef<SubmissionAttempt | null>(null)
  const [draft, setDraft] = useState<InputDraft | null>(null)
  const [saveState, setSaveState] = useState<InputDraftSaveState>(draftId ? 'loading' : 'idle')
  const [error, setError] = useState<string | null>(null)

  useLayoutEffect(() => {
    latestSnapshotRef.current = snapshot
    optionsRef.current = options
  })

  const isCurrent = useCallback((requestContext: string) => contextRef.current === requestContext, [])
  const updateCurrentDraft = useCallback((next: InputDraft, requestContext: string) => {
    if (!isCurrent(requestContext)) return false
    currentDraftRef.current = next
    setDraft(next)
    return true
  }, [isCurrent])

  const idempotencyKey = useCallback((operation: string, fingerprint: string) => {
    const mapKey = `${operation}:${fingerprint}`
    const existing = requestKeysRef.current.get(mapKey)
    if (existing) return existing
    const next = createInputDraftIdempotencyKey()
    requestKeysRef.current.set(mapKey, next)
    return next
  }, [])

  const enqueue = useCallback(<T,>(requestContext: string, operation: () => Promise<T>) => {
    const task = queueRef.current.then(async () => {
      if (!isCurrent(requestContext)) throw cancelled
      pendingOperationsRef.current += 1
      try { return await operation() } finally { pendingOperationsRef.current -= 1 }
    })
    queueRef.current = task.then(() => undefined, () => undefined)
    return task
  }, [isCurrent])

  const persist = useCallback(async (requestContext: string, requested: Snapshot): Promise<InputDraft | null> => {
    if (!requested.context.enabled) throw new ApiError('当前录入类型不支持保存草稿', 409)
    if (!isCurrent(requestContext)) throw cancelled
    if (loadingRef.current) throw new ApiError('草稿正在恢复，请等待恢复完成后再保存', 409)
    if (requested.context.explicitDraftId && !currentDraftRef.current) throw new ApiError('草稿未能恢复，不能用当前输入覆盖它', 409)
    if (submissionRef.current) throw new ApiError('提交结果仍在确认，请重试提交', 409)
    const controller = abortRef.current
    const signal = controller?.signal
    setSaveState('saving')
    setError(null)
    const current = currentDraftRef.current
    if (current && current.status !== 'editing') throw new ApiError(current.status === 'completed' ? '草稿已完成，不能再次保存' : '草稿当前不可编辑', 409)
    try {
      const response = current
        ? await inputDraftApi.update(current.id, {
          dealId: requested.context.dealId,
          targetId: requested.context.targetId,
          baseVersion: requested.context.baseVersion,
          fields: requested.fields,
          expectedVersion: current.version,
          idempotencyKey: idempotencyKey('patch', `${current.id}:${current.version}:${requested.serialized}`),
        }, signal)
        : await inputDraftApi.create({
          formKind: requested.context.formKind,
          dealId: requested.context.dealId,
          targetId: requested.context.targetId,
          baseVersion: requested.context.baseVersion,
          fields: requested.fields,
          idempotencyKey: idempotencyKey('create', `${requested.context.formKind}:${requested.serialized}`),
        }, signal)
      if (!updateCurrentDraft(response.draft, requestContext)) throw cancelled
      persistedSnapshotRef.current = requested.serialized
      setPersistedSerialized(requested.serialized)
      const stillDirty = latestSnapshotRef.current.serialized !== requested.serialized
      setSaveState(stillDirty ? 'unsynced' : 'saved')
      return response.draft
    } catch (cause) {
      if (!isCurrent(requestContext) || (cause instanceof DOMException && cause.name === 'AbortError')) throw cause
      const message = errorMessage(cause, '草稿保存失败')
      setError(message)
      setSaveState(isVersionConflict(cause) ? 'conflict' : 'failed')
      throw cause
    }
  }, [idempotencyKey, isCurrent, updateCurrentDraft])

  const ensurePersisted = useCallback((requestContext: string, requested = latestSnapshotRef.current) => enqueue(requestContext, () => persist(requestContext, requested)), [enqueue, persist])

  const save = useCallback(async () => {
    const requested = latestSnapshotRef.current
    if (!requested.context.enabled) throw new ApiError('当前录入类型不支持保存草稿', 409)
    if (loadingRef.current) throw new ApiError('草稿正在恢复，请等待恢复完成后再保存', 409)
    if (requested.context.explicitDraftId && !currentDraftRef.current) throw new ApiError('草稿未能恢复，不能用当前输入覆盖它', 409)
    if (submissionRef.current) throw new ApiError('提交结果仍在确认，请重试提交', 409)
    const requestContext = contextRef.current
    const saved = await ensurePersisted(requestContext, requested)
    if (isCurrent(requestContext) && latestSnapshotRef.current.serialized !== requested.serialized) {
      void ensurePersisted(requestContext, latestSnapshotRef.current).catch(() => undefined)
    }
    return saved
  }, [ensurePersisted, isCurrent])

  const uploadAttachment = useCallback((file: File, role: InputDraftAttachmentRole, replacesAttachmentId?: string) => {
    const requestContext = contextRef.current
    const selectedSnapshot = latestSnapshotRef.current
    return enqueue(requestContext, async () => {
      if (!selectedSnapshot.context.enabled) throw new ApiError('当前录入类型不支持保存草稿附件', 409)
      if (loadingRef.current || (selectedSnapshot.context.explicitDraftId && !currentDraftRef.current)) throw new ApiError('草稿正在恢复，暂不能上传附件', 409)
      if (submissionRef.current) throw new ApiError('提交结果仍在确认，暂不能修改附件', 409)
      let current = currentDraftRef.current
      if (!current || persistedSnapshotRef.current !== selectedSnapshot.serialized) current = await persist(requestContext, selectedSnapshot)
      if (!current || !isCurrent(requestContext)) throw cancelled
      setSaveState('saving')
      const response = await inputDraftApi.uploadAttachment(current.id, {
        expectedVersion: current.version,
        file,
        role,
        replacesAttachmentId,
        idempotencyKey: idempotencyKey('attachment', `${current.id}:${current.version}:${file.name}:${file.size}:${file.lastModified}:${role}:${replacesAttachmentId ?? ''}`),
      }, abortRef.current?.signal)
      if (!updateCurrentDraft(response.draft, requestContext)) throw cancelled
      setSaveState(latestSnapshotRef.current.serialized === persistedSnapshotRef.current ? 'saved' : 'unsynced')
      return response.attachment
    }).catch((cause) => {
      if (isCurrent(requestContext) && !(cause instanceof DOMException && cause.name === 'AbortError')) {
        setError(errorMessage(cause, '附件上传失败'))
        setSaveState(isVersionConflict(cause) ? 'conflict' : 'failed')
      }
      throw cause
    })
  }, [enqueue, idempotencyKey, isCurrent, persist, updateCurrentDraft])

  const removeAttachment = useCallback((attachmentId: string) => {
    const requestContext = contextRef.current
    const selectedSnapshot = latestSnapshotRef.current
    return enqueue(requestContext, async () => {
      if (!selectedSnapshot.context.enabled) throw new ApiError('当前录入类型不支持保存草稿附件', 409)
      if (loadingRef.current || (selectedSnapshot.context.explicitDraftId && !currentDraftRef.current)) throw new ApiError('草稿正在恢复，暂不能删除附件', 409)
      if (submissionRef.current) throw new ApiError('提交结果仍在确认，暂不能修改附件', 409)
      const current = currentDraftRef.current
      if (!current) throw new ApiError('草稿尚未保存，无法删除附件', 409)
      const signal = abortRef.current?.signal
      const sendRemove = (target: InputDraft) => inputDraftApi.removeAttachment(target.id, attachmentId, {
        expectedVersion: target.version,
        idempotencyKey: idempotencyKey('remove-attachment', `${target.id}:${target.version}:${attachmentId}`),
      }, signal)
      try {
        const response = await sendRemove(current)
        if (!updateCurrentDraft(response.draft, requestContext)) throw cancelled
        return response.draft
      } catch (cause) {
        if (!isVersionConflict(cause) || !isCurrent(requestContext)) throw cause
        const latest = await inputDraftApi.get(current.id, signal)
        if (!updateCurrentDraft(latest, requestContext)) throw cancelled
        if (!latest.attachments.some((item) => item.id === attachmentId && item.isCurrent)) {
          return latest
        }
        const retryResponse = await sendRemove(latest)
        if (!updateCurrentDraft(retryResponse.draft, requestContext)) throw cancelled
        return retryResponse.draft
      }
    })
  }, [enqueue, idempotencyKey, isCurrent, updateCurrentDraft])

  const submit = useCallback((action: string, attachmentBindings?: Array<{ attachmentId: string; usage: InputDraftAttachmentUsage }>) => {
    const requestContext = contextRef.current
    const selectedSnapshot = latestSnapshotRef.current
    const bindings = JSON.stringify(attachmentBindings ?? [])
    return enqueue(requestContext, async () => {
      if (!selectedSnapshot.context.enabled) throw new ApiError('当前录入类型不支持提交草稿', 409)
      if (loadingRef.current || (selectedSnapshot.context.explicitDraftId && !currentDraftRef.current)) throw new ApiError('草稿正在恢复，暂不能提交', 409)
      let attempt = submissionRef.current
      if (attempt && (attempt.contextKey !== requestContext || attempt.action !== action || attempt.bindings !== bindings)) throw new ApiError('提交结果仍在确认，请先重试原提交', 409)
      let current = currentDraftRef.current
      if (!attempt) {
        if (!current || persistedSnapshotRef.current !== selectedSnapshot.serialized) current = await persist(requestContext, selectedSnapshot)
        if (!current || !isCurrent(requestContext)) throw cancelled
        if (current.status !== 'editing') throw new ApiError('草稿当前不可提交', 409)
        attempt = { contextKey: requestContext, draftId: current.id, version: current.version, action, bindings, idempotencyKey: idempotencyKey('submit', `${current.id}:${current.version}:${action}:${bindings}`) }
        submissionRef.current = attempt
      }
      setSaveState('saving')
      try {
        const response = await inputDraftApi.submit(attempt.draftId, {
          expectedVersion: attempt.version,
          action: attempt.action,
          attachmentBindings: JSON.parse(attempt.bindings) as Array<{ attachmentId: string; usage: InputDraftAttachmentUsage }>,
          idempotencyKey: attempt.idempotencyKey,
        }, abortRef.current?.signal)
        if (!updateCurrentDraft(response.draft, requestContext)) throw cancelled
        submissionRef.current = null
        persistedSnapshotRef.current = latestSnapshotRef.current.serialized
        setPersistedSerialized(latestSnapshotRef.current.serialized)
        setSaveState('saved')
        return response
      } catch (cause) {
        if (!isCurrent(requestContext) || (cause instanceof DOMException && cause.name === 'AbortError')) throw cause
        const deterministic = cause instanceof ApiError && cause.status < 500
        if (deterministic) submissionRef.current = null
        setError(errorMessage(cause, '提交结果暂时无法确认，请重试提交'))
        setSaveState(isVersionConflict(cause) ? 'conflict' : 'failed')
        throw cause
      }
    })
  }, [enqueue, idempotencyKey, isCurrent, persist, updateCurrentDraft])

  useEffect(() => {
    contextRef.current = contextKey
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    queueRef.current = Promise.resolve()
    currentDraftRef.current = null
    requestKeysRef.current.clear()
    submissionRef.current = null
    persistedSnapshotRef.current = latestSnapshotRef.current.serialized
    setPersistedSerialized(latestSnapshotRef.current.serialized)
    loadingRef.current = enabled && Boolean(draftId)
    setDraft(null)
    setError(null)
    setSaveState(enabled && draftId ? 'loading' : 'idle')
    if (!enabled || !draftId) return () => controller.abort()

    void inputDraftApi.get(draftId, controller.signal).then((loaded) => {
      if (controller.signal.aborted || contextRef.current !== contextKey) return
      currentDraftRef.current = loaded
      const hydrated = snapshotOf({
        ...optionsRef.current,
        formKind: loaded.formKind,
        dealId: loaded.dealId,
        targetId: loaded.targetId,
        baseVersion: loaded.baseVersion,
        fields: loaded.fields,
      })
      persistedSnapshotRef.current = hydrated.serialized
      setPersistedSerialized(hydrated.serialized)
      loadingRef.current = false
      setDraft(loaded)
      setSaveState('saved')
      // Save responses never hydrate. This is deliberately limited to a requested persisted draft.
      optionsRef.current.onHydrate?.(loaded)
    }).catch((cause) => {
      if (controller.signal.aborted || contextRef.current !== contextKey) return
      loadingRef.current = false
      setError(errorMessage(cause, '草稿加载失败'))
      setSaveState('failed')
    })
    return () => controller.abort()
  }, [contextKey, draftId, enabled])

  useEffect(() => {
    if (!enabled || loadingRef.current || submissionRef.current || currentDraftRef.current?.status === 'completed' || latestSnapshotRef.current.serialized === persistedSnapshotRef.current) return
    const timer = window.setTimeout(() => { void save().catch(() => undefined) }, 2_000)
    return () => window.clearTimeout(timer)
  }, [contextKey, editRevision, enabled, save])

  useUnsavedChangesGuard(() => (
    optionsRef.current.enabled !== false &&
    (latestSnapshotRef.current.serialized !== persistedSnapshotRef.current || pendingOperationsRef.current > 0)
  ))

  const dirty = snapshot.serialized !== persistedSerialized
  return useMemo(() => ({
    draft,
    attachments: draft?.attachments ?? [] as InputDraftAttachment[],
    saveState: dirty && (saveState === 'idle' || saveState === 'saved') ? 'unsynced' as const : saveState,
    error,
    dirty,
    save,
    retry: save,
    uploadAttachment,
    removeAttachment,
    submit,
  }), [draft, dirty, error, removeAttachment, save, saveState, submit, uploadAttachment])
}
