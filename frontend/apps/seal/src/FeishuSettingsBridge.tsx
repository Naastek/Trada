import { useEffect } from 'react'
import { useFeishuSettings } from '../../../integrations/feishuIdentity'

/** Exposes the shared dialog action to Seal's legacy binding modal inside the provider. */
export function FeishuSettingsBridge({ actionRef }: { actionRef: { current: ReturnType<typeof useFeishuSettings> } }) {
  const settings = useFeishuSettings()
  useEffect(() => {
    actionRef.current = settings
    return () => { if (actionRef.current === settings) actionRef.current = null }
  }, [actionRef, settings])
  return null
}
