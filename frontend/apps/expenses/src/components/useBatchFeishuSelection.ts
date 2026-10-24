import { useEffect, useRef, useState, type RefObject } from 'react'
import { createBatch, updateBatchFeishuTarget, type Batch } from '../api/client'
import { defaultBatchTitle } from './workbenchPresentation'

/** Finish issued writes, but an unmounted/changed workbench never takes over a later one. */
export function useBatchFeishuSelection({ batch, activeBatchId, uploadInFlight: uploadInFlightRef, blocked, onSaved, onFailure }: {
  batch?: Batch
  activeBatchId: RefObject<string | null>
  uploadInFlight: RefObject<boolean>
  blocked: () => boolean
  onSaved: (batch: Batch, created: boolean) => void
  onFailure: (batch: Batch, created: boolean) => Promise<void>
}) {
  const [saving, setSaving] = useState(false)
  const mounted = useRef(false)
  const sequence = useRef(0)
  useEffect(() => {
    const sequenceRef = sequence
    mounted.current = true
    return () => { mounted.current = false; ++sequenceRef.current }
  }, [])
  async function select(connectionId: string) {
    if (blocked() || uploadInFlightRef.current) return
    const operation = ++sequence.current
    const origin = activeBatchId.current
    const created = !batch
    let targetBatch = batch
    const current = () => mounted.current && operation === sequence.current && activeBatchId.current === origin
    uploadInFlightRef.current = true; setSaving(true)
    try {
      targetBatch ??= (await createBatch(defaultBatchTitle())).batch
      const result = await updateBatchFeishuTarget(targetBatch.id, connectionId, targetBatch.updated_at)
      if (current()) onSaved(result.batch, created)
    } catch (cause) {
      if (targetBatch && current()) await onFailure(targetBatch, created)
      throw cause
    } finally { uploadInFlightRef.current = false; if (mounted.current && operation === sequence.current) setSaving(false) }
  }
  return { saving, select }
}
