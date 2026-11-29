import { useEffect, useRef, useState } from 'react'
import { TextAction } from '@trada/ui/controls'
import { InlineStatus } from '@trada/ui/states'
import { createToastDispatcher } from '@trada/ui/toast'
import { BUTTERCHECK_TOAST_EVENT, type Task } from './api'

const toast = createToastDispatcher(BUTTERCHECK_TOAST_EVENT)
type Progress = { total: number; processed: number; failed: number; fading: boolean }

export default function RecognitionProgress({ task, onInspectFailed }: { task: Task; onInspectFailed?: () => void }) {
  const [progress, setProgress] = useState<Progress | null>(null)
  const wasProcessing = useRef(false)
  const fadeTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const materials = task.materials.filter((item) => !item.ignoredReason && !task.materials.some((other) => other.supersedes === item.id))
    const total = materials.length
    const processed = materials.filter((item) => item.status !== 'processing').length
    const failed = materials.filter((item) => item.status === 'failed').length
    if (processed < total) {
      if (fadeTimer.current) clearTimeout(fadeTimer.current)
      wasProcessing.current = true
      setProgress({ total, processed, failed, fading: false })
    } else if (wasProcessing.current) {
      wasProcessing.current = false
      setProgress({ total, processed, failed, fading: true })
      toast(failed ? `识别结束，${failed} 份资料处理失败，请检查` : '完成，请检查', failed ? 'error' : 'success')
      fadeTimer.current = setTimeout(() => { setProgress(null); fadeTimer.current = null }, 1000)
    }
  }, [task])

  useEffect(() => () => { if (fadeTimer.current) clearTimeout(fadeTimer.current) }, [])

  if (!progress) return null
  const percent = progress.total ? Math.round(progress.processed / progress.total * 100) : 100
  const status = progress.fading ? (progress.failed ? 'error' : 'saved') : 'saving'
  return <section className={`butter-recognition-progress${progress.fading ? ' butter-recognition-progress--complete' : ''}`} aria-label="资料识别进度">
    <div className="butter-recognition-progress__label">
      <InlineStatus status={status} message={progress.fading ? '处理结束' : '正在识别资料'} compact />
      <span>{progress.processed} / {progress.total} 份，{percent}%</span>
    </div>
    <div className="butter-recognition-progress__track" role="progressbar" aria-label="识别进度" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} aria-valuetext={`已处理 ${progress.processed} 份，共 ${progress.total} 份`}><span style={{ width: `${percent}%` }} /></div>
    {progress.failed ? <span className="butter-recognition-progress__failure"><span>{progress.failed} 份处理失败</span>{onInspectFailed ? <TextAction onClick={onInspectFailed}>定位失败项</TextAction> : null}</span> : null}
  </section>
}
