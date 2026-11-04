import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useFeishuSettings } from '../../../../integrations/feishuIdentity'
import { requestErrorMessage, skipFeishuBinding, type BootstrapPayload } from '../api/client'

type FeishuConnectionsOptions = {
  feishuBindings: NonNullable<BootstrapPayload['feishuBindings']>
  feishuSettingsRef: RefObject<ReturnType<typeof useFeishuSettings>>
  pendingFeishuBindings: NonNullable<BootstrapPayload['feishuBindings']>
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setError: Dispatch<SetStateAction<string>>
  setFeishuBindingModalOpen: Dispatch<SetStateAction<boolean>>
  setIsSaving: Dispatch<SetStateAction<boolean>>
}

export function useFeishuConnections({ feishuBindings, feishuSettingsRef, pendingFeishuBindings, setBootstrap, setError, setFeishuBindingModalOpen, setIsSaving }: FeishuConnectionsOptions) {
  function bindFeishuConnection(connectionId: string) {
    if (!feishuSettingsRef.current) { setError('飞书设置暂不可用，请稍后重试。'); return }
    setFeishuBindingModalOpen(false)
    feishuSettingsRef.current.open({ module: 'seal', connectionId })
  }

  async function skipCurrentFeishuBinding(connectionId: string) {
    setIsSaving(true)
    setError('')
    try {
      const response = await skipFeishuBinding(connectionId)
      setBootstrap((current) => current ? {
        ...current,
        feishuBindings: (current.feishuBindings ?? feishuBindings).map((binding) => (
          binding.connectionId === connectionId ? response.binding : binding
        )),
      } : current)
      if (pendingFeishuBindings.length <= 1) setFeishuBindingModalOpen(false)
    } catch (skipError) {
      setError(requestErrorMessage(skipError, '保存飞书绑定选择失败'))
    } finally {
      setIsSaving(false)
    }
  }

  return { bindFeishuConnection, skipCurrentFeishuBinding }
}
